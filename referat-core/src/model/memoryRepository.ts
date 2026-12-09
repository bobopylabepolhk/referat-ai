import crypto from 'node:crypto';
import type {
  CompleteSourceIngestInput,
  CreateMemoryInput,
  CreateProjectInput,
  CreateProposalInput,
  CreateSourceInput,
  CreateTokenInput,
  CreateVerificationInput,
  IReferatRepository,
  UpdateBriefInput,
  UpdateMemoryInput,
  UpsertWorkIntentInput,
} from './repository.ts';
import type {
  AgentProposalRecord,
  AgentTokenRecord,
  MemoryCategory,
  PaperBrief,
  ProjectMemoryRecord,
  ProjectRecord,
  ProjectSourceRecord,
  ProposalStatus,
  SearchExcerptHit,
  SourceExcerptRecord,
  SourceKind,
  SourceVerificationRecord,
  VettingStatus,
  WorkIntentRecord,
  WorkIntentStatus,
} from '../types/domain.ts';

function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

function tokenizeQuery(q: string): string[] {
  return q
    .toLowerCase()
    .split(/[^a-zа-яё0-9]+/i)
    .filter((t) => t.length >= 2);
}

function lexicalScore(text: string, query: string, tokens: readonly string[]): number {
  const lower = text.toLowerCase();
  let score = 0;
  if (query.trim() && lower.includes(query.trim().toLowerCase())) {
    score += 3;
  }
  for (const tok of tokens) {
    if (lower.includes(tok)) {
      score += 1;
    }
  }
  return score;
}

export function intersectAllowedSources(
  allowedSourceIds: readonly string[] | null,
  requestedSourceIds?: readonly string[],
): string[] | null {
  if (allowedSourceIds !== null && requestedSourceIds !== undefined) {
    const allowedSet = new Set(allowedSourceIds);
    return requestedSourceIds.filter((id) => allowedSet.has(id));
  }
  if (allowedSourceIds !== null) {
    return [...allowedSourceIds];
  }
  if (requestedSourceIds !== undefined) {
    return [...requestedSourceIds];
  }
  return null;
}

export class MemoryReferatRepository implements IReferatRepository {
  private readonly projects = new Map<string, ProjectRecord>();
  private readonly briefs = new Map<string, PaperBrief>();
  private readonly sources = new Map<string, ProjectSourceRecord>();
  private readonly excerpts = new Map<string, SourceExcerptRecord>();
  private readonly verifications = new Map<string, SourceVerificationRecord>();
  private readonly memories = new Map<string, ProjectMemoryRecord>();
  private readonly intents = new Map<string, WorkIntentRecord>();
  private readonly tokensById = new Map<string, AgentTokenRecord>();
  private readonly tokenIdByHash = new Map<string, string>();
  private readonly proposals = new Map<string, AgentProposalRecord>();

  public async createProject(
    input: CreateProjectInput,
  ): Promise<{ project: ProjectRecord; brief: PaperBrief }> {
    const id = input.id ?? crypto.randomUUID();
    const now = new Date().toISOString();
    const project: ProjectRecord = {
      id,
      ownerId: input.ownerId,
      documentId: input.documentId,
      documentSecret: input.documentSecret,
      title: input.title,
      createdAt: now,
    };
    const brief: PaperBrief = {
      projectId: id,
      paperType: input.paperType,
      language: 'ru',
      topic: input.topic ?? input.title,
      objectOfStudy: '',
      subjectOfStudy: '',
      aim: '',
      objectives: [],
      findingsSummary: '',
      requirements: {},
      updatedAt: now,
    };
    this.projects.set(id, project);
    this.briefs.set(id, brief);
    return { project: structuredClone(project), brief: structuredClone(brief) };
  }

  public async getProject(projectId: string): Promise<ProjectRecord | null> {
    const p = this.projects.get(projectId);
    return p ? structuredClone(p) : null;
  }

  public async listProjects(ownerId?: string): Promise<ProjectRecord[]> {
    const items = [...this.projects.values()].filter((p) =>
      ownerId ? p.ownerId === ownerId : true,
    );
    return items.map((p) => structuredClone(p));
  }

  public async getBrief(projectId: string): Promise<PaperBrief | null> {
    const b = this.briefs.get(projectId);
    return b ? structuredClone(b) : null;
  }

  public async updateBrief(
    projectId: string,
    patch: UpdateBriefInput,
  ): Promise<PaperBrief | null> {
    const current = this.briefs.get(projectId);
    if (!current) return null;
    const updated: PaperBrief = {
      ...current,
      ...(patch.paperType !== undefined ? { paperType: patch.paperType } : {}),
      ...(patch.topic !== undefined ? { topic: patch.topic } : {}),
      ...(patch.objectOfStudy !== undefined ? { objectOfStudy: patch.objectOfStudy } : {}),
      ...(patch.subjectOfStudy !== undefined ? { subjectOfStudy: patch.subjectOfStudy } : {}),
      ...(patch.aim !== undefined ? { aim: patch.aim } : {}),
      ...(patch.objectives !== undefined ? { objectives: structuredClone(patch.objectives) } : {}),
      ...(patch.findingsSummary !== undefined ? { findingsSummary: patch.findingsSummary } : {}),
      ...(patch.requirements !== undefined
        ? { requirements: { ...current.requirements, ...patch.requirements } }
        : {}),
      updatedAt: new Date().toISOString(),
    };
    this.briefs.set(projectId, updated);
    return structuredClone(updated);
  }

  public async createSource(input: CreateSourceInput): Promise<ProjectSourceRecord> {
    const id = input.id ?? crypto.randomUUID();
    const record: ProjectSourceRecord = {
      id,
      projectId: input.projectId,
      sourceKind: input.sourceKind,
      sourceRecord: structuredClone(input.sourceRecord),
      storageKey: input.storageKey,
      mimeType: input.mimeType,
      sha256: input.sha256,
      pageCount: null,
      ocrUsed: false,
      ingestStatus: input.ingestStatus,
      ingestError: null,
      warnings: [],
      vettingStatus: input.vettingStatus,
      userNote: input.userNote,
      createdAt: new Date().toISOString(),
    };
    this.sources.set(id, record);
    return structuredClone(record);
  }

  public async getSource(
    projectId: string,
    sourceId: string,
  ): Promise<ProjectSourceRecord | null> {
    const s = this.sources.get(sourceId);
    if (!s || s.projectId !== projectId) return null;
    return structuredClone(s);
  }

  public async listSources(
    projectId: string,
    filter?: {
      vettingStatus?: VettingStatus;
      kind?: SourceKind;
      allowedSourceIds?: readonly string[] | null;
    },
  ): Promise<ProjectSourceRecord[]> {
    const allowedSet =
      filter?.allowedSourceIds !== undefined && filter.allowedSourceIds !== null
        ? new Set(filter.allowedSourceIds)
        : null;

    return [...this.sources.values()]
      .filter((s) => {
        if (s.projectId !== projectId) return false;
        if (filter?.vettingStatus && s.vettingStatus !== filter.vettingStatus) return false;
        if (filter?.kind && s.sourceKind !== filter.kind) return false;
        if (allowedSet && !allowedSet.has(s.id)) return false;
        return true;
      })
      .map((s) => structuredClone(s));
  }

  public async updateSource(
    projectId: string,
    sourceId: string,
    patch: {
      vettingStatus?: VettingStatus;
      userNote?: string;
      sourceRecord?: ProjectSourceRecord['sourceRecord'];
    },
  ): Promise<ProjectSourceRecord | null> {
    const s = this.sources.get(sourceId);
    if (!s || s.projectId !== projectId) return null;
    const updated: ProjectSourceRecord = {
      ...s,
      ...(patch.vettingStatus !== undefined ? { vettingStatus: patch.vettingStatus } : {}),
      ...(patch.userNote !== undefined ? { userNote: patch.userNote } : {}),
      ...(patch.sourceRecord !== undefined
        ? { sourceRecord: structuredClone(patch.sourceRecord) }
        : {}),
    };
    this.sources.set(sourceId, updated);
    return structuredClone(updated);
  }

  public async deleteSource(projectId: string, sourceId: string): Promise<boolean> {
    const s = this.sources.get(sourceId);
    if (!s || s.projectId !== projectId) return false;
    this.sources.delete(sourceId);
    for (const [exId, ex] of this.excerpts.entries()) {
      if (ex.sourceId === sourceId) {
        this.excerpts.delete(exId);
      }
    }
    return true;
  }

  public async markSourceIngestProcessing(projectId: string, sourceId: string): Promise<void> {
    const s = this.sources.get(sourceId);
    if (!s || s.projectId !== projectId) return;
    s.ingestStatus = 'processing';
    s.ingestError = null;
  }

  public async completeSourceIngest(
    input: CompleteSourceIngestInput,
  ): Promise<ProjectSourceRecord | null> {
    const s = this.sources.get(input.sourceId);
    if (!s || s.projectId !== input.projectId) return null;

    for (const [exId, ex] of this.excerpts.entries()) {
      if (ex.sourceId === input.sourceId) {
        this.excerpts.delete(exId);
      }
    }

    for (const item of input.excerpts) {
      const id = crypto.randomUUID();
      this.excerpts.set(id, {
        id,
        sourceId: input.sourceId,
        projectId: input.projectId,
        chunkIndex: item.chunkIndex,
        pageNumber: item.pageNumber,
        sectionHeading: item.sectionHeading,
        headings: [...item.headings],
        charStart: item.charStart,
        charEnd: item.charEnd,
        text: item.text,
        embedding: [...item.embedding],
        bbox: item.bbox ? structuredClone(item.bbox) : null,
      });
    }

    const updated: ProjectSourceRecord = {
      ...s,
      sourceRecord: structuredClone(input.sourceRecord),
      sha256: input.sha256,
      mimeType: input.mimeType,
      pageCount: input.pageCount,
      ocrUsed: input.ocrUsed,
      ingestStatus: 'ready',
      ingestError: null,
      warnings: [...input.warnings],
    };
    this.sources.set(input.sourceId, updated);
    return structuredClone(updated);
  }

  public async failSourceIngest(
    projectId: string,
    sourceId: string,
    errorMessage: string,
  ): Promise<void> {
    const s = this.sources.get(sourceId);
    if (!s || s.projectId !== projectId) return;
    s.ingestStatus = 'failed';
    s.ingestError = errorMessage;
  }

  public async searchVettedExcerpts(params: {
    projectId: string;
    query: string;
    queryEmbedding: number[] | null;
    mode: 'hybrid' | 'lexical' | 'semantic';
    allowedSourceIds: readonly string[] | null;
    requestedSourceIds?: readonly string[];
    limit: number;
  }): Promise<SearchExcerptHit[]> {
    const effectiveFilter = intersectAllowedSources(
      params.allowedSourceIds,
      params.requestedSourceIds,
    );
    if (effectiveFilter !== null && effectiveFilter.length === 0) {
      return [];
    }
    const allowedSet = effectiveFilter !== null ? new Set(effectiveFilter) : null;

    const candidates = [...this.excerpts.values()].filter((e) => {
      if (e.projectId !== params.projectId) return false;
      if (allowedSet && !allowedSet.has(e.sourceId)) return false;
      const src = this.sources.get(e.sourceId);
      return src?.vettingStatus === 'vetted';
    });

    const tokens = tokenizeQuery(params.query);
    const lexRanks = new Map<string, number>();
    if (params.mode !== 'semantic') {
      const lexScored = candidates
        .map((e) => ({ id: e.id, score: lexicalScore(e.text, params.query, tokens) }))
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 30);
      lexScored.forEach((item, idx) => lexRanks.set(item.id, idx + 1));
    }

    const semRanks = new Map<string, number>();
    if (params.mode !== 'lexical' && params.queryEmbedding) {
      const qVec = params.queryEmbedding;
      const semScored = candidates
        .map((e) => ({ id: e.id, score: cosineSimilarity(e.embedding, qVec) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 30);
      semScored.forEach((item, idx) => semRanks.set(item.id, idx + 1));
    }

    const hits: SearchExcerptHit[] = [];
    for (const e of candidates) {
      const lRank = lexRanks.get(e.id);
      const sRank = semRanks.get(e.id);
      if (lRank === undefined && sRank === undefined) continue;
      const rrf = (lRank ? 1 / (60 + lRank) : 0) + (sRank ? 1 / (60 + sRank) : 0);
      hits.push({
        excerptId: e.id,
        sourceId: e.sourceId,
        chunkIndex: e.chunkIndex,
        pageNumber: e.pageNumber,
        sectionHeading: e.sectionHeading,
        headings: [...e.headings],
        text: e.text,
        bbox: e.bbox ? structuredClone(e.bbox) : null,
        score: rrf,
      });
    }

    return hits.sort((a, b) => b.score - a.score).slice(0, params.limit);
  }

  public async getSourcePassage(params: {
    projectId: string;
    sourceId: string;
    page: number;
    window: 0 | 1;
  }): Promise<SourceExcerptRecord[]> {
    const minPage = Math.max(1, params.page - params.window);
    const maxPage = params.page + params.window;
    return [...this.excerpts.values()]
      .filter(
        (e) =>
          e.projectId === params.projectId &&
          e.sourceId === params.sourceId &&
          e.pageNumber >= minPage &&
          e.pageNumber <= maxPage,
      )
      .sort((a, b) => a.pageNumber - b.pageNumber || a.chunkIndex - b.chunkIndex)
      .map((e) => structuredClone(e));
  }

  public async createVerification(
    input: CreateVerificationInput,
  ): Promise<SourceVerificationRecord> {
    const rec: SourceVerificationRecord = {
      id: crypto.randomUUID(),
      ...input,
      bbox: input.bbox ? structuredClone(input.bbox) : null,
      createdAt: new Date().toISOString(),
    };
    this.verifications.set(rec.id, rec);
    return structuredClone(rec);
  }

  public async getVerificationsByIds(
    projectId: string,
    ids: readonly string[],
  ): Promise<SourceVerificationRecord[]> {
    const results: SourceVerificationRecord[] = [];
    for (const id of ids) {
      const v = this.verifications.get(id);
      if (v && v.projectId === projectId) {
        results.push(structuredClone(v));
      }
    }
    return results;
  }

  public async createMemory(input: CreateMemoryInput): Promise<ProjectMemoryRecord> {
    const rec: ProjectMemoryRecord = {
      id: crypto.randomUUID(),
      projectId: input.projectId,
      category: input.category,
      content: input.content,
      rationale: input.rationale,
      origin: input.origin,
      pinned: input.pinned ?? false,
      reviewed: input.reviewed ?? input.origin !== 'agent',
      createdAt: new Date().toISOString(),
    };
    this.memories.set(rec.id, rec);
    return structuredClone(rec);
  }

  public async listMemories(
    projectId: string,
    filter?: {
      category?: MemoryCategory;
      allowedCategories?: readonly MemoryCategory[] | null;
      pinnedOnly?: boolean;
      query?: string;
      limit?: number;
    },
  ): Promise<ProjectMemoryRecord[]> {
    const allowedSet =
      filter?.allowedCategories !== undefined && filter.allowedCategories !== null
        ? new Set(filter.allowedCategories)
        : null;
    const q = filter?.query?.trim().toLowerCase() ?? '';

    const items = [...this.memories.values()]
      .filter((m) => {
        if (m.projectId !== projectId) return false;
        if (filter?.category && m.category !== filter.category) return false;
        if (allowedSet && !allowedSet.has(m.category)) return false;
        if (filter?.pinnedOnly && !m.pinned) return false;
        if (q && !m.content.toLowerCase().includes(q) && !m.rationale.toLowerCase().includes(q)) {
          return false;
        }
        return true;
      })
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt.localeCompare(a.createdAt));

    const limit = filter?.limit ?? items.length;
    return items.slice(0, limit).map((m) => structuredClone(m));
  }

  public async updateMemory(
    projectId: string,
    memoryId: string,
    patch: UpdateMemoryInput,
  ): Promise<ProjectMemoryRecord | null> {
    const m = this.memories.get(memoryId);
    if (!m || m.projectId !== projectId) return null;
    const updated: ProjectMemoryRecord = {
      ...m,
      ...(patch.category !== undefined ? { category: patch.category } : {}),
      ...(patch.content !== undefined ? { content: patch.content } : {}),
      ...(patch.rationale !== undefined ? { rationale: patch.rationale } : {}),
      ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
      ...(patch.reviewed !== undefined ? { reviewed: patch.reviewed } : {}),
    };
    this.memories.set(memoryId, updated);
    return structuredClone(updated);
  }

  public async deleteMemory(projectId: string, memoryId: string): Promise<boolean> {
    const m = this.memories.get(memoryId);
    if (!m || m.projectId !== projectId) return false;
    this.memories.delete(memoryId);
    return true;
  }

  public async listWorkIntents(
    projectId: string,
    filter?: { status?: WorkIntentStatus; objectiveId?: string },
  ): Promise<WorkIntentRecord[]> {
    return [...this.intents.values()]
      .filter((w) => {
        if (w.projectId !== projectId) return false;
        if (filter?.status && w.status !== filter.status) return false;
        if (filter?.objectiveId && w.objectiveId !== filter.objectiveId) return false;
        return true;
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((w) => structuredClone(w));
  }

  public async upsertWorkIntent(input: UpsertWorkIntentInput): Promise<WorkIntentRecord> {
    const now = new Date().toISOString();
    const existing = input.id ? this.intents.get(input.id) : undefined;
    if (existing && existing.projectId === input.projectId) {
      const triedQueries = [...existing.triedQueries];
      if (input.appendTriedQuery && !triedQueries.includes(input.appendTriedQuery)) {
        triedQueries.push(input.appendTriedQuery);
      }
      const updated: WorkIntentRecord = {
        ...existing,
        objectiveId: input.objectiveId !== undefined ? input.objectiveId : existing.objectiveId,
        targetSectionId:
          input.targetSectionId !== undefined ? input.targetSectionId : existing.targetSectionId,
        title: input.title,
        status: input.status,
        triedQueries,
        lastProposalId:
          input.lastProposalId !== undefined ? input.lastProposalId : existing.lastProposalId,
        notes: input.notes !== undefined ? input.notes : existing.notes,
        updatedAt: now,
      };
      this.intents.set(existing.id, updated);
      return structuredClone(updated);
    }

    const id = input.id ?? crypto.randomUUID();
    const created: WorkIntentRecord = {
      id,
      projectId: input.projectId,
      objectiveId: input.objectiveId ?? null,
      targetSectionId: input.targetSectionId ?? null,
      title: input.title,
      status: input.status,
      triedQueries: input.appendTriedQuery ? [input.appendTriedQuery] : [],
      lastProposalId: input.lastProposalId ?? null,
      notes: input.notes ?? '',
      updatedAt: now,
    };
    this.intents.set(id, created);
    return structuredClone(created);
  }

  public async createToken(input: CreateTokenInput): Promise<AgentTokenRecord> {
    const now = new Date().toISOString();
    const rec: AgentTokenRecord = {
      id: crypto.randomUUID(),
      projectId: input.projectId,
      userId: input.userId,
      label: input.label,
      tokenHash: input.tokenHash,
      scopes: [...input.scopes],
      contextPack: structuredClone(input.contextPack),
      budget: { ...input.budget },
      toolCallsWindowStart: now,
      toolCallsInWindow: 0,
      proposalsUsed: 0,
      renderChecksUsed: 0,
      consecutiveFailures: 0,
      expiresAt: input.expiresAt,
      revokedAt: null,
      createdAt: now,
    };
    this.tokensById.set(rec.id, rec);
    this.tokenIdByHash.set(rec.tokenHash, rec.id);
    return structuredClone(rec);
  }

  public async getTokenByHash(tokenHash: string): Promise<AgentTokenRecord | null> {
    const id = this.tokenIdByHash.get(tokenHash);
    if (!id) return null;
    const rec = this.tokensById.get(id);
    return rec ? structuredClone(rec) : null;
  }

  public async listTokens(projectId: string): Promise<AgentTokenRecord[]> {
    return [...this.tokensById.values()]
      .filter((t) => t.projectId === projectId)
      .map((t) => structuredClone(t));
  }

  public async revokeToken(projectId: string, tokenId: string): Promise<boolean> {
    const rec = this.tokensById.get(tokenId);
    if (!rec || rec.projectId !== projectId) return false;
    rec.revokedAt = new Date().toISOString();
    return true;
  }

  public async consumeToolCallBudget(
    tokenId: string,
    now = new Date(),
  ): Promise<{ allowed: boolean; callsInWindow: number }> {
    const rec = this.tokensById.get(tokenId);
    if (!rec) return { allowed: false, callsInWindow: 0 };
    const windowMs = 60 * 60 * 1000;
    if (now.getTime() - Date.parse(rec.toolCallsWindowStart) >= windowMs) {
      rec.toolCallsWindowStart = now.toISOString();
      rec.toolCallsInWindow = 0;
    }
    if (rec.toolCallsInWindow >= rec.budget.maxToolCallsPerHour) {
      return { allowed: false, callsInWindow: rec.toolCallsInWindow };
    }
    rec.toolCallsInWindow += 1;
    return { allowed: true, callsInWindow: rec.toolCallsInWindow };
  }

  public async recordProposalOutcome(params: {
    tokenId: string;
    isFailure: boolean;
    incrementProposalCount: boolean;
  }): Promise<AgentTokenRecord | null> {
    const rec = this.tokensById.get(params.tokenId);
    if (!rec) return null;
    if (params.incrementProposalCount) {
      rec.proposalsUsed += 1;
    }
    rec.consecutiveFailures = params.isFailure ? rec.consecutiveFailures + 1 : 0;
    return structuredClone(rec);
  }

  public async resetConsecutiveFailures(tokenId: string): Promise<void> {
    const rec = this.tokensById.get(tokenId);
    if (rec) rec.consecutiveFailures = 0;
  }

  public async consumeRenderCheckBudget(
    tokenId: string,
  ): Promise<{ allowed: boolean; used: number }> {
    const rec = this.tokensById.get(tokenId);
    if (!rec) return { allowed: false, used: 0 };
    if (rec.renderChecksUsed >= rec.budget.maxRenderChecksPerToken) {
      return { allowed: false, used: rec.renderChecksUsed };
    }
    rec.renderChecksUsed += 1;
    return { allowed: true, used: rec.renderChecksUsed };
  }

  public async createProposal(input: CreateProposalInput): Promise<AgentProposalRecord> {
    const rec: AgentProposalRecord = {
      id: crypto.randomUUID(),
      projectId: input.projectId,
      documentId: input.documentId,
      baseRevision: input.baseRevision,
      rebasedRevision: input.rebasedRevision,
      idempotencyKey: input.idempotencyKey,
      agentLabel: input.agentLabel,
      tokenId: input.tokenId,
      summary: input.summary,
      rationale: input.rationale,
      operations: structuredClone(input.operations),
      evidence: structuredClone(input.evidence),
      conflictNodes: [...input.conflictNodes],
      validationPreview: structuredClone(input.validationPreview),
      lintPreview: structuredClone(input.lintPreview),
      status: input.status,
      userFeedback: null,
      createdAt: new Date().toISOString(),
    };
    this.proposals.set(rec.id, rec);
    return structuredClone(rec);
  }

  public async findProposalByIdempotency(
    projectId: string,
    tokenId: string,
    idempotencyKey: string,
  ): Promise<AgentProposalRecord | null> {
    for (const p of this.proposals.values()) {
      if (
        p.projectId === projectId &&
        p.tokenId === tokenId &&
        p.idempotencyKey === idempotencyKey
      ) {
        return structuredClone(p);
      }
    }
    return null;
  }

  public async getProposal(
    projectId: string,
    proposalId: string,
  ): Promise<AgentProposalRecord | null> {
    const p = this.proposals.get(proposalId);
    if (!p || p.projectId !== projectId) return null;
    return structuredClone(p);
  }

  public async listProposals(
    projectId: string,
    filter?: { status?: ProposalStatus; limit?: number },
  ): Promise<AgentProposalRecord[]> {
    const items = [...this.proposals.values()]
      .filter((p) => {
        if (p.projectId !== projectId) return false;
        if (filter?.status && p.status !== filter.status) return false;
        return true;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const limit = filter?.limit ?? items.length;
    return items.slice(0, limit).map((p) => structuredClone(p));
  }

  public async updateProposalStatus(
    projectId: string,
    proposalId: string,
    status: ProposalStatus,
    userFeedback?: string,
  ): Promise<AgentProposalRecord | null> {
    const p = this.proposals.get(proposalId);
    if (!p || p.projectId !== projectId) return null;
    p.status = status;
    if (userFeedback !== undefined) {
      p.userFeedback = userFeedback;
    }
    return structuredClone(p);
  }

  public async pruneExpiredSessions(): Promise<number> {
    return 0;
  }
}
