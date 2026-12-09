import type { DocumentOutlineView } from '@referat-ai/document-model';
import { ApiError } from '../errors.ts';
import type {
  DocumentLintResponse,
  DocumentSectionResponse,
  DocumentSnapshotResponse,
  IDocumentServiceClient,
  PatchApplyResponse,
  PatchPreviewResponse,
  RenderStatusResponse,
  RenderSubmitResponse,
  SaveDocumentSuccess,
} from '../ports/clients.ts';

interface RemoteErrorBody {
  code?: string;
  message?: string;
  details?: Array<{ path?: string; code: string; nodeId?: string; message?: string }>;
  [key: string]: unknown;
}

export class HttpDocumentServiceClient implements IDocumentServiceClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(baseUrl: string, timeoutMs = 15_000) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
  }

  private async postJson<T>(
    endpoint: string,
    body: unknown,
    headers: Record<string, string | undefined> = {},
  ): Promise<{ status: number; data: T }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const reqHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    for (const [k, v] of Object.entries(headers)) {
      if (v) reqHeaders[k] = v;
    }

    try {
      const res = await fetch(`${this.baseUrl}${endpoint}`, {
        method: 'POST',
        headers: reqHeaders,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const data = (await res.json()) as T | RemoteErrorBody;
      if (!res.ok && res.status !== 409) {
        const errBody = data as RemoteErrorBody;
        throw new ApiError(
          res.status,
          errBody.code || 'DOCUMENT_SERVICE_ERROR',
          errBody.message || `document-service ${endpoint} failed with status ${res.status}`,
          { details: errBody.details, extraBody: errBody },
        );
      }
      return { status: res.status, data: data as T };
    } finally {
      clearTimeout(timer);
    }
  }

  public async save(params: {
    documentId: string;
    baseRevision: number | null;
    snapshot: Parameters<IDocumentServiceClient['save']>[0]['snapshot'];
    idempotencyKey: string;
    documentSecret?: string;
  }): Promise<SaveDocumentSuccess> {
    const { status, data } = await this.postJson<SaveDocumentSuccess | RemoteErrorBody>(
      '/save',
      {
        documentId: params.documentId,
        baseRevision: params.baseRevision,
        snapshot: params.snapshot,
        attachments: [],
      },
      {
        'Idempotency-Key': params.idempotencyKey,
        'X-Document-Secret': params.documentSecret,
      },
    );
    if (status === 409) {
      const conflict = data as RemoteErrorBody;
      throw new ApiError(409, conflict.code || 'REVISION_CONFLICT', conflict.message || 'Revision conflict.', {
        extraBody: conflict,
      });
    }
    return data as SaveDocumentSuccess;
  }

  public async getSnapshot(params: {
    documentId: string;
    revision?: number;
    includeDiagnostics?: boolean;
    documentSecret?: string;
  }): Promise<DocumentSnapshotResponse> {
    const { data } = await this.postJson<DocumentSnapshotResponse>(
      '/snapshot',
      {
        documentId: params.documentId,
        ...(params.revision !== undefined ? { revision: params.revision } : {}),
        ...(params.includeDiagnostics !== undefined
          ? { includeDiagnostics: params.includeDiagnostics }
          : {}),
      },
      { 'X-Document-Secret': params.documentSecret },
    );
    return data;
  }

  public async getOutline(params: {
    documentId: string;
    revision?: number;
    includeWordCounts?: boolean;
    includeDiagCounts?: boolean;
    documentSecret?: string;
  }): Promise<DocumentOutlineView> {
    const { data } = await this.postJson<DocumentOutlineView>(
      '/outline',
      {
        documentId: params.documentId,
        ...(params.revision !== undefined ? { revision: params.revision } : {}),
        ...(params.includeWordCounts !== undefined
          ? { includeWordCounts: params.includeWordCounts }
          : {}),
        ...(params.includeDiagCounts !== undefined
          ? { includeDiagCounts: params.includeDiagCounts }
          : {}),
      },
      { 'X-Document-Secret': params.documentSecret },
    );
    return data;
  }

  public async getSection(params: {
    documentId: string;
    revision?: number;
    sectionId: string;
    includeNeighbors?: boolean;
    documentSecret?: string;
  }): Promise<DocumentSectionResponse> {
    const { data } = await this.postJson<DocumentSectionResponse>(
      '/section',
      {
        documentId: params.documentId,
        ...(params.revision !== undefined ? { revision: params.revision } : {}),
        sectionId: params.sectionId,
        ...(params.includeNeighbors !== undefined
          ? { includeNeighbors: params.includeNeighbors }
          : {}),
      },
      { 'X-Document-Secret': params.documentSecret },
    );
    return data;
  }

  public async previewPatch(
    params: Parameters<IDocumentServiceClient['previewPatch']>[0],
  ): Promise<PatchPreviewResponse> {
    const { documentSecret, ...payload } = params;
    const { data } = await this.postJson<PatchPreviewResponse>('/patch/preview', payload, {
      'X-Document-Secret': documentSecret,
    });
    return data;
  }

  public async applyPatch(
    params: Parameters<IDocumentServiceClient['applyPatch']>[0],
  ): Promise<PatchApplyResponse> {
    const { documentSecret, idempotencyKey, ...payload } = params;
    const { status, data } = await this.postJson<
      (Omit<Extract<PatchApplyResponse, { conflict: false }>, 'conflict'> & { code?: string }) |
        { code?: string; serverRevision: number; conflictNodes?: string[]; message?: string }
    >('/patch/apply', payload, {
      'Idempotency-Key': idempotencyKey,
      'X-Document-Secret': documentSecret,
    });

    if (status === 409) {
      const conflictData = data as {
        code?: string;
        serverRevision?: number;
        conflictNodes?: string[];
        message?: string;
      };
      if (conflictData.code === 'IDEMPOTENCY_CONFLICT') {
        throw new ApiError(
          409,
          'IDEMPOTENCY_CONFLICT',
          conflictData.message || 'Idempotency conflict on /patch/apply.',
        );
      }
      return {
        conflict: true,
        serverRevision: conflictData.serverRevision ?? 0,
        conflictNodes: conflictData.conflictNodes ?? [],
      };
    }

    const okData = data as Omit<Extract<PatchApplyResponse, { conflict: false }>, 'conflict'>;
    return {
      conflict: false,
      ...okData,
    };
  }

  public async lint(
    params: Parameters<IDocumentServiceClient['lint']>[0],
  ): Promise<DocumentLintResponse> {
    const { documentSecret, ...payload } = params;
    const { data } = await this.postJson<DocumentLintResponse>('/lint', payload, {
      'X-Document-Secret': documentSecret,
    });
    return data;
  }

  public async renderSubmit(params: {
    documentId: string;
    revision: number;
    snapshot: Parameters<IDocumentServiceClient['renderSubmit']>[0]['snapshot'];
    documentSecret?: string;
  }): Promise<RenderSubmitResponse> {
    const { status, data } = await this.postJson<RenderSubmitResponse | RemoteErrorBody>(
      '/render',
      {
        action: 'submit',
        documentId: params.documentId,
        revision: params.revision,
        snapshot: params.snapshot,
        attachments: [],
      },
      { 'X-Document-Secret': params.documentSecret },
    );
    if (status >= 400) {
      const err = data as RemoteErrorBody;
      throw new ApiError(status, err.code || 'RENDER_SUBMIT_FAILED', err.message || 'Render submit failed.');
    }
    return data as RenderSubmitResponse;
  }

  public async renderStatus(params: {
    jobId: string;
    jobSecret?: string;
  }): Promise<RenderStatusResponse> {
    const { data } = await this.postJson<RenderStatusResponse>(
      '/render',
      { action: 'status', jobId: params.jobId },
      { 'X-Job-Secret': params.jobSecret },
    );
    return data;
  }

  public async renderResult(params: {
    jobId: string;
    jobSecret?: string;
  }): Promise<Uint8Array> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}/render`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(params.jobSecret ? { 'X-Job-Secret': params.jobSecret } : {}),
        },
        body: JSON.stringify({ action: 'result', jobId: params.jobId }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const err = (await res.json()) as RemoteErrorBody;
        throw new ApiError(res.status, err.code || 'RENDER_RESULT_FAILED', err.message || 'Render result unavailable.');
      }
      return new Uint8Array(await res.arrayBuffer());
    } finally {
      clearTimeout(timer);
    }
  }
}
