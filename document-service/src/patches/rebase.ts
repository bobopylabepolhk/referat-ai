import {
  extractOutline,
  type DocNode,
  type DocumentSnapshot,
  type PatchOperation,
  type TitleFieldKey,
} from '@referat-ai/document-model';
import { canonicalJsonStringify, sha256HexNode } from '../security/secrets.ts';
import { applyPatches, PatchApplyError, type ApplyPatchesResult } from './apply.ts';
import { getNodeIdOrFallback, resolveSelectedIndices } from './nodeUtils.ts';

export interface SafeRebaseOptions {
  selectedIndices?: readonly number[];
  maxDiffRatio?: number;
  minBlockFloor?: number;
  idGenerator?: (prefix: string) => string;
}

export interface DiffMetrics {
  changedBlocks: number;
  totalBlocks: number;
  diffRatio: number;
}

export type SafeRebaseResult =
  | {
      status: 'rebased';
      rebasedRevision: number;
      conflictNodes: [];
      diffRatio: number;
      applied: ApplyPatchesResult;
    }
  | {
      status: 'stale';
      conflictNodes: string[];
      diffRatio: number;
    }
  | {
      status: 'rejected_diff_limit';
      diffRatio: number;
      maxDiffRatio: number;
      changedBlocks: number;
      totalBlocks: number;
    };

function hashValue(value: unknown): string {
  return sha256HexNode(canonicalJsonStringify(value));
}

function resolveIndicesOrThrow(
  totalOps: number,
  selectedIndices?: readonly number[],
): number[] {
  return resolveSelectedIndices(
    totalOps,
    selectedIndices,
    (idx, msg) => new PatchApplyError('INVALID_SELECTION_INDEX', idx, msg),
  );
}

function buildBlockHashMap(blocks: readonly DocNode[]): Map<string, string> {
  const map = new Map<string, string>();
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (!block) continue;
    map.set(getNodeIdOrFallback(block, `__index_${i}`), hashValue(block));
  }
  return map;
}

export function computeTouchedTargets(
  baseSnapshot: DocumentSnapshot,
  operations: readonly PatchOperation[],
  selectedIndices?: readonly number[],
): Set<string> {
  const touched = new Set<string>();
  const baseBlocks = baseSnapshot.content.content ?? [];
  const outline = extractOutline(baseSnapshot.content);
  const indices = resolveIndicesOrThrow(operations.length, selectedIndices);

  for (const idx of indices) {
    const op = operations[idx];
    if (!op) continue;
    switch (op.op) {
      case 'replace_block':
      case 'delete_block':
      case 'add_comment':
        touched.add(`node:${op.targetNodeId}`);
        break;
      case 'insert_after_block':
        touched.add(`node:${op.afterNodeId}`);
        break;
      case 'insert_section':
        touched.add(op.afterSectionNodeId ? `node:${op.afterSectionNodeId}` : 'doc:start');
        break;
      case 'delete_section': {
        touched.add(`node:${op.headingNodeId}`);
        const item = outline.find((o) => o.id === op.headingNodeId);
        if (item) {
          for (let b = item.blockIndex; b <= item.subtreeEndIndex; b++) {
            const block = baseBlocks[b];
            if (block) {
              touched.add(`node:${getNodeIdOrFallback(block, `__index_${b}`)}`);
            }
          }
        }
        break;
      }
      case 'update_title_field':
        touched.add(`title:${op.fieldKey}`);
        break;
      case 'update_abstract':
        touched.add('abstract');
        break;
      case 'upsert_source':
        touched.add(`source:${op.source.id}`);
        break;
    }
  }

  return touched;
}

export function computeModifiedTargets(
  baseSnapshot: DocumentSnapshot,
  currentSnapshot: DocumentSnapshot,
): Set<string> {
  const modified = new Set<string>();

  const baseBlocks = baseSnapshot.content.content ?? [];
  const currentBlocks = currentSnapshot.content.content ?? [];
  const baseBlockMap = buildBlockHashMap(baseBlocks);
  const currentBlockMap = buildBlockHashMap(currentBlocks);

  for (const [id, baseHash] of baseBlockMap.entries()) {
    if (currentBlockMap.get(id) !== baseHash) {
      modified.add(`node:${id}`);
    }
  }
  for (const id of currentBlockMap.keys()) {
    if (!baseBlockMap.has(id)) {
      modified.add(`node:${id}`);
    }
  }

  if (
    baseBlocks.length > 0 &&
    currentBlocks.length > 0 &&
    getNodeIdOrFallback(baseBlocks[0], '__index_0') !==
      getNodeIdOrFallback(currentBlocks[0], '__index_0')
  ) {
    modified.add('doc:start');
  } else if (baseBlocks.length === 0 && currentBlocks.length > 0) {
    modified.add('doc:start');
  }

  const titleKeys = Object.keys(baseSnapshot.titlePage) as TitleFieldKey[];
  for (const key of titleKeys) {
    if (baseSnapshot.titlePage[key] !== currentSnapshot.titlePage[key]) {
      modified.add(`title:${key}`);
    }
  }

  if (hashValue(baseSnapshot.abstract) !== hashValue(currentSnapshot.abstract)) {
    modified.add('abstract');
  }

  const baseSourceMap = new Map(baseSnapshot.sources.map((s) => [s.id, hashValue(s)]));
  const currentSourceMap = new Map(currentSnapshot.sources.map((s) => [s.id, hashValue(s)]));
  for (const [id, hash] of baseSourceMap.entries()) {
    if (currentSourceMap.get(id) !== hash) {
      modified.add(`source:${id}`);
    }
  }
  for (const id of currentSourceMap.keys()) {
    if (!baseSourceMap.has(id)) {
      modified.add(`source:${id}`);
    }
  }

  return modified;
}

export function computeDiffMetrics(
  baseSnapshot: DocumentSnapshot,
  operations: readonly PatchOperation[],
  selectedIndices?: readonly number[],
): DiffMetrics {
  const baseBlocks = baseSnapshot.content.content ?? [];
  const outline = extractOutline(baseSnapshot.content);
  const totalBlocks = Math.max(1, baseBlocks.length);
  const indices = resolveIndicesOrThrow(operations.length, selectedIndices);
  let changedBlocks = 0;

  for (const idx of indices) {
    const op = operations[idx];
    if (!op) continue;
    if (op.op === 'replace_block' || op.op === 'delete_block') {
      changedBlocks += 1;
    } else if (op.op === 'delete_section') {
      const item = outline.find((o) => o.id === op.headingNodeId);
      changedBlocks += item ? item.subtreeEndIndex - item.blockIndex + 1 : 1;
    }
  }

  return {
    changedBlocks,
    totalBlocks,
    diffRatio: changedBlocks / totalBlocks,
  };
}

export function computeSafeRebase(
  baseSnapshot: DocumentSnapshot,
  currentSnapshot: DocumentSnapshot,
  operations: readonly PatchOperation[],
  options: SafeRebaseOptions = {},
): SafeRebaseResult {
  const normalizedIndices = resolveIndicesOrThrow(operations.length, options.selectedIndices);
  const maxDiffRatio = options.maxDiffRatio ?? 0.4;
  const minBlockFloor = options.minBlockFloor ?? 5;
  const metrics = computeDiffMetrics(baseSnapshot, operations, normalizedIndices);

  if (metrics.changedBlocks > minBlockFloor && metrics.diffRatio > maxDiffRatio) {
    return {
      status: 'rejected_diff_limit',
      diffRatio: metrics.diffRatio,
      maxDiffRatio,
      changedBlocks: metrics.changedBlocks,
      totalBlocks: metrics.totalBlocks,
    };
  }

  if (baseSnapshot.revision !== currentSnapshot.revision) {
    const touched = computeTouchedTargets(baseSnapshot, operations, normalizedIndices);
    const modified = computeModifiedTargets(baseSnapshot, currentSnapshot);
    const conflicts: string[] = [];
    for (const target of touched) {
      if (modified.has(target)) {
        conflicts.push(target);
      }
    }
    if (conflicts.length > 0) {
      return {
        status: 'stale',
        conflictNodes: conflicts,
        diffRatio: metrics.diffRatio,
      };
    }
  }

  const applied = applyPatches(currentSnapshot, operations, {
    selectedIndices: normalizedIndices,
    idGenerator: options.idGenerator,
  });
  return {
    status: 'rebased',
    rebasedRevision: currentSnapshot.revision,
    conflictNodes: [],
    diffRatio: metrics.diffRatio,
    applied,
  };
}
