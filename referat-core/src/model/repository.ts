import type {
  ClaimEvidence,
  DeterministicLintIssue,
  Diagnostic,
  PatchOperation,
  SourceRecord,
} from '@referat-ai/document-model';
import type {
  AgentProposalRecord,
  AgentTokenRecord,
  BriefObjective,
  IngestStatus,
  MemoryCategory,
  MemoryOrigin,
  PaperBrief,
  PaperRequirements,
  ProjectMemoryRecord,
  ProjectRecord,
  ProjectSourceRecord,
  ProposalStatus,
  SearchExcerptHit,
  SourceExcerptRecord,
  SourceKind,
  SourceVerificationRecord,
  TokenBudgetPolicy,
  TokenContextPack,
  TokenScope,
  VettingStatus,
  WorkIntentRecord,
  WorkIntentStatus,
} from '../types/domain.ts';

export interface CreateProjectInput {
  id?: string;
  ownerId: string;
  documentId: string;
  documentSecret: string | null;
  title: string;
  paperType: PaperBrief['paperType'];
  topic?: string;
}

export interface UpdateBriefInput {
  paperType?: PaperBrief['paperType'];
  topic?: string;
  objectOfStudy?: string;
  subjectOfStudy?: string;
  aim?: string;
  objectives?: BriefObjective[];
  findingsSummary?: string;
  requirements?: PaperRequirements;
}

export interface CreateSourceInput {
  id?: string;
  projectId: string;
  sourceKind: SourceKind;
  sourceRecord: SourceRecord;
  storageKey: string | null;
  mimeType: string | null;
  sha256: string | null;
  ingestStatus: IngestStatus;
  vettingStatus: VettingStatus;
  userNote: string;
}

export interface CompleteSourceIngestInput {
  sourceId: string;
  projectId: string;
  sourceRecord: SourceRecord;
  sha256: string;
  mimeType: string;
  pageCount: number;
  ocrUsed: boolean;
  warnings: string[];
  excerpts: Array<Omit<SourceExcerptRecord, 'id' | 'sourceId' | 'projectId'>>;
}

export interface CreateMemoryInput {
  projectId: string;
  category: MemoryCategory;
  content: string;
  rationale: string;
  origin: MemoryOrigin;
  pinned?: boolean;
  reviewed?: boolean;
}

export interface UpdateMemoryInput {
  category?: MemoryCategory;
  content?: string;
  rationale?: string;
  pinned?: boolean;
  reviewed?: boolean;
}

export interface CreateTokenInput {
  projectId: string;
  userId: string;
  label: string;
  tokenHash: string;
  scopes: TokenScope[];
  contextPack: TokenContextPack;
  budget: TokenBudgetPolicy;
  expiresAt: string;
}

export interface CreateProposalInput {
  projectId: string;
  documentId: string;
  baseRevision: number;
  rebasedRevision: number | null;
  idempotencyKey: string | null;
  agentLabel: string;
  tokenId: string | null;
  summary: string;
  rationale: string;
  operations: PatchOperation[];
  evidence: ClaimEvidence[];
  conflictNodes: string[];
  validationPreview: Diagnostic[];
  lintPreview: DeterministicLintIssue[];
  status: ProposalStatus;
}

export interface UpsertWorkIntentInput {
  id?: string;
  projectId: string;
  objectiveId?: string | null;
  targetSectionId?: string | null;
  title: string;
  status: WorkIntentStatus;
  appendTriedQuery?: string;
  lastProposalId?: string | null;
  notes?: string;
}

export interface CreateVerificationInput {
  projectId: string;
  sourceId: string;
  quoteText: string;
  claimedPage: number | null;
  verified: boolean;
  exact: boolean;
  matchScore: number;
  matchMethod: string;
  pageNumber: number | null;
  snippet: string | null;
  bbox: number[][] | null;
}

export interface IReferatRepository {
  // Projects & Briefs
  createProject(input: CreateProjectInput): Promise<{ project: ProjectRecord; brief: PaperBrief }>;
  getProject(projectId: string): Promise<ProjectRecord | null>;
  listProjects(ownerId?: string): Promise<ProjectRecord[]>;
  getBrief(projectId: string): Promise<PaperBrief | null>;
  updateBrief(projectId: string, patch: UpdateBriefInput): Promise<PaperBrief | null>;

  // Sources & Excerpts
  createSource(input: CreateSourceInput): Promise<ProjectSourceRecord>;
  getSource(projectId: string, sourceId: string): Promise<ProjectSourceRecord | null>;
  listSources(
    projectId: string,
    filter?: { vettingStatus?: VettingStatus; kind?: SourceKind; allowedSourceIds?: readonly string[] | null },
  ): Promise<ProjectSourceRecord[]>;
  updateSource(
    projectId: string,
    sourceId: string,
    patch: {
      vettingStatus?: VettingStatus;
      userNote?: string;
      sourceRecord?: SourceRecord;
    },
  ): Promise<ProjectSourceRecord | null>;
  deleteSource(projectId: string, sourceId: string): Promise<boolean>;
  markSourceIngestProcessing(projectId: string, sourceId: string): Promise<void>;
  completeSourceIngest(input: CompleteSourceIngestInput): Promise<ProjectSourceRecord | null>;
  failSourceIngest(projectId: string, sourceId: string, errorMessage: string): Promise<void>;

  searchVettedExcerpts(params: {
    projectId: string;
    query: string;
    queryEmbedding: number[] | null;
    mode: 'hybrid' | 'lexical' | 'semantic';
    allowedSourceIds: readonly string[] | null;
    requestedSourceIds?: readonly string[];
    limit: number;
  }): Promise<SearchExcerptHit[]>;
  getSourcePassage(params: {
    projectId: string;
    sourceId: string;
    page: number;
    window: 0 | 1;
  }): Promise<SourceExcerptRecord[]>;

  // Verifications
  createVerification(input: CreateVerificationInput): Promise<SourceVerificationRecord>;
  getVerificationsByIds(
    projectId: string,
    ids: readonly string[],
  ): Promise<SourceVerificationRecord[]>;

  // Memories
  createMemory(input: CreateMemoryInput): Promise<ProjectMemoryRecord>;
  listMemories(
    projectId: string,
    filter?: {
      category?: MemoryCategory;
      allowedCategories?: readonly MemoryCategory[] | null;
      pinnedOnly?: boolean;
      query?: string;
      limit?: number;
    },
  ): Promise<ProjectMemoryRecord[]>;
  updateMemory(
    projectId: string,
    memoryId: string,
    patch: UpdateMemoryInput,
  ): Promise<ProjectMemoryRecord | null>;
  deleteMemory(projectId: string, memoryId: string): Promise<boolean>;

  // Work Intents
  listWorkIntents(
    projectId: string,
    filter?: { status?: WorkIntentStatus; objectiveId?: string },
  ): Promise<WorkIntentRecord[]>;
  upsertWorkIntent(input: UpsertWorkIntentInput): Promise<WorkIntentRecord>;

  // Tokens & Governance
  createToken(input: CreateTokenInput): Promise<AgentTokenRecord>;
  getTokenByHash(tokenHash: string): Promise<AgentTokenRecord | null>;
  listTokens(projectId: string): Promise<AgentTokenRecord[]>;
  revokeToken(projectId: string, tokenId: string): Promise<boolean>;
  consumeToolCallBudget(tokenId: string, now?: Date): Promise<{ allowed: boolean; callsInWindow: number }>;
  recordProposalOutcome(params: {
    tokenId: string;
    isFailure: boolean;
    incrementProposalCount: boolean;
  }): Promise<AgentTokenRecord | null>;
  resetConsecutiveFailures(tokenId: string): Promise<void>;
  consumeRenderCheckBudget(tokenId: string): Promise<{ allowed: boolean; used: number }>;

  // Proposals
  createProposal(input: CreateProposalInput): Promise<AgentProposalRecord>;
  findProposalByIdempotency(
    projectId: string,
    tokenId: string,
    idempotencyKey: string,
  ): Promise<AgentProposalRecord | null>;
  getProposal(projectId: string, proposalId: string): Promise<AgentProposalRecord | null>;
  listProposals(
    projectId: string,
    filter?: { status?: ProposalStatus; limit?: number },
  ): Promise<AgentProposalRecord[]>;
  updateProposalStatus(
    projectId: string,
    proposalId: string,
    status: ProposalStatus,
    userFeedback?: string,
  ): Promise<AgentProposalRecord | null>;

  // Session Cleanup
  pruneExpiredSessions(now?: Date): Promise<number>;
}
