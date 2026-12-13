import type {
  AllowedImageMimeType,
  DocumentSnapshot,
} from '@referat-ai/document-model';

export interface IStoredDraftRecord {
  documentId: string;
  snapshot: DocumentSnapshot;
  savedRevision: number;
  serverRevision: number | null;
  documentSecret?: string;
  updatedAt: string;
  conflictLocalCopy?: {
    snapshot: DocumentSnapshot;
    savedAt: string;
  };
}

export interface IStoredAttachmentRecord {
  attachmentId: string;
  mimeType: AllowedImageMimeType;
  bytes: Uint8Array;
  originalFilename: string;
  byteLength: number;
  updatedAt: string;
}

/**
 * Storage contract for local draft and binary attachment persistence.
 * Default browser implementation uses IndexedDB (`DraftStorage`).
 * Alternative UIs (e.g. worker-agent UI or headless tests) can supply an
 * in-memory or custom implementation conforming to this interface.
 */
export interface ILocalDraftStore {
  loadDraft(documentId: string): Promise<IStoredDraftRecord | undefined>;
  saveDraft(record: IStoredDraftRecord): Promise<void>;
  loadAttachment(attachmentId: string): Promise<IStoredAttachmentRecord | undefined>;
  loadAttachments(ids: string[]): Promise<Map<string, Uint8Array>>;
  saveAttachment(record: IStoredAttachmentRecord): Promise<void>;
  close(): Promise<void>;
}
