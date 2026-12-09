import type { DocumentSnapshot, FormattingProfile } from '@referat-ai/document-model';
import type { CallerContext } from '../security/auth.ts';
import type { DecodedAttachment } from '../validation/semantic.ts';

export type RenderJobStatus = 'queued' | 'processing' | 'succeeded' | 'failed';

export interface SaveSuccessBody {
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

export interface SaveTransactionInput {
  documentId: string;
  baseRevision: number | null;
  snapshot: DocumentSnapshot;
  snapshotHash: string;
  attachments: Map<string, DecodedAttachment>;
  caller: CallerContext;
  idempotencyKey: string;
  scopeHash: string;
  requestHash: string;
  idempotencyExpiresAt: Date;
  hmacKey: string;
  persistAttachment: (storageKey: string, bytes: Uint8Array) => Promise<void>;
}

export type SaveTransactionResult =
  | {
      kind: 'saved';
      statusCode: 200 | 201;
      body: SaveSuccessBody;
    }
  | {
      kind: 'replayed';
      statusCode: number;
      body: SaveSuccessBody;
    }
  | {
      kind: 'conflict';
      serverRevision: number;
      currentSnapshot: DocumentSnapshot;
    };

export interface StoredAttachmentRecord {
  attachmentId: string;
  sha256: string;
  mimeType: 'image/png' | 'image/jpeg';
  byteLength: number;
  originalFilename: string;
  storageKey: string;
}

export interface RenderJobRecord {
  jobId: string;
  documentId: string;
  revision: number;
  ownerId: string | null;
  jobSecretHash: string | null;
  status: RenderJobStatus;
  inputHash: string;
  inputStorageKey: string;
  pdfStorageKey: string | null;
  pdfByteLength: number | null;
  pdfSha256: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  errorNodeId: string | null;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
}

export interface CreateRenderJobInput {
  jobId: string;
  documentId: string;
  revision: number;
  ownerId: string | null;
  jobSecretHash: string | null;
  inputHash: string;
  inputStorageKey: string;
  expiresAt: Date;
}

export interface SavePrecheckInput {
  documentId: string;
  caller: CallerContext;
  idempotencyKey: string;
  scopeHash: string;
  hmacKey: string;
}

export interface SavePrecheckResult {
  existingAttachmentIds: Set<string>;
}

export interface DocumentRevisionRecord {
  documentId: string;
  currentRevision: number;
  revision: number;
  snapshot: DocumentSnapshot;
}

export interface GetDocumentRevisionInput {
  documentId: string;
  revision?: number;
  caller: CallerContext;
  hmacKey: string;
}

export interface IDocumentRepository {
  getInstalledProfiles(): Promise<FormattingProfile[]>;
  getSavePrecheck(input: SavePrecheckInput): Promise<SavePrecheckResult>;
  getDocumentAttachments(documentId: string): Promise<Map<string, StoredAttachmentRecord>>;
  getDocumentRevision(input: GetDocumentRevisionInput): Promise<DocumentRevisionRecord | null>;
  getActiveSaveIdempotency(
    scopeHash: string,
    documentId: string,
    idempotencyKey: string,
  ): Promise<SaveSuccessBody | null>;
  verifyDocumentAccessForRender(documentId: string, caller: CallerContext, hmacKey: string): Promise<void>;
  saveRevisionTransaction(input: SaveTransactionInput): Promise<SaveTransactionResult>;
  createRenderJob(input: CreateRenderJobInput): Promise<RenderJobRecord>;
  getRenderJob(jobId: string): Promise<RenderJobRecord | null>;
  markRenderJobProcessing(jobId: string): Promise<RenderJobRecord | null>;
  markRenderJobSucceeded(
    jobId: string,
    result: { pdfStorageKey: string; pdfByteLength: number; pdfSha256: string },
  ): Promise<void>;
  markRenderJobFailed(
    jobId: string,
    error: { code: string; message: string; nodeId?: string },
  ): Promise<void>;
  deleteExpiredRecords(now: Date): Promise<{ deletedJobIds: string[] }>;
}
