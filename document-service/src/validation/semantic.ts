import {
  computeAttachmentId,
  migrateSnapshot,
  resolveProfile,
  validateSnapshot,
  type DocNode,
  type DocumentSnapshot,
  type FormattingProfile,
} from '@referat-ai/document-model';
import { ApiError, type ApiErrorDetail } from '../errors.ts';
import { sha256HexNode } from '../security/secrets.ts';
import type { AttachmentUploadInput } from './schemas.ts';

export interface DecodedAttachment {
  id: string;
  mimeType: 'image/png' | 'image/jpeg';
  byteLength: number;
  originalFilename: string;
  sha256: string;
  bytes: Uint8Array;
}

export const STRICT_DOC_NODE_TYPES: ReadonlySet<string> = new Set([
  'doc',
  'paragraph',
  'heading',
  'text',
  'hardBreak',
  'bulletList',
  'orderedList',
  'listItem',
  'bullet_list',
  'ordered_list',
  'list_item',
  'table',
  'tableRow',
  'tableCell',
  'tableHeader',
  'inlineMath',
  'displayMath',
  'figure',
  'footnote',
  'crossRef',
  'citation',
]);

function hasImageMagicBytes(bytes: Uint8Array, mimeType: 'image/png' | 'image/jpeg'): boolean {
  if (mimeType === 'image/png') {
    return (
      bytes.byteLength >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    );
  }
  return (
    bytes.byteLength >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  );
}

export const MAX_NODE_DEPTH = 64;

function decodeBase64Strict(b64: string, remainingBudgetBytes: number): Uint8Array {
  const cleaned = b64.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned) || cleaned.length % 4 !== 0) {
    throw new ApiError(422, 'INVALID_DOCUMENT', 'Attachment contentBase64 is not valid base64.');
  }
  const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0;
  const exactDecodedSize = (cleaned.length / 4) * 3 - padding;
  if (exactDecodedSize > remainingBudgetBytes) {
    throw new ApiError(
      413,
      'PAYLOAD_TOO_LARGE',
      'Decoded attachments exceed maximum allowed limit.',
    );
  }
  return new Uint8Array(Buffer.from(cleaned, 'base64'));
}

export function validateAndDecodeAttachments(
  uploaded: AttachmentUploadInput[],
  snapshot: DocumentSnapshot,
  existingAttachmentIds: Set<string>,
  maxDecodedAttachmentBytes: number,
): Map<string, DecodedAttachment> {
  const decodedMap = new Map<string, DecodedAttachment>();
  const manifestById = new Map(snapshot.attachments.map((item) => [item.id, item]));
  let totalDecodedBytes = 0;

  for (let i = 0; i < uploaded.length; i++) {
    const item = uploaded[i];
    if (!manifestById.has(item.id)) {
      throw new ApiError(
        422,
        'INVALID_DOCUMENT',
        `Uploaded attachment "${item.id}" is not referenced in snapshot.attachments.`,
        {
          details: [
            {
              path: `attachments[${i}].id`,
              code: 'UNREFERENCED_ATTACHMENT',
              nodeId: item.id,
            },
          ],
        },
      );
    }

    const remaining = maxDecodedAttachmentBytes - totalDecodedBytes;
    const bytes = decodeBase64Strict(item.contentBase64, remaining);
    totalDecodedBytes += bytes.byteLength;

    if (totalDecodedBytes > maxDecodedAttachmentBytes) {
      throw new ApiError(
        413,
        'PAYLOAD_TOO_LARGE',
        `Decoded attachments exceed maximum allowed limit of ${maxDecodedAttachmentBytes} bytes.`,
      );
    }

    if (bytes.byteLength !== item.byteLength) {
      throw new ApiError(422, 'INVALID_DOCUMENT', 'Attachment byteLength does not match decoded bytes.', {
        details: [
          {
            path: `attachments[${i}].byteLength`,
            code: 'BYTE_LENGTH_MISMATCH',
          },
        ],
      });
    }

    if (!hasImageMagicBytes(bytes, item.mimeType)) {
      throw new ApiError(
        422,
        'INVALID_DOCUMENT',
        `Attachment bytes do not match declared mimeType "${item.mimeType}".`,
        {
          details: [
            {
              path: `attachments[${i}].mimeType`,
              code: 'INVALID_IMAGE_BYTES',
            },
          ],
        },
      );
    }

    const actualSha256 = sha256HexNode(bytes);
    if (actualSha256 !== item.sha256.toLowerCase()) {
      throw new ApiError(422, 'INVALID_DOCUMENT', 'Attachment sha256 does not match decoded bytes.', {
        details: [
          {
            path: `attachments[${i}].sha256`,
            code: 'SHA256_MISMATCH',
          },
        ],
      });
    }

    const expectedId = computeAttachmentId(bytes);
    if (item.id !== expectedId) {
      throw new ApiError(422, 'INVALID_DOCUMENT', 'Attachment id must match content hash prefix.', {
        details: [
          {
            path: `attachments[${i}].id`,
            code: 'ATTACHMENT_ID_MISMATCH',
          },
        ],
      });
    }

    const manifestItem = manifestById.get(item.id);
    if (manifestItem) {
      if (manifestItem.mimeType !== item.mimeType || manifestItem.byteLength !== item.byteLength) {
        throw new ApiError(
          422,
          'INVALID_DOCUMENT',
          'Attachment upload metadata does not match snapshot.attachments manifest.',
          {
            details: [
              {
                path: `attachments[${i}]`,
                code: 'MANIFEST_MISMATCH',
              },
            ],
          },
        );
      }
    }

    decodedMap.set(item.id, {
      id: item.id,
      mimeType: item.mimeType,
      byteLength: bytes.byteLength,
      originalFilename: item.originalFilename,
      sha256: actualSha256,
      bytes,
    });
  }

  // Ensure every attachment declared in snapshot.attachments exists either in upload or in storage
  for (let i = 0; i < snapshot.attachments.length; i++) {
    const manifestItem = snapshot.attachments[i];
    if (!decodedMap.has(manifestItem.id) && !existingAttachmentIds.has(manifestItem.id)) {
      throw new ApiError(
        422,
        'INVALID_DOCUMENT',
        `Missing binary payload for snapshot attachment "${manifestItem.id}".`,
        {
          details: [
            {
              path: `snapshot.attachments[${i}]`,
              code: 'MISSING_ATTACHMENT_BYTES',
              nodeId: manifestItem.id,
            },
          ],
        },
      );
    }
  }

  return decodedMap;
}

function validateNodeTree(
  node: DocNode,
  path: string,
  details: ApiErrorDetail[],
  depth = 0,
): void {
  if (depth > MAX_NODE_DEPTH) {
    details.push({
      path,
      code: 'MAX_DEPTH_EXCEEDED',
      message: `Document tree exceeds maximum nesting depth of ${MAX_NODE_DEPTH}.`,
    });
    return;
  }
  if (!STRICT_DOC_NODE_TYPES.has(node.type)) {
    details.push({
      path,
      code: 'UNSUPPORTED_NODE_TYPE',
      nodeId: typeof node.attrs?.id === 'string' ? node.attrs.id : undefined,
      message: `Unsupported node type "${node.type}".`,
    });
    return;
  }
  if (Array.isArray(node.content)) {
    for (let i = 0; i < node.content.length; i++) {
      validateNodeTree(node.content[i], `${path}.content[${i}]`, details, depth + 1);
    }
  }
}

const INTEGRITY_BLOCKING_RULE_IDS = new Set([
  'references.integrity',
  'math.grammar',
  'attachments.missing',
  'tables.rectangular',
]);

export function validateSemanticSnapshot(
  topLevelDocumentId: string,
  rawSnapshot: DocumentSnapshot,
  profiles: FormattingProfile[],
  options: { requireStrictExportValidity?: boolean } = {},
): { snapshot: DocumentSnapshot; profile: FormattingProfile } {
  if (topLevelDocumentId !== rawSnapshot.documentId) {
    throw new ApiError(422, 'INVALID_DOCUMENT', 'Top-level documentId must match snapshot.documentId.', {
      details: [
        {
          path: 'snapshot.documentId',
          code: 'DOCUMENT_ID_MISMATCH',
        },
      ],
    });
  }

  const snapshot = migrateSnapshot(rawSnapshot);
  const profile = resolveProfile(profiles, snapshot.profileId, snapshot.profileVersion);
  if (!profile) {
    throw new ApiError(
      422,
      'INVALID_DOCUMENT',
      `Formatting profile "${snapshot.profileId}@${snapshot.profileVersion}" is not installed.`,
      {
        details: [
          {
            path: 'snapshot.profileId',
            code: 'UNKNOWN_PROFILE',
          },
        ],
      },
    );
  }

  const nodeErrors: ApiErrorDetail[] = [];
  if (snapshot.content.type !== 'doc') {
    nodeErrors.push({
      path: 'snapshot.content.type',
      code: 'INVALID_ROOT_NODE',
      message: 'Root content node must have type "doc".',
    });
  } else {
    validateNodeTree(snapshot.content, 'snapshot.content', nodeErrors);
  }

  if (nodeErrors.length > 0) {
    throw new ApiError(422, 'INVALID_DOCUMENT', 'Document contains unsupported node types.', {
      details: nodeErrors,
    });
  }

  const diagnostics = validateSnapshot(snapshot, profile);
  const blockingDiagnostics = diagnostics.filter((d) => {
    if (d.severity !== 'error') return false;
    if (options.requireStrictExportValidity) return true;
    return INTEGRITY_BLOCKING_RULE_IDS.has(d.ruleId);
  });

  if (blockingDiagnostics.length > 0) {
    const details: ApiErrorDetail[] = blockingDiagnostics.map((d) => ({
      code: d.id,
      nodeId: d.target.kind === 'node' ? d.target.nodeId : undefined,
      path:
        d.target.kind === 'title_field'
          ? `snapshot.titlePage.${d.target.fieldKey}`
          : d.target.kind === 'abstract'
            ? `snapshot.abstract.${d.target.field}`
            : d.target.kind === 'source'
              ? `snapshot.sources[${d.target.sourceId}]`
              : 'snapshot.content',
      message: d.message,
    }));

    throw new ApiError(422, 'INVALID_DOCUMENT', blockingDiagnostics[0].message, {
      details,
    });
  }

  return { snapshot, profile };
}
