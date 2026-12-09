import crypto from 'node:crypto';

export function generateSecret(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashSecret(secret: string, hmacKey: string): string {
  return crypto.createHmac('sha256', hmacKey).update(secret, 'utf8').digest('hex');
}

export function verifySecret(secret: string, expectedHash: string, hmacKey: string): boolean {
  const actualHex = hashSecret(secret, hmacKey);
  const actualBuf = Buffer.from(actualHex, 'hex');
  const expectedBuf = Buffer.from(expectedHash, 'hex');
  if (actualBuf.length !== expectedBuf.length || actualBuf.length === 0) {
    return false;
  }
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function sha256HexNode(input: Uint8Array | string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortJsonValue);
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const prop = record[key];
      if (prop !== undefined) {
        sorted[key] = sortJsonValue(prop);
      }
    }
    return sorted;
  }
  return value;
}

export function canonicalJsonStringify(value: unknown): string {
  return JSON.stringify(sortJsonValue(value));
}

export function canonicalSnapshotHash(snapshot: unknown): string {
  return `sha256:${sha256HexNode(canonicalJsonStringify(snapshot))}`;
}
