import { mount, unmount } from 'svelte';
import EditorApp from './components/EditorApp.svelte';
import type { IEditorHandle, MountEditorFn, IMountEditorOptions } from './schemas.ts';
import { EditorController } from './editor/controller.ts';

export type {
  IEditorEventHandlers,
  IEditorHandle,
  IExampleTemplate,
  MountEditorFn,
  IMountEditorOptions,
  IPdfRenderAdapter,
  IPdfRenderRequest,
  IPdfRenderResult,
  IPersistenceAdapter,
  PersistenceStatus,
  IRenderState,
  ISaveEventInfo,
  ISaveRequestContext,
  ServerSaveResult,
} from './schemas.ts';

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
} from './editor/interfaces.ts';

export type {
  ILocalDraftStore,
  IStoredAttachmentRecord,
  IStoredDraftRecord,
} from './persistence/types.ts';

export {
  DocumentApiClient,
  DocumentApiError,
  bytesToBase64,
  createDocumentApiClient,
  createEnvApiAdapters,
  createEnvApiConfig,
  createHttpPdfRenderAdapter,
  createHttpPersistenceAdapter,
  type IApiErrorDetail,
  type IApiErrorResponse,
  type IAttachmentUploadPayload,
  type IDocumentApiClientConfig,
  type IRenderDocumentParams,
  type IRenderDocumentResult,
  type RenderJobStatus,
  type IRenderResultRequestBody,
  type IRenderStatusRequestBody,
  type IRenderStatusResponse,
  type IRenderSubmitRequestBody,
  type IRenderSubmitResponse,
  type ISaveConflictResponse,
  type ISaveDocumentParams,
  type SaveDocumentResult,
  type ISaveRequestBody,
  type ISaveSuccessResponse,
} from './api/index.ts';

export {
  BUILTIN_PROFILES,
  computeAttachmentId,
  migrateSnapshot,
  validateMathExpression,
  validateSnapshot,
  type Diagnostic,
  type DocumentSnapshot,
  type FormattingProfile,
} from '@referat-ai/document-model';

export { exportProjectBundle, exportToLatex } from '@referat-ai/tex-exporter';

/**
 * Public microfrontend contract for mounting the LaTeX document editor into a host DOM container.
 * Multiple calls create fully isolated editor instances with separate ProseMirror undo history and state.
 */
export const mountEditor: MountEditorFn = function mountEditor(
  element: HTMLElement,
  options: IMountEditorOptions,
): IEditorHandle {
  const controller = new EditorController(options);
  const component = mount(EditorApp, {
    target: element,
    props: {
      controller,
      exampleTemplate: options.exampleTemplate,
    },
  });

  let destroyed = false;

  return {
    getSnapshot() {
      return controller.getSnapshot();
    },
    setReadOnly(value: boolean) {
      controller.setReadOnly(value);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      void unmount(component);
      controller.destroy();
    },
  };
}
