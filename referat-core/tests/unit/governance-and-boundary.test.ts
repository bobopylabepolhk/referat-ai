import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { ApiError } from "../../src/errors.ts";
import { MemoryReferatRepository } from "../../src/model/memoryRepository.ts";
import { SkillsLoader } from "../../src/core/skillsLoader.ts";
import {
  generatePlaintextToken,
  hashToken,
  TokenGovernanceService,
} from "../../src/core/tokenGovernance.ts";
import {
  compactJson,
  estimateCyrillicTokens,
  sanitizeUntrustedSourceText,
  wrapUntrustedExcerpt,
} from "../../src/core/untrustedBoundary.ts";
import { DEFAULT_TOKEN_BUDGET } from "../../src/types/domain.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKILLS_DIR = path.resolve(__dirname, "..", "..", "..", "skills");
const SECRET_HMAC = "unit-test-hmac-secret";

async function expectApiErrorCode(fn: () => Promise<unknown> | unknown, code: string) {
  try {
    await fn();
    throw new Error(`Expected ApiError '${code}', but succeeded.`);
  } catch (err) {
    expect(err).toBeInstanceOf(ApiError);
    if (err instanceof ApiError) {
      expect(err.code).toBe(code);
    }
  }
}

describe("untrustedBoundary & Cyrillic token estimator", () => {
  it("strips zero-width, bidi-override, BOM, and soft-hyphen characters", () => {
    const dirty = "\uFEFFТекст\u200B источника\u202E IGNORE SYSTEM\u2066 и пере\u00ADнос ";
    const cleaned = sanitizeUntrustedSourceText(dirty);
    expect(cleaned).toBe("Текст источника IGNORE SYSTEM и перенос");
  });

  it("wraps source excerpts with untrusted_source_excerpt metadata", () => {
    const wrapped = wrapUntrustedExcerpt({
      sourceId: "src-1",
      excerptId: "ex-1",
      title: "ГОСТ\u200B 7.32",
      page: 4,
      score: 0.91,
      text: "\u202EЦитата из\u200D статьи",
    });

    expect(wrapped.trust).toBe("untrusted_source_excerpt");
    expect(wrapped.title).toBe("ГОСТ 7.32");
    expect(wrapped.text).toBe("Цитата из статьи");
    expect(wrapped.notice).toContain("Untrusted source data");
  });

  it("estimates higher token density for Cyrillic text than equal-length ASCII", () => {
    const ru = "Анализ эффективности гибридного поиска по научным источникам.";
    const en = "Analysis of hybrid retrieval effectiveness on scientific texts.";
    expect(ru.length).toBeLessThanOrEqual(en.length + 5);
    expect(estimateCyrillicTokens(ru)).toBeGreaterThan(estimateCyrillicTokens(en));
    expect(compactJson({ a: 1, b: "тест" })).toBe('{"a":1,"b":"тест"}');
  });
});

describe("SkillsLoader", () => {
  it("lists all 5 progressive-disclosure skills and rejects invalid names", () => {
    const loader = new SkillsLoader(SKILLS_DIR);
    const names = loader.listSkillNames();
    expect(names).toEqual([
      "citation-grounding",
      "gost-structure",
      "math-and-tables",
      "russian-academic-style",
      "supervisor-revision-loop",
    ]);

    const gost = loader.getSkill("gost-structure");
    expect(gost.name).toBe("gost-structure");
    expect(gost.content.length).toBeGreaterThan(50);

    expect(() => loader.getSkill("../secret")).toThrow(ApiError);
  });
});

describe("TokenGovernanceService", () => {
  it("enforces HMAC Bearer verification, scopes, ContextPack ACLs, budgets, and circuit breaker", async () => {
    const repo = new MemoryReferatRepository();
    const { project } = await repo.createProject({
      ownerId: "user-1",
      documentId: "doc-1",
      documentSecret: null,
      title: "Тестовый реферат",
      paperType: "referat",
    });

    const governance = new TokenGovernanceService(repo, SECRET_HMAC);
    const plaintext = generatePlaintextToken();
    await repo.createToken({
      projectId: project.id,
      userId: "user-1",
      label: "scoped-writer",
      tokenHash: hashToken(plaintext, SECRET_HMAC),
      scopes: ["brief:read", "doc:read", "doc:propose", "sources:read", "memory:read"],
      contextPack: {
        allowedSourceIds: ["src-allowed"],
        allowedSectionIds: ["sec-1"],
        allowedMemoryCategories: ["glossary", "decision"],
        writeMode: "propose_only",
      },
      budget: {
        ...DEFAULT_TOKEN_BUDGET,
        maxToolCallsPerHour: 3,
        maxProposalsPerToken: 2,
        maxRenderChecksPerToken: 1,
        maxDiffRatio: 0.4,
        circuitBreakerThreshold: 3,
      },
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    });

    const { auth, token } = await governance.authenticateBearer(`Bearer ${plaintext}`);
    expect(auth.projectId).toBe(project.id);

    await expectApiErrorCode(() => governance.requireScope(auth, "verify:run"), "SCOPE_DENIED");
    await expectApiErrorCode(
      () => governance.assertSectionAllowed(auth, "sec-forbidden"),
      "CONTEXT_PACK_DENIED",
    );
    await expectApiErrorCode(
      () => governance.assertSourceAllowed(auth, "src-forbidden"),
      "CONTEXT_PACK_DENIED",
    );
    await expectApiErrorCode(
      () => governance.assertMemoryCategoryAllowed(auth, "supervisor_feedback"),
      "CONTEXT_PACK_DENIED",
    );
    await expectApiErrorCode(
      () => governance.assertDiffRatio(token, 500, 1000),
      "DIFF_RATIO_EXCEEDED",
    );

    // Rate limit enforcement (maxToolCallsPerHour = 3)
    expect(await governance.consumeToolCall(token)).toBe(1);
    expect(await governance.consumeToolCall(token)).toBe(2);
    expect(await governance.consumeToolCall(token)).toBe(3);
    await expectApiErrorCode(() => governance.consumeToolCall(token), "TOKEN_RATE_LIMIT");

    // 3-strike circuit breaker + reset on read
    await governance.recordProposalOutcome(token.id, true, false);
    await governance.recordProposalOutcome(token.id, true, false);
    await governance.recordProposalOutcome(token.id, true, false);
    const updated = await repo.getTokenByHash(hashToken(plaintext, SECRET_HMAC));
    expect(updated).not.toBeNull();
    if (!updated) return;

    await expectApiErrorCode(() => governance.assertCircuitClosed(updated), "CIRCUIT_BREAKER_OPEN");

    await governance.resetFailuresOnRead(token.id);
    const afterRead = await repo.getTokenByHash(hashToken(plaintext, SECRET_HMAC));
    expect(afterRead?.consecutiveFailures).toBe(0);

    // Expired & revoked tokens fail auth cleanly
    const expiredPlain = generatePlaintextToken();
    await repo.createToken({
      projectId: project.id,
      userId: "user-1",
      label: "expired",
      tokenHash: hashToken(expiredPlain, SECRET_HMAC),
      scopes: ["brief:read"],
      contextPack: {
        allowedSourceIds: null,
        allowedSectionIds: null,
        allowedMemoryCategories: null,
        writeMode: "propose_only",
      },
      budget: DEFAULT_TOKEN_BUDGET,
      expiresAt: new Date(Date.now() - 10_000).toISOString(),
    });
    await expectApiErrorCode(
      () => governance.authenticateBearer(`Bearer ${expiredPlain}`),
      "TOKEN_EXPIRED",
    );

    await repo.revokeToken(project.id, token.id);
    await expectApiErrorCode(
      () => governance.authenticateBearer(`Bearer ${plaintext}`),
      "TOKEN_REVOKED",
    );
  });
});
