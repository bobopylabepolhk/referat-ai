import fs from 'node:fs/promises';
import path from 'node:path';
import type { Pool, PoolClient } from 'pg';
import {
  BUILTIN_PROFILES,
  type DocumentSnapshot,
  type FormattingProfile,
} from '@referat-ai/document-model';
import { ApiError } from '../errors.ts';
import type { CallerContext } from '../security/auth.ts';
import { generateSecret, hashSecret, verifySecret } from '../security/secrets.ts';
import type {
  CreateRenderJobInput,
  DocumentRevisionRecord,
  GetDocumentRevisionInput,
  IDocumentRepository,
  RenderJobRecord,
  RenderJobStatus,
  SavePrecheckInput,
  SavePrecheckResult,
  SaveSuccessBody,
  SaveTransactionInput,
  SaveTransactionResult,
  StoredAttachmentRecord,
} from './repository.ts';

function mapRenderJobRow(row: Record<string, unknown>): RenderJobRecord {
  return {
    jobId: String(row.job_id),
    documentId: String(row.document_id),
    revision: Number(row.revision),
    ownerId: row.owner_id ? String(row.owner_id) : null,
    jobSecretHash: row.job_secret_hash ? String(row.job_secret_hash) : null,
    status: String(row.status) as RenderJobStatus,
    inputHash: String(row.input_hash),
    inputStorageKey: String(row.input_storage_key),
    pdfStorageKey: row.pdf_storage_key ? String(row.pdf_storage_key) : null,
    pdfByteLength: row.pdf_byte_length !== null ? Number(row.pdf_byte_length) : null,
    pdfSha256: row.pdf_sha256 ? String(row.pdf_sha256) : null,
    errorCode: row.error_code ? String(row.error_code) : null,
    errorMessage: row.error_message ? String(row.error_message) : null,
    errorNodeId: row.error_node_id ? String(row.error_node_id) : null,
    createdAt: new Date(String(row.created_at)),
    updatedAt: new Date(String(row.updated_at)),
    expiresAt: new Date(String(row.expires_at)),
  };
}

const PROFILES_CACHE_TTL_MS = 30_000;

export class PostgresDocumentRepository implements IDocumentRepository {
  private readonly pool: Pool;
  private cachedProfiles?: { items: FormattingProfile[]; expiresAtMs: number };

  constructor(pool: Pool) {
    this.pool = pool;
  }

  public async runMigrations(migrationsDir: string): Promise<void> {
    const schemaSql = await fs.readFile(
      path.join(migrationsDir, '001_document_service.sql'),
      'utf8',
    );
    await this.pool.query(schemaSql);

    // Best-effort pgvector extension activation (succeeds on pgvector image)
    try {
      const vecSql = await fs.readFile(
        path.join(migrationsDir, '002_pgvector_extension.sql'),
        'utf8',
      );
      await this.pool.query(vecSql);
    } catch {
      // Ignore if local Postgres lacks vector extension during Milestone 1
    }
  }

  public async seedProfiles(profiles: FormattingProfile[] = BUILTIN_PROFILES): Promise<void> {
    for (const profile of profiles) {
      await this.pool.query(
        `INSERT INTO profiles (id, version, name, spec_jsonb)
         VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (id, version) DO UPDATE
           SET name = EXCLUDED.name,
               spec_jsonb = EXCLUDED.spec_jsonb`,
        [profile.id, profile.version, profile.name, JSON.stringify(profile)],
      );
    }
    this.cachedProfiles = undefined;
  }

  public async getInstalledProfiles(): Promise<FormattingProfile[]> {
    const nowMs = Date.now();
    if (this.cachedProfiles && this.cachedProfiles.expiresAtMs > nowMs) {
      return this.cachedProfiles.items;
    }
    const res = await this.pool.query<{ spec_jsonb: FormattingProfile }>(
      'SELECT spec_jsonb FROM profiles',
    );
    const items = res.rows.length === 0 ? [...BUILTIN_PROFILES] : res.rows.map((r) => r.spec_jsonb);
    this.cachedProfiles = {
      items,
      expiresAtMs: nowMs + PROFILES_CACHE_TTL_MS,
    };
    return items;
  }

  public async getSavePrecheck(input: SavePrecheckInput): Promise<SavePrecheckResult> {
    const docRes = await this.pool.query<{ document_secret_hash: string | null }>(
      'SELECT document_secret_hash FROM documents WHERE document_id = $1',
      [input.documentId],
    );
    const doc = docRes.rows[0];
    if (!doc) {
      return { existingAttachmentIds: new Set() };
    }

    const checkIdempotencyActive = async (): Promise<boolean> => {
      const idemRes = await this.pool.query<{ expires_at: Date }>(
        `SELECT expires_at FROM save_idempotency_keys
         WHERE scope_hash = $1 AND document_id = $2 AND idempotency_key = $3`,
        [input.scopeHash, input.documentId, input.idempotencyKey],
      );
      const row = idemRes.rows[0];
      return Boolean(row && new Date(row.expires_at).getTime() > Date.now());
    };

    const authorized = Boolean(
      doc.document_secret_hash &&
        input.caller.documentSecret &&
        verifySecret(input.caller.documentSecret, doc.document_secret_hash, input.hmacKey),
    );
    if (!authorized) {
      if (await checkIdempotencyActive()) {
        return { existingAttachmentIds: new Set() };
      }
      throw new ApiError(401, 'UNAUTHORIZED', 'Missing or invalid X-Document-Secret.');
    }

    const attRes = await this.pool.query<{ attachment_id: string }>(
      'SELECT attachment_id FROM document_attachments WHERE document_id = $1',
      [input.documentId],
    );
    return {
      existingAttachmentIds: new Set(attRes.rows.map((r) => r.attachment_id)),
    };
  }

  public async getDocumentAttachments(
    documentId: string,
  ): Promise<Map<string, StoredAttachmentRecord>> {
    const res = await this.pool.query<{
      attachment_id: string;
      sha256: string;
      mime_type: 'image/png' | 'image/jpeg';
      byte_length: number;
      original_filename: string;
      storage_key: string;
    }>(
      `SELECT attachment_id, sha256, mime_type, byte_length, original_filename, storage_key
       FROM document_attachments
       WHERE document_id = $1`,
      [documentId],
    );

    const map = new Map<string, StoredAttachmentRecord>();
    for (const row of res.rows) {
      map.set(row.attachment_id, {
        attachmentId: row.attachment_id,
        sha256: row.sha256,
        mimeType: row.mime_type,
        byteLength: row.byte_length,
        originalFilename: row.original_filename,
        storageKey: row.storage_key,
      });
    }
    return map;
  }

  public async getDocumentRevision(
    input: GetDocumentRevisionInput,
  ): Promise<DocumentRevisionRecord | null> {
    const docRes = await this.pool.query<{
      document_id: string;
      current_revision: number;
      document_secret_hash: string | null;
    }>(
      'SELECT document_id, current_revision, document_secret_hash FROM documents WHERE document_id = $1',
      [input.documentId],
    );
    const doc = docRes.rows[0];
    if (!doc) {
      return null;
    }

    if (doc.document_secret_hash) {
      if (
        !input.caller.documentSecret ||
        !verifySecret(input.caller.documentSecret, doc.document_secret_hash, input.hmacKey)
      ) {
        throw new ApiError(401, 'UNAUTHORIZED', 'Valid X-Document-Secret is required.');
      }
    }

    const targetRevision = input.revision ?? doc.current_revision;
    const revRes = await this.pool.query<{ snapshot_jsonb: DocumentSnapshot }>(
      `SELECT snapshot_jsonb
       FROM document_revisions
       WHERE document_id = $1 AND revision = $2`,
      [input.documentId, targetRevision],
    );
    const revRow = revRes.rows[0];
    if (!revRow) {
      throw new ApiError(
        404,
        'REVISION_NOT_FOUND',
        `Revision ${targetRevision} was not found for document "${input.documentId}".`,
      );
    }

    return {
      documentId: doc.document_id,
      currentRevision: doc.current_revision,
      revision: targetRevision,
      snapshot: revRow.snapshot_jsonb,
    };
  }

  public async getActiveSaveIdempotency(
    scopeHash: string,
    documentId: string,
    idempotencyKey: string,
  ): Promise<SaveSuccessBody | null> {
    const res = await this.pool.query<{
      response_jsonb: SaveSuccessBody;
      expires_at: Date;
    }>(
      `SELECT response_jsonb, expires_at
       FROM save_idempotency_keys
       WHERE scope_hash = $1 AND document_id = $2 AND idempotency_key = $3`,
      [scopeHash, documentId, idempotencyKey],
    );
    const row = res.rows[0];
    if (!row || new Date(row.expires_at).getTime() <= Date.now()) {
      return null;
    }
    return row.response_jsonb;
  }

  public async verifyDocumentAccessForRender(
    documentId: string,
    caller: CallerContext,
    hmacKey: string,
  ): Promise<void> {
    const res = await this.pool.query<{
      document_id: string;
      document_secret_hash: string | null;
    }>(
      'SELECT document_id, document_secret_hash FROM documents WHERE document_id = $1',
      [documentId],
    );
    const doc = res.rows[0];
    if (!doc) {
      return;
    }

    if (doc.document_secret_hash) {
      if (
        !caller.documentSecret ||
        !verifySecret(caller.documentSecret, doc.document_secret_hash, hmacKey)
      ) {
        throw new ApiError(401, 'UNAUTHORIZED', 'Valid X-Document-Secret is required.');
      }
    }
  }

  private async withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  public async saveRevisionTransaction(
    input: SaveTransactionInput,
  ): Promise<SaveTransactionResult> {
    return this.withTransaction(async (client) => {
      // 0. Serialize concurrent initial creates / idempotency checks for the same documentId
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        input.documentId,
      ]);

      // 1. Check idempotency record inside transaction
      const idemRes = await client.query<{
        request_hash: string;
        status_code: number;
        response_jsonb: SaveSuccessBody;
        expires_at: Date;
      }>(
        `SELECT request_hash, status_code, response_jsonb, expires_at
         FROM save_idempotency_keys
         WHERE scope_hash = $1 AND document_id = $2 AND idempotency_key = $3
         FOR UPDATE`,
        [input.scopeHash, input.documentId, input.idempotencyKey],
      );

      const existingIdem = idemRes.rows[0];
      if (existingIdem) {
        if (new Date(existingIdem.expires_at).getTime() > Date.now()) {
          if (existingIdem.request_hash !== input.requestHash) {
            throw new ApiError(
              409,
              'IDEMPOTENCY_CONFLICT',
              'The idempotency key has already been used with different content.',
            );
          }
          return {
            kind: 'replayed',
            statusCode: existingIdem.status_code,
            body: existingIdem.response_jsonb,
          };
        }
        await client.query(
          `DELETE FROM save_idempotency_keys
           WHERE scope_hash = $1 AND document_id = $2 AND idempotency_key = $3`,
          [input.scopeHash, input.documentId, input.idempotencyKey],
        );
      }

      // 2. Lock document row if it exists
      const docRes = await client.query<{
        document_id: string;
        owner_id: string | null;
        current_revision: number;
        document_secret_hash: string | null;
      }>(
        `SELECT document_id, owner_id, current_revision, document_secret_hash
         FROM documents
         WHERE document_id = $1
         FOR UPDATE`,
        [input.documentId],
      );

      const doc = docRes.rows[0];
      let isCreated = false;
      let generatedSecret: string | undefined;
      let parentRevision: number | null = null;
      let newRevision: number;
      let createdBy: string | null = null;

      if (!doc) {
        if (input.baseRevision !== null && input.baseRevision !== 0) {
          throw new ApiError(
            404,
            'DOCUMENT_NOT_FOUND',
            'The document does not exist and baseRevision was non-zero.',
          );
        }
        isCreated = true;
        newRevision = 1;

        generatedSecret = generateSecret();
        const secretHash = hashSecret(generatedSecret, input.hmacKey);

        await client.query(
          `INSERT INTO documents (document_id, owner_id, current_revision, document_secret_hash)
           VALUES ($1, NULL, $2, $3)`,
          [input.documentId, newRevision, secretHash],
        );
      } else {
        // Authorize caller on existing document
        if (
          !doc.document_secret_hash ||
          !input.caller.documentSecret ||
          !verifySecret(input.caller.documentSecret, doc.document_secret_hash, input.hmacKey)
        ) {
          throw new ApiError(401, 'UNAUTHORIZED', 'Missing or invalid X-Document-Secret.');
        }

        // Optimistic concurrency check
        if (input.baseRevision !== doc.current_revision) {
          const currentRevRes = await client.query<{ snapshot_jsonb: DocumentSnapshot }>(
            `SELECT snapshot_jsonb
             FROM document_revisions
             WHERE document_id = $1 AND revision = $2`,
            [input.documentId, doc.current_revision],
          );
          return {
            kind: 'conflict',
            serverRevision: doc.current_revision,
            currentSnapshot: currentRevRes.rows[0].snapshot_jsonb,
          };
        }

        parentRevision = doc.current_revision;
        newRevision = parentRevision + 1;

        await client.query(
          `UPDATE documents
           SET current_revision = $2, updated_at = NOW()
           WHERE document_id = $1`,
          [input.documentId, newRevision],
        );
      }

      // 3. Persist new attachments & link revision_attachments
      for (const att of input.attachments.values()) {
        const storageKey = `attachments/${input.documentId}/${att.id}`;
        await input.persistAttachment(storageKey, att.bytes);
        await client.query(
          `INSERT INTO document_attachments
             (document_id, attachment_id, sha256, mime_type, byte_length, original_filename, storage_key)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (document_id, attachment_id) DO NOTHING`,
          [
            input.documentId,
            att.id,
            att.sha256,
            att.mimeType,
            att.byteLength,
            att.originalFilename,
            storageKey,
          ],
        );
      }

      // 4. Insert immutable revision
      const storedSnapshot: DocumentSnapshot = {
        ...input.snapshot,
        revision: newRevision,
      };

      await client.query(
        `INSERT INTO document_revisions
           (document_id, revision, parent_revision, snapshot_jsonb, snapshot_hash, profile_id, profile_version, created_by)
         VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8)`,
        [
          input.documentId,
          newRevision,
          parentRevision,
          JSON.stringify(storedSnapshot),
          input.snapshotHash,
          input.snapshot.profileId,
          input.snapshot.profileVersion,
          createdBy,
        ],
      );

      for (const attRef of input.snapshot.attachments) {
        await client.query(
          `INSERT INTO revision_attachments (document_id, revision, attachment_id)
           VALUES ($1, $2, $3)
           ON CONFLICT DO NOTHING`,
          [input.documentId, newRevision, attRef.id],
        );
      }

      const savedAt = new Date().toISOString();
      const statusCode: 200 | 201 = isCreated ? 201 : 200;
      const responseBody: SaveSuccessBody = {
        documentId: input.documentId,
        revision: newRevision,
        parentRevision,
        snapshotHash: input.snapshotHash,
        profileId: input.snapshot.profileId,
        profileVersion: input.snapshot.profileVersion,
        savedAt,
        state: 'saved',
      };

      // 5. Store idempotency record without plaintext documentSecret
      await client.query(
        `INSERT INTO save_idempotency_keys
           (scope_hash, document_id, idempotency_key, request_hash, status_code, response_jsonb, resulting_revision, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)`,
        [
          input.scopeHash,
          input.documentId,
          input.idempotencyKey,
          input.requestHash,
          statusCode,
          JSON.stringify(responseBody),
          newRevision,
          input.idempotencyExpiresAt,
        ],
      );

      return {
        kind: 'saved',
        statusCode,
        body: generatedSecret
          ? { ...responseBody, documentSecret: generatedSecret }
          : responseBody,
      };
    });
  }

  public async createRenderJob(input: CreateRenderJobInput): Promise<RenderJobRecord> {
    const res = await this.pool.query(
      `INSERT INTO render_jobs
         (job_id, document_id, revision, owner_id, job_secret_hash, status, input_hash, input_storage_key, expires_at)
       VALUES ($1, $2, $3, $4, $5, 'queued', $6, $7, $8)
       RETURNING *`,
      [
        input.jobId,
        input.documentId,
        input.revision,
        input.ownerId,
        input.jobSecretHash,
        input.inputHash,
        input.inputStorageKey,
        input.expiresAt,
      ],
    );
    return mapRenderJobRow(res.rows[0]);
  }

  public async getRenderJob(jobId: string): Promise<RenderJobRecord | null> {
    const res = await this.pool.query(
      `SELECT * FROM render_jobs WHERE job_id = $1 AND expires_at > NOW()`,
      [jobId],
    );
    if (res.rows.length === 0) return null;
    return mapRenderJobRow(res.rows[0]);
  }

  public async markRenderJobProcessing(jobId: string): Promise<RenderJobRecord | null> {
    const res = await this.pool.query(
      `UPDATE render_jobs
       SET status = 'processing', updated_at = NOW()
       WHERE job_id = $1 AND expires_at > NOW()
       RETURNING *`,
      [jobId],
    );
    if (res.rows.length === 0) return null;
    return mapRenderJobRow(res.rows[0]);
  }

  public async markRenderJobSucceeded(
    jobId: string,
    result: { pdfStorageKey: string; pdfByteLength: number; pdfSha256: string },
  ): Promise<void> {
    await this.pool.query(
      `UPDATE render_jobs
       SET status = 'succeeded',
           pdf_storage_key = $2,
           pdf_byte_length = $3,
           pdf_sha256 = $4,
           error_code = NULL,
           error_message = NULL,
           error_node_id = NULL,
           updated_at = NOW()
       WHERE job_id = $1`,
      [jobId, result.pdfStorageKey, result.pdfByteLength, result.pdfSha256],
    );
  }

  public async markRenderJobFailed(
    jobId: string,
    error: { code: string; message: string; nodeId?: string },
  ): Promise<void> {
    await this.pool.query(
      `UPDATE render_jobs
       SET status = 'failed',
           error_code = $2,
           error_message = $3,
           error_node_id = $4,
           updated_at = NOW()
       WHERE job_id = $1`,
      [jobId, error.code, error.message, error.nodeId ?? null],
    );
  }

  public async deleteExpiredRecords(now: Date): Promise<{ deletedJobIds: string[] }> {
    await this.pool.query('DELETE FROM save_idempotency_keys WHERE expires_at <= $1', [now]);
    const deletedRes = await this.pool.query<{ job_id: string }>(
      `DELETE FROM render_jobs
       WHERE expires_at <= $1
       RETURNING job_id`,
      [now],
    );
    return {
      deletedJobIds: deletedRes.rows.map((row) => row.job_id),
    };
  }
}
