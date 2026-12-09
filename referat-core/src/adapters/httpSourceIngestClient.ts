import { ApiError } from '../errors.ts';
import type {
  ISourceIngestClient,
  SourceIngestResult,
  SourceVerifyQuoteResult,
} from '../ports/clients.ts';
import type { SourceKind } from '../types/domain.ts';

interface IngestErrorEnvelope {
  error?: {
    code?: string;
    message?: string;
  };
}

export class HttpSourceIngestClient implements ISourceIngestClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(baseUrl: string, timeoutMs = 180_000) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
  }

  private async post<T>(endpoint: string, body: unknown, timeoutMs = this.timeoutMs): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const json = (await res.json()) as T | IngestErrorEnvelope;
      if (!res.ok) {
        const err = (json as IngestErrorEnvelope).error;
        throw new ApiError(
          res.status,
          err?.code || 'SOURCE_INGEST_ERROR',
          err?.message || `source-ingest ${endpoint} failed with status ${res.status}`,
        );
      }
      return json as T;
    } finally {
      clearTimeout(timer);
    }
  }

  public async ingest(params: {
    storageKey?: string;
    text?: string;
    mimeType?: string;
    sourceKind: SourceKind;
    filename?: string;
  }): Promise<SourceIngestResult> {
    return this.post<SourceIngestResult>('/ingest', {
      ...(params.storageKey ? { storage_key: params.storageKey } : {}),
      ...(params.text !== undefined ? { text: params.text } : {}),
      ...(params.mimeType ? { mime_type: params.mimeType } : {}),
      source_kind: params.sourceKind,
      ...(params.filename ? { filename: params.filename } : {}),
    });
  }

  public async verifyQuote(params: {
    storageKey: string;
    quoteText: string;
    claimedPage?: number;
    pageWindow?: number;
  }): Promise<SourceVerifyQuoteResult> {
    return this.post<SourceVerifyQuoteResult>(
      '/verify-quote',
      {
        storage_key: params.storageKey,
        quote_text: params.quoteText,
        ...(params.claimedPage !== undefined ? { claimed_page: params.claimedPage } : {}),
        ...(params.pageWindow !== undefined ? { page_window: params.pageWindow } : {}),
      },
      15_000,
    );
  }

  public async embedQuery(query: string): Promise<number[]> {
    const res = await this.post<{ embedding: number[] | null; embeddings: number[][] }>(
      '/embed-query',
      { query },
      10_000,
    );
    const vec = res.embedding ?? res.embeddings[0];
    if (!vec) {
      throw new ApiError(502, 'SOURCE_INGEST_ERROR', 'Empty embedding returned by source-ingest.');
    }
    return vec;
  }
}
