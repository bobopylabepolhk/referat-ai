import fs from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { DeterministicLintIssue, DocumentSnapshot } from '@referat-ai/document-model';
import { createDocumentServiceApp } from '../../src/app.ts';
import { loadConfig } from '../../src/config.ts';
import { createLogger } from '../../src/logger.ts';
import { MemoryDocumentRepository } from '../../src/model/memoryRepository.ts';
import { StubLatexCompiler } from '../../src/services/latexCompiler.ts';
import { InProcessRenderQueue } from '../../src/services/queue.ts';
import { FsArtifactStore } from '../../src/storage/artifactStore.ts';
import { makeValidSnapshot } from '../helpers/fixtures.ts';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

async function startPatchTestServer() {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'referat-patch-e2e-'));
  const config = loadConfig({
    ARTIFACT_STORAGE_DIR: tempDir,
    RENDER_AUTH_MODE: 'off',
  });
  const logger = createLogger('silent', true);
  const repo = new MemoryDocumentRepository();
  const artifactStore = new FsArtifactStore(tempDir);
  const queue = new InProcessRenderQueue(2);
  const compiler = new StubLatexCompiler();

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
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  cleanups.push(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  return { baseUrl };
}

describe('document-service patch, section, and lint HTTP endpoints', () => {
  it('supports /save -> /section -> /patch/preview -> /patch/apply (with auto-rebase & idempotency) -> /lint', async () => {
    const { baseUrl } = await startPatchTestServer();
    const docId = 'doc_patch_http_1';
    const initial = makeValidSnapshot({ documentId: docId, revision: 1 });
    initial.content.content = [
      {
        type: 'heading',
        attrs: { id: 'sec-intro', level: 1, numbered: false },
        content: [{ type: 'text', text: 'Введение' }],
      },
      {
        type: 'paragraph',
        attrs: { id: 'p-intro' },
        content: [{ type: 'text', text: 'Начальный абзац введения.' }],
      },
      {
        type: 'heading',
        attrs: { id: 'sec-ch1', level: 1, numbered: true },
        content: [{ type: 'text', text: 'Теоретический обзор' }],
      },
      {
        type: 'paragraph',
        attrs: { id: 'p-ch1' },
        content: [{ type: 'text', text: 'Обзор литературы.' }],
      },
    ];

    // 1. Save revision 1
    const save1Res = await fetch(`${baseUrl}/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'save-1' },
      body: JSON.stringify({
        documentId: docId,
        baseRevision: null,
        snapshot: initial,
        attachments: [],
      }),
    });
    expect(save1Res.status).toBe(201);
    const save1Body = (await save1Res.json()) as { revision: number; documentSecret: string };
    const secret = save1Body.documentSecret;

    // 2. Unauthorized /section check fails with 401
    const unauthSec = await fetch(`${baseUrl}/section`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ documentId: docId, sectionId: 'sec-ch1' }),
    });
    expect(unauthSec.status).toBe(401);

    // 3. Authorized /section returns section view & neighbor
    const secRes = await fetch(`${baseUrl}/section`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Document-Secret': secret },
      body: JSON.stringify({
        documentId: docId,
        sectionId: 'sec-ch1',
        includeNeighbors: true,
      }),
    });
    expect(secRes.status).toBe(200);
    const secBody = (await secRes.json()) as {
      section: { sectionId: string; blocks: Array<{ id: string }>; neighbors: { prevSectionId: string | null } };
    };
    expect(secBody.section.sectionId).toBe('sec-ch1');
    expect(secBody.section.blocks.some((b) => b.id === 'p-ch1')).toBe(true);
    expect(secBody.section.neighbors.prevSectionId).toBe('sec-intro');

    // 4. Student saves an unrelated edit to p-intro -> rev 2
    const studentSnap = structuredClone(initial);
    studentSnap.revision = 2;
    if (studentSnap.content.content?.[1]) {
      studentSnap.content.content[1].content = [{ type: 'text', text: 'Студент обновил введение.' }];
    }
    const save2Res = await fetch(`${baseUrl}/save`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'save-2',
        'X-Document-Secret': secret,
      },
      body: JSON.stringify({
        documentId: docId,
        baseRevision: 1,
        snapshot: studentSnap,
        attachments: [],
      }),
    });
    expect(save2Res.status).toBe(200);

    // 5. Agent previews patch against baseRevision=1 targeting p-ch1 -> auto-rebases onto rev 2!
    const patchBody = {
      documentId: docId,
      baseRevision: 1,
      operations: [
        {
          op: 'replace_block',
          targetNodeId: 'p-ch1',
          newNode: {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Текст - "кавычки" 10 МБ с ошыбкой.' }],
          },
        },
      ],
    };
    const previewRes = await fetch(`${baseUrl}/patch/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Document-Secret': secret },
      body: JSON.stringify(patchBody),
    });
    expect(previewRes.status).toBe(200);
    const previewData = (await previewRes.json()) as {
      status: string;
      rebasedRevision: number;
      lintPreview: DeterministicLintIssue[];
    };
    expect(previewData.status).toBe('pending');
    expect(previewData.rebasedRevision).toBe(2);
    expect(previewData.lintPreview.some((i) => i.tool === 'typograf')).toBe(true);
    expect(previewData.lintPreview.some((i) => i.tool === 'nspell')).toBe(true);

    // 6. Apply patch -> rev 3 + idempotent retry returns 200 without creating rev 4
    const applyRes = await fetch(`${baseUrl}/patch/apply`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'apply-1',
        'X-Document-Secret': secret,
      },
      body: JSON.stringify(patchBody),
    });
    expect(applyRes.status).toBe(200);
    const applyData = (await applyRes.json()) as { revision: number; rebasedFromRevision?: number };
    expect(applyData.revision).toBe(3);
    expect(applyData.rebasedFromRevision).toBe(1);

    const retryApplyRes = await fetch(`${baseUrl}/patch/apply`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'apply-1',
        'X-Document-Secret': secret,
      },
      body: JSON.stringify(patchBody),
    });
    expect(retryApplyRes.status).toBe(200);
    const retryData = (await retryApplyRes.json()) as { revision: number };
    expect(retryData.revision).toBe(3);

    // 7. Conflicting patch against baseRevision=1 targeting p-intro -> 409 REVISION_CONFLICT
    const conflictRes = await fetch(`${baseUrl}/patch/apply`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'apply-conflict',
        'X-Document-Secret': secret,
      },
      body: JSON.stringify({
        documentId: docId,
        baseRevision: 1,
        operations: [
          {
            op: 'replace_block',
            targetNodeId: 'p-intro',
            newNode: { type: 'paragraph', content: [{ type: 'text', text: 'Конфликт' }] },
          },
        ],
      }),
    });
    expect(conflictRes.status).toBe(409);
    const conflictBody = (await conflictRes.json()) as { code: string; conflictNodes: string[] };
    expect(conflictBody.code).toBe('REVISION_CONFLICT');
    expect(conflictBody.conflictNodes).toContain('node:p-intro');

    // 8. delete_block on heading with children -> 422 HEADING_HAS_CHILDREN
    const headingErrRes = await fetch(`${baseUrl}/patch/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Document-Secret': secret },
      body: JSON.stringify({
        documentId: docId,
        baseRevision: 3,
        operations: [{ op: 'delete_block', targetNodeId: 'sec-ch1' }],
      }),
    });
    expect(headingErrRes.status).toBe(422);
    const headingErrBody = (await headingErrRes.json()) as { code: string };
    expect(headingErrBody.code).toBe('HEADING_HAS_CHILDREN');

    // 9. /lint stored revision with autofixTypography=true and inline snapshot mode
    const lintStoredRes = await fetch(`${baseUrl}/lint`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Document-Secret': secret },
      body: JSON.stringify({
        documentId: docId,
        autofixTypography: true,
      }),
    });
    expect(lintStoredRes.status).toBe(200);
    const lintStoredBody = (await lintStoredRes.json()) as {
      revision: number;
      issues: DeterministicLintIssue[];
      autofixedSnapshot: DocumentSnapshot;
    };
    expect(lintStoredBody.revision).toBe(3);
    expect(lintStoredBody.issues.some((i) => i.tool === 'typograf')).toBe(true);
    const fixedText = lintStoredBody.autofixedSnapshot.content.content?.[3]?.content?.[0]?.text ?? '';
    expect(fixedText).toContain('«кавычки»');

    const lintInlineRes = await fetch(`${baseUrl}/lint`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        snapshot: initial,
        katex: false,
        typograf: false,
        spell: true,
      }),
    });
    expect(lintInlineRes.status).toBe(200);

    // 10. Idempotent retry of insert_after_block (with omitted attrs.id) produces identical snapshotHash -> 200 replay,
    //     while reusing the same key with different content returns 409 IDEMPOTENCY_CONFLICT
    const insertPatchBody = {
      documentId: docId,
      baseRevision: 3,
      operations: [
        {
          op: 'insert_after_block',
          afterNodeId: 'p-ch1',
          newNodes: [
            {
              type: 'paragraph',
              content: [{ type: 'text', text: 'Новый вставленный абзац без ID.' }],
            },
          ],
        },
      ],
    };

    const insertRes1 = await fetch(`${baseUrl}/patch/apply`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'apply-insert-idem',
        'X-Document-Secret': secret,
      },
      body: JSON.stringify(insertPatchBody),
    });
    expect(insertRes1.status).toBe(200);
    const insertBody1 = (await insertRes1.json()) as { revision: number; snapshotHash: string };
    expect(insertBody1.revision).toBe(4);

    const insertRes2 = await fetch(`${baseUrl}/patch/apply`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'apply-insert-idem',
        'X-Document-Secret': secret,
      },
      body: JSON.stringify(insertPatchBody),
    });
    expect(insertRes2.status).toBe(200);
    const insertBody2 = (await insertRes2.json()) as { revision: number; snapshotHash: string };
    expect(insertBody2.revision).toBe(4);
    expect(insertBody2.snapshotHash).toBe(insertBody1.snapshotHash);

    const insertConflictRes = await fetch(`${baseUrl}/patch/apply`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'apply-insert-idem',
        'X-Document-Secret': secret,
      },
      body: JSON.stringify({
        documentId: docId,
        baseRevision: 3,
        operations: [
          {
            op: 'insert_after_block',
            afterNodeId: 'p-ch1',
            newNodes: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: 'Другой текст с тем же ключом.' }],
              },
            ],
          },
        ],
      }),
    });
    expect(insertConflictRes.status).toBe(409);
    const insertConflictBody = (await insertConflictRes.json()) as { code: string };
    expect(insertConflictBody.code).toBe('IDEMPOTENCY_CONFLICT');

    // 11. /snapshot (current rev, historical rev, includeDiagnostics, 401/404) & /outline
    const unauthSnap = await fetch(`${baseUrl}/snapshot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ documentId: docId }),
    });
    expect(unauthSnap.status).toBe(401);

    const missingRevSnap = await fetch(`${baseUrl}/snapshot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Document-Secret': secret },
      body: JSON.stringify({ documentId: docId, revision: 999 }),
    });
    expect(missingRevSnap.status).toBe(404);

    const missingDocSnap = await fetch(`${baseUrl}/snapshot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Document-Secret': secret },
      body: JSON.stringify({ documentId: 'doc_does_not_exist' }),
    });
    expect(missingDocSnap.status).toBe(404);

    const snapCurrentRes = await fetch(`${baseUrl}/snapshot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Document-Secret': secret },
      body: JSON.stringify({ documentId: docId, includeDiagnostics: true }),
    });
    expect(snapCurrentRes.status).toBe(200);
    const snapCurrentBody = (await snapCurrentRes.json()) as {
      revision: number;
      currentRevision: number;
      snapshot: DocumentSnapshot;
      diagnostics: unknown[];
    };
    expect(snapCurrentBody.revision).toBe(4);
    expect(snapCurrentBody.currentRevision).toBe(4);
    expect(Array.isArray(snapCurrentBody.diagnostics)).toBe(true);

    const snapHistRes = await fetch(`${baseUrl}/snapshot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Document-Secret': secret },
      body: JSON.stringify({ documentId: docId, revision: 1 }),
    });
    expect(snapHistRes.status).toBe(200);
    const snapHistBody = (await snapHistRes.json()) as {
      revision: number;
      currentRevision: number;
      snapshot: DocumentSnapshot;
    };
    expect(snapHistBody.revision).toBe(1);
    expect(snapHistBody.currentRevision).toBe(4);
    expect(snapHistBody.snapshot.content.content).toHaveLength(4);

    const unauthOutline = await fetch(`${baseUrl}/outline`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ documentId: docId }),
    });
    expect(unauthOutline.status).toBe(401);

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
    const outlineBody = (await outlineRes.json()) as {
      rev: number;
      currentRevision: number;
      sections: Array<{
        id: string;
        displayNumber: string;
        heading: string;
        wordCount?: number;
        diagCount?: number;
      }>;
      stats: { wordCount: number };
    };
    expect(outlineBody.rev).toBe(4);
    expect(outlineBody.currentRevision).toBe(4);
    expect(outlineBody.sections).toHaveLength(2);
    expect(outlineBody.sections[0]?.id).toBe('sec-intro');
    expect(outlineBody.sections[0]?.wordCount).toBeGreaterThan(0);
    expect(typeof outlineBody.sections[0]?.diagCount).toBe('number');
    expect(outlineBody.sections[1]?.displayNumber).toBe('1');
    expect(outlineBody.stats.wordCount).toBeGreaterThan(0);
  });
});
