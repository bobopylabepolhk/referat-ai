import AjvPkg, { type ErrorObject } from 'ajv';
import addFormatsPkg from 'ajv-formats';
import type {
  ClaimEvidence,
  DocumentSnapshot,
  PatchOperation,
} from '@referat-ai/document-model';
import { ApiError, type ApiErrorDetail } from '../errors.ts';

export interface PatchPreviewPayload {
  documentId: string;
  baseRevision: number;
  operations: PatchOperation[];
  evidence?: ClaimEvidence[];
  selectedIndices?: number[];
  glossary?: string[];
  maxDiffRatio?: number;
  userNoteSourceIds?: string[];
  validVerificationIds?: string[];
}

export type PatchApplyPayload = PatchPreviewPayload;

export interface LintPayload {
  documentId?: string;
  revision?: number;
  snapshot?: DocumentSnapshot;
  glossary?: string[];
  targetNodeIds?: string[];
  autofixTypography?: boolean;
  katex?: boolean;
  typograf?: boolean;
  spell?: boolean;
}

export interface SectionPayload {
  documentId: string;
  revision?: number;
  sectionId: string;
  includeNeighbors?: boolean;
}

export interface SnapshotPayload {
  documentId: string;
  revision?: number;
  includeDiagnostics?: boolean;
}

export interface OutlinePayload {
  documentId: string;
  revision?: number;
  includeWordCounts?: boolean;
  includeDiagCounts?: boolean;
}

const SAFE_ID_PATTERN = '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$';

const docNodeSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['type'],
  properties: {
    type: { type: 'string', minLength: 1, maxLength: 64 },
    attrs: { type: 'object', additionalProperties: true },
    content: { type: 'array', items: { type: 'object', additionalProperties: true } },
    marks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['type'],
        properties: {
          type: { type: 'string', minLength: 1 },
          attrs: { type: 'object', additionalProperties: true },
        },
      },
    },
    text: { type: 'string' },
  },
} as const;

const sourceRecordSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'type', 'authors', 'title', 'year'],
  properties: {
    id: { type: 'string', minLength: 1, maxLength: 128 },
    type: { type: 'string', enum: ['book', 'article', 'web', 'standard', 'other'] },
    authors: { type: 'string' },
    title: { type: 'string' },
    year: { type: 'string' },
    publisherOrJournal: { type: 'string' },
    city: { type: 'string' },
    pages: { type: 'string' },
    url: { type: 'string' },
    accessDate: { type: 'string' },
  },
} as const;

const titleFieldKeys = [
  'ministry',
  'university',
  'institute',
  'department',
  'udk',
  'title',
  'directionCode',
  'directionName',
  'authorName',
  'studentGroup',
  'supervisorName',
  'supervisorTitle',
  'city',
  'year',
  'includeApprovalBlock',
] as const;

const patchOperationSchema = {
  oneOf: [
    {
      type: 'object',
      additionalProperties: false,
      required: ['op', 'targetNodeId', 'newNode'],
      properties: {
        op: { const: 'replace_block' },
        targetNodeId: { type: 'string', minLength: 1, maxLength: 128 },
        newNode: docNodeSchema,
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['op', 'afterNodeId', 'newNodes'],
      properties: {
        op: { const: 'insert_after_block' },
        afterNodeId: { type: 'string', minLength: 1, maxLength: 128 },
        newNodes: { type: 'array', minItems: 1, items: docNodeSchema },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['op', 'afterSectionNodeId', 'heading', 'blocks'],
      properties: {
        op: { const: 'insert_section' },
        afterSectionNodeId: {
          oneOf: [{ type: 'null' }, { type: 'string', minLength: 1, maxLength: 128 }],
        },
        heading: {
          type: 'object',
          additionalProperties: false,
          required: ['level', 'numbered', 'text'],
          properties: {
            id: { type: 'string', minLength: 1, maxLength: 128 },
            level: { type: 'integer', enum: [1, 2, 3] },
            numbered: { type: 'boolean' },
            text: { type: 'string', minLength: 1 },
          },
        },
        blocks: { type: 'array', items: docNodeSchema },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['op', 'targetNodeId'],
      properties: {
        op: { const: 'delete_block' },
        targetNodeId: { type: 'string', minLength: 1, maxLength: 128 },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['op', 'headingNodeId'],
      properties: {
        op: { const: 'delete_section' },
        headingNodeId: { type: 'string', minLength: 1, maxLength: 128 },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['op', 'fieldKey', 'value'],
      properties: {
        op: { const: 'update_title_field' },
        fieldKey: { type: 'string', enum: [...titleFieldKeys] },
        value: { oneOf: [{ type: 'string' }, { type: 'boolean' }] },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['op', 'patch'],
      properties: {
        op: { const: 'update_abstract' },
        patch: {
          type: 'object',
          additionalProperties: false,
          properties: {
            enabled: { type: 'boolean' },
            keywords: { type: 'array', items: { type: 'string' } },
            objectOfStudy: { type: 'string' },
            goal: { type: 'string' },
            summary: { type: 'string' },
          },
        },
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['op', 'source'],
      properties: {
        op: { const: 'upsert_source' },
        source: sourceRecordSchema,
      },
    },
    {
      type: 'object',
      additionalProperties: false,
      required: ['op', 'targetNodeId', 'severity', 'message'],
      properties: {
        op: { const: 'add_comment' },
        targetNodeId: { type: 'string', minLength: 1, maxLength: 128 },
        severity: { type: 'string', enum: ['info', 'suggestion', 'warning'] },
        message: { type: 'string', minLength: 1 },
      },
    },
  ],
} as const;

const claimEvidenceSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['targetNodeId', 'sourceId', 'verificationStatus'],
  properties: {
    targetNodeId: { type: 'string', minLength: 1, maxLength: 128 },
    sourceId: { type: 'string', minLength: 1, maxLength: 128 },
    verificationId: { type: 'string', minLength: 1, maxLength: 128 },
    excerptId: { type: 'string', minLength: 1, maxLength: 128 },
    pageNumber: { type: 'integer', minimum: 1 },
    quoteSnippet: { type: 'string' },
    verificationStatus: {
      type: 'string',
      enum: ['verified_exact', 'verified_paraphrase', 'user_finding', 'unverified'],
    },
  },
} as const;

const patchPreviewSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['documentId', 'baseRevision', 'operations'],
  properties: {
    documentId: { type: 'string', minLength: 1, maxLength: 128, pattern: SAFE_ID_PATTERN },
    baseRevision: { type: 'integer', minimum: 1 },
    operations: { type: 'array', minItems: 1, maxItems: 200, items: patchOperationSchema },
    evidence: { type: 'array', items: claimEvidenceSchema },
    selectedIndices: { type: 'array', items: { type: 'integer', minimum: 0 } },
    glossary: { type: 'array', items: { type: 'string' } },
    maxDiffRatio: { type: 'number', minimum: 0.05, maximum: 1.0 },
    userNoteSourceIds: { type: 'array', items: { type: 'string' } },
    validVerificationIds: { type: 'array', items: { type: 'string' } },
  },
} as const;

const lintPayloadSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    documentId: { type: 'string', minLength: 1, maxLength: 128, pattern: SAFE_ID_PATTERN },
    revision: { type: 'integer', minimum: 1 },
    snapshot: { type: 'object', additionalProperties: true },
    glossary: { type: 'array', items: { type: 'string' } },
    targetNodeIds: { type: 'array', items: { type: 'string' } },
    autofixTypography: { type: 'boolean' },
    katex: { type: 'boolean' },
    typograf: { type: 'boolean' },
    spell: { type: 'boolean' },
  },
  oneOf: [{ required: ['documentId'] }, { required: ['snapshot'] }],
} as const;

const sectionPayloadSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['documentId', 'sectionId'],
  properties: {
    documentId: { type: 'string', minLength: 1, maxLength: 128, pattern: SAFE_ID_PATTERN },
    revision: { type: 'integer', minimum: 1 },
    sectionId: { type: 'string', minLength: 1, maxLength: 128 },
    includeNeighbors: { type: 'boolean' },
  },
} as const;

const snapshotPayloadSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['documentId'],
  properties: {
    documentId: { type: 'string', minLength: 1, maxLength: 128, pattern: SAFE_ID_PATTERN },
    revision: { type: 'integer', minimum: 1 },
    includeDiagnostics: { type: 'boolean' },
  },
} as const;

const outlinePayloadSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['documentId'],
  properties: {
    documentId: { type: 'string', minLength: 1, maxLength: 128, pattern: SAFE_ID_PATTERN },
    revision: { type: 'integer', minimum: 1 },
    includeWordCounts: { type: 'boolean' },
    includeDiagCounts: { type: 'boolean' },
  },
} as const;

type AjvInstance = AjvPkg.Ajv;

function createAjv(): AjvInstance {
  const mod = AjvPkg as unknown as {
    Ajv?: new (opts: Record<string, unknown>) => AjvInstance;
    default?: new (opts: Record<string, unknown>) => AjvInstance;
  };
  const AjvConstructor =
    mod.Ajv ??
    mod.default ??
    (AjvPkg as unknown as new (opts: Record<string, unknown>) => AjvInstance);
  const ajv = new AjvConstructor({ allErrors: true, strict: false });
  const fmtMod = addFormatsPkg as unknown as { default?: (instance: AjvInstance) => void };
  const applyFormats =
    fmtMod.default ?? (addFormatsPkg as unknown as (instance: AjvInstance) => void);
  applyFormats(ajv);
  return ajv;
}

const ajv = createAjv();
const validatePatchPreviewFn = ajv.compile<PatchPreviewPayload>(patchPreviewSchema);
const validateLintPayloadFn = ajv.compile<LintPayload>(lintPayloadSchema);
const validateSectionPayloadFn = ajv.compile<SectionPayload>(sectionPayloadSchema);
const validateSnapshotPayloadFn = ajv.compile<SnapshotPayload>(snapshotPayloadSchema);
const validateOutlinePayloadFn = ajv.compile<OutlinePayload>(outlinePayloadSchema);

function toDetails(errors: ErrorObject[] | null | undefined): ApiErrorDetail[] {
  return (errors ?? []).map((err) => ({
    path: err.instancePath.replace(/^\//, '').replace(/\//g, '.') || 'body',
    code: 'SCHEMA_VALIDATION_ERROR',
    message: err.message ?? 'Invalid value',
  }));
}

function assertValidWithDocumentId<T extends { documentId?: string }>(
  validateFn: ((body: unknown) => body is T) & { errors?: ErrorObject[] | null },
  body: unknown,
  label: string,
): T {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'INVALID_REQUEST', 'Request body must be a JSON object.');
  }
  if (!validateFn(body)) {
    throw new ApiError(400, 'INVALID_REQUEST', `${label} request failed schema validation.`, {
      details: toDetails(validateFn.errors),
    });
  }
  if (body.documentId?.includes('..')) {
    throw new ApiError(400, 'INVALID_REQUEST', 'documentId must not contain "..".');
  }
  return body;
}

export function assertValidPatchPayload(body: unknown): PatchPreviewPayload {
  return assertValidWithDocumentId(validatePatchPreviewFn, body, 'Patch');
}

export function assertValidLintPayload(body: unknown): LintPayload {
  return assertValidWithDocumentId(validateLintPayloadFn, body, 'Lint');
}

export function assertValidSectionPayload(body: unknown): SectionPayload {
  return assertValidWithDocumentId(validateSectionPayloadFn, body, 'Section');
}

export function assertValidSnapshotPayload(body: unknown): SnapshotPayload {
  return assertValidWithDocumentId(validateSnapshotPayloadFn, body, 'Snapshot');
}

export function assertValidOutlinePayload(body: unknown): OutlinePayload {
  return assertValidWithDocumentId(validateOutlinePayloadFn, body, 'Outline');
}
