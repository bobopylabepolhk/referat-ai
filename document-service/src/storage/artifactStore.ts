import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export interface IArtifactStore {
  putAttachment(storageKey: string, bytes: Uint8Array): Promise<void>;
  getAttachment(storageKey: string): Promise<Uint8Array | null>;
  putJson(storageKey: string, value: unknown): Promise<void>;
  getJson<T>(storageKey: string): Promise<T | null>;
  putPdfAtomic(storageKey: string, pdfBytes: Uint8Array): Promise<void>;
  getPdf(storageKey: string): Promise<Uint8Array | null>;
  deleteKey(storageKey: string): Promise<void>;
  deletePrefix(prefix: string): Promise<void>;
}

function assertSafeStorageKey(storageKey: string): string {
  const normalized = storageKey.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.includes('..') || normalized.includes('\0')) {
    throw new Error(`Unsafe artifact storage key: "${storageKey}"`);
  }
  return normalized;
}

export class FsArtifactStore implements IArtifactStore {
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }

  private resolvePath(storageKey: string): string {
    const safeKey = assertSafeStorageKey(storageKey);
    const full = path.resolve(this.rootDir, safeKey);
    const rootWithSep = this.rootDir.endsWith(path.sep)
      ? this.rootDir
      : this.rootDir + path.sep;
    if (full !== this.rootDir && !full.startsWith(rootWithSep)) {
      throw new Error(`Storage path escapes root directory: "${storageKey}"`);
    }
    return full;
  }

  private async writeAtomic(storageKey: string, bytes: Uint8Array): Promise<void> {
    const targetPath = this.resolvePath(storageKey);
    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    const tempPath = `${targetPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
    try {
      await fs.writeFile(tempPath, bytes);
      await fs.rename(tempPath, targetPath);
    } catch (err) {
      await fs.rm(tempPath, { force: true }).catch(() => undefined);
      throw err;
    }
  }

  private async readOptional(storageKey: string): Promise<Uint8Array | null> {
    const targetPath = this.resolvePath(storageKey);
    try {
      const buf = await fs.readFile(targetPath);
      return new Uint8Array(buf);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  public async putAttachment(storageKey: string, bytes: Uint8Array): Promise<void> {
    await this.writeAtomic(storageKey, bytes);
  }

  public async getAttachment(storageKey: string): Promise<Uint8Array | null> {
    return this.readOptional(storageKey);
  }

  public async putJson(storageKey: string, value: unknown): Promise<void> {
    const bytes = Buffer.from(JSON.stringify(value), 'utf8');
    await this.writeAtomic(storageKey, bytes);
  }

  public async getJson<T>(storageKey: string): Promise<T | null> {
    const bytes = await this.readOptional(storageKey);
    if (!bytes) return null;
    return JSON.parse(Buffer.from(bytes).toString('utf8')) as T;
  }

  public async putPdfAtomic(storageKey: string, pdfBytes: Uint8Array): Promise<void> {
    await this.writeAtomic(storageKey, pdfBytes);
  }

  public async getPdf(storageKey: string): Promise<Uint8Array | null> {
    return this.readOptional(storageKey);
  }

  public async deleteKey(storageKey: string): Promise<void> {
    const targetPath = this.resolvePath(storageKey);
    await fs.rm(targetPath, { force: true });
  }

  public async deletePrefix(prefix: string): Promise<void> {
    const targetPath = this.resolvePath(prefix);
    await fs.rm(targetPath, { recursive: true, force: true });
  }
}

export class MemoryArtifactStore implements IArtifactStore {
  private readonly store = new Map<string, Uint8Array>();

  public async putAttachment(storageKey: string, bytes: Uint8Array): Promise<void> {
    this.store.set(assertSafeStorageKey(storageKey), new Uint8Array(bytes));
  }

  public async getAttachment(storageKey: string): Promise<Uint8Array | null> {
    const item = this.store.get(assertSafeStorageKey(storageKey));
    return item ? new Uint8Array(item) : null;
  }

  public async putJson(storageKey: string, value: unknown): Promise<void> {
    this.store.set(
      assertSafeStorageKey(storageKey),
      new Uint8Array(Buffer.from(JSON.stringify(value), 'utf8')),
    );
  }

  public async getJson<T>(storageKey: string): Promise<T | null> {
    const item = this.store.get(assertSafeStorageKey(storageKey));
    if (!item) return null;
    return JSON.parse(Buffer.from(item).toString('utf8')) as T;
  }

  public async putPdfAtomic(storageKey: string, pdfBytes: Uint8Array): Promise<void> {
    this.store.set(assertSafeStorageKey(storageKey), new Uint8Array(pdfBytes));
  }

  public async getPdf(storageKey: string): Promise<Uint8Array | null> {
    const item = this.store.get(assertSafeStorageKey(storageKey));
    return item ? new Uint8Array(item) : null;
  }

  public async deleteKey(storageKey: string): Promise<void> {
    this.store.delete(assertSafeStorageKey(storageKey));
  }

  public async deletePrefix(prefix: string): Promise<void> {
    const safePrefix = assertSafeStorageKey(prefix).replace(/\/+$/, '');
    const withSlash = `${safePrefix}/`;
    for (const key of Array.from(this.store.keys())) {
      if (key === safePrefix || key.startsWith(withSlash)) {
        this.store.delete(key);
      }
    }
  }
}
