import {
  migrateSnapshot,
  resolveProfile,
  type DeterministicLintIssue,
  type Diagnostic,
  type DocumentOutlineView,
  type DocumentSnapshot,
  type FormattingProfile,
  type ProposalComment,
  type SectionView,
} from '@referat-ai/document-model';
import type { AppConfig } from '../config.ts';
import { ApiError } from '../errors.ts';
import type { IDocumentRepository, SaveSuccessBody } from '../model/repository.ts';
import {
  createDeterministicIdGenerator,
  createDocumentPatchEngine,
  DocumentPatchEngine,
  PatchApplyError,
  type EvaluatePatchResult,
} from '../patches/index.ts';
import type { CallerContext } from '../security/auth.ts';
import {
  assertValidLintPayload,
  assertValidOutlinePayload,
  assertValidPatchPayload,
  assertValidSectionPayload,
  assertValidSnapshotPayload,
  type PatchPreviewPayload,
} from '../validation/patchSchemas.ts';
import { buildIdempotencyScopeHash, type SaveService } from './saveService.ts';

export interface PatchPreviewHttpResponse {
  status: 'pending' | 'stale' | 'rejected_diff_limit';
  documentId: string;
  baseRevision: number;
  currentRevision: number;
  rebasedRevision?: number;
  conflictNodes?: string[];
  diffRatio: number;
  maxDiffRatio?: number;
  changedBlocks?: number;
  totalBlocks?: number;
  nextSnapshot?: DocumentSnapshot;
  validationPreview?: Diagnostic[];
  lintPreview?: DeterministicLintIssue[];
  comments?: ProposalComment[];
}

export type PatchApplyHttpResult =
  | {
      statusCode: number;
      body: SaveSuccessBody & {
        rebasedFromRevision?: number;
        validationPreview: Diagnostic[];
        lintPreview: DeterministicLintIssue[];
        comments: ProposalComment[];
      };
    }
  | {
      statusCode: 409;
      body: {
        code: 'REVISION_CONFLICT';
        message: string;
        documentId: string;
        baseRevision: number;
        serverRevision: number;
        conflictNodes: string[];
      };
    };

export interface LintHttpResponse {
  documentId?: string;
  revision?: number;
  issues: DeterministicLintIssue[];
  autofixedSnapshot?: DocumentSnapshot;
}

export interface SectionHttpResponse {
  section: SectionView;
  diagnostics: Diagnostic[];
}

export interface SnapshotHttpResponse {
  documentId: string;
  revision: number;
  currentRevision: number;
  snapshot: DocumentSnapshot;
  diagnostics?: Diagnostic[];
}

function mapPatchError(err: PatchApplyError): ApiError {
  const apiCode = err.code === 'HEADING_HAS_CHILDREN' ? 'HEADING_HAS_CHILDREN' : 'PATCH_ERROR';
  return new ApiError(422, apiCode, err.message, {
    details: [
      {
        code: err.code,
        path: `operations[${err.operationIndex}]`,
        nodeId: err.targetId,
        message: err.message,
      },
    ],
  });
}

function resolveDocumentProfile(
  profiles: FormattingProfile[],
  snapshot: DocumentSnapshot,
): FormattingProfile {
  const profile = resolveProfile(profiles, snapshot.profileId, snapshot.profileVersion);
  if (!profile) {
    throw new ApiError(
      422,
      'INVALID_DOCUMENT',
      `Formatting profile "${snapshot.profileId}@${snapshot.profileVersion}" is not installed.`,
    );
  }
  return profile;
}

function deterministicNextUpdatedAt(baseIso: string): string {
  const parsed = Date.parse(baseIso);
  const nextMs = Number.isFinite(parsed) ? parsed + 1 : Date.now();
  return new Date(nextMs).toISOString();
}

export class PatchService {
  private readonly repo: IDocumentRepository;
  private readonly saveService: SaveService;
  private readonly config: AppConfig;
  private readonly patchEngine: DocumentPatchEngine;

  constructor(deps: {
    repo: IDocumentRepository;
    saveService: SaveService;
    config: AppConfig;
    patchEngine?: DocumentPatchEngine;
  }) {
    this.repo = deps.repo;
    this.saveService = deps.saveService;
    this.config = deps.config;
    this.patchEngine = deps.patchEngine ?? createDocumentPatchEngine();
  }

  private async loadBaseAndTargetRevisions(
    documentId: string,
    baseRevision: number,
    caller: CallerContext,
    targetRevision?: number,
  ) {
    const targetRecord = await this.repo.getDocumentRevision({
      documentId,
      revision: targetRevision,
      caller,
      hmacKey: this.config.secretHmacKey,
    });
    if (!targetRecord) {
      throw new ApiError(404, 'DOCUMENT_NOT_FOUND', `Document "${documentId}" was not found.`);
    }

    const baseRecord =
      baseRevision === targetRecord.revision
        ? targetRecord
        : await this.repo.getDocumentRevision({
            documentId,
            revision: baseRevision,
            caller,
            hmacKey: this.config.secretHmacKey,
          });
    if (!baseRecord) {
      throw new ApiError(404, 'DOCUMENT_NOT_FOUND', `Document "${documentId}" was not found.`);
    }

    return { baseRecord, targetRecord };
  }

  private evaluateOrThrow(
    baseSnapshot: DocumentSnapshot,
    targetSnapshot: DocumentSnapshot,
    profiles: FormattingProfile[],
    payload: PatchPreviewPayload,
    idGenerator?: (prefix: string) => string,
  ): EvaluatePatchResult {
    const profile = resolveDocumentProfile(profiles, targetSnapshot);
    try {
      return this.patchEngine.evaluatePatch({
        baseSnapshot,
        currentSnapshot: targetSnapshot,
        profile,
        operations: payload.operations,
        selectedIndices: payload.selectedIndices,
        maxDiffRatio: payload.maxDiffRatio,
        evidence: payload.evidence,
        glossary: payload.glossary,
        userNoteSourceIds: payload.userNoteSourceIds
          ? new Set(payload.userNoteSourceIds)
          : undefined,
        validVerificationIds: payload.validVerificationIds
          ? new Set(payload.validVerificationIds)
          : undefined,
        idGenerator,
      });
    } catch (err) {
      if (err instanceof PatchApplyError) {
        throw mapPatchError(err);
      }
      throw err;
    }
  }

  public async previewPatch(params: {
    rawBody: unknown;
    caller: CallerContext;
  }): Promise<PatchPreviewHttpResponse> {
    const payload = assertValidPatchPayload(params.rawBody);
    const [{ baseRecord, targetRecord }, profiles] = await Promise.all([
      this.loadBaseAndTargetRevisions(payload.documentId, payload.baseRevision, params.caller),
      this.repo.getInstalledProfiles(),
    ]);

    const evaluated = this.evaluateOrThrow(
      baseRecord.snapshot,
      targetRecord.snapshot,
      profiles,
      payload,
    );

    if (evaluated.status === 'rejected_diff_limit') {
      return {
        status: 'rejected_diff_limit',
        documentId: payload.documentId,
        baseRevision: payload.baseRevision,
        currentRevision: targetRecord.currentRevision,
        diffRatio: evaluated.diffRatio,
        maxDiffRatio: evaluated.maxDiffRatio,
        changedBlocks: evaluated.changedBlocks,
        totalBlocks: evaluated.totalBlocks,
      };
    }

    if (evaluated.status === 'stale') {
      return {
        status: 'stale',
        documentId: payload.documentId,
        baseRevision: payload.baseRevision,
        currentRevision: targetRecord.currentRevision,
        conflictNodes: evaluated.conflictNodes,
        diffRatio: evaluated.diffRatio,
      };
    }

    return {
      status: 'pending',
      documentId: payload.documentId,
      baseRevision: payload.baseRevision,
      currentRevision: targetRecord.currentRevision,
      rebasedRevision: evaluated.rebasedRevision,
      diffRatio: evaluated.diffRatio,
      nextSnapshot: evaluated.applied.snapshot,
      validationPreview: evaluated.validationPreview,
      lintPreview: evaluated.lintPreview,
      comments: evaluated.applied.comments,
    };
  }

  public async applyPatch(params: {
    rawBody: unknown;
    idempotencyKey: string | undefined;
    caller: CallerContext;
  }): Promise<PatchApplyHttpResult> {
    const idempotencyKey = params.idempotencyKey?.trim();
    if (!idempotencyKey) {
      throw new ApiError(400, 'INVALID_REQUEST', 'Missing required Idempotency-Key header.');
    }

    const payload = assertValidPatchPayload(params.rawBody);
    const scopeHash = buildIdempotencyScopeHash(params.caller, this.config.secretHmacKey);
    const existingIdem = await this.repo.getActiveSaveIdempotency(
      scopeHash,
      payload.documentId,
      idempotencyKey,
    );
    const replayParentRev = existingIdem
      ? (existingIdem.parentRevision ?? Math.max(1, existingIdem.revision - 1))
      : undefined;

    const [{ baseRecord, targetRecord }, profiles] = await Promise.all([
      this.loadBaseAndTargetRevisions(
        payload.documentId,
        payload.baseRevision,
        params.caller,
        replayParentRev,
      ),
      this.repo.getInstalledProfiles(),
    ]);

    const evaluated = this.evaluateOrThrow(
      baseRecord.snapshot,
      targetRecord.snapshot,
      profiles,
      payload,
      createDeterministicIdGenerator(`${payload.documentId}:${idempotencyKey}`),
    );

    if (evaluated.status === 'rejected_diff_limit') {
      throw new ApiError(
        422,
        'DIFF_LIMIT_EXCEEDED',
        `Patch modifies ${evaluated.changedBlocks} of ${evaluated.totalBlocks} blocks, exceeding maxDiffRatio (${evaluated.maxDiffRatio}).`,
      );
    }

    if (evaluated.status === 'stale') {
      return {
        statusCode: 409,
        body: {
          code: 'REVISION_CONFLICT',
          message: 'Target blocks were modified after baseRevision; proposal is stale.',
          documentId: payload.documentId,
          baseRevision: payload.baseRevision,
          serverRevision: targetRecord.currentRevision,
          conflictNodes: evaluated.conflictNodes,
        },
      };
    }

    const candidateSnapshot: DocumentSnapshot = {
      ...evaluated.applied.snapshot,
      revision: targetRecord.revision + 1,
      updatedAt: deterministicNextUpdatedAt(targetRecord.snapshot.updatedAt),
    };

    const saveResult = await this.saveService.executeSave({
      rawBody: {
        documentId: payload.documentId,
        baseRevision: targetRecord.revision,
        snapshot: candidateSnapshot,
        attachments: [],
      },
      idempotencyKey,
      caller: params.caller,
    });

    if (saveResult.kind === 'conflict') {
      return {
        statusCode: 409,
        body: {
          code: 'REVISION_CONFLICT',
          message: 'The document changed concurrently while applying the patch.',
          documentId: payload.documentId,
          baseRevision: payload.baseRevision,
          serverRevision: saveResult.body.serverRevision,
          conflictNodes: [],
        },
      };
    }

    return {
      statusCode: saveResult.statusCode,
      body: {
        ...saveResult.body,
        ...(payload.baseRevision !== targetRecord.revision
          ? { rebasedFromRevision: payload.baseRevision }
          : {}),
        validationPreview: evaluated.validationPreview,
        lintPreview: evaluated.lintPreview,
        comments: evaluated.applied.comments,
      },
    };
  }

  public async lintDocument(params: {
    rawBody: unknown;
    caller: CallerContext;
  }): Promise<LintHttpResponse> {
    const payload = assertValidLintPayload(params.rawBody);

    let snapshot: DocumentSnapshot;
    let resolvedRevision: number | undefined;
    if (payload.documentId) {
      const record = await this.repo.getDocumentRevision({
        documentId: payload.documentId,
        revision: payload.revision,
        caller: params.caller,
        hmacKey: this.config.secretHmacKey,
      });
      if (!record) {
        throw new ApiError(
          404,
          'DOCUMENT_NOT_FOUND',
          `Document "${payload.documentId}" was not found.`,
        );
      }
      snapshot = record.snapshot;
      resolvedRevision = record.revision;
    } else {
      try {
        snapshot = migrateSnapshot(payload.snapshot);
      } catch (err) {
        throw new ApiError(
          422,
          'INVALID_DOCUMENT',
          err instanceof Error ? err.message : 'Invalid snapshot payload.',
        );
      }
      resolvedRevision = snapshot.revision;
    }

    const targetNodeIds = payload.targetNodeIds ? new Set(payload.targetNodeIds) : undefined;
    const { issues, autofixedSnapshot } = this.patchEngine.lint(snapshot, {
      katex: payload.katex,
      typograf: payload.typograf,
      spell: payload.spell,
      glossary: payload.glossary,
      targetNodeIds,
      autofixTypography: payload.autofixTypography,
    });

    return {
      ...(payload.documentId ? { documentId: payload.documentId } : {}),
      ...(resolvedRevision !== undefined ? { revision: resolvedRevision } : {}),
      issues,
      ...(autofixedSnapshot ? { autofixedSnapshot } : {}),
    };
  }

  public async getSection(params: {
    rawBody: unknown;
    caller: CallerContext;
  }): Promise<SectionHttpResponse> {
    const payload = assertValidSectionPayload(params.rawBody);
    const [record, profiles] = await Promise.all([
      this.repo.getDocumentRevision({
        documentId: payload.documentId,
        revision: payload.revision,
        caller: params.caller,
        hmacKey: this.config.secretHmacKey,
      }),
      this.repo.getInstalledProfiles(),
    ]);

    if (!record) {
      throw new ApiError(
        404,
        'DOCUMENT_NOT_FOUND',
        `Document "${payload.documentId}" was not found.`,
      );
    }

    const profile = resolveDocumentProfile(profiles, record.snapshot);
    const extracted = this.patchEngine.extractSection(
      record.snapshot,
      profile,
      payload.sectionId,
      { includeNeighbors: payload.includeNeighbors },
    );
    if (!extracted) {
      throw new ApiError(
        404,
        'SECTION_NOT_FOUND',
        `Section "${payload.sectionId}" was not found in document "${payload.documentId}" revision ${record.revision}.`,
      );
    }

    return extracted;
  }

  public async getSnapshot(params: {
    rawBody: unknown;
    caller: CallerContext;
  }): Promise<SnapshotHttpResponse> {
    const payload = assertValidSnapshotPayload(params.rawBody);
    const [record, profiles] = await Promise.all([
      this.repo.getDocumentRevision({
        documentId: payload.documentId,
        revision: payload.revision,
        caller: params.caller,
        hmacKey: this.config.secretHmacKey,
      }),
      payload.includeDiagnostics ? this.repo.getInstalledProfiles() : Promise.resolve([]),
    ]);

    if (!record) {
      throw new ApiError(
        404,
        'DOCUMENT_NOT_FOUND',
        `Document "${payload.documentId}" was not found.`,
      );
    }

    const diagnostics = payload.includeDiagnostics
      ? this.patchEngine.validateDocument(
          record.snapshot,
          resolveDocumentProfile(profiles, record.snapshot),
        )
      : undefined;

    return {
      documentId: record.documentId,
      revision: record.revision,
      currentRevision: record.currentRevision,
      snapshot: record.snapshot,
      ...(diagnostics !== undefined ? { diagnostics } : {}),
    };
  }

  public async getOutline(params: {
    rawBody: unknown;
    caller: CallerContext;
  }): Promise<DocumentOutlineView> {
    const payload = assertValidOutlinePayload(params.rawBody);
    const [record, profiles] = await Promise.all([
      this.repo.getDocumentRevision({
        documentId: payload.documentId,
        revision: payload.revision,
        caller: params.caller,
        hmacKey: this.config.secretHmacKey,
      }),
      this.repo.getInstalledProfiles(),
    ]);

    if (!record) {
      throw new ApiError(
        404,
        'DOCUMENT_NOT_FOUND',
        `Document "${payload.documentId}" was not found.`,
      );
    }

    const profile = resolveDocumentProfile(profiles, record.snapshot);
    return this.patchEngine.extractOutline(
      record.snapshot,
      record.currentRevision,
      profile,
      {
        includeWordCounts: payload.includeWordCounts,
        includeDiagCounts: payload.includeDiagCounts,
      },
    );
  }
}
