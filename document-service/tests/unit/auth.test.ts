import type { Request } from 'express';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.ts';
import { extractCallerContext } from '../../src/security/auth.ts';
import { generateSecret, hashSecret, verifySecret } from '../../src/security/secrets.ts';

function mockRequest(headers: Record<string, string>): Request {
  const lower = new Map<string, string>();
  for (const [k, v] of Object.entries(headers)) {
    lower.set(k.toLowerCase(), v);
  }
  return {
    header(name: string) {
      return lower.get(name.toLowerCase());
    },
  } as unknown as Request;
}

describe('Configuration, Secrets & CallerContext', () => {
  it('loads defaults and rejects invalid positive integer config values', () => {
    const cfg = loadConfig({});
    expect(cfg.port).toBe(3000);
    expect(cfg.renderConcurrency).toBe(2);
    expect(() => loadConfig({ PORT: '-1' })).toThrowError(/Invalid positive integer/);
  });

  it('hashes and verifies secrets in constant time', () => {
    const hmacKey = 'test-hmac-key';
    const secret = generateSecret();
    const digest = hashSecret(secret, hmacKey);
    expect(digest).not.toBe(secret);
    expect(verifySecret(secret, digest, hmacKey)).toBe(true);
    expect(verifySecret(`${secret}x`, digest, hmacKey)).toBe(false);
    expect(verifySecret(secret, digest, 'other-key')).toBe(false);
  });

  it('extracts trimmed X-Document-Secret and X-Job-Secret headers synchronously', () => {
    const caller = extractCallerContext(
      mockRequest({
        'X-Document-Secret': '  doc-sec-123  ',
        'X-Job-Secret': 'job-sec-456',
      }),
    );
    expect(caller).toEqual({
      documentSecret: 'doc-sec-123',
      jobSecret: 'job-sec-456',
    });

    const emptyCaller = extractCallerContext(mockRequest({ 'X-Document-Secret': '   ' }));
    expect(emptyCaller).toEqual({
      documentSecret: undefined,
      jobSecret: undefined,
    });
  });
});
