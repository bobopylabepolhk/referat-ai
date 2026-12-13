import type {
  Diagnostic,
  DocumentSnapshot,
  FormattingProfile,
} from '@referat-ai/document-model';
import type { ILocalDraftStore } from './persistence/types.ts';

export type PersistenceStatus =
  | 'unsaved'
  | 'saving'
  | 'saved_local'
  | 'saved_server'
  | 'save_failed'
  | 'conflict';

export interface ISaveEventInfo {
  status: PersistenceStatus;
  revision: number;
  error?: string;
}

export interface ISaveRequestContext {
  baseRevision: number | null;
  attachments: Map<string, Uint8Array>;
  documentSecret?: string;
  signal?: AbortSignal;
}

export type ServerSaveResult =
  | {
      serverRevision: number;
      savedAt: string;
      documentSecret?: string;
      conflict?: false;
    }
  | {
      conflict: true;
      serverRevision?: number;
      serverSnapshot: DocumentSnapshot;
    };

export interface IPersistenceAdapter {
  saveSnapshot(
    snapshot: DocumentSnapshot,
    context?: ISaveRequestContext,
  ): Promise<ServerSaveResult>;
  loadServerSnapshot?(documentId: string): Promise<DocumentSnapshot | null>;
}

export interface IPdfRenderRequest {
  snapshot: DocumentSnapshot;
  tex: string;
  attachments: Map<string, Uint8Array>;
  profile: FormattingProfile;
  documentSecret?: string;
  signal?: AbortSignal;
  onStatusChange?: (stage: 'preparing') => void;
}

export interface IPdfRenderResult {
  pdfBytes: Uint8Array;
  revision: number;
}

export interface IPdfRenderAdapter {
  renderPdf(request: IPdfRenderRequest): Promise<IPdfRenderResult>;
}

export interface IRenderState {
  status: 'idle' | 'rendering' | 'ready' | 'error';
  renderRevision: number | null;
  currentRevision: number;
  pdfUrl?: string;
  pdfBytes?: Uint8Array;
  errorMessage?: string;
  summaryText?: string;
}

export interface IEditorEventHandlers {
  onDirty?: (dirty: boolean, snapshot: DocumentSnapshot) => void;
  onSaved?: (info: ISaveEventInfo) => void;
  onValidationChanged?: (diagnostics: Diagnostic[]) => void;
  onRenderStateChanged?: (state: IRenderState) => void;
}

export interface IExampleTemplate {
  snapshot: DocumentSnapshot | unknown;
  attachments?: Map<string, Uint8Array>;
}

export interface IMountEditorOptions extends IEditorEventHandlers {
  initialSnapshot?: DocumentSnapshot | unknown;
  exampleTemplate?: IExampleTemplate;
  profiles?: FormattingProfile[];
  persistenceAdapter?: IPersistenceAdapter;
  pdfAdapter?: IPdfRenderAdapter;
  initialAttachments?: Map<string, Uint8Array>;
  readOnly?: boolean;
  storageNamespace?: string;
  draftStore?: ILocalDraftStore;
  autosaveDebounceMs?: number;
}

export interface IEditorHandle {
  getSnapshot(): DocumentSnapshot;
  setReadOnly(value: boolean): void;
  destroy(): void;
}

/**
 * Host microfrontend mount contract shared by both the human WYSIWYG editor
 * and alternative UIs (e.g. a worker-agent UI).
 */
export type MountEditorFn = (
  element: HTMLElement,
  options: IMountEditorOptions,
) => IEditorHandle;
