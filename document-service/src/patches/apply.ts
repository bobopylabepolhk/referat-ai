import {
  IDENTIFIABLE_NODE_TYPES,
  TOP_LEVEL_IDENTIFIABLE_BLOCK_TYPES,
  extractOutline,
  generateStableId,
  type DocNode,
  type DocumentSnapshot,
  type PatchErrorCode,
  type PatchOperation,
  type ProposalComment,
  type TitleFieldKey,
} from '@referat-ai/document-model';
import { MAX_NODE_DEPTH, STRICT_DOC_NODE_TYPES } from '../validation/semantic.ts';
import {
  collectAllNodeIds,
  getNodeId,
  hasNodeId,
  resolveSelectedIndices,
  walkDocNodes,
} from './nodeUtils.ts';

const TITLE_FIELD_TYPES: Record<TitleFieldKey, 'string' | 'boolean'> = {
  ministry: 'string',
  university: 'string',
  institute: 'string',
  department: 'string',
  udk: 'string',
  title: 'string',
  directionCode: 'string',
  directionName: 'string',
  authorName: 'string',
  studentGroup: 'string',
  supervisorName: 'string',
  supervisorTitle: 'string',
  city: 'string',
  year: 'string',
  includeApprovalBlock: 'boolean',
};

export class PatchApplyError extends Error {
  public readonly code: PatchErrorCode;
  public readonly operationIndex: number;
  public readonly targetId?: string;

  constructor(
    code: PatchErrorCode,
    operationIndex: number,
    message: string,
    targetId?: string,
  ) {
    super(message);
    this.name = 'PatchApplyError';
    this.code = code;
    this.operationIndex = operationIndex;
    this.targetId = targetId;
  }
}

export interface ApplyPatchesOptions {
  selectedIndices?: readonly number[];
  idGenerator?: (prefix: string) => string;
}

export interface ApplyPatchesResult {
  snapshot: DocumentSnapshot;
  comments: ProposalComment[];
  mutatedNodeIds: Set<string>;
}

function validateAndCloneIncomingNode(
  node: DocNode,
  parentType: string,
  seenIds: Set<string>,
  opIndex: number,
  idGenerator: (prefix: string) => string,
  depth = 1,
  preserveRootId?: string,
): DocNode {
  if (depth > MAX_NODE_DEPTH) {
    throw new PatchApplyError(
      'MAX_DEPTH_EXCEEDED',
      opIndex,
      `Patch node tree exceeds maximum nesting depth of ${MAX_NODE_DEPTH}.`,
    );
  }
  if (node.type === 'doc' || !STRICT_DOC_NODE_TYPES.has(node.type)) {
    throw new PatchApplyError(
      'UNSUPPORTED_NODE_TYPE',
      opIndex,
      `Unsupported node type "${node.type}" in patch operation.`,
      getNodeId(node),
    );
  }

  const cloned: DocNode = {
    type: node.type,
    ...(node.attrs ? { attrs: structuredClone(node.attrs) } : {}),
    ...(node.marks ? { marks: structuredClone(node.marks) } : {}),
    ...(node.text !== undefined ? { text: node.text } : {}),
  };

  const isTopLevelBlock = TOP_LEVEL_IDENTIFIABLE_BLOCK_TYPES.has(cloned.type);
  const requiresId =
    IDENTIFIABLE_NODE_TYPES.has(cloned.type) || (parentType === 'doc' && isTopLevelBlock);

  if (requiresId) {
    const attrs = { ...(cloned.attrs ?? {}) };
    const candidate = getNodeId(cloned) ?? (depth === 1 ? preserveRootId : undefined);
    const assignedId =
      candidate && !seenIds.has(candidate) ? candidate : idGenerator(cloned.type);
    seenIds.add(assignedId);
    attrs.id = assignedId;
    if (cloned.type === 'heading') {
      if (typeof attrs.level !== 'number') attrs.level = 1;
      if (typeof attrs.numbered !== 'boolean') attrs.numbered = true;
    }
    cloned.attrs = attrs;
  } else if (isTopLevelBlock && cloned.attrs?.id !== undefined) {
    const attrs = { ...cloned.attrs };
    delete attrs.id;
    cloned.attrs = Object.keys(attrs).length > 0 ? attrs : undefined;
  }

  if (Array.isArray(node.content)) {
    cloned.content = node.content.map((child) =>
      validateAndCloneIncomingNode(child, cloned.type, seenIds, opIndex, idGenerator, depth + 1),
    );
  }

  return cloned;
}

function findTopLevelBlockIndex(blocks: readonly DocNode[], targetNodeId: string): number {
  return blocks.findIndex((block) => getNodeId(block) === targetNodeId);
}

function removeNodeTreeIds(node: DocNode, seenIds: Set<string>): void {
  walkDocNodes(node, (n) => {
    const id = getNodeId(n);
    if (id) seenIds.delete(id);
  });
}

interface PatchMutableState {
  snapshot: DocumentSnapshot;
  blocks: DocNode[];
  seenIds: Set<string>;
  comments: ProposalComment[];
  mutatedNodeIds: Set<string>;
  idGenerator: (prefix: string) => string;
}

function applySingleOperation(
  state: PatchMutableState,
  op: PatchOperation,
  opIndex: number,
): void {
  switch (op.op) {
    case 'replace_block': {
      const idx = findTopLevelBlockIndex(state.blocks, op.targetNodeId);
      if (idx === -1) {
        throw new PatchApplyError(
          'TARGET_NOT_FOUND',
          opIndex,
          `Target block "${op.targetNodeId}" was not found for replace_block.`,
          op.targetNodeId,
        );
      }
      const existingBlock = state.blocks[idx];
      if (!existingBlock) break;
      removeNodeTreeIds(existingBlock, state.seenIds);
      const nextNode = validateAndCloneIncomingNode(
        op.newNode,
        'doc',
        state.seenIds,
        opIndex,
        state.idGenerator,
        1,
        op.targetNodeId,
      );
      state.blocks[idx] = nextNode;
      const newId = getNodeId(nextNode);
      if (newId) state.mutatedNodeIds.add(newId);
      state.mutatedNodeIds.add(op.targetNodeId);
      return;
    }

    case 'insert_after_block': {
      const idx = findTopLevelBlockIndex(state.blocks, op.afterNodeId);
      if (idx === -1) {
        throw new PatchApplyError(
          'TARGET_NOT_FOUND',
          opIndex,
          `Target block "${op.afterNodeId}" was not found for insert_after_block.`,
          op.afterNodeId,
        );
      }
      const prepared = op.newNodes.map((n) =>
        validateAndCloneIncomingNode(n, 'doc', state.seenIds, opIndex, state.idGenerator),
      );
      state.blocks.splice(idx + 1, 0, ...prepared);
      for (const node of prepared) {
        const id = getNodeId(node);
        if (id) state.mutatedNodeIds.add(id);
      }
      return;
    }

    case 'insert_section': {
      let insertAt = 0;
      if (op.afterSectionNodeId !== null) {
        const outline = extractOutline(state.snapshot.content);
        const anchor = outline.find((item) => item.id === op.afterSectionNodeId);
        if (!anchor) {
          throw new PatchApplyError(
            'SECTION_NOT_FOUND',
            opIndex,
            `Anchor section "${op.afterSectionNodeId}" was not found for insert_section.`,
            op.afterSectionNodeId,
          );
        }
        insertAt = anchor.subtreeEndIndex + 1;
      }

      const rawHeading: DocNode = {
        type: 'heading',
        attrs: {
          ...(op.heading.id ? { id: op.heading.id } : {}),
          level: op.heading.level,
          numbered: op.heading.numbered,
        },
        content: [{ type: 'text', text: op.heading.text }],
      };
      const preparedHeading = validateAndCloneIncomingNode(
        rawHeading,
        'doc',
        state.seenIds,
        opIndex,
        state.idGenerator,
      );
      const preparedBlocks = op.blocks.map((b) =>
        validateAndCloneIncomingNode(b, 'doc', state.seenIds, opIndex, state.idGenerator),
      );
      const inserted = [preparedHeading, ...preparedBlocks];
      state.blocks.splice(insertAt, 0, ...inserted);
      for (const node of inserted) {
        const id = getNodeId(node);
        if (id) state.mutatedNodeIds.add(id);
      }
      return;
    }

    case 'delete_block': {
      const idx = findTopLevelBlockIndex(state.blocks, op.targetNodeId);
      if (idx === -1) {
        throw new PatchApplyError(
          'TARGET_NOT_FOUND',
          opIndex,
          `Target block "${op.targetNodeId}" was not found for delete_block.`,
          op.targetNodeId,
        );
      }
      const targetBlock = state.blocks[idx];
      if (!targetBlock) break;
      if (targetBlock.type === 'heading') {
        const outline = extractOutline(state.snapshot.content);
        const item = outline.find((o) => o.id === op.targetNodeId);
        if (item && item.subtreeEndIndex > item.blockIndex) {
          throw new PatchApplyError(
            'HEADING_HAS_CHILDREN',
            opIndex,
            `Heading "${op.targetNodeId}" owns body blocks or subsections; use delete_section instead.`,
            op.targetNodeId,
          );
        }
      }
      state.blocks.splice(idx, 1);
      removeNodeTreeIds(targetBlock, state.seenIds);
      state.mutatedNodeIds.add(op.targetNodeId);
      return;
    }

    case 'delete_section': {
      const outline = extractOutline(state.snapshot.content);
      const item = outline.find((o) => o.id === op.headingNodeId);
      if (!item) {
        throw new PatchApplyError(
          'SECTION_NOT_FOUND',
          opIndex,
          `Section heading "${op.headingNodeId}" was not found for delete_section.`,
          op.headingNodeId,
        );
      }
      const removed = state.blocks.splice(
        item.blockIndex,
        item.subtreeEndIndex - item.blockIndex + 1,
      );
      for (const block of removed) {
        const id = getNodeId(block);
        if (id) state.mutatedNodeIds.add(id);
        removeNodeTreeIds(block, state.seenIds);
      }
      return;
    }

    case 'update_title_field': {
      const expectedType = TITLE_FIELD_TYPES[op.fieldKey];
      if (!expectedType || typeof op.value !== expectedType) {
        throw new PatchApplyError(
          'INVALID_OPERATION',
          opIndex,
          `Invalid title field "${String(op.fieldKey)}" or value type.`,
        );
      }
      if (expectedType === 'boolean' && op.fieldKey === 'includeApprovalBlock') {
        state.snapshot.titlePage.includeApprovalBlock = Boolean(op.value);
      } else if (expectedType === 'string' && op.fieldKey !== 'includeApprovalBlock') {
        state.snapshot.titlePage[op.fieldKey] = String(op.value);
      }
      return;
    }

    case 'update_abstract': {
      state.snapshot.abstract = {
        ...state.snapshot.abstract,
        ...op.patch,
        keywords: Array.isArray(op.patch.keywords)
          ? [...op.patch.keywords]
          : state.snapshot.abstract.keywords,
      };
      return;
    }

    case 'upsert_source': {
      const idx = state.snapshot.sources.findIndex((s) => s.id === op.source.id);
      const clonedSource = { ...op.source };
      if (idx === -1) {
        state.snapshot.sources.push(clonedSource);
      } else {
        state.snapshot.sources[idx] = clonedSource;
      }
      return;
    }

    case 'add_comment': {
      if (!hasNodeId(state.snapshot.content, op.targetNodeId)) {
        throw new PatchApplyError(
          'TARGET_NOT_FOUND',
          opIndex,
          `Target node "${op.targetNodeId}" was not found for add_comment.`,
          op.targetNodeId,
        );
      }
      state.comments.push({
        targetNodeId: op.targetNodeId,
        severity: op.severity,
        message: op.message,
      });
      return;
    }
  }
}

export function applyPatches(
  snapshot: DocumentSnapshot,
  operations: readonly PatchOperation[],
  options: ApplyPatchesOptions = {},
): ApplyPatchesResult {
  const nextSnapshot = structuredClone(snapshot);
  if (!Array.isArray(nextSnapshot.content.content)) {
    nextSnapshot.content.content = [];
  }

  const state: PatchMutableState = {
    snapshot: nextSnapshot,
    blocks: nextSnapshot.content.content,
    seenIds: collectAllNodeIds(nextSnapshot.content),
    comments: [],
    mutatedNodeIds: new Set<string>(),
    idGenerator: options.idGenerator ?? generateStableId,
  };

  const indices = resolveSelectedIndices(
    operations.length,
    options.selectedIndices,
    (idx, msg) => new PatchApplyError('INVALID_SELECTION_INDEX', idx, msg),
  );
  for (const opIndex of indices) {
    const op = operations[opIndex];
    if (!op) continue;
    applySingleOperation(state, op, opIndex);
  }

  return {
    snapshot: state.snapshot,
    comments: state.comments,
    mutatedNodeIds: state.mutatedNodeIds,
  };
}
