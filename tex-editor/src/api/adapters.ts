import type { IPdfRenderAdapter, IPersistenceAdapter } from '../schemas.ts';
import {
  createDocumentApiClient,
  type DocumentApiClient,
  type IDocumentApiClientConfig,
} from './client.ts';

export function createHttpPersistenceAdapter(
  client: DocumentApiClient,
): IPersistenceAdapter {
  return {
    async saveSnapshot(snapshot, context) {
      const result = await client.save({
        snapshot,
        baseRevision: context?.baseRevision ?? null,
        attachments: context?.attachments ?? new Map(),
        documentSecret: context?.documentSecret,
        signal: context?.signal,
      });

      if (result.conflict) {
        return {
          conflict: true,
          serverRevision: result.serverRevision,
          serverSnapshot: result.serverSnapshot,
        };
      }

      return {
        serverRevision: result.revision,
        savedAt: result.savedAt,
        documentSecret: result.documentSecret,
      };
    },
  };
}

export function createHttpPdfRenderAdapter(
  client: DocumentApiClient,
): IPdfRenderAdapter {
  return {
    async renderPdf(request) {
      const result = await client.render({
        snapshot: request.snapshot,
        attachments: request.attachments,
        documentSecret: request.documentSecret,
        signal: request.signal,
        onAccepted: () => {
          request.onStatusChange?.('preparing');
        },
      });
      return {
        pdfBytes: result.pdfBytes,
        revision: result.revision,
      };
    },
  };
}

export function createEnvApiConfig(): IDocumentApiClientConfig {
  const baseUrl = (import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:3000').trim();
  const rawPoll = Number.parseInt(import.meta.env.VITE_RENDER_POLL_INTERVAL ?? '1000', 10);
  const renderPollIntervalMs = Number.isFinite(rawPoll) && rawPoll > 0 ? rawPoll : 1000;
  return {
    baseUrl,
    renderPollIntervalMs,
  };
}

export function createEnvApiAdapters(overrides?: Partial<IDocumentApiClientConfig>): {
  client: DocumentApiClient;
  persistenceAdapter: IPersistenceAdapter;
  pdfAdapter: IPdfRenderAdapter;
} {
  const baseConfig = createEnvApiConfig();
  const client = createDocumentApiClient({
    ...baseConfig,
    ...overrides,
  });
  return {
    client,
    persistenceAdapter: createHttpPersistenceAdapter(client),
    pdfAdapter: createHttpPdfRenderAdapter(client),
  };
}
