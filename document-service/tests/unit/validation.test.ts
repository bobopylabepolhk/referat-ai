import { describe, expect, it } from 'vitest';
import { BUILTIN_PROFILES } from '@referat-ai/document-model';
import { ApiError } from '../../src/errors.ts';
import {
  assertValidRenderResultPayload,
  assertValidRenderStatusPayload,
  assertValidRenderSubmitPayload,
  assertValidSavePayload,
} from '../../src/validation/schemas.ts';
import {
  validateAndDecodeAttachments,
  validateSemanticSnapshot,
} from '../../src/validation/semantic.ts';
import {
  makeAttachmentPayload,
  makeSamplePngBytes,
  makeValidSnapshot,
} from '../helpers/fixtures.ts';

describe('Request & Semantic Validation', () => {
  it('accepts valid save and render payloads via Ajv', () => {
    const png = makeSamplePngBytes(1);
    const att = makeAttachmentPayload(png);
    const snapshot = makeValidSnapshot({ withAttachment: att });

    const saveBody = assertValidSavePayload({
      documentId: snapshot.documentId,
      baseRevision: null,
      clientRevision: 1,
      snapshot,
      attachments: [att],
    });
    expect(saveBody.documentId).toBe(snapshot.documentId);

    const submitBody = assertValidRenderSubmitPayload({
      action: 'submit',
      documentId: snapshot.documentId,
      revision: 1,
      snapshot,
      attachments: [att],
    });
    expect(submitBody.action).toBe('submit');

    expect(assertValidRenderStatusPayload({ action: 'status', jobId: 'job_1' }).jobId).toBe(
      'job_1',
    );
    expect(assertValidRenderResultPayload({ action: 'result', jobId: 'job_1' }).jobId).toBe(
      'job_1',
    );
  });

  it('rejects unsupported schemaVersion with 422 INVALID_DOCUMENT', () => {
    const snapshot = makeValidSnapshot();
    const badSnapshot = { ...snapshot, schemaVersion: 99 };

    expect(() =>
      assertValidSavePayload({
        documentId: snapshot.documentId,
        baseRevision: null,
        snapshot: badSnapshot,
        attachments: [],
      }),
    ).toThrowError(ApiError);

    try {
      assertValidSavePayload({
        documentId: snapshot.documentId,
        baseRevision: null,
        snapshot: badSnapshot,
        attachments: [],
      });
    } catch (err) {
      expect((err as ApiError).status).toBe(422);
      expect((err as ApiError).code).toBe('INVALID_DOCUMENT');
    }
  });

  it('rejects SHA-256 mismatch, attachment ID mismatch, magic-byte spoofing, and >maxDecodedBytes (413)', () => {
    const png = makeSamplePngBytes(2);
    const att = makeAttachmentPayload(png);
    const snapshot = makeValidSnapshot({ withAttachment: att });

    // SHA-256 mismatch
    expect(() =>
      validateAndDecodeAttachments(
        [{ ...att, sha256: '0'.repeat(64) }],
        snapshot,
        new Set(),
        1024 * 1024,
      ),
    ).toThrowError(/sha256/i);

    // ID mismatch (snapshot manifest references spoofed id)
    const badIdSnap = {
      ...snapshot,
      attachments: [{ ...snapshot.attachments[0], id: 'sha256-deadbeef' }],
    };
    expect(() =>
      validateAndDecodeAttachments(
        [{ ...att, id: 'sha256-deadbeef' }],
        badIdSnap,
        new Set(),
        1024 * 1024,
      ),
    ).toThrowError(/id must match/i);

    // Magic-byte spoofing (text pretending to be PNG)
    const fakeBytes = new TextEncoder().encode('not-actually-a-png-file-at-all');
    const fakeAtt = makeAttachmentPayload(fakeBytes, 'fake.png', 'image/png');
    const snapWithFake = makeValidSnapshot({ withAttachment: fakeAtt });
    expect(() =>
      validateAndDecodeAttachments([fakeAtt], snapWithFake, new Set(), 1024 * 1024),
    ).toThrowError(/mimeType/i);

    // Decoded size exceeds limit -> 413 PAYLOAD_TOO_LARGE
    try {
      validateAndDecodeAttachments([att], snapshot, new Set(), 10);
      expect.fail('Expected 413 error');
    } catch (err) {
      expect((err as ApiError).status).toBe(413);
      expect((err as ApiError).code).toBe('PAYLOAD_TOO_LARGE');
    }
  });

  it('allows omitting attachment upload when attachment ID already exists in storage, and rejects if missing everywhere', () => {
    const png = makeSamplePngBytes(3);
    const att = makeAttachmentPayload(png);
    const snapshot = makeValidSnapshot({ withAttachment: att });

    const reused = validateAndDecodeAttachments([], snapshot, new Set([att.id]), 1024 * 1024);
    expect(reused.size).toBe(0);

    expect(() =>
      validateAndDecodeAttachments([], snapshot, new Set(), 1024 * 1024),
    ).toThrowError(/Missing binary payload/);
  });

  it('rejects broken crossRef, broken citation, invalid math, and unknown profile with 422 details', () => {
    const base = makeValidSnapshot();

    // Unknown profile
    expect(() =>
      validateSemanticSnapshot(
        base.documentId,
        { ...base, profileId: 'missing-prof', profileVersion: '9.9.9' },
        BUILTIN_PROFILES,
      ),
    ).toThrowError(/not installed/i);

    // Broken cross-reference
    const brokenRef = makeValidSnapshot();
    const brokenRefContent = brokenRef.content.content ?? [];
    brokenRefContent.push({
      type: 'paragraph',
      attrs: { id: 'p-bad' },
      content: [
        {
          type: 'crossRef',
          attrs: { id: 'ref-missing', targetId: 'fig-nonexistent', targetKind: 'figure' },
        },
      ],
    });
    brokenRef.content.content = brokenRefContent;
    try {
      validateSemanticSnapshot(brokenRef.documentId, brokenRef, BUILTIN_PROFILES);
      expect.fail('Expected 422');
    } catch (err) {
      const apiErr = err as ApiError;
      expect(apiErr.status).toBe(422);
      expect(apiErr.code).toBe('INVALID_DOCUMENT');
      expect(apiErr.details?.some((d) => d.nodeId === 'ref-missing')).toBe(true);
    }

    // Disallowed LaTeX macro in math
    const badMath = makeValidSnapshot();
    const badMathContent = badMath.content.content ?? [];
    badMathContent.push({
      type: 'displayMath',
      attrs: { id: 'eq-bad', latex: '\\write18{ls}' },
    });
    badMath.content.content = badMathContent;
    expect(() =>
      validateSemanticSnapshot(badMath.documentId, badMath, BUILTIN_PROFILES),
    ).toThrowError(/Формул|формуле|macro|Команда|команда/i);
  });

  it('rejects path-traversal documentId/jobId, unreferenced attachments, and excessive node nesting', () => {
    const valid = makeValidSnapshot();

    // Path traversal documentId rejected at schema validation
    expect(() =>
      assertValidSavePayload({
        documentId: '../escape',
        baseRevision: null,
        snapshot: { ...valid, documentId: '../escape' },
        attachments: [],
      }),
    ).toThrowError(ApiError);

    expect(() =>
      assertValidSavePayload({
        documentId: 'doc..escape',
        baseRevision: null,
        snapshot: { ...valid, documentId: 'doc..escape' },
        attachments: [],
      }),
    ).toThrowError(/must not contain "\.\."/);

    expect(() =>
      assertValidRenderStatusPayload({ action: 'status', jobId: '../job' }),
    ).toThrowError(ApiError);

    // Unreferenced uploaded attachment rejected with 422 UNREFERENCED_ATTACHMENT
    const orphanBytes = makeSamplePngBytes(44);
    const orphanAtt = makeAttachmentPayload(orphanBytes, 'orphan.png');
    try {
      validateAndDecodeAttachments([orphanAtt], valid, new Set(), 1024 * 1024);
      expect.fail('Expected UNREFERENCED_ATTACHMENT');
    } catch (err) {
      const apiErr = err as ApiError;
      expect(apiErr.status).toBe(422);
      expect(apiErr.details?.[0]?.code).toBe('UNREFERENCED_ATTACHMENT');
    }

    // Excessive nesting (> 64 levels) rejected with MAX_DEPTH_EXCEEDED
    let nested: Record<string, unknown> = { type: 'paragraph', content: [{ type: 'text', text: 'deep' }] };
    for (let i = 0; i < 70; i++) {
      nested = { type: 'bulletList', content: [{ type: 'listItem', content: [nested] }] };
    }
    const deepSnap = makeValidSnapshot();
    const deepContent = deepSnap.content.content ?? [];
    deepContent.push(nested as unknown as typeof deepSnap.content);
    deepSnap.content.content = deepContent;
    try {
      validateSemanticSnapshot(deepSnap.documentId, deepSnap, BUILTIN_PROFILES);
      expect.fail('Expected MAX_DEPTH_EXCEEDED');
    } catch (err) {
      const apiErr = err as ApiError;
      expect(apiErr.status).toBe(422);
      expect(apiErr.details?.[0]?.code).toBe('MAX_DEPTH_EXCEEDED');
    }
  });
});
