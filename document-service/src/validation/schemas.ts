import AjvPkg, { type ErrorObject } from 'ajv';
import addFormatsPkg from 'ajv-formats';
import type { DocumentSnapshot } from '@referat-ai/document-model';
import { ApiError, type ApiErrorDetail } from '../errors.ts';

export interface AttachmentUploadInput {
  id: string;
  mimeType: 'image/png' | 'image/jpeg';
  byteLength: number;
  originalFilename: string;
  sha256: string;
  contentBase64: string;
}

export interface SaveRequestPayload {
  documentId: string;
  baseRevision: number | null;
  clientRevision?: number;
  snapshot: DocumentSnapshot;
  attachments: AttachmentUploadInput[];
}

export interface RenderSubmitPayload {
  action: 'submit';
  documentId: string;
  revision: number;
  snapshot: DocumentSnapshot;
  attachments: AttachmentUploadInput[];
}

export interface RenderStatusPayload {
  action: 'status';
  jobId: string;
}

export interface RenderResultPayload {
  action: 'result';
  jobId: string;
}

const SAFE_DOCUMENT_ID_PATTERN = '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$';
const SAFE_JOB_ID_PATTERN = '^[A-Za-z0-9_-]{1,128}$';

const attachmentUploadSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'mimeType', 'byteLength', 'originalFilename', 'sha256', 'contentBase64'],
  properties: {
    id: { type: 'string', minLength: 1, maxLength: 128 },
    mimeType: { type: 'string', enum: ['image/png', 'image/jpeg'] },
    byteLength: { type: 'integer', minimum: 1 },
    originalFilename: { type: 'string', minLength: 1, maxLength: 512 },
    sha256: { type: 'string', pattern: '^[0-9a-fA-F]{64}$' },
    contentBase64: { type: 'string', minLength: 1 },
  },
} as const;

const attachmentManifestSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'mimeType', 'byteLength', 'originalFilename'],
  properties: {
    id: { type: 'string', minLength: 1, maxLength: 128 },
    mimeType: { type: 'string', enum: ['image/png', 'image/jpeg'] },
    byteLength: { type: 'integer', minimum: 1 },
    originalFilename: { type: 'string', minLength: 1, maxLength: 512 },
    width: { type: 'number' },
    height: { type: 'number' },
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

const snapshotSchema = {
  type: 'object',
  additionalProperties: false,
  required: [
    'schemaVersion',
    'documentId',
    'revision',
    'language',
    'paperType',
    'profileId',
    'profileVersion',
    'titlePage',
    'abstract',
    'content',
    'sources',
    'attachments',
    'acknowledgedWarnings',
    'updatedAt',
  ],
  properties: {
    schemaVersion: { type: 'integer', const: 2 },
    documentId: { type: 'string', minLength: 1, maxLength: 128, pattern: SAFE_DOCUMENT_ID_PATTERN },
    revision: { type: 'integer', minimum: 0 },
    language: { type: 'string', enum: ['ru', 'en'] },
    paperType: {
      type: 'string',
      enum: ['referat', 'coursework', 'report', 'thesis', 'article'],
    },
    profileId: { type: 'string', minLength: 1, maxLength: 128 },
    profileVersion: { type: 'string', minLength: 1, maxLength: 64 },
    titlePage: {
      type: 'object',
      additionalProperties: false,
      required: [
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
      ],
      properties: {
        ministry: { type: 'string' },
        university: { type: 'string' },
        institute: { type: 'string' },
        department: { type: 'string' },
        udk: { type: 'string' },
        title: { type: 'string' },
        directionCode: { type: 'string' },
        directionName: { type: 'string' },
        authorName: { type: 'string' },
        studentGroup: { type: 'string' },
        supervisorName: { type: 'string' },
        supervisorTitle: { type: 'string' },
        city: { type: 'string' },
        year: { type: 'string' },
        includeApprovalBlock: { type: 'boolean' },
      },
    },
    abstract: {
      type: 'object',
      additionalProperties: false,
      required: ['enabled', 'keywords', 'objectOfStudy', 'goal', 'summary'],
      properties: {
        enabled: { type: 'boolean' },
        keywords: { type: 'array', items: { type: 'string' } },
        objectOfStudy: { type: 'string' },
        goal: { type: 'string' },
        summary: { type: 'string' },
      },
    },
    content: docNodeSchema,
    sources: { type: 'array', items: sourceRecordSchema },
    attachments: { type: 'array', items: attachmentManifestSchema },
    acknowledgedWarnings: { type: 'array', items: { type: 'string' } },
    updatedAt: { type: 'string', minLength: 1 },
  },
} as const;

const saveRequestSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['documentId', 'baseRevision', 'snapshot', 'attachments'],
  properties: {
    documentId: { type: 'string', minLength: 1, maxLength: 128, pattern: SAFE_DOCUMENT_ID_PATTERN },
    baseRevision: {
      oneOf: [{ type: 'null' }, { type: 'integer', minimum: 0 }],
    },
    clientRevision: { type: 'integer', minimum: 0 },
    snapshot: snapshotSchema,
    attachments: { type: 'array', items: attachmentUploadSchema },
  },
} as const;

const renderSubmitSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['action', 'documentId', 'revision', 'snapshot', 'attachments'],
  properties: {
    action: { type: 'string', const: 'submit' },
    documentId: { type: 'string', minLength: 1, maxLength: 128, pattern: SAFE_DOCUMENT_ID_PATTERN },
    revision: { type: 'integer', minimum: 0 },
    snapshot: snapshotSchema,
    attachments: { type: 'array', items: attachmentUploadSchema },
  },
} as const;

const renderStatusSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['action', 'jobId'],
  properties: {
    action: { type: 'string', const: 'status' },
    jobId: { type: 'string', minLength: 1, maxLength: 128, pattern: SAFE_JOB_ID_PATTERN },
  },
} as const;

const renderResultSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['action', 'jobId'],
  properties: {
    action: { type: 'string', const: 'result' },
    jobId: { type: 'string', minLength: 1, maxLength: 128, pattern: SAFE_JOB_ID_PATTERN },
  },
} as const;

type AjvInstance = AjvPkg.Ajv;

function createAjv(): AjvInstance {
  const mod = AjvPkg as unknown as { Ajv?: new (opts: Record<string, unknown>) => AjvInstance; default?: new (opts: Record<string, unknown>) => AjvInstance };
  const AjvConstructor = mod.Ajv ?? mod.default ?? (AjvPkg as unknown as new (opts: Record<string, unknown>) => AjvInstance);
  const ajv = new AjvConstructor({
    allErrors: true,
    strict: false,
  });
  const fmtMod = addFormatsPkg as unknown as { default?: (instance: AjvInstance) => void };
  const applyFormats = fmtMod.default ?? (addFormatsPkg as unknown as (instance: AjvInstance) => void);
  applyFormats(ajv);
  return ajv;
}

const ajv = createAjv();

const validateSaveFn = ajv.compile<SaveRequestPayload>(saveRequestSchema);
const validateRenderSubmitFn = ajv.compile<RenderSubmitPayload>(renderSubmitSchema);
const validateRenderStatusFn = ajv.compile<RenderStatusPayload>(renderStatusSchema);
const validateRenderResultFn = ajv.compile<RenderResultPayload>(renderResultSchema);

function mapAjvErrors(errors: ErrorObject[] | null | undefined): {
  isDocumentError: boolean;
  details: ApiErrorDetail[];
} {
  const list = errors ?? [];
  let isDocumentError = false;
  const details: ApiErrorDetail[] = list.map((err) => {
    const path = err.instancePath.replace(/^\//, '').replace(/\//g, '.') || 'body';
    if (path.startsWith('snapshot') || path.startsWith('attachments')) {
      isDocumentError = true;
    }
    return {
      path,
      code: 'SCHEMA_VALIDATION_ERROR',
      message: err.message ?? 'Invalid value',
    };
  });
  return { isDocumentError, details };
}

export function assertValidSavePayload(body: unknown): SaveRequestPayload {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'INVALID_REQUEST', 'Request body must be a JSON object.');
  }
  if (!validateSaveFn(body)) {
    const { isDocumentError, details } = mapAjvErrors(validateSaveFn.errors);
    if (isDocumentError) {
      throw new ApiError(422, 'INVALID_DOCUMENT', 'Document snapshot or attachments failed schema validation.', {
        details,
      });
    }
    throw new ApiError(400, 'INVALID_REQUEST', 'Save request failed schema validation.', {
      details,
    });
  }
  if (body.documentId.includes('..') || body.snapshot.documentId.includes('..')) {
    throw new ApiError(400, 'INVALID_REQUEST', 'documentId must not contain "..".');
  }
  return body;
}

export function assertValidRenderSubmitPayload(body: unknown): RenderSubmitPayload {
  if (!validateRenderSubmitFn(body)) {
    const { isDocumentError, details } = mapAjvErrors(validateRenderSubmitFn.errors);
    if (isDocumentError) {
      throw new ApiError(422, 'INVALID_DOCUMENT', 'Render snapshot or attachments failed schema validation.', {
        details,
      });
    }
    throw new ApiError(400, 'INVALID_REQUEST', 'Render submit request failed schema validation.', {
      details,
    });
  }
  if (body.documentId.includes('..') || body.snapshot.documentId.includes('..')) {
    throw new ApiError(400, 'INVALID_REQUEST', 'documentId must not contain "..".');
  }
  return body;
}

export function assertValidRenderStatusPayload(body: unknown): RenderStatusPayload {
  if (!validateRenderStatusFn(body)) {
    const { details } = mapAjvErrors(validateRenderStatusFn.errors);
    throw new ApiError(400, 'INVALID_REQUEST', 'Render status request failed schema validation.', {
      details,
    });
  }
  return body;
}

export function assertValidRenderResultPayload(body: unknown): RenderResultPayload {
  if (!validateRenderResultFn(body)) {
    const { details } = mapAjvErrors(validateRenderResultFn.errors);
    throw new ApiError(400, 'INVALID_REQUEST', 'Render result request failed schema validation.', {
      details,
    });
  }
  return body;
}
