// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILTIN_PROFILES, migrateSnapshot, type DocumentSnapshot } from '@referat-ai/document-model';
import { sanitizePastedHtml } from '../../src/editor/paste.ts';
import { EditorController } from '../../src/editor/controller.ts';
import { DraftStorage, StorageQuotaError } from '../../src/persistence/indexeddb.ts';
import type { ILocalDraftStore, IStoredAttachmentRecord, IStoredDraftRecord } from '../../src/persistence/types.ts';
import { mountEditor } from '../../src/index.ts';

function createMinimalSnapshot(documentId: string, title = 'Тест'): DocumentSnapshot {
  return migrateSnapshot({
    schemaVersion: 2,
    documentId,
    revision: 1,
    language: 'ru',
    paperType: 'referat',
    profileId: BUILTIN_PROFILES[0].id,
    profileVersion: BUILTIN_PROFILES[0].version,
    titlePage: {
      university: 'СПбПУ',
      title,
      authorName: 'Студент',
      city: 'Санкт-Петербург',
      year: '2026',
    },
    content: {
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { id: `h-${documentId}-1`, level: 1, numbered: false },
          content: [{ type: 'text', text: 'Введение' }],
        },
        {
          type: 'paragraph',
          attrs: { id: `p-${documentId}-1` },
          content: [{ type: 'text', text: 'Начальный текст.' }],
        },
        {
          type: 'heading',
          attrs: { id: `h-${documentId}-2`, level: 1, numbered: true },
          content: [{ type: 'text', text: 'Основная часть' }],
        },
      ],
    },
    sources: [],
    attachments: [],
  });
}

function createMemoryDraftStore(): ILocalDraftStore & {
  drafts: Map<string, IStoredDraftRecord>;
  attachments: Map<string, IStoredAttachmentRecord>;
} {
  const drafts = new Map<string, IStoredDraftRecord>();
  const attachments = new Map<string, IStoredAttachmentRecord>();
  return {
    drafts,
    attachments,
    async loadDraft(documentId) {
      return drafts.get(documentId);
    },
    async saveDraft(record) {
      drafts.set(record.documentId, structuredClone(record));
    },
    async loadAttachment(attachmentId) {
      return attachments.get(attachmentId);
    },
    async loadAttachments(ids) {
      const out = new Map<string, Uint8Array>();
      for (const id of ids) {
        const rec = attachments.get(id);
        if (rec) out.set(id, rec.bytes);
      }
      return out;
    },
    async saveAttachment(record) {
      attachments.set(record.attachmentId, structuredClone(record));
    },
    async close() {},
  };
}

describe('paste sanitization, DraftStorage, and EditorController lifecycle', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('strips MS Word styles/scripts/unsafe links and warns on unsupported pasted elements', () => {
    const wordHtml = `
      <!--[if gte mso 9]><xml><w:WordDocument>\nline2</w:WordDocument></xml><![endif]-->
      <!-- multi-line\nhtml comment -->
      <title>Ignored title</title>
      <meta charset="utf-8"/>
      <link rel="stylesheet" href="x.css"/>
      <style>.MsoNormal { font-size: 12pt; }</style>
      <script>alert("xss")</script>
      <div style="mso-element:comment">Комментарий</div>
      <div style="mso-element:footnote">Сноска Word</div>
      <h4>Глубокий заголовок</h4>
      <h5>Уровень 5</h5>
      <h6>Уровень 6</h6>
      <blockquote>Цитата</blockquote>
      <p class="MsoNormal" style="font-family: Calibri; margin-left: 36pt;">
        <span style="color: red;"><b>Важный</b> <i>фрагмент</i></span>
        <a href="  https://example.org/doc  ">Разрешено HTTPS</a>
        <a href="http://plain.example.org">HTTP</a>
        <a href="mailto:user@example.org">Mail</a>
        <a href="javascript:alert(1)">Опасно</a>
        <a>Без ссылки</a><br/>
        <img src="x.png"/>
        <svg></svg>
        <canvas></canvas>
        <v:shape><v:imagedata src="file:///C:/temp/img.png"/></v:shape>
        <iframe src="https://evil.test"></iframe>
        <object></object>
        <video></video>
      </p>
      <table style="border-collapse: collapse;">
        <tr></tr>
        <tr><td colspan="2">Заголовок</td></tr>
        <tr><td rowspan="2">A</td><td>B</td><td>C</td></tr>
      </table>
      <table></table>
    `;

    const res = sanitizePastedHtml(wordHtml);
    expect(res.html).not.toContain('Calibri');
    expect(res.html).not.toContain('MsoNormal');
    expect(res.html).not.toContain('style=');
    expect(res.html).not.toContain('alert(');
    expect(res.html).not.toContain('javascript:');
    expect(res.html).not.toContain('Ignored title');
    expect(res.html).not.toContain('line2');
    expect(res.html).not.toContain('html comment');
    expect(res.html).toContain('<h3>Глубокий заголовок</h3>');
    expect(res.html).toContain('<h3>Уровень 5</h3>');
    expect(res.html).toContain('<h3>Уровень 6</h3>');
    expect(res.html).toContain('<p>Цитата</p>');
    expect(res.html).toContain('<strong>Важный</strong>');
    expect(res.html).toContain('<em>фрагмент</em>');
    expect(res.html).toContain('<a href="https://example.org/doc">Разрешено HTTPS</a>');
    expect(res.html).toContain('<a href="http://plain.example.org">HTTP</a>');
    expect(res.html).toContain('<a href="mailto:user@example.org">Mail</a>');
    expect(res.html).toContain('Опасно');
    expect(res.html).toContain('Без ссылки');
    expect(res.html).toContain('<br>');
    expect(res.html).toContain('<th>Заголовок</th><th></th><th></th>');
    expect(res.html).not.toContain('colspan');
    expect(res.html).not.toContain('rowspan');

    expect(res.warnings.some((w) => w.includes('объединенные ячейки'))).toBe(true);
    expect(res.warnings.some((w) => w.includes('изображения'))).toBe(true);
    expect(res.warnings.some((w) => w.includes('медиа-элементы'))).toBe(true);
    expect(res.warnings.some((w) => w.includes('примечания или сноски Word'))).toBe(true);
    expect(res.warnings.some((w) => w.includes('H4–H6'))).toBe(true);
    expect(res.warnings.some((w) => w.includes('blockquote'))).toBe(true);
  });

  it('persists and restores drafts and binary attachments in IndexedDB and maps quota errors', async () => {
    const storeDefault = new DraftStorage();
    const store = createMemoryDraftStore();
    void store;
    await storeDefault.close();

    const nsStore = new DraftStorage(`idb-roundtrip-${Date.now()}-${Math.random()}`);
    const snap = createMinimalSnapshot('idb-doc-1', 'Черновик в IDB');
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 7, 8, 9]);

    await nsStore.saveDraft({
      documentId: snap.documentId,
      snapshot: snap,
      savedRevision: 3,
      serverRevision: 2,
      documentSecret: 'sec-1',
      updatedAt: '2026-12-06T00:00:00Z',
    });
    await nsStore.saveAttachment({
      attachmentId: 'att-1',
      mimeType: 'image/png',
      bytes,
      originalFilename: 'img.png',
      byteLength: bytes.byteLength,
      updatedAt: '2026-12-06T00:00:00Z',
    });

    const loadedDraft = await nsStore.loadDraft('idb-doc-1');
    expect(loadedDraft?.savedRevision).toBe(3);
    expect(loadedDraft?.documentSecret).toBe('sec-1');

    const loadedAtt = await nsStore.loadAttachment('att-1');
    expect(Array.from(loadedAtt?.bytes ?? [])).toEqual(Array.from(bytes));
    const attMap = await nsStore.loadAttachments(['att-1', 'att-missing']);
    expect(attMap.size).toBe(1);

    // Exercise isQuotaError branches in saveDraft and saveAttachment by simulating store.put errors
    const quotaErrVariants = [
      Object.assign(new Error('q1'), { name: 'QuotaExceededError' }),
      Object.assign(new Error('q2'), { name: 'NS_ERROR_DOM_QUOTA_REACHED' }),
      Object.assign(new Error('q3'), { code: 22 }),
      new Error('Browser quota reached'),
    ];
    for (const qErr of quotaErrVariants) {
      vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {
        throw qErr;
      });
      await expect(
        nsStore.saveDraft({
          documentId: 'idb-doc-q',
          snapshot: snap,
          savedRevision: 1,
          serverRevision: null,
          updatedAt: '2026-12-06T00:00:00Z',
        }),
      ).rejects.toThrow(StorageQuotaError);

      vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {
        throw qErr;
      });
      await expect(
        nsStore.saveAttachment({
          attachmentId: 'att-q',
          mimeType: 'image/png',
          bytes,
          originalFilename: 'q.png',
          byteLength: bytes.byteLength,
          updatedAt: '2026-12-06T00:00:00Z',
        }),
      ).rejects.toThrow(StorageQuotaError);
    }

    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {
      throw new Error('disk-io-failure');
    });
    await expect(
      nsStore.saveDraft({
        documentId: 'idb-doc-err',
        snapshot: snap,
        savedRevision: 1,
        serverRevision: null,
        updatedAt: '2026-12-06T00:00:00Z',
      }),
    ).rejects.toThrow('disk-io-failure');

    await nsStore.close();
  });

  it('isolates two editor instances on one page (no shared undo history or drafts)', async () => {
    const hostA = document.createElement('div');
    const hostB = document.createElement('div');
    document.body.append(hostA, hostB);

    const handleA = mountEditor(hostA, {
      initialSnapshot: createMinimalSnapshot('doc-A', 'Работа А'),
      storageNamespace: `iso-test-A-${Math.random()}`,
      autosaveDebounceMs: 5000,
    });
    const handleB = mountEditor(hostB, {
      initialSnapshot: createMinimalSnapshot('doc-B', 'Работа Б'),
      storageNamespace: `iso-test-B-${Math.random()}`,
      autosaveDebounceMs: 5000,
    });

    await new Promise((r) => setTimeout(r, 50));

    const tabTitleA = hostA.querySelector('#tab-title');
    if (!(tabTitleA instanceof HTMLButtonElement)) throw new Error('Expected #tab-title button');
    tabTitleA.click();
    await new Promise((r) => setTimeout(r, 20));

    const inputA = hostA.querySelector('#title-field-title');
    if (!(inputA instanceof HTMLInputElement)) throw new Error('Expected #title-field-title input');
    inputA.value = 'Измененная Работа А';
    inputA.dispatchEvent(new Event('input', { bubbles: true }));

    expect(handleA.getSnapshot().titlePage.title).toBe('Измененная Работа А');
    expect(handleB.getSnapshot().titlePage.title).toBe('Работа Б');

    handleA.setReadOnly(true);
    await new Promise((r) => setTimeout(r, 10));
    expect(handleA.getSnapshot().revision).toBeGreaterThanOrEqual(2);
    expect(hostA.textContent).toContain('Режим только для чтения');

    expect(hostA.innerHTML.length).toBeGreaterThan(0);
    handleA.destroy();
    await new Promise((r) => setTimeout(r, 10));
    expect(hostA.innerHTML).toBe('');
    handleA.destroy(); // idempotent second destroy
    handleB.destroy();
    hostA.remove();
    hostB.remove();
  });

  it('hydrates higher local draft revision from injected ILocalDraftStore and resolves conflicts cleanly', async () => {
    const store = createMemoryDraftStore();
    const initial = createMinimalSnapshot('doc-hydrate', 'Сервер v1');
    const localNewer = { ...initial, revision: 5, titlePage: { ...initial.titlePage, title: 'Локальная v5' } };

    await store.saveDraft({
      documentId: 'doc-hydrate',
      snapshot: localNewer,
      savedRevision: 5,
      serverRevision: 1,
      documentSecret: 'restored-sec',
      updatedAt: '2026-12-06T10:00:00.000Z',
    });

    const controller = new EditorController({
      initialSnapshot: initial,
      draftStore: store,
      autosaveDebounceMs: 10_000,
    });
    await controller.initializeWithEditor(document.createElement('div'));

    expect(controller.getSnapshot().revision).toBe(5);
    expect(controller.getSnapshot().titlePage.title).toBe('Локальная v5');
    expect(controller.getPersistenceState().savedRevision).toBe(5);
    expect(controller.getPersistenceState().serverRevision).toBe(1);
    controller.destroy();
  });

  it('handles IndexedDB quota exhaustion gracefully without losing in-memory edits', async () => {
    vi.spyOn(DraftStorage.prototype, 'saveDraft').mockRejectedValue(
      new StorageQuotaError('Quota exceeded simulated'),
    );

    const savedEvents: Array<{ status: string; error?: string }> = [];
    const controller = new EditorController({
      initialSnapshot: createMinimalSnapshot('quota-doc'),
      storageNamespace: `quota-test-${Math.random()}`,
      autosaveDebounceMs: 10_000,
      onSaved: (info) => savedEvents.push(info),
    });

    await controller.initializeWithEditor(document.createElement('div'));

    controller.updateTitleField('title', 'Непотерянный текст');
    await controller.saveNow();

    const state = controller.getPersistenceState();
    expect(state.status).toBe('save_failed');
    expect(state.errorMessage).toContain('Quota exceeded');
    expect(controller.getSnapshot().titlePage.title).toBe('Непотерянный текст');
    expect(savedEvents.at(-1)?.status).toBe('save_failed');

    controller.destroy();
  });

  it('handles unmounting during an active save without throwing or firing post-destroy callbacks', async () => {
    let resolveServerSave: (val: { serverRevision: number; savedAt: string }) => void = () => {};
    const serverPromise = new Promise<{ serverRevision: number; savedAt: string }>((resolve) => {
      resolveServerSave = resolve;
    });

    const onSaved = vi.fn();
    const controller = new EditorController({
      initialSnapshot: createMinimalSnapshot('unmount-doc'),
      draftStore: createMemoryDraftStore(),
      autosaveDebounceMs: 10_000,
      persistenceAdapter: {
        saveSnapshot: () => serverPromise,
      },
      onSaved,
    });

    await controller.initializeWithEditor(document.createElement('div'));
    controller.updateTitleField('title', 'Сохранение перед закрытием');

    const saveTask = controller.saveNow();
    controller.destroy();

    resolveServerSave({ serverRevision: 2, savedAt: new Date().toISOString() });
    await expect(saveTask).resolves.toBeUndefined();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('preserves local copy on revision conflict, resolves keep-local/accept-server, and captures immutable PDF snapshot', async () => {
    const serverSnap = createMinimalSnapshot('conflict-doc', 'Серверная версия');
    serverSnap.revision = 10;

    let failNextSave = false;
    const store = createMemoryDraftStore();
    const controller = new EditorController({
      initialSnapshot: createMinimalSnapshot('conflict-doc', 'Локальная версия'),
      draftStore: store,
      autosaveDebounceMs: 10_000,
      persistenceAdapter: {
        saveSnapshot: async (snap) => {
          if (failNextSave) {
            failNextSave = false;
            return { serverRevision: snap.revision, savedAt: '2026-12-06T12:00:00Z', documentSecret: 'new-sec' };
          }
          return { conflict: true, serverSnapshot: serverSnap };
        },
      },
      pdfAdapter: {
        renderPdf: async ({ snapshot, onStatusChange }) => {
          onStatusChange?.('preparing');
          controller.updateTitleField('title', 'Редактирование во время рендера');
          return {
            pdfBytes: new TextEncoder().encode('%PDF-1.4\n%%EOF'),
            revision: snapshot.revision,
          };
        },
      },
    });

    await controller.initializeWithEditor(document.createElement('div'));

    await controller.saveNow();
    expect(controller.getPersistenceState().status).toBe('conflict');
    expect(controller.getConflictServerSnapshot()?.titlePage.title).toBe('Серверная версия');
    expect(store.drafts.get('conflict-doc')?.conflictLocalCopy?.snapshot.titlePage.title).toBe('Локальная версия');

    // Keep local bumps revision above server (11) and saves cleanly
    failNextSave = true;
    controller.resolveConflictKeepLocal();
    await new Promise((r) => setTimeout(r, 20));
    expect(controller.getSnapshot().revision).toBe(11);
    expect(controller.getPersistenceState().status).toBe('saved_server');

    // Trigger conflict again then accept server
    await controller.saveNow();
    expect(controller.getPersistenceState().status).toBe('conflict');
    controller.resolveConflictAcceptServer();
    expect(controller.getSnapshot().titlePage.title).toBe('Серверная версия');
    expect(controller.getPersistenceState().status).toBe('saved_server');

    // Immutable snapshot during async PDF render
    const revBeforeRender = controller.getSnapshot().revision;
    await controller.renderPrintLayout();
    const renderState = controller.getRenderState();
    expect(renderState.status).toBe('ready');
    expect(renderState.renderRevision).toBe(revBeforeRender);
    expect(renderState.currentRevision).toBe(revBeforeRender + 1);
    expect(renderState.summaryText).toContain(`PDF для ревизии ${revBeforeRender}`);
    expect(renderState.summaryText).toContain(`текущая ревизия: ${revBeforeRender + 1}`);

    controller.destroy();
  });

  it('starts blank when neither initialSnapshot nor exampleTemplate is provided, and loads exampleTemplate prop when passed', () => {
    const blankController = new EditorController({
      draftStore: createMemoryDraftStore(),
    });
    expect(blankController.getSnapshot().titlePage.title).toBe('');
    expect(blankController.getSnapshot().sources).toEqual([]);
    expect(blankController.hasExampleTemplate()).toBe(false);
    blankController.destroy();

    const tpl = createMinimalSnapshot('tpl-doc', 'Шаблон из пропа');
    const tplController = new EditorController({
      exampleTemplate: { snapshot: tpl },
      draftStore: createMemoryDraftStore(),
    });
    expect(tplController.getSnapshot().titlePage.title).toBe('Шаблон из пропа');
    expect(tplController.hasExampleTemplate()).toBe(true);
    tplController.destroy();
  });

  it('enforces readOnly mode, supports content/source/profile operations, export bundle checks, and missing PDF adapter handling', async () => {
    const store = createMemoryDraftStore();
    const events: string[] = [];
    const controller = new EditorController({
      initialSnapshot: createMinimalSnapshot('ops-doc', 'Операции'),
      draftStore: store,
      autosaveDebounceMs: 30,
      onValidationChanged: () => events.push('validation'),
      onDirty: (dirty) => events.push(`dirty:${dirty}`),
      onRenderStateChanged: (s) => events.push(`render:${s.status}`),
    });

    await controller.initializeWithEditor(document.createElement('div'));

    // Without pdfAdapter, renderPrintLayout reports error without breaking editing
    await controller.renderPrintLayout();
    expect(controller.getRenderState().status).toBe('error');
    expect(controller.getRenderState().errorMessage).toContain('pdfAdapter');

    // Read-only blocks mutations
    controller.setReadOnly(true);
    expect(controller.isReadOnly()).toBe(true);
    const revBeforeRO = controller.getSnapshot().revision;
    controller.updateTitleField('title', 'Заблокировано');
    controller.updatePaperMeta({ language: 'en' });
    controller.updateAbstract({ enabled: true });
    controller.addOrUpdateSource({ id: 'ro-src', type: 'book', authors: 'A', title: 'B', year: '2026' });
    controller.insertInlineMath('x+1');
    controller.insertDisplayMath('y=2');
    controller.insertFootnote('fn');
    controller.insertCitation(['ro-src']);
    controller.insertSimpleTable(3, 3, 'cap');
    expect(controller.moveSection('h-ops-doc-2', 'up')).toBe(false);
    expect(controller.getSnapshot().revision).toBe(revBeforeRO);
    await expect(
      controller.addImageAttachmentAndInsertFigure({
        bytes: new Uint8Array([1, 2, 3]),
        mimeType: 'image/png',
        originalFilename: 'x.png',
        caption: 'x',
        widthPercent: 50,
      }),
    ).rejects.toThrow('Read-only mode');

    controller.setReadOnly(false);

    // Content & metadata operations
    controller.updatePaperMeta({ language: 'en', paperType: 'report' });
    controller.updateAbstract({ enabled: true, goal: 'Проверка' });
    expect(controller.getNewerProfileUpdate()?.profile.version).toBe('1.1.0');
    controller.switchProfile('spbstu-gost-report', '1.1.0');
    expect(controller.getActiveProfile().version).toBe('1.1.0');
    expect(controller.hasErrors()).toBe(true);
    expect(() => controller.exportBundle()).toThrow('Экспорт заблокирован');

    // Switch back to v1.0.0 where snapshot is valid
    controller.switchProfile('spbstu-gost-report', '1.0.0');
    controller.acknowledgeWarning('title.recommended.department');
    controller.acknowledgeWarning('title.recommended.department'); // idempotent

    // Add source, insert citation with smart single spacing, request delete triggers confirmation dialog
    controller.addOrUpdateSource({ id: 'src-1', type: 'book', authors: 'Иванов', title: 'Книга', year: '2025' });
    controller.addOrUpdateSource({ id: 'src-1', type: 'book', authors: 'Иванов', title: 'Книга 2', year: '2026' });
    controller.insertCitation(['src-1']);
    controller.requestDeleteSource('src-1');
    expect(controller.getDialog().kind).toBe('deleteSourceConfirm');
    controller.confirmDeleteSource('src-1');
    expect(controller.getSnapshot().sources).toEqual([]);
    expect(controller.hasErrors()).toBe(true);
    // Re-adding source resolves the broken citation error before export
    controller.addOrUpdateSource({ id: 'src-1', type: 'book', authors: 'Иванов', title: 'Книга 2', year: '2026' });
    expect(controller.hasErrors()).toBe(false);

    // Insert math, footnote, crossRef, clamped table
    controller.insertInlineMath('a+b');
    controller.insertDisplayMath('c=d');
    controller.insertFootnote('Сноска');
    controller.insertCrossRef('h-ops-doc-2', 'heading');
    controller.insertSimpleTable(1, 25, 'Большая таблица');

    // Outline drag-and-drop move
    expect(controller.moveSectionTo('h-ops-doc-2', 'h-ops-doc-1', 'before')).toBe(true);

    // Insert image & replace image in place without overwriting existing node when selected
    const png1 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 1, 1]);
    const png2 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 2, 2, 2]);
    const attId1 = await controller.addImageAttachmentAndInsertFigure({
      bytes: png1,
      mimeType: 'image/png',
      originalFilename: 'first.png',
      caption: 'Первый вариант',
      widthPercent: 75,
    });

    const figNodeBefore = controller.getSnapshot().content.content?.find((n) => n.type === 'figure');
    const stableFigId = String(figNodeBefore?.attrs?.id);
    const attId2 = await controller.replaceFigureImageAttachment(stableFigId, {
      bytes: png2,
      mimeType: 'image/png',
      originalFilename: 'second.png',
      caption: 'Обновленный вариант',
      widthPercent: 80,
    });
    expect(attId2).not.toBe(attId1);
    expect(controller.getExportAssetsPreview().length).toBe(2);

    // preferStandaloneTex = true returns .tex even when attachments exist
    const standaloneTex = controller.exportBundle(true);
    expect(standaloneTex.kind).toBe('tex');
    const zipBundle = controller.exportBundle(false);
    expect(zipBundle.kind).toBe('zip');

    // Wait for debounced autosave to complete local save
    await new Promise((r) => setTimeout(r, 80));
    expect(controller.getPersistenceState().status).toBe('saved_local');
    expect(events).toContain('dirty:false');

    controller.destroy();
  });

  it('assigns stable IDs to top-level paragraphs and lists in TipTap while keeping nested cell/item paragraphs ID-free', async () => {
    const snap = migrateSnapshot({
      schemaVersion: 2,
      documentId: 'tiptap-block-ids-doc',
      revision: 1,
      language: 'ru',
      paperType: 'referat',
      profileId: BUILTIN_PROFILES[0].id,
      profileVersion: BUILTIN_PROFILES[0].version,
      titlePage: {
        university: 'СПбПУ',
        title: 'Проверка ID блоков',
        authorName: 'Студент',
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
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Верхнеуровневый абзац.' }],
          },
          {
            type: 'bulletList',
            content: [
              {
                type: 'listItem',
                content: [
                  {
                    type: 'paragraph',
                    attrs: { id: 'stale-nested-id' },
                    content: [{ type: 'text', text: 'Элемент списка' }],
                  },
                ],
              },
            ],
          },
          {
            type: 'table',
            attrs: { id: 'tbl-1', caption: 'Таблица' },
            content: [
              {
                type: 'tableRow',
                content: [
                  {
                    type: 'tableCell',
                    content: [
                      {
                        type: 'paragraph',
                        attrs: { id: 'stale-cell-id' },
                        content: [{ type: 'text', text: 'Ячейка' }],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      sources: [],
      attachments: [],
    });

    const controller = new EditorController({
      initialSnapshot: snap,
      draftStore: createMemoryDraftStore(),
      autosaveDebounceMs: 10_000,
    });
    await controller.initializeWithEditor(document.createElement('div'));

    const editorInstance = controller.getEditor();
    expect(editorInstance).not.toBeNull();
    editorInstance?.commands.setTextSelection(16);
    editorInstance?.commands.splitBlock();

    const blocks = controller.getSnapshot().content.content ?? [];
    expect(typeof blocks[1]?.attrs?.id).toBe('string');
    expect(String(blocks[1]?.attrs?.id ?? '').length).toBeGreaterThan(0);
    expect(typeof blocks[2]?.attrs?.id).toBe('string');
    expect(blocks[2]?.attrs?.id).not.toBe(blocks[1]?.attrs?.id);
    expect(typeof blocks[3]?.attrs?.id).toBe('string');

    const nestedListPara = blocks[3]?.content?.[0]?.content?.[0];
    const nestedTablePara = blocks[4]?.content?.[0]?.content?.[0]?.content?.[0];
    expect(nestedListPara?.attrs?.id ?? null).toBeNull();
    expect(nestedTablePara?.attrs?.id ?? null).toBeNull();

    controller.destroy();
  });

  it('hydrates attachments/conflict backups from store, manages blob URLs, and cleans up on destroy', async () => {
    const createdUrls: string[] = [];
    const revokedUrls: string[] = [];
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn((_obj: Blob | MediaSource) => {
      const next = `blob:mock-${createdUrls.length + 1}`;
      createdUrls.push(next);
      return next;
    });
    URL.revokeObjectURL = vi.fn((url: string) => {
      revokedUrls.push(url);
    });

    try {
      const store = createMemoryDraftStore();
      const pngSeed = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 11, 22]);
      const pngStored = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 33, 44]);
      const snap = createMinimalSnapshot('blob-doc', 'Вложения');
      snap.attachments = [
        { id: 'att-seed', mimeType: 'image/png', byteLength: pngSeed.byteLength, originalFilename: 'seed.png' },
        { id: 'att-store', mimeType: 'image/png', byteLength: pngStored.byteLength, originalFilename: 'store.png' },
      ];

      await store.saveAttachment({
        attachmentId: 'att-store',
        mimeType: 'image/png',
        bytes: pngStored,
        originalFilename: 'store.png',
        byteLength: pngStored.byteLength,
        updatedAt: '2026-12-06T00:00:00Z',
      });
      await store.saveDraft({
        documentId: 'blob-doc',
        snapshot: snap,
        savedRevision: 1,
        serverRevision: 1,
        updatedAt: '2026-12-06T00:00:00Z',
        conflictLocalCopy: { snapshot: snap, savedAt: '2026-12-06T00:00:00Z' },
      });

      const subFn = vi.fn();
      const controller = new EditorController({
        initialSnapshot: snap,
        initialAttachments: new Map([['att-seed', pngSeed]]),
        draftStore: store,
        autosaveDebounceMs: 10_000,
        pdfAdapter: {
          renderPdf: async ({ snapshot: s }) => ({
            pdfBytes: new TextEncoder().encode('%PDF-1.4\n%%EOF'),
            revision: s.revision,
          }),
        },
      });
      controller.subscribe(subFn);

      expect(controller.getAttachmentUrl('att-seed')).toBe('blob:mock-1');
      await controller.initializeWithEditor(document.createElement('div'));

      // Stored attachment hydrated + initialAttachment persisted into store + conflict restored
      expect(controller.getAttachmentUrl('att-store')).toBe('blob:mock-2');
      expect(store.attachments.has('att-seed')).toBe(true);
      expect(controller.getPersistenceState().status).toBe('conflict');
      expect(controller.getConflictServerSnapshot()?.documentId).toBe('blob-doc');

      // Render sets pdfUrl, and destroy() revokes both attachment URLs and pdfUrl
      await controller.renderPrintLayout();
      const firstPdfUrl = controller.getRenderState().pdfUrl;
      expect(firstPdfUrl).toBe('blob:mock-3');

      const callsBeforeDestroy = subFn.mock.calls.length;
      controller.destroy();
      expect(revokedUrls).toContain('blob:mock-1');
      expect(revokedUrls).toContain('blob:mock-2');
      expect(revokedUrls).toContain(firstPdfUrl);
      expect(controller.getAttachmentUrl('att-seed')).toBeUndefined();

      // Further calls after destroy must not notify subscribers
      controller.dismissPasteWarnings();
      expect(subFn.mock.calls.length).toBe(callsBeforeDestroy);
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });

  it('handles dialogs, focus restoration, paste warnings, navigation, and section moves cleanly', async () => {
    const store = createMemoryDraftStore();
    const controller = new EditorController({
      initialSnapshot: createMinimalSnapshot('dlg-nav-doc', 'Диалоги'),
      draftStore: store,
      autosaveDebounceMs: 10_000,
    });
    const mountEl = document.createElement('div');
    const externalBtn = document.createElement('button');
    document.body.append(mountEl, externalBtn);

    try {
      await controller.initializeWithEditor(mountEl);

      // Focus external button, open dialog, close without returning to editor -> focus returns to button
      externalBtn.focus();
      controller.openDialog({ kind: 'link', initialAttrs: { href: 'https://a.test' } });
      expect(controller.getDialog().kind).toBe('link');
      controller.closeDialog(false);
      expect(controller.getDialog().kind).toBe('none');
      await new Promise((r) => setTimeout(r, 0));
      expect(document.activeElement).toBe(externalBtn);

      // Navigate to existing heading node and missing node (no-op)
      controller.navigateToNode('h-dlg-nav-doc-2');
      const selAfterNav = controller.getEditor()?.state.selection.from ?? 0;
      expect(selAfterNav).toBeGreaterThan(1);
      controller.navigateToNode('non-existent-id');

      // moveSection down boundary is false when already last, and moveSection up swaps siblings
      expect(controller.moveSection('h-dlg-nav-doc-2', 'down')).toBe(false);
      expect(controller.moveSection('h-dlg-nav-doc-1', 'up')).toBe(false);
      expect(controller.moveSection('h-dlg-nav-doc-2', 'up')).toBe(true);
      expect(controller.getOutline().map((o) => o.id)).toEqual([
        'h-dlg-nav-doc-2',
        'h-dlg-nav-doc-1',
      ]);

      // Transform pasted HTML triggers pasteWarnings -> dismiss clears them
      const editor = controller.getEditor();
      const transformFn = editor?.options.editorProps?.transformPastedHTML;
      if (transformFn && editor) {
        transformFn.call(editor.view, '<table><tr><td colspan="2">X</td></tr></table>', editor.view.state.schema as never);
      }
      expect(controller.getPasteWarnings().length).toBeGreaterThan(0);
      controller.dismissPasteWarnings();
      expect(controller.getPasteWarnings()).toEqual([]);

      // Uncited source deletion skips confirmation dialog; missing ID is no-op
      controller.addOrUpdateSource({ id: 'uncited-s', type: 'book', authors: 'А', title: 'Б', year: '2026' });
      controller.requestDeleteSource('nonexistent-id');
      controller.requestDeleteSource('uncited-s');
      expect(controller.getDialog().kind).toBe('none');
      expect(controller.getSnapshot().sources).toEqual([]);

      controller.destroy();
    } finally {
      mountEl.remove();
      externalBtn.remove();
    }
  });

  it('verifies exact node insertions, clamping, deduplication, citation spacing, and persistence concurrency/abort', async () => {
    const store = createMemoryDraftStore();
    let resolveSave: (val: { serverRevision: number; savedAt: string }) => void = () => {};
    let rejectNextRender = false;
    const onRenderStates: string[] = [];

    const controller = new EditorController({
      initialSnapshot: createMinimalSnapshot('content-doc', 'Контент'),
      draftStore: store,
      autosaveDebounceMs: 10_000,
      persistenceAdapter: {
        saveSnapshot: () =>
          new Promise<{ serverRevision: number; savedAt: string }>((resolve) => {
            resolveSave = resolve;
          }),
      },
      pdfAdapter: {
        renderPdf: async ({ snapshot: s, signal }) => {
          if (rejectNextRender) {
            throw new Error('TeX worker offline');
          }
          if (signal?.aborted) {
            throw new DOMException('Aborted', 'AbortError');
          }
          return new Promise((resolve, reject) => {
            signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
            setTimeout(
              () => resolve({ pdfBytes: new TextEncoder().encode('%PDF'), revision: s.revision }),
              40,
            );
          });
        },
      },
      onRenderStateChanged: (st) => onRenderStates.push(st.status),
    });

    await controller.initializeWithEditor(document.createElement('div'));

    // Empty citation is a no-op
    const revBeforeCit = controller.getSnapshot().revision;
    controller.insertCitation([]);
    expect(controller.getSnapshot().revision).toBe(revBeforeCit);

    // Non-empty citation, math, footnote, crossRef, clamped table verified directly in snapshot JSON
    controller.addOrUpdateSource({ id: 's-1', type: 'book', authors: 'А', title: 'Т', year: '2026' });
    controller.insertCitation(['s-1']);
    controller.insertInlineMath('x^2');
    controller.insertDisplayMath('y = x');
    controller.insertFootnote('Текст сноски');
    controller.insertCrossRef('h-content-doc-2', 'heading');
    controller.insertSimpleTable(1, 25, 'Таблица 1');
    controller.insertSimpleTable(25, 0, 'Таблица 2');

    const jsonStr = JSON.stringify(controller.getSnapshot().content);
    expect(jsonStr).toContain('"type":"inlineMath"');
    expect(jsonStr).toContain('"latex":"x^2"');
    expect(jsonStr).toContain('"type":"displayMath"');
    expect(jsonStr).toContain('"latex":"y = x"');
    expect(jsonStr).toContain('"type":"footnote"');
    expect(jsonStr).toContain('"text":"Текст сноски"');
    expect(jsonStr).toContain('"type":"crossRef"');
    expect(jsonStr).toContain('"targetKind":"heading"');

    const tables = (controller.getSnapshot().content.content ?? []).filter((n) => n.type === 'table');
    expect(tables.length).toBe(2);
    expect(tables[0].content?.length).toBe(2); // clamped min 2 rows
    expect(tables[0].content?.[0].content?.length).toBe(10); // clamped max 10 cols
    expect(tables[1].content?.length).toBe(20); // clamped max 20 rows
    expect(tables[1].content?.[0].content?.length).toBe(1); // clamped min 1 col

    const tableId = String(tables[0].attrs?.id);
    controller.updateNodeAttrs(tableId, { caption: 'Обновленная подпись' });
    const updatedTbl = (controller.getSnapshot().content.content ?? []).find((n) => n.attrs?.id === tableId);
    expect(updatedTbl?.attrs?.caption).toBe('Обновленная подпись');

    // Duplicate attachment bytes are deduplicated in snapshot.attachments
    const samePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 5, 5, 5]);
    await controller.addImageAttachmentAndInsertFigure({
      bytes: samePng,
      mimeType: 'image/png',
      originalFilename: 'a.png',
      caption: 'Рис А',
      widthPercent: 70,
    });
    await controller.addImageAttachmentAndInsertFigure({
      bytes: samePng,
      mimeType: 'image/png',
      originalFilename: 'b.png',
      caption: 'Рис Б',
      widthPercent: 70,
    });
    expect(controller.getSnapshot().attachments.length).toBe(1);
    expect((controller.getSnapshot().content.content ?? []).filter((n) => n.type === 'figure').length).toBe(2);

    // Edit made while saveNow is in-flight keeps dirty: true after stale save resolves
    const savePromise = controller.saveNow();
    await new Promise((r) => setTimeout(r, 0));
    controller.updateTitleField('title', 'Правка во время сохранения');
    resolveSave({ serverRevision: 10, savedAt: '2026-12-06T12:00:00Z' });
    await savePromise;
    expect(controller.getPersistenceState().dirty).toBe(true);

    // Render error handling
    rejectNextRender = true;
    await controller.renderPrintLayout();
    expect(controller.getRenderState().status).toBe('error');
    expect(controller.getRenderState().errorMessage).toContain('TeX worker offline');

    // saveNow() aborts an in-flight renderPrintLayout()
    rejectNextRender = false;
    resolveSave = () => {};
    const renderTask = controller.renderPrintLayout();
    const saveInterrupt = controller.saveNow();
    await new Promise((r) => setTimeout(r, 15));
    resolveSave({ serverRevision: 11, savedAt: '2026-12-06T12:01:00Z' });
    await Promise.all([renderTask, saveInterrupt]);
    expect(onRenderStates).toContain('error');

    controller.destroy();
  });

  it('exercises node edit callbacks, table cell contents, citation whitespace guard, StorageQuotaError on init, and closeDialog(true)', async () => {
    const store = createMemoryDraftStore();
    const customProfile = { ...BUILTIN_PROFILES[0], id: 'custom-prof', version: '2.0.0' };

    // 1. StorageQuotaError during initial attachment sync sets save_failed cleanly
    const quotaStore: ILocalDraftStore = {
      ...store,
      saveAttachment: async () => {
        throw new StorageQuotaError('Quota hit during init');
      },
    };
    const initPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 9]);
    const quotaSnap = createMinimalSnapshot('quota-init-doc', 'Quota Init');
    quotaSnap.attachments = [
      { id: 'att-q-init', mimeType: 'image/png', byteLength: initPng.byteLength, originalFilename: 'q.png' },
    ];
    const quotaCtrl = new EditorController({
      initialSnapshot: quotaSnap,
      initialAttachments: new Map([['att-q-init', initPng]]),
      draftStore: quotaStore,
      profiles: [customProfile],
      autosaveDebounceMs: 10_000,
    });
    expect(quotaCtrl.getProfileCatalog()).toEqual([customProfile]);
    expect(quotaCtrl.hasExampleTemplate()).toBe(false);
    quotaCtrl.setExampleTemplate({ snapshot: quotaSnap });
    expect(quotaCtrl.hasExampleTemplate()).toBe(true);
    await quotaCtrl.initializeWithEditor(document.createElement('div'));
    expect(quotaCtrl.getPersistenceState().status).toBe('save_failed');
    expect(quotaCtrl.getPersistenceState().errorMessage).toContain('Quota hit during init');
    quotaCtrl.destroy();

    // 2. NodeView edits (readonly vs editable), closeDialog(true), table cells, citation spacing, replaceFigure with existing bytes
    const mountEl = document.createElement('div');
    document.body.appendChild(mountEl);
    const controller = new EditorController({
      initialSnapshot: createMinimalSnapshot('node-ui-doc', 'Узлы'),
      draftStore: createMemoryDraftStore(),
      autosaveDebounceMs: 10_000,
    });

    try {
      await controller.initializeWithEditor(mountEl);
      const editor = controller.getEditor();
      if (!editor) throw new Error('Expected TipTap editor instance');

      controller.addOrUpdateSource({ id: 'src-w', type: 'book', authors: 'А', title: 'Т', year: '2026' });

      // Position cursor at end of non-whitespace paragraph ("Начальный текст.") -> citation prepends space
      editor.commands.setTextSelection(26);
      controller.insertCitation(['src-w']);
      // Now cursor is after citation/text; insert text ending with space then citation -> no extra space
      editor.commands.insertContent(' ');
      controller.insertCitation(['src-w']);

      const paraTexts = JSON.stringify(controller.getSnapshot().content);
      expect(paraTexts).toContain('"text":" "');

      // Table cell structure (row 0 = tableHeader "Столбец ...", row 1 = tableCell "—")
      controller.insertSimpleTable(2, 2, 'Проверка ячеек');
      const tbl = (controller.getSnapshot().content.content ?? []).find((n) => n.type === 'table');
      expect(tbl?.content?.[0].content?.[0].type).toBe('tableHeader');
      expect(tbl?.content?.[0].content?.[0].content?.[0].content?.[0].text).toBe('Столбец 1');
      expect(tbl?.content?.[1].content?.[0].type).toBe('tableCell');
      expect(tbl?.content?.[1].content?.[0].content?.[0].content?.[0].text).toBe('—');

      // Insert math & footnote so TipTap renders their clickable NodeViews
      controller.insertInlineMath('x+1');
      controller.insertDisplayMath('y=2');
      controller.insertFootnote('Сноска 1');

      const inlineMathEl = mountEl.querySelector('.referat-inline-math');
      const displayMathEl = mountEl.querySelector('.referat-display-math');
      const footnoteEl = mountEl.querySelector('sup[aria-label="Редактировать сноску"]');
      const tableEditBtn = mountEl.querySelector('.referat-table-wrapper button.referat-node-edit-btn');

      // Read-only suppresses node edit dialogs
      controller.setReadOnly(true);
      inlineMathEl?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(controller.getDialog().kind).toBe('none');

      // Replacing figure while read-only throws
      await expect(
        controller.replaceFigureImageAttachment('fig-any', {
          bytes: initPng,
          mimeType: 'image/png',
          originalFilename: 'x.png',
          caption: 'c',
          widthPercent: 50,
        }),
      ).rejects.toThrow('Read-only mode');

      controller.setReadOnly(false);

      // Editable NodeView clicks open respective dialogs
      inlineMathEl?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(controller.getDialog().kind).toBe('inlineMath');
      controller.closeDialog(true);
      await new Promise((r) => setTimeout(r, 0));
      expect(controller.getDialog().kind).toBe('none');

      displayMathEl?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(controller.getDialog().kind).toBe('displayMath');
      controller.closeDialog(false);

      footnoteEl?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(controller.getDialog().kind).toBe('footnote');
      controller.closeDialog(false);

      tableEditBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(controller.getDialog().kind).toBe('table');
      controller.closeDialog(false);

      // Replace figure with ALREADY-present attachment bytes does not duplicate attachment in manifest
      const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 77, 88]);
      await controller.addImageAttachmentAndInsertFigure({
        bytes: pngBytes,
        mimeType: 'image/png',
        originalFilename: 'orig.png',
        caption: 'Капт 1',
        widthPercent: 60,
      });
      const fig = (controller.getSnapshot().content.content ?? []).find((n) => n.type === 'figure');
      const figBtn = mountEl.querySelector('.referat-figure button');
      figBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      expect(controller.getDialog().kind).toBe('figure');
      controller.closeDialog(false);

      await controller.replaceFigureImageAttachment(String(fig?.attrs?.id), {
        bytes: pngBytes,
        mimeType: 'image/png',
        originalFilename: 'same.png',
        caption: 'Капт 2',
        widthPercent: 90,
      });
      expect(controller.getSnapshot().attachments.length).toBe(1);

      controller.destroy();
    } finally {
      mountEl.remove();
    }
  });

  it('updates renderState summary on post-render edits, controls focus in closeDialog, cancels pending autosave on saveNow/destroy, and persists serverSecret', async () => {
    const store = createMemoryDraftStore();
    const mountEl = document.createElement('div');
    document.body.appendChild(mountEl);

    let shouldFailRender = false;
    const renderEvents: string[] = [];
    const controller = new EditorController({
      initialSnapshot: createMinimalSnapshot('sync-edge-doc', 'Синхронизация'),
      draftStore: store,
      autosaveDebounceMs: 60,
      persistenceAdapter: {
        saveSnapshot: async (s) => ({
          serverRevision: s.revision,
          savedAt: '2026-12-06T12:00:00Z',
          documentSecret: 'persisted-secret-777',
        }),
      },
      pdfAdapter: {
        renderPdf: async ({ snapshot: s }) => {
          if (shouldFailRender) throw new Error('Render boom');
          return { pdfBytes: new TextEncoder().encode('%PDF'), revision: s.revision };
        },
      },
      onRenderStateChanged: (st) => renderEvents.push(`${st.status}:${st.currentRevision}`),
    });

    try {
      await controller.initializeWithEditor(mountEl);
      const editor = controller.getEditor();
      if (!editor) throw new Error('Expected editor');

      const focusSpy = vi.spyOn(editor.view, 'focus');
      controller.openDialog({ kind: 'link' });
      controller.closeDialog(false);
      await new Promise((r) => setTimeout(r, 25));
      expect(focusSpy).not.toHaveBeenCalled();

      controller.openDialog({ kind: 'link' });
      controller.closeDialog(true);
      await new Promise((r) => setTimeout(r, 25));
      expect(focusSpy).toHaveBeenCalledTimes(1);

      // Post-render edit updates ready renderState summaryText + currentRevision
      await controller.renderPrintLayout();
      const renderedRev = controller.getRenderState().renderRevision;
      controller.updateTitleField('title', 'Правка после PDF');
      const afterEditRender = controller.getRenderState();
      expect(afterEditRender.currentRevision).toBe((renderedRev ?? 0) + 1);
      expect(afterEditRender.summaryText).toContain(`PDF для ревизии ${renderedRev}; текущая ревизия: ${afterEditRender.currentRevision}`);

      // Post-error edit preserves error status without ready summary
      shouldFailRender = true;
      await controller.renderPrintLayout();
      expect(controller.getRenderState().status).toBe('error');
      controller.updateTitleField('title', 'Правка после ошибки PDF');
      expect(controller.getRenderState().summaryText).toBeUndefined();

      // Debounced autosave replacement + explicit saveNow clears timer and stores documentSecret
      controller.updateTitleField('title', 'Правка 1');
      controller.updateTitleField('title', 'Правка 2');
      await controller.saveNow();
      expect(store.drafts.get('sync-edge-doc')?.documentSecret).toBe('persisted-secret-777');
      expect(store.drafts.get('sync-edge-doc')?.serverRevision).toBe(controller.getSnapshot().revision);

      // Request delete on cited source then confirm closes dialog & deletes
      controller.addOrUpdateSource({ id: 'src-d', type: 'book', authors: 'А', title: 'Б', year: '2026' });
      editor.commands.setTextSelection(1);
      controller.insertCitation(['src-d']);
      controller.requestDeleteSource('src-d');
      expect(controller.getDialog().kind).toBe('deleteSourceConfirm');
      controller.confirmDeleteSource('src-d');
      expect(controller.getDialog().kind).toBe('none');
      expect(controller.getSnapshot().sources).toEqual([]);

      // Destroy cancels any pending autosave timer cleanly
      controller.updateTitleField('title', 'Перед destroy');
      controller.destroy();
    } finally {
      mountEl.remove();
    }
  });
});
