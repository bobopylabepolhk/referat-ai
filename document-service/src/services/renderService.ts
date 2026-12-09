import crypto from 'node:crypto';
import type { DocumentSnapshot, FormattingProfile } from '@referat-ai/document-model';
import type { AppConfig } from '../config.ts';
import { ApiError } from '../errors.ts';
import type { AppLogger } from '../logger.ts';
import type { IDocumentRepository, RenderJobRecord } from '../model/repository.ts';
import type { CallerContext } from '../security/auth.ts';
import {
  canonicalSnapshotHash,
  generateSecret,
  hashSecret,
  sha256HexNode,
  verifySecret,
} from '../security/secrets.ts';
import type { IArtifactStore } from '../storage/artifactStore.ts';
import {
  assertValidRenderResultPayload,
  assertValidRenderStatusPayload,
  assertValidRenderSubmitPayload,
} from '../validation/schemas.ts';
import {
  validateAndDecodeAttachments,
  validateSemanticSnapshot,
} from '../validation/semantic.ts';
import { CompileError, type ILatexCompiler } from './latexCompiler.ts';
import type { IRenderQueue, RenderJobAttemptContext } from './queue.ts';

interface StoredRenderInput {
  snapshot: DocumentSnapshot;
  profile: FormattingProfile;
  attachmentKeys: Record<string, string>;
}

export interface RenderSubmitHttpResponse {
  jobId: string;
  documentId: string;
  revision: number;
  status: 'queued';
  expiresAt: string;
  jobSecret?: string;
}

export interface RenderStatusHttpResponse {
  jobId: string;
  documentId: string;
  revision: number;
  status: RenderJobRecord['status'];
  pdfByteLength?: number;
  pdfSha256?: string;
  error?: {
    code: string;
    message: string;
    nodeId?: string;
  };
}

export class RenderService {
  private readonly repo: IDocumentRepository;
  private readonly artifactStore: IArtifactStore;
  private readonly queue: IRenderQueue;
  private readonly compiler: ILatexCompiler;
  private readonly config: AppConfig;
  private readonly logger: AppLogger;

  constructor(deps: {
    repo: IDocumentRepository;
    artifactStore: IArtifactStore;
    queue: IRenderQueue;
    compiler: ILatexCompiler;
    config: AppConfig;
    logger: AppLogger;
  }) {
    this.repo = deps.repo;
    this.artifactStore = deps.artifactStore;
    this.queue = deps.queue;
    this.compiler = deps.compiler;
    this.config = deps.config;
    this.logger = deps.logger;
  }

  public async submit(params: {
    rawBody: unknown;
    caller: CallerContext;
  }): Promise<{ statusCode: 202; retryAfterSeconds: number; body: RenderSubmitHttpResponse }> {
    const payload = assertValidRenderSubmitPayload(params.rawBody);

    await this.repo.verifyDocumentAccessForRender(
      payload.documentId,
      params.caller,
      this.config.secretHmacKey,
    );

    const profiles = await this.repo.getInstalledProfiles();
    const existingAttachments = await this.repo.getDocumentAttachments(payload.documentId);
    const existingIds = new Set(existingAttachments.keys());

    const decodedAttachments = validateAndDecodeAttachments(
      payload.attachments,
      payload.snapshot,
      existingIds,
      this.config.maxDecodedAttachmentBytes,
    );

    const { snapshot, profile } = validateSemanticSnapshot(
      payload.documentId,
      payload.snapshot,
      profiles,
      { requireStrictExportValidity: false },
    );

    const jobId = `job_${crypto.randomUUID().replace(/-/g, '')}`;
    const inputStorageKey = `render-inputs/${jobId}/input.json`;
    const attachmentKeys: Record<string, string> = {};

    for (const attRef of snapshot.attachments) {
      const uploaded = decodedAttachments.get(attRef.id);
      if (uploaded) {
        const key = `render-inputs/${jobId}/att/${attRef.id}`;
        await this.artifactStore.putAttachment(key, uploaded.bytes);
        attachmentKeys[attRef.id] = key;
      } else {
        const stored = existingAttachments.get(attRef.id);
        if (!stored) {
          throw new ApiError(
            422,
            'INVALID_DOCUMENT',
            `Attachment "${attRef.id}" could not be resolved.`,
          );
        }
        attachmentKeys[attRef.id] = stored.storageKey;
      }
    }

    const storedInput: StoredRenderInput = {
      snapshot: { ...snapshot, revision: payload.revision },
      profile,
      attachmentKeys,
    };
    await this.artifactStore.putJson(inputStorageKey, storedInput);

    const jobSecret = generateSecret();
    const jobSecretHash = hashSecret(jobSecret, this.config.secretHmacKey);
    const expiresAt = new Date(Date.now() + this.config.renderRetentionMs);
    const inputHash = canonicalSnapshotHash(storedInput.snapshot);

    await this.repo.createRenderJob({
      jobId,
      documentId: payload.documentId,
      revision: payload.revision,
      ownerId: null,
      jobSecretHash,
      inputHash,
      inputStorageKey,
      expiresAt,
    });

    try {
      await this.queue.enqueueRender(jobId);
    } catch (err) {
      this.logger.error({ err, jobId }, 'Failed to enqueue render job');
      await this.repo
        .markRenderJobFailed(jobId, {
          code: 'QUEUE_UNAVAILABLE',
          message: 'Render queue is temporarily unavailable.',
        })
        .catch(() => undefined);
      await this.artifactStore.deletePrefix(`render-inputs/${jobId}`).catch(() => undefined);
      throw new ApiError(503, 'QUEUE_UNAVAILABLE', 'Render queue is temporarily unavailable.');
    }

    return {
      statusCode: 202,
      retryAfterSeconds: 1,
      body: {
        jobId,
        documentId: payload.documentId,
        revision: payload.revision,
        status: 'queued',
        expiresAt: expiresAt.toISOString(),
        ...(jobSecret ? { jobSecret } : {}),
      },
    };
  }

  private async authorizeAndLoadJob(
    jobId: string,
    caller: CallerContext,
  ): Promise<RenderJobRecord> {
    const job = await this.repo.getRenderJob(jobId);
    if (!job) {
      throw new ApiError(404, 'JOB_NOT_FOUND', 'Render job was not found.');
    }

    if (
      !job.jobSecretHash ||
      !caller.jobSecret ||
      !verifySecret(caller.jobSecret, job.jobSecretHash, this.config.secretHmacKey)
    ) {
      throw new ApiError(404, 'JOB_NOT_FOUND', 'Render job was not found.');
    }
    return job;
  }

  public async getStatus(params: {
    rawBody: unknown;
    caller: CallerContext;
  }): Promise<RenderStatusHttpResponse> {
    const payload = assertValidRenderStatusPayload(params.rawBody);
    const job = await this.authorizeAndLoadJob(payload.jobId, params.caller);

    const response: RenderStatusHttpResponse = {
      jobId: job.jobId,
      documentId: job.documentId,
      revision: job.revision,
      status: job.status,
    };

    if (job.status === 'succeeded') {
      if (job.pdfByteLength !== null) response.pdfByteLength = job.pdfByteLength;
      if (job.pdfSha256) response.pdfSha256 = job.pdfSha256;
    } else if (job.status === 'failed') {
      response.error = {
        code: job.errorCode ?? 'TEX_COMPILE_FAILED',
        message: job.errorMessage ?? 'LaTeX compilation failed for this revision.',
        ...(job.errorNodeId ? { nodeId: job.errorNodeId } : {}),
      };
    }

    return response;
  }

  public async getResult(params: {
    rawBody: unknown;
    caller: CallerContext;
  }): Promise<{ filename: string; pdfBytes: Uint8Array }> {
    const payload = assertValidRenderResultPayload(params.rawBody);
    const job = await this.authorizeAndLoadJob(payload.jobId, params.caller);

    if (job.status === 'queued' || job.status === 'processing') {
      throw new ApiError(
        409,
        'RENDER_NOT_READY',
        'PDF compilation is still in progress for this job.',
      );
    }

    if (job.status === 'failed') {
      throw new ApiError(
        409,
        'RENDER_FAILED',
        job.errorMessage ?? 'PDF compilation failed for this job.',
      );
    }

    if (!job.pdfStorageKey) {
      throw new ApiError(404, 'JOB_NOT_FOUND', 'Compiled PDF artifact was not found.');
    }

    const pdfBytes = await this.artifactStore.getPdf(job.pdfStorageKey);
    if (!pdfBytes) {
      throw new ApiError(404, 'JOB_NOT_FOUND', 'Compiled PDF artifact was not found.');
    }

    const safeDocId = job.documentId.replace(/[^a-zA-Z0-9_-]/g, '_');
    return {
      filename: `${safeDocId}-rev${job.revision}.pdf`,
      pdfBytes,
    };
  }

  public async processRenderJob(
    jobId: string,
    context: RenderJobAttemptContext = { isFinalAttempt: true },
  ): Promise<void> {
    const startedAt = Date.now();
    const job = await this.repo.markRenderJobProcessing(jobId);
    if (!job) {
      this.logger.warn({ jobId }, 'Render job missing or expired when picked up by worker');
      return;
    }

    try {
      const storedInput = await this.artifactStore.getJson<StoredRenderInput>(
        job.inputStorageKey,
      );
      if (!storedInput) {
        await this.repo.markRenderJobFailed(jobId, {
          code: 'INPUT_MISSING',
          message: 'Render input snapshot could not be loaded.',
        });
        return;
      }

      const attachmentBytes = new Map<string, Uint8Array>();
      for (const [attId, storageKey] of Object.entries(storedInput.attachmentKeys)) {
        const bytes = await this.artifactStore.getAttachment(storageKey);
        if (!bytes) {
          await this.repo.markRenderJobFailed(jobId, {
            code: 'MISSING_ATTACHMENT_BYTES',
            message: 'Required attachment bytes could not be loaded.',
            nodeId: attId,
          });
          return;
        }
        attachmentBytes.set(attId, bytes);
      }

      const pdfBytes = await this.compiler.compile(
        storedInput.snapshot,
        storedInput.profile,
        attachmentBytes,
      );
      const pdfSha256 = sha256HexNode(pdfBytes);
      const pdfStorageKey = `render-outputs/${jobId}/output.pdf`;
      await this.artifactStore.putPdfAtomic(pdfStorageKey, pdfBytes);

      await this.repo.markRenderJobSucceeded(jobId, {
        pdfStorageKey,
        pdfByteLength: pdfBytes.byteLength,
        pdfSha256,
      });

      this.logger.info(
        {
          jobId,
          documentId: job.documentId,
          revision: job.revision,
          durationMs: Date.now() - startedAt,
          result: 'succeeded',
        },
        'Render job completed',
      );
    } catch (err) {
      if (err instanceof CompileError) {
        if (err.isTransient) {
          if (context.isFinalAttempt) {
            await this.repo
              .markRenderJobFailed(jobId, {
                code: err.code,
                message: err.message,
                nodeId: err.nodeId,
              })
              .catch(() => undefined);
          }
          throw err;
        }
        await this.repo.markRenderJobFailed(jobId, {
          code: err.code,
          message: err.message,
          nodeId: err.nodeId,
        });
        this.logger.warn(
          {
            jobId,
            durationMs: Date.now() - startedAt,
            result: 'failed',
            errorCode: err.code,
          },
          'Render job failed during compilation',
        );
        return;
      }

      // Unexpected storage/IO error -> allow queue retry if attempts remain, otherwise mark failed
      this.logger.error({ err, jobId }, 'Unexpected error while processing render job');
      if (context.isFinalAttempt) {
        await this.repo
          .markRenderJobFailed(jobId, {
            code: 'INTERNAL_RENDER_ERROR',
            message: 'PDF rendering failed after retries.',
          })
          .catch(() => undefined);
      }
      throw err;
    }
  }

  public async cleanupExpired(): Promise<void> {
    const { deletedJobIds } = await this.repo.deleteExpiredRecords(new Date());
    for (const jobId of deletedJobIds) {
      await this.artifactStore.deletePrefix(`render-inputs/${jobId}`).catch(() => undefined);
      await this.artifactStore.deletePrefix(`render-outputs/${jobId}`).catch(() => undefined);
    }
  }
}
