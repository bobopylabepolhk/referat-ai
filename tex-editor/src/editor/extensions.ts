import { Node, mergeAttributes } from '@tiptap/core';
import Bold from '@tiptap/extension-bold';
import BulletList from '@tiptap/extension-bullet-list';
import Document from '@tiptap/extension-document';
import Heading from '@tiptap/extension-heading';
import History from '@tiptap/extension-history';
import Italic from '@tiptap/extension-italic';
import Link from '@tiptap/extension-link';
import ListItem from '@tiptap/extension-list-item';
import OrderedList from '@tiptap/extension-ordered-list';
import Paragraph from '@tiptap/extension-paragraph';
import Table from '@tiptap/extension-table';
import TableCell from '@tiptap/extension-table-cell';
import TableHeader from '@tiptap/extension-table-header';
import TableRow from '@tiptap/extension-table-row';
import Text from '@tiptap/extension-text';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { PAGE_SIZES, PaginationPlus } from 'tiptap-pagination-plus';
import katex from 'katex';
import {
  IDENTIFIABLE_NODE_TYPES,
  TOP_LEVEL_IDENTIFIABLE_BLOCK_TYPES,
  generateStableId,
  validateMathExpression,
  type DocumentNumbers,
  type SourceRecord,
} from '@referat-ai/document-model';

const PX_PER_MM = 3.7795275591;

export function mmToPx(mm: number): number {
  return Math.round(mm * PX_PER_MM);
}

export interface IEditorRuntimeCallbacks {
  getNumbers: () => DocumentNumbers;
  getSources: () => SourceRecord[];
  getAttachmentUrl: (attachmentId: string) => string | undefined;
  getFigurePrefix: () => string;
  getTablePrefix: () => string;
  getPageConfig: () => {
    paperSize: 'a4' | 'letter';
    marginsMm: { top: number; bottom: number; left: number; right: number };
  };
  onEditNode: (nodeType: string, nodeId: string, attrs: Record<string, unknown>) => void;
  onPasteWarnings: (warnings: string[]) => void;
}

function withStableIdAttribute<TOptions, TStorage>(baseNode: Node<TOptions, TStorage>) {
  return baseNode.extend({
    addAttributes() {
      return {
        ...this.parent?.(),
        id: {
          default: null,
          parseHTML: (el) => el.getAttribute('data-node-id'),
          renderHTML: (attrs) => (attrs.id ? { 'data-node-id': attrs.id } : {}),
        },
      };
    },
  });
}

/**
 * Ensures every newly inserted, split, or pasted identifiable node receives a unique stable ID.
 * Top-level blocks (paragraph, bulletList, orderedList) receive IDs only when direct children of doc;
 * nested paragraphs/lists inside tables or list items have any stale IDs cleared.
 */
function createStableIdPlugin() {
  return new Plugin({
    key: new PluginKey('referatStableIds'),
    appendTransaction(transactions, _oldState, newState) {
      if (!transactions.some((tr) => tr.docChanged)) return null;
      const seen = new Set<string>();
      const updates: Array<{ pos: number; attrs: Record<string, unknown> }> = [];

      newState.doc.descendants((node, pos, parent) => {
        const typeName = node.type.name;
        const isTopLevelBlock = TOP_LEVEL_IDENTIFIABLE_BLOCK_TYPES.has(typeName);
        const requiresId =
          IDENTIFIABLE_NODE_TYPES.has(typeName) || (parent === newState.doc && isTopLevelBlock);

        if (requiresId) {
          const currentId = typeof node.attrs.id === 'string' ? node.attrs.id.trim() : '';
          if (!currentId || seen.has(currentId)) {
            const freshId = generateStableId(typeName);
            seen.add(freshId);
            updates.push({
              pos,
              attrs: { ...node.attrs, id: freshId },
            });
          } else {
            seen.add(currentId);
          }
          return;
        }

        if (isTopLevelBlock && node.attrs.id !== null && node.attrs.id !== undefined) {
          updates.push({
            pos,
            attrs: { ...node.attrs, id: null },
          });
        }
      });

      if (updates.length === 0) return null;
      const tr = newState.tr;
      for (const u of updates) {
        tr.setNodeMarkup(u.pos, undefined, u.attrs);
      }
      tr.setMeta('addToHistory', false);
      return tr;
    },
  });
}

export function createStructuredHeading(callbacks: IEditorRuntimeCallbacks) {
  return Heading.extend({
    addAttributes() {
      return {
        ...this.parent?.(),
        id: {
          default: null,
          parseHTML: (el) => el.getAttribute('data-node-id'),
          renderHTML: (attrs) => (attrs.id ? { 'data-node-id': attrs.id } : {}),
        },
        numbered: {
          default: true,
          parseHTML: (el) => el.getAttribute('data-numbered') !== 'false',
          renderHTML: (attrs) => ({ 'data-numbered': String(attrs.numbered !== false) }),
        },
      };
    },
    addProseMirrorPlugins() {
      return [createStableIdPlugin()];
    },
    addNodeView() {
      return ({ node }) => {
        const dom = document.createElement(`h${Math.min(3, Math.max(1, Number(node.attrs.level ?? 1)))}`);
        dom.className = 'referat-heading';
        if (node.attrs.id) dom.setAttribute('data-node-id', String(node.attrs.id));

        const numSpan = document.createElement('span');
        numSpan.className = 'referat-heading-number';
        numSpan.contentEditable = 'false';

        const contentDOM = document.createElement('span');
        contentDOM.className = 'referat-heading-text';

        const syncNum = (n: typeof node) => {
          const num = callbacks.getNumbers().headings.get(String(n.attrs.id ?? ''));
          numSpan.textContent = num ? `${num} ` : '';
          dom.setAttribute('data-level', String(n.attrs.level ?? 1));
          if (n.attrs.id) dom.setAttribute('data-node-id', String(n.attrs.id));
        };
        syncNum(node);

        dom.append(numSpan, contentDOM);
        return {
          dom,
          contentDOM,
          update(updatedNode) {
            if (updatedNode.type.name !== 'heading') return false;
            if (updatedNode.attrs.level !== node.attrs.level) return false;
            syncNum(updatedNode);
            return true;
          },
        };
      };
    },
  }).configure({ levels: [1, 2, 3] });
}

export function createFigureExtension(callbacks: IEditorRuntimeCallbacks) {
  return Node.create({
    name: 'figure',
    group: 'block',
    atom: true,
    selectable: true,
    draggable: true,
    addAttributes() {
      return {
        id: { default: null },
        attachmentId: { default: '' },
        caption: { default: '' },
        altText: { default: '' },
        widthPercent: { default: 80 },
      };
    },
    parseHTML() {
      return [{ tag: 'figure[data-figure-id]' }];
    },
    renderHTML({ HTMLAttributes }) {
      return ['figure', mergeAttributes(HTMLAttributes, { 'data-node-id': HTMLAttributes.id })];
    },
    addNodeView() {
      return ({ node }) => {
        const figure = document.createElement('figure');
        figure.className = 'referat-figure';
        figure.contentEditable = 'false';

        const imgWrap = document.createElement('div');
        imgWrap.className = 'referat-figure-media';

        const img = document.createElement('img');
        const missing = document.createElement('div');
        missing.className = 'referat-figure-missing';
        missing.textContent = 'Изображение не загружено';

        const captionEl = document.createElement('figcaption');
        captionEl.className = 'referat-figure-caption';

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'referat-node-edit-btn';
        editBtn.textContent = 'Настроить рисунок';

        let currentNode = node;
        const openFigureEditor = (e: Event) => {
          e.preventDefault();
          e.stopPropagation();
          callbacks.onEditNode('figure', String(currentNode.attrs.id ?? ''), {
            ...currentNode.attrs,
          });
        };
        editBtn.addEventListener('click', openFigureEditor);
        img.style.cursor = 'pointer';
        img.title = 'Нажмите, чтобы изменить рисунок или заменить файл';
        img.addEventListener('click', openFigureEditor);

        const render = (n: typeof node) => {
          currentNode = n;
          const id = String(n.attrs.id ?? '');
          figure.setAttribute('data-node-id', id);
          const attId = String(n.attrs.attachmentId ?? '');
          const url = callbacks.getAttachmentUrl(attId);
          const width = Number(n.attrs.widthPercent ?? 80);

          const cap = String(n.attrs.caption ?? '').trim();
          imgWrap.innerHTML = '';
          if (url) {
            img.src = url;
            img.alt = cap;
            img.style.width = `${width}%`;
            imgWrap.appendChild(img);
          } else {
            imgWrap.appendChild(missing);
          }

          const num = callbacks.getNumbers().figures.get(id);
          const prefix = callbacks.getFigurePrefix();
          captionEl.textContent = `${prefix} ${num ?? '?'} — ${cap || '(без подписи)'}`;
        };

        render(node);
        figure.append(imgWrap, captionEl, editBtn);

        return {
          dom: figure,
          update(updated) {
            if (updated.type.name !== 'figure') return false;
            render(updated);
            return true;
          },
        };
      };
    },
  });
}

export function createStructuredTableExtension(callbacks: IEditorRuntimeCallbacks) {
  return Table.extend({
    addAttributes() {
      return {
        ...this.parent?.(),
        id: {
          default: null,
          parseHTML: (el) => el.getAttribute('data-node-id'),
          renderHTML: (attrs) => (attrs.id ? { 'data-node-id': attrs.id } : {}),
        },
        caption: {
          default: '',
          parseHTML: (el) => el.getAttribute('data-caption') ?? '',
          renderHTML: (attrs) => ({ 'data-caption': String(attrs.caption ?? '') }),
        },
      };
    },
    addNodeView() {
      return ({ node }) => {
        const wrapper = document.createElement('div');
        wrapper.className = 'referat-table-wrapper';

        const header = document.createElement('div');
        header.className = 'referat-table-caption-bar';
        header.contentEditable = 'false';

        const capLabel = document.createElement('span');
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'referat-node-edit-btn';
        editBtn.textContent = 'Подпись';

        let currentNode = node;
        editBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          callbacks.onEditNode('table', String(currentNode.attrs.id ?? ''), {
            ...currentNode.attrs,
          });
        });

        header.append(capLabel, editBtn);

        const table = document.createElement('table');
        const tbody = document.createElement('tbody');
        table.appendChild(tbody);

        const sync = (n: typeof node) => {
          currentNode = n;
          const id = String(n.attrs.id ?? '');
          wrapper.setAttribute('data-node-id', id);
          const num = callbacks.getNumbers().tables.get(id);
          const prefix = callbacks.getTablePrefix();
          const cap = String(n.attrs.caption ?? '').trim();
          capLabel.textContent = `${prefix} ${num ?? '?'} — ${cap || '(без подписи)'}`;
        };
        sync(node);

        wrapper.append(header, table);
        return {
          dom: wrapper,
          contentDOM: tbody,
          update(updated) {
            if (updated.type.name !== 'table') return false;
            sync(updated);
            return true;
          },
        };
      };
    },
  }).configure({
    resizable: false,
    allowTableNodeSelection: true,
  });
}

function renderKatexSafe(target: HTMLElement, latex: string, displayMode: boolean): void {
  const check = validateMathExpression(latex);
  if (!check.valid) {
    target.classList.add('referat-math-invalid');
    target.textContent = `[Ошибка формулы: ${check.error ?? 'некорректный синтаксис'}]`;
    return;
  }
  target.classList.remove('referat-math-invalid');
  try {
    katex.render(latex, target, {
      displayMode,
      throwOnError: true,
      strict: 'ignore',
    });
  } catch (err) {
    target.classList.add('referat-math-invalid');
    target.textContent = `[Ошибка KaTeX: ${err instanceof Error ? err.message : String(err)}]`;
  }
}

export function createInlineMathExtension(callbacks: IEditorRuntimeCallbacks) {
  return Node.create({
    name: 'inlineMath',
    group: 'inline',
    inline: true,
    atom: true,
    selectable: true,
    addAttributes() {
      return {
        id: { default: null },
        latex: { default: 'x^2' },
      };
    },
    parseHTML() {
      return [{ tag: 'span[data-inline-math]' }];
    },
    renderHTML({ HTMLAttributes }) {
      return ['span', mergeAttributes(HTMLAttributes, { 'data-inline-math': 'true' })];
    },
    addNodeView() {
      return ({ node }) => {
        const span = document.createElement('span');
        span.className = 'referat-inline-math';
        span.contentEditable = 'false';
        span.tabIndex = 0;
        span.setAttribute('role', 'button');
        span.setAttribute('aria-label', 'Редактировать строчную формулу');

        let currentNode = node;
        const sync = (n: typeof node) => {
          currentNode = n;
          span.setAttribute('data-node-id', String(n.attrs.id ?? ''));
          renderKatexSafe(span, String(n.attrs.latex ?? ''), false);
        };
        sync(node);

        span.addEventListener('click', (e) => {
          e.preventDefault();
          callbacks.onEditNode('inlineMath', String(currentNode.attrs.id ?? ''), {
            ...currentNode.attrs,
          });
        });

        return {
          dom: span,
          update(updated) {
            if (updated.type.name !== 'inlineMath') return false;
            sync(updated);
            return true;
          },
        };
      };
    },
  });
}

export function createDisplayMathExtension(callbacks: IEditorRuntimeCallbacks) {
  return Node.create({
    name: 'displayMath',
    group: 'block',
    atom: true,
    selectable: true,
    addAttributes() {
      return {
        id: { default: null },
        latex: { default: 'E = mc^2' },
      };
    },
    parseHTML() {
      return [{ tag: 'div[data-display-math]' }];
    },
    renderHTML({ HTMLAttributes }) {
      return ['div', mergeAttributes(HTMLAttributes, { 'data-display-math': 'true' })];
    },
    addNodeView() {
      return ({ node }) => {
        const container = document.createElement('div');
        container.className = 'referat-display-math';
        container.contentEditable = 'false';
        container.tabIndex = 0;
        container.setAttribute('role', 'button');
        container.setAttribute('aria-label', 'Редактировать выключную формулу');

        const formulaEl = document.createElement('div');
        formulaEl.className = 'referat-display-math-body';

        const numEl = document.createElement('span');
        numEl.className = 'referat-display-math-num';

        let currentNode = node;
        const sync = (n: typeof node) => {
          currentNode = n;
          const id = String(n.attrs.id ?? '');
          container.setAttribute('data-node-id', id);
          renderKatexSafe(formulaEl, String(n.attrs.latex ?? ''), true);
          const num = callbacks.getNumbers().equations.get(id);
          numEl.textContent = num ? `(${num})` : '';
        };
        sync(node);

        container.append(formulaEl, numEl);
        container.addEventListener('click', (e) => {
          e.preventDefault();
          callbacks.onEditNode('displayMath', String(currentNode.attrs.id ?? ''), {
            ...currentNode.attrs,
          });
        });

        return {
          dom: container,
          update(updated) {
            if (updated.type.name !== 'displayMath') return false;
            sync(updated);
            return true;
          },
        };
      };
    },
  });
}

export function createCrossRefExtension(callbacks: IEditorRuntimeCallbacks) {
  return Node.create({
    name: 'crossRef',
    group: 'inline',
    inline: true,
    atom: true,
    selectable: true,
    addAttributes() {
      return {
        id: { default: null },
        targetId: { default: '' },
        targetKind: { default: 'figure' },
      };
    },
    parseHTML() {
      return [{ tag: 'span[data-cross-ref]' }];
    },
    renderHTML({ HTMLAttributes }) {
      return ['span', mergeAttributes(HTMLAttributes, { 'data-cross-ref': 'true' })];
    },
    addNodeView() {
      return ({ node }) => {
        const chip = document.createElement('span');
        chip.className = 'referat-crossref-chip';
        chip.contentEditable = 'false';

        const render = (n: typeof node) => {
          chip.setAttribute('data-node-id', String(n.attrs.id ?? ''));
          const targetId = String(n.attrs.targetId ?? '');
          const kind = String(n.attrs.targetKind ?? 'figure');
          const nums = callbacks.getNumbers();
          let label = '';
          let broken = false;

          if (kind === 'figure') {
            const num = nums.figures.get(targetId);
            if (num !== undefined) label = `рис. ${num}`;
            else broken = true;
          } else if (kind === 'table') {
            const num = nums.tables.get(targetId);
            if (num !== undefined) label = `табл. ${num}`;
            else broken = true;
          } else if (kind === 'equation') {
            const num = nums.equations.get(targetId);
            if (num !== undefined) label = `(${num})`;
            else broken = true;
          } else {
            const num = nums.headings.get(targetId);
            if (num !== undefined) label = `разд. ${num || '—'}`;
            else broken = true;
          }

          chip.classList.toggle('referat-chip-broken', broken);
          chip.textContent = broken ? `[битая ссылка: ${kind}]` : label;
        };
        render(node);

        return {
          dom: chip,
          update(updated) {
            if (updated.type.name !== 'crossRef') return false;
            render(updated);
            return true;
          },
        };
      };
    },
  });
}

export function createCitationExtension(callbacks: IEditorRuntimeCallbacks) {
  return Node.create({
    name: 'citation',
    group: 'inline',
    inline: true,
    atom: true,
    selectable: true,
    addAttributes() {
      return {
        id: { default: null },
        sourceIds: { default: [] },
      };
    },
    parseHTML() {
      return [{ tag: 'span[data-citation]' }];
    },
    renderHTML({ HTMLAttributes }) {
      return ['span', mergeAttributes(HTMLAttributes, { 'data-citation': 'true' })];
    },
    addNodeView() {
      return ({ node }) => {
        const chip = document.createElement('span');
        chip.className = 'referat-citation-chip';
        chip.contentEditable = 'false';

        const render = (n: typeof node) => {
          chip.setAttribute('data-node-id', String(n.attrs.id ?? ''));
          const ids = Array.isArray(n.attrs.sourceIds) ? n.attrs.sourceIds : [];
          const nums = callbacks.getNumbers().sources;
          let broken = ids.length === 0;
          const labels = ids.map((sid) => {
            const idx = nums.get(String(sid));
            if (idx === undefined) {
              broken = true;
              return '?';
            }
            return String(idx);
          });
          chip.classList.toggle('referat-chip-broken', broken);
          chip.textContent = broken ? `[${labels.join(', ') || '?'} — источник удален]` : `[${labels.join(', ')}]`;
        };
        render(node);

        return {
          dom: chip,
          update(updated) {
            if (updated.type.name !== 'citation') return false;
            render(updated);
            return true;
          },
        };
      };
    },
  });
}

export function createFootnoteExtension(callbacks: IEditorRuntimeCallbacks) {
  return Node.create({
    name: 'footnote',
    group: 'inline',
    inline: true,
    atom: true,
    selectable: true,
    addAttributes() {
      return {
        id: { default: null },
        text: { default: '' },
      };
    },
    parseHTML() {
      return [{ tag: 'sup[data-footnote]' }];
    },
    renderHTML({ HTMLAttributes }) {
      return ['sup', mergeAttributes(HTMLAttributes, { 'data-footnote': 'true' })];
    },
    addNodeView() {
      return ({ node }) => {
        const sup = document.createElement('sup');
        sup.className = 'referat-footnote-chip';
        sup.contentEditable = 'false';
        sup.tabIndex = 0;
        sup.setAttribute('role', 'button');
        sup.setAttribute('aria-label', 'Редактировать сноску');

        let currentNode = node;
        const render = (n: typeof node) => {
          currentNode = n;
          sup.setAttribute('data-node-id', String(n.attrs.id ?? ''));
          const preview = String(n.attrs.text ?? '').slice(0, 24);
          sup.title = String(n.attrs.text ?? '');
          sup.textContent = `[сноска${preview ? `: ${preview}` : ''}]`;
        };
        render(node);

        sup.addEventListener('click', (e) => {
          e.preventDefault();
          callbacks.onEditNode('footnote', String(currentNode.attrs.id ?? ''), {
            ...currentNode.attrs,
          });
        });

        return {
          dom: sup,
          update(updated) {
            if (updated.type.name !== 'footnote') return false;
            render(updated);
            return true;
          },
        };
      };
    },
  });
}

export function createEditorExtensions(callbacks: IEditorRuntimeCallbacks) {
  const pageCfg = callbacks.getPageConfig();
  const baseSize = pageCfg.paperSize === 'letter' ? PAGE_SIZES.LETTER : PAGE_SIZES.A4;

  return [
    Document,
    withStableIdAttribute(Paragraph),
    Text,
    Bold,
    Italic,
    withStableIdAttribute(BulletList),
    withStableIdAttribute(OrderedList),
    ListItem,
    History,
    PaginationPlus.configure({
      pageHeight: baseSize.pageHeight,
      pageWidth: baseSize.pageWidth,
      marginTop: mmToPx(pageCfg.marginsMm.top),
      marginBottom: mmToPx(pageCfg.marginsMm.bottom),
      marginLeft: mmToPx(pageCfg.marginsMm.left),
      marginRight: mmToPx(pageCfg.marginsMm.right),
      pageGap: 28,
      pageGapBorderSize: 1,
      pageGapBorderColor: '#d7dee8',
      pageBreakBackground: '#f3f5f8',
      contentMarginTop: 12,
      contentMarginBottom: 12,
      headerLeft: '',
      headerRight: '',
      footerLeft: '',
      footerRight: 'Стр. {page}',
    }),
    Link.configure({
      openOnClick: false,
      autolink: true,
      HTMLAttributes: {
        rel: 'noopener noreferrer',
      },
    }),
    createStructuredHeading(callbacks),
    createFigureExtension(callbacks),
    createStructuredTableExtension(callbacks),
    TableRow,
    TableHeader.extend({
      addAttributes() {
        return {
          colspan: { default: 1 },
          rowspan: { default: 1 },
        };
      },
    }),
    TableCell.extend({
      addAttributes() {
        return {
          colspan: { default: 1 },
          rowspan: { default: 1 },
        };
      },
    }),
    createInlineMathExtension(callbacks),
    createDisplayMathExtension(callbacks),
    createCrossRefExtension(callbacks),
    createCitationExtension(callbacks),
    createFootnoteExtension(callbacks),
  ];
}
