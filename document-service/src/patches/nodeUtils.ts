import type { DocNode } from '@referat-ai/document-model';
import { sha256HexNode } from '../security/secrets.ts';

export function getNodeId(node: DocNode): string | undefined {
  const raw = node.attrs?.id;
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function getNodeIdOrFallback(node: DocNode, fallback: string): string {
  return getNodeId(node) ?? fallback;
}

export function walkDocNodes(node: DocNode | undefined, visitor: (n: DocNode) => void): void {
  if (!node) return;
  visitor(node);
  if (!Array.isArray(node.content)) return;
  for (const child of node.content) {
    walkDocNodes(child, visitor);
  }
}

export function collectAllNodeIds(doc: DocNode): Set<string> {
  const ids = new Set<string>();
  walkDocNodes(doc, (node) => {
    const id = getNodeId(node);
    if (id) ids.add(id);
  });
  return ids;
}

export function hasNodeId(doc: DocNode, targetId: string): boolean {
  let found = false;
  walkDocNodes(doc, (node) => {
    if (!found && getNodeId(node) === targetId) {
      found = true;
    }
  });
  return found;
}

export function collectCitationsInNode(node: DocNode, out: Set<string>): void {
  if (node.type === 'citation' && Array.isArray(node.attrs?.sourceIds)) {
    for (const sid of node.attrs.sourceIds) {
      if (typeof sid === 'string' && sid.trim().length > 0) {
        out.add(sid.trim());
      }
    }
    return;
  }
  if (!Array.isArray(node.content)) return;
  for (const child of node.content) {
    collectCitationsInNode(child, out);
  }
}

export function resolveSelectedIndices(
  totalOps: number,
  selectedIndices: readonly number[] | undefined,
  createError: (index: number, message: string) => Error,
): number[] {
  if (!selectedIndices) {
    return Array.from({ length: totalOps }, (_, idx) => idx);
  }
  const unique = new Set<number>();
  for (const idx of selectedIndices) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= totalOps) {
      throw createError(
        typeof idx === 'number' ? idx : -1,
        `Selected operation index ${String(idx)} is out of bounds (0..${totalOps - 1}).`,
      );
    }
    unique.add(idx);
  }
  return [...unique].sort((a, b) => a - b);
}

/**
 * Generates deterministic, collision-resistant IDs from an idempotency seed so
 * retried POST /patch/apply requests produce byte-identical snapshots.
 */
export function createDeterministicIdGenerator(seed: string): (prefix: string) => string {
  const digest = sha256HexNode(seed).slice(0, 12);
  let seq = 0;
  return (prefix: string) => {
    seq += 1;
    return `${prefix}-${digest}-${seq.toString(36)}`;
  };
}
