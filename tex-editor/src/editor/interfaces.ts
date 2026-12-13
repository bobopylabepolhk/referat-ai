import type { Editor } from '@tiptap/core';
import type {
  AllowedImageMimeType,
  Diagnostic,
  DocumentNumbers,
  DocumentSnapshot,
  FormattingProfile,
  OutlineItem,
  ProfileDiffItem,
  SourceRecord,
} from '@referat-ai/document-model';
import type { ProjectBundleResult } from '@referat-ai/tex-exporter';
import type {
  IExampleTemplate,
  PersistenceStatus,
  IRenderState,
} from '../schemas.ts';

export type ControllerSubscriber = () => void;

export interface IPersistenceState {
  status: PersistenceStatus;
  dirty: boolean;
  savedRevision: number;
  serverRevision: number | null;
  errorMessage: string;
  hasConflict: boolean;
}

export interface IImageAttachmentInput {
  bytes: Uint8Array;
  mimeType: AllowedImageMimeType;
  originalFilename: string;
  caption: string;
  widthPercent: number;
}

export interface IExportAssetPreview {
  id: string;
  assetPath: string;
  filename: string;
}

export type ExportBundleOutput =
  | ProjectBundleResult
  | {
      kind: 'tex';
      filename: string;
      tex: string;
      buildInstructions: string;
      revision: number;
    };

export interface IActiveDialogState {
  kind:
    | 'none'
    | 'link'
    | 'inlineMath'
    | 'displayMath'
    | 'figure'
    | 'table'
    | 'footnote'
    | 'crossRef'
    | 'profile'
    | 'conflict'
    | 'deleteSourceConfirm';
  nodeId?: string;
  initialAttrs?: Record<string, unknown>;
  sourceToDelete?: { source: SourceRecord; citationCount: number };
}

/**
 * UI-agnostic inner client-side logic contract for managing a document session.
 * Shared by both the human WYSIWYG editor UI and worker UI.
 */
export interface IDocumentSessionController {
  // Lifecycle & reactivity
  subscribe(fn: ControllerSubscriber): () => void;
  destroy(): void;

  // Read-only & template state
  isReadOnly(): boolean;
  setReadOnly(value: boolean): void;
  hasExampleTemplate(): boolean;
  setExampleTemplate(template: IExampleTemplate): void;

  // Document & derived state
  getSnapshot(): DocumentSnapshot;
  getActiveProfile(): FormattingProfile;
  getProfileCatalog(): FormattingProfile[];
  getNewerProfileUpdate(): { profile: FormattingProfile; diffs: ProfileDiffItem[] } | null;
  getDiagnostics(): Diagnostic[];
  hasErrors(): boolean;
  getOutline(): OutlineItem[];
  getNumbers(): DocumentNumbers;
  getAttachmentUrl(attachmentId: string): string | undefined;

  // Metadata, profile & validation mutations
  updateTitleField(key: keyof DocumentSnapshot['titlePage'], value: string | boolean): void;
  updatePaperMeta(patch: Partial<Pick<DocumentSnapshot, 'language' | 'paperType'>>): void;
  updateAbstract(patch: Partial<DocumentSnapshot['abstract']>): void;
  switchProfile(profileId: string, version: string): void;
  acknowledgeWarning(diagnosticId: string): void;

  // Structure & content mutations
  moveSection(headingId: string, direction: 'up' | 'down'): boolean;
  moveSectionTo(
    draggedHeadingId: string,
    targetHeadingId: string,
    position: 'before' | 'after',
  ): boolean;
  updateNodeAttrs(nodeId: string, patch: Record<string, unknown>): void;
  insertInlineMath(latex: string): void;
  insertDisplayMath(latex: string): void;
  insertFootnote(text: string): void;
  insertCrossRef(
    targetId: string,
    targetKind: 'figure' | 'table' | 'heading' | 'equation',
  ): void;
  insertCitation(sourceIds: string[]): void;
  insertSimpleTable(rows: number, cols: number, caption: string): void;
  addImageAttachmentAndInsertFigure(params: IImageAttachmentInput): Promise<string>;
  replaceFigureImageAttachment(nodeId: string, params: IImageAttachmentInput): Promise<string>;

  // Sources management
  addOrUpdateSource(source: SourceRecord): void;
  requestDeleteSource(sourceId: string): void;
  confirmDeleteSource(sourceId: string): void;

  // Persistence & conflict resolution
  getPersistenceState(): IPersistenceState;
  saveNow(): Promise<void>;
  getConflictServerSnapshot(): DocumentSnapshot | null;
  resolveConflictKeepLocal(): void;
  resolveConflictAcceptServer(): void;

  // Export & PDF rendering
  getRenderState(): IRenderState;
  exportBundle(preferStandaloneTex?: boolean): ExportBundleOutput;
  renderPrintLayout(): Promise<void>;
  getExportAssetsPreview(): IExportAssetPreview[];
}

export interface IEditorDialogController {
  getDialog(): IActiveDialogState;
  openDialog(dialog: IActiveDialogState): void;
  closeDialog(returnFocusToEditor?: boolean): void;
  getPasteWarnings(): string[];
  dismissPasteWarnings(): void;
}

/**
 * Full WYSIWYG rich-text editor controller contract combining the UI-agnostic
 * document session, dialog state, and TipTap/ProseMirror runtime bindings.
 */
export interface IEditorController
  extends IDocumentSessionController,
    IEditorDialogController {
  initializeWithEditor(mountTarget: HTMLElement): Promise<void>;
  getEditor(): Editor | null;
  navigateToNode(nodeId: string): void;
}
