import type {
  ClaimEvidence,
  Diagnostic,
  DocNode,
  DocumentOutlineView,
  DocumentSnapshot,
  FormattingProfile,
  PatchOperation,
  SectionView,
} from "@referat-ai/document-model";
import {
  BUILTIN_PROFILES,
  findLatestProfileVersion,
  resolveProfile,
  validateSnapshot,
} from "@referat-ai/document-model";

import type { IDocumentServiceClient, IEventBus, ISourceIngestClient } from "../ports/clients.ts";
import type { IReferatRepository } from "../model/repository.ts";
import type {
  AgentAuthContext,
  AgentTokenRecord,
  MemoryCategory,
  PaperBrief,
  WorkIntentStatus,
} from "../types/domain.ts";
import { ApiError } from "../errors.ts";
import { ProjectWorkspace } from "./projectWorkspace.ts";
import { SkillsLoader } from "./skillsLoader.ts";
import { TokenGovernanceService } from "./tokenGovernance.ts";
import { sanitizeUntrustedSourceText, wrapUntrustedExcerpt } from "./untrustedBoundary.ts";

class LruCache<K, V> {
  private readonly maxEntries: number;
  private readonly store = new Map<K, V>();

  constructor(maxEntries = 200) {
    this.maxEntries = maxEntries;
  }

  get(key: K): V | undefined {
    const val = this.store.get(key);
    if (val === undefined) return undefined;
    this.store.delete(key);
    this.store.set(key, val);
    return val;
  }

  set(key: K, value: V): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldest = this.store.keys().next();
      if (!oldest.done) {
        this.store.delete(oldest.value);
      }
    }
    this.store.set(key, value);
  }
}

export interface ToolContext {
  auth: AgentAuthContext;
  token: AgentTokenRecord;
}

function pickProfile(profileId: string, profileVersion: string): FormattingProfile | undefined {
  return (
    resolveProfile(BUILTIN_PROFILES, profileId, profileVersion) ??
    findLatestProfileVersion(BUILTIN_PROFILES, profileId) ??
    BUILTIN_PROFILES[0]
  );
}

function nodeContainsCitation(node: DocNode): boolean {
  if (node.type === "citation") return true;
  if (!node.content) return false;
  return node.content.some(nodeContainsCitation);
}

function operationContainsCitation(op: PatchOperation): boolean {
  if (op.op === "replace_block") return nodeContainsCitation(op.newNode);
  if (op.op === "insert_after_block") return op.newNodes.some(nodeContainsCitation);
  if (op.op === "insert_section") return op.blocks.some(nodeContainsCitation);
  return false;
}

function filterDiagnosticsByAllowedNodeIds(
  diagnostics: readonly Diagnostic[],
  allowedNodeIds: ReadonlySet<string> | null,
): Diagnostic[] {
  if (!allowedNodeIds) return [...diagnostics];
  return diagnostics.filter(
    (d) => d.target.kind === "node" && allowedNodeIds.has(d.target.nodeId),
  );
}

function normalizeForQuoteMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u00AD\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export interface ToolExecutorDeps {
  repo: IReferatRepository;
  workspace: ProjectWorkspace;
  documentService: IDocumentServiceClient;
  sourceIngest: ISourceIngestClient;
  eventBus: IEventBus;
  governance: TokenGovernanceService;
  skillsLoader: SkillsLoader;
  renderPollTimeoutMs: number;
}

/**
 * Canonical executor for all 18 BYO-agent MCP tools, 4 Resources, and 4 Prompts.
 * Enforces TokenScope, ContextPack ACLs, untrusted-source wrapping,
 * server-backed verificationId claim provenance, and circuit-breaker tracking.
 */
export class McpToolExecutor {
  private readonly repo: IReferatRepository;
  private readonly workspace: ProjectWorkspace;
  private readonly documentService: IDocumentServiceClient;
  private readonly sourceIngest: ISourceIngestClient;
  private readonly eventBus: IEventBus;
  private readonly governance: TokenGovernanceService;
  private readonly skillsLoader: SkillsLoader;
  private readonly renderPollTimeoutMs: number;
  private readonly outlineCache = new LruCache<string, DocumentOutlineView>(200);
  private readonly diagnosticsCache = new LruCache<string, Diagnostic[]>(200);

  constructor(deps: ToolExecutorDeps) {
    this.repo = deps.repo;
    this.workspace = deps.workspace;
    this.documentService = deps.documentService;
    this.sourceIngest = deps.sourceIngest;
    this.eventBus = deps.eventBus;
    this.governance = deps.governance;
    this.skillsLoader = deps.skillsLoader;
    this.renderPollTimeoutMs = deps.renderPollTimeoutMs;
  }

  private async ensureBudget(ctx: ToolContext): Promise<void> {
    await this.governance.consumeToolCall(ctx.token);
  }

  private async getCachedOutline(
    documentId: string,
    revision: number | undefined,
    documentSecret: string | null,
  ): Promise<DocumentOutlineView> {
    if (revision !== undefined) {
      const cached = this.outlineCache.get(`${documentId}:${revision}`);
      if (cached) return cached;
    }
    const outline = await this.documentService.getOutline({
      documentId,
      revision,
      includeWordCounts: true,
      includeDiagCounts: true,
      documentSecret: documentSecret ?? undefined,
    });
    this.outlineCache.set(`${documentId}:${outline.rev}`, outline);
    return outline;
  }

  private async getCachedDiagnostics(
    documentId: string,
    revision: number | undefined,
    documentSecret: string | null,
  ): Promise<{ revision: number; diagnostics: Diagnostic[] }> {
    if (revision !== undefined) {
      const cached = this.diagnosticsCache.get(`${documentId}:${revision}`);
      if (cached) return { revision, diagnostics: cached };
    }
    const res = await this.documentService.getSnapshot({
      documentId,
      revision,
      includeDiagnostics: true,
      documentSecret: documentSecret ?? undefined,
    });
    const profile = pickProfile(res.snapshot.profileId, res.snapshot.profileVersion);
    const diags = res.diagnostics ?? (profile ? validateSnapshot(res.snapshot, profile) : []);
    this.diagnosticsCache.set(`${documentId}:${res.revision}`, diags);
    return { revision: res.revision, diagnostics: diags };
  }

  private async resolveAllowedNodeIds(
    auth: AgentAuthContext,
    documentId: string,
    revision: number | undefined,
    documentSecret: string | null,
  ): Promise<Set<string> | null> {
    const allowedSections = auth.contextPack.allowedSectionIds;
    if (allowedSections === null) return null;

    const allowedNodes = new Set<string>(allowedSections);
    for (const sectionId of allowedSections) {
      try {
        const sec = await this.documentService.getSection({
          documentId,
          revision,
          sectionId,
          includeNeighbors: false,
          documentSecret: documentSecret ?? undefined,
        });
        allowedNodes.add(sec.section.sectionId);
        for (const block of sec.section.blocks) {
          allowedNodes.add(block.id);
        }
      } catch {
        // Section may not exist at this revision; leave absent from allowedNodes.
      }
    }
    return allowedNodes;
  }

  // ---------------------------------------------------------------------------
  // Toolset 1: referat-brief (6 tools)
  // ---------------------------------------------------------------------------

  async briefGet(ctx: ToolContext): Promise<PaperBrief> {
    this.governance.requireScope(ctx.auth, "brief:read");
    await this.ensureBudget(ctx);
    return this.workspace.getBrief(ctx.auth.projectId);
  }

  async briefListRequirements(ctx: ToolContext): Promise<{
    paperType: PaperBrief["paperType"];
    profileId: string;
    formatting: FormattingProfile | undefined;
    requirements: PaperBrief["requirements"];
  }> {
    this.governance.requireScope(ctx.auth, "brief:read");
    await this.ensureBudget(ctx);
    const brief = await this.workspace.getBrief(ctx.auth.projectId);
    const project = await this.workspace.requireProject(ctx.auth.projectId);
    const snap = await this.documentService.getSnapshot({
      documentId: project.documentId,
      includeDiagnostics: false,
      documentSecret: project.documentSecret ?? undefined,
    });
    return {
      paperType: brief.paperType,
      profileId: snap.snapshot.profileId,
      formatting: pickProfile(snap.snapshot.profileId, snap.snapshot.profileVersion),
      requirements: brief.requirements,
    };
  }

  async briefListMemories(
    ctx: ToolContext,
    args: {
      category?: MemoryCategory;
      pinnedOnly?: boolean;
      query?: string;
      limit?: number;
    },
  ) {
    this.governance.requireScope(ctx.auth, "memory:read");
    await this.ensureBudget(ctx);
    if (args.category) {
      this.governance.assertMemoryCategoryAllowed(ctx.auth, args.category);
    }
    return this.repo.listMemories(ctx.auth.projectId, {
      category: args.category,
      allowedCategories: ctx.auth.contextPack.allowedMemoryCategories,
      pinnedOnly: args.pinnedOnly,
      query: args.query,
      limit: Math.min(args.limit ?? 30, 100),
    });
  }

  async briefSaveMemory(
    ctx: ToolContext,
    args: {
      category: MemoryCategory;
      content: string;
      rationale?: string;
      pinned?: boolean;
    },
  ) {
    this.governance.requireScope(ctx.auth, "memory:write");
    await this.ensureBudget(ctx);
    this.governance.assertMemoryCategoryAllowed(ctx.auth, args.category);
    const created = await this.repo.createMemory({
      projectId: ctx.auth.projectId,
      category: args.category,
      content: args.content.trim(),
      rationale: (args.rationale ?? "").trim(),
      origin: "agent",
      pinned: args.pinned ?? false,
      reviewed: false,
    });
    await this.eventBus.publish({
      type: "memory_saved",
      projectId: ctx.auth.projectId,
      timestamp: new Date().toISOString(),
      data: { memoryId: created.id, category: created.category, agentLabel: ctx.auth.agentLabel },
    });
    return created;
  }

  async briefListWorkIntents(
    ctx: ToolContext,
    args: { status?: WorkIntentStatus; objectiveId?: string },
  ) {
    this.governance.requireScope(ctx.auth, "brief:read");
    await this.ensureBudget(ctx);
    return this.repo.listWorkIntents(ctx.auth.projectId, args);
  }

  async briefUpsertWorkIntent(
    ctx: ToolContext,
    args: {
      id?: string;
      objectiveId?: string | null;
      targetSectionId?: string | null;
      title: string;
      status: WorkIntentStatus;
      appendTriedQuery?: string;
      lastProposalId?: string | null;
      notes?: string;
    },
  ) {
    if (!ctx.auth.scopes.has("memory:write") && !ctx.auth.scopes.has("doc:propose")) {
      throw new ApiError(
        403,
        "SCOPE_DENIED",
        "Token requires 'memory:write' or 'doc:propose' scope to update work intents.",
      );
    }
    await this.ensureBudget(ctx);
    if (args.targetSectionId) {
      this.governance.assertSectionAllowed(ctx.auth, args.targetSectionId);
    }
    return this.workspace.upsertWorkIntent({
      id: args.id,
      projectId: ctx.auth.projectId,
      objectiveId: args.objectiveId,
      targetSectionId: args.targetSectionId,
      title: args.title,
      status: args.status,
      appendTriedQuery: args.appendTriedQuery,
      lastProposalId: args.lastProposalId,
      notes: args.notes,
    });
  }

  // ---------------------------------------------------------------------------
  // Toolset 2: referat-doc (5 tools)
  // ---------------------------------------------------------------------------

  async docGetOutline(ctx: ToolContext, args: { revision?: number }): Promise<DocumentOutlineView> {
    this.governance.requireScope(ctx.auth, "doc:read");
    await this.ensureBudget(ctx);
    const project = await this.workspace.requireProject(ctx.auth.projectId);
    const outline = await this.getCachedOutline(
      project.documentId,
      args.revision,
      project.documentSecret,
    );
    await this.governance.resetFailuresOnRead(ctx.token.id);

    const allowed = ctx.auth.contextPack.allowedSectionIds;
    if (allowed === null) return outline;
    const allowedSet = new Set(allowed);
    return {
      ...outline,
      sections: outline.sections.filter((s) => allowedSet.has(s.id)),
    };
  }

  async docGetSection(
    ctx: ToolContext,
    args: { sectionId: string; revision?: number; includeNeighbors?: boolean },
  ): Promise<{ section: SectionView; diagnostics: Diagnostic[] }> {
    this.governance.requireScope(ctx.auth, "doc:read");
    await this.ensureBudget(ctx);
    this.governance.assertSectionAllowed(ctx.auth, args.sectionId);
    const project = await this.workspace.requireProject(ctx.auth.projectId);
    const result = await this.documentService.getSection({
      documentId: project.documentId,
      revision: args.revision,
      sectionId: args.sectionId,
      includeNeighbors: args.includeNeighbors ?? false,
      documentSecret: project.documentSecret ?? undefined,
    });
    await this.governance.resetFailuresOnRead(ctx.token.id);
    return result;
  }

  async docGetSnapshot(
    ctx: ToolContext,
    args: { revision?: number; includeDiagnostics?: boolean },
  ): Promise<{ revision: number; snapshot: DocumentSnapshot; diagnostics?: Diagnostic[] }> {
    this.governance.requireScope(ctx.auth, "doc:read");
    await this.ensureBudget(ctx);
    if (ctx.auth.contextPack.allowedSectionIds !== null) {
      throw new ApiError(
        403,
        "CONTEXT_PACK_DENIED",
        "Full snapshot read is disallowed for section-scoped tokens. Use doc_get_outline and doc_get_section.",
      );
    }
    const project = await this.workspace.requireProject(ctx.auth.projectId);
    const res = await this.documentService.getSnapshot({
      documentId: project.documentId,
      revision: args.revision,
      includeDiagnostics: args.includeDiagnostics ?? false,
      documentSecret: project.documentSecret ?? undefined,
    });
    await this.governance.resetFailuresOnRead(ctx.token.id);
    return {
      revision: res.revision,
      snapshot: res.snapshot,
      diagnostics: res.diagnostics,
    };
  }

  async docListProposals(
    ctx: ToolContext,
    args: { status?: "pending" | "stale" | "partially_accepted" | "accepted" | "rejected"; limit?: number },
  ) {
    this.governance.requireScope(ctx.auth, "doc:read");
    await this.ensureBudget(ctx);
    const proposals = await this.repo.listProposals(ctx.auth.projectId, {
      status: args.status,
      limit: Math.min(args.limit ?? 20, 50),
    });
    return proposals.map((p) => ({
      proposalId: p.id,
      status: p.status,
      baseRevision: p.baseRevision,
      rebasedRevision: p.rebasedRevision,
      agentLabel: p.agentLabel,
      summary: p.summary,
      operationCount: p.operations.length,
      conflictNodes: p.conflictNodes,
      userFeedback: p.userFeedback,
      createdAt: p.createdAt,
    }));
  }

  async docProposePatch(
    ctx: ToolContext,
    args: {
      baseRevision: number;
      idempotencyKey?: string;
      summary: string;
      rationale?: string;
      operations: PatchOperation[];
      evidence?: ClaimEvidence[];
    },
  ) {
    this.governance.requireScope(ctx.auth, "doc:propose");
    await this.ensureBudget(ctx);
    this.governance.assertCircuitClosed(ctx.token);
    this.governance.assertProposalBudget(ctx.token);

    const project = await this.workspace.requireProject(ctx.auth.projectId);
    const idempotencyKey = args.idempotencyKey?.trim() || null;

    if (idempotencyKey) {
      const existing = await this.repo.findProposalByIdempotency(
        ctx.auth.projectId,
        ctx.token.id,
        idempotencyKey,
      );
      if (existing) {
        return {
          proposalId: existing.id,
          status: existing.status,
          baseRevision: existing.baseRevision,
          rebasedRevision: existing.rebasedRevision,
          idempotentReplay: true,
          validationPreview: existing.validationPreview,
          lintPreview: existing.lintPreview,
        };
      }
    }

    const evidence = args.evidence ?? [];

    try {
      await this.enforceSectionScopeOnOps(
        ctx.auth,
        project.documentId,
        args.baseRevision,
        project.documentSecret,
        args.operations,
      );

      const { userNoteSourceIds, validVerificationIds } = await this.verifyEvidenceClaims(
        ctx,
        args.operations,
        evidence,
      );

      const glossaryMemories = await this.repo.listMemories(ctx.auth.projectId, {
        category: "glossary",
        limit: 200,
      });

      const preview = await this.documentService.previewPatch({
        documentId: project.documentId,
        baseRevision: args.baseRevision,
        operations: args.operations,
        evidence,
        glossary: glossaryMemories.map((m) => m.content),
        maxDiffRatio: ctx.token.budget.maxDiffRatio,
        userNoteSourceIds,
        validVerificationIds,
        documentSecret: project.documentSecret ?? undefined,
      });

      if (preview.status === "rejected_diff_limit") {
        throw new ApiError(
          400,
          "DIFF_RATIO_EXCEEDED",
          `Diff ratio ${(preview.diffRatio * 100).toFixed(1)}% exceeds budget maxDiffRatio (${((preview.maxDiffRatio ?? ctx.token.budget.maxDiffRatio) * 100).toFixed(1)}%). Split into smaller patches.`,
        );
      }

      if (preview.status === "stale") {
        await this.governance.recordProposalOutcome(ctx.token.id, true, false);
        return {
          status: "stale" as const,
          baseRevision: args.baseRevision,
          currentRevision: preview.currentRevision,
          conflictNodes: preview.conflictNodes ?? [],
          message:
            "Patch conflicted with concurrent edits and could not rebase cleanly. Read updated section/outline before retrying.",
        };
      }

      const proposal = await this.repo.createProposal({
        projectId: ctx.auth.projectId,
        documentId: project.documentId,
        baseRevision: args.baseRevision,
        rebasedRevision: preview.rebasedRevision ?? null,
        idempotencyKey,
        agentLabel: ctx.auth.agentLabel,
        tokenId: ctx.token.id,
        summary: args.summary.trim(),
        rationale: (args.rationale ?? "").trim(),
        operations: args.operations,
        evidence,
        conflictNodes: preview.conflictNodes ?? [],
        validationPreview: preview.validationPreview ?? [],
        lintPreview: preview.lintPreview ?? [],
        status: "pending",
      });

      await this.governance.recordProposalOutcome(ctx.token.id, false, true);
      await this.eventBus.publish({
        type: "proposal_created",
        projectId: ctx.auth.projectId,
        timestamp: new Date().toISOString(),
        data: {
          proposalId: proposal.id,
          agentLabel: ctx.auth.agentLabel,
          summary: proposal.summary,
          operationCount: proposal.operations.length,
        },
      });

      return {
        proposalId: proposal.id,
        status: proposal.status,
        baseRevision: proposal.baseRevision,
        rebasedRevision: proposal.rebasedRevision,
        diffRatio: preview.diffRatio,
        changedBlocks: preview.changedBlocks,
        validationPreview: proposal.validationPreview,
        lintPreview: proposal.lintPreview,
        comments: preview.comments ?? [],
      };
    } catch (err) {
      await this.governance.recordProposalOutcome(ctx.token.id, true, false);
      throw err;
    }
  }

  private async enforceSectionScopeOnOps(
    auth: AgentAuthContext,
    documentId: string,
    baseRevision: number,
    documentSecret: string | null,
    operations: readonly PatchOperation[],
  ): Promise<void> {
    const allowedNodeIds = await this.resolveAllowedNodeIds(
      auth,
      documentId,
      baseRevision,
      documentSecret,
    );
    if (!allowedNodeIds) return;

    for (const op of operations) {
      if (op.op === "update_title_field" || op.op === "update_abstract" || op.op === "upsert_source") {
        throw new ApiError(
          403,
          "CONTEXT_PACK_DENIED",
          `Operation '${op.op}' is disallowed for section-scoped tokens.`,
        );
      }
      if (op.op === "delete_section") {
        this.governance.assertSectionAllowed(auth, op.headingNodeId);
        continue;
      }
      if (op.op === "insert_section") {
        if (!op.afterSectionNodeId) {
          throw new ApiError(
            403,
            "CONTEXT_PACK_DENIED",
            "insert_section requires an allowed afterSectionNodeId on section-scoped tokens.",
          );
        }
        this.governance.assertSectionAllowed(auth, op.afterSectionNodeId);
        continue;
      }
      const targetId = op.op === "insert_after_block" ? op.afterNodeId : op.targetNodeId;
      if (!allowedNodeIds.has(targetId)) {
        throw new ApiError(
          403,
          "CONTEXT_PACK_DENIED",
          `Node '${targetId}' is outside this token's ContextPack allowedSectionIds.`,
        );
      }
    }
  }

  private async verifyEvidenceClaims(
    ctx: ToolContext,
    operations: readonly PatchOperation[],
    evidence: readonly ClaimEvidence[],
  ): Promise<{ userNoteSourceIds: string[]; validVerificationIds: string[] }> {
    const vettedSources = await this.repo.listSources(ctx.auth.projectId, {
      vettingStatus: "vetted",
    });
    const vettedById = new Map(vettedSources.map((s) => [s.id, s]));
    const userNoteSourceIds = vettedSources
      .filter((s) => s.sourceKind === "user_note")
      .map((s) => s.id);

    const hasCitationOps = operations.some(operationContainsCitation);
    if (hasCitationOps && evidence.length === 0) {
      throw new ApiError(
        400,
        "UNVERIFIED_CLAIM_EVIDENCE",
        "Patch contains citation nodes without ClaimEvidence backing. Run sources_verify_quote and attach evidence with verificationId.",
      );
    }

    const verificationIdsToCheck: string[] = [];
    for (const ev of evidence) {
      this.governance.assertSourceAllowed(ctx.auth, ev.sourceId);
      const source = vettedById.get(ev.sourceId);
      if (!source) {
        throw new ApiError(
          400,
          "SOURCE_NOT_VETTED",
          `Evidence references source '${ev.sourceId}' which is missing or not vetted.`,
        );
      }
      if (source.sourceKind === "user_note") {
        continue;
      }
      if (ev.verificationStatus === "unverified" || !ev.verificationId) {
        throw new ApiError(
          400,
          "UNVERIFIED_CLAIM_EVIDENCE",
          `Literature claim against source '${ev.sourceId}' requires a verified server-issued verificationId from sources_verify_quote.`,
        );
      }
      verificationIdsToCheck.push(ev.verificationId);
    }

    const validVerificationIds: string[] = [];
    if (verificationIdsToCheck.length > 0) {
      const verifications = await this.repo.getVerificationsByIds(
        ctx.auth.projectId,
        verificationIdsToCheck,
      );
      const byId = new Map(verifications.map((v) => [v.id, v]));
      for (const ev of evidence) {
        if (!ev.verificationId) continue;
        const record = byId.get(ev.verificationId);
        if (!record || !record.verified || record.sourceId !== ev.sourceId) {
          throw new ApiError(
            400,
            "INVALID_VERIFICATION_ID",
            `verificationId '${ev.verificationId}' is invalid, unverified, or does not match source '${ev.sourceId}'.`,
          );
        }
        validVerificationIds.push(record.id);
      }
    }

    return { userNoteSourceIds, validVerificationIds };
  }

  // ---------------------------------------------------------------------------
  // Toolset 3: referat-sources (4 tools)
  // ---------------------------------------------------------------------------

  async sourcesListVetted(ctx: ToolContext) {
    this.governance.requireScope(ctx.auth, "sources:read");
    await this.ensureBudget(ctx);
    const sources = await this.repo.listSources(ctx.auth.projectId, {
      vettingStatus: "vetted",
      allowedSourceIds: ctx.auth.contextPack.allowedSourceIds,
    });
    return sources.map((s) => ({
      sourceId: s.id,
      sourceKind: s.sourceKind,
      ingestStatus: s.ingestStatus,
      pageCount: s.pageCount,
      bib: {
        type: s.sourceRecord.type,
        authors: s.sourceRecord.authors,
        title: sanitizeUntrustedSourceText(s.sourceRecord.title),
        year: s.sourceRecord.year,
      },
      userNote: s.userNote,
    }));
  }

  async sourcesSearch(
    ctx: ToolContext,
    args: {
      query: string;
      sourceIds?: string[];
      mode?: "hybrid" | "lexical" | "semantic";
      limit?: number;
    },
  ) {
    this.governance.requireScope(ctx.auth, "sources:read");
    await this.ensureBudget(ctx);

    if (args.sourceIds) {
      for (const id of args.sourceIds) {
        this.governance.assertSourceAllowed(ctx.auth, id);
      }
    }

    const requestedMode = args.mode ?? "hybrid";
    let effectiveMode = requestedMode;
    let queryEmbedding: number[] | null = null;

    if (requestedMode !== "lexical") {
      try {
        queryEmbedding = await this.sourceIngest.embedQuery(args.query);
      } catch (err) {
        if (requestedMode === "semantic") {
          throw err;
        }
        effectiveMode = "lexical";
      }
    }

    const hits = await this.repo.searchVettedExcerpts({
      projectId: ctx.auth.projectId,
      query: args.query,
      queryEmbedding,
      mode: effectiveMode,
      allowedSourceIds: ctx.auth.contextPack.allowedSourceIds,
      requestedSourceIds: args.sourceIds,
      limit: Math.min(args.limit ?? 8, 20),
    });

    const vettedSources = await this.repo.listSources(ctx.auth.projectId, {
      vettingStatus: "vetted",
      allowedSourceIds: ctx.auth.contextPack.allowedSourceIds,
    });
    const titleById = new Map(vettedSources.map((s) => [s.id, s.sourceRecord.title]));

    return {
      modeUsed: effectiveMode,
      hits: hits.map((h) =>
        wrapUntrustedExcerpt({
          sourceId: h.sourceId,
          excerptId: h.excerptId,
          title: titleById.get(h.sourceId),
          page: h.pageNumber,
          score: Number(h.score.toFixed(4)),
          text: h.text,
        }),
      ),
    };
  }

  async sourcesReadPassage(
    ctx: ToolContext,
    args: { sourceId: string; page: number; window?: 0 | 1 },
  ) {
    this.governance.requireScope(ctx.auth, "sources:read");
    await this.ensureBudget(ctx);
    this.governance.assertSourceAllowed(ctx.auth, args.sourceId);

    const source = await this.repo.getSource(ctx.auth.projectId, args.sourceId);
    if (!source || source.vettingStatus !== "vetted") {
      throw new ApiError(
        404,
        "SOURCE_NOT_VETTED",
        `Source '${args.sourceId}' not found or not vetted.`,
      );
    }

    const passages = await this.repo.getSourcePassage({
      projectId: ctx.auth.projectId,
      sourceId: args.sourceId,
      page: args.page,
      window: args.window ?? 0,
    });

    return {
      sourceId: args.sourceId,
      requestedPage: args.page,
      passages: passages.map((p) =>
        wrapUntrustedExcerpt({
          sourceId: p.sourceId,
          excerptId: p.id,
          title: source.sourceRecord.title,
          page: p.pageNumber,
          text: p.text,
        }),
      ),
    };
  }

  async sourcesVerifyQuote(
    ctx: ToolContext,
    args: {
      sourceId: string;
      quoteText: string;
      claimedPage?: number;
      pageWindow?: number;
    },
  ) {
    this.governance.requireScope(ctx.auth, "sources:read");
    await this.ensureBudget(ctx);
    this.governance.assertSourceAllowed(ctx.auth, args.sourceId);

    const source = await this.repo.getSource(ctx.auth.projectId, args.sourceId);
    if (!source || source.vettingStatus !== "vetted") {
      throw new ApiError(
        404,
        "SOURCE_NOT_VETTED",
        `Source '${args.sourceId}' not found or not vetted.`,
      );
    }

    let verifyRes: {
      verified: boolean;
      exact: boolean;
      matchScore: number;
      matchMethod: string;
      pageNumber: number | null;
      snippet: string | null;
      bbox: number[][] | null;
    };

    if (source.storageKey) {
      const remote = await this.sourceIngest.verifyQuote({
        storageKey: source.storageKey,
        quoteText: args.quoteText,
        claimedPage: args.claimedPage,
        pageWindow: args.pageWindow ?? 1,
      });
      verifyRes = {
        verified: remote.verified,
        exact: remote.exact,
        matchScore: remote.match_score,
        matchMethod: remote.match_method,
        pageNumber: remote.page ?? null,
        snippet: remote.snippet ? sanitizeUntrustedSourceText(remote.snippet) : null,
        bbox: remote.bbox ?? null,
      };
    } else {
      const passages = await this.repo.getSourcePassage({
        projectId: ctx.auth.projectId,
        sourceId: source.id,
        page: args.claimedPage ?? 1,
        window: 1,
      });
      const normQuote = normalizeForQuoteMatch(args.quoteText);
      const matched = passages.find((p) =>
        normalizeForQuoteMatch(p.text).includes(normQuote),
      );
      verifyRes = matched
        ? {
            verified: normQuote.length >= 6,
            exact: true,
            matchScore: 1,
            matchMethod: "inline_substring",
            pageNumber: matched.pageNumber,
            snippet: sanitizeUntrustedSourceText(matched.text.slice(0, 400)),
            bbox: matched.bbox,
          }
        : {
            verified: false,
            exact: false,
            matchScore: 0,
            matchMethod: "inline_substring",
            pageNumber: null,
            snippet: null,
            bbox: null,
          };
    }

    const stored = await this.repo.createVerification({
      projectId: ctx.auth.projectId,
      sourceId: args.sourceId,
      quoteText: args.quoteText,
      claimedPage: args.claimedPage ?? null,
      verified: verifyRes.verified,
      exact: verifyRes.exact,
      matchScore: verifyRes.matchScore,
      matchMethod: verifyRes.matchMethod,
      pageNumber: verifyRes.pageNumber,
      snippet: verifyRes.snippet,
      bbox: verifyRes.bbox,
    });

    return {
      verificationId: stored.id,
      sourceId: stored.sourceId,
      verified: stored.verified,
      exact: stored.exact,
      matchScore: stored.matchScore,
      matchMethod: stored.matchMethod,
      pageNumber: stored.pageNumber,
      evidenceEnvelope: stored.snippet
        ? wrapUntrustedExcerpt({
            sourceId: stored.sourceId,
            page: stored.pageNumber ?? undefined,
            score: stored.matchScore,
            text: stored.snippet,
          })
        : null,
    };
  }

  // ---------------------------------------------------------------------------
  // Toolset 4: referat-verify (3 tools)
  // ---------------------------------------------------------------------------

  async verifyGostCompliance(ctx: ToolContext, args: { revision?: number }) {
    this.governance.requireScope(ctx.auth, "verify:run");
    await this.ensureBudget(ctx);
    const project = await this.workspace.requireProject(ctx.auth.projectId);
    const { revision, diagnostics } = await this.getCachedDiagnostics(
      project.documentId,
      args.revision,
      project.documentSecret,
    );
    const allowedNodes = await this.resolveAllowedNodeIds(
      ctx.auth,
      project.documentId,
      revision,
      project.documentSecret,
    );
    const filtered = filterDiagnosticsByAllowedNodeIds(diagnostics, allowedNodes);
    return {
      revision,
      errorCount: filtered.filter((d) => d.severity === "error" && !d.acknowledged).length,
      warningCount: filtered.filter((d) => d.severity === "warning" && !d.acknowledged).length,
      diagnostics: filtered,
    };
  }

  async verifyLint(
    ctx: ToolContext,
    args: {
      revision?: number;
      targetNodeIds?: string[];
      katex?: boolean;
      typograf?: boolean;
      spell?: boolean;
      grammar?: boolean;
    },
  ) {
    this.governance.requireScope(ctx.auth, "verify:run");
    await this.ensureBudget(ctx);

    const project = await this.workspace.requireProject(ctx.auth.projectId);
    const allowedNodes = await this.resolveAllowedNodeIds(
      ctx.auth,
      project.documentId,
      args.revision,
      project.documentSecret,
    );

    if (args.targetNodeIds && allowedNodes) {
      for (const id of args.targetNodeIds) {
        if (!allowedNodes.has(id)) {
          throw new ApiError(
            403,
            "CONTEXT_PACK_DENIED",
            `targetNodeId '${id}' is outside allowedSectionIds.`,
          );
        }
      }
    }

    const lintRes = await this.workspace.runProjectLint(ctx.auth.projectId, {
      revision: args.revision,
      targetNodeIds: args.targetNodeIds,
      katex: args.katex,
      typograf: args.typograf,
      spell: args.spell,
      grammar: args.grammar,
    });

    const issues = allowedNodes
      ? lintRes.issues.filter((i) => allowedNodes.has(i.nodeId))
      : lintRes.issues;

    return {
      revision: lintRes.revision,
      issueCount: issues.length,
      issues,
    };
  }

  async verifyRenderCheck(ctx: ToolContext, args: { revision?: number }) {
    this.governance.requireScope(ctx.auth, "render:preview");
    await this.ensureBudget(ctx);
    await this.governance.consumeRenderCheck(ctx.token);

    const project = await this.workspace.requireProject(ctx.auth.projectId);
    const snapRes = await this.documentService.getSnapshot({
      documentId: project.documentId,
      revision: args.revision,
      includeDiagnostics: false,
      documentSecret: project.documentSecret ?? undefined,
    });

    const submit = await this.documentService.renderSubmit({
      documentId: project.documentId,
      revision: snapRes.revision,
      snapshot: snapRes.snapshot,
      documentSecret: project.documentSecret ?? undefined,
    });

    const deadline = Date.now() + this.renderPollTimeoutMs;
    while (Date.now() < deadline) {
      const status = await this.documentService.renderStatus({
        jobId: submit.jobId,
        jobSecret: submit.jobSecret,
      });
      if (status.status === "succeeded" || status.status === "failed") {
        return {
          jobId: status.jobId,
          revision: status.revision,
          status: status.status,
          pdfByteLength: status.pdfByteLength ?? null,
          pdfSha256: status.pdfSha256 ?? null,
          error: status.error ?? null,
        };
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 150));
    }

    return {
      jobId: submit.jobId,
      revision: snapRes.revision,
      status: "timed_out" as const,
      pdfByteLength: null,
      pdfSha256: null,
      error: {
        code: "RENDER_TIMEOUT",
        message: "Render check did not finish within renderPollTimeoutMs.",
      },
    };
  }

  // ---------------------------------------------------------------------------
  // Resources & Prompts Helpers
  // ---------------------------------------------------------------------------

  async readInstructionsResource(ctx: ToolContext): Promise<string> {
    this.governance.requireScope(ctx.auth, "brief:read");
    const brief = await this.workspace.getBrief(ctx.auth.projectId);
    return this.skillsLoader.buildProjectInstructions(brief);
  }

  async readBriefResource(ctx: ToolContext): Promise<PaperBrief> {
    this.governance.requireScope(ctx.auth, "brief:read");
    return this.workspace.getBrief(ctx.auth.projectId);
  }

  async readOutlineResource(ctx: ToolContext): Promise<DocumentOutlineView> {
    return this.docGetOutline(ctx, {});
  }

  readSkillResource(name: string): string {
    return this.skillsLoader.getSkill(name).content;
  }

  async buildPrompt(
    ctx: ToolContext,
    promptName:
      | "referat-plan"
      | "referat-draft-section"
      | "referat-audit-gost"
      | "referat-review-citations",
    args: { sectionId?: string },
  ): Promise<Array<{ role: "user"; text: string }>> {
    const brief = await this.workspace.getBrief(ctx.auth.projectId);
    const project = await this.workspace.requireProject(ctx.auth.projectId);
    const outline = await this.getCachedOutline(
      project.documentId,
      undefined,
      project.documentSecret,
    );

    if (promptName === "referat-plan") {
      return [
        {
          role: "user",
          text: [
            `Build a section plan for Russian academic paper (${brief.paperType}) on topic: "${brief.topic}".`,
            `Aim: ${brief.aim || "(not set)"}`,
            `Current outline sections (${outline.sections.length}): ${outline.sections.map((s) => `${s.id}: ${s.heading}`).join("; ")}`,
            "Load `referat://skills/gost-structure` before proposing new sections via `doc_propose_patch` and record tasks with `brief_upsert_work_intent`.",
          ].join("\n"),
        },
      ];
    }

    if (promptName === "referat-draft-section") {
      const targetSec = args.sectionId ?? outline.sections[0]?.id ?? "(unspecified)";
      return [
        {
          role: "user",
          text: [
            `Draft Russian academic content for section '${targetSec}' on topic "${brief.topic}".`,
            "1. Read `doc_get_section` and `brief_list_memories` (`glossary`, `rejected_claim`).",
            "2. Search vetted sources via `sources_search` and verify verbatim quotes via `sources_verify_quote`.",
            "3. Load `referat://skills/russian-academic-style` and `referat://skills/citation-grounding` as needed.",
            "4. Submit changes via `doc_propose_patch` with `verificationId`s and then run `verify_lint`.",
          ].join("\n"),
        },
      ];
    }

    if (promptName === "referat-audit-gost") {
      return [
        {
          role: "user",
          text: [
            `Audit GOST 7.32-2017 / typography / XeLaTeX readiness for paper "${brief.topic}" (revision ${outline.rev}).`,
            "Run `verify_gost_compliance`, `verify_lint`, and `verify_render_check`.",
            "Load `referat://skills/gost-structure` and `referat://skills/math-and-tables` only if structural or formula errors appear.",
          ].join("\n"),
        },
      ];
    }

    return [
      {
        role: "user",
        text: [
          `Review all citations and evidence bindings in paper "${brief.topic}".`,
          "1. Inspect sections with `doc_get_section` and `sources_list_vetted`.",
          "2. Verify every factual quote via `sources_verify_quote` and confirm page bounds.",
          "3. Flag unverified claims via `doc_propose_patch` (`add_comment`) or replace with verified `verificationId` evidence.",
        ].join("\n"),
      },
    ];
  }
}
