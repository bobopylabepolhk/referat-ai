import {
  computeDocumentNumbers,
  type DocumentSnapshot,
  type FormattingProfile,
  type PaperType,
} from '@referat-ai/document-model';
import { escapeLatexText } from './escape.ts';

const PAPER_TYPE_LABELS_RU: Record<PaperType, string> = {
  referat: 'РЕФЕРАТ',
  coursework: 'КУРСОВАЯ РАБОТА',
  report: 'ОТЧЕТ',
  thesis: 'ВЫПУСКНАЯ КВАЛИФИКАЦИОННАЯ РАБОТА',
  article: 'НАУЧНАЯ СТАТЬЯ',
};

const PAPER_TYPE_LABELS_EN: Record<PaperType, string> = {
  referat: 'TERM PAPER',
  coursework: 'COURSEWORK',
  report: 'TECHNICAL REPORT',
  thesis: 'THESIS',
  article: 'RESEARCH ARTICLE',
};

export function renderPreamble(
  snapshot: DocumentSnapshot,
  profile: FormattingProfile,
): string {
  const f = profile.formatting;
  const lineSpacingCmd =
    f.lineSpacing === 2.0
      ? '\\doublespacing'
      : f.lineSpacing === 1.0
        ? '\\singlespacing'
        : '\\onehalfspacing';

  const babelLangs =
    snapshot.language === 'en' ? '[russian,english]' : '[english,russian]';

  const fontClassOpt = f.fontSizePt === 14 ? '14pt' : '12pt';
  const docClass = f.fontSizePt === 14 ? 'extreport' : f.documentClass;

  return [
    `\\documentclass[${f.paperSize}paper,${fontClassOpt}]{${docClass}}`,
    '',
    '%%% Язык и кодировка (совместимо с TeX Live pdflatex)',
    '\\usepackage{cmap}',
    '\\usepackage{mathtext}',
    '\\usepackage[T2A]{fontenc}',
    '\\usepackage[utf8]{inputenc}',
    `\\usepackage${babelLangs}{babel}`,
    '',
    '%%% Поля страницы',
    '\\usepackage{geometry}',
    `\\geometry{top=${f.marginsMm.top}mm,bottom=${f.marginsMm.bottom}mm,left=${f.marginsMm.left}mm,right=${f.marginsMm.right}mm}`,
    '',
    '%%% Колонтитулы и интерлиньяж',
    '\\usepackage{fancyhdr}',
    '\\pagestyle{fancy}',
    '\\fancyhf{}',
    '\\cfoot{\\thepage}',
    '\\renewcommand{\\headrulewidth}{0mm}',
    '\\usepackage{setspace}',
    lineSpacingCmd,
    `\\parindent=${f.parIndentCm}cm`,
    `\\setcounter{tocdepth}{${f.tocDepth}}`,
    '',
    '%%% Математика',
    '\\usepackage{amsmath,amsfonts,amssymb,amsthm,mathtools}',
    '\\usepackage{icomma}',
    '',
    '%%% Рисунки и таблицы',
    '\\usepackage{graphicx}',
    '\\usepackage{array,tabularx,booktabs}',
    '\\usepackage{caption}',
    `\\DeclareCaptionLabelFormat{referatfig}{${escapeLatexText(f.figureLabelFormat)} #2}`,
    `\\DeclareCaptionLabelFormat{referattbl}{${escapeLatexText(f.tableLabelFormat)} #2}`,
    `\\DeclareCaptionLabelSeparator{referatsep}{${f.captionSeparator === ' — ' ? '~---~' : escapeLatexText(f.captionSeparator)}}`,
    '\\captionsetup[figure]{labelformat=referatfig}',
    '\\captionsetup[table]{labelformat=referattbl}',
    '\\captionsetup{labelsep=referatsep}',
    '',
    '%%% Оформление заголовков',
    '\\usepackage{titlesec}',
    '\\titleformat{\\section}{\\filcenter\\normalfont\\normalsize\\bfseries}{\\large\\thesection}{0.5em}{\\large}',
    '\\titleformat{\\subsection}{\\filcenter\\normalfont\\normalsize\\bfseries}{\\thesubsection}{0.5em}{}',
    '',
    '%%% Гиперссылки',
    '\\usepackage[rgb]{xcolor}',
    '\\usepackage{hyperref}',
    '\\hypersetup{',
    '  unicode=true,',
    `  pdftitle={${escapeLatexText(snapshot.titlePage.title || 'Документ')}},`,
    `  pdfauthor={${escapeLatexText(snapshot.titlePage.authorName || '')}},`,
    '  colorlinks=true,',
    '  linkcolor=black,',
    '  citecolor=blue,',
    '  urlcolor=blue',
    '}',
  ].join('\n');
}

export function renderTitlePage(snapshot: DocumentSnapshot): string {
  const tp = snapshot.titlePage;
  const typeLabel =
    snapshot.language === 'en'
      ? PAPER_TYPE_LABELS_EN[snapshot.paperType]
      : PAPER_TYPE_LABELS_RU[snapshot.paperType];

  const lines: string[] = [
    '\\begin{titlepage}',
    '\\thispagestyle{empty}',
    '\\begin{center}',
  ];

  if (tp.ministry.trim()) {
    lines.push(`${escapeLatexText(tp.ministry.trim())}\\\\[1ex]`);
  }
  if (tp.university.trim()) {
    lines.push(`${escapeLatexText(tp.university.trim())}\\\\[1ex]`);
  }
  if (tp.institute.trim()) {
    lines.push(`${escapeLatexText(tp.institute.trim())}\\\\[1ex]`);
  }
  if (tp.department.trim()) {
    lines.push(`${escapeLatexText(tp.department.trim())}`);
  }
  lines.push('\\end{center}');

  if (tp.udk.trim()) {
    lines.push(`\\noindent УДК ${escapeLatexText(tp.udk.trim())}`);
  }

  if (tp.includeApprovalBlock) {
    lines.push(
      '\\begin{flushright}',
      'УТВЕРЖДАЮ\\\\',
      '\\underline{\\hspace{5.4cm}}\\\\',
      '«\\underline{\\hspace{0.7cm}}»\\underline{\\hspace{3cm}}20\\hspace{0.6cm}г.',
      '\\end{flushright}',
    );
  }

  lines.push(
    '\\vspace{2.5cm}',
    '\\begin{center}',
    `\\textbf{\\large ${escapeLatexText(typeLabel)}}\\\\[1ex]`,
    `\\textbf{\\textit{«${escapeLatexText(tp.title.trim() || 'Название работы')}»}}`,
    '\\end{center}',
    '\\vspace{3cm}',
  );

  if (tp.directionCode.trim() || tp.directionName.trim()) {
    const dir = [tp.directionCode.trim(), tp.directionName.trim()].filter(Boolean).join('~--- ');
    lines.push(`\\noindent Направление подготовки: ${escapeLatexText(dir)}\\\\[2ex]`);
  }

  lines.push(
    `\\noindent Выполнил студент ${tp.studentGroup.trim() ? `гр. ${escapeLatexText(tp.studentGroup.trim())} ` : ''}\\hfill\\underline{\\hspace{3cm}} ${escapeLatexText(tp.authorName.trim() || 'И.О. Фамилия')}\\\\[2ex]`,
  );

  if (tp.supervisorName.trim() || tp.supervisorTitle.trim()) {
    const sup = [tp.supervisorTitle.trim(), tp.supervisorName.trim()].filter(Boolean).join(' ');
    lines.push(
      `\\noindent Руководитель \\hfill\\underline{\\hspace{3cm}} ${escapeLatexText(sup)}\\\\[2ex]`,
    );
  }

  lines.push(
    '\\vfill',
    '\\begin{center}',
    `${escapeLatexText(tp.city.trim() || 'Санкт-Петербург')}\\\\`,
    `${escapeLatexText(tp.year.trim() || String(new Date().getFullYear()))}`,
    '\\end{center}',
    '\\end{titlepage}',
    '\\newpage',
  );

  return lines.join('\n');
}

export function renderAbstractSection(snapshot: DocumentSnapshot): string {
  if (!snapshot.abstract.enabled) return '';
  const numbers = computeDocumentNumbers(snapshot.content, snapshot.sources);
  const st = numbers.stats;
  const lines: string[] = [
    '\\chapter*{Реферат}',
    '\\addcontentsline{toc}{chapter}{Реферат}',
    '\\begin{center}',
    `Отчет ${st.estimatedPages} с., ${st.figureCount} рис., ${st.tableCount} табл., ${st.sourceCount} источников\\\\[1ex]`,
  ];

  if (snapshot.abstract.keywords.length > 0) {
    const kw = snapshot.abstract.keywords.map((k) => escapeLatexText(k.toUpperCase())).join(', ');
    lines.push(`${kw}`);
  }
  lines.push('\\end{center}');

  if (snapshot.abstract.objectOfStudy.trim()) {
    lines.push(`Объектом исследования является ${escapeLatexText(snapshot.abstract.objectOfStudy.trim())}.`);
  }
  if (snapshot.abstract.goal.trim()) {
    lines.push(`Цель работы~--- ${escapeLatexText(snapshot.abstract.goal.trim())}.`);
  }
  if (snapshot.abstract.summary.trim()) {
    lines.push(escapeLatexText(snapshot.abstract.summary.trim()));
  }
  lines.push('');
  return lines.join('\n');
}
