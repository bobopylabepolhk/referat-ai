import { describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import {
  BUILTIN_PROFILES,
  computeAttachmentId,
  migrateSnapshot,
  type FormattingProfile,
} from '@referat-ai/document-model';
import {
  escapeLatexText,
  escapeLatexUrl,
  exportProjectBundle,
  exportToLatex,
  sanitizeLatexLabel,
} from '@referat-ai/tex-exporter';

function getProfile(index = 0): FormattingProfile {
  const p = BUILTIN_PROFILES[index];
  if (!p) throw new Error(`Missing built-in profile at index ${index}`);
  return p;
}

describe('tex-exporter', () => {
  it('escapes text, URLs, and labels safely by LaTeX context', () => {
    expect(escapeLatexText('\\{}$&#_%~^<>')).toBe(
      '\\textbackslash{}\\{\\}\\$\\&\\#\\_\\%%\\textasciitilde{}\\textasciicircum{}\\textless{}\\textgreater{}'.replace(
        '\\%%\\',
        '\\%\\',
      ),
    );
    expect(escapeLatexText('100% & $5_0 \\input{hack}')).toBe(
      '100\\% \\& \\$5\\_0 \\textbackslash{}input\\{hack\\}',
    );
    expect(escapeLatexUrl('  https://example.com/a_b?q=1&x=2#top~%\\{}  ')).toBe(
      'https://example.com/a_b?q=1\\&x=2\\#top\\~\\%\\\\\\{\\}',
    );
    expect(sanitizeLatexLabel('fig:01_тест label!')).toBe('fig:01______label_');
  });

  it('produces standalone main.tex when document has no attachments', () => {
    const profile = getProfile(0);
    const snapshot = migrateSnapshot({
      schemaVersion: 2,
      documentId: 'no-img-doc',
      revision: 4,
      language: 'ru',
      paperType: 'report',
      profileId: profile.id,
      profileVersion: profile.version,
      titlePage: {
        university: 'СПбПУ',
        title: 'Отчет без рисунков',
        authorName: 'А.Б. Ветров',
        city: 'Санкт-Петербург',
        year: '2026',
      },
      content: {
        type: 'doc',
        content: [
          {
            type: 'heading',
            attrs: { id: 'h-1', level: 1, numbered: false },
            content: [{ type: 'text', text: 'Введение' }],
          },
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'Опасный текст \\write18{ls} и ' },
              {
                type: 'text',
                text: 'жирная ссылка',
                marks: [
                  { type: 'bold' },
                  { type: 'italic' },
                  { type: 'link', attrs: { href: 'https://spbstu.ru/?a=1&b=2' } },
                ],
              },
              { type: 'text', text: ' и пустая', marks: [{ type: 'link', attrs: { href: '' } }] },
              { type: 'hardBreak' },
              { type: 'inlineMath', attrs: { id: 'm-1', latex: 'a^2 + b^2 = c^2' } },
              { type: 'footnote', attrs: { id: 'fn-1', text: 'Примечание 100%' } },
            ],
          },
        ],
      },
      sources: [],
      attachments: [],
    });

    const bundle = exportProjectBundle(snapshot, profile, new Map());
    expect(bundle.kind).toBe('tex');
    expect(bundle.filename).toBe('no-img-doc-rev4.tex');
    expect(bundle.tex).toContain('\\documentclass[a4paper,12pt]{report}');
    expect(bundle.tex).toContain('\\onehalfspacing');
    expect(bundle.tex).toContain('\\DeclareCaptionLabelSeparator{referatsep}{~---~}');
    expect(bundle.tex).toContain('\\usepackage[english,russian]{babel}');
    expect(bundle.tex).toContain('\\tableofcontents');
    expect(bundle.tex).toContain('\\addcontentsline{toc}{chapter}{Введение}');
    expect(bundle.tex).toContain('\\textbackslash{}write18\\{ls\\}');
    expect(bundle.tex).toContain('\\href{https://spbstu.ru/?a=1\\&b=2}{\\textit{\\textbf{жирная ссылка}}}');
    expect(bundle.tex).toContain(' и пустая\\\\\n');
    expect(bundle.tex).toContain('$a^2 + b^2 = c^2$');
    expect(bundle.tex).toContain('\\footnote{Примечание 100\\%}');
  });

  it('renders 14pt extreport, English title/line spacing variants, abstract block, lists, tables, crossRefs, and IEEE bibliography', () => {
    const base = getProfile(1);
    const customProfile: FormattingProfile = {
      ...base,
      formatting: {
        ...base.formatting,
        lineSpacing: 2.0,
        captionSeparator: ' - ',
        bibliographyStyle: 'ieee-numeric',
      },
    };

    const manySources = Array.from({ length: 10 }, (_, idx) => ({
      id: `s-${idx + 1}`,
      type: 'article' as const,
      authors: `Author ${idx + 1}`,
      title: `Title & ${idx + 1}`,
      year: '2025',
      publisherOrJournal: 'Journal',
      city: 'Moscow',
      pages: '10-15',
      url: 'https://example.org/p?a=1&b=2',
    }));

    const snapshot = migrateSnapshot({
      schemaVersion: 2,
      documentId: 'en-thesis-doc',
      revision: 9,
      language: 'en',
      paperType: 'thesis',
      profileId: customProfile.id,
      profileVersion: customProfile.version,
      titlePage: {
        ministry: 'Ministry of Science',
        university: 'SPbPU',
        institute: 'ICST',
        department: 'SE',
        udk: '004.4',
        title: 'System Design',
        directionCode: '09.04.04',
        directionName: 'Software Engineering',
        authorName: 'I. Ivanov',
        studentGroup: '5130904',
        supervisorName: 'P. Petrov',
        supervisorTitle: 'PhD',
        city: 'Saint Petersburg',
        year: '2026',
        includeApprovalBlock: true,
      },
      abstract: {
        enabled: true,
        keywords: ['latex', 'ai & nlp'],
        objectOfStudy: 'scientific papers',
        goal: 'automate formatting',
        summary: 'Summary 100% done.',
      },
      content: {
        type: 'doc',
        content: [
          { type: 'heading', attrs: { id: 'h-1', level: 1, numbered: true }, content: [{ type: 'text', text: 'Chapter' }] },
          { type: 'heading', attrs: { id: 'h-2', level: 2, numbered: true }, content: [{ type: 'text', text: 'Section' }] },
          { type: 'heading', attrs: { id: 'h-3', level: 3, numbered: true }, content: [{ type: 'text', text: 'Subsection' }] },
          { type: 'displayMath', attrs: { id: 'eq-1', latex: 'E = mc^2' } },
          {
            type: 'bulletList',
            content: [
              {
                type: 'listItem',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Bullet' }] }],
              },
            ],
          },
          {
            type: 'orderedList',
            content: [
              {
                type: 'listItem',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Ordered' }] }],
              },
            ],
          },
          {
            type: 'table',
            attrs: { id: 'tbl-1', caption: 'Results table' },
            content: [
              {
                type: 'tableRow',
                content: [
                  { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Metric' }] }] },
                  { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Val' }] }] },
                ],
              },
              {
                type: 'tableRow',
                content: [
                  { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Acc' }] }] },
                  { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '99%' }] }] },
                ],
              },
            ],
          },
          {
            type: 'paragraph',
            content: [
              { type: 'crossRef', attrs: { id: 'r-tbl', targetId: 'tbl-1', targetKind: 'table' } },
              { type: 'text', text: ' ' },
              { type: 'crossRef', attrs: { id: 'r-eq', targetId: 'eq-1', targetKind: 'equation' } },
              { type: 'text', text: ' ' },
              { type: 'crossRef', attrs: { id: 'r-h', targetId: 'h-2', targetKind: 'heading' } },
              { type: 'text', text: ' ' },
              { type: 'citation', attrs: { id: 'c-empty', sourceIds: [] } },
              { type: 'citation', attrs: { id: 'c-multi', sourceIds: ['s-1', 's-2'] } },
            ],
          },
        ],
      },
      sources: manySources,
      attachments: [],
    });

    const res = exportToLatex(snapshot, customProfile);
    expect(res.tex).toContain('\\documentclass[a4paper,14pt]{extreport}');
    expect(res.tex).toContain('\\doublespacing');
    expect(res.tex).toContain('\\parindent=1.25cm');
    expect(res.tex).toContain('\\setcounter{tocdepth}{2}');
    expect(res.tex).toContain('\\DeclareCaptionLabelFormat{referatfig}{Рис. #2}');
    expect(res.tex).toContain('\\DeclareCaptionLabelFormat{referattbl}{Таблица #2}');
    expect(res.tex).toContain('pdftitle={System Design}');
    expect(res.tex).toContain('pdfauthor={I. Ivanov}');
    expect(res.tex).toContain('\\usepackage[russian,english]{babel}');
    expect(res.tex).toContain('\\DeclareCaptionLabelSeparator{referatsep}{ - }');
    expect(res.tex).toContain('Ministry of Science\\\\[1ex]');
    expect(res.tex).toContain('SPbPU\\\\[1ex]');
    expect(res.tex).toContain('ICST\\\\[1ex]');
    expect(res.tex).toContain('SE\n\\end{center}');
    expect(res.tex).toContain('Направление подготовки: 09.04.04\\textasciitilde{}--- Software Engineering');
    expect(res.tex).toContain('гр. 5130904');
    expect(res.tex).toContain('Руководитель \\hfill\\underline{\\hspace{3cm}} PhD P. Petrov');
    expect(res.tex).toContain('\\textbf{\\large THESIS}');
    expect(res.tex).toContain('УТВЕРЖДАЮ');
    expect(res.tex).toContain('УДК 004.4');
    expect(res.tex).toContain('Отчет 2 с., 0 рис., 1 табл., 10 источников');
    expect(res.tex).toContain('LATEX, AI \\& NLP');
    expect(res.tex).toContain('Объектом исследования является scientific papers.');
    expect(res.tex).toContain('Цель работы~--- automate formatting.');
    expect(res.tex).toContain('Summary 100\\% done.');
    expect(res.tex).toContain('\\section{Section}');
    expect(res.tex).toContain('\\subsection{Subsection}');
    expect(res.tex).toContain('\\begin{equation}\n\\label{eq:eq-1}\nE = mc^2\n\\end{equation}');
    expect(res.tex).toContain('\\begin{itemize}\n  \\item Bullet\n\\end{itemize}');
    expect(res.tex).toContain('\\begin{enumerate}\n  \\item Ordered\n\\end{enumerate}');
    expect(res.tex).toContain('\\begin{tabular}{|l|l|}');
    expect(res.tex).toContain('\\caption{Results table}');
    expect(res.tex).toContain('\\textbf{Metric} & \\textbf{Val}');
    expect(res.tex).toContain('табл.~\\ref{tbl:tbl-1}');
    expect(res.tex).toContain('(\\ref{eq:eq-1})');
    expect(res.tex).toContain('разд.~\\ref{sec:h-2}');
    expect(res.tex).toContain('[?]');
    expect(res.tex).toContain('\\cite{src:s-1,src:s-2}');
    expect(res.tex).toContain('\\begin{thebibliography}{99}');
    expect(res.tex).toContain('Author 1, “Title \\& 1”, Journal, Moscow, 2025, pp. 10-15');

    const noTitle = exportToLatex(snapshot, customProfile, { includeTitlePage: false });
    expect(noTitle.tex).not.toContain('\\begin{titlepage}');
  });

  it('renders preamble single-spacing, Russian/English paperType labels, optional empty title fields, and fallback blocks', () => {
    const base = getProfile(0);
    const singleProfile: FormattingProfile = {
      ...base,
      formatting: { ...base.formatting, lineSpacing: 1.0, marginsMm: { top: 25, bottom: 25, left: 35, right: 10 } },
      structuralRules: { ...base.structuralRules, requireTitlePage: true },
    };

    for (const [pt, ruLabel, enLabel] of [
      ['referat', 'РЕФЕРАТ', 'TERM PAPER'],
      ['coursework', 'КУРСОВАЯ РАБОТА', 'COURSEWORK'],
      ['report', 'ОТЧЕТ', 'TECHNICAL REPORT'],
      ['article', 'НАУЧНАЯ СТАТЬЯ', 'RESEARCH ARTICLE'],
    ] as const) {
      const sRu = migrateSnapshot({
        schemaVersion: 2,
        documentId: `d-${pt}-ru`,
        revision: 1,
        language: 'ru',
        paperType: pt,
        profileId: singleProfile.id,
        profileVersion: singleProfile.version,
        titlePage: {
          ministry: '   ',
          university: '   ',
          institute: '   ',
          department: '   ',
          udk: '   ',
          title: '   ',
          directionCode: '   ',
          directionName: '   ',
          authorName: '   ',
          studentGroup: '   ',
          supervisorName: '   ',
          supervisorTitle: '   ',
          city: '   ',
          year: '   ',
          includeApprovalBlock: false,
        },
        abstract: { enabled: true, keywords: [], objectOfStudy: '   ', goal: '   ', summary: '   ' },
        content: {
          type: 'doc',
          content: [
            { type: 'heading', attrs: { id: 'h-e', level: 1, numbered: true }, content: [] },
            { type: 'paragraph', content: [] },
            { type: 'figure', attrs: { id: 'f-miss', attachmentId: 'missing-id', caption: '' } },
            { type: 'table', attrs: { id: 't-empty', caption: '' }, content: [] },
          ],
        },
        sources: [{ id: 's-min', type: 'other', authors: '', title: 'Без автора', year: '' }],
        attachments: [],
      });
      const resRu = exportToLatex(sRu, singleProfile);
      expect(resRu.tex).toContain('\\singlespacing');
      expect(resRu.tex).toContain('top=25mm,bottom=25mm,left=35mm,right=10mm');
      expect(resRu.tex).toContain('\\begin{center}\n\\end{center}');
      expect(resRu.tex).not.toContain('УДК ');
      expect(resRu.tex).toContain(`\\textbf{\\large ${ruLabel}}`);
      expect(resRu.tex).toContain('\\textit{«Название работы»}');
      expect(resRu.tex).not.toContain('гр. ');
      expect(resRu.tex).not.toContain('Руководитель ');
      expect(resRu.tex).toContain('\\chapter{Раздел}');
      expect(resRu.tex).toContain('assets/missing-id.png');
      expect(resRu.tex).toContain('\\begin{thebibliography}{9}');
      expect(resRu.tex).toContain('\\bibitem{src:s-min} Без автора.');
      expect(resRu.tex).not.toContain('Объектом исследования');
      expect(resRu.tex).not.toContain('Цель работы');
      expect(resRu.tex).not.toContain('УТВЕРЖДАЮ');
      expect(resRu.tex).not.toContain('Направление подготовки');

      const resEn = exportToLatex({ ...sRu, language: 'en' }, singleProfile);
      expect(resEn.tex).toContain(`\\textbf{\\large ${enLabel}}`);
    }
  });

  it('enforces strictMath option on invalid math and supports non-strict fallback for PDF debug/save', () => {
    const profile = getProfile(0);
    const badSnap = migrateSnapshot({
      schemaVersion: 2,
      documentId: 'bad-math',
      revision: 1,
      language: 'ru',
      paperType: 'referat',
      profileId: profile.id,
      profileVersion: profile.version,
      titlePage: { university: 'СПбПУ', title: 'Формулы', authorName: 'А', city: 'СПб', year: '2026' },
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'inlineMath', attrs: { id: 'm-bad', latex: '\\write18{x}' } }],
          },
          {
            type: 'displayMath',
            attrs: { id: 'd-bad', latex: '\\frac{1}{' },
          },
        ],
      },
      sources: [],
      attachments: [],
    });

    expect(() => exportToLatex(badSnap, profile, { strictMath: true })).toThrow('Invalid inline math formula');
    const nonStrict = exportToLatex(badSnap, profile, { strictMath: false });
    expect(nonStrict.tex).toContain('[Ошибка формулы:');
  });

  it('produces deterministic ZIP bundle with main.tex, assets/, BUILD.md, JPEG extensions & clamps figure widths', () => {
    const profile = getProfile(0);
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const jpgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 4, 5]);
    const pngId = computeAttachmentId(pngBytes);
    const jpgId = computeAttachmentId(jpgBytes);

    const snapshot = migrateSnapshot({
      schemaVersion: 2,
      documentId: 'zip-doc',
      revision: 18,
      language: 'ru',
      paperType: 'referat',
      profileId: profile.id,
      profileVersion: profile.version,
      titlePage: {
        university: 'СПбПУ',
        title: 'Отчет с рисунками',
        authorName: 'А.Б. Ветров',
        city: 'Санкт-Петербург',
        year: '2026',
      },
      content: {
        type: 'doc',
        content: [
          {
            type: 'heading',
            attrs: { id: 'h-1', level: 1, numbered: true },
            content: [{ type: 'text', text: 'Глава' }],
          },
          {
            type: 'figure',
            attrs: { id: 'fig-1', attachmentId: pngId, caption: 'График', widthPercent: 150 },
          },
          {
            type: 'figure',
            attrs: { id: 'fig-2', attachmentId: jpgId, caption: 'Фото', widthPercent: 5 },
          },
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'См. ' },
              { type: 'crossRef', attrs: { id: 'r-1', targetId: 'fig-1', targetKind: 'figure' } },
              { type: 'text', text: ' ' },
              { type: 'citation', attrs: { id: 'c-1', sourceIds: ['src-1'] } },
            ],
          },
        ],
      },
      sources: [
        {
          id: 'src-1',
          type: 'book',
          authors: 'Кнут Д.',
          title: 'Искусство программирования',
          year: '2020',
          city: 'М.',
          publisherOrJournal: 'Вильямс',
          pages: '720',
          url: 'https://knuth.org',
        },
      ],
      attachments: [
        {
          id: pngId,
          mimeType: 'image/png',
          byteLength: pngBytes.byteLength,
          originalFilename: 'user-file-name.png',
        },
        {
          id: jpgId,
          mimeType: 'image/jpeg',
          byteLength: jpgBytes.byteLength,
          originalFilename: 'photo.jpg',
        },
      ],
    });

    // Missing bytes in Map fails loudly instead of generating broken ZIP
    expect(() =>
      exportProjectBundle(snapshot, profile, new Map([[pngId, pngBytes]])),
    ).toThrow(`Missing binary bytes for attachment "${jpgId}"`);

    const bundle = exportProjectBundle(
      snapshot,
      profile,
      new Map([
        [pngId, pngBytes],
        [jpgId, jpgBytes],
      ]),
    );
    expect(bundle.kind).toBe('zip');
    expect(bundle.zipBytes).toBeDefined();
    if (!bundle.zipBytes) {
      throw new Error('Expected ZIP bytes in project bundle');
    }

    const files = unzipSync(bundle.zipBytes);
    expect(Object.keys(files)).toContain('main.tex');
    expect(Object.keys(files)).toContain('BUILD.md');
    expect(files[`assets/${pngId}.png`]).toEqual(pngBytes);
    expect(files[`assets/${jpgId}.jpg`]).toEqual(jpgBytes);

    const texText = strFromU8(files['main.tex']);
    expect(texText).toContain(`\\includegraphics[width=1.00\\textwidth]{assets/${pngId}.png}`);
    expect(texText).toContain(`\\includegraphics[width=0.20\\textwidth]{assets/${jpgId}.jpg}`);
    expect(texText).toContain('рис.~\\ref{fig:fig-1}');
    expect(texText).toContain('\\cite{src:src-1}');
    expect(texText).toContain('--- М., Вильямс, 2020 --- 720 с. --- URL: \\url{https://knuth.org}');

    const buildText = strFromU8(files['BUILD.md']);
    expect(buildText).toContain('TeX Live 2024');
    expect(buildText).toContain('pdflatex');

    const second = exportToLatex(snapshot, profile);
    expect(second.tex).toBe(texText);
  });
});
