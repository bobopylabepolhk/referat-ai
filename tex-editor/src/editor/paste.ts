export interface IPasteSanitizeResult {
  html: string;
  warnings: string[];
}

const ALLOWED_BLOCK_TAGS = new Set([
  'P',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'UL',
  'OL',
  'LI',
  'TABLE',
  'THEAD',
  'TBODY',
  'TR',
  'TH',
  'TD',
  'BLOCKQUOTE',
]);

const ALLOWED_INLINE_TAGS = new Set(['STRONG', 'B', 'EM', 'I', 'A', 'BR']);

function stripWordConditionals(rawHtml: string): string {
  return rawHtml
    .replace(/<!--\[if[\s\S]*?<!\[endif\]-->/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');
}

/**
 * Sanitizes HTML pasted from Microsoft Word, Google Docs, or browsers:
 * - Preserves supported semantics (paragraphs, headings 1-3, bold, italic, lists, links, simple rectangular tables)
 * - Strips external fonts, mso-* styles, inline margins, classes, spans
 * - Detects unsupported elements (merged cells, embedded images/VML shapes, iframes, custom objects)
 *   and reports clear warnings so nothing disappears silently.
 */
export function sanitizePastedHtml(rawHtml: string): IPasteSanitizeResult {
  const warnings = new Set<string>();
  const cleanedRaw = stripWordConditionals(rawHtml);

  const parser = new DOMParser();
  const doc = parser.parseFromString(cleanedRaw, 'text/html');

  const outDoc = document.implementation.createHTMLDocument('');
  const outRoot = outDoc.body;

  function sanitizeUrl(href: string | null): string | null {
    if (!href) return null;
    const trimmed = href.trim();
    if (/^(https?:|mailto:)/i.test(trimmed)) {
      return trimmed;
    }
    return null;
  }

  function appendCleanedNode(src: Node, targetParent: Node): void {
    if (src.nodeType === Node.TEXT_NODE) {
      const text = src.textContent ?? '';
      if (text) {
        targetParent.appendChild(outDoc.createTextNode(text));
      }
      return;
    }

    if (src.nodeType !== Node.ELEMENT_NODE) {
      return;
    }

    const el = src as Element;
    const tag = el.tagName.toUpperCase();

    // Ignore non-content metadata / style / script tags
    if (
      tag === 'STYLE' ||
      tag === 'SCRIPT' ||
      tag === 'META' ||
      tag === 'LINK' ||
      tag === 'XML' ||
      tag === 'TITLE'
    ) {
      return;
    }

    // Detect Word / browser embedded images, VML shapes, SVGs, iframes
    if (
      tag === 'IMG' ||
      tag === 'SVG' ||
      tag === 'CANVAS' ||
      tag.startsWith('V:') ||
      tag === 'IMAGEDATA'
    ) {
      warnings.add(
        'Вставленный фрагмент содержал встроенные изображения или векторные фигуры; они не поддерживаются при вставке из буфера — загрузите рисунки через кнопку «Рисунок».',
      );
      return;
    }

    if (tag === 'IFRAME' || tag === 'OBJECT' || tag === 'EMBED' || tag === 'VIDEO' || tag === 'AUDIO') {
      warnings.add(
        'Вставленный фрагмент содержал неподдерживаемые медиа-элементы или встраивания (iframe/object/video), которые были удалены.',
      );
      return;
    }

    // Word footnote/comment containers
    const styleAttr = (el.getAttribute('style') ?? '').toLowerCase();
    if (styleAttr.includes('mso-element:comment') || styleAttr.includes('mso-element:footnote')) {
      warnings.add(
        'Обнаружены примечания или сноски Word — их содержимое встроено как обычный текст и требует проверки.',
      );
    }

    // Unwrap SPAN, FONT, DIV, SECTION, ARTICLE, O:P, etc. while preserving children
    if (!ALLOWED_BLOCK_TAGS.has(tag) && !ALLOWED_INLINE_TAGS.has(tag)) {
      for (const child of Array.from(el.childNodes)) {
        appendCleanedNode(child, targetParent);
      }
      return;
    }

    if (tag === 'BR') {
      targetParent.appendChild(outDoc.createElement('br'));
      return;
    }

    if (tag === 'A') {
      const safeHref = sanitizeUrl(el.getAttribute('href'));
      if (!safeHref) {
        for (const child of Array.from(el.childNodes)) {
          appendCleanedNode(child, targetParent);
        }
        return;
      }
      const a = outDoc.createElement('a');
      a.setAttribute('href', safeHref);
      for (const child of Array.from(el.childNodes)) {
        appendCleanedNode(child, a);
      }
      targetParent.appendChild(a);
      return;
    }

    if (tag === 'TABLE') {
      const tableEl = outDoc.createElement('table');
      const rows = Array.from(el.querySelectorAll('tr'));
      if (rows.length === 0) return;

      let maxCols = 0;
      let hasMergedCells = false;
      const normalizedRows: Array<{ cells: Array<{ isHeader: boolean; node: Element }> }> = [];

      for (let rIdx = 0; rIdx < rows.length; rIdx++) {
        const srcCells = Array.from(rows[rIdx].children).filter(
          (c) => c.tagName.toUpperCase() === 'TH' || c.tagName.toUpperCase() === 'TD',
        );
        const rowCells: Array<{ isHeader: boolean; node: Element }> = [];
        for (const c of srcCells) {
          const colspan = Number.parseInt(c.getAttribute('colspan') ?? '1', 10) || 1;
          const rowspan = Number.parseInt(c.getAttribute('rowspan') ?? '1', 10) || 1;
          if (colspan > 1 || rowspan > 1) {
            hasMergedCells = true;
          }
          rowCells.push({
            isHeader: rIdx === 0 || c.tagName.toUpperCase() === 'TH',
            node: c,
          });
        }
        if (rowCells.length > 0) {
          maxCols = Math.max(maxCols, rowCells.length);
          normalizedRows.push({ cells: rowCells });
        }
      }

      if (hasMergedCells) {
        warnings.add(
          'Вставленная таблица содержала объединенные ячейки (colspan/rowspan). В MVP поддерживаются только простые прямоугольные таблицы — объединение снято.',
        );
      }

      const tbody = outDoc.createElement('tbody');
      for (let rIdx = 0; rIdx < normalizedRows.length; rIdx++) {
        const tr = outDoc.createElement('tr');
        const row = normalizedRows[rIdx];
        for (let cIdx = 0; cIdx < maxCols; cIdx++) {
          const srcCell = row.cells[cIdx];
          const cellTag = rIdx === 0 ? 'th' : 'td';
          const cellEl = outDoc.createElement(cellTag);
          if (srcCell) {
            for (const child of Array.from(srcCell.node.childNodes)) {
              appendCleanedNode(child, cellEl);
            }
          }
          tr.appendChild(cellEl);
        }
        tbody.appendChild(tr);
      }
      tableEl.appendChild(tbody);
      targetParent.appendChild(tableEl);
      return;
    }

    // Map H4-H6 down to H3 (max supported heading depth)
    let targetTag = tag.toLowerCase();
    if (tag === 'H4' || tag === 'H5' || tag === 'H6') {
      targetTag = 'h3';
      warnings.add(
        'Заголовки уровней H4–H6 преобразованы в подраздел уровня 3 (максимальная глубина профиля).',
      );
    } else if (tag === 'BLOCKQUOTE') {
      targetTag = 'p';
      warnings.add('Цитата (blockquote) преобразована в обычный абзац.');
    } else if (tag === 'B') {
      targetTag = 'strong';
    } else if (tag === 'I') {
      targetTag = 'em';
    }

    const outEl = outDoc.createElement(targetTag);
    for (const child of Array.from(el.childNodes)) {
      appendCleanedNode(child, outEl);
    }
    targetParent.appendChild(outEl);
  }

  for (const child of Array.from(doc.body.childNodes)) {
    appendCleanedNode(child, outRoot);
  }

  return {
    html: outRoot.innerHTML,
    warnings: Array.from(warnings),
  };
}
