// @vitest-environment jsdom
import { mount, unmount } from 'svelte';
import { describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_PROFILES,
  computeDocumentNumbers,
  extractOutline,
  migrateSnapshot,
  type Diagnostic,
  type DocumentSnapshot,
} from '@referat-ai/document-model';
import EditorApp from '../../src/components/EditorApp.svelte';
import type {
  ControllerSubscriber,
  IActiveDialogState,
  IEditorController,
  IPersistenceState,
} from '../../src/editor/interfaces.ts';
import type { IRenderState, PersistenceStatus } from '../../src/schemas.ts';

function createMockController(overrides?: {
  snapshot?: DocumentSnapshot;
  persistenceStatus?: PersistenceStatus;
  diagnostics?: Diagnostic[];
  pasteWarnings?: string[];
  hasNewerProfile?: boolean;
  readOnly?: boolean;
  renderState?: IRenderState;
}) {
  const subscribers = new Set<ControllerSubscriber>();
  let snapshot =
    overrides?.snapshot ??
    migrateSnapshot({
      schemaVersion: 2,
      documentId: 'ui-doc-1',
      revision: 4,
      language: 'ru',
      paperType: 'referat',
      profileId: BUILTIN_PROFILES[0].id,
      profileVersion: BUILTIN_PROFILES[0].version,
      titlePage: { title: 'Тест интерфейса', university: 'СПбПУ', authorName: 'Иванов', city: 'СПб', year: '2026' },
      content: {
        type: 'doc',
        content: [
          { type: 'heading', attrs: { id: 'h-1', level: 1, numbered: false }, content: [{ type: 'text', text: 'Введение' }] },
        ],
      },
      sources: [],
      attachments: [],
    });

  let persistence: IPersistenceState = {
    status: overrides?.persistenceStatus ?? 'saved_local',
    dirty: false,
    savedRevision: snapshot.revision,
    serverRevision: null,
    errorMessage: overrides?.persistenceStatus === 'save_failed' ? 'Disk full' : '',
    hasConflict: overrides?.persistenceStatus === 'conflict',
  };
  let diagnostics: Diagnostic[] = overrides?.diagnostics ?? [];
  let pasteWarnings: string[] = overrides?.pasteWarnings ?? [];
  let readOnly = overrides?.readOnly ?? false;
  let dialog: IActiveDialogState = { kind: 'none' };
  let renderState: IRenderState = overrides?.renderState ?? {
    status: 'idle',
    renderRevision: null,
    currentRevision: snapshot.revision,
  };

  const notify = () => {
    for (const fn of subscribers) fn();
  };

  const controller: IEditorController = {
    subscribe(fn) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    destroy: vi.fn(),
    isReadOnly: () => readOnly,
    setReadOnly: vi.fn((val: boolean) => {
      readOnly = val;
      notify();
    }),
    hasExampleTemplate: vi.fn(() => false),
    setExampleTemplate: vi.fn(),
    getSnapshot: () => snapshot,
    getActiveProfile: () => BUILTIN_PROFILES[0],
    getProfileCatalog: () => BUILTIN_PROFILES,
    getNewerProfileUpdate: () =>
      overrides?.hasNewerProfile ? { profile: BUILTIN_PROFILES[1], diffs: [] } : null,
    getDiagnostics: () => diagnostics,
    hasErrors: () => diagnostics.some((d) => d.severity === 'error'),
    getOutline: () => extractOutline(snapshot.content),
    getNumbers: () => computeDocumentNumbers(snapshot.content, snapshot.sources),
    getAttachmentUrl: () => undefined,
    updateTitleField: vi.fn(),
    updatePaperMeta: vi.fn(),
    updateAbstract: vi.fn(),
    switchProfile: vi.fn(),
    acknowledgeWarning: vi.fn(),
    moveSection: vi.fn(() => false),
    moveSectionTo: vi.fn(() => false),
    updateNodeAttrs: vi.fn(),
    insertInlineMath: vi.fn(),
    insertDisplayMath: vi.fn(),
    insertFootnote: vi.fn(),
    insertCrossRef: vi.fn(),
    insertCitation: vi.fn(),
    insertSimpleTable: vi.fn(),
    addImageAttachmentAndInsertFigure: vi.fn(async () => 'sha256-x'),
    replaceFigureImageAttachment: vi.fn(async () => 'sha256-y'),
    addOrUpdateSource: vi.fn(),
    requestDeleteSource: vi.fn(),
    confirmDeleteSource: vi.fn(),
    getPersistenceState: () => persistence,
    saveNow: vi.fn(async () => {}),
    getConflictServerSnapshot: () => null,
    resolveConflictKeepLocal: vi.fn(),
    resolveConflictAcceptServer: vi.fn(),
    getRenderState: () => renderState,
    exportBundle: vi.fn(() => ({
      kind: 'tex' as const,
      filename: 'test.tex',
      tex: '',
      buildInstructions: '',
      revision: snapshot.revision,
    })),
    renderPrintLayout: vi.fn(async () => {}),
    getExportAssetsPreview: () => [],
    getDialog: () => dialog,
    openDialog: vi.fn((next) => {
      dialog = next;
      notify();
    }),
    closeDialog: vi.fn(() => {
      dialog = { kind: 'none' };
      notify();
    }),
    getPasteWarnings: () => pasteWarnings,
    dismissPasteWarnings: vi.fn(() => {
      pasteWarnings = [];
      notify();
    }),
    initializeWithEditor: vi.fn(async () => {}),
    getEditor: () => null,
    navigateToNode: vi.fn(),
  };

  return {
    controller,
    setPersistence(next: Partial<IPersistenceState>) {
      persistence = { ...persistence, ...next };
      notify();
    },
    setSnapshot(next: DocumentSnapshot) {
      snapshot = next;
      notify();
    },
  };
}

async function flush() {
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
}

describe('EditorApp Svelte component & IEditorController interface contract', () => {
  it('renders document title, fallback title, profile update badge, and triggers IEditorController lifecycle methods', async () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    const { controller, setSnapshot } = createMockController({ hasNewerProfile: true });
    const tpl = { snapshot: migrateSnapshot({ documentId: 'tpl-1' }) };

    const app = mount(EditorApp, {
      target,
      props: { controller, exampleTemplate: tpl },
    });
    await flush();

    expect(controller.setExampleTemplate).toHaveBeenCalledWith(tpl);
    expect(controller.initializeWithEditor).toHaveBeenCalledTimes(1);
    expect(target.querySelector('h1')?.textContent?.trim()).toBe('Тест интерфейса');
    expect(target.textContent).toContain('Доступна v1.1.0');

    setSnapshot({
      ...controller.getSnapshot(),
      titlePage: { ...controller.getSnapshot().titlePage, title: '   ' },
    });
    await flush();
    expect(target.querySelector('h1')?.textContent?.trim()).toBe('Новый документ');

    void unmount(app);
    expect(controller.destroy).toHaveBeenCalledTimes(1);
    target.remove();
  });

  it('displays all persistence statuses, conflict action, save error banner, and paste warnings', async () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    const { controller, setPersistence } = createMockController({
      persistenceStatus: 'unsaved',
      pasteWarnings: ['Неподдерживаемый элемент'],
    });

    const app = mount(EditorApp, { target, props: { controller } });
    await flush();

    const badge = target.querySelector('[data-testid="persistence-status"]');
    expect(badge?.textContent?.trim()).toBe('Несохраненные изменения');
    expect(target.querySelector('[data-testid="paste-warning-banner"]')).not.toBeNull();

    const dismissBtn = target.querySelector('button[aria-label="Скрыть предупреждение о вставке"]');
    if (!(dismissBtn instanceof HTMLButtonElement)) throw new Error('Expected dismiss button');
    dismissBtn.click();
    await flush();
    expect(controller.dismissPasteWarnings).toHaveBeenCalledTimes(1);
    expect(target.querySelector('[data-testid="paste-warning-banner"]')).toBeNull();

    setPersistence({ status: 'saving' });
    await flush();
    expect(badge?.textContent?.trim()).toBe('Сохранение...');

    setPersistence({ status: 'saved_server', savedRevision: 7 });
    await flush();
    expect(badge?.textContent?.trim()).toBe('Сохранено на сервере (рев. 7)');

    setPersistence({ status: 'save_failed', errorMessage: 'HTTP 500' });
    await flush();
    expect(badge?.textContent?.trim()).toBe('Ошибка сохранения');
    expect(target.querySelector('[data-testid="save-error-banner"]')?.textContent).toContain('HTTP 500');

    setPersistence({ status: 'conflict', hasConflict: true, errorMessage: '' });
    await flush();
    expect(badge?.textContent?.trim()).toBe('Конфликт ревизий');
    const conflictBtn = Array.from(target.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Разрешить конфликт'),
    );
    expect(conflictBtn).toBeDefined();
    conflictBtn?.click();
    expect(controller.openDialog).toHaveBeenCalledWith({ kind: 'conflict' });

    void unmount(app);
    target.remove();
  });

  it('supports keyboard tab switching, validation target navigation, readOnly footer, and mobile drawer toggle', async () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    const diagnostics: Diagnostic[] = [
      {
        id: 'd-node',
        severity: 'warning',
        message: 'Формула',
        ruleId: 'math',
        ruleTitle: 'Math',
        ruleSource: { kind: 'product_default', citation: 'Spec' },
        target: { kind: 'node', nodeId: 'node-123', nodeType: 'displayMath' },
        acknowledged: false,
      },
      {
        id: 'd-src',
        severity: 'warning',
        message: 'Источник',
        ruleId: 'src',
        ruleTitle: 'Source',
        ruleSource: { kind: 'standard', citation: 'GOST' },
        target: { kind: 'source', sourceId: 's1' },
        acknowledged: false,
      },
    ];
    const { controller } = createMockController({ diagnostics, readOnly: true });

    const app = mount(EditorApp, { target, props: { controller } });
    await flush();

    expect(target.textContent).toContain('Режим только для чтения');
    expect(target.querySelector('#tab-validation')?.textContent).toContain('(2)');

    // Keyboard ArrowRight wraps and moves between tabs
    const outlineTab = target.querySelector('#tab-outline');
    if (!(outlineTab instanceof HTMLButtonElement)) throw new Error('Expected outline tab');
    outlineTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    await flush();
    expect(target.querySelector('#tab-export')?.getAttribute('aria-selected')).toBe('true');

    // Open Validation tab and test target navigation callbacks
    const valTab = target.querySelector('#tab-validation');
    if (!(valTab instanceof HTMLButtonElement)) throw new Error('Expected validation tab');
    valTab.click();
    await flush();

    const gotoBtns = Array.from(target.querySelectorAll('#tabpanel-validation button')).filter((b) =>
      b.textContent?.includes('Перейти'),
    );
    expect(gotoBtns.length).toBe(2);
    (gotoBtns[0] as HTMLButtonElement).click();
    expect(controller.navigateToNode).toHaveBeenCalledWith('node-123');

    (gotoBtns[1] as HTMLButtonElement).click();
    await flush();
    expect(target.querySelector('#tab-sources')?.getAttribute('aria-selected')).toBe('true');

    // Floating toggle button flips aria-expanded
    const toggleBtn = target.querySelector('button[aria-controls="referat-sidebar-panels"]');
    if (!(toggleBtn instanceof HTMLButtonElement)) throw new Error('Expected floating toggle button');
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
    toggleBtn.click();
    await flush();
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');

    void unmount(app);
    target.remove();
  });
});
