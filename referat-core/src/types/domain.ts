import type {
  ClaimEvidence,
  DeterministicLintIssue,
  Diagnostic,
  PaperType,
  PatchOperation,
  SourceRecord,
} from '@referat-ai/document-model';

export type MemoryCategory =
  | 'glossary'
  | 'supervisor_feedback'
  | 'rejected_claim'
  | 'decision'
  | 'style_rule';

export type MemoryOrigin = 'user' | 'agent' | 'proposal_reject';

export type SourceKind = 'literature' | 'user_note';
export type IngestStatus = 'queued' | 'processing' | 'ready' | 'failed';
export type VettingStatus = 'staged' | 'vetted' | 'excluded';
export type WorkIntentStatus = 'open' | 'in_progress' | 'drafted' | 'verified' | 'blocked';
export type ProposalStatus = 'pending' | 'stale' | 'partially_accepted' | 'accepted' | 'rejected';

export type TokenScope =
  | 'brief:read'
  | 'doc:read'
  | 'doc:propose'
  | 'sources:read'
  | 'memory:read'
  | 'memory:write'
  | 'verify:run'
  | 'render:preview';

export const ALL_TOKEN_SCOPES: readonly TokenScope[] = [
  'brief:read',
  'doc:read',
  'doc:propose',
  'sources:read',
  'memory:read',
  'memory:write',
  'verify:run',
  'render:preview',
];

export interface BriefObjective {
  id: string;
  text: string;
}

export interface PaperRequirements {
  targetPages?: number;
  minSources?: number;
  supervisorNotes?: string;
  rubricCriteria?: string[];
}

export interface ProjectRecord {
  id: string;
  ownerId: string;
  documentId: string;
  documentSecret: string | null;
  title: string;
  createdAt: string;
}

export interface PaperBrief {
  projectId: string;
  paperType: PaperType;
  language: 'ru';
  topic: string;
  objectOfStudy: string;
  subjectOfStudy: string;
  aim: string;
  objectives: BriefObjective[];
  findingsSummary: string;
  requirements: PaperRequirements;
  updatedAt: string;
}

export interface ProjectSourceRecord {
  id: string;
  projectId: string;
  sourceKind: SourceKind;
  sourceRecord: SourceRecord;
  storageKey: string | null;
  mimeType: string | null;
  sha256: string | null;
  pageCount: number | null;
  ocrUsed: boolean;
  ingestStatus: IngestStatus;
  ingestError: string | null;
  warnings: string[];
  vettingStatus: VettingStatus;
  userNote: string;
  createdAt: string;
}

export interface SourceExcerptRecord {
  id: string;
  sourceId: string;
  projectId: string;
  chunkIndex: number;
  pageNumber: number;
  sectionHeading: string | null;
  headings: string[];
  charStart: number;
  charEnd: number;
  text: string;
  embedding: number[];
  bbox: number[][] | null;
}

export interface SearchExcerptHit {
  excerptId: string;
  sourceId: string;
  chunkIndex: number;
  pageNumber: number;
  sectionHeading: string | null;
  headings: string[];
  text: string;
  bbox: number[][] | null;
  score: number;
}

export interface SourceVerificationRecord {
  id: string;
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
  createdAt: string;
}

export interface ProjectMemoryRecord {
  id: string;
  projectId: string;
  category: MemoryCategory;
  content: string;
  rationale: string;
  origin: MemoryOrigin;
  pinned: boolean;
  reviewed: boolean;
  createdAt: string;
}

export interface WorkIntentRecord {
  id: string;
  projectId: string;
  objectiveId: string | null;
  targetSectionId: string | null;
  title: string;
  status: WorkIntentStatus;
  triedQueries: string[];
  lastProposalId: string | null;
  notes: string;
  updatedAt: string;
}

export interface TokenContextPack {
  allowedSourceIds: string[] | null;
  allowedSectionIds: string[] | null;
  allowedMemoryCategories: MemoryCategory[] | null;
  writeMode: 'propose_only';
}

export interface TokenBudgetPolicy {
  maxToolCallsPerHour: number;
  maxProposalsPerToken: number;
  maxRenderChecksPerToken: number;
  maxDiffRatio: number;
  circuitBreakerThreshold: number;
}

export const DEFAULT_TOKEN_BUDGET: TokenBudgetPolicy = {
  maxToolCallsPerHour: 120,
  maxProposalsPerToken: 30,
  maxRenderChecksPerToken: 10,
  maxDiffRatio: 0.4,
  circuitBreakerThreshold: 3,
};

export interface AgentTokenRecord {
  id: string;
  projectId: string;
  userId: string;
  label: string;
  tokenHash: string;
  scopes: TokenScope[];
  contextPack: TokenContextPack;
  budget: TokenBudgetPolicy;
  toolCallsWindowStart: string;
  toolCallsInWindow: number;
  proposalsUsed: number;
  renderChecksUsed: number;
  consecutiveFailures: number;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
}

export interface AgentProposalRecord {
  id: string;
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
  userFeedback: string | null;
  createdAt: string;
}

export interface AgentAuthContext {
  tokenId: string;
  userId: string;
  projectId: string;
  agentLabel: string;
  scopes: ReadonlySet<TokenScope>;
  contextPack: TokenContextPack;
  budget: TokenBudgetPolicy;
}

export type WorkspaceEventType =
  | 'project_created'
  | 'brief_updated'
  | 'source_staged'
  | 'source_ingested'
  | 'source_vetting_changed'
  | 'memory_saved'
  | 'proposal_created'
  | 'proposal_accepted'
  | 'proposal_rejected'
  | 'work_intent_updated';

export interface WorkspaceEvent {
  type: WorkspaceEventType;
  projectId: string;
  timestamp: string;
  data?: Record<string, unknown>;
}
