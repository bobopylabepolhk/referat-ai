import { createHmac, randomBytes } from "node:crypto";

import type { IReferatRepository } from "../model/repository.ts";
import type {
  AgentAuthContext,
  AgentTokenRecord,
  MemoryCategory,
  TokenBudgetPolicy,
  TokenContextPack,
  TokenScope,
} from "../types/domain.ts";
import { ApiError } from "../errors.ts";

export function generatePlaintextToken(): string {
  return `rf_${randomBytes(24).toString("base64url")}`;
}

export function hashToken(plaintextToken: string, secretHmacKey: string): string {
  return createHmac("sha256", secretHmacKey).update(plaintextToken).digest("hex");
}

export function normalizeContextPack(partial?: Partial<TokenContextPack>): TokenContextPack {
  return {
    allowedSourceIds: partial?.allowedSourceIds ?? null,
    allowedSectionIds: partial?.allowedSectionIds ?? null,
    allowedMemoryCategories: partial?.allowedMemoryCategories ?? null,
    writeMode: "propose_only",
  };
}

export function mergeBudgetPolicy(
  defaults: TokenBudgetPolicy,
  partial?: Partial<TokenBudgetPolicy>,
): TokenBudgetPolicy {
  return {
    maxToolCallsPerHour: partial?.maxToolCallsPerHour ?? defaults.maxToolCallsPerHour,
    maxProposalsPerToken: partial?.maxProposalsPerToken ?? defaults.maxProposalsPerToken,
    maxRenderChecksPerToken: partial?.maxRenderChecksPerToken ?? defaults.maxRenderChecksPerToken,
    maxDiffRatio: partial?.maxDiffRatio ?? defaults.maxDiffRatio,
    circuitBreakerThreshold: partial?.circuitBreakerThreshold ?? defaults.circuitBreakerThreshold,
  };
}

/**
 * Enforces Bearer token authentication, TokenScope permissions, ContextPack ACLs,
 * rate/proposal/render budgets, diff-ratio guardrails, and 3-strike circuit breaker.
 */
export class TokenGovernanceService {
  private readonly repo: IReferatRepository;
  private readonly secretHmacKey: string;

  constructor(repo: IReferatRepository, secretHmacKey: string) {
    this.repo = repo;
    this.secretHmacKey = secretHmacKey;
  }

  async authenticateBearer(authorizationHeader: string | undefined): Promise<{
    auth: AgentAuthContext;
    token: AgentTokenRecord;
  }> {
    if (!authorizationHeader) {
      throw new ApiError(401, "UNAUTHORIZED", "Missing Authorization: Bearer <token> header.");
    }
    const match = authorizationHeader.match(/^Bearer\s+(.+)$/i);
    const rawToken = match?.[1]?.trim();
    if (!rawToken) {
      throw new ApiError(401, "UNAUTHORIZED", "Malformed Authorization header.");
    }

    const tokenHash = hashToken(rawToken, this.secretHmacKey);
    const token = await this.repo.getTokenByHash(tokenHash);
    if (!token) {
      throw new ApiError(401, "INVALID_TOKEN", "Agent token is not recognized.");
    }
    if (token.revokedAt !== null) {
      throw new ApiError(401, "TOKEN_REVOKED", "Agent token has been revoked.");
    }
    if (Date.parse(token.expiresAt) <= Date.now()) {
      throw new ApiError(401, "TOKEN_EXPIRED", "Agent token has expired.");
    }

    const auth: AgentAuthContext = {
      tokenId: token.id,
      userId: token.userId,
      projectId: token.projectId,
      agentLabel: token.label,
      scopes: new Set(token.scopes),
      contextPack: token.contextPack,
      budget: token.budget,
    };

    return { auth, token };
  }

  requireScope(auth: AgentAuthContext, scope: TokenScope): void {
    if (!auth.scopes.has(scope)) {
      throw new ApiError(403, "SCOPE_DENIED", `Token lacks required scope '${scope}'.`);
    }
  }

  async consumeToolCall(token: AgentTokenRecord, now?: Date): Promise<number> {
    const res = await this.repo.consumeToolCallBudget(token.id, now);
    if (!res.allowed) {
      throw new ApiError(
        429,
        "TOKEN_RATE_LIMIT",
        `Hourly tool call limit (${token.budget.maxToolCallsPerHour}) exceeded.`,
      );
    }
    return res.callsInWindow;
  }

  assertCircuitClosed(token: AgentTokenRecord): void {
    if (token.consecutiveFailures >= token.budget.circuitBreakerThreshold) {
      throw new ApiError(
        409,
        "CIRCUIT_BREAKER_OPEN",
        `Circuit breaker open after ${token.consecutiveFailures} consecutive write failures. Read current outline or section before proposing again.`,
      );
    }
  }

  assertProposalBudget(token: AgentTokenRecord): void {
    if (token.proposalsUsed >= token.budget.maxProposalsPerToken) {
      throw new ApiError(
        429,
        "PROPOSAL_BUDGET_EXCEEDED",
        `Proposal budget (${token.budget.maxProposalsPerToken}) exhausted for this token.`,
      );
    }
  }

  async consumeRenderCheck(token: AgentTokenRecord): Promise<number> {
    const res = await this.repo.consumeRenderCheckBudget(token.id);
    if (!res.allowed) {
      throw new ApiError(
        429,
        "RENDER_CHECK_BUDGET_EXCEEDED",
        `Render check budget (${token.budget.maxRenderChecksPerToken}) exhausted for this token.`,
      );
    }
    return res.used;
  }

  assertSectionAllowed(auth: AgentAuthContext, sectionId: string): void {
    const allowed = auth.contextPack.allowedSectionIds;
    if (allowed !== null && !allowed.includes(sectionId)) {
      throw new ApiError(
        403,
        "CONTEXT_PACK_DENIED",
        `Section '${sectionId}' is outside this token's ContextPack allowedSectionIds.`,
      );
    }
  }

  assertSourceAllowed(auth: AgentAuthContext, sourceId: string): void {
    const allowed = auth.contextPack.allowedSourceIds;
    if (allowed !== null && !allowed.includes(sourceId)) {
      throw new ApiError(
        403,
        "CONTEXT_PACK_DENIED",
        `Source '${sourceId}' is outside this token's ContextPack allowedSourceIds.`,
      );
    }
  }

  assertMemoryCategoryAllowed(auth: AgentAuthContext, category: MemoryCategory): void {
    const allowed = auth.contextPack.allowedMemoryCategories;
    if (allowed !== null && !allowed.includes(category)) {
      throw new ApiError(
        403,
        "CONTEXT_PACK_DENIED",
        `Memory category '${category}' is outside this token's ContextPack allowedMemoryCategories.`,
      );
    }
  }

  assertDiffRatio(token: AgentTokenRecord, changedChars: number, totalDocumentChars: number): void {
    // Allow unguarded edits on brand-new/very small drafts (< 250 chars).
    if (totalDocumentChars < 250) return;
    const ratio = changedChars / totalDocumentChars;
    if (ratio > token.budget.maxDiffRatio) {
      throw new ApiError(
        400,
        "DIFF_RATIO_EXCEEDED",
        `Patch changes ${(ratio * 100).toFixed(1)}% of document text, exceeding maxDiffRatio (${(token.budget.maxDiffRatio * 100).toFixed(1)}%). Split into smaller section-scoped proposals.`,
      );
    }
  }

  async recordProposalOutcome(
    tokenId: string,
    isFailure: boolean,
    incrementProposalCount: boolean,
  ): Promise<void> {
    await this.repo.recordProposalOutcome({
      tokenId,
      isFailure,
      incrementProposalCount,
    });
  }

  async resetFailuresOnRead(tokenId: string): Promise<void> {
    await this.repo.resetConsecutiveFailures(tokenId);
  }
}
