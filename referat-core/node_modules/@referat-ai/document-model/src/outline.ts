import type { DocNode } from './types.ts';

export interface OutlineItem {
  id: string;
  level: 1 | 2 | 3;
  numbered: boolean;
  displayNumber: string;
  title: string;
  blockIndex: number;
  subtreeEndIndex: number;
}

export function extractPlainText(node: DocNode | undefined): string {
  if (!node) return '';
  if (typeof node.text === 'string') return node.text;
  if (!Array.isArray(node.content)) return '';
  return node.content.map(extractPlainText).join('');
}

function getHeadingLevel(node: DocNode): 1 | 2 | 3 {
  const raw = Number(node.attrs?.level ?? 1);
  if (raw <= 1) return 1;
  if (raw === 2) return 2;
  return 3;
}

/**
 * Extracts the flat outline with hierarchical numbering and subtree bounds.
 * Subtree bounds [blockIndex, subtreeEndIndex] include the heading and all
 * trailing blocks up to (but not including) the next heading of same or higher level.
 */
export function extractOutline(doc: DocNode): OutlineItem[] {
  const blocks = doc.content ?? [];
  const rawHeadings: Array<{
    id: string;
    level: 1 | 2 | 3;
    numbered: boolean;
    title: string;
    blockIndex: number;
  }> = [];

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (block.type === 'heading') {
      rawHeadings.push({
        id: String(block.attrs?.id ?? `heading-${i}`),
        level: getHeadingLevel(block),
        numbered: block.attrs?.numbered !== false,
        title: extractPlainText(block).trim() || '(Без названия)',
        blockIndex: i,
      });
    }
  }

  let c1 = 0;
  let c2 = 0;
  let c3 = 0;

  return rawHeadings.map((h, idx) => {
    let displayNumber = '';
    if (h.level === 1) {
      if (h.numbered) {
        c1++;
        c2 = 0;
        c3 = 0;
        displayNumber = `${c1}`;
      } else {
        c2 = 0;
        c3 = 0;
      }
    } else if (h.level === 2) {
      c2++;
      c3 = 0;
      displayNumber = c1 > 0 ? `${c1}.${c2}` : `${c2}`;
    } else {
      c3++;
      displayNumber = c1 > 0 ? `${c1}.${c2}.${c3}` : `${c2}.${c3}`;
    }

    let subtreeEndIndex = blocks.length - 1;
    for (let nextIdx = idx + 1; nextIdx < rawHeadings.length; nextIdx++) {
      if (rawHeadings[nextIdx].level <= h.level) {
        subtreeEndIndex = rawHeadings[nextIdx].blockIndex - 1;
        break;
      }
    }

    return {
      ...h,
      displayNumber,
      subtreeEndIndex,
    };
  });
}

/**
 * Moves a heading together with all its nested subsections & body content up or down
 * among sibling sections at the same level within the same parent section.
 */
export function moveSectionInDoc(
  doc: DocNode,
  headingId: string,
  direction: 'up' | 'down',
): { doc: DocNode; moved: boolean } {
  const blocks = [...(doc.content ?? [])];
  const outline = extractOutline(doc);
  const currentIdx = outline.findIndex((item) => item.id === headingId);
  if (currentIdx === -1) {
    return { doc, moved: false };
  }

  const current = outline[currentIdx];

  // Find parent boundary (nearest preceding heading with level < current.level)
  let parentBoundaryStart = -1;
  for (let i = currentIdx - 1; i >= 0; i--) {
    if (outline[i].level < current.level) {
      parentBoundaryStart = outline[i].blockIndex;
      break;
    }
  }

  // Find parent boundary end (nearest following heading with level < current.level)
  let parentBoundaryEnd = blocks.length;
  for (let i = currentIdx + 1; i < outline.length; i++) {
    if (outline[i].level < current.level) {
      parentBoundaryEnd = outline[i].blockIndex;
      break;
    }
  }

  // Collect sibling sections of exact same level inside the parent scope
  const siblings = outline.filter(
    (item) =>
      item.level === current.level &&
      item.blockIndex > parentBoundaryStart &&
      item.blockIndex < parentBoundaryEnd,
  );

  const sibPos = siblings.findIndex((s) => s.id === headingId);
  const targetSibPos = direction === 'up' ? sibPos - 1 : sibPos + 1;
  if (targetSibPos < 0 || targetSibPos >= siblings.length) {
    return { doc, moved: false };
  }

  const target = siblings[targetSibPos];
  const first = direction === 'up' ? target : current;
  const second = direction === 'up' ? current : target;

  // Swap the two contiguous slices [first.blockIndex .. first.subtreeEndIndex]
  // and [second.blockIndex .. second.subtreeEndIndex]
  const before = blocks.slice(0, first.blockIndex);
  const firstSlice = blocks.slice(first.blockIndex, first.subtreeEndIndex + 1);
  const middle = blocks.slice(first.subtreeEndIndex + 1, second.blockIndex);
  const secondSlice = blocks.slice(second.blockIndex, second.subtreeEndIndex + 1);
  const after = blocks.slice(second.subtreeEndIndex + 1);

  return {
    doc: {
      ...doc,
      content: [...before, ...secondSlice, ...middle, ...firstSlice, ...after],
    },
    moved: true,
  };
}

function getParentBoundary(
  outline: OutlineItem[],
  itemIdx: number,
  totalBlocks: number,
): { start: number; end: number } {
  const level = outline[itemIdx].level;
  let start = -1;
  for (let i = itemIdx - 1; i >= 0; i--) {
    if (outline[i].level < level) {
      start = outline[i].blockIndex;
      break;
    }
  }
  let end = totalBlocks;
  for (let i = itemIdx + 1; i < outline.length; i++) {
    if (outline[i].level < level) {
      end = outline[i].blockIndex;
      break;
    }
  }
  return { start, end };
}

/**
 * Moves a heading together with all its subsections before or after another sibling heading
 * at the same level within the same parent scope.
 */
export function moveSectionRelative(
  doc: DocNode,
  draggedHeadingId: string,
  targetHeadingId: string,
  position: 'before' | 'after',
): { doc: DocNode; moved: boolean } {
  if (draggedHeadingId === targetHeadingId) {
    return { doc, moved: false };
  }

  const blocks = [...(doc.content ?? [])];
  const outline = extractOutline(doc);
  const draggedIdx = outline.findIndex((item) => item.id === draggedHeadingId);
  const targetIdx = outline.findIndex((item) => item.id === targetHeadingId);
  if (draggedIdx === -1 || targetIdx === -1) {
    return { doc, moved: false };
  }

  const dragged = outline[draggedIdx];
  const target = outline[targetIdx];

  if (dragged.level !== target.level) {
    return { doc, moved: false };
  }

  const draggedScope = getParentBoundary(outline, draggedIdx, blocks.length);
  const targetScope = getParentBoundary(outline, targetIdx, blocks.length);
  if (draggedScope.start !== targetScope.start || draggedScope.end !== targetScope.end) {
    return { doc, moved: false };
  }

  const dragLen = dragged.subtreeEndIndex - dragged.blockIndex + 1;
  const dragSlice = blocks.slice(dragged.blockIndex, dragged.subtreeEndIndex + 1);
  const remaining = [
    ...blocks.slice(0, dragged.blockIndex),
    ...blocks.slice(dragged.subtreeEndIndex + 1),
  ];

  const targetStartInRemaining =
    target.blockIndex > dragged.subtreeEndIndex ? target.blockIndex - dragLen : target.blockIndex;
  const targetEndInRemaining =
    target.subtreeEndIndex > dragged.subtreeEndIndex
      ? target.subtreeEndIndex - dragLen
      : target.subtreeEndIndex;

  const insertAt =
    position === 'before' ? targetStartInRemaining : targetEndInRemaining + 1;

  const nextContent = [
    ...remaining.slice(0, insertAt),
    ...dragSlice,
    ...remaining.slice(insertAt),
  ];

  return {
    doc: {
      ...doc,
      content: nextContent,
    },
    moved: true,
  };
}
