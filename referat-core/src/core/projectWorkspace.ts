import { createHash, randomUUID } from "node:crypto";

import {
  BUILTIN_PROFILES,
  CURRENT_SCHEMA_VERSION,
  createDefaultAbstract,
  createDefaultTitlePage,
  extractPlainText,
  generateStableId,
  type DeterministicLintIssue,
  type DocumentSnapshot,
  type DocNode,
  type PaperType,
  type SourceRecord,
} from "@referat-ai/document-model";

import type {
  IArtifactStore,
  IDocumentServiceClient,
  IEventBus,
  IIngestQueue,
  ILanguageToolClient,
  ISourceIngestClient,
} from "../ports/clients.ts";
import type { IReferatRepository, UpdateBriefInput, UpsertWorkIntentInput } from "../model/repository.ts";
import type {
  AgentProposalRecord,
  AgentTokenRecord,
  MemoryCategory,
  PaperBrief,
  ProjectMemoryRecord,
  ProjectRecord,
  ProjectSourceRecord,
  ProposalStatus,
  SourceKind,
  TokenBudgetPolicy,
  TokenContextPack,
  TokenScope,
  VettingStatus,
  WorkIntentRecord,
  WorkIntentStatus,
} from "../types/domain.ts";
import { DEFAULT_TOKEN_BUDGET } from "../types/domain.ts";
import { ApiError } from "../errors.ts";
import type { AppLogger } from "../logger.ts";
import {
  generatePlaintextToken,
  hashToken,
  mergeBudgetPolicy,
  normalizeContextPack,
} from "./tokenGovernance.ts";
import {
  estimateCyrillicTokens,
  estimateJsonTokens,
  sanitizeUntrustedSourceText,
} from "./untrustedBoundary.ts";

function buildDefaultAcademicSnapshot(
  documentId: string,
  title: string,
  paperType: PaperType,
): DocumentSnapshot {
  const defaultProfile = BUILTIN_PROFILES[0];
  const profileId = defaultProfile ? defaultProfile.id : "spbstu-gost-7-32";
  const profileVersion = defaultProfile ? defaultProfile.version : "1.0.0";
  const titlePage = { ...createDefaultTitlePage(), title };

  const content: DocNode = {
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { id: generateStableId("sec"), level: 1 },
        content: [{ type: "text", text: "ВВЕДЕНИЕ" }],
      },
      {
        type: "paragraph",
        attrs: { id: generateStableId("p") },
        content: [],
      },
      {
        type: "heading",
        attrs: { id: generateStableId("sec"), level: 1 },
        content: [{ type: "text", text: "ЗАКЛЮЧЕНИЕ" }],
      },
      {
        type: "paragraph",
        attrs: { id: generateStableId("p") },
        content: [],
      },
    ],
  };

  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    documentId,
    revision: 0,
    language: "ru",
    paperType,
    profileId,
    profileVersion,
    titlePage,
    abstract: createDefaultAbstract(),
    content,
    sources: [],
    attachments: [],
    acknowledgedWarnings: [],
    updatedAt: new Date().toISOString(),
  };
}

function mapSourceTypeToDocumentModel(
  kind: "book" | "article" | "web" | "standard" | "other",
): SourceRecord["type"] {
  return kind;
}

function collectParagraphTextNodes(node: DocNode, out: Array<{ id: string; text: string }>): void {
  if (node.type === "paragraph" || node.type === "heading") {
    const id = typeof node.attrs?.id === "string" ? node.attrs.id : "";
    const text = extractPlainText(node).trim();
    if (id && text) {
      out.push({ id, text });
    }
    return;
  }
  if (!node.content) return;
  for (const child of node.content) {
    collectParagraphTextNodes(child, out);
  }
}

export interface ProjectWorkspaceDeps {
  repo: IReferatRepository;
  documentService: IDocumentServiceClient;
  sourceIngest: ISourceIngestClient;
  languageTool?: ILanguageToolClient;
  eventBus: IEventBus;
  ingestQueue: IIngestQueue;
  artifactStore: IArtifactStore;
  secretHmacKey: string;
  logger: AppLogger;
}

/**
 * Deep module orchestrating human & REST workspace operations:
 * project creation, brief & memory management, source staging/ingest/vetting,
 * scoped token minting with Cyrillic token previews, proposal acceptance/rejection,
 * and project-wide linting.
 */
export class ProjectWorkspace {
  private readonly repo: IReferatRepository;
  private readonly documentService: IDocumentServiceClient;
  private readonly sourceIngest: ISourceIngestClient;
  private readonly languageTool?: ILanguageToolClient;
  private readonly eventBus: IEventBus;
  private readonly ingestQueue: IIngestQueue;
  private readonly artifactStore: IArtifactStore;
  private readonly secretHmacKey: string;
  private readonly logger: AppLogger;

  constructor(deps: ProjectWorkspaceDeps) {
    this.repo = deps.repo;
    this.documentService = deps.documentService;
    this.sourceIngest = deps.sourceIngest;
    this.languageTool = deps.languageTool;
    this.eventBus = deps.eventBus;
    this.ingestQueue = deps.ingestQueue;
    this.artifactStore = deps.artifactStore;
    this.secretHmacKey = deps.secretHmacKey;
    this.logger = deps.logger;
  }

  async createProject(input: {
    ownerId?: string;
    title: string;
    paperType?: PaperType;
    topic?: string;
    initialSnapshot?: DocumentSnapshot;
  }): Promise<{ project: ProjectRecord; brief: PaperBrief; revision: number }> {
    const projectId = randomUUID();
    const documentId = randomUUID();
    const paperType = input.paperType ?? "referat";
    const snapshot = input.initialSnapshot
      ? { ...input.initialSnapshot, documentId }
      : buildDefaultAcademicSnapshot(documentId, input.title, paperType);

    const saved = await this.documentService.save({
      documentId,
      baseRevision: null,
      snapshot,
      idempotencyKey: `create-project-${projectId}`,
    });

    const created = await this.repo.createProject({
      id: projectId,
      ownerId: input.ownerId ?? "local-user",
      documentId,
      documentSecret: saved.documentSecret ?? null,
      title: input.title,
      paperType,
      topic: input.topic ?? input.title,
    });

    await this.eventBus.publish({
      type: "project_created",
      projectId: created.project.id,
      timestamp: new Date().toISOString(),
      data: { documentId, title: created.project.title },
    });

    return {
      project: created.project,
      brief: created.brief,
      revision: saved.revision,
    };
  }

  async requireProject(projectId: string): Promise<ProjectRecord> {
    const project = await this.repo.getProject(projectId);
    if (!project) {
      throw new ApiError(404, "PROJECT_NOT_FOUND", `Project '${projectId}' not found.`);
    }
    return project;
  }

  listProjects(ownerId?: string): Promise<ProjectRecord[]> {
    return this.repo.listProjects(ownerId);
  }

  async getBrief(projectId: string): Promise<PaperBrief> {
    await this.requireProject(projectId);
    const brief = await this.repo.getBrief(projectId);
    if (!brief) {
      throw new ApiError(404, "BRIEF_NOT_FOUND", `Brief for project '${projectId}' not found.`);
    }
    return brief;
  }

  async updateBrief(projectId: string, patch: UpdateBriefInput): Promise<PaperBrief> {
    await this.requireProject(projectId);
    const updated = await this.repo.updateBrief(projectId, patch);
    if (!updated) {
      throw new ApiError(404, "BRIEF_NOT_FOUND", `Brief for project '${projectId}' not found.`);
    }
    await this.eventBus.publish({
      type: "brief_updated",
      projectId,
      timestamp: new Date().toISOString(),
    });
    return updated;
  }

  async stageUploadedSource(input: {
    projectId: string;
    sourceKind?: SourceKind;
    filename: string;
    mimeType: string;
    bytes: Uint8Array;
    title?: string;
    authors?: string;
    year?: string;
    userNote?: string;
    vettingStatus?: VettingStatus;
  }): Promise<ProjectSourceRecord> {
    await this.requireProject(input.projectId);
    const sourceId = randomUUID();
    const safeFilename = input.filename.replace(/[^a-zA-Z0-9._-]/g, "_") || "source.bin";
    const storageKey = `${input.projectId}/${sourceId}/${safeFilename}`;
    await this.artifactStore.putFile(storageKey, input.bytes);

    const sha256 = createHash("sha256").update(input.bytes).digest("hex");
    const sourceRecord: SourceRecord = {
      id: sourceId,
      type: "other",
      authors: input.authors ?? "",
      title: input.title ?? input.filename,
      year: input.year ?? "",
    };

    const created = await this.repo.createSource({
      id: sourceId,
      projectId: input.projectId,
      sourceKind: input.sourceKind ?? "literature",
      sourceRecord,
      storageKey,
      mimeType: input.mimeType,
      sha256,
      ingestStatus: "queued",
      vettingStatus: input.vettingStatus ?? "staged",
      userNote: input.userNote ?? "",
    });

    await this.ingestQueue.enqueueSourceIngest(input.projectId, sourceId);
    await this.eventBus.publish({
      type: "source_staged",
      projectId: input.projectId,
      timestamp: new Date().toISOString(),
      data: { sourceId, filename: input.filename },
    });

    return created;
  }

  async createInlineSource(input: {
    projectId: string;
    sourceKind?: SourceKind;
    title: string;
    text: string;
    authors?: string;
    year?: string;
    url?: string;
    userNote?: string;
    vettingStatus?: VettingStatus;
  }): Promise<ProjectSourceRecord> {
    await this.requireProject(input.projectId);
    const sourceId = randomUUID();
    const sourceKind = input.sourceKind ?? "user_note";
    const initialRecord: SourceRecord = {
      id: sourceId,
      type: input.url ? "web" : "other",
      authors: input.authors ?? "",
      title: input.title,
      year: input.year ?? String(new Date().getFullYear()),
      url: input.url,
    };

    const created = await this.repo.createSource({
      id: sourceId,
      projectId: input.projectId,
      sourceKind,
      sourceRecord: initialRecord,
      storageKey: null,
      mimeType: "text/plain",
      sha256: createHash("sha256").update(input.text, "utf8").digest("hex"),
      ingestStatus: "processing",
      vettingStatus: input.vettingStatus ?? "vetted",
      userNote: input.userNote ?? "",
    });

    try {
      const result = await this.sourceIngest.ingest({
        text: input.text,
        mimeType: "text/plain",
        sourceKind,
        filename: `${input.title}.txt`,
      });
      const completed = await this.finishSourceIngest(created, result);
      return completed;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.repo.failSourceIngest(input.projectId, sourceId, msg);
      throw err;
    }
  }

  async handleIngestJob(payload: { projectId: string; sourceId: string }): Promise<void> {
    const source = await this.repo.getSource(payload.projectId, payload.sourceId);
    if (!source) return;

    await this.repo.markSourceIngestProcessing(payload.projectId, payload.sourceId);
    try {
      const result = await this.sourceIngest.ingest({
        storageKey: source.storageKey ?? undefined,
        mimeType: source.mimeType ?? undefined,
        sourceKind: source.sourceKind,
        filename: source.sourceRecord.title,
      });
      await this.finishSourceIngest(source, result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn({ projectId: payload.projectId, sourceId: payload.sourceId, err: msg }, "Source ingest failed");
      await this.repo.failSourceIngest(payload.projectId, payload.sourceId, msg);
    }
  }

  private async finishSourceIngest(
    existing: ProjectSourceRecord,
    result: Awaited<ReturnType<ISourceIngestClient["ingest"]>>,
  ): Promise<ProjectSourceRecord> {
    const mergedRecord: SourceRecord = {
      ...existing.sourceRecord,
      type:
        existing.sourceRecord.type === "other"
          ? mapSourceTypeToDocumentModel(result.metadata.type)
          : existing.sourceRecord.type,
      authors: existing.sourceRecord.authors || result.metadata.authors || "",
      title: existing.sourceRecord.title || result.metadata.title || "Untitled Source",
      year: existing.sourceRecord.year || result.metadata.year || "",
      publisherOrJournal:
        existing.sourceRecord.publisherOrJournal ?? result.metadata.publisher_or_journal ?? undefined,
      city: existing.sourceRecord.city ?? result.metadata.city ?? undefined,
      pages: existing.sourceRecord.pages ?? result.metadata.pages ?? undefined,
      url: existing.sourceRecord.url ?? result.metadata.url ?? undefined,
    };

    const completed = await this.repo.completeSourceIngest({
      sourceId: existing.id,
      projectId: existing.projectId,
      sourceRecord: mergedRecord,
      sha256: result.sha256,
      mimeType: result.mime_type,
      pageCount: result.page_count,
      ocrUsed: result.ocr_used,
      warnings: result.warnings,
      excerpts: result.excerpts.map((ex) => ({
        chunkIndex: ex.chunk_index,
        pageNumber: ex.page_number,
        sectionHeading: ex.section_heading ? sanitizeUntrustedSourceText(ex.section_heading) : null,
        headings: ex.headings.map((h) => sanitizeUntrustedSourceText(h)),
        charStart: ex.char_start,
        charEnd: ex.char_end,
        text: sanitizeUntrustedSourceText(ex.text),
        embedding: ex.embedding,
        bbox: ex.bbox ?? null,
      })),
    });

    if (!completed) {
      throw new ApiError(404, "SOURCE_NOT_FOUND", `Source '${existing.id}' disappeared during ingest.`);
    }

    await this.eventBus.publish({
      type: "source_ingested",
      projectId: existing.projectId,
      timestamp: new Date().toISOString(),
      data: {
        sourceId: completed.id,
        pageCount: completed.pageCount,
        excerptCount: result.excerpts.length,
      },
    });
    return completed;
  }

  async listSources(
    projectId: string,
    filter?: { vettingStatus?: VettingStatus; kind?: SourceKind },
  ): Promise<ProjectSourceRecord[]> {
    await this.requireProject(projectId);
    return this.repo.listSources(projectId, filter);
  }

  async updateSource(
    projectId: string,
    sourceId: string,
    patch: {
      vettingStatus?: VettingStatus;
      userNote?: string;
      sourceRecord?: SourceRecord;
    },
  ): Promise<ProjectSourceRecord> {
    await this.requireProject(projectId);
    const updated = await this.repo.updateSource(projectId, sourceId, patch);
    if (!updated) {
      throw new ApiError(404, "SOURCE_NOT_FOUND", `Source '${sourceId}' not found.`);
    }
    if (patch.vettingStatus !== undefined) {
      await this.eventBus.publish({
        type: "source_vetting_changed",
        projectId,
        timestamp: new Date().toISOString(),
        data: { sourceId, vettingStatus: patch.vettingStatus },
      });
    }
    return updated;
  }

  async deleteSource(projectId: string, sourceId: string): Promise<void> {
    await this.requireProject(projectId);
    const source = await this.repo.getSource(projectId, sourceId);
    if (!source) {
      throw new ApiError(404, "SOURCE_NOT_FOUND", `Source '${sourceId}' not found.`);
    }
    await this.repo.deleteSource(projectId, sourceId);
    if (source.storageKey) {
      await this.artifactStore.deleteFile(source.storageKey);
    }
  }

  async listMemories(
    projectId: string,
    filter?: { category?: MemoryCategory; pinnedOnly?: boolean; query?: string },
  ): Promise<ProjectMemoryRecord[]> {
    await this.requireProject(projectId);
    return this.repo.listMemories(projectId, filter);
  }

  async createMemory(input: {
    projectId: string;
    category: MemoryCategory;
    content: string;
    rationale?: string;
    pinned?: boolean;
    reviewed?: boolean;
  }): Promise<ProjectMemoryRecord> {
    await this.requireProject(input.projectId);
    const created = await this.repo.createMemory({
      projectId: input.projectId,
      category: input.category,
      content: input.content,
      rationale: input.rationale ?? "",
      origin: "user",
      pinned: input.pinned ?? false,
      reviewed: input.reviewed ?? true,
    });
    await this.eventBus.publish({
      type: "memory_saved",
      projectId: input.projectId,
      timestamp: new Date().toISOString(),
      data: { memoryId: created.id, category: created.category },
    });
    return created;
  }

  async updateMemory(
    projectId: string,
    memoryId: string,
    patch: {
      category?: MemoryCategory;
      content?: string;
      rationale?: string;
      pinned?: boolean;
      reviewed?: boolean;
    },
  ): Promise<ProjectMemoryRecord> {
    await this.requireProject(projectId);
    const updated = await this.repo.updateMemory(projectId, memoryId, patch);
    if (!updated) {
      throw new ApiError(404, "MEMORY_NOT_FOUND", `Memory '${memoryId}' not found.`);
    }
    return updated;
  }

  async deleteMemory(projectId: string, memoryId: string): Promise<void> {
    await this.requireProject(projectId);
    const deleted = await this.repo.deleteMemory(projectId, memoryId);
    if (!deleted) {
      throw new ApiError(404, "MEMORY_NOT_FOUND", `Memory '${memoryId}' not found.`);
    }
  }

  async exportMemories(projectId: string): Promise<{
    projectId: string;
    exportedAt: string;
    memories: ProjectMemoryRecord[];
  }> {
    await this.requireProject(projectId);
    const memories = await this.repo.listMemories(projectId, { limit: 500 });
    return {
      projectId,
      exportedAt: new Date().toISOString(),
      memories,
    };
  }

  async importMemories(
    projectId: string,
    items: Array<{
      category: MemoryCategory;
      content: string;
      rationale?: string;
      pinned?: boolean;
    }>,
  ): Promise<ProjectMemoryRecord[]> {
    await this.requireProject(projectId);
    const created: ProjectMemoryRecord[] = [];
    for (const item of items) {
      const mem = await this.repo.createMemory({
        projectId,
        category: item.category,
        content: item.content,
        rationale: item.rationale ?? "Imported memory",
        origin: "user",
        pinned: item.pinned ?? false,
        reviewed: true,
      });
      created.push(mem);
    }
    return created;
  }

  async listWorkIntents(
    projectId: string,
    filter?: { status?: WorkIntentStatus; objectiveId?: string },
  ): Promise<WorkIntentRecord[]> {
    await this.requireProject(projectId);
    return this.repo.listWorkIntents(projectId, filter);
  }

  async upsertWorkIntent(input: UpsertWorkIntentInput): Promise<WorkIntentRecord> {
    await this.requireProject(input.projectId);
    const record = await this.repo.upsertWorkIntent(input);
    await this.eventBus.publish({
      type: "work_intent_updated",
      projectId: input.projectId,
      timestamp: new Date().toISOString(),
      data: { intentId: record.id, status: record.status },
    });
    return record;
  }

  async mintToken(input: {
    projectId: string;
    userId?: string;
    label: string;
    scopes: TokenScope[];
    contextPack?: Partial<TokenContextPack>;
    budget?: Partial<TokenBudgetPolicy>;
    ttlHours?: number;
  }): Promise<{
    token: AgentTokenRecord;
    plaintextToken: string;
    tokenBudgetPreview: {
      briefTokens: number;
      outlineTokens: number;
      pinnedMemoryTokens: number;
      vettedSourceCatalogTokens: number;
      totalEstimatedTokens: number;
    };
  }> {
    const project = await this.requireProject(input.projectId);
    const brief = await this.getBrief(input.projectId);
    const plaintextToken = generatePlaintextToken();
    const tokenHash = hashToken(plaintextToken, this.secretHmacKey);
    const contextPack = normalizeContextPack(input.contextPack);
    const budget = mergeBudgetPolicy(DEFAULT_TOKEN_BUDGET, input.budget);
    const ttlMs = Math.max(1, input.ttlHours ?? 24) * 3600 * 1000;
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();

    const record = await this.repo.createToken({
      projectId: input.projectId,
      userId: input.userId ?? project.ownerId,
      label: input.label,
      tokenHash,
      scopes: [...new Set(input.scopes)],
      contextPack,
      budget,
      expiresAt,
    });

    const [outline, memories, sources] = await Promise.all([
      this.documentService
        .getOutline({
          documentId: project.documentId,
          includeWordCounts: true,
          includeDiagCounts: true,
          documentSecret: project.documentSecret ?? undefined,
        })
        .catch(() => null),
      this.repo.listMemories(input.projectId, {
        pinnedOnly: true,
        allowedCategories: contextPack.allowedMemoryCategories,
        limit: 20,
      }),
      this.repo.listSources(input.projectId, {
        vettingStatus: "vetted",
        allowedSourceIds: contextPack.allowedSourceIds,
      }),
    ]);

    const briefTokens = estimateJsonTokens(brief);
    const outlineTokens = outline ? estimateJsonTokens(outline) : 0;
    const pinnedMemoryTokens = estimateJsonTokens(memories);
    const vettedSourceCatalogTokens = estimateJsonTokens(
      sources.map((s) => ({
        id: s.id,
        kind: s.sourceKind,
        title: s.sourceRecord.title,
        authors: s.sourceRecord.authors,
        year: s.sourceRecord.year,
      })),
    );

    return {
      token: record,
      plaintextToken,
      tokenBudgetPreview: {
        briefTokens,
        outlineTokens,
        pinnedMemoryTokens,
        vettedSourceCatalogTokens,
        totalEstimatedTokens:
          briefTokens + outlineTokens + pinnedMemoryTokens + vettedSourceCatalogTokens,
      },
    };
  }

  async listTokens(projectId: string): Promise<AgentTokenRecord[]> {
    await this.requireProject(projectId);
    return this.repo.listTokens(projectId);
  }

  async revokeToken(projectId: string, tokenId: string): Promise<void> {
    await this.requireProject(projectId);
    const revoked = await this.repo.revokeToken(projectId, tokenId);
    if (!revoked) {
      throw new ApiError(404, "TOKEN_NOT_FOUND", `Token '${tokenId}' not found.`);
    }
  }

  async listProposals(
    projectId: string,
    filter?: { status?: ProposalStatus; limit?: number },
  ): Promise<AgentProposalRecord[]> {
    await this.requireProject(projectId);
    return this.repo.listProposals(projectId, filter);
  }

  async acceptProposal(
    projectId: string,
    proposalId: string,
    selectedIndices?: number[],
  ): Promise<
    | {
        conflict: false;
        proposal: AgentProposalRecord;
        revision: number;
      }
    | {
        conflict: true;
        serverRevision: number;
        conflictNodes: string[];
        proposal: AgentProposalRecord;
      }
  > {
    const project = await this.requireProject(projectId);
    const proposal = await this.repo.getProposal(projectId, proposalId);
    if (!proposal) {
      throw new ApiError(404, "PROPOSAL_NOT_FOUND", `Proposal '${proposalId}' not found.`);
    }
    if (proposal.status === "accepted" || proposal.status === "rejected") {
      throw new ApiError(
        409,
        "PROPOSAL_FINALIZED",
        `Proposal '${proposalId}' is already '${proposal.status}'.`,
      );
    }

    const [glossaryMemories, userNotes, verifications] = await Promise.all([
      this.repo.listMemories(projectId, { category: "glossary", limit: 100 }),
      this.repo.listSources(projectId, { vettingStatus: "vetted", kind: "user_note" }),
      this.repo.getVerificationsByIds(
        projectId,
        proposal.evidence
          .map((e) => e.verificationId)
          .filter((v): v is string => typeof v === "string" && v.length > 0),
      ),
    ]);

    const glossary = glossaryMemories.map((m) => m.content);
    const userNoteSourceIds = userNotes.map((s) => s.id);
    const validVerificationIds = verifications.filter((v) => v.verified).map((v) => v.id);

    const baseRev = proposal.rebasedRevision ?? proposal.baseRevision;
    const applyRes = await this.documentService.applyPatch({
      documentId: project.documentId,
      baseRevision: baseRev,
      operations: proposal.operations,
      evidence: proposal.evidence,
      selectedIndices,
      glossary,
      maxDiffRatio: 1.0,
      userNoteSourceIds,
      validVerificationIds,
      idempotencyKey: `accept-${proposal.id}-${selectedIndices ? selectedIndices.join(",") : "all"}`,
      documentSecret: project.documentSecret ?? undefined,
    });

    if (applyRes.conflict) {
      const updated = await this.repo.updateProposalStatus(projectId, proposalId, "stale");
      return {
        conflict: true,
        serverRevision: applyRes.serverRevision,
        conflictNodes: applyRes.conflictNodes,
        proposal: updated ?? { ...proposal, status: "stale" },
      };
    }

    const isPartial =
      selectedIndices !== undefined &&
      new Set(selectedIndices).size < proposal.operations.length;
    const nextStatus: ProposalStatus = isPartial ? "partially_accepted" : "accepted";
    const updated = await this.repo.updateProposalStatus(projectId, proposalId, nextStatus);

    await this.eventBus.publish({
      type: "proposal_accepted",
      projectId,
      timestamp: new Date().toISOString(),
      data: { proposalId, status: nextStatus, revision: applyRes.revision },
    });

    return {
      conflict: false,
      proposal: updated ?? { ...proposal, status: nextStatus },
      revision: applyRes.revision,
    };
  }

  async rejectProposal(
    projectId: string,
    proposalId: string,
    reason?: string,
  ): Promise<AgentProposalRecord> {
    await this.requireProject(projectId);
    const proposal = await this.repo.getProposal(projectId, proposalId);
    if (!proposal) {
      throw new ApiError(404, "PROPOSAL_NOT_FOUND", `Proposal '${proposalId}' not found.`);
    }
    if (proposal.status === "accepted" || proposal.status === "rejected") {
      throw new ApiError(
        409,
        "PROPOSAL_FINALIZED",
        `Proposal '${proposalId}' is already '${proposal.status}'.`,
      );
    }

    const feedback = reason?.trim() || "Rejected by author";
    const updated = await this.repo.updateProposalStatus(
      projectId,
      proposalId,
      "rejected",
      feedback,
    );

    const rejectedMemory = await this.repo.createMemory({
      projectId,
      category: "rejected_claim",
      content: proposal.summary || `Rejected proposal ${proposal.id}`,
      rationale: `${feedback} (agent: ${proposal.agentLabel})`,
      origin: "proposal_reject",
      pinned: false,
      reviewed: true,
    });

    await this.eventBus.publish({
      type: "proposal_rejected",
      projectId,
      timestamp: new Date().toISOString(),
      data: { proposalId, rejectedMemoryId: rejectedMemory.id },
    });

    return updated ?? { ...proposal, status: "rejected", userFeedback: feedback };
  }

  async runProjectLint(
    projectId: string,
    options: {
      revision?: number;
      targetNodeIds?: string[];
      autofixTypography?: boolean;
      katex?: boolean;
      typograf?: boolean;
      spell?: boolean;
      grammar?: boolean;
    },
  ): Promise<{
    revision?: number;
    issues: DeterministicLintIssue[];
    autofixedSnapshot?: DocumentSnapshot;
  }> {
    const project = await this.requireProject(projectId);
    const glossaryMemories = await this.repo.listMemories(projectId, {
      category: "glossary",
      limit: 200,
    });
    const glossary = glossaryMemories.map((m) => m.content);

    const lintRes = await this.documentService.lint({
      documentId: project.documentId,
      revision: options.revision,
      glossary,
      targetNodeIds: options.targetNodeIds,
      autofixTypography: options.autofixTypography,
      katex: options.katex,
      typograf: options.typograf,
      spell: options.spell,
      documentSecret: project.documentSecret ?? undefined,
    });

    const issues = [...lintRes.issues];
    if (options.grammar && this.languageTool) {
      const snapRes = await this.documentService.getSnapshot({
        documentId: project.documentId,
        revision: lintRes.revision ?? options.revision,
        documentSecret: project.documentSecret ?? undefined,
      });
      const textNodes: Array<{ id: string; text: string }> = [];
      collectParagraphTextNodes(snapRes.snapshot.content, textNodes);
      const targetSet = options.targetNodeIds ? new Set(options.targetNodeIds) : null;
      const filtered = targetSet ? textNodes.filter((n) => targetSet.has(n.id)) : textNodes;
      for (const node of filtered.slice(0, 25)) {
        const ltIssues = await this.languageTool.checkRussianGrammar(node.text, node.id);
        issues.push(...ltIssues);
      }
    }

    return {
      revision: lintRes.revision,
      issues,
      autofixedSnapshot: lintRes.autofixedSnapshot,
    };
  }

  async getDocumentSnapshot(projectId: string, revision?: number, includeDiagnostics = true) {
    const project = await this.requireProject(projectId);
    return this.documentService.getSnapshot({
      documentId: project.documentId,
      revision,
      includeDiagnostics,
      documentSecret: project.documentSecret ?? undefined,
    });
  }

  async getDocumentOutline(projectId: string, revision?: number) {
    const project = await this.requireProject(projectId);
    return this.documentService.getOutline({
      documentId: project.documentId,
      revision,
      includeWordCounts: true,
      includeDiagCounts: true,
      documentSecret: project.documentSecret ?? undefined,
    });
  }

  async renderPreviewSubmit(projectId: string, revision?: number) {
    const project = await this.requireProject(projectId);
    const snapRes = await this.documentService.getSnapshot({
      documentId: project.documentId,
      revision,
      documentSecret: project.documentSecret ?? undefined,
    });
    return this.documentService.renderSubmit({
      documentId: project.documentId,
      revision: snapRes.revision,
      snapshot: snapRes.snapshot,
      documentSecret: project.documentSecret ?? undefined,
    });
  }

  async getRenderStatus(jobId: string, jobSecret?: string) {
    return this.documentService.renderStatus({ jobId, jobSecret });
  }

  async getRenderPdf(jobId: string, jobSecret?: string): Promise<Uint8Array> {
    return this.documentService.renderResult({ jobId, jobSecret });
  }

  estimateTokens(textOrJson: string | Record<string, unknown>): number {
    return typeof textOrJson === "string"
      ? estimateCyrillicTokens(textOrJson)
      : estimateJsonTokens(textOrJson);
  }
}
