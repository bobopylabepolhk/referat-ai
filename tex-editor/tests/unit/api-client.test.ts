import { describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_PROFILES,
  computeAttachmentId,
  migrateSnapshot,
  sha256Hex,
  type DocumentSnapshot,
} from '@referat-ai/document-model';
import {
  DocumentApiError,
  bytesToBase64,
  createDocumentApiClient,
  createEnvApiAdapters,
  createEnvApiConfig,
  createHttpPdfRenderAdapter,
  createHttpPersistenceAdapter,
} from '../../src/api/index.ts';

function makeSnapshot(documentId = 'doc-api-1', revision = 1): {
  snapshot: DocumentSnapshot;
  attachments: Map<string, Uint8Array>;
  attId: string;
  pngBytes: Uint8Array;
} {
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 10, 20, 30]);
  const attId = computeAttachmentId(pngBytes);
  const snapshot = migrateSnapshot({
    schemaVersion: 2,
    documentId,
    revision,
    language: 'ru',
    paperType: 'referat',
    profileId: BUILTIN_PROFILES[0].id,
    profileVersion: BUILTIN_PROFILES[0].version,
    titlePage: {
      university: 'СПбПУ',
      title: 'Проверка API',
      authorName: 'И.И. Иванов',
      city: 'Санкт-Петербург',
      year: '2026',
    },
    content: {
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { id: 'h-1', level: 1, numbered: false },
          content: [{ type: 'text', text: 'Введение' }],
        },
      ],
    },
    sources: [],
    attachments: [
      {
        id: attId,
        mimeType: 'image/png',
        byteLength: pngBytes.byteLength,
        originalFilename: 'diagram.png',
      },
    ],
  });
  return { snapshot, attachments: new Map([[attId, pngBytes]]), attId, pngBytes };
}

describe('DocumentApiClient & adapters (/save and /render)', () => {
  it('encodes empty and >32KB multi-chunk byte arrays to valid base64', () => {
    expect(bytesToBase64(new Uint8Array(0))).toBe('');

    const large = new Uint8Array(40_000);
    for (let i = 0; i < large.length; i++) {
      large[i] = i % 251;
    }
    const b64 = bytesToBase64(large);
    const decoded = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    expect(decoded.length).toBe(40_000);
    expect(decoded[0]).toBe(0);
    expect(decoded[32768]).toBe(32768 % 251);
    expect(decoded[39999]).toBe(39999 % 251);
  });

  it('sends POST /save with canonical DocumentSnapshot, Idempotency-Key, sha256 attachments, and handles documentSecret', async () => {
    const { snapshot, attachments, attId, pngBytes } = makeSnapshot('doc-save-1', 1);
    const fetchMock = vi.fn<typeof fetch>();

    // First save -> 201 Created with documentSecret
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          documentId: snapshot.documentId,
          revision: 1,
          parentRevision: null,
          snapshotHash: 'sha256:abc',
          profileId: snapshot.profileId,
          profileVersion: snapshot.profileVersion,
          savedAt: '2026-12-06T12:00:00.000Z',
          state: 'saved',
          documentSecret: 'sec-initial-123',
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    // Second save -> 200 OK with X-Document-Secret verified
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          documentId: snapshot.documentId,
          revision: 2,
          parentRevision: 1,
          snapshotHash: 'sha256:def',
          profileId: snapshot.profileId,
          profileVersion: snapshot.profileVersion,
          savedAt: '2026-12-06T12:01:00.000Z',
          state: 'saved',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const client = createDocumentApiClient({
      baseUrl: 'http://localhost:3000///',
      renderPollIntervalMs: 0,
      fetchImpl: fetchMock,
    });
    const adapter = createHttpPersistenceAdapter(client);

    const firstRes = await adapter.saveSnapshot(snapshot, {
      baseRevision: null,
      attachments,
    });
    expect(firstRes.conflict).toBeFalsy();
    if (!firstRes.conflict) {
      expect(firstRes.serverRevision).toBe(1);
      expect(firstRes.documentSecret).toBe('sec-initial-123');
    }

    const [firstUrl, firstInit] = fetchMock.mock.calls[0];
    expect(firstUrl).toBe('http://localhost:3000/save');
    expect(firstInit?.method).toBe('POST');
    const firstHeaders = firstInit?.headers as Record<string, string>;
    expect(firstHeaders['Content-Type']).toBe('application/json');
    expect(firstHeaders['Idempotency-Key']).toBeTruthy();
    expect(firstHeaders['X-Document-Secret']).toBeUndefined();

    const parsedBody = JSON.parse(String(firstInit?.body));
    expect(parsedBody.documentId).toBe('doc-save-1');
    expect(parsedBody.baseRevision).toBeNull();
    expect(parsedBody.snapshot.schemaVersion).toBe(2);
    expect(parsedBody.snapshot.profileId).toBe('spbstu-gost-report');
    expect(parsedBody.attachments).toHaveLength(1);
    expect(parsedBody.attachments[0].id).toBe(attId);
    expect(parsedBody.attachments[0].mimeType).toBe('image/png');
    expect(parsedBody.attachments[0].sha256).toBe(sha256Hex(pngBytes));

    const secondRes = await adapter.saveSnapshot(
      { ...snapshot, revision: 2 },
      {
        baseRevision: 1,
        attachments,
        documentSecret: 'sec-initial-123',
      },
    );
    expect(secondRes.conflict).toBeFalsy();
    const [, secondInit] = fetchMock.mock.calls[1];
    const secondHeaders = secondInit?.headers as Record<string, string>;
    expect(secondHeaders['X-Document-Secret']).toBe('sec-initial-123');

    // Adapter works even when context is omitted and attachment bytes are absent
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          documentId: snapshot.documentId,
          revision: 3,
          parentRevision: 2,
          snapshotHash: 'sha256:ghi',
          profileId: snapshot.profileId,
          profileVersion: snapshot.profileVersion,
          savedAt: '2026-12-06T12:02:00.000Z',
          state: 'saved',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const noCtxRes = await adapter.saveSnapshot({ ...snapshot, revision: 3 });
    expect(noCtxRes.conflict).toBeFalsy();
    const thirdBody = JSON.parse(String(fetchMock.mock.calls[2][1]?.body));
    expect(thirdBody.baseRevision).toBeNull();
    expect(thirdBody.attachments).toEqual([]);
  });

  it('maps 409 REVISION_CONFLICT, throws on non-conflict 409/422/non-JSON errors, and forwards custom Idempotency-Key', async () => {
    const { snapshot, attachments } = makeSnapshot('doc-conflict', 4);
    const serverSnapshot = { ...snapshot, revision: 5 };
    const fetchMock = vi.fn<typeof fetch>();

    // 409 with REVISION_CONFLICT
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          code: 'REVISION_CONFLICT',
          message: 'Stale baseRevision',
          documentId: snapshot.documentId,
          clientBaseRevision: 4,
          serverRevision: 5,
          currentSnapshot: serverSnapshot,
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    // 409 with other error code (not REVISION_CONFLICT) -> throws DocumentApiError
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          code: 'LOCKED_DOCUMENT',
          message: 'Locked',
          requestId: 'req-lock',
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    // 422 JSON error
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          code: 'INVALID_DOCUMENT',
          message: 'Unresolved cross-reference',
          requestId: 'req-422',
        }),
        { status: 422, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    // 502 HTML non-JSON error
    fetchMock.mockResolvedValueOnce(
      new Response('<html>Bad Gateway</html>', {
        status: 502,
        headers: { 'Content-Type': 'text/html' },
      }),
    );

    const client = createDocumentApiClient({
      baseUrl: 'http://localhost:3000',
      fetchImpl: fetchMock,
    });

    const adapter = createHttpPersistenceAdapter(client);
    const conflictViaAdapter = await adapter.saveSnapshot(snapshot, {
      baseRevision: 4,
      attachments,
    });
    expect(conflictViaAdapter.conflict).toBe(true);
    if (conflictViaAdapter.conflict) {
      expect(conflictViaAdapter.serverRevision).toBe(5);
      expect(conflictViaAdapter.serverSnapshot.revision).toBe(5);
    }

    await expect(
      client.save({
        snapshot,
        baseRevision: 5,
        attachments,
        idempotencyKey: 'custom-idem-1',
      }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'LOCKED_DOCUMENT',
      requestId: 'req-lock',
    });
    const customHeaders = fetchMock.mock.calls[1][1]?.headers as Record<string, string>;
    expect(customHeaders['Idempotency-Key']).toBe('custom-idem-1');

    // 422 and 502 below correspond to queued responses 2 & 3; keep order exact before testing extra 409s:

    await expect(
      client.save({ snapshot, baseRevision: 5, attachments }),
    ).rejects.toMatchObject({
      name: 'DocumentApiError',
      status: 422,
      code: 'INVALID_DOCUMENT',
      requestId: 'req-422',
    });

    await expect(
      client.save({ snapshot, baseRevision: 5, attachments }),
    ).rejects.toMatchObject({
      name: 'DocumentApiError',
      status: 502,
      code: 'HTTP_ERROR',
    });

    // 409 with REVISION_CONFLICT code but missing currentSnapshot -> throws DocumentApiError
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ code: 'REVISION_CONFLICT', message: 'No snapshot payload' }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    await expect(
      client.save({ snapshot, baseRevision: 5, attachments }),
    ).rejects.toMatchObject({ status: 409, code: 'REVISION_CONFLICT' });

    // 409 with other error code WITH currentSnapshot -> still throws DocumentApiError
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ code: 'LOCKED_DOC', message: 'Locked', currentSnapshot: serverSnapshot }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    await expect(
      client.save({ snapshot, baseRevision: 5, attachments }),
    ).rejects.toMatchObject({ status: 409, code: 'LOCKED_DOC' });
  });

  it('executes async POST /render (submit -> status polling -> result PDF bytes) with separate X-Job-Secret', async () => {
    const { snapshot, attachments } = makeSnapshot('doc-render', 7);
    const pdfPayload = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n%%EOF');
    const fetchMock = vi.fn<typeof fetch>();

    // 1. submit -> 202
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          jobId: 'job-99',
          documentId: snapshot.documentId,
          revision: 7,
          status: 'queued',
          jobSecret: 'job-secret-xyz',
        }),
        { status: 202, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    // 2. status -> processing
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          jobId: 'job-99',
          documentId: snapshot.documentId,
          revision: 7,
          status: 'processing',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    // 3. status -> succeeded
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          jobId: 'job-99',
          documentId: snapshot.documentId,
          revision: 7,
          status: 'succeeded',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    // 4. result -> application/pdf
    fetchMock.mockResolvedValueOnce(
      new Response(pdfPayload, {
        status: 200,
        headers: { 'Content-Type': 'application/pdf' },
      }),
    );

    const client = createDocumentApiClient({
      baseUrl: 'http://localhost:3000',
      renderPollIntervalMs: 5,
      fetchImpl: fetchMock,
    });
    const pdfAdapter = createHttpPdfRenderAdapter(client);
    const onStatusChange = vi.fn();

    const result = await pdfAdapter.renderPdf({
      snapshot,
      tex: '',
      attachments,
      profile: BUILTIN_PROFILES[0],
      documentSecret: 'doc-secret-abc',
      onStatusChange,
    });

    expect(onStatusChange).toHaveBeenCalledWith('preparing');
    expect(result.revision).toBe(7);
    expect(Array.from(result.pdfBytes)).toEqual(Array.from(pdfPayload));

    const submitHeaders = fetchMock.mock.calls[0][1]?.headers as Record<string, string>;
    expect(submitHeaders['X-Document-Secret']).toBe('doc-secret-abc');
    expect(submitHeaders['X-Job-Secret']).toBeUndefined();

    const statusHeaders = fetchMock.mock.calls[1][1]?.headers as Record<string, string>;
    expect(statusHeaders['X-Job-Secret']).toBe('job-secret-xyz');
    expect(statusHeaders['X-Document-Secret']).toBeUndefined();

    const resultHeaders = fetchMock.mock.calls[3][1]?.headers as Record<string, string>;
    expect(resultHeaders['X-Job-Secret']).toBe('job-secret-xyz');
  });

  it('handles /render immediate succeeded, stage HTTP failures, failed job, and AbortSignal cancellation', async () => {
    const { snapshot, attachments } = makeSnapshot('doc-fail', 2);
    const pdfPayload = new TextEncoder().encode('%PDF-1.4\n%%EOF');

    // Immediate succeeded without status polling
    const fastFetch = vi.fn<typeof fetch>();
    fastFetch
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ jobId: 'job-fast', documentId: snapshot.documentId, revision: 2, status: 'succeeded' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(pdfPayload, { status: 200, headers: { 'Content-Type': 'application/pdf' } }),
      );
    const fastClient = createDocumentApiClient({ baseUrl: 'http://localhost:3000', fetchImpl: fastFetch });
    const fastRes = await fastClient.render({ snapshot, attachments });
    expect(fastFetch).toHaveBeenCalledTimes(2);
    expect(fastRes.jobId).toBe('job-fast');

    // Submit error (503)
    const submitErrFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 'QUEUE_FULL', message: 'Busy' }), { status: 503 }),
    );
    await expect(
      createDocumentApiClient({ baseUrl: 'http://localhost:3000', fetchImpl: submitErrFetch }).render({
        snapshot,
        attachments,
      }),
    ).rejects.toMatchObject({ status: 503, code: 'QUEUE_FULL' });

    // Failed status (without error detail object -> fallback RENDER_FAILED)
    const failFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ jobId: 'job-err', documentId: snapshot.documentId, revision: 2, status: 'queued' }),
          { status: 202 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ jobId: 'job-err', documentId: snapshot.documentId, revision: 2, status: 'failed' }),
          { status: 200 },
        ),
      );
    await expect(
      createDocumentApiClient({
        baseUrl: 'http://localhost:3000',
        renderPollIntervalMs: 1,
        fetchImpl: failFetch,
      }).render({ snapshot, attachments }),
    ).rejects.toMatchObject({
      name: 'DocumentApiError',
      status: 500,
      code: 'RENDER_FAILED',
    });

    // Status HTTP failure + missing jobSecret header check + Result HTTP failure
    const statusErrFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ jobId: 'j-stat', documentId: snapshot.documentId, revision: 2, status: 'queued' }),
          { status: 202 },
        ),
      )
      .mockResolvedValueOnce(new Response('{}', { status: 500 }));
    await expect(
      createDocumentApiClient({
        baseUrl: 'http://localhost:3000',
        renderPollIntervalMs: 1,
        fetchImpl: statusErrFetch,
      }).render({ snapshot, attachments }),
    ).rejects.toMatchObject({ status: 500, code: 'HTTP_ERROR', message: 'HTTP 500' });
    const statusHeaders = statusErrFetch.mock.calls[1][1]?.headers as Record<string, string>;
    expect(statusHeaders['X-Job-Secret']).toBeUndefined();

    const resultErrFetch = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ jobId: 'j1', documentId: snapshot.documentId, revision: 2, status: 'succeeded' }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response('not found', { status: 404 }));
    await expect(
      createDocumentApiClient({ baseUrl: 'http://localhost:3000', fetchImpl: resultErrFetch }).render({
        snapshot,
        attachments,
      }),
    ).rejects.toBeInstanceOf(DocumentApiError);

    // AbortSignal before poll wait
    const abortCtrl = new AbortController();
    const abortFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({ jobId: 'j-abort', documentId: snapshot.documentId, revision: 2, status: 'queued' }),
        { status: 202 },
      ),
    );
    abortCtrl.abort();
    await expect(
      createDocumentApiClient({
        baseUrl: 'http://localhost:3000',
        renderPollIntervalMs: 50,
        fetchImpl: abortFetch,
      }).render({ snapshot, attachments, signal: abortCtrl.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    // AbortSignal triggered mid-poll inside sleepAbortable
    const midAbortCtrl = new AbortController();
    const midAbortFetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({ jobId: 'j-mid', documentId: snapshot.documentId, revision: 2, status: 'queued' }),
        { status: 202 },
      ),
    );
    const renderPromise = createDocumentApiClient({
      baseUrl: 'http://localhost:3000',
      renderPollIntervalMs: 500,
      fetchImpl: midAbortFetch,
    }).render({ snapshot, attachments, signal: midAbortCtrl.signal });
    setTimeout(() => midAbortCtrl.abort(), 5);
    await expect(renderPromise).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('builds environment API config and wired adapters cleanly', async () => {
    const cfg = createEnvApiConfig();
    expect(cfg.baseUrl.length).toBeGreaterThan(0);
    expect(cfg.renderPollIntervalMs).toBeGreaterThan(0);

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          documentId: 'doc-env',
          revision: 1,
          parentRevision: null,
          snapshotHash: 'sha256:1',
          profileId: BUILTIN_PROFILES[0].id,
          profileVersion: BUILTIN_PROFILES[0].version,
          savedAt: '2026-12-06T12:00:00.000Z',
          state: 'saved',
        }),
        { status: 201 },
      ),
    );
    const { persistenceAdapter, pdfAdapter, client } = createEnvApiAdapters({
      baseUrl: 'http://localhost:3999',
      fetchImpl: fetchMock,
    });
    expect(client).toBeDefined();
    expect(pdfAdapter).toBeDefined();
    const { snapshot, attachments } = makeSnapshot('doc-env', 1);
    const res = await persistenceAdapter.saveSnapshot(snapshot, { baseRevision: null, attachments });
    expect(res.conflict).toBeFalsy();
    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:3999/save');
  });
});
