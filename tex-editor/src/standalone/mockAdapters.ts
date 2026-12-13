import {
  BUILTIN_PROFILES,
  computeAttachmentId,
  type DocumentSnapshot,
} from '@referat-ai/document-model';
import type { IPdfRenderAdapter, IPersistenceAdapter } from '../schemas.ts';

// Minimal valid 1x1 PNG (transparent/blueish pixel) for standalone demo
const DEMO_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEklEQVR42mNk+M9QzwAEjDAGACcMA/4j7y4RAAAAAElFTkSuQmCC';

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export function createDemoPaper(): {
  snapshot: DocumentSnapshot;
  attachments: Map<string, Uint8Array>;
} {
  const pngBytes = base64ToBytes(DEMO_PNG_BASE64);
  const attId = computeAttachmentId(pngBytes);
  const attachments = new Map<string, Uint8Array>([[attId, pngBytes]]);

  const snapshot: DocumentSnapshot = {
    schemaVersion: 2,
    documentId: 'demo-referat-spbstu',
    revision: 1,
    language: 'ru',
    paperType: 'referat',
    profileId: BUILTIN_PROFILES[0].id,
    profileVersion: BUILTIN_PROFILES[0].version,
    titlePage: {
      ministry: 'Министерство науки и высшего образования РФ',
      university: 'Санкт-Петербургский политехнический университет Петра Великого',
      institute: 'Институт компьютерных наук и технологий',
      department: 'Кафедра «Системный анализ и управление»',
      udk: '004.42',
      title: 'Архитектура микрофронтенда для подготовки научных отчетов',
      directionCode: '09.03.01',
      directionName: 'Информатика и вычислительная техника',
      authorName: 'А.С. Смирнов',
      studentGroup: '5130901/20102',
      supervisorName: 'И.В. Петров',
      supervisorTitle: 'к.т.н., доцент',
      city: 'Санкт-Петербург',
      year: '2026',
      includeApprovalBlock: false,
    },
    abstract: {
      enabled: true,
      keywords: ['МИКРОФРОНТЕНД', 'LATEX', 'PROSEMIRROR', 'ГОСТ 7.32'],
      objectOfStudy: 'процесс верстки и валидации студенческих научных работ',
      goal: 'разработка визуального редактора с детерминированным экспортом в LaTeX',
      summary: 'Рассмотрены модель документа, профили форматирования и правила проверки.',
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
          content: [
            {
              type: 'text',
              text: 'Система подготовки студенческих работ объединяет визуальное редактирование и строгую типографику LaTeX ',
            },
            {
              type: 'citation',
              attrs: { id: 'cit-1', sourceIds: ['src-gost'] },
            },
            {
              type: 'text',
              text: '. Архитектурный принцип подробно описан в литературе ',
            },
            {
              type: 'citation',
              attrs: { id: 'cit-2', sourceIds: ['src-tex'] },
            },
            { type: 'text', text: '.' },
          ],
        },
        {
          type: 'heading',
          attrs: { id: 'sec-arch', level: 1, numbered: true },
          content: [{ type: 'text', text: 'Архитектура системы' }],
        },
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'Схема взаимодействия редактора и модуля экспорта показана на ',
            },
            {
              type: 'crossRef',
              attrs: { id: 'ref-fig-1', targetId: 'fig-arch', targetKind: 'figure' },
            },
            { type: 'text', text: '.' },
          ],
        },
        {
          type: 'heading',
          attrs: { id: 'sec-math', level: 2, numbered: true },
          content: [{ type: 'text', text: 'Математическая модель' }],
        },
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'Метрика оценки качества вычисляется согласно выражению:',
            },
          ],
        },
        {
          type: 'displayMath',
          attrs: {
            id: 'eq-quality',
            latex: 'Q = \\frac{1}{N} \\sum_{i=1}^{N} w_i \\cdot r_i',
          },
        },
        {
          type: 'figure',
          attrs: {
            id: 'fig-arch',
            attachmentId: attId,
            caption: 'Структура модулей редактора Referat-AI',
            altText: 'Диаграмма модулей document-model, tex-exporter и Svelte UI',
            widthPercent: 75,
          },
        },
        {
          type: 'heading',
          attrs: { id: 'sec-concl', level: 1, numbered: false },
          content: [{ type: 'text', text: 'Заключение' }],
        },
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'Предложенное решение гарантирует переносимость исходников LaTeX и соответствие профилю.',
            },
          ],
        },
      ],
    },
    sources: [
      {
        id: 'src-gost',
        type: 'standard',
        authors: 'Межгосударственный совет по стандартизации',
        title: 'ГОСТ 7.32-2017. Отчет о научно-исследовательской работе',
        year: '2017',
        city: 'М.',
        publisherOrJournal: 'Стандартинформ',
      },
      {
        id: 'src-tex',
        type: 'book',
        authors: 'Львовский С.М.',
        title: 'Набор и верстка в системе LaTeX',
        year: '2006',
        city: 'М.',
        publisherOrJournal: 'МЦНМО',
        pages: '448',
      },
    ],
    attachments: [
      {
        id: attId,
        mimeType: 'image/png',
        byteLength: pngBytes.byteLength,
        originalFilename: 'architecture.png',
      },
    ],
    acknowledgedWarnings: [],
    updatedAt: new Date().toISOString(),
  };

  return { snapshot, attachments };
}

/**
 * Generates a minimal valid single-page PDF containing the rendered revision summary
 * for standalone development & Playwright testing when no backend PDF worker is running.
 */
export function buildSyntheticPdfBytes(title: string, revision: number): Uint8Array {
  const safeLine = `Referat-AI Print Layout | Revision ${revision} | ${title.replace(/[^\x20-\x7E]/g, '?')}`;
  const streamContent = `BT\n/F1 12 Tf\n50 750 Td\n(${safeLine.replace(/[()\\]/g, '\\$&')}) Tj\nET\n`;

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${streamContent.length} >>\nstream\n${streamContent}endstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj;
  }
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) {
    pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return new TextEncoder().encode(pdf);
}

export function createDemoAdapters(delayMs = 250): {
  persistenceAdapter: IPersistenceAdapter;
  pdfAdapter: IPdfRenderAdapter;
} {
  let latestServerRev = 0;

  return {
    persistenceAdapter: {
      async saveSnapshot(snapshot) {
        await new Promise((r) => setTimeout(r, delayMs));
        latestServerRev = snapshot.revision;
        return {
          serverRevision: latestServerRev,
          savedAt: new Date().toISOString(),
        };
      },
    },
    pdfAdapter: {
      async renderPdf({ snapshot }) {
        await new Promise((r) => setTimeout(r, delayMs));
        return {
          pdfBytes: buildSyntheticPdfBytes(snapshot.titlePage.title || snapshot.documentId, snapshot.revision),
          revision: snapshot.revision,
        };
      },
    },
  };
}
