import type {
  AbstractData,
  Diagnostic,
  DocNode,
  SourceRecord,
  TitleFieldKey,
} from './types.ts';

export type PatchOperation =
  | {
      op: 'replace_block';
      targetNodeId: string;
      newNode: DocNode;
    }
  | {
      op: 'insert_after_block';
      afterNodeId: string;
      newNodes: DocNode[];
    }
  | {
      op: 'insert_section';
      afterSectionNodeId: string | null;
      heading: {
        id?: string;
        level: 1 | 2 | 3;
        numbered: boolean;
        text: string;
      };
      blocks: DocNode[];
    }
  | {
      op: 'delete_block';
      targetNodeId: string;
    }
  | {
      op: 'delete_section';
      headingNodeId: string;
    }
  | {
      op: 'update_title_field';
      fieldKey: TitleFieldKey;
      value: string | boolean;
    }
  | {
      op: 'update_abstract';
      patch: Partial<AbstractData>;
    }
  | {
      op: 'upsert_source';
      source: SourceRecord;
    }
  | {
      op: 'add_comment';
      targetNodeId: string;
      severity: 'info' | 'suggestion' | 'warning';
      message: string;
    };

export interface ClaimEvidence {
  targetNodeId: string;
  sourceId: string;
  verificationId?: string;
  excerptId?: string;
  pageNumber?: number;
  quoteSnippet?: string;
  verificationStatus: 'verified_exact' | 'verified_paraphrase' | 'user_finding' | 'unverified';
}

export interface DeterministicLintIssue {
  id: string;
  tool: 'katex' | 'compute-engine' | 'typograf' | 'nspell' | 'languagetool';
  severity: 'error' | 'warning' | 'info';
  nodeId: string;
  offset?: number;
  length?: number;
  message: string;
  autoFixText?: string;
  suggestions?: string[];
}

export interface ProposalComment {
  targetNodeId: string;
  severity: 'info' | 'suggestion' | 'warning';
  message: string;
}

export type PatchErrorCode =
  | 'TARGET_NOT_FOUND'
  | 'SECTION_NOT_FOUND'
  | 'HEADING_HAS_CHILDREN'
  | 'UNSUPPORTED_NODE_TYPE'
  | 'MAX_DEPTH_EXCEEDED'
  | 'INVALID_OPERATION'
  | 'INVALID_SELECTION_INDEX'
  | 'DUPLICATE_NODE_ID';

export interface AgentProposal {
  proposalId: string;
  documentId: string;
  baseRevision: number;
  rebasedRevision?: number;
  createdBy: {
    kind: 'external_mcp';
    agentLabel: string;
    tokenId: string;
  };
  summary: string;
  rationale: string;
  operations: PatchOperation[];
  evidence: ClaimEvidence[];
  conflictNodes?: string[];
  validationPreview: Diagnostic[];
  lintPreview: DeterministicLintIssue[];
  status: 'pending' | 'stale' | 'partially_accepted' | 'accepted' | 'rejected';
  userFeedback?: string;
  createdAt: string;
}

export interface SectionBlockView {
  id: string;
  type: string;
  text: string;
  citations: string[];
  crossRefs: Array<{ targetId: string; targetKind: string }>;
  latex?: string;
  caption?: string;
}

export interface SectionView {
  rev: number;
  sectionId: string;
  heading: {
    id: string;
    level: 1 | 2 | 3;
    numbered: boolean;
    displayNumber: string;
    title: string;
  };
  blocks: SectionBlockView[];
  neighbors?: {
    prevSectionId: string | null;
    nextSectionId: string | null;
  };
}

export interface OutlineSectionSummary {
  id: string;
  level: 1 | 2 | 3;
  numbered: boolean;
  displayNumber: string;
  heading: string;
  wordCount?: number;
  diagCount?: number;
}

export interface DocumentOutlineView {
  documentId: string;
  rev: number;
  currentRevision: number;
  title: string;
  profileId: string;
  profileVersion: string;
  sections: OutlineSectionSummary[];
  stats: {
    wordCount: number;
    estimatedPages: number;
    figureCount: number;
    tableCount: number;
    equationCount: number;
    sourceCount: number;
  };
}
