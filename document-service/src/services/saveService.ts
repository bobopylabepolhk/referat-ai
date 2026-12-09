import type { AppConfig } from '../config.ts';
import { ApiError } from '../errors.ts';
import type { IDocumentRepository, SaveSuccessBody } from '../model/repository.ts';
import type { CallerContext } from '../security/auth.ts';
import { canonicalSnapshotHash, sha256HexNode } from '../security/secrets.ts';
import type { IArtifactStore } from '../storage/artifactStore.ts';
import { assertValidSavePayload } from '../validation/schemas.ts';
import {
  validateAndDecodeAttachments,
  validateSemanticSnapshot,
} from '../validation/semantic.ts';

export type SaveHttpResult =
  | {
      kind: 'ok';
      statusCode: number;
      body: SaveSuccessBody;
    }
  | {
      kind: 'conflict';
      statusCode: 409;
      body: {
        code: 'REVISION_CONFLICT';
        message: string;
        documentId: string;
        clientBaseRevision: number | null;
        serverRevision: number;
        currentSnapshot: unknown;
      };
    };

export function buildIdempotencyScopeHash(caller: CallerContext, hmacKey: string): string {
  const scopeKey = caller.documentSecret ?? 'anonymous';
  return sha256HexNode(`${hmacKey}:${scopeKey}`);
}

export class SaveService {
  private readonly repo: IDocumentRepository;
  private readonly artifactStore: IArtifactStore;
  private readonly config: AppConfig;

  constructor(deps: {
    repo: IDocumentRepository;
    artifactStore: IArtifactStore;
    config: AppConfig;
  }) {
    this.repo = deps.repo;
    this.artifactStore = deps.artifactStore;
    this.config = deps.config;
  }

  public async executeSave(params: {
    rawBody: unknown;
    idempotencyKey: string | undefined;
    caller: CallerContext;
  }): Promise<SaveHttpResult> {
    const idempotencyKey = params.idempotencyKey?.trim();
    if (!idempotencyKey) {
      throw new ApiError(400, 'INVALID_REQUEST', 'Missing required Idempotency-Key header.');
    }

    const payload = assertValidSavePayload(params.rawBody);
    const scopeHash = buildIdempotencyScopeHash(params.caller, this.config.secretHmacKey);
    const [{ existingAttachmentIds }, profiles] = await Promise.all([
      this.repo.getSavePrecheck({
        documentId: payload.documentId,
        caller: params.caller,
        idempotencyKey,
        scopeHash,
        hmacKey: this.config.secretHmacKey,
      }),
      this.repo.getInstalledProfiles(),
    ]);

    const decodedAttachments = validateAndDecodeAttachments(
      payload.attachments,
      payload.snapshot,
      existingAttachmentIds,
      this.config.maxDecodedAttachmentBytes,
    );

    const { snapshot } = validateSemanticSnapshot(
      payload.documentId,
      payload.snapshot,
      profiles,
      { requireStrictExportValidity: false },
    );

    const snapshotHash = canonicalSnapshotHash(snapshot);
    const sortedAttachments = [...payload.attachments]
      .map((a) => ({
        id: a.id,
        sha256: a.sha256.toLowerCase(),
        byteLength: a.byteLength,
      }))
      .sort((a, b) => a.id.localeCompare(b.id));

    const requestHash = sha256HexNode(
      JSON.stringify({
        documentId: payload.documentId,
        baseRevision: payload.baseRevision,
        snapshotHash,
        attachments: sortedAttachments,
      }),
    );

    const idempotencyExpiresAt = new Date(Date.now() + this.config.idempotencyRetentionMs);

    const txResult = await this.repo.saveRevisionTransaction({
      documentId: payload.documentId,
      baseRevision: payload.baseRevision,
      snapshot,
      snapshotHash,
      attachments: decodedAttachments,
      caller: params.caller,
      idempotencyKey,
      scopeHash,
      requestHash,
      idempotencyExpiresAt,
      hmacKey: this.config.secretHmacKey,
      persistAttachment: (storageKey, bytes) =>
        this.artifactStore.putAttachment(storageKey, bytes),
    });

    if (txResult.kind === 'conflict') {
      return {
        kind: 'conflict',
        statusCode: 409,
        body: {
          code: 'REVISION_CONFLICT',
          message: 'The document was changed after the client loaded it.',
          documentId: payload.documentId,
          clientBaseRevision: payload.baseRevision,
          serverRevision: txResult.serverRevision,
          currentSnapshot: txResult.currentSnapshot,
        },
      };
    }

    return {
      kind: 'ok',
      statusCode: txResult.statusCode,
      body: txResult.body,
    };
  }
}
