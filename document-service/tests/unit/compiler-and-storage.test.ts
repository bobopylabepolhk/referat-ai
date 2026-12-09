import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BUILTIN_PROFILES } from '@referat-ai/document-model';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildTexCommandArgs,
  StubLatexCompiler,
} from '../../src/services/latexCompiler.ts';
import { FsArtifactStore, MemoryArtifactStore } from '../../src/storage/artifactStore.ts';
import {
  makeAttachmentPayload,
  makeSamplePngBytes,
  makeValidSnapshot,
} from '../helpers/fixtures.ts';

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('FsArtifactStore & LaTeX Compiler', () => {
  it('stores and reads artifacts atomically and blocks path traversal', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'referat-store-'));
    tempDirs.push(dir);
    const store = new FsArtifactStore(dir);

    const bytes = makeSamplePngBytes(7);
    await store.putAttachment('attachments/doc1/att1', bytes);
    const loaded = await store.getAttachment('attachments/doc1/att1');
    expect(loaded).not.toBeNull();
    if (!loaded) throw new Error('Expected attachment bytes');
    expect(Array.from(loaded)).toEqual(Array.from(bytes));

    const pdfBytes = new TextEncoder().encode('%PDF-1.4\n%%EOF');
    await store.putPdfAtomic('render-outputs/job1/output.pdf', pdfBytes);
    const loadedPdf = await store.getPdf('render-outputs/job1/output.pdf');
    expect(loadedPdf).not.toBeNull();
    if (!loadedPdf) throw new Error('Expected PDF bytes');
    expect(Array.from(loadedPdf)).toEqual(Array.from(pdfBytes));

    await store.deleteKey('render-outputs/job1/output.pdf');
    expect(await store.getPdf('render-outputs/job1/output.pdf')).toBeNull();

    // Prefix cleanup removes nested artifacts
    await store.putJson('render-inputs/job9/input.json', { ok: true });
    await store.putAttachment('render-inputs/job9/att/a1', bytes);
    await store.deletePrefix('render-inputs/job9');
    expect(await store.getJson('render-inputs/job9/input.json')).toBeNull();
    expect(await store.getAttachment('render-inputs/job9/att/a1')).toBeNull();

    // MemoryArtifactStore prefix cleanup does not delete sibling prefix job10
    const mem = new MemoryArtifactStore();
    await mem.putAttachment('render-inputs/job1/att/a', bytes);
    await mem.putAttachment('render-inputs/job10/att/b', bytes);
    await mem.deletePrefix('render-inputs/job1');
    expect(await mem.getAttachment('render-inputs/job1/att/a')).toBeNull();
    expect(await mem.getAttachment('render-inputs/job10/att/b')).not.toBeNull();

    await expect(store.getPdf('../etc/passwd')).rejects.toThrowError(/Unsafe artifact storage key/);
  });

  it('builds sandboxed pdflatex args with -no-shell-escape and compiles GOST snapshot via StubLatexCompiler', async () => {
    expect(buildTexCommandArgs('main.tex')).toEqual([
      '-no-shell-escape',
      '-interaction=nonstopmode',
      '-halt-on-error',
      'main.tex',
    ]);

    const png = makeSamplePngBytes(9);
    const att = makeAttachmentPayload(png);
    const snapshot = makeValidSnapshot({ withAttachment: att });
    const compiler = new StubLatexCompiler({ delayMs: 1 });

    const pdf = await compiler.compile(
      snapshot,
      BUILTIN_PROFILES[0],
      new Map([[att.id, png]]),
    );
    const text = new TextDecoder().decode(pdf);
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain(snapshot.documentId);
  });
});
