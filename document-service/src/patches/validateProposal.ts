import {
  validateSnapshot,
  type ClaimEvidence,
  type DeterministicLintIssue,
  type Diagnostic,
  type DocumentSnapshot,
  type FormattingProfile,
} from '@referat-ai/document-model';
import type { IDocumentLinter } from './lint.ts';
import { collectCitationsInNode, getNodeId } from './nodeUtils.ts';

export interface ValidateProposalOptions {
  mutatedNodeIds?: ReadonlySet<string>;
  evidence?: readonly ClaimEvidence[];
  glossary?: readonly string[];
  userNoteSourceIds?: ReadonlySet<string>;
  validVerificationIds?: ReadonlySet<string>;
}

export interface ValidateProposalResult {
  validationPreview: Diagnostic[];
  lintPreview: DeterministicLintIssue[];
}

function hasVerifiedEvidence(
  targetNodeId: string,
  sourceId: string,
  evidence: readonly ClaimEvidence[],
  userNoteSourceIds?: ReadonlySet<string>,
  validVerificationIds?: ReadonlySet<string>,
): boolean {
  if (userNoteSourceIds?.has(sourceId)) {
    return true;
  }
  return evidence.some((item) => {
    if (item.targetNodeId !== targetNodeId || item.sourceId !== sourceId) {
      return false;
    }
    if (item.verificationStatus === 'user_finding') {
      return true;
    }
    if (item.verificationStatus === 'unverified') {
      return false;
    }
    const vid = item.verificationId?.trim() ?? '';
    if (!vid) {
      return false;
    }
    if (validVerificationIds && !validVerificationIds.has(vid)) {
      return false;
    }
    return true;
  });
}

export function checkEvidenceProvenance(
  snapshot: DocumentSnapshot,
  options: ValidateProposalOptions,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const blocks = snapshot.content.content ?? [];
  const evidence = options.evidence ?? [];
  const mutated = options.mutatedNodeIds;

  for (const block of blocks) {
    const nodeId = getNodeId(block);
    if (!nodeId) continue;
    if (mutated && mutated.size > 0 && !mutated.has(nodeId)) continue;

    const citedSourceIds = new Set<string>();
    collectCitationsInNode(block, citedSourceIds);
    for (const sourceId of citedSourceIds) {
      if (
        !hasVerifiedEvidence(
          nodeId,
          sourceId,
          evidence,
          options.userNoteSourceIds,
          options.validVerificationIds,
        )
      ) {
        diagnostics.push({
          id: `evidence.unverified.${nodeId}.${sourceId}`,
          severity: 'warning',
          message: `Ссылка на источник «${sourceId}» в блоке «${nodeId}» не подтверждена проверкой цитаты (verificationId).`,
          ruleId: 'evidence.provenance',
          ruleTitle: 'Подтверждение цитирования',
          ruleSource: { kind: 'product_default', citation: 'Referat AI Evidence Policy' },
          target: { kind: 'node', nodeId, nodeType: block.type },
          acknowledged: false,
        });
      }
    }
  }

  return diagnostics;
}

export function validateProposalSnapshot(
  nextSnapshot: DocumentSnapshot,
  profile: FormattingProfile,
  linter: IDocumentLinter,
  options: ValidateProposalOptions = {},
): ValidateProposalResult {
  const baseDiagnostics = validateSnapshot(nextSnapshot, profile);
  const provenanceDiagnostics = checkEvidenceProvenance(nextSnapshot, options);
  const lintPreview = linter.lintSnapshot(nextSnapshot, {
    glossary: options.glossary,
    targetNodeIds: options.mutatedNodeIds,
  });

  return {
    validationPreview: [...baseDiagnostics, ...provenanceDiagnostics],
    lintPreview,
  };
}
