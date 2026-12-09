import {
  BUILTIN_PROFILES,
  computeAttachmentId,
  migrateSnapshot,
  sha256Hex,
  type DocumentSnapshot,
} from '@referat-ai/document-model';
import type { AttachmentUploadInput } from '../../src/validation/schemas.ts';

// Minimal valid 1x1 PNG
export function makeSamplePngBytes(saltByte = 0): Uint8Array {
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
    saltByte & 0xff,
  ]);
}

export function makeAttachmentPayload(
  bytes: Uint8Array,
  filename = 'diagram.png',
  mimeType: 'image/png' | 'image/jpeg' = 'image/png',
): AttachmentUploadInput {
  return {
    id: computeAttachmentId(bytes),
    mimeType,
    byteLength: bytes.byteLength,
    originalFilename: filename,
    sha256: sha256Hex(bytes),
    contentBase64: Buffer.from(bytes).toString('base64'),
  };
}

export function makeValidSnapshot(options?: {
  documentId?: string;
  revision?: number;
  withAttachment?: AttachmentUploadInput;
  title?: string;
}): DocumentSnapshot {
  const att = options?.withAttachment;
  return migrateSnapshot({
    schemaVersion: 2,
    documentId: options?.documentId ?? 'doc_test_01',
    revision: options?.revision ?? 1,
    language: 'ru',
    paperType: 'coursework',
    profileId: BUILTIN_PROFILES[0].id,
    profileVersion: BUILTIN_PROFILES[0].version,
    titlePage: {
      ministry: 'Министерство науки и высшего образования РФ',
      university: 'СПбПУ',
      institute: 'ИКНТ',
      department: 'ВШПИ',
      udk: '004.42',
      title: options?.title ?? 'Архитектура контекстных систем',
      directionCode: '09.03.04',
      directionName: 'Программная инженерия',
      authorName: 'И.И. Иванов',
      studentGroup: '5130904/20101',
      supervisorName: 'П.П. Петров',
      supervisorTitle: 'к.т.н., доцент',
      city: 'Санкт-Петербург',
      year: '2026',
      includeApprovalBlock: false,
    },
    abstract: {
      enabled: true,
      keywords: ['ГОСТ 7.32', 'LATEX'],
      objectOfStudy: 'система подготовки научных работ',
      goal: 'разработка сервиса рендеринга',
      summary: 'Краткое содержание работы.',
    },
    content: {
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { id: 'sec-intro', level: 1, numbered: false },
          content: [{ type: 'text', text: 'Введение' }],
        },
        {
          type: 'paragraph',
          attrs: { id: 'p-1' },
          content: [
            { type: 'text', text: 'Текст работы с формулой ' },
            { type: 'inlineMath', attrs: { id: 'm-1', latex: '\\frac{a}{b} + x^2' } },
            { type: 'text', text: ' и ссылкой ' },
            { type: 'citation', attrs: { id: 'cit-1', sourceIds: ['src-gost'] } },
            ...(att
              ? [
                  { type: 'text', text: ', см. ' },
                  {
                    type: 'crossRef',
                    attrs: { id: 'ref-1', targetId: 'fig-1', targetKind: 'figure' },
                  },
                ]
              : []),
          ],
        },
        ...(att
          ? [
              {
                type: 'figure',
                attrs: {
                  id: 'fig-1',
                  attachmentId: att.id,
                  caption: 'Схема архитектуры',
                  alt: 'Схема',
                  widthPercent: 80,
                },
              },
            ]
          : []),
      ],
    },
    sources: [
      {
        id: 'src-gost',
        type: 'standard',
        authors: 'Межгосударственный совет по стандартизации',
        title: 'ГОСТ 7.32-2017',
        year: '2017',
      },
    ],
    attachments: att
      ? [
          {
            id: att.id,
            mimeType: att.mimeType,
            byteLength: att.byteLength,
            originalFilename: att.originalFilename,
          },
        ]
      : [],
    acknowledgedWarnings: [],
    updatedAt: '2026-12-06T12:00:00.000Z',
  });
}
