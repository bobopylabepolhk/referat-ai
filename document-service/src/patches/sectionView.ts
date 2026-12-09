import {
  computeDocumentNumbers,
  extractOutline,
  extractPlainText,
  validateSnapshot,
  type DocNode,
  type DocumentOutlineView,
  type DocumentSnapshot,
  type FormattingProfile,
  type OutlineSectionSummary,
  type SectionBlockView,
  type SectionView,
} from '@referat-ai/document-model';
import { getNodeId, getNodeIdOrFallback, walkDocNodes } from './nodeUtils.ts';

function summarizeBlockText(node: DocNode): string {
  if (node.type === 'figure') {
    return typeof node.attrs?.caption === 'string' ? node.attrs.caption : '';
  }
  if (node.type === 'displayMath') {
    return typeof node.attrs?.latex === 'string' ? node.attrs.latex : '';
  }
  if (node.type === 'table') {
    const caption = typeof node.attrs?.caption === 'string' ? node.attrs.caption : '';
    const bodyText = extractPlainText(node).trim();
    return caption ? `${caption}: ${bodyText}` : bodyText;
  }
  return extractPlainText(node);
}

function toSectionBlockView(node: DocNode, fallbackIndex: number): SectionBlockView {
  const id = getNodeIdOrFallback(node, `block-${fallbackIndex}`);
  const citations: string[] = [];
  const crossRefs: Array<{ targetId: string; targetKind: string }> = [];

  walkDocNodes(node, (child) => {
    if (child.type === 'citation' && Array.isArray(child.attrs?.sourceIds)) {
      for (const sid of child.attrs.sourceIds) {
        if (typeof sid === 'string' && sid.trim()) {
          citations.push(sid.trim());
        }
      }
    } else if (child.type === 'crossRef') {
      const targetId = typeof child.attrs?.targetId === 'string' ? child.attrs.targetId : '';
      const targetKind =
        typeof child.attrs?.targetKind === 'string' ? child.attrs.targetKind : 'figure';
      if (targetId) {
        crossRefs.push({ targetId, targetKind });
      }
    }
  });

  const latex =
    node.type === 'displayMath' && typeof node.attrs?.latex === 'string'
      ? node.attrs.latex
      : undefined;
  const caption =
    (node.type === 'figure' || node.type === 'table') && typeof node.attrs?.caption === 'string'
      ? node.attrs.caption
      : undefined;

  return {
    id,
    type: node.type,
    text: summarizeBlockText(node),
    citations,
    crossRefs,
    ...(latex !== undefined ? { latex } : {}),
    ...(caption !== undefined ? { caption } : {}),
  };
}

export function extractSectionView(
  snapshot: DocumentSnapshot,
  sectionId: string,
  options: { includeNeighbors?: boolean } = {},
): { view: SectionView; blockNodeIds: Set<string> } | null {
  const outline = extractOutline(snapshot.content);
  const idx = outline.findIndex((item) => item.id === sectionId);
  if (idx === -1) {
    return null;
  }

  const target = outline[idx];
  if (!target) {
    return null;
  }

  const docBlocks = snapshot.content.content ?? [];
  const blocks: SectionBlockView[] = [];
  const blockNodeIds = new Set<string>([target.id]);

  for (let i = target.blockIndex; i <= target.subtreeEndIndex; i++) {
    const node = docBlocks[i];
    if (!node) continue;
    const viewBlock = toSectionBlockView(node, i);
    blocks.push(viewBlock);
    blockNodeIds.add(viewBlock.id);
    walkDocNodes(node, (child) => {
      const childId = getNodeId(child);
      if (childId) blockNodeIds.add(childId);
    });
  }

  const prev = idx > 0 ? outline[idx - 1] : undefined;
  const next = idx + 1 < outline.length ? outline[idx + 1] : undefined;

  return {
    view: {
      rev: snapshot.revision,
      sectionId: target.id,
      heading: {
        id: target.id,
        level: target.level,
        numbered: target.numbered,
        displayNumber: target.displayNumber,
        title: target.title,
      },
      blocks,
      ...(options.includeNeighbors
        ? {
            neighbors: {
              prevSectionId: prev ? prev.id : null,
              nextSectionId: next ? next.id : null,
            },
          }
        : {}),
    },
    blockNodeIds,
  };
}

function countWordsInBlocks(blocks: readonly DocNode[]): number {
  let words = 0;
  for (const block of blocks) {
    const trimmed = extractPlainText(block).trim();
    if (trimmed) {
      words += trimmed.split(/\s+/).length;
    }
  }
  return words;
}

export function extractDocumentOutlineView(
  snapshot: DocumentSnapshot,
  currentRevision: number,
  profile: FormattingProfile,
  options: { includeWordCounts?: boolean; includeDiagCounts?: boolean } = {},
): DocumentOutlineView {
  const outline = extractOutline(snapshot.content);
  const numbers = computeDocumentNumbers(snapshot.content, snapshot.sources);
  const docBlocks = snapshot.content.content ?? [];

  let diagCountsByNodeId: Map<string, number> | undefined;
  if (options.includeDiagCounts) {
    diagCountsByNodeId = new Map<string, number>();
    for (const diag of validateSnapshot(snapshot, profile)) {
      if (diag.target.kind === 'node') {
        diagCountsByNodeId.set(
          diag.target.nodeId,
          (diagCountsByNodeId.get(diag.target.nodeId) ?? 0) + 1,
        );
      }
    }
  }

  const sections: OutlineSectionSummary[] = outline.map((item, idx) => {
    const nextHeading = outline[idx + 1];
    const ownEndIndex = nextHeading ? nextHeading.blockIndex - 1 : docBlocks.length - 1;
    const ownBlocks = docBlocks.slice(item.blockIndex, ownEndIndex + 1);

    let diagCount: number | undefined;
    if (diagCountsByNodeId) {
      let count = 0;
      for (const block of ownBlocks) {
        walkDocNodes(block, (node) => {
          const id = getNodeId(node);
          if (id) {
            count += diagCountsByNodeId?.get(id) ?? 0;
          }
        });
      }
      diagCount = count;
    }

    return {
      id: item.id,
      level: item.level,
      numbered: item.numbered,
      displayNumber: item.displayNumber,
      heading: item.title,
      ...(options.includeWordCounts ? { wordCount: countWordsInBlocks(ownBlocks) } : {}),
      ...(diagCount !== undefined ? { diagCount } : {}),
    };
  });

  return {
    documentId: snapshot.documentId,
    rev: snapshot.revision,
    currentRevision,
    title: snapshot.titlePage.title,
    profileId: snapshot.profileId,
    profileVersion: snapshot.profileVersion,
    sections,
    stats: numbers.stats,
  };
}
