import {
  validateSnapshot,
  type ClaimEvidence,
  type DeterministicLintIssue,
  type Diagnostic,
  type DocumentOutlineView,
  type DocumentSnapshot,
  type FormattingProfile,
  type PatchOperation,
  type SectionView,
} from '@referat-ai/document-model';
import { PatchApplyError, type ApplyPatchesResult } from './apply.ts';
import {
  createRussianDocumentLinter,
  type IDocumentLinter,
  type LintSnapshotOptions,
  type SpellCheckerAdapter,
  type TypografAdapter,
} from './lint.ts';
import { createDeterministicIdGenerator } from './nodeUtils.ts';
import { computeSafeRebase } from './rebase.ts';
import { extractDocumentOutlineView, extractSectionView } from './sectionView.ts';
import { validateProposalSnapshot } from './validateProposal.ts';

export {
  PatchApplyError,
  createDeterministicIdGenerator,
  createRussianDocumentLinter,
  type ApplyPatchesResult,
  type IDocumentLinter,
  type LintSnapshotOptions,
  type SpellCheckerAdapter,
  type TypografAdapter,
};

export interface EvaluatePatchParams {
  baseSnapshot: DocumentSnapshot;
  currentSnapshot: DocumentSnapshot;
  profile: FormattingProfile;
  operations: readonly PatchOperation[];
  selectedIndices?: readonly number[];
  maxDiffRatio?: number;
  minBlockFloor?: number;
  evidence?: readonly ClaimEvidence[];
  glossary?: readonly string[];
  userNoteSourceIds?: ReadonlySet<string>;
  validVerificationIds?: ReadonlySet<string>;
  idGenerator?: (prefix: string) => string;
}

export type EvaluatePatchResult =
  | {
      status: 'ready';
      rebasedRevision: number;
      diffRatio: number;
      applied: ApplyPatchesResult;
      validationPreview: Diagnostic[];
      lintPreview: DeterministicLintIssue[];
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

export class DocumentPatchEngine {
  private readonly linter: IDocumentLinter;

  constructor(options: { linter?: IDocumentLinter } = {}) {
    this.linter = options.linter ?? createRussianDocumentLinter();
  }

  public evaluatePatch(params: EvaluatePatchParams): EvaluatePatchResult {
    const rebase = computeSafeRebase(
      params.baseSnapshot,
      params.currentSnapshot,
      params.operations,
      {
        selectedIndices: params.selectedIndices,
        maxDiffRatio: params.maxDiffRatio,
        minBlockFloor: params.minBlockFloor,
        idGenerator: params.idGenerator,
      },
    );

    if (rebase.status !== 'rebased') {
      return rebase;
    }

    const { validationPreview, lintPreview } = validateProposalSnapshot(
      rebase.applied.snapshot,
      params.profile,
      this.linter,
      {
        mutatedNodeIds: rebase.applied.mutatedNodeIds,
        evidence: params.evidence,
        glossary: params.glossary,
        userNoteSourceIds: params.userNoteSourceIds,
        validVerificationIds: params.validVerificationIds,
      },
    );

    return {
      status: 'ready',
      rebasedRevision: rebase.rebasedRevision,
      diffRatio: rebase.diffRatio,
      applied: rebase.applied,
      validationPreview,
      lintPreview,
    };
  }

  public extractSection(
    snapshot: DocumentSnapshot,
    profile: FormattingProfile,
    sectionId: string,
    options: { includeNeighbors?: boolean } = {},
  ): { section: SectionView; diagnostics: Diagnostic[] } | null {
    const extracted = extractSectionView(snapshot, sectionId, options);
    if (!extracted) {
      return null;
    }
    const allDiagnostics = validateSnapshot(snapshot, profile);
    const sectionDiagnostics = allDiagnostics.filter(
      (d) => d.target.kind === 'node' && extracted.blockNodeIds.has(d.target.nodeId),
    );
    return {
      section: extracted.view,
      diagnostics: sectionDiagnostics,
    };
  }

  public extractOutline(
    snapshot: DocumentSnapshot,
    currentRevision: number,
    profile: FormattingProfile,
    options: { includeWordCounts?: boolean; includeDiagCounts?: boolean } = {},
  ): DocumentOutlineView {
    return extractDocumentOutlineView(snapshot, currentRevision, profile, options);
  }

  public validateDocument(snapshot: DocumentSnapshot, profile: FormattingProfile): Diagnostic[] {
    return validateSnapshot(snapshot, profile);
  }

  public lint(
    snapshot: DocumentSnapshot,
    options: LintSnapshotOptions & { autofixTypography?: boolean } = {},
  ): { issues: DeterministicLintIssue[]; autofixedSnapshot?: DocumentSnapshot } {
    const issues = this.linter.lintSnapshot(snapshot, options);
    const autofixedSnapshot = options.autofixTypography
      ? this.linter.autofixTypography(snapshot, options.targetNodeIds)
      : undefined;
    return {
      issues,
      ...(autofixedSnapshot ? { autofixedSnapshot } : {}),
    };
  }
}

export function createDocumentPatchEngine(options?: {
  linter?: IDocumentLinter;
}): DocumentPatchEngine {
  return new DocumentPatchEngine(options);
}
