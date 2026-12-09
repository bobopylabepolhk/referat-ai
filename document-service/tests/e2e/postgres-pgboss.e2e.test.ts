import fs from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { createDocumentServiceApp } from '../../src/app.ts';
import { loadConfig } from '../../src/config.ts';
import { createLogger } from '../../src/logger.ts';
import { PostgresDocumentRepository } from '../../src/model/postgresRepository.ts';
import { StubLatexCompiler } from '../../src/services/latexCompiler.ts';
import { PgBossRenderQueue } from '../../src/services/queue.ts';
import { FsArtifactStore } from '../../src/storage/artifactStore.ts';
import {
  makeAttachmentPayload,
  makeSamplePngBytes,
  makeValidSnapshot,
} from '../helpers/fixtures.ts';

const { Pool } = pg;

const databaseUrl = process.env.DATABASE_URL?.trim();

describe.skipIf(!databaseUrl)('PostgreSQL + pg-boss E2E', () => {
  it('persists immutable revisions under concurrent /save and compiles PDF via pg-boss', async () => {
    const pool = new Pool({ connectionString: databaseUrl });
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'referat-pg-e2e-'));
    const logger = createLogger('silent', true);
    const repo = new PostgresDocumentRepository(pool);

    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const migrationsDir = path.resolve(currentDir, '../../migrations');
    await repo.runMigrations(migrationsDir);
    await repo.seedProfiles();

    const config = loadConfig({
      DATABASE_URL: databaseUrl,
      ARTIFACT_STORAGE_DIR: tempDir,
    });
    const artifactStore = new FsArtifactStore(tempDir);
    const compiler = new StubLatexCompiler({ delayMs: 25 });
    const queue = new PgBossRenderQueue({
      databaseUrl: config.databaseUrl,
      concurrency: 2,
      compileTimeoutMs: 30_000,
      logger,
      pollingIntervalSeconds: 0.5,
    });

    const { app, renderService } = createDocumentServiceApp({
      config,
      logger,
      repo,
      artifactStore,
      queue,
      compiler,
    });

    await queue.start((jobId, ctx) => renderService.processRenderJob(jobId, ctx));
    const server: Server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const addr = server.address() as AddressInfo;
      const baseUrl = `http://127.0.0.1:${addr.port}`;
      const docId = `doc_pg_${Date.now()}`;
      const png = makeSamplePngBytes(33);
      const att = makeAttachmentPayload(png);
      const snap = makeValidSnapshot({ documentId: docId, revision: 1, withAttachment: att });

      // 1. Initial save
      const r1 = await fetch(`${baseUrl}/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `${docId}-1` },
        body: JSON.stringify({
          documentId: docId,
          baseRevision: null,
          snapshot: snap,
          attachments: [att],
        }),
      });
      expect(r1.status).toBe(201);
      const b1 = (await r1.json()) as { revision: number; documentSecret: string };
      expect(b1.revision).toBe(1);

      // 2. Concurrent race on baseRevision=1: exactly one 200 and one 409 REVISION_CONFLICT
      const [raceA, raceB] = await Promise.all([
        fetch(`${baseUrl}/save`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': `${docId}-race-a`,
            'X-Document-Secret': b1.documentSecret,
          },
          body: JSON.stringify({
            documentId: docId,
            baseRevision: 1,
            snapshot: makeValidSnapshot({ documentId: docId, revision: 2, withAttachment: att, title: 'Race A' }),
            attachments: [],
          }),
        }),
        fetch(`${baseUrl}/save`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': `${docId}-race-b`,
            'X-Document-Secret': b1.documentSecret,
          },
          body: JSON.stringify({
            documentId: docId,
            baseRevision: 1,
            snapshot: makeValidSnapshot({ documentId: docId, revision: 2, withAttachment: att, title: 'Race B' }),
            attachments: [],
          }),
        }),
      ]);

      const statuses = [raceA.status, raceB.status].sort();
      expect(statuses).toEqual([200, 409]);

      // 3. Submit PDF render via pg-boss
      const subRes = await fetch(`${baseUrl}/render`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Document-Secret': b1.documentSecret,
        },
        body: JSON.stringify({
          action: 'submit',
          documentId: docId,
          revision: 2,
          snapshot: { ...snap, revision: 2 },
          attachments: [],
        }),
      });
      expect(subRes.status).toBe(202);
      const job = (await subRes.json()) as { jobId: string; jobSecret: string };

      let status = 'queued';
      for (let i = 0; i < 40 && (status === 'queued' || status === 'processing'); i++) {
        await new Promise((r) => setTimeout(r, 150));
        const stRes = await fetch(`${baseUrl}/render`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Job-Secret': job.jobSecret,
          },
          body: JSON.stringify({ action: 'status', jobId: job.jobId }),
        });
        status = ((await stRes.json()) as { status: string }).status;
      }
      expect(status).toBe('succeeded');

      const pdfRes = await fetch(`${baseUrl}/render`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Job-Secret': job.jobSecret,
        },
        body: JSON.stringify({ action: 'result', jobId: job.jobId }),
      });
      expect(pdfRes.status).toBe(200);
      const pdfText = await pdfRes.text();
      expect(pdfText.startsWith('%PDF-1.4')).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await queue.stop();
      await pool.end();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  }, 30_000);

  it('exercises /snapshot, /outline, /section, /patch/preview, /patch/apply (idempotent), and /lint against PostgreSQL', async () => {
    const pool = new Pool({ connectionString: databaseUrl });
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'referat-pg-patch-e2e-'));
    const logger = createLogger('silent', true);
    const repo = new PostgresDocumentRepository(pool);

    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const migrationsDir = path.resolve(currentDir, '../../migrations');
    await repo.runMigrations(migrationsDir);
    await repo.seedProfiles();

    const config = loadConfig({
      DATABASE_URL: databaseUrl,
      ARTIFACT_STORAGE_DIR: tempDir,
    });
    const artifactStore = new FsArtifactStore(tempDir);
    const compiler = new StubLatexCompiler({ delayMs: 10 });
    const queue = new PgBossRenderQueue({
      databaseUrl: config.databaseUrl,
      concurrency: 1,
      compileTimeoutMs: 30_000,
      logger,
      pollingIntervalSeconds: 0.5,
    });

    const { app } = createDocumentServiceApp({
      config,
      logger,
      repo,
      artifactStore,
      queue,
      compiler,
    });

    const server: Server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const addr = server.address() as AddressInfo;
      const baseUrl = `http://127.0.0.1:${addr.port}`;
      const docId = `doc_pg_patch_${Date.now()}`;
      const snap = makeValidSnapshot({ documentId: docId, revision: 1 });
      snap.content.content = [
        {
          type: 'heading',
          attrs: { id: 'sec-intro', level: 1, numbered: false },
          content: [{ type: 'text', text: 'Введение' }],
        },
        {
          type: 'paragraph',
          attrs: { id: 'p-intro' },
          content: [{ type: 'text', text: 'Начальный текст введения.' }],
        },
      ];

      const saveRes = await fetch(`${baseUrl}/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `${docId}-save-1` },
        body: JSON.stringify({
          documentId: docId,
          baseRevision: null,
          snapshot: snap,
          attachments: [],
        }),
      });
      expect(saveRes.status).toBe(201);
      const saveBody = (await saveRes.json()) as { documentSecret: string };
      const secret = saveBody.documentSecret;

      const outlineRes = await fetch(`${baseUrl}/outline`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Document-Secret': secret },
        body: JSON.stringify({
          documentId: docId,
          includeWordCounts: true,
          includeDiagCounts: true,
        }),
      });
      expect(outlineRes.status).toBe(200);
      const outline = (await outlineRes.json()) as {
        rev: number;
        sections: Array<{ id: string; wordCount?: number }>;
      };
      expect(outline.rev).toBe(1);
      expect(outline.sections[0]?.id).toBe('sec-intro');
      expect(outline.sections[0]?.wordCount).toBeGreaterThan(0);

      const secRes = await fetch(`${baseUrl}/section`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Document-Secret': secret },
        body: JSON.stringify({ documentId: docId, sectionId: 'sec-intro' }),
      });
      expect(secRes.status).toBe(200);

      const patchPayload = {
        documentId: docId,
        baseRevision: 1,
        operations: [
          {
            op: 'insert_after_block',
            afterNodeId: 'p-intro',
            newNodes: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: 'Текст - "пример" с ошыбкой.' }],
              },
            ],
          },
        ],
      };

      const previewRes = await fetch(`${baseUrl}/patch/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Document-Secret': secret },
        body: JSON.stringify(patchPayload),
      });
      expect(previewRes.status).toBe(200);
      const preview = (await previewRes.json()) as { status: string; lintPreview: Array<{ tool: string }> };
      expect(preview.status).toBe('pending');
      expect(preview.lintPreview.some((i) => i.tool === 'typograf')).toBe(true);

      const applyRes1 = await fetch(`${baseUrl}/patch/apply`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': `${docId}-apply-1`,
          'X-Document-Secret': secret,
        },
        body: JSON.stringify(patchPayload),
      });
      expect(applyRes1.status).toBe(200);
      const apply1 = (await applyRes1.json()) as { revision: number; snapshotHash: string };
      expect(apply1.revision).toBe(2);

      // Replay against Postgres must return identical revision and snapshotHash
      const applyRes2 = await fetch(`${baseUrl}/patch/apply`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': `${docId}-apply-1`,
          'X-Document-Secret': secret,
        },
        body: JSON.stringify(patchPayload),
      });
      expect(applyRes2.status).toBe(200);
      const apply2 = (await applyRes2.json()) as { revision: number; snapshotHash: string };
      expect(apply2.revision).toBe(2);
      expect(apply2.snapshotHash).toBe(apply1.snapshotHash);

      const snapRes = await fetch(`${baseUrl}/snapshot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Document-Secret': secret },
        body: JSON.stringify({ documentId: docId, includeDiagnostics: true }),
      });
      expect(snapRes.status).toBe(200);
      const snapBody = (await snapRes.json()) as {
        revision: number;
        snapshot: { content: { content?: unknown[] } };
      };
      expect(snapBody.revision).toBe(2);
      expect(snapBody.snapshot.content.content).toHaveLength(3);

      const lintRes = await fetch(`${baseUrl}/lint`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Document-Secret': secret },
        body: JSON.stringify({ documentId: docId, autofixTypography: true }),
      });
      expect(lintRes.status).toBe(200);
      const lintBody = (await lintRes.json()) as {
        revision: number;
        issues: Array<{ tool: string }>;
      };
      expect(lintBody.revision).toBe(2);
      expect(lintBody.issues.some((i) => i.tool === 'nspell')).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await queue.stop();
      await pool.end();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  }, 30_000);
});
