import { Editor } from '@tiptap/core';
import {
  BUILTIN_PROFILES,
  attachmentAssetFilename,
  computeAttachmentId,
  computeDocumentNumbers,
  countCitationsForSource,
  diffProfiles,
  extractOutline,
  findLatestProfileVersion,
  generateStableId,
  hasBlockingErrors,
  migrateSnapshot,
  moveSectionInDoc,
  moveSectionRelative,
  resolveProfile,
  validateSnapshot,
  type AllowedImageMimeType,
  type Diagnostic,
  type DocNode,
  type DocumentNumbers,
  type DocumentSnapshot,
  type FormattingProfile,
  type OutlineItem,
  type ProfileDiffItem,
  type SourceRecord,
} from '@referat-ai/document-model';
import { exportProjectBundle, exportToLatex } from '@referat-ai/tex-exporter';
import type {
  IExampleTemplate,
  IMountEditorOptions,
  PersistenceStatus,
  IRenderState,
} from '../schemas.ts';
import {
  DraftStorage,
  StorageQuotaError,
  type ILocalDraftStore,
} from '../persistence/indexeddb.ts';
import { createEditorExtensions, mmToPx, type IEditorRuntimeCallbacks } from './extensions.ts';
import type {
  IActiveDialogState,
  ControllerSubscriber,
  IExportAssetPreview,
  ExportBundleOutput,
  IImageAttachmentInput,
  IPersistenceState,
  IEditorController,
} from './interfaces.ts';
import { sanitizePastedHtml } from './paste.ts';

export type {
  IActiveDialogState,
  ControllerSubscriber,
  IDocumentSessionController,
  IEditorDialogController,
  IExportAssetPreview,
  ExportBundleOutput,
  IImageAttachmentInput,
  IPersistenceState,
  IEditorController,
} from './interfaces.ts';

function bytesToBlobUrl(bytes: Uint8Array, mimeType: string): string | undefined {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return undefined;
  }
  return URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mimeType }));
}

export class EditorController implements IEditorController {
  private snapshot: DocumentSnapshot;
  private readonly profiles: FormattingProfile[];
  private readonly options: IMountEditorOptions;
  private exampleTemplate?: IExampleTemplate;
  private readonly storage: ILocalDraftStore;
  private readonly attachmentBytes = new Map<string, Uint8Array>();
  private readonly attachmentUrls = new Map<string, string>();
  private readonly subscribers = new Set<ControllerSubscriber>();

  private editor: Editor | null = null;
  private readOnly: boolean;
  private dirty = false;
  private persistenceStatus: PersistenceStatus = 'saved_local';
  private saveErrorMessage = '';
  private savedRevision: number;
  private serverRevision: number | null = null;
  private documentSecret: string | undefined;
  private conflictServerSnapshot: DocumentSnapshot | null = null;

  private diagnostics: Diagnostic[] = [];
  private numbers: DocumentNumbers;
  private outline: OutlineItem[] = [];
  private pasteWarnings: string[] = [];
  private renderState: IRenderState;
  private dialog: IActiveDialogState = { kind: 'none' };

  private autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  private activeSavePromise: Promise<void> | null = null;
  private activeRenderAbortController: AbortController | null = null;
  private destroyed = false;

  constructor(options: IMountEditorOptions) {
    this.options = options;
    this.exampleTemplate = options.exampleTemplate;
    this.profiles =
      options.profiles && options.profiles.length > 0
        ? options.profiles
        : BUILTIN_PROFILES;

    const rawInitial =
      options.initialSnapshot ??
      options.exampleTemplate?.snapshot ?? {
        schemaVersion: 2,
        documentId: generateStableId('doc'),
        revision: 1,
        language: 'ru',
        paperType: 'referat',
        profileId: this.profiles[0].id,
        profileVersion: this.profiles[0].version,
        content: {
          type: 'doc',
          content: [{ type: 'paragraph', content: [] }],
        },
        sources: [],
        attachments: [],
      };

    this.snapshot = migrateSnapshot(rawInitial);
    this.savedRevision = this.snapshot.revision;
    this.readOnly = Boolean(options.readOnly);
    this.storage = options.draftStore ?? new DraftStorage(options.storageNamespace);

    const seedAttachments =
      options.initialAttachments ??
      (!options.initialSnapshot ? options.exampleTemplate?.attachments : undefined);

    if (seedAttachments) {
      for (const [id, bytes] of seedAttachments.entries()) {
        this.attachmentBytes.set(id, bytes);
        const att = this.snapshot.attachments.find((a) => a.id === id);
        if (att) {
          const url = bytesToBlobUrl(bytes, att.mimeType);
          if (url) this.attachmentUrls.set(id, url);
        }
      }
    }

    this.numbers = computeDocumentNumbers(this.snapshot.content, this.snapshot.sources);
    this.outline = extractOutline(this.snapshot.content);
    this.renderState = {
      status: 'idle',
      renderRevision: null,
      currentRevision: this.snapshot.revision,
    };

    this.recomputeValidation(false);
  }

  subscribe(fn: ControllerSubscriber): () => void {
    this.subscribers.add(fn);
    return () => {
      this.subscribers.delete(fn);
    };
  }

  private notify(): void {
    if (this.destroyed) return;
    for (const fn of this.subscribers) {
      fn();
    }
  }

  async initializeWithEditor(mountTarget: HTMLElement): Promise<void> {
    // Load any existing local draft or attachments from IndexedDB before or alongside mounting
    try {
      const localDraft = await this.storage.loadDraft(this.snapshot.documentId);
      if (this.destroyed) return;

      if (localDraft) {
        if (localDraft.documentSecret) {
          this.documentSecret = localDraft.documentSecret;
        }
        if (localDraft.serverRevision !== null) {
          this.serverRevision = localDraft.serverRevision;
        }
        if (localDraft.savedRevision > this.snapshot.revision) {
          this.snapshot = migrateSnapshot(localDraft.snapshot);
          this.savedRevision = localDraft.savedRevision;
          this.persistenceStatus = 'saved_local';
        } else if (localDraft.conflictLocalCopy) {
          this.conflictServerSnapshot = this.snapshot;
          this.persistenceStatus = 'conflict';
        }
      }

      const attIds = this.snapshot.attachments.map((a) => a.id);
      if (attIds.length > 0) {
        const storedBytes = await this.storage.loadAttachments(attIds);
        if (this.destroyed) return;
        for (const [id, bytes] of storedBytes.entries()) {
          if (!this.attachmentBytes.has(id)) {
            this.attachmentBytes.set(id, bytes);
            const att = this.snapshot.attachments.find((a) => a.id === id);
            if (att) {
              const url = bytesToBlobUrl(bytes, att.mimeType);
              if (url) this.attachmentUrls.set(id, url);
            }
          }
        }
      }

      // Persist any host-supplied initial attachments into IndexedDB
      for (const att of this.snapshot.attachments) {
        const bytes = this.attachmentBytes.get(att.id);
        if (bytes) {
          await this.storage.saveAttachment({
            attachmentId: att.id,
            mimeType: att.mimeType,
            bytes,
            originalFilename: att.originalFilename,
            byteLength: att.byteLength,
            updatedAt: new Date().toISOString(),
          });
        }
      }
    } catch (err) {
      if (err instanceof StorageQuotaError) {
        this.persistenceStatus = 'save_failed';
        this.saveErrorMessage = err.message;
      }
    }

    if (this.destroyed) return;

    const callbacks: IEditorRuntimeCallbacks = {
      getNumbers: () => this.numbers,
      getSources: () => this.snapshot.sources,
      getAttachmentUrl: (id) => this.attachmentUrls.get(id),
      getFigurePrefix: () => this.getActiveProfile().formatting.figureLabelFormat,
      getTablePrefix: () => this.getActiveProfile().formatting.tableLabelFormat,
      getPageConfig: () => {
        const f = this.getActiveProfile().formatting;
        return { paperSize: f.paperSize, marginsMm: f.marginsMm };
      },
      onEditNode: (nodeType, nodeId, attrs) => {
        if (this.readOnly) return;
        this.openDialogForNode(nodeType, nodeId, attrs);
      },
      onPasteWarnings: (warnings) => {
        this.pasteWarnings = warnings;
        this.notify();
      },
    };

    this.editor = new Editor({
      element: mountTarget,
      editable: !this.readOnly,
      extensions: createEditorExtensions(callbacks),
      content: this.snapshot.content,
      editorProps: {
        transformPastedHTML: (html) => {
          const result = sanitizePastedHtml(html);
          if (result.warnings.length > 0) {
            this.pasteWarnings = result.warnings;
            this.notify();
          }
          return result.html;
        },
        attributes: {
          class: 'referat-prosemirror',
          role: 'textbox',
          'aria-multiline': 'true',
          'aria-label': 'Редактор текста работы',
        },
      },
      onUpdate: ({ editor }) => {
        if (this.destroyed) return;
        const nextDoc = editor.getJSON() as DocNode;
        this.applyMutation((snap) => ({
          ...snap,
          content: nextDoc,
        }));
        // Force NodeViews (numbers, crossrefs, citations) to refresh labels after structural edits
        this.refreshDynamicLabels();
      },
    });

    this.numbers = computeDocumentNumbers(this.snapshot.content, this.snapshot.sources);
    this.outline = extractOutline(this.snapshot.content);
    this.recomputeValidation(true);
    this.notify();
  }

  private refreshDynamicLabels(): void {
    if (!this.editor || this.destroyed) return;
    // Dispatching an empty metadata-only transaction refreshes NodeViews when numbers change
    const { tr } = this.editor.state;
    tr.setMeta('addToHistory', false);
    this.editor.view.dispatch(tr);
  }

  getEditor(): Editor | null {
    return this.editor;
  }

  hasExampleTemplate(): boolean {
    return Boolean(this.exampleTemplate);
  }

  setExampleTemplate(template: IExampleTemplate): void {
    this.exampleTemplate = template;
  }

  getAttachmentUrl(attachmentId: string): string | undefined {
    return this.attachmentUrls.get(attachmentId);
  }

  getSnapshot(): DocumentSnapshot {
    return structuredClone(this.snapshot);
  }

  getActiveProfile(): FormattingProfile {
    return (
      resolveProfile(this.profiles, this.snapshot.profileId, this.snapshot.profileVersion) ??
      this.profiles[0] ??
      BUILTIN_PROFILES[0]
    );
  }

  getProfileCatalog(): FormattingProfile[] {
    return this.profiles;
  }

  getNewerProfileUpdate(): { profile: FormattingProfile; diffs: ProfileDiffItem[] } | null {
    const current = this.getActiveProfile();
    const latest = findLatestProfileVersion(this.profiles, current.id);
    if (!latest || latest.version === current.version) return null;
    return {
      profile: latest,
      diffs: diffProfiles(current, latest),
    };
  }

  getDiagnostics(): Diagnostic[] {
    return this.diagnostics;
  }

  hasErrors(): boolean {
    return hasBlockingErrors(this.diagnostics);
  }

  getOutline(): OutlineItem[] {
    return this.outline;
  }

  getNumbers(): DocumentNumbers {
    return this.numbers;
  }

  getPersistenceState(): IPersistenceState {
    return {
      status: this.persistenceStatus,
      dirty: this.dirty,
      savedRevision: this.savedRevision,
      serverRevision: this.serverRevision,
      errorMessage: this.saveErrorMessage,
      hasConflict: this.persistenceStatus === 'conflict',
    };
  }

  getRenderState(): IRenderState {
    return this.renderState;
  }

  getPasteWarnings(): string[] {
    return this.pasteWarnings;
  }

  dismissPasteWarnings(): void {
    this.pasteWarnings = [];
    this.notify();
  }

  isReadOnly(): boolean {
    return this.readOnly;
  }

  setReadOnly(value: boolean): void {
    this.readOnly = value;
    this.editor?.setEditable(!value);
    this.notify();
  }

  getDialog(): IActiveDialogState {
    return this.dialog;
  }

  openDialog(dialog: IActiveDialogState): void {

    this.dialog = dialog;
    this.notify();
  }

  closeDialog(returnFocusToEditor = true): void {
    this.dialog = { kind: 'none' };
    this.notify();
    if (returnFocusToEditor && this.editor && !this.destroyed) {
      queueMicrotask(() => {
        this.editor?.commands.focus();
      });
    }
  }

  private openDialogForNode(
    nodeType: string,
    nodeId: string,
    attrs: Record<string, unknown>,
  ): void {
    if (
      nodeType === 'inlineMath' ||
      nodeType === 'displayMath' ||
      nodeType === 'figure' ||
      nodeType === 'table' ||
      nodeType === 'footnote'
    ) {
      this.openDialog({
        kind: nodeType,
        nodeId,
        initialAttrs: attrs,
      });
    }
  }

  private applyMutation(mutator: (prev: DocumentSnapshot) => DocumentSnapshot): void {
    const next = mutator(this.snapshot);
    next.revision = this.snapshot.revision + 1;
    next.updatedAt = new Date().toISOString();
    this.snapshot = next;

    this.numbers = computeDocumentNumbers(this.snapshot.content, this.snapshot.sources);
    this.outline = extractOutline(this.snapshot.content);

    this.dirty = true;
    this.persistenceStatus = 'unsaved';
    this.saveErrorMessage = '';

    // Update render state banner if a PDF was already rendered for an older revision
    if (this.renderState.renderRevision !== null) {
      this.renderState = {
        ...this.renderState,
        currentRevision: this.snapshot.revision,
        summaryText:
          this.renderState.status === 'ready'
            ? `PDF для ревизии ${this.renderState.renderRevision}; текущая ревизия: ${this.snapshot.revision}`
            : this.renderState.summaryText,
      };
      this.options.onRenderStateChanged?.(this.renderState);
    }

    this.recomputeValidation(true);
    this.options.onDirty?.(true, this.getSnapshot());
    this.scheduleAutosave();
    this.notify();
  }

  private recomputeValidation(emitEvent: boolean): void {
    this.diagnostics = validateSnapshot(this.snapshot, this.getActiveProfile());
    if (emitEvent) {
      this.options.onValidationChanged?.(this.diagnostics);
    }
  }

  updateTitleField(key: keyof DocumentSnapshot['titlePage'], value: string | boolean): void {
    if (this.readOnly) return;
    this.applyMutation((snap) => ({
      ...snap,
      titlePage: {
        ...snap.titlePage,
        [key]: value,
      },
    }));
  }

  updatePaperMeta(patch: Partial<Pick<DocumentSnapshot, 'language' | 'paperType'>>): void {
    if (this.readOnly) return;
    this.applyMutation((snap) => ({
      ...snap,
      ...patch,
    }));
  }

  updateAbstract(patch: Partial<DocumentSnapshot['abstract']>): void {
    if (this.readOnly) return;
    this.applyMutation((snap) => ({
      ...snap,
      abstract: {
        ...snap.abstract,
        ...patch,
      },
    }));
  }

  switchProfile(profileId: string, version: string): void {
    if (this.readOnly) return;
    const found = resolveProfile(this.profiles, profileId, version);
    if (!found) return;
    this.applyMutation((snap) => ({
      ...snap,
      profileId: found.id,
      profileVersion: found.version,
    }));
    const m = found.formatting.marginsMm;
    this.editor?.commands.updateMargins({
      top: mmToPx(m.top),
      bottom: mmToPx(m.bottom),
      left: mmToPx(m.left),
      right: mmToPx(m.right),
    });
  }

  acknowledgeWarning(diagnosticId: string): void {
    this.applyMutation((snap) => {
      const existing = snap.acknowledgedWarnings ?? [];
      if (existing.includes(diagnosticId)) return snap;
      return {
        ...snap,
        acknowledgedWarnings: [...existing, diagnosticId],
      };
    });
  }

  // --- Outline operations ---
  navigateToNode(nodeId: string): void {
    if (!this.editor) return;
    let targetPos: number | null = null;
    this.editor.state.doc.descendants((node, pos) => {
      if (targetPos !== null) return false;
      if (node.attrs?.id === nodeId) {
        targetPos = pos;
        return false;
      }
      return true;
    });

    if (targetPos !== null) {
      const resolvedPos = Math.min(targetPos + 1, this.editor.state.doc.content.size);
      this.editor.chain().focus().setTextSelection(resolvedPos).scrollIntoView().run();
    }
  }

  moveSection(headingId: string, direction: 'up' | 'down'): boolean {
    if (this.readOnly || !this.editor) return false;
    const result = moveSectionInDoc(this.snapshot.content, headingId, direction);
    if (!result.moved) return false;

    this.editor.commands.setContent(result.doc, false);
    this.applyMutation((snap) => ({
      ...snap,
      content: result.doc,
    }));
    this.refreshDynamicLabels();
    return true;
  }

  moveSectionTo(
    draggedHeadingId: string,
    targetHeadingId: string,
    position: 'before' | 'after',
  ): boolean {
    if (this.readOnly || !this.editor) return false;
    const result = moveSectionRelative(
      this.snapshot.content,
      draggedHeadingId,
      targetHeadingId,
      position,
    );
    if (!result.moved) return false;

    this.editor.commands.setContent(result.doc, false);
    this.applyMutation((snap) => ({
      ...snap,
      content: result.doc,
    }));
    this.refreshDynamicLabels();
    return true;
  }

  // --- Node updates / inserts ---
  updateNodeAttrs(nodeId: string, patch: Record<string, unknown>): void {
    if (this.readOnly || !this.editor) return;
    const { state } = this.editor;
    let foundPos: number | null = null;
    let currentAttrs: Record<string, unknown> = {};

    state.doc.descendants((node, pos) => {
      if (foundPos !== null) return false;
      if (node.attrs?.id === nodeId) {
        foundPos = pos;
        currentAttrs = node.attrs;
        return false;
      }
      return true;
    });

    if (foundPos !== null) {
      const tr = state.tr.setNodeMarkup(foundPos, undefined, {
        ...currentAttrs,
        ...patch,
      });
      this.editor.view.dispatch(tr);
    }
  }

  insertInlineMath(latex: string): void {
    if (this.readOnly || !this.editor) return;
    this.editor
      .chain()
      .focus()
      .insertContent({
        type: 'inlineMath',
        attrs: { id: generateStableId('inlineMath'), latex },
      })
      .run();
  }

  insertDisplayMath(latex: string): void {
    if (this.readOnly || !this.editor) return;
    this.editor
      .chain()
      .focus()
      .insertContent({
        type: 'displayMath',
        attrs: { id: generateStableId('displayMath'), latex },
      })
      .run();
  }

  insertFootnote(text: string): void {
    if (this.readOnly || !this.editor) return;
    this.editor
      .chain()
      .focus()
      .insertContent({
        type: 'footnote',
        attrs: { id: generateStableId('footnote'), text },
      })
      .run();
  }

  insertCrossRef(targetId: string, targetKind: 'figure' | 'table' | 'heading' | 'equation'): void {
    if (this.readOnly || !this.editor) return;
    this.editor
      .chain()
      .focus()
      .insertContent({
        type: 'crossRef',
        attrs: { id: generateStableId('crossRef'), targetId, targetKind },
      })
      .run();
  }

  insertCitation(sourceIds: string[]): void {
    if (this.readOnly || !this.editor || sourceIds.length === 0) return;
    const { from } = this.editor.state.selection;
    const prevChar =
      from > 1 ? this.editor.state.doc.textBetween(from - 1, from, '') : '';
    const needsLeadingSpace = prevChar !== '' && !/\s/.test(prevChar);
    const nodes: Array<Record<string, unknown>> = [];
    if (needsLeadingSpace) {
      nodes.push({ type: 'text', text: ' ' });
    }
    nodes.push({
      type: 'citation',
      attrs: { id: generateStableId('citation'), sourceIds },
    });
    this.editor.chain().focus().insertContent(nodes).run();
  }

  insertSimpleTable(rows: number, cols: number, caption: string): void {
    if (this.readOnly || !this.editor) return;
    const safeRows = Math.max(2, Math.min(20, rows));
    const safeCols = Math.max(1, Math.min(10, cols));
    const tableContent: DocNode[] = [];

    for (let r = 0; r < safeRows; r++) {
      const cells: DocNode[] = [];
      for (let c = 0; c < safeCols; c++) {
        cells.push({
          type: r === 0 ? 'tableHeader' : 'tableCell',
          content: [
            {
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: r === 0 ? `Столбец ${c + 1}` : '—',
                },
              ],
            },
          ],
        });
      }
      tableContent.push({ type: 'tableRow', content: cells });
    }

    this.editor
      .chain()
      .focus()
      .insertContent({
        type: 'table',
        attrs: {
          id: generateStableId('table'),
          caption,
        },
        content: tableContent,
      })
      .run();
  }

  async addImageAttachmentAndInsertFigure(params: IImageAttachmentInput): Promise<string> {
    if (this.readOnly) throw new Error('Read-only mode');
    const attachmentId = computeAttachmentId(params.bytes);

    await this.storage.saveAttachment({
      attachmentId,
      mimeType: params.mimeType,
      bytes: params.bytes,
      originalFilename: params.originalFilename,
      byteLength: params.bytes.byteLength,
      updatedAt: new Date().toISOString(),
    });

    this.attachmentBytes.set(attachmentId, params.bytes);
    if (!this.attachmentUrls.has(attachmentId)) {
      const url = bytesToBlobUrl(params.bytes, params.mimeType);
      if (url) this.attachmentUrls.set(attachmentId, url);
    }

    this.applyMutation((snap) => {
      const exists = snap.attachments.some((a) => a.id === attachmentId);
      const nextAttachments = exists
        ? snap.attachments
        : [
            ...snap.attachments,
            {
              id: attachmentId,
              mimeType: params.mimeType,
              byteLength: params.bytes.byteLength,
              originalFilename: params.originalFilename,
            },
          ];
      return {
        ...snap,
        attachments: nextAttachments,
      };
    });

    const figureNode = {
      type: 'figure',
      attrs: {
        id: generateStableId('figure'),
        attachmentId,
        caption: params.caption,
        altText: params.caption,
        widthPercent: params.widthPercent,
      },
    };

    if (this.editor) {
      const sel = this.editor.state.selection;
      if (sel.from !== sel.to) {
        this.editor.chain().focus().insertContentAt(sel.to, figureNode).run();
      } else {
        this.editor.chain().focus().insertContent(figureNode).run();
      }
    }

    this.refreshDynamicLabels();
    return attachmentId;
  }

  async replaceFigureImageAttachment(
    nodeId: string,
    params: IImageAttachmentInput,
  ): Promise<string> {
    if (this.readOnly) throw new Error('Read-only mode');
    const attachmentId = computeAttachmentId(params.bytes);

    await this.storage.saveAttachment({
      attachmentId,
      mimeType: params.mimeType,
      bytes: params.bytes,
      originalFilename: params.originalFilename,
      byteLength: params.bytes.byteLength,
      updatedAt: new Date().toISOString(),
    });

    this.attachmentBytes.set(attachmentId, params.bytes);
    if (!this.attachmentUrls.has(attachmentId)) {
      const url = bytesToBlobUrl(params.bytes, params.mimeType);
      if (url) this.attachmentUrls.set(attachmentId, url);
    }

    this.applyMutation((snap) => {
      const exists = snap.attachments.some((a) => a.id === attachmentId);
      const nextAttachments = exists
        ? snap.attachments
        : [
            ...snap.attachments,
            {
              id: attachmentId,
              mimeType: params.mimeType,
              byteLength: params.bytes.byteLength,
              originalFilename: params.originalFilename,
            },
          ];
      return {
        ...snap,
        attachments: nextAttachments,
      };
    });

    this.updateNodeAttrs(nodeId, {
      attachmentId,
      caption: params.caption,
      altText: params.caption,
      widthPercent: params.widthPercent,
    });
    this.refreshDynamicLabels();
    return attachmentId;
  }

  // --- Sources management ---
  addOrUpdateSource(source: SourceRecord): void {
    if (this.readOnly) return;
    this.applyMutation((snap) => {
      const idx = snap.sources.findIndex((s) => s.id === source.id);
      const nextSources = [...snap.sources];
      if (idx >= 0) {
        nextSources[idx] = source;
      } else {
        nextSources.push(source);
      }
      return {
        ...snap,
        sources: nextSources,
      };
    });
    this.refreshDynamicLabels();
  }

  requestDeleteSource(sourceId: string): void {
    if (this.readOnly) return;
    const source = this.snapshot.sources.find((s) => s.id === sourceId);
    if (!source) return;
    const citationCount = countCitationsForSource(this.snapshot.content, sourceId);
    if (citationCount > 0) {
      this.openDialog({
        kind: 'deleteSourceConfirm',
        sourceToDelete: { source, citationCount },
      });
      return;
    }
    this.confirmDeleteSource(sourceId);
  }

  confirmDeleteSource(sourceId: string): void {
    if (this.readOnly) return;
    this.applyMutation((snap) => ({
      ...snap,
      sources: snap.sources.filter((s) => s.id !== sourceId),
    }));
    this.refreshDynamicLabels();
    this.closeDialog(false);
  }

  // --- Persistence ---
  private scheduleAutosave(): void {
    if (this.autosaveTimer) {
      clearTimeout(this.autosaveTimer);
    }
    const delay = this.options.autosaveDebounceMs ?? 800;
    this.autosaveTimer = setTimeout(() => {
      this.autosaveTimer = null;
      void this.saveNow();
    }, delay);
  }

  async saveNow(): Promise<void> {
    if (this.destroyed) return;
    if (this.autosaveTimer) {
      clearTimeout(this.autosaveTimer);
      this.autosaveTimer = null;
    }

    this.activeRenderAbortController?.abort();
    this.activeRenderAbortController = null;

    // Serialize overlapping saves
    if (this.activeSavePromise) {
      await this.activeSavePromise;
      if (this.destroyed) return;
    }

    const captured = this.getSnapshot();
    this.persistenceStatus = 'saving';
    this.saveErrorMessage = '';
    this.notify();

    const runSave = async () => {
      try {
        await this.storage.saveDraft({
          documentId: captured.documentId,
          snapshot: captured,
          savedRevision: captured.revision,
          serverRevision: this.serverRevision,
          documentSecret: this.documentSecret,
          updatedAt: new Date().toISOString(),
        });

        if (this.destroyed) return;

        this.savedRevision = captured.revision;
        if (!this.options.persistenceAdapter) {
          this.persistenceStatus = 'saved_local';
          if (this.snapshot.revision === captured.revision) {
            this.dirty = false;
            this.options.onDirty?.(false, this.getSnapshot());
          }
          this.options.onSaved?.({
            status: 'saved_local',
            revision: captured.revision,
          });
          this.notify();
          return;
        }

        const serverRes = await this.options.persistenceAdapter.saveSnapshot(captured, {
          baseRevision: this.serverRevision,
          attachments: new Map(this.attachmentBytes),
          documentSecret: this.documentSecret,
        });
        if (this.destroyed) return;

        if ('conflict' in serverRes && serverRes.conflict) {
          this.conflictServerSnapshot = serverRes.serverSnapshot;
          this.persistenceStatus = 'conflict';
          // Preserve local copy safely in IndexedDB conflict backup
          await this.storage.saveDraft({
            documentId: captured.documentId,
            snapshot: captured,
            savedRevision: captured.revision,
            serverRevision: serverRes.serverRevision ?? serverRes.serverSnapshot.revision,
            documentSecret: this.documentSecret,
            updatedAt: new Date().toISOString(),
            conflictLocalCopy: {
              snapshot: captured,
              savedAt: new Date().toISOString(),
            },
          });
          if (this.destroyed) return;
          this.options.onSaved?.({
            status: 'conflict',
            revision: captured.revision,
            error: 'Конфликт ревизий с сервером; локальная копия сохранена.',
          });
          this.notify();
          return;
        }

        this.serverRevision = serverRes.serverRevision;
        if (serverRes.documentSecret) {
          this.documentSecret = serverRes.documentSecret;
        }
        await this.storage.saveDraft({
          documentId: captured.documentId,
          snapshot: captured,
          savedRevision: captured.revision,
          serverRevision: this.serverRevision,
          documentSecret: this.documentSecret,
          updatedAt: new Date().toISOString(),
        });
        if (this.destroyed) return;

        this.persistenceStatus = 'saved_server';
        if (this.snapshot.revision === captured.revision) {
          this.dirty = false;
          this.options.onDirty?.(false, this.getSnapshot());
        }
        this.options.onSaved?.({
          status: 'saved_server',
          revision: captured.revision,
        });
        this.notify();
      } catch (err) {
        if (this.destroyed) return;
        const message =
          err instanceof Error ? err.message : 'Не удалось сохранить черновик.';
        this.persistenceStatus = 'save_failed';
        this.saveErrorMessage = message;
        this.options.onSaved?.({
          status: 'save_failed',
          revision: captured.revision,
          error: message,
        });
        this.notify();
      }
    };

    this.activeSavePromise = runSave().finally(() => {
      this.activeSavePromise = null;
    });
    await this.activeSavePromise;
  }

  getConflictServerSnapshot(): DocumentSnapshot | null {
    return this.conflictServerSnapshot;
  }

  resolveConflictKeepLocal(): void {
    if (!this.conflictServerSnapshot) return;
    const targetRev = this.conflictServerSnapshot.revision + 1;
    this.conflictServerSnapshot = null;
    this.snapshot = {
      ...this.snapshot,
      revision: targetRev,
      updatedAt: new Date().toISOString(),
    };
    this.persistenceStatus = 'unsaved';
    this.closeDialog(false);
    void this.saveNow();
  }

  resolveConflictAcceptServer(): void {
    if (!this.conflictServerSnapshot) return;
    const serverSnap = migrateSnapshot(this.conflictServerSnapshot);
    this.conflictServerSnapshot = null;
    this.snapshot = serverSnap;
    this.savedRevision = serverSnap.revision;
    this.serverRevision = serverSnap.revision;
    this.dirty = false;
    this.persistenceStatus = 'saved_server';
    this.editor?.commands.setContent(serverSnap.content, false);
    this.numbers = computeDocumentNumbers(serverSnap.content, serverSnap.sources);
    this.outline = extractOutline(serverSnap.content);
    this.recomputeValidation(true);
    this.closeDialog(false);
    this.notify();
  }

  // --- Export & PDF rendering ---
  exportBundle(preferStandaloneTex = false): ExportBundleOutput {
    if (this.hasErrors()) {
      throw new Error('Экспорт заблокирован: устраните ошибки проверки профиля.');
    }
    const captured = this.getSnapshot();
    const profile = this.getActiveProfile();
    if (preferStandaloneTex) {
      const res = exportToLatex(captured, profile);
      return {
        kind: 'tex' as const,
        filename: `${captured.documentId}-rev${captured.revision}.tex`,
        tex: res.tex,
        buildInstructions: '',
        revision: captured.revision,
      };
    }
    return exportProjectBundle(captured, profile, new Map(this.attachmentBytes));
  }

  async renderPrintLayout(): Promise<void> {
    if (!this.options.pdfAdapter) {
      this.renderState = {
        status: 'error',
        renderRevision: null,
        currentRevision: this.snapshot.revision,
        errorMessage: 'Сервис PDF не подключен (адаптер pdfAdapter не передан).',
      };
      this.options.onRenderStateChanged?.(this.renderState);
      this.notify();
      return;
    }

    this.activeRenderAbortController?.abort();
    const abortController = new AbortController();
    this.activeRenderAbortController = abortController;

    const captured = this.getSnapshot();
    const profile = this.getActiveProfile();
    const texResult = exportToLatex(captured, profile, { strictMath: false });
    const capturedAttachments = new Map(this.attachmentBytes);

    this.renderState = {
      status: 'rendering',
      renderRevision: captured.revision,
      currentRevision: this.snapshot.revision,
      summaryText: `Отправка документа (ревизия ${captured.revision}) на подготовку PDF...`,
    };
    this.options.onRenderStateChanged?.(this.renderState);
    this.notify();

    try {
      const result = await this.options.pdfAdapter.renderPdf({
        snapshot: captured,
        tex: texResult.tex,
        attachments: capturedAttachments,
        profile,
        documentSecret: this.documentSecret,
        signal: abortController.signal,
        onStatusChange: () => {
          if (this.destroyed || abortController.signal.aborted) return;
          this.renderState = {
            ...this.renderState,
            status: 'rendering',
            summaryText: `Файл PDF для ревизии ${captured.revision} готовится...`,
          };
          this.options.onRenderStateChanged?.(this.renderState);
          this.notify();
        },
      });

      if (this.destroyed || abortController.signal.aborted) return;

      if (this.renderState.pdfUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(this.renderState.pdfUrl);
      }

      const pdfUrl = bytesToBlobUrl(result.pdfBytes, 'application/pdf');
      const renderedRev = result.revision ?? captured.revision;

      const latestRev = this.snapshot.revision;
      const revText =
        latestRev !== renderedRev
          ? `PDF для ревизии ${renderedRev} готов; текущая ревизия: ${latestRev}`
          : `PDF для ревизии ${renderedRev} готов`;

      this.renderState = {
        status: 'ready',
        renderRevision: renderedRev,
        currentRevision: latestRev,
        pdfBytes: result.pdfBytes,
        pdfUrl,
        summaryText: revText,
      };
      this.options.onRenderStateChanged?.(this.renderState);
      this.triggerPdfDownload(pdfUrl, `${captured.documentId}-rev${renderedRev}.pdf`);
      this.notify();
    } catch (err) {
      if (this.destroyed || abortController.signal.aborted) return;
      this.renderState = {
        status: 'error',
        renderRevision: captured.revision,
        currentRevision: this.snapshot.revision,
        errorMessage:
          err instanceof Error
            ? err.message
            : 'Ошибка сервиса генерации PDF. Вы можете продолжить редактирование или скачать .tex.',
      };
      this.options.onRenderStateChanged?.(this.renderState);
      this.notify();
    } finally {
      if (this.activeRenderAbortController === abortController) {
        this.activeRenderAbortController = null;
      }
    }
  }

  private triggerPdfDownload(pdfUrl: string | undefined, filename: string): void {
    if (!pdfUrl || typeof document === 'undefined') return;
    const a = document.createElement('a');
    a.href = pdfUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  getExportAssetsPreview(): IExportAssetPreview[] {
    return this.snapshot.attachments.map((att) => ({
      id: att.id,
      assetPath: `assets/${attachmentAssetFilename(att.id, att.mimeType)}`,
      filename: att.originalFilename,
    }));
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;

    if (this.autosaveTimer) {
      clearTimeout(this.autosaveTimer);
      this.autosaveTimer = null;
    }

    this.activeRenderAbortController?.abort();
    this.activeRenderAbortController = null;

    this.editor?.destroy();
    this.editor = null;

    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      for (const url of this.attachmentUrls.values()) {
        URL.revokeObjectURL(url);
      }
      if (this.renderState.pdfUrl) {
        URL.revokeObjectURL(this.renderState.pdfUrl);
      }
    }
    this.attachmentUrls.clear();
    this.subscribers.clear();
    void this.storage.close();
  }
}
