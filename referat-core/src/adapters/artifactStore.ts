import fs from 'node:fs/promises';
import path from 'node:path';
import type { IArtifactStore } from '../ports/clients.ts';

function resolveSafeKey(rootDir: string, storageKey: string): string {
  const normalized = storageKey.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.includes('..') || normalized.includes('\0')) {
    throw new Error(`Unsafe artifact storage key: "${storageKey}"`);
  }
  const resolvedRoot = path.resolve(rootDir);
  const fullPath = path.resolve(resolvedRoot, normalized);
  if (!fullPath.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`Storage key escapes artifact root: "${storageKey}"`);
  }
  return fullPath;
}

export class FsArtifactStore implements IArtifactStore {
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }

  public async putFile(storageKey: string, bytes: Uint8Array): Promise<void> {
    const fullPath = resolveSafeKey(this.rootDir, storageKey);
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, bytes);
  }

  public async deleteFile(storageKey: string): Promise<void> {
    const fullPath = resolveSafeKey(this.rootDir, storageKey);
    await fs.rm(fullPath, { force: true });
  }
}

export class MemoryArtifactStore implements IArtifactStore {
  public readonly files = new Map<string, Uint8Array>();

  public async putFile(storageKey: string, bytes: Uint8Array): Promise<void> {
    this.files.set(storageKey, new Uint8Array(bytes));
  }

  public async deleteFile(storageKey: string): Promise<void> {
    this.files.delete(storageKey);
  }
}
