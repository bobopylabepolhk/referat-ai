import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type {
  ILocalDraftStore,
  IStoredAttachmentRecord,
  IStoredDraftRecord,
} from './types.ts';

export type {
  ILocalDraftStore,
  IStoredAttachmentRecord,
  IStoredDraftRecord,
} from './types.ts';

interface IEditorDbSchema extends DBSchema {
  drafts: {
    key: string;
    value: IStoredDraftRecord;
  };
  attachments: {
    key: string;
    value: IStoredAttachmentRecord;
  };
}

export class StorageQuotaError extends Error {
  constructor(message: string, public readonly causeError?: unknown) {
    super(message);
    this.name = 'StorageQuotaError';
  }
}

function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; message?: string; code?: number };
  return (
    e.name === 'QuotaExceededError' ||
    e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    e.code === 22 ||
    (typeof e.message === 'string' && e.message.toLowerCase().includes('quota'))
  );
}

export class DraftStorage implements ILocalDraftStore {
  private dbPromise: Promise<IDBPDatabase<IEditorDbSchema>> | null = null;
  private readonly dbName: string;

  constructor(storageNamespace?: string) {
    this.dbName = storageNamespace
      ? `referat-tex-editor:${storageNamespace}`
      : 'referat-tex-editor';
  }

  private async getDb(): Promise<IDBPDatabase<IEditorDbSchema>> {
    if (!this.dbPromise) {
      this.dbPromise = openDB<IEditorDbSchema>(this.dbName, 1, {
        upgrade(db) {
          if (!db.objectStoreNames.contains('drafts')) {
            db.createObjectStore('drafts', { keyPath: 'documentId' });
          }
          if (!db.objectStoreNames.contains('attachments')) {
            db.createObjectStore('attachments', { keyPath: 'attachmentId' });
          }
        },
      });
    }
    return this.dbPromise;
  }

  async loadDraft(documentId: string): Promise<IStoredDraftRecord | undefined> {
    const db = await this.getDb();
    return db.get('drafts', documentId);
  }

  async saveDraft(record: IStoredDraftRecord): Promise<void> {
    try {
      const db = await this.getDb();
      await db.put('drafts', record);
    } catch (err) {
      if (isQuotaError(err)) {
        throw new StorageQuotaError(
          'Превышена квота локального хранилища IndexedDB. Освободите место или удалите крупные изображения.',
          err,
        );
      }
      throw err;
    }
  }

  async saveAttachment(record: IStoredAttachmentRecord): Promise<void> {
    try {
      const db = await this.getDb();
      await db.put('attachments', record);
    } catch (err) {
      if (isQuotaError(err)) {
        throw new StorageQuotaError(
          'Недостаточно места в IndexedDB для сохранения изображения.',
          err,
        );
      }
      throw err;
    }
  }

  async loadAttachment(attachmentId: string): Promise<IStoredAttachmentRecord | undefined> {
    const db = await this.getDb();
    return db.get('attachments', attachmentId);
  }

  async loadAttachments(attachmentIds: string[]): Promise<Map<string, Uint8Array>> {
    const map = new Map<string, Uint8Array>();
    const db = await this.getDb();
    for (const id of attachmentIds) {
      const rec = await db.get('attachments', id);
      if (rec) {
        map.set(id, rec.bytes);
      }
    }
    return map;
  }

  async close(): Promise<void> {
    if (this.dbPromise) {
      try {
        const db = await this.dbPromise;
        db.close();
      } catch {
        // Ignore close errors if DB never opened
      } finally {
        this.dbPromise = null;
      }
    }
  }
}
