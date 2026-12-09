import fs from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDocumentServiceApp } from '../../src/app.ts';
import { loadConfig, type AppConfig } from '../../src/config.ts';
import { createLogger } from '../../src/logger.ts';
import { MemoryDocumentRepository } from '../../src/model/memoryRepository.ts';
import { StubLatexCompiler, type ILatexCompiler } from '../../src/services/latexCompiler.ts';
import { InProcessRenderQueue, type IRenderQueue } from '../../src/services/queue.ts';
import type { RenderService } from '../../src/services/renderService.ts';
import { FsArtifactStore } from '../../src/storage/artifactStore.ts';
import {
  makeAttachmentPayload,
  makeSamplePngBytes,
  makeValidSnapshot,
} from '../helpers/fixtures.ts';
import type { DocumentSnapshot } from '@referat-ai/document-model';

interface RunningServer {
  baseUrl: string;
  tempDir: string;
  repo: MemoryDocumentRepository;
  artifactStore: FsArtifactStore;
  renderService: RenderService;
  close: () => Promise<void>;
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) {
      await fn();
    }
  }
});

async function startTestServer(options?: {
  configOverrides?: Partial<AppConfig>;
  compilerDelayMs?: number;
  failForDocumentIds?: string[];
  repoOverride?: MemoryDocumentRepository;
  queueOverride?: IRenderQueue;
  compilerOverride?: ILatexCompiler;
}): Promise<RunningServer> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'referat-e2e-'));
  const baseCfg = loadConfig({});
  const config: AppConfig = {
    ...baseCfg,
    artifactStorageDir: tempDir,
    ...options?.configOverrides,
  };

  const logger = createLogger('silent', true);
  const repo = options?.repoOverride ?? new MemoryDocumentRepository();
  const artifactStore = new FsArtifactStore(tempDir);
  const queue = options?.queueOverride ?? new InProcessRenderQueue(2);
  const compiler =
    options?.compilerOverride ??
    new StubLatexCompiler({
      delayMs: options?.compilerDelayMs ?? 15,
      failForDocumentIds: options?.failForDocumentIds,
    });

  const { app, renderService } = createDocumentServiceApp({
    config,
    logger,
    repo,
    artifactStore,
    queue,
    compiler,
  });

  await queue.start((jobId, context) => renderService.processRenderJob(jobId, context));

  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const close = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await queue.stop();
    await fs.rm(tempDir, { recursive: true, force: true });
  };

  cleanups.push(close);
  return { baseUrl, tempDir, repo, artifactStore, renderService, close };
}

describe('document-service HTTP E2E', () => {
  it('implements full /save optimistic concurrency, idempotency, secret isolation, and attachment reuse', async () => {
    const { baseUrl } = await startTestServer();
    const png = makeSamplePngBytes(11);
    const att = makeAttachmentPayload(png, 'fig.png');
    const snap1 = makeValidSnapshot({ documentId: 'doc_e2e_1', revision: 1, withAttachment: att });

    // 1. First POST /save -> 201 Created + documentSecret
    const res1 = await fetch(`${baseUrl}/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'save-key-1',
      },
      body: JSON.stringify({
        documentId: snap1.documentId,
        baseRevision: null,
        clientRevision: 1,
        snapshot: snap1,
        attachments: [att],
      }),
    });
    expect(res1.status).toBe(201);
    const body1 = (await res1.json()) as {
      revision: number;
      parentRevision: number | null;
      documentSecret: string;
      state: string;
    };
    expect(body1.revision).toBe(1);
    expect(body1.parentRevision).toBeNull();
    expect(body1.state).toBe('saved');
    expect(body1.documentSecret).toBeTruthy();

    // 2. Idempotent retry with same key + same payload returns 201 without creating rev 2
    const retryRes1 = await fetch(`${baseUrl}/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'save-key-1',
      },
      body: JSON.stringify({
        documentId: snap1.documentId,
        baseRevision: null,
        clientRevision: 1,
        snapshot: snap1,
        attachments: [att],
      }),
    });
    expect(retryRes1.status).toBe(201);
    const retryBody1 = (await retryRes1.json()) as { revision: number; documentSecret?: string };
    expect(retryBody1.revision).toBe(1);
    expect(retryBody1.documentSecret).toBeUndefined(); // documentSecret returned only once

    // 3. Reusing same Idempotency-Key with different content -> 409 IDEMPOTENCY_CONFLICT
    const snapModified = makeValidSnapshot({
      documentId: snap1.documentId,
      revision: 1,
      withAttachment: att,
      title: 'Другая тема',
    });
    const idemConflictRes = await fetch(`${baseUrl}/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'save-key-1',
      },
      body: JSON.stringify({
        documentId: snap1.documentId,
        baseRevision: null,
        clientRevision: 1,
        snapshot: snapModified,
        attachments: [att],
      }),
    });
    expect(idemConflictRes.status).toBe(409);
    expect(((await idemConflictRes.json()) as { code: string }).code).toBe(
      'IDEMPOTENCY_CONFLICT',
    );

    // 4. Possession of documentId alone is insufficient to overwrite (401)
    const unauthRes = await fetch(`${baseUrl}/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'save-key-unauth',
      },
      body: JSON.stringify({
        documentId: snap1.documentId,
        baseRevision: 1,
        snapshot: snapModified,
        attachments: [],
      }),
    });
    expect(unauthRes.status).toBe(401);

    // 5. Subsequent save with X-Document-Secret and reused attachment ID (no attachment bytes resent) -> 200 OK rev 2
    const res2 = await fetch(`${baseUrl}/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'save-key-2',
        'X-Document-Secret': body1.documentSecret,
      },
      body: JSON.stringify({
        documentId: snap1.documentId,
        baseRevision: 1,
        clientRevision: 2,
        snapshot: { ...snapModified, revision: 2 },
        attachments: [],
      }),
    });
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as { revision: number; parentRevision: number };
    expect(body2.revision).toBe(2);
    expect(body2.parentRevision).toBe(1);

    // 6. Stale baseRevision -> 409 REVISION_CONFLICT with serverRevision=2 and currentSnapshot
    const staleRes = await fetch(`${baseUrl}/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'save-key-stale',
        'X-Document-Secret': body1.documentSecret,
      },
      body: JSON.stringify({
        documentId: snap1.documentId,
        baseRevision: 1,
        snapshot: { ...snap1, revision: 2 },
        attachments: [],
      }),
    });
    expect(staleRes.status).toBe(409);
    const staleBody = (await staleRes.json()) as {
      code: string;
      serverRevision: number;
      currentSnapshot: { revision: number; titlePage: { title: string } };
    };
    expect(staleBody.code).toBe('REVISION_CONFLICT');
    expect(staleBody.serverRevision).toBe(2);
    expect(staleBody.currentSnapshot.revision).toBe(2);
    expect(staleBody.currentSnapshot.titlePage.title).toBe('Другая тема');
  });

  it('works seamlessly end-to-end with tex-editor DocumentApiClient (/save + /render)', async () => {
    const { createDocumentApiClient } = (await import(
      '../../../tex-editor/src/api/client.ts' as string
    )) as {
      createDocumentApiClient: (cfg: {
        baseUrl: string;
        renderPollIntervalMs?: number;
      }) => {
        save(params: {
          snapshot: DocumentSnapshot;
          baseRevision: number | null;
          attachments: Map<string, Uint8Array>;
        }): Promise<
          | { conflict: false; revision: number; documentSecret?: string }
          | { conflict: true }
        >;
        render(params: {
          snapshot: DocumentSnapshot;
          attachments: Map<string, Uint8Array>;
          documentSecret?: string;
        }): Promise<{ pdfBytes: Uint8Array; revision: number; jobId: string }>;
      };
    };

    const { baseUrl } = await startTestServer({ compilerDelayMs: 20 });
    const png = makeSamplePngBytes(21);
    const att = makeAttachmentPayload(png);
    const snapshot = makeValidSnapshot({
      documentId: 'doc_client_e2e',
      revision: 1,
      withAttachment: att,
    });

    const client = createDocumentApiClient({
      baseUrl,
      renderPollIntervalMs: 15,
    });

    const attachmentsMap = new Map([[att.id, png]]);
    const saveRes = await client.save({
      snapshot,
      baseRevision: null,
      attachments: attachmentsMap,
    });
    expect(saveRes.conflict).toBe(false);
    if (saveRes.conflict) throw new Error('Unexpected conflict');
    expect(saveRes.revision).toBe(1);
    expect(saveRes.documentSecret).toBeTruthy();

    const renderRes = await client.render({
      snapshot: { ...snapshot, revision: saveRes.revision },
      attachments: attachmentsMap,
      documentSecret: saveRes.documentSecret,
    });
    expect(renderRes.revision).toBe(1);
    const pdfText = new TextDecoder().decode(renderRes.pdfBytes);
    expect(pdfText.startsWith('%PDF-1.4')).toBe(true);
    expect(pdfText).toContain('doc_client_e2e');
  });

  it('enforces render job secret isolation, 409 RENDER_NOT_READY / RENDER_FAILED, and PDF headers', async () => {
    const { baseUrl } = await startTestServer({
      compilerDelayMs: 80,
      failForDocumentIds: ['doc_fail_render'],
    });

    // Save a document first so we get a documentSecret
    const snapOk = makeValidSnapshot({ documentId: 'doc_render_iso', revision: 1 });
    const saveRes = await fetch(`${baseUrl}/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'iso-save-1',
      },
      body: JSON.stringify({
        documentId: snapOk.documentId,
        baseRevision: null,
        snapshot: snapOk,
        attachments: [],
      }),
    });
    const { documentSecret } = (await saveRes.json()) as { documentSecret: string };

    // Submit render
    const submitRes = await fetch(`${baseUrl}/render`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Document-Secret': documentSecret,
      },
      body: JSON.stringify({
        action: 'submit',
        documentId: snapOk.documentId,
        revision: 1,
        snapshot: snapOk,
        attachments: [],
      }),
    });
    expect(submitRes.status).toBe(202);
    expect(submitRes.headers.get('retry-after')).toBe('1');
    const submitBody = (await submitRes.json()) as { jobId: string; jobSecret: string };

    // Using X-Document-Secret instead of X-Job-Secret must fail with 404 (non-interchangeable)
    const wrongSecretStatus = await fetch(`${baseUrl}/render`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Job-Secret': documentSecret,
      },
      body: JSON.stringify({ action: 'status', jobId: submitBody.jobId }),
    });
    expect(wrongSecretStatus.status).toBe(404);

    // Calling result immediately while queued/processing -> 409 RENDER_NOT_READY
    const earlyResult = await fetch(`${baseUrl}/render`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Job-Secret': submitBody.jobSecret,
      },
      body: JSON.stringify({ action: 'result', jobId: submitBody.jobId }),
    });
    expect(earlyResult.status).toBe(409);
    expect(((await earlyResult.json()) as { code: string }).code).toBe('RENDER_NOT_READY');

    // Wait for completion
    let status = 'queued';
    for (let i = 0; i < 20 && (status === 'queued' || status === 'processing'); i++) {
      await new Promise((r) => setTimeout(r, 25));
      const stRes = await fetch(`${baseUrl}/render`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Job-Secret': submitBody.jobSecret,
        },
        body: JSON.stringify({ action: 'status', jobId: submitBody.jobId }),
      });
      status = ((await stRes.json()) as { status: string }).status;
    }
    expect(status).toBe('succeeded');

    const pdfRes = await fetch(`${baseUrl}/render`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Job-Secret': submitBody.jobSecret,
      },
      body: JSON.stringify({ action: 'result', jobId: submitBody.jobId }),
    });
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get('content-type')).toContain('application/pdf');
    expect(pdfRes.headers.get('cache-control')).toBe('no-store');
    expect(pdfRes.headers.get('content-disposition')).toContain('doc_render_iso-rev1.pdf');

    // Failed compile test -> status: failed + result -> 409 RENDER_FAILED
    const snapFail = makeValidSnapshot({ documentId: 'doc_fail_render', revision: 1 });
    const failSubmit = await fetch(`${baseUrl}/render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'submit',
        documentId: snapFail.documentId,
        revision: 1,
        snapshot: snapFail,
        attachments: [],
      }),
    });
    const failJob = (await failSubmit.json()) as { jobId: string; jobSecret: string };
    await new Promise((r) => setTimeout(r, 150));

    const failStatusRes = await fetch(`${baseUrl}/render`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Job-Secret': failJob.jobSecret,
      },
      body: JSON.stringify({ action: 'status', jobId: failJob.jobId }),
    });
    const failStatus = (await failStatusRes.json()) as {
      status: string;
      error?: { code: string };
    };
    expect(failStatus.status).toBe('failed');
    expect(failStatus.error?.code).toBe('TEX_COMPILE_FAILED');

    const failResultRes = await fetch(`${baseUrl}/render`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Job-Secret': failJob.jobSecret,
      },
      body: JSON.stringify({ action: 'result', jobId: failJob.jobId }),
    });
    expect(failResultRes.status).toBe(409);
    expect(((await failResultRes.json()) as { code: string }).code).toBe('RENDER_FAILED');
  });

  it('returns JSON for malformed JSON (400), oversized body (413), unknown routes (404), and rate limits (429)', async () => {
    const { baseUrl } = await startTestServer({
      configOverrides: {
        maxJsonBodyBytes: 1024,
        rateLimitMaxRequests: 3,
        rateLimitWindowMs: 10_000,
      },
    });

    const malformed = await fetch(`${baseUrl}/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'k1' },
      body: '{"bad": ',
    });
    expect(malformed.status).toBe(400);
    expect(malformed.headers.get('content-type')).toContain('application/json');

    const oversized = await fetch(`${baseUrl}/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'k2' },
      body: JSON.stringify({ pad: 'x'.repeat(2048) }),
    });
    expect(oversized.status).toBe(413);
    expect(((await oversized.json()) as { code: string }).code).toBe('PAYLOAD_TOO_LARGE');

    const notFound = await fetch(`${baseUrl}/status`, { method: 'GET' });
    expect(notFound.status).toBe(404);
    expect(((await notFound.json()) as { code: string }).code).toBe('NOT_FOUND');

    // 4th request hits rate limit (3 max) and includes Retry-After + route-specific code
    const rateLimited = await fetch(`${baseUrl}/render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(rateLimited.status).toBe(429);
    expect(Number(rateLimited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(((await rateLimited.json()) as { code: string }).code).toBe('RENDER_RATE_LIMITED');
  });

  it('prevents attachment-existence oracle, supports order-independent idempotency, and handles queue/compile/storage failures cleanly', async () => {
    // 1. Attachment-existence oracle + order-independent attachment idempotency
    const { baseUrl, tempDir, renderService } = await startTestServer({ compilerDelayMs: 5 });
    const pngA = makeSamplePngBytes(51);
    const pngB = makeSamplePngBytes(52);
    const attA = makeAttachmentPayload(pngA, 'a.png');
    const attB = makeAttachmentPayload(pngB, 'b.png');
    const snapTwoAtts = makeValidSnapshot({
      documentId: 'doc_oracle_test',
      revision: 1,
      withAttachment: attA,
    });
    snapTwoAtts.attachments.push({
      id: attB.id,
      mimeType: attB.mimeType,
      byteLength: attB.byteLength,
      originalFilename: attB.originalFilename,
    });

    const save1 = await fetch(`${baseUrl}/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'order-k1' },
      body: JSON.stringify({
        documentId: snapTwoAtts.documentId,
        baseRevision: null,
        snapshot: snapTwoAtts,
        attachments: [attA, attB],
      }),
    });
    expect(save1.status).toBe(201);
    const { documentSecret } = (await save1.json()) as { documentSecret: string };

    // Order-independent idempotency retry ([attB, attA] instead of [attA, attB], same unauthenticated initial request)
    const retryReordered = await fetch(`${baseUrl}/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'order-k1',
      },
      body: JSON.stringify({
        documentId: snapTwoAtts.documentId,
        baseRevision: null,
        snapshot: snapTwoAtts,
        attachments: [attB, attA],
      }),
    });
    expect(retryReordered.status).toBe(201);
    expect(((await retryReordered.json()) as { revision: number }).revision).toBe(1);

    // Unauthenticated caller trying to reuse attA.id without bytes must get 401 (not 422 MISSING_ATTACHMENT_BYTES oracle)
    const oracleProbe = await fetch(`${baseUrl}/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'oracle-probe',
      },
      body: JSON.stringify({
        documentId: snapTwoAtts.documentId,
        baseRevision: 1,
        snapshot: { ...snapTwoAtts, revision: 2 },
        attachments: [],
      }),
    });
    expect(oracleProbe.status).toBe(401);

    // 2. Render expiration cleanup removes entire per-job input & output directories (including inline attachments)
    const renderSub = await fetch(`${baseUrl}/render`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Document-Secret': documentSecret,
      },
      body: JSON.stringify({
        action: 'submit',
        documentId: snapTwoAtts.documentId,
        revision: 1,
        snapshot: snapTwoAtts,
        attachments: [attA],
      }),
    });
    expect(renderSub.status).toBe(202);
    const renderJob = (await renderSub.json()) as { jobId: string };
    await new Promise((r) => setTimeout(r, 60));

    // Confirm files exist before expiry
    const inputDir = path.join(tempDir, 'render-inputs', renderJob.jobId);
    const outputDir = path.join(tempDir, 'render-outputs', renderJob.jobId);
    expect((await fs.readdir(inputDir)).length).toBeGreaterThan(0);
    expect((await fs.readdir(outputDir)).length).toBeGreaterThan(0);

    // Simulate expiration and run cleanup
    await (async () => {
      const server2 = await startTestServer({
        configOverrides: { renderRetentionMs: 1 },
        compilerDelayMs: 5,
      });
      const sub2 = await fetch(`${server2.baseUrl}/render`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'submit',
          documentId: 'doc_expire_check',
          revision: 1,
          snapshot: makeValidSnapshot({ documentId: 'doc_expire_check', withAttachment: attA }),
          attachments: [attA],
        }),
      });
      const j2 = (await sub2.json()) as { jobId: string };
      await new Promise((r) => setTimeout(r, 30));
      await server2.renderService.cleanupExpired();
      await expect(
        fs.stat(path.join(server2.tempDir, 'render-inputs', j2.jobId)),
      ).rejects.toThrow();
      await expect(
        fs.stat(path.join(server2.tempDir, 'render-outputs', j2.jobId)),
      ).rejects.toThrow();
    })();
    void renderService;

    // 3. Queue enqueue failure -> 503 QUEUE_UNAVAILABLE and cleans up render-inputs/<jobId>
    const failingQueue: IRenderQueue = {
      async start() {},
      async enqueueRender() {
        throw new Error('pg-boss down');
      },
      async stop() {},
    };
    const qServer = await startTestServer({ queueOverride: failingQueue });
    const qFailRes = await fetch(`${qServer.baseUrl}/render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'submit',
        documentId: 'doc_q_fail',
        revision: 1,
        snapshot: makeValidSnapshot({ documentId: 'doc_q_fail', withAttachment: attA }),
        attachments: [attA],
      }),
    });
    expect(qFailRes.status).toBe(503);
    expect(((await qFailRes.json()) as { code: string }).code).toBe('QUEUE_UNAVAILABLE');
    const qInputs = await fs.readdir(path.join(qServer.tempDir, 'render-inputs')).catch(() => []);
    expect(qInputs).toEqual([]);

    // 4. Final-attempt unexpected compiler error marks job failed (never stuck in processing)
    const crashingCompiler: ILatexCompiler = {
      async compile() {
        throw new Error('disk full');
      },
    };
    const cServer = await startTestServer({ compilerOverride: crashingCompiler });
    const cSub = await fetch(`${cServer.baseUrl}/render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'submit',
        documentId: 'doc_crash_compile',
        revision: 1,
        snapshot: makeValidSnapshot({ documentId: 'doc_crash_compile' }),
        attachments: [],
      }),
    });
    const cJob = (await cSub.json()) as { jobId: string; jobSecret: string };
    await new Promise((r) => setTimeout(r, 40));
    const cStatus = await fetch(`${cServer.baseUrl}/render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Job-Secret': cJob.jobSecret },
      body: JSON.stringify({ action: 'status', jobId: cJob.jobId }),
    });
    const cStatusBody = (await cStatus.json()) as { status: string; error?: { code: string } };
    expect(cStatusBody.status).toBe('failed');
    expect(cStatusBody.error?.code).toBe('INTERNAL_RENDER_ERROR');

    // 5. Transient storage/DB connection error returns 503 STORAGE_UNAVAILABLE
    const downRepo = new MemoryDocumentRepository();
    downRepo.getSavePrecheck = async () => {
      const err = new Error('connect ECONNREFUSED') as Error & { code: string };
      err.code = 'ECONNREFUSED';
      throw err;
    };
    const dbDownServer = await startTestServer({ repoOverride: downRepo });
    const dbDownRes = await fetch(`${dbDownServer.baseUrl}/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'db-down-1' },
      body: JSON.stringify({
        documentId: 'doc_db_down',
        baseRevision: null,
        snapshot: makeValidSnapshot({ documentId: 'doc_db_down' }),
        attachments: [],
      }),
    });
    expect(dbDownRes.status).toBe(503);
    expect(((await dbDownRes.json()) as { code: string }).code).toBe('STORAGE_UNAVAILABLE');
  });
});
