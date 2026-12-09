import { extractOutline, extractPlainText } from './outline.ts';
import type { DocNode, SourceRecord } from './types.ts';

export interface DocumentNumbers {
  headings: Map<string, string>;
  figures: Map<string, number>;
  tables: Map<string, number>;
  equations: Map<string, number>;
  sources: Map<string, number>;
  stats: {
    figureCount: number;
    tableCount: number;
    equationCount: number;
    sourceCount: number;
    wordCount: number;
    estimatedPages: number;
  };
}

function walkNodes(node: DocNode | undefined, visitor: (n: DocNode) => void): void {
  if (!node) return;
  visitor(node);
  if (Array.isArray(node.content)) {
    for (const child of node.content) {
      walkNodes(child, visitor);
    }
  }
}

export function computeDocumentNumbers(
  doc: DocNode,
  sources: SourceRecord[],
): DocumentNumbers {
  const headings = new Map<string, string>();
  const figures = new Map<string, number>();
  const tables = new Map<string, number>();
  const equations = new Map<string, number>();
  const sourceMap = new Map<string, number>();

  for (const item of extractOutline(doc)) {
    headings.set(item.id, item.displayNumber);
  }

  let figCounter = 0;
  let tableCounter = 0;
  let eqCounter = 0;

  walkNodes(doc, (node) => {
    const id = typeof node.attrs?.id === 'string' ? node.attrs.id : '';
    if (node.type === 'figure' && id) {
      figCounter++;
      figures.set(id, figCounter);
    } else if (node.type === 'table' && id) {
      tableCounter++;
      tables.set(id, tableCounter);
    } else if (node.type === 'displayMath' && id) {
      eqCounter++;
      equations.set(id, eqCounter);
    }
  });

  sources.forEach((src, index) => {
    sourceMap.set(src.id, index + 1);
  });

  const plainText = extractPlainText(doc);
  const words = plainText.trim() ? plainText.trim().split(/\s+/).length : 0;
  // Approximate A4 14pt 1.5-spacing page density (~280 words/page + title/toc overhead)
  const estimatedPages = Math.max(1, Math.ceil(words / 280) + 1);

  return {
    headings,
    figures,
    tables,
    equations,
    sources: sourceMap,
    stats: {
      figureCount: figCounter,
      tableCount: tableCounter,
      equationCount: eqCounter,
      sourceCount: sources.length,
      wordCount: words,
      estimatedPages,
    },
  };
}

export function collectCitedSourceIds(doc: DocNode): Set<string> {
  const cited = new Set<string>();
  walkNodes(doc, (node) => {
    if (node.type === 'citation' && Array.isArray(node.attrs?.sourceIds)) {
      for (const sid of node.attrs.sourceIds) {
        if (typeof sid === 'string' && sid) {
          cited.add(sid);
        }
      }
    }
  });
  return cited;
}

export function countCitationsForSource(doc: DocNode, sourceId: string): number {
  let count = 0;
  walkNodes(doc, (node) => {
    if (node.type === 'citation' && Array.isArray(node.attrs?.sourceIds)) {
      if (node.attrs.sourceIds.includes(sourceId)) {
        count++;
      }
    }
  });
  return count;
}
