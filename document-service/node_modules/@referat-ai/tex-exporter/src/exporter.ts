import { zipSync, strToU8 } from 'fflate';
import {
  attachmentAssetFilename,
  extractPlainText,
  validateMathExpression,
  type AttachmentManifestItem,
  type DocMark,
  type DocNode,
  type DocumentSnapshot,
  type FormattingProfile,
  type SourceRecord,
} from '@referat-ai/document-model';
import { escapeLatexText, escapeLatexUrl, sanitizeLatexLabel } from './escape.ts';
import { renderAbstractSection, renderPreamble, renderTitlePage } from './preamble.ts';

export interface LatexExportOptions {
  strictMath?: boolean;
  includeTitlePage?: boolean;
}

export interface LatexExportResult {
  tex: string;
  hasAttachments: boolean;
  assetPaths: Map<string, string>;
  revision: number;
}

export interface ProjectBundleResult {
  kind: 'tex' | 'zip';
  filename: string;
  tex: string;
  zipBytes?: Uint8Array;
  buildInstructions: string;
  revision: number;
}

function wrapMarks(renderedText: string, marks?: DocMark[]): string {
  if (!marks || marks.length === 0) return renderedText;
  let out = renderedText;
  for (const mark of marks) {
    if (mark.type === 'bold') {
      out = `\\textbf{${out}}`;
    } else if (mark.type === 'italic') {
      out = `\\textit{${out}}`;
    } else if (mark.type === 'link') {
      const href = typeof mark.attrs?.href === 'string' ? mark.attrs.href : '';
      if (href) {
        out = `\\href{${escapeLatexUrl(href)}}{${out}}`;
      }
    }
  }
  return out;
}

function renderInlineNodes(
  nodes: DocNode[] | undefined,
  ctx: RenderContext,
): string {
  if (!nodes || nodes.length === 0) return '';
  return nodes.map((node) => renderInlineNode(node, ctx)).join('');
}

function renderInlineNode(node: DocNode, ctx: RenderContext): string {
  if (node.type === 'text') {
    const escaped = escapeLatexText(node.text ?? '');
    return wrapMarks(escaped, node.marks);
  }
  if (node.type === 'hardBreak') {
    return '\\\\\n';
  }
  if (node.type === 'inlineMath') {
    const latex = String(node.attrs?.latex ?? '').trim();
    const check = validateMathExpression(latex);
    if (!check.valid) {
      if (ctx.strictMath) {
        throw new Error(`Invalid inline math formula: ${check.error}`);
      }
      return `\\textbf{[Ошибка формулы: ${escapeLatexText(check.error ?? '')}]}`;
    }
    return `$${latex}$`;
  }
  if (node.type === 'footnote') {
    const text = String(node.attrs?.text ?? '').trim();
    return `\\footnote{${escapeLatexText(text)}}`;
  }
  if (node.type === 'crossRef') {
    const targetId = String(node.attrs?.targetId ?? '');
    const targetKind = String(node.attrs?.targetKind ?? 'figure');
    const safeId = sanitizeLatexLabel(targetId);
    if (targetKind === 'figure') {
      return `рис.~\\ref{fig:${safeId}}`;
    }
    if (targetKind === 'table') {
      return `табл.~\\ref{tbl:${safeId}}`;
    }
    if (targetKind === 'equation') {
      return `(\\ref{eq:${safeId}})`;
    }
    return `разд.~\\ref{sec:${safeId}}`;
  }
  if (node.type === 'citation') {
    const sourceIds = Array.isArray(node.attrs?.sourceIds) ? node.attrs.sourceIds : [];
    const keys = sourceIds
      .map((id) => `src:${sanitizeLatexLabel(String(id))}`)
      .filter(Boolean);
    if (keys.length === 0) return '[?]';
    return `\\cite{${keys.join(',')}}`;
  }
  return escapeLatexText(extractPlainText(node));
}

interface RenderContext {
  snapshot: DocumentSnapshot;
  profile: FormattingProfile;
  attachmentMap: Map<string, AttachmentManifestItem>;
  assetPaths: Map<string, string>;
  strictMath: boolean;
}

function renderTable(node: DocNode, ctx: RenderContext): string {
  const id = sanitizeLatexLabel(String(node.attrs?.id ?? 'table'));
  const caption = String(node.attrs?.caption ?? '').trim();
  const rows = node.content ?? [];
  if (rows.length === 0) return '';

  const colCount = Math.max(1, rows[0]?.content?.length ?? 1);
  const colSpec = `|${Array(colCount).fill('l').join('|')}|`;

  const lines: string[] = [
    '\\begin{table}[htbp]',
    '\\centering',
  ];
  if (caption) {
    lines.push(`\\caption{${escapeLatexText(caption)}}`);
  }
  lines.push(`\\label{tbl:${id}}`);
  lines.push(`\\begin{tabular}{${colSpec}}`);
  lines.push('\\hline');

  rows.forEach((row, rIdx) => {
    const cells = row.content ?? [];
    const renderedCells = cells.map((cell) => {
      const cellContent = (cell.content ?? [])
        .map((p) => renderInlineNodes(p.content, ctx))
        .join(' ');
      return rIdx === 0 || cell.type === 'tableHeader'
        ? `\\textbf{${cellContent}}`
        : cellContent;
    });
    lines.push(`${renderedCells.join(' & ')} \\\\ \\hline`);
  });

  lines.push('\\end{tabular}');
  lines.push('\\end{table}');
  return lines.join('\n');
}

function renderFigure(node: DocNode, ctx: RenderContext): string {
  const id = sanitizeLatexLabel(String(node.attrs?.id ?? 'fig'));
  const attachmentId = String(node.attrs?.attachmentId ?? '');
  const caption = String(node.attrs?.caption ?? '').trim();
  const widthPercent = Number(node.attrs?.widthPercent ?? 80);
  const clampedWidth = Math.max(20, Math.min(100, Number.isFinite(widthPercent) ? widthPercent : 80));
  const widthFactor = (clampedWidth / 100).toFixed(2);

  const attachment = ctx.attachmentMap.get(attachmentId);
  const assetRelPath = attachment
    ? `assets/${attachmentAssetFilename(attachment.id, attachment.mimeType)}`
    : `assets/${sanitizeLatexLabel(attachmentId || 'missing')}.png`;

  if (attachment) {
    ctx.assetPaths.set(attachment.id, assetRelPath);
  }

  const lines: string[] = [
    '\\begin{figure}[htbp]',
    '\\centering',
    `\\includegraphics[width=${widthFactor}\\textwidth]{${assetRelPath}}`,
  ];
  if (caption) {
    lines.push(`\\caption{${escapeLatexText(caption)}}`);
  }
  lines.push(`\\label{fig:${id}}`);
  lines.push('\\end{figure}');
  return lines.join('\n');
}

function renderList(node: DocNode, ordered: boolean, ctx: RenderContext): string {
  const env = ordered ? 'enumerate' : 'itemize';
  const items = (node.content ?? []).map((item) => {
    const inner = (item.content ?? [])
      .map((child) => {
        if (child.type === 'paragraph') {
          return renderInlineNodes(child.content, ctx);
        }
        return renderBlockNode(child, ctx);
      })
      .join('\n');
    return `  \\item ${inner}`;
  });
  return [`\\begin{${env}}`, ...items, `\\end{${env}}`].join('\n');
}

function renderBlockNode(node: DocNode, ctx: RenderContext): string {
  switch (node.type) {
    case 'paragraph': {
      const inner = renderInlineNodes(node.content, ctx);
      return inner || '';
    }
    case 'heading': {
      const level = Number(node.attrs?.level ?? 1);
      const numbered = node.attrs?.numbered !== false;
      const id = sanitizeLatexLabel(String(node.attrs?.id ?? 'sec'));
      const title = renderInlineNodes(node.content, ctx) || 'Раздел';
      if (level <= 1) {
        if (!numbered) {
          return [
            '\\newpage',
            `\\chapter*{${title}}`,
            `\\addcontentsline{toc}{chapter}{${title}}`,
            `\\label{sec:${id}}`,
          ].join('\n');
        }
        return ['\\newpage', `\\chapter{${title}}`, `\\label{sec:${id}}`].join('\n');
      }
      if (level === 2) {
        return `\\section{${title}}\n\\label{sec:${id}}`;
      }
      return `\\subsection{${title}}\n\\label{sec:${id}}`;
    }
    case 'bulletList':
      return renderList(node, false, ctx);
    case 'orderedList':
      return renderList(node, true, ctx);
    case 'displayMath': {
      const id = sanitizeLatexLabel(String(node.attrs?.id ?? 'eq'));
      const latex = String(node.attrs?.latex ?? '').trim();
      const check = validateMathExpression(latex);
      if (!check.valid) {
        if (ctx.strictMath) {
          throw new Error(`Invalid display math formula: ${check.error}`);
        }
        return `\\begin{center}\\textbf{[Ошибка формулы: ${escapeLatexText(check.error ?? '')}]}\\end{center}`;
      }
      return [
        '\\begin{equation}',
        `\\label{eq:${id}}`,
        latex,
        '\\end{equation}',
      ].join('\n');
    }
    case 'figure':
      return renderFigure(node, ctx);
    case 'table':
      return renderTable(node, ctx);
    default:
      return '';
  }
}

function formatBibliographyEntry(src: SourceRecord, style: 'gost-numeric' | 'ieee-numeric'): string {
  const key = `src:${sanitizeLatexLabel(src.id)}`;
  const authors = escapeLatexText(src.authors.trim());
  const title = escapeLatexText(src.title.trim());
  const pub = src.publisherOrJournal?.trim() ? escapeLatexText(src.publisherOrJournal.trim()) : '';
  const city = src.city?.trim() ? escapeLatexText(src.city.trim()) : '';
  const year = src.year.trim() ? escapeLatexText(src.year.trim()) : '';
  const pages = src.pages?.trim() ? escapeLatexText(src.pages.trim()) : '';
  const url = src.url?.trim() ? `\\url{${escapeLatexUrl(src.url.trim())}}` : '';

  if (style === 'ieee-numeric') {
    const parts = [authors, `“${title}”`, pub, city, year, pages ? `pp. ${pages}` : '', url].filter(Boolean);
    return `\\bibitem{${key}} ${parts.join(', ')}.`;
  }

  // GOST R 7.0.100-2018 simplified format
  const parts: string[] = [];
  if (authors) parts.push(authors);
  parts.push(title);
  const pubParts = [city, pub, year].filter(Boolean).join(', ');
  if (pubParts) parts.push(`--- ${pubParts}`);
  if (pages) parts.push(`--- ${pages} с.`);
  if (url) parts.push(`--- URL: ${url}`);
  return `\\bibitem{${key}} ${parts.join(' ')}.`;
}

export function exportToLatex(
  snapshot: DocumentSnapshot,
  profile: FormattingProfile,
  options: LatexExportOptions = {},
): LatexExportResult {
  const attachmentMap = new Map<string, AttachmentManifestItem>();
  for (const att of snapshot.attachments) {
    attachmentMap.set(att.id, att);
  }

  const ctx: RenderContext = {
    snapshot,
    profile,
    attachmentMap,
    assetPaths: new Map<string, string>(),
    strictMath: options.strictMath ?? true,
  };

  const parts: string[] = [
    renderPreamble(snapshot, profile),
    '',
    '\\begin{document}',
    '',
  ];

  if (options.includeTitlePage !== false && profile.structuralRules.requireTitlePage) {
    parts.push(renderTitlePage(snapshot), '');
  }

  const abstractTex = renderAbstractSection(snapshot);
  if (abstractTex) {
    parts.push(abstractTex, '');
  }

  parts.push('\\tableofcontents', '');

  const blocks = snapshot.content.content ?? [];
  for (const block of blocks) {
    const rendered = renderBlockNode(block, ctx);
    if (rendered) {
      parts.push(rendered, '');
    }
  }

  if (snapshot.sources.length > 0) {
    parts.push(
      '\\newpage',
      `\\begin{thebibliography}{${snapshot.sources.length >= 10 ? 99 : 9}}`,
      '\\addcontentsline{toc}{chapter}{Список использованных источников}',
    );
    for (const src of snapshot.sources) {
      parts.push(formatBibliographyEntry(src, profile.formatting.bibliographyStyle));
    }
    parts.push('\\end{thebibliography}', '');
  }

  parts.push('\\end{document}', '');

  return {
    tex: parts.join('\n'),
    hasAttachments: ctx.assetPaths.size > 0 || snapshot.attachments.length > 0,
    assetPaths: ctx.assetPaths,
    revision: snapshot.revision,
  };
}

export function buildInstructionsText(
  snapshot: DocumentSnapshot,
  profile: FormattingProfile,
): string {
  return [
    `# Сборка LaTeX-проекта (${snapshot.titlePage.title || snapshot.documentId})`,
    '',
    `- Профиль: ${profile.name} (v${profile.version})`,
    `- Ревизия снимка: ${snapshot.revision}`,
    `- Целевая среда TeX: ${profile.texEnvironment.distribution}`,
    `- Движок: ${profile.texEnvironment.engine}`,
    '',
    '## Команда сборки',
    '',
    '```bash',
    profile.texEnvironment.buildCommand,
    '```',
    '',
    'Повторный запуск `pdflatex` необходим для корректного построения оглавления (`\\tableofcontents`) и перекрестных ссылок (`\\ref`, `\\cite`).',
    '',
  ].join('\n');
}

export function exportProjectBundle(
  snapshot: DocumentSnapshot,
  profile: FormattingProfile,
  attachmentBytesMap: Map<string, Uint8Array>,
  options: LatexExportOptions = {},
): ProjectBundleResult {
  const latexResult = exportToLatex(snapshot, profile, options);
  const buildInstructions = buildInstructionsText(snapshot, profile);
  const baseName = sanitizeLatexLabel(snapshot.documentId || 'paper');

  if (!latexResult.hasAttachments) {
    return {
      kind: 'tex',
      filename: `${baseName}-rev${snapshot.revision}.tex`,
      tex: latexResult.tex,
      buildInstructions,
      revision: snapshot.revision,
    };
  }

  const zipEntries: Record<string, Uint8Array> = {
    'main.tex': strToU8(latexResult.tex),
    'BUILD.md': strToU8(buildInstructions),
  };

  for (const att of snapshot.attachments) {
    const relPath =
      latexResult.assetPaths.get(att.id) ??
      `assets/${attachmentAssetFilename(att.id, att.mimeType)}`;
    const bytes = attachmentBytesMap.get(att.id);
    if (!bytes) {
      throw new Error(`Missing binary bytes for attachment "${att.id}" (${att.originalFilename}).`);
    }
    zipEntries[relPath] = bytes;
  }

  const zipBytes = zipSync(zipEntries, { level: 6 });

  return {
    kind: 'zip',
    filename: `${baseName}-rev${snapshot.revision}.zip`,
    tex: latexResult.tex,
    zipBytes,
    buildInstructions,
    revision: snapshot.revision,
  };
}
