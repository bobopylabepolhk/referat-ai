import {
  migrateSnapshot,
  sha256Hex,
  type DocumentSnapshot,
} from '@referat-ai/document-model';
import {
  DocumentApiError,
  type IApiErrorResponse,
  type IAttachmentUploadPayload,
  type IRenderResultRequestBody,
  type IRenderStatusRequestBody,
  type IRenderStatusResponse,
  type IRenderSubmitRequestBody,
  type IRenderSubmitResponse,
  type ISaveConflictResponse,
  type ISaveRequestBody,
  type ISaveSuccessResponse,
} from './types.ts';

export interface IDocumentApiClientConfig {
  baseUrl: string;
  renderPollIntervalMs?: number;
  fetchImpl?: typeof fetch;
}

export interface ISaveDocumentParams {
  snapshot: DocumentSnapshot;
  baseRevision: number | null;
  attachments: Map<string, Uint8Array>;
  documentSecret?: string;
  idempotencyKey?: string;
  signal?: AbortSignal;
}

export type SaveDocumentResult =
  | ({ conflict: false } & ISaveSuccessResponse)
  | {
      conflict: true;
      serverRevision: number;
      serverSnapshot: DocumentSnapshot;
      message: string;
    };

export interface IRenderDocumentParams {
  snapshot: DocumentSnapshot;
  attachments: Map<string, Uint8Array>;
  documentSecret?: string;
  signal?: AbortSignal;
  onAccepted?: (job: IRenderSubmitResponse) => void;
}

export interface IRenderDocumentResult {
  pdfBytes: Uint8Array;
  revision: number;
  jobId: string;
}

export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `idem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function buildAttachmentUploads(
  snapshot: DocumentSnapshot,
  attachmentBytes: Map<string, Uint8Array>,
): IAttachmentUploadPayload[] {
  const uploads: IAttachmentUploadPayload[] = [];
  for (const item of snapshot.attachments) {
    const bytes = attachmentBytes.get(item.id);
    if (!bytes) continue;
    uploads.push({
      id: item.id,
      mimeType: item.mimeType,
      byteLength: bytes.byteLength,
      originalFilename: item.originalFilename,
      sha256: sha256Hex(bytes),
      contentBase64: bytesToBase64(bytes),
    });
  }
  return uploads;
}

async function parseErrorResponse(response: Response): Promise<DocumentApiError> {
  try {
    const body = (await response.json()) as Partial<IApiErrorResponse>;
    return new DocumentApiError(
      response.status,
      body.code ?? 'HTTP_ERROR',
      body.message ?? `HTTP ${response.status}`,
      body.details,
      body.requestId,
    );
  } catch {
    return new DocumentApiError(
      response.status,
      'HTTP_ERROR',
      `Ошибка сервера (HTTP ${response.status})`,
    );
  }
}

export class DocumentApiClient {
  private readonly baseUrl: string;
  private readonly renderPollIntervalMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(config: IDocumentApiClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.renderPollIntervalMs =
      config.renderPollIntervalMs && config.renderPollIntervalMs > 0
        ? config.renderPollIntervalMs
        : 1000;
    this.fetchImpl = config.fetchImpl ?? ((...args) => globalThis.fetch(...args));
  }

  private url(path: '/save' | '/render'): string {
    return `${this.baseUrl}${path}`;
  }

  /**
   * POST /save — persists an immutable document revision with optimistic concurrency control.
   */
  async save(params: ISaveDocumentParams): Promise<SaveDocumentResult> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Idempotency-Key': params.idempotencyKey ?? generateIdempotencyKey(),
    };
    if (params.documentSecret) {
      headers['X-Document-Secret'] = params.documentSecret;
    }

    const body: ISaveRequestBody = {
      documentId: params.snapshot.documentId,
      baseRevision: params.baseRevision,
      clientRevision: params.snapshot.revision,
      snapshot: params.snapshot,
      attachments: buildAttachmentUploads(params.snapshot, params.attachments),
    };

    const response = await this.fetchImpl(this.url('/save'), {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: params.signal,
    });

    if (response.status === 409) {
      const conflictBody = (await response.json()) as
        | ISaveConflictResponse
        | IApiErrorResponse;
      if (conflictBody.code === 'REVISION_CONFLICT' && 'currentSnapshot' in conflictBody) {
        return {
          conflict: true,
          serverRevision: conflictBody.serverRevision,
          serverSnapshot: migrateSnapshot(conflictBody.currentSnapshot),
          message: conflictBody.message,
        };
      }
      throw new DocumentApiError(
        409,
        conflictBody.code,
        conflictBody.message,
        'details' in conflictBody ? conflictBody.details : undefined,
        'requestId' in conflictBody ? conflictBody.requestId : undefined,
      );
    }

    if (!response.ok) {
      throw await parseErrorResponse(response);
    }

    const data = (await response.json()) as ISaveSuccessResponse;
    return {
      conflict: false,
      ...data,
    };
  }

  /**
   * POST /render — submits an immutable snapshot, polls until compiled, and downloads PDF bytes.
   */
  async render(params: IRenderDocumentParams): Promise<IRenderDocumentResult> {
    const submitHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (params.documentSecret) {
      submitHeaders['X-Document-Secret'] = params.documentSecret;
    }

    const submitBody: IRenderSubmitRequestBody = {
      action: 'submit',
      documentId: params.snapshot.documentId,
      revision: params.snapshot.revision,
      snapshot: params.snapshot,
      attachments: buildAttachmentUploads(params.snapshot, params.attachments),
    };

    const submitRes = await this.fetchImpl(this.url('/render'), {
      method: 'POST',
      headers: submitHeaders,
      body: JSON.stringify(submitBody),
      signal: params.signal,
    });

    if (!submitRes.ok) {
      throw await parseErrorResponse(submitRes);
    }

    const job = (await submitRes.json()) as IRenderSubmitResponse;
    params.onAccepted?.(job);

    const jobHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (job.jobSecret) {
      jobHeaders['X-Job-Secret'] = job.jobSecret;
    }

    let latestStatus: IRenderStatusResponse = {
      jobId: job.jobId,
      documentId: job.documentId,
      revision: job.revision,
      status: job.status,
    };

    while (latestStatus.status === 'queued' || latestStatus.status === 'processing') {
      await sleepAbortable(this.renderPollIntervalMs, params.signal);

      const statusBody: IRenderStatusRequestBody = {
        action: 'status',
        jobId: job.jobId,
      };
      const statusRes = await this.fetchImpl(this.url('/render'), {
        method: 'POST',
        headers: jobHeaders,
        body: JSON.stringify(statusBody),
        signal: params.signal,
      });

      if (!statusRes.ok) {
        throw await parseErrorResponse(statusRes);
      }

      latestStatus = (await statusRes.json()) as IRenderStatusResponse;
    }

    if (latestStatus.status === 'failed') {
      throw new DocumentApiError(
        500,
        latestStatus.error?.code ?? 'RENDER_FAILED',
        latestStatus.error?.message ?? 'Не удалось собрать PDF на сервере.',
      );
    }

    const resultBody: IRenderResultRequestBody = {
      action: 'result',
      jobId: job.jobId,
    };
    const resultRes = await this.fetchImpl(this.url('/render'), {
      method: 'POST',
      headers: jobHeaders,
      body: JSON.stringify(resultBody),
      signal: params.signal,
    });

    if (!resultRes.ok) {
      throw await parseErrorResponse(resultRes);
    }

    const pdfBytes = new Uint8Array(await resultRes.arrayBuffer());
    return {
      pdfBytes,
      revision: latestStatus.revision ?? params.snapshot.revision,
      jobId: job.jobId,
    };
  }
}

export function createDocumentApiClient(config: IDocumentApiClientConfig): DocumentApiClient {
  return new DocumentApiClient(config);
}
