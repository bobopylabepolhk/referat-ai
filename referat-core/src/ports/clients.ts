import type {
  ClaimEvidence,
  DeterministicLintIssue,
  Diagnostic,
  DocumentOutlineView,
  DocumentSnapshot,
  PatchOperation,
  ProposalComment,
  SectionView,
} from '@referat-ai/document-model';
import type { SourceKind, WorkspaceEvent } from '../types/domain.ts';

export interface SaveDocumentSuccess {
  documentId: string;
  revision: number;
  parentRevision: number | null;
  snapshotHash: string;
  profileId: string;
  profileVersion: string;
  savedAt: string;
  state: 'saved';
  documentSecret?: string;
}

export interface DocumentSnapshotResponse {
  documentId: string;
  revision: number;
  currentRevision: number;
  snapshot: DocumentSnapshot;
  diagnostics?: Diagnostic[];
}

export interface DocumentSectionResponse {
  section: SectionView;
  diagnostics: Diagnostic[];
}

export interface PatchPreviewResponse {
  status: 'pending' | 'stale' | 'rejected_diff_limit';
  documentId: string;
  baseRevision: number;
  currentRevision: number;
  rebasedRevision?: number;
  conflictNodes?: string[];
  diffRatio: number;
  maxDiffRatio?: number;
  changedBlocks?: number;
  totalBlocks?: number;
  nextSnapshot?: DocumentSnapshot;
  validationPreview?: Diagnostic[];
  lintPreview?: DeterministicLintIssue[];
  comments?: ProposalComment[];
}

export type PatchApplyResponse =
  | {
      conflict: false;
      revision: number;
      parentRevision: number | null;
      snapshotHash: string;
      savedAt: string;
      rebasedFromRevision?: number;
      validationPreview: Diagnostic[];
      lintPreview: DeterministicLintIssue[];
      comments: ProposalComment[];
    }
  | {
      conflict: true;
      serverRevision: number;
      conflictNodes: string[];
    };

export interface DocumentLintResponse {
  documentId?: string;
  revision?: number;
  issues: DeterministicLintIssue[];
  autofixedSnapshot?: DocumentSnapshot;
}

export interface RenderSubmitResponse {
  jobId: string;
  documentId: string;
  revision: number;
  status: 'queued';
  expiresAt: string;
  jobSecret?: string;
}

export interface RenderStatusResponse {
  jobId: string;
  documentId: string;
  revision: number;
  status: 'queued' | 'processing' | 'succeeded' | 'failed';
  pdfByteLength?: number;
  pdfSha256?: string;
  error?: {
    code: string;
    message: string;
    nodeId?: string;
  };
}

export interface IDocumentServiceClient {
  save(params: {
    documentId: string;
    baseRevision: number | null;
    snapshot: DocumentSnapshot;
    idempotencyKey: string;
    documentSecret?: string;
  }): Promise<SaveDocumentSuccess>;

  getSnapshot(params: {
    documentId: string;
    revision?: number;
    includeDiagnostics?: boolean;
    documentSecret?: string;
  }): Promise<DocumentSnapshotResponse>;

  getOutline(params: {
    documentId: string;
    revision?: number;
    includeWordCounts?: boolean;
    includeDiagCounts?: boolean;
    documentSecret?: string;
  }): Promise<DocumentOutlineView>;

  getSection(params: {
    documentId: string;
    revision?: number;
    sectionId: string;
    includeNeighbors?: boolean;
    documentSecret?: string;
  }): Promise<DocumentSectionResponse>;

  previewPatch(params: {
    documentId: string;
    baseRevision: number;
    operations: readonly PatchOperation[];
    evidence?: readonly ClaimEvidence[];
    selectedIndices?: readonly number[];
    glossary?: readonly string[];
    maxDiffRatio?: number;
    userNoteSourceIds?: readonly string[];
    validVerificationIds?: readonly string[];
    documentSecret?: string;
  }): Promise<PatchPreviewResponse>;

  applyPatch(params: {
    documentId: string;
    baseRevision: number;
    operations: readonly PatchOperation[];
    evidence?: readonly ClaimEvidence[];
    selectedIndices?: readonly number[];
    glossary?: readonly string[];
    maxDiffRatio?: number;
    userNoteSourceIds?: readonly string[];
    validVerificationIds?: readonly string[];
    idempotencyKey: string;
    documentSecret?: string;
  }): Promise<PatchApplyResponse>;

  lint(params: {
    documentId?: string;
    revision?: number;
    snapshot?: DocumentSnapshot;
    glossary?: readonly string[];
    targetNodeIds?: readonly string[];
    autofixTypography?: boolean;
    katex?: boolean;
    typograf?: boolean;
    spell?: boolean;
    documentSecret?: string;
  }): Promise<DocumentLintResponse>;

  renderSubmit(params: {
    documentId: string;
    revision: number;
    snapshot: DocumentSnapshot;
    documentSecret?: string;
  }): Promise<RenderSubmitResponse>;

  renderStatus(params: {
    jobId: string;
    jobSecret?: string;
  }): Promise<RenderStatusResponse>;

  renderResult(params: {
    jobId: string;
    jobSecret?: string;
  }): Promise<Uint8Array>;
}

export interface IngestedBibliography {
  type: 'book' | 'article' | 'web' | 'standard' | 'other';
  authors: string;
  title: string;
  year: string;
  publisher_or_journal?: string | null;
  city?: string | null;
  pages?: string | null;
  doi?: string | null;
  url?: string | null;
  metadata_source: string;
}

export interface IngestedExcerpt {
  chunk_index: number;
  page_number: number;
  section_heading?: string | null;
  headings: string[];
  char_start: number;
  char_end: number;
  text: string;
  bbox?: number[][] | null;
  embedding: number[];
}

export interface SourceIngestResult {
  mime_type: string;
  sha256: string;
  page_count: number;
  ocr_used: boolean;
  ocr_pages: number[];
  embedding_model: string;
  embedding_dim: number;
  metadata: IngestedBibliography;
  excerpts: IngestedExcerpt[];
  warnings: string[];
}

export interface SourceVerifyQuoteResult {
  verified: boolean;
  exact: boolean;
  match_score: number;
  match_method: string;
  page?: number | null;
  snippet?: string | null;
  bbox?: number[][] | null;
}

export interface ISourceIngestClient {
  ingest(params: {
    storageKey?: string;
    text?: string;
    mimeType?: string;
    sourceKind: SourceKind;
    filename?: string;
  }): Promise<SourceIngestResult>;

  verifyQuote(params: {
    storageKey: string;
    quoteText: string;
    claimedPage?: number;
    pageWindow?: number;
  }): Promise<SourceVerifyQuoteResult>;

  embedQuery(query: string): Promise<number[]>;
}

export interface ILanguageToolClient {
  checkRussianGrammar(
    text: string,
    nodeId: string,
  ): Promise<DeterministicLintIssue[]>;
}

export type EventListener = (event: WorkspaceEvent) => void;

export interface IEventBus {
  start(): Promise<void>;
  publish(event: WorkspaceEvent): Promise<void>;
  subscribe(projectId: string, listener: EventListener): () => void;
  stop(): Promise<void>;
}

export type IngestJobHandler = (payload: {
  projectId: string;
  sourceId: string;
}) => Promise<void>;

export type SessionCleanupHandler = () => Promise<void>;

export interface IIngestQueue {
  start(
    ingestHandler: IngestJobHandler,
    sessionCleanupHandler?: SessionCleanupHandler,
  ): Promise<void>;
  enqueueSourceIngest(projectId: string, sourceId: string): Promise<void>;
  stop(): Promise<void>;
}

export interface IArtifactStore {
  putFile(storageKey: string, bytes: Uint8Array): Promise<void>;
  deleteFile(storageKey: string): Promise<void>;
}
