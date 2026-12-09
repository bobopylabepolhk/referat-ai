import {
  BUILTIN_PROFILES,
  type DocumentSnapshot,
  type FormattingProfile,
} from '@referat-ai/document-model';
import { ApiError } from '../errors.ts';
import type { CallerContext } from '../security/auth.ts';
import { generateSecret, hashSecret, verifySecret } from '../security/secrets.ts';
import type {
  CreateRenderJobInput,
  DocumentRevisionRecord,
  GetDocumentRevisionInput,
  IDocumentRepository,
  RenderJobRecord,
  SavePrecheckInput,
  SavePrecheckResult,
  SaveSuccessBody,
  SaveTransactionInput,
  SaveTransactionResult,
  StoredAttachmentRecord,
} from './repository.ts';

interface MemDocument {
  documentId: string;
  ownerId: string | null;
  currentRevision: number;
  documentSecretHash: string | null;
  revisions: Map<number, DocumentSnapshot>;
  members: Map<string, 'owner' | 'editor' | 'reviewer'>;
  attachments: Map<string, StoredAttachmentRecord>;
}

interface MemIdempotencyEntry {
  requestHash: string;
  statusCode: number;
  body: SaveSuccessBody;
  expiresAt: Date;
}

export class MemoryDocumentRepository implements IDocumentRepository {
  private readonly profiles: FormattingProfile[];
  private readonly documents = new Map<string, MemDocument>();
  private readonly idempotency = new Map<string, MemIdempotencyEntry>();
  private readonly renderJobs = new Map<string, RenderJobRecord>();

  constructor(profiles: FormattingProfile[] = BUILTIN_PROFILES) {
    this.profiles = [...profiles];
  }

  public async getInstalledProfiles(): Promise<FormattingProfile[]> {
    return this.profiles;
  }

  public async getSavePrecheck(input: SavePrecheckInput): Promise<SavePrecheckResult> {
    const doc = this.documents.get(input.documentId);
    if (!doc) {
      return { existingAttachmentIds: new Set() };
    }

    const idemKey = `${input.scopeHash}:${input.documentId}:${input.idempotencyKey}`;
    const existingIdem = this.idempotency.get(idemKey);
    const hasActiveIdempotency = Boolean(
      existingIdem && existingIdem.expiresAt.getTime() > Date.now(),
    );

    const authorized = Boolean(
      doc.documentSecretHash &&
        input.caller.documentSecret &&
        verifySecret(input.caller.documentSecret, doc.documentSecretHash, input.hmacKey),
    );
    if (!authorized) {
      if (hasActiveIdempotency) {
        return { existingAttachmentIds: new Set() };
      }
      throw new ApiError(401, 'UNAUTHORIZED', 'Missing or invalid X-Document-Secret.');
    }
    return { existingAttachmentIds: new Set(doc.attachments.keys()) };
  }

  public async getDocumentAttachments(
    documentId: string,
  ): Promise<Map<string, StoredAttachmentRecord>> {
    const doc = this.documents.get(documentId);
    if (!doc) return new Map();
    return new Map(doc.attachments);
  }

  public async getDocumentRevision(
    input: GetDocumentRevisionInput,
  ): Promise<DocumentRevisionRecord | null> {
    const doc = this.documents.get(input.documentId);
    if (!doc) {
      return null;
    }
    if (doc.documentSecretHash) {
      if (
        !input.caller.documentSecret ||
        !verifySecret(input.caller.documentSecret, doc.documentSecretHash, input.hmacKey)
      ) {
        throw new ApiError(401, 'UNAUTHORIZED', 'Valid X-Document-Secret is required.');
      }
    }
    const targetRevision = input.revision ?? doc.currentRevision;
    const snapshot = doc.revisions.get(targetRevision);
    if (!snapshot) {
      throw new ApiError(
        404,
        'REVISION_NOT_FOUND',
        `Revision ${targetRevision} was not found for document "${input.documentId}".`,
      );
    }
    return {
      documentId: doc.documentId,
      currentRevision: doc.currentRevision,
      revision: targetRevision,
      snapshot: structuredClone(snapshot),
    };
  }

  public async getActiveSaveIdempotency(
    scopeHash: string,
    documentId: string,
    idempotencyKey: string,
  ): Promise<SaveSuccessBody | null> {
    const idemKey = `${scopeHash}:${documentId}:${idempotencyKey}`;
    const entry = this.idempotency.get(idemKey);
    if (!entry || entry.expiresAt.getTime() <= Date.now()) {
      return null;
    }
    return { ...entry.body };
  }

  public async verifyDocumentAccessForRender(
    documentId: string,
    caller: CallerContext,
    hmacKey: string,
  ): Promise<void> {
    const doc = this.documents.get(documentId);
    if (!doc) {
      return;
    }
    if (doc.documentSecretHash) {
      if (
        !caller.documentSecret ||
        !verifySecret(caller.documentSecret, doc.documentSecretHash, hmacKey)
      ) {
        throw new ApiError(401, 'UNAUTHORIZED', 'Valid X-Document-Secret is required.');
      }
    }
  }

  public async saveRevisionTransaction(
    input: SaveTransactionInput,
  ): Promise<SaveTransactionResult> {
    const idemKey = `${input.scopeHash}:${input.documentId}:${input.idempotencyKey}`;
    const existingIdem = this.idempotency.get(idemKey);
    if (existingIdem && existingIdem.expiresAt.getTime() > Date.now()) {
      if (existingIdem.requestHash !== input.requestHash) {
        throw new ApiError(
          409,
          'IDEMPOTENCY_CONFLICT',
          'The idempotency key has already been used with different content.',
        );
      }
      return {
        kind: 'replayed',
        statusCode: existingIdem.statusCode,
        body: existingIdem.body,
      };
    }

    let doc = this.documents.get(input.documentId);
    if (!doc) {
      if (input.baseRevision !== null && input.baseRevision !== 0) {
        throw new ApiError(
          404,
          'DOCUMENT_NOT_FOUND',
          'The document does not exist and baseRevision was non-zero.',
        );
      }

      const generatedSecret = generateSecret();
      const secretHash = hashSecret(generatedSecret, input.hmacKey);

      doc = {
        documentId: input.documentId,
        ownerId: null,
        currentRevision: 0,
        documentSecretHash: secretHash,
        revisions: new Map(),
        members: new Map(),
        attachments: new Map(),
      };

      // Persist uploaded attachments first
      for (const att of input.attachments.values()) {
        const storageKey = `attachments/${input.documentId}/${att.id}`;
        await input.persistAttachment(storageKey, att.bytes);
        doc.attachments.set(att.id, {
          attachmentId: att.id,
          sha256: att.sha256,
          mimeType: att.mimeType,
          byteLength: att.byteLength,
          originalFilename: att.originalFilename,
          storageKey,
        });
      }

      const newRevision = 1;
      const storedSnapshot: DocumentSnapshot = {
        ...input.snapshot,
        revision: newRevision,
      };
      doc.currentRevision = newRevision;
      doc.revisions.set(newRevision, storedSnapshot);
      this.documents.set(input.documentId, doc);

      const savedAt = new Date().toISOString();
      const responseBody: SaveSuccessBody = {
        documentId: input.documentId,
        revision: newRevision,
        parentRevision: null,
        snapshotHash: input.snapshotHash,
        profileId: input.snapshot.profileId,
        profileVersion: input.snapshot.profileVersion,
        savedAt,
        state: 'saved',
      };

      // Never store plaintext documentSecret inside idempotency cache
      this.idempotency.set(idemKey, {
        requestHash: input.requestHash,
        statusCode: 201,
        body: responseBody,
        expiresAt: input.idempotencyExpiresAt,
      });

      return {
        kind: 'saved',
        statusCode: 201,
        body: generatedSecret
          ? { ...responseBody, documentSecret: generatedSecret }
          : responseBody,
      };
    }

    // Existing document secret check
    if (
      !doc.documentSecretHash ||
      !input.caller.documentSecret ||
      !verifySecret(input.caller.documentSecret, doc.documentSecretHash, input.hmacKey)
    ) {
      throw new ApiError(401, 'UNAUTHORIZED', 'Missing or invalid X-Document-Secret.');
    }

    // Optimistic concurrency check
    if (input.baseRevision !== doc.currentRevision) {
      const currentSnapshot = doc.revisions.get(doc.currentRevision);
      if (!currentSnapshot) {
        throw new ApiError(500, 'INTERNAL_ERROR', 'Current document revision snapshot is missing.');
      }
      return {
        kind: 'conflict',
        serverRevision: doc.currentRevision,
        currentSnapshot,
      };
    }

    for (const att of input.attachments.values()) {
      if (!doc.attachments.has(att.id)) {
        const storageKey = `attachments/${input.documentId}/${att.id}`;
        await input.persistAttachment(storageKey, att.bytes);
        doc.attachments.set(att.id, {
          attachmentId: att.id,
          sha256: att.sha256,
          mimeType: att.mimeType,
          byteLength: att.byteLength,
          originalFilename: att.originalFilename,
          storageKey,
        });
      }
    }

    const parentRevision = doc.currentRevision;
    const newRevision = parentRevision + 1;
    const storedSnapshot: DocumentSnapshot = {
      ...input.snapshot,
      revision: newRevision,
    };
    doc.currentRevision = newRevision;
    doc.revisions.set(newRevision, storedSnapshot);

    const savedAt = new Date().toISOString();
    const responseBody: SaveSuccessBody = {
      documentId: input.documentId,
      revision: newRevision,
      parentRevision,
      snapshotHash: input.snapshotHash,
      profileId: input.snapshot.profileId,
      profileVersion: input.snapshot.profileVersion,
      savedAt,
      state: 'saved',
    };

    this.idempotency.set(idemKey, {
      requestHash: input.requestHash,
      statusCode: 200,
      body: responseBody,
      expiresAt: input.idempotencyExpiresAt,
    });

    return {
      kind: 'saved',
      statusCode: 200,
      body: responseBody,
    };
  }

  public async createRenderJob(input: CreateRenderJobInput): Promise<RenderJobRecord> {
    const now = new Date();
    const record: RenderJobRecord = {
      jobId: input.jobId,
      documentId: input.documentId,
      revision: input.revision,
      ownerId: input.ownerId,
      jobSecretHash: input.jobSecretHash,
      status: 'queued',
      inputHash: input.inputHash,
      inputStorageKey: input.inputStorageKey,
      pdfStorageKey: null,
      pdfByteLength: null,
      pdfSha256: null,
      errorCode: null,
      errorMessage: null,
      errorNodeId: null,
      createdAt: now,
      updatedAt: now,
      expiresAt: input.expiresAt,
    };
    this.renderJobs.set(input.jobId, record);
    return { ...record };
  }

  public async getRenderJob(jobId: string): Promise<RenderJobRecord | null> {
    const job = this.renderJobs.get(jobId);
    if (!job) return null;
    if (job.expiresAt.getTime() <= Date.now()) {
      return null;
    }
    return { ...job };
  }

  public async markRenderJobProcessing(jobId: string): Promise<RenderJobRecord | null> {
    const job = this.renderJobs.get(jobId);
    if (!job) return null;
    job.status = 'processing';
    job.updatedAt = new Date();
    return { ...job };
  }

  public async markRenderJobSucceeded(
    jobId: string,
    result: { pdfStorageKey: string; pdfByteLength: number; pdfSha256: string },
  ): Promise<void> {
    const job = this.renderJobs.get(jobId);
    if (!job) return;
    job.status = 'succeeded';
    job.pdfStorageKey = result.pdfStorageKey;
    job.pdfByteLength = result.pdfByteLength;
    job.pdfSha256 = result.pdfSha256;
    job.errorCode = null;
    job.errorMessage = null;
    job.errorNodeId = null;
    job.updatedAt = new Date();
  }

  public async markRenderJobFailed(
    jobId: string,
    error: { code: string; message: string; nodeId?: string },
  ): Promise<void> {
    const job = this.renderJobs.get(jobId);
    if (!job) return;
    job.status = 'failed';
    job.errorCode = error.code;
    job.errorMessage = error.message;
    job.errorNodeId = error.nodeId ?? null;
    job.updatedAt = new Date();
  }

  public async deleteExpiredRecords(now: Date): Promise<{ deletedJobIds: string[] }> {
    const deletedJobIds: string[] = [];
    for (const [key, entry] of this.idempotency.entries()) {
      if (entry.expiresAt.getTime() <= now.getTime()) {
        this.idempotency.delete(key);
      }
    }
    for (const [jobId, job] of this.renderJobs.entries()) {
      if (job.expiresAt.getTime() <= now.getTime()) {
        deletedJobIds.push(jobId);
        this.renderJobs.delete(jobId);
      }
    }
    return { deletedJobIds };
  }
}
