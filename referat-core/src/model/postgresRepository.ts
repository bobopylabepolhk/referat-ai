import fs from 'node:fs/promises';
import path from 'node:path';
import type { Pool, PoolClient } from 'pg';
import type { SourceRecord } from '@referat-ai/document-model';
import { intersectAllowedSources } from './memoryRepository.ts';
import type {
  CompleteSourceIngestInput,
  CreateMemoryInput,
  CreateProjectInput,
  CreateProposalInput,
  CreateSourceInput,
  CreateTokenInput,
  CreateVerificationInput,
  IReferatRepository,
  UpdateBriefInput,
  UpdateMemoryInput,
  UpsertWorkIntentInput,
} from './repository.ts';
import type {
  AgentProposalRecord,
  AgentTokenRecord,
  BriefObjective,
  MemoryCategory,
  PaperBrief,
  PaperRequirements,
  ProjectMemoryRecord,
  ProjectRecord,
  ProjectSourceRecord,
  ProposalStatus,
  SearchExcerptHit,
  SourceExcerptRecord,
  SourceKind,
  SourceVerificationRecord,
  TokenBudgetPolicy,
  TokenContextPack,
  TokenScope,
  VettingStatus,
  WorkIntentRecord,
  WorkIntentStatus,
} from '../types/domain.ts';

function toIso(val: unknown): string {
  return val instanceof Date ? val.toISOString() : new Date(String(val)).toISOString();
}

function parseVectorLiteral(raw: unknown): number[] {
  if (Array.isArray(raw)) {
    return raw.map((n) => Number(n));
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim().replace(/^\[|\]$/g, '');
    if (!trimmed) return [];
    return trimmed.split(',').map((s) => Number(s));
  }
  return [];
}

function formatVectorLiteral(vec: readonly number[]): string {
  return `[${vec.join(',')}]`;
}

function mapProjectRow(row: Record<string, unknown>): ProjectRecord {
  return {
    id: String(row.id),
    ownerId: String(row.owner_id),
    documentId: String(row.document_id),
    documentSecret: row.document_secret ? String(row.document_secret) : null,
    title: String(row.title),
    createdAt: toIso(row.created_at),
  };
}

function mapBriefRow(row: Record<string, unknown>): PaperBrief {
  return {
    projectId: String(row.project_id),
    paperType: String(row.paper_type) as PaperBrief['paperType'],
    language: 'ru',
    topic: String(row.topic ?? ''),
    objectOfStudy: String(row.object_of_study ?? ''),
    subjectOfStudy: String(row.subject_of_study ?? ''),
    aim: String(row.aim ?? ''),
    objectives: (row.objectives_jsonb ?? []) as BriefObjective[],
    findingsSummary: String(row.findings_summary ?? ''),
    requirements: (row.requirements_jsonb ?? {}) as PaperRequirements,
    updatedAt: toIso(row.updated_at),
  };
}

function mapSourceRow(row: Record<string, unknown>): ProjectSourceRecord {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    sourceKind: String(row.source_kind) as SourceKind,
    sourceRecord: row.source_record_jsonb as SourceRecord,
    storageKey: row.storage_key ? String(row.storage_key) : null,
    mimeType: row.mime_type ? String(row.mime_type) : null,
    sha256: row.sha256 ? String(row.sha256) : null,
    pageCount: row.page_count !== null && row.page_count !== undefined ? Number(row.page_count) : null,
    ocrUsed: Boolean(row.ocr_used),
    ingestStatus: String(row.ingest_status) as ProjectSourceRecord['ingestStatus'],
    ingestError: row.ingest_error ? String(row.ingest_error) : null,
    warnings: Array.isArray(row.warnings_jsonb) ? row.warnings_jsonb.map(String) : [],
    vettingStatus: String(row.vetting_status) as VettingStatus,
    userNote: String(row.user_note ?? ''),
    createdAt: toIso(row.created_at),
  };
}

function mapMemoryRow(row: Record<string, unknown>): ProjectMemoryRecord {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    category: String(row.category) as MemoryCategory,
    content: String(row.content),
    rationale: String(row.rationale ?? ''),
    origin: String(row.origin) as ProjectMemoryRecord['origin'],
    pinned: Boolean(row.pinned),
    reviewed: Boolean(row.reviewed),
    createdAt: toIso(row.created_at),
  };
}

function mapWorkIntentRow(row: Record<string, unknown>): WorkIntentRecord {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    objectiveId: row.objective_id ? String(row.objective_id) : null,
    targetSectionId: row.target_section_id ? String(row.target_section_id) : null,
    title: String(row.title),
    status: String(row.status) as WorkIntentStatus,
    triedQueries: Array.isArray(row.tried_queries_jsonb)
      ? row.tried_queries_jsonb.map(String)
      : [],
    lastProposalId: row.last_proposal_id ? String(row.last_proposal_id) : null,
    notes: String(row.notes ?? ''),
    updatedAt: toIso(row.updated_at),
  };
}

function mapTokenRow(row: Record<string, unknown>): AgentTokenRecord {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    userId: String(row.user_id),
    label: String(row.label),
    tokenHash: String(row.token_hash),
    scopes: Array.isArray(row.scopes) ? (row.scopes as TokenScope[]) : [],
    contextPack: row.context_pack_jsonb as TokenContextPack,
    budget: row.budget_jsonb as TokenBudgetPolicy,
    toolCallsWindowStart: toIso(row.tool_calls_window_start),
    toolCallsInWindow: Number(row.tool_calls_in_window),
    proposalsUsed: Number(row.proposals_used),
    renderChecksUsed: Number(row.render_checks_used),
    consecutiveFailures: Number(row.consecutive_failures),
    expiresAt: toIso(row.expires_at),
    revokedAt: row.revoked_at ? toIso(row.revoked_at) : null,
    createdAt: toIso(row.created_at),
  };
}

function mapProposalRow(row: Record<string, unknown>): AgentProposalRecord {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    documentId: String(row.document_id),
    baseRevision: Number(row.base_revision),
    rebasedRevision:
      row.rebased_revision !== null && row.rebased_revision !== undefined
        ? Number(row.rebased_revision)
        : null,
    idempotencyKey: row.idempotency_key ? String(row.idempotency_key) : null,
    agentLabel: String(row.agent_label),
    tokenId: row.token_id ? String(row.token_id) : null,
    summary: String(row.summary),
    rationale: String(row.rationale ?? ''),
    operations: row.operations_jsonb as AgentProposalRecord['operations'],
    evidence: (row.evidence_jsonb ?? []) as AgentProposalRecord['evidence'],
    conflictNodes: Array.isArray(row.conflict_nodes_jsonb)
      ? row.conflict_nodes_jsonb.map(String)
      : [],
    validationPreview: (row.validation_preview_jsonb ?? []) as AgentProposalRecord['validationPreview'],
    lintPreview: (row.lint_preview_jsonb ?? []) as AgentProposalRecord['lintPreview'],
    status: String(row.status) as ProposalStatus,
    userFeedback: row.user_feedback ? String(row.user_feedback) : null,
    createdAt: toIso(row.created_at),
  };
}

function mapVerificationRow(row: Record<string, unknown>): SourceVerificationRecord {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    sourceId: String(row.source_id),
    quoteText: String(row.quote_text),
    claimedPage:
      row.claimed_page !== null && row.claimed_page !== undefined ? Number(row.claimed_page) : null,
    verified: Boolean(row.verified),
    exact: Boolean(row.exact),
    matchScore: Number(row.match_score),
    matchMethod: String(row.match_method),
    pageNumber:
      row.page_number !== null && row.page_number !== undefined ? Number(row.page_number) : null,
    snippet: row.snippet ? String(row.snippet) : null,
    bbox: (row.bbox_jsonb ?? null) as number[][] | null,
    createdAt: toIso(row.created_at),
  };
}

export class PostgresReferatRepository implements IReferatRepository {
  private readonly pool: Pool;

  constructor(pool: Pool) {
    this.pool = pool;
  }

  public async runMigrations(migrationsDir: string): Promise<void> {
    const files = (await fs.readdir(migrationsDir))
      .filter((f) => f.endsWith('.sql'))
      .sort();
    for (const file of files) {
      const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
      await this.pool.query(sql);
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

  public async createProject(
    input: CreateProjectInput,
  ): Promise<{ project: ProjectRecord; brief: PaperBrief }> {
    return this.withTransaction(async (client) => {
      const projRes = await client.query<Record<string, unknown>>(
        `INSERT INTO projects (id, owner_id, document_id, document_secret, title)
         VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5)
         RETURNING *`,
        [input.id ?? null, input.ownerId, input.documentId, input.documentSecret, input.title],
      );
      const projRow = projRes.rows[0];
      if (!projRow) throw new Error('Failed to insert project row');
      const project = mapProjectRow(projRow);

      const briefRes = await client.query<Record<string, unknown>>(
        `INSERT INTO paper_briefs (project_id, paper_type, language, topic)
         VALUES ($1, $2, 'ru', $3)
         RETURNING *`,
        [project.id, input.paperType, input.topic ?? input.title],
      );
      const briefRow = briefRes.rows[0];
      if (!briefRow) throw new Error('Failed to insert paper_briefs row');
      return { project, brief: mapBriefRow(briefRow) };
    });
  }

  public async getProject(projectId: string): Promise<ProjectRecord | null> {
    const res = await this.pool.query<Record<string, unknown>>(
      'SELECT * FROM projects WHERE id = $1',
      [projectId],
    );
    return res.rows[0] ? mapProjectRow(res.rows[0]) : null;
  }

  public async listProjects(ownerId?: string): Promise<ProjectRecord[]> {
    const res = ownerId
      ? await this.pool.query<Record<string, unknown>>(
          'SELECT * FROM projects WHERE owner_id = $1 ORDER BY created_at DESC',
          [ownerId],
        )
      : await this.pool.query<Record<string, unknown>>(
          'SELECT * FROM projects ORDER BY created_at DESC',
        );
    return res.rows.map(mapProjectRow);
  }

  public async getBrief(projectId: string): Promise<PaperBrief | null> {
    const res = await this.pool.query<Record<string, unknown>>(
      'SELECT * FROM paper_briefs WHERE project_id = $1',
      [projectId],
    );
    return res.rows[0] ? mapBriefRow(res.rows[0]) : null;
  }

  public async updateBrief(
    projectId: string,
    patch: UpdateBriefInput,
  ): Promise<PaperBrief | null> {
    const res = await this.pool.query<Record<string, unknown>>(
      `UPDATE paper_briefs
       SET paper_type = COALESCE($2, paper_type),
           topic = COALESCE($3, topic),
           object_of_study = COALESCE($4, object_of_study),
           subject_of_study = COALESCE($5, subject_of_study),
           aim = COALESCE($6, aim),
           objectives_jsonb = COALESCE($7::jsonb, objectives_jsonb),
           findings_summary = COALESCE($8, findings_summary),
           requirements_jsonb = COALESCE($9::jsonb, requirements_jsonb),
           updated_at = NOW()
       WHERE project_id = $1
       RETURNING *`,
      [
        projectId,
        patch.paperType ?? null,
        patch.topic ?? null,
        patch.objectOfStudy ?? null,
        patch.subjectOfStudy ?? null,
        patch.aim ?? null,
        patch.objectives ? JSON.stringify(patch.objectives) : null,
        patch.findingsSummary ?? null,
        patch.requirements ? JSON.stringify(patch.requirements) : null,
      ],
    );
    return res.rows[0] ? mapBriefRow(res.rows[0]) : null;
  }

  public async createSource(input: CreateSourceInput): Promise<ProjectSourceRecord> {
    const res = await this.pool.query<Record<string, unknown>>(
      `INSERT INTO project_sources (
         id, project_id, source_kind, source_record_jsonb, storage_key, mime_type,
         sha256, ingest_status, vetting_status, user_note
       )
       VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [
        input.id ?? null,
        input.projectId,
        input.sourceKind,
        JSON.stringify(input.sourceRecord),
        input.storageKey,
        input.mimeType,
        input.sha256,
        input.ingestStatus,
        input.vettingStatus,
        input.userNote,
      ],
    );
    const row = res.rows[0];
    if (!row) throw new Error('Failed to insert project_sources row');
    return mapSourceRow(row);
  }

  public async getSource(
    projectId: string,
    sourceId: string,
  ): Promise<ProjectSourceRecord | null> {
    const res = await this.pool.query<Record<string, unknown>>(
      'SELECT * FROM project_sources WHERE project_id = $1 AND id = $2',
      [projectId, sourceId],
    );
    return res.rows[0] ? mapSourceRow(res.rows[0]) : null;
  }

  public async listSources(
    projectId: string,
    filter?: {
      vettingStatus?: VettingStatus;
      kind?: SourceKind;
      allowedSourceIds?: readonly string[] | null;
    },
  ): Promise<ProjectSourceRecord[]> {
    if (filter?.allowedSourceIds && filter.allowedSourceIds.length === 0) {
      return [];
    }
    const res = await this.pool.query<Record<string, unknown>>(
      `SELECT * FROM project_sources
       WHERE project_id = $1
         AND ($2::text IS NULL OR vetting_status = $2)
         AND ($3::text IS NULL OR source_kind = $3)
         AND ($4::uuid[] IS NULL OR id = ANY($4))
       ORDER BY created_at ASC`,
      [
        projectId,
        filter?.vettingStatus ?? null,
        filter?.kind ?? null,
        filter?.allowedSourceIds ? [...filter.allowedSourceIds] : null,
      ],
    );
    return res.rows.map(mapSourceRow);
  }

  public async updateSource(
    projectId: string,
    sourceId: string,
    patch: {
      vettingStatus?: VettingStatus;
      userNote?: string;
      sourceRecord?: SourceRecord;
    },
  ): Promise<ProjectSourceRecord | null> {
    const res = await this.pool.query<Record<string, unknown>>(
      `UPDATE project_sources
       SET vetting_status = COALESCE($3, vetting_status),
           user_note = COALESCE($4, user_note),
           source_record_jsonb = COALESCE($5::jsonb, source_record_jsonb)
       WHERE project_id = $1 AND id = $2
       RETURNING *`,
      [
        projectId,
        sourceId,
        patch.vettingStatus ?? null,
        patch.userNote ?? null,
        patch.sourceRecord ? JSON.stringify(patch.sourceRecord) : null,
      ],
    );
    return res.rows[0] ? mapSourceRow(res.rows[0]) : null;
  }

  public async deleteSource(projectId: string, sourceId: string): Promise<boolean> {
    const res = await this.pool.query(
      'DELETE FROM project_sources WHERE project_id = $1 AND id = $2',
      [projectId, sourceId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  public async markSourceIngestProcessing(projectId: string, sourceId: string): Promise<void> {
    await this.pool.query(
      `UPDATE project_sources
       SET ingest_status = 'processing', ingest_error = NULL
       WHERE project_id = $1 AND id = $2`,
      [projectId, sourceId],
    );
  }

  public async completeSourceIngest(
    input: CompleteSourceIngestInput,
  ): Promise<ProjectSourceRecord | null> {
    return this.withTransaction(async (client) => {
      await client.query(
        'DELETE FROM source_excerpts WHERE project_id = $1 AND source_id = $2',
        [input.projectId, input.sourceId],
      );

      for (const item of input.excerpts) {
        await client.query(
          `INSERT INTO source_excerpts (
             source_id, project_id, chunk_index, page_number, section_heading,
             headings, char_start, char_end, text, embedding, bbox_jsonb
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::vector, $11::jsonb)`,
          [
            input.sourceId,
            input.projectId,
            item.chunkIndex,
            item.pageNumber,
            item.sectionHeading,
            item.headings,
            item.charStart,
            item.charEnd,
            item.text,
            formatVectorLiteral(item.embedding),
            item.bbox ? JSON.stringify(item.bbox) : null,
          ],
        );
      }

      const res = await client.query<Record<string, unknown>>(
        `UPDATE project_sources
         SET source_record_jsonb = $3::jsonb,
             sha256 = $4,
             mime_type = $5,
             page_count = $6,
             ocr_used = $7,
             ingest_status = 'ready',
             ingest_error = NULL,
             warnings_jsonb = $8::jsonb
         WHERE project_id = $1 AND id = $2
         RETURNING *`,
        [
          input.projectId,
          input.sourceId,
          JSON.stringify(input.sourceRecord),
          input.sha256,
          input.mimeType,
          input.pageCount,
          input.ocrUsed,
          JSON.stringify(input.warnings),
        ],
      );
      return res.rows[0] ? mapSourceRow(res.rows[0]) : null;
    });
  }

  public async failSourceIngest(
    projectId: string,
    sourceId: string,
    errorMessage: string,
  ): Promise<void> {
    await this.pool.query(
      `UPDATE project_sources
       SET ingest_status = 'failed', ingest_error = $3
       WHERE project_id = $1 AND id = $2`,
      [projectId, sourceId, errorMessage],
    );
  }

  public async searchVettedExcerpts(params: {
    projectId: string;
    query: string;
    queryEmbedding: number[] | null;
    mode: 'hybrid' | 'lexical' | 'semantic';
    allowedSourceIds: readonly string[] | null;
    requestedSourceIds?: readonly string[];
    limit: number;
  }): Promise<SearchExcerptHit[]> {
    const effectiveFilter = intersectAllowedSources(
      params.allowedSourceIds,
      params.requestedSourceIds,
    );
    if (effectiveFilter !== null && effectiveFilter.length === 0) {
      return [];
    }

    const effectiveMode =
      params.mode === 'hybrid' && !params.queryEmbedding ? 'lexical' : params.mode;

    if (effectiveMode === 'lexical') {
      const res = await this.pool.query<Record<string, unknown>>(
        `WITH query_fts AS (
           SELECT (
             websearch_to_tsquery('russian', $2) || websearch_to_tsquery('simple', $2)
           ) AS tsq
         ),
         lexical AS (
           SELECT e.id,
                  ROW_NUMBER() OVER (ORDER BY ts_rank_cd(e.tsv, q.tsq) DESC) AS rank_lex
           FROM source_excerpts e
           JOIN project_sources s ON s.id = e.source_id
           CROSS JOIN query_fts q
           WHERE e.project_id = $1
             AND s.vetting_status = 'vetted'
             AND ($3::uuid[] IS NULL OR e.source_id = ANY($3))
             AND e.tsv @@ q.tsq
           LIMIT 30
         )
         SELECT e.id, e.source_id, e.chunk_index, e.page_number, e.section_heading,
                e.headings, e.text, e.bbox_jsonb,
                (1.0 / (60 + l.rank_lex)) AS rrf_score
         FROM source_excerpts e
         JOIN lexical l ON l.id = e.id
         ORDER BY rrf_score DESC
         LIMIT $4`,
        [params.projectId, params.query, effectiveFilter, params.limit],
      );
      return res.rows.map((row) => ({
        excerptId: String(row.id),
        sourceId: String(row.source_id),
        chunkIndex: Number(row.chunk_index),
        pageNumber: Number(row.page_number),
        sectionHeading: row.section_heading ? String(row.section_heading) : null,
        headings: Array.isArray(row.headings) ? row.headings.map(String) : [],
        text: String(row.text),
        bbox: (row.bbox_jsonb ?? null) as number[][] | null,
        score: Number(row.rrf_score),
      }));
    }

    if (effectiveMode === 'semantic' && params.queryEmbedding) {
      const vecLiteral = formatVectorLiteral(params.queryEmbedding);
      const res = await this.pool.query<Record<string, unknown>>(
        `WITH semantic AS (
           SELECT e.id,
                  ROW_NUMBER() OVER (ORDER BY e.embedding <=> $3::vector) AS rank_sem
           FROM source_excerpts e
           JOIN project_sources s ON s.id = e.source_id
           WHERE e.project_id = $1
             AND s.vetting_status = 'vetted'
             AND ($2::uuid[] IS NULL OR e.source_id = ANY($2))
           ORDER BY e.embedding <=> $3::vector
           LIMIT 30
         )
         SELECT e.id, e.source_id, e.chunk_index, e.page_number, e.section_heading,
                e.headings, e.text, e.bbox_jsonb,
                (1.0 / (60 + sem.rank_sem)) AS rrf_score
         FROM source_excerpts e
         JOIN semantic sem ON sem.id = e.id
         ORDER BY rrf_score DESC
         LIMIT $4`,
        [params.projectId, effectiveFilter, vecLiteral, params.limit],
      );
      return res.rows.map((row) => ({
        excerptId: String(row.id),
        sourceId: String(row.source_id),
        chunkIndex: Number(row.chunk_index),
        pageNumber: Number(row.page_number),
        sectionHeading: row.section_heading ? String(row.section_heading) : null,
        headings: Array.isArray(row.headings) ? row.headings.map(String) : [],
        text: String(row.text),
        bbox: (row.bbox_jsonb ?? null) as number[][] | null,
        score: Number(row.rrf_score),
      }));
    }

    const vecLiteral = formatVectorLiteral(params.queryEmbedding ?? []);
    const res = await this.pool.query<Record<string, unknown>>(
      `WITH query_fts AS (
         SELECT (
           websearch_to_tsquery('russian', $2) || websearch_to_tsquery('simple', $2)
         ) AS tsq
       ),
       lexical AS (
         SELECT e.id,
                ROW_NUMBER() OVER (
                  ORDER BY ts_rank_cd(e.tsv, q.tsq) DESC
                ) AS rank_lex
         FROM source_excerpts e
         JOIN project_sources s ON s.id = e.source_id
         CROSS JOIN query_fts q
         WHERE e.project_id = $1
           AND s.vetting_status = 'vetted'
           AND ($3::uuid[] IS NULL OR e.source_id = ANY($3))
           AND e.tsv @@ q.tsq
         LIMIT 30
       ),
       semantic AS (
         SELECT e.id,
                ROW_NUMBER() OVER (ORDER BY e.embedding <=> $4::vector) AS rank_sem
         FROM source_excerpts e
         JOIN project_sources s ON s.id = e.source_id
         WHERE e.project_id = $1
           AND s.vetting_status = 'vetted'
           AND ($3::uuid[] IS NULL OR e.source_id = ANY($3))
         ORDER BY e.embedding <=> $4::vector
         LIMIT 30
       )
       SELECT e.id, e.source_id, e.chunk_index, e.page_number, e.section_heading,
              e.headings, e.text, e.bbox_jsonb,
              COALESCE(1.0 / (60 + l.rank_lex), 0) + COALESCE(1.0 / (60 + sem.rank_sem), 0) AS rrf_score
       FROM source_excerpts e
       LEFT JOIN lexical l ON l.id = e.id
       LEFT JOIN semantic sem ON sem.id = e.id
       WHERE l.id IS NOT NULL OR sem.id IS NOT NULL
       ORDER BY rrf_score DESC
       LIMIT $5`,
      [params.projectId, params.query, effectiveFilter, vecLiteral, params.limit],
    );

    return res.rows.map((row) => ({
      excerptId: String(row.id),
      sourceId: String(row.source_id),
      chunkIndex: Number(row.chunk_index),
      pageNumber: Number(row.page_number),
      sectionHeading: row.section_heading ? String(row.section_heading) : null,
      headings: Array.isArray(row.headings) ? row.headings.map(String) : [],
      text: String(row.text),
      bbox: (row.bbox_jsonb ?? null) as number[][] | null,
      score: Number(row.rrf_score),
    }));
  }

  public async getSourcePassage(params: {
    projectId: string;
    sourceId: string;
    page: number;
    window: 0 | 1;
  }): Promise<SourceExcerptRecord[]> {
    const minPage = Math.max(1, params.page - params.window);
    const maxPage = params.page + params.window;
    const res = await this.pool.query<Record<string, unknown>>(
      `SELECT id, source_id, project_id, chunk_index, page_number, section_heading,
              headings, char_start, char_end, text, embedding::text AS embedding, bbox_jsonb
       FROM source_excerpts
       WHERE project_id = $1 AND source_id = $2 AND page_number BETWEEN $3 AND $4
       ORDER BY page_number ASC, chunk_index ASC`,
      [params.projectId, params.sourceId, minPage, maxPage],
    );
    return res.rows.map((row) => ({
      id: String(row.id),
      sourceId: String(row.source_id),
      projectId: String(row.project_id),
      chunkIndex: Number(row.chunk_index),
      pageNumber: Number(row.page_number),
      sectionHeading: row.section_heading ? String(row.section_heading) : null,
      headings: Array.isArray(row.headings) ? row.headings.map(String) : [],
      charStart: Number(row.char_start),
      charEnd: Number(row.char_end),
      text: String(row.text),
      embedding: parseVectorLiteral(row.embedding),
      bbox: (row.bbox_jsonb ?? null) as number[][] | null,
    }));
  }

  public async createVerification(
    input: CreateVerificationInput,
  ): Promise<SourceVerificationRecord> {
    const res = await this.pool.query<Record<string, unknown>>(
      `INSERT INTO source_verifications (
         project_id, source_id, quote_text, claimed_page, verified, exact,
         match_score, match_method, page_number, snippet, bbox_jsonb
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
       RETURNING *`,
      [
        input.projectId,
        input.sourceId,
        input.quoteText,
        input.claimedPage,
        input.verified,
        input.exact,
        input.matchScore,
        input.matchMethod,
        input.pageNumber,
        input.snippet,
        input.bbox ? JSON.stringify(input.bbox) : null,
      ],
    );
    const row = res.rows[0];
    if (!row) throw new Error('Failed to insert source_verifications row');
    return mapVerificationRow(row);
  }

  public async getVerificationsByIds(
    projectId: string,
    ids: readonly string[],
  ): Promise<SourceVerificationRecord[]> {
    if (ids.length === 0) return [];
    const res = await this.pool.query<Record<string, unknown>>(
      'SELECT * FROM source_verifications WHERE project_id = $1 AND id = ANY($2::uuid[])',
      [projectId, [...ids]],
    );
    return res.rows.map(mapVerificationRow);
  }

  public async createMemory(input: CreateMemoryInput): Promise<ProjectMemoryRecord> {
    const res = await this.pool.query<Record<string, unknown>>(
      `INSERT INTO project_memories (project_id, category, content, rationale, origin, pinned, reviewed)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [
        input.projectId,
        input.category,
        input.content,
        input.rationale,
        input.origin,
        input.pinned ?? false,
        input.reviewed ?? input.origin !== 'agent',
      ],
    );
    const row = res.rows[0];
    if (!row) throw new Error('Failed to insert project_memories row');
    return mapMemoryRow(row);
  }

  public async listMemories(
    projectId: string,
    filter?: {
      category?: MemoryCategory;
      allowedCategories?: readonly MemoryCategory[] | null;
      pinnedOnly?: boolean;
      query?: string;
      limit?: number;
    },
  ): Promise<ProjectMemoryRecord[]> {
    if (filter?.allowedCategories && filter.allowedCategories.length === 0) {
      return [];
    }
    const qPattern = filter?.query?.trim() ? `%${filter.query.trim()}%` : null;
    const res = await this.pool.query<Record<string, unknown>>(
      `SELECT * FROM project_memories
       WHERE project_id = $1
         AND ($2::text IS NULL OR category = $2)
         AND ($3::text[] IS NULL OR category = ANY($3))
         AND ($4::boolean IS NULL OR pinned = $4)
         AND ($5::text IS NULL OR content ILIKE $5 OR rationale ILIKE $5)
       ORDER BY pinned DESC, created_at DESC
       LIMIT COALESCE($6::int, 500)`,
      [
        projectId,
        filter?.category ?? null,
        filter?.allowedCategories ? [...filter.allowedCategories] : null,
        filter?.pinnedOnly ? true : null,
        qPattern,
        filter?.limit ?? null,
      ],
    );
    return res.rows.map(mapMemoryRow);
  }

  public async updateMemory(
    projectId: string,
    memoryId: string,
    patch: UpdateMemoryInput,
  ): Promise<ProjectMemoryRecord | null> {
    const res = await this.pool.query<Record<string, unknown>>(
      `UPDATE project_memories
       SET category = COALESCE($3, category),
           content = COALESCE($4, content),
           rationale = COALESCE($5, rationale),
           pinned = COALESCE($6, pinned),
           reviewed = COALESCE($7, reviewed)
       WHERE project_id = $1 AND id = $2
       RETURNING *`,
      [
        projectId,
        memoryId,
        patch.category ?? null,
        patch.content ?? null,
        patch.rationale ?? null,
        patch.pinned ?? null,
        patch.reviewed ?? null,
      ],
    );
    return res.rows[0] ? mapMemoryRow(res.rows[0]) : null;
  }

  public async deleteMemory(projectId: string, memoryId: string): Promise<boolean> {
    const res = await this.pool.query(
      'DELETE FROM project_memories WHERE project_id = $1 AND id = $2',
      [projectId, memoryId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  public async listWorkIntents(
    projectId: string,
    filter?: { status?: WorkIntentStatus; objectiveId?: string },
  ): Promise<WorkIntentRecord[]> {
    const res = await this.pool.query<Record<string, unknown>>(
      `SELECT * FROM work_intents
       WHERE project_id = $1
         AND ($2::text IS NULL OR status = $2)
         AND ($3::text IS NULL OR objective_id = $3)
       ORDER BY updated_at DESC`,
      [projectId, filter?.status ?? null, filter?.objectiveId ?? null],
    );
    return res.rows.map(mapWorkIntentRow);
  }

  public async upsertWorkIntent(input: UpsertWorkIntentInput): Promise<WorkIntentRecord> {
    return this.withTransaction(async (client) => {
      if (input.id) {
        const curRes = await client.query<Record<string, unknown>>(
          'SELECT * FROM work_intents WHERE project_id = $1 AND id = $2 FOR UPDATE',
          [input.projectId, input.id],
        );
        const cur = curRes.rows[0];
        if (cur) {
          const existing = mapWorkIntentRow(cur);
          const tried = [...existing.triedQueries];
          if (input.appendTriedQuery && !tried.includes(input.appendTriedQuery)) {
            tried.push(input.appendTriedQuery);
          }
          const updRes = await client.query<Record<string, unknown>>(
            `UPDATE work_intents
             SET objective_id = COALESCE($3, objective_id),
                 target_section_id = COALESCE($4, target_section_id),
                 title = $5,
                 status = $6,
                 tried_queries_jsonb = $7::jsonb,
                 last_proposal_id = COALESCE($8::uuid, last_proposal_id),
                 notes = COALESCE($9, notes),
                 updated_at = NOW()
             WHERE project_id = $1 AND id = $2
             RETURNING *`,
            [
              input.projectId,
              input.id,
              input.objectiveId ?? null,
              input.targetSectionId ?? null,
              input.title,
              input.status,
              JSON.stringify(tried),
              input.lastProposalId ?? null,
              input.notes ?? null,
            ],
          );
          const updatedRow = updRes.rows[0];
          if (!updatedRow) throw new Error('Failed to update work_intent row');
          return mapWorkIntentRow(updatedRow);
        }
      }

      const insRes = await client.query<Record<string, unknown>>(
        `INSERT INTO work_intents (
           id, project_id, objective_id, target_section_id, title, status,
           tried_queries_jsonb, last_proposal_id, notes
         )
         VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6, $7::jsonb, $8::uuid, $9)
         RETURNING *`,
        [
          input.id ?? null,
          input.projectId,
          input.objectiveId ?? null,
          input.targetSectionId ?? null,
          input.title,
          input.status,
          JSON.stringify(input.appendTriedQuery ? [input.appendTriedQuery] : []),
          input.lastProposalId ?? null,
          input.notes ?? '',
        ],
      );
      const insertedRow = insRes.rows[0];
      if (!insertedRow) throw new Error('Failed to insert work_intent row');
      return mapWorkIntentRow(insertedRow);
    });
  }

  public async createToken(input: CreateTokenInput): Promise<AgentTokenRecord> {
    const res = await this.pool.query<Record<string, unknown>>(
      `INSERT INTO agent_tokens (
         project_id, user_id, label, token_hash, scopes, context_pack_jsonb,
         budget_jsonb, expires_at
       )
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::timestamptz)
       RETURNING *`,
      [
        input.projectId,
        input.userId,
        input.label,
        input.tokenHash,
        input.scopes,
        JSON.stringify(input.contextPack),
        JSON.stringify(input.budget),
        input.expiresAt,
      ],
    );
    const row = res.rows[0];
    if (!row) throw new Error('Failed to insert agent_tokens row');
    return mapTokenRow(row);
  }

  public async getTokenByHash(tokenHash: string): Promise<AgentTokenRecord | null> {
    const res = await this.pool.query<Record<string, unknown>>(
      'SELECT * FROM agent_tokens WHERE token_hash = $1',
      [tokenHash],
    );
    return res.rows[0] ? mapTokenRow(res.rows[0]) : null;
  }

  public async listTokens(projectId: string): Promise<AgentTokenRecord[]> {
    const res = await this.pool.query<Record<string, unknown>>(
      'SELECT * FROM agent_tokens WHERE project_id = $1 ORDER BY created_at DESC',
      [projectId],
    );
    return res.rows.map(mapTokenRow);
  }

  public async revokeToken(projectId: string, tokenId: string): Promise<boolean> {
    const res = await this.pool.query(
      'UPDATE agent_tokens SET revoked_at = NOW() WHERE project_id = $1 AND id = $2 AND revoked_at IS NULL',
      [projectId, tokenId],
    );
    return (res.rowCount ?? 0) > 0;
  }

  public async consumeToolCallBudget(
    tokenId: string,
    now = new Date(),
  ): Promise<{ allowed: boolean; callsInWindow: number }> {
    return this.withTransaction(async (client) => {
      const res = await client.query<Record<string, unknown>>(
        'SELECT * FROM agent_tokens WHERE id = $1 FOR UPDATE',
        [tokenId],
      );
      const row = res.rows[0];
      if (!row) return { allowed: false, callsInWindow: 0 };
      const token = mapTokenRow(row);
      const expiredWindow =
        now.getTime() - Date.parse(token.toolCallsWindowStart) >= 60 * 60 * 1000;
      const currentCalls = expiredWindow ? 0 : token.toolCallsInWindow;
      if (currentCalls >= token.budget.maxToolCallsPerHour) {
        return { allowed: false, callsInWindow: currentCalls };
      }
      const nextCalls = currentCalls + 1;
      await client.query(
        `UPDATE agent_tokens
         SET tool_calls_window_start = CASE WHEN $2 THEN $3::timestamptz ELSE tool_calls_window_start END,
             tool_calls_in_window = $4
         WHERE id = $1`,
        [tokenId, expiredWindow, now.toISOString(), nextCalls],
      );
      return { allowed: true, callsInWindow: nextCalls };
    });
  }

  public async recordProposalOutcome(params: {
    tokenId: string;
    isFailure: boolean;
    incrementProposalCount: boolean;
  }): Promise<AgentTokenRecord | null> {
    const res = await this.pool.query<Record<string, unknown>>(
      `UPDATE agent_tokens
       SET proposals_used = proposals_used + CASE WHEN $2 THEN 1 ELSE 0 END,
           consecutive_failures = CASE WHEN $3 THEN consecutive_failures + 1 ELSE 0 END
       WHERE id = $1
       RETURNING *`,
      [params.tokenId, params.incrementProposalCount, params.isFailure],
    );
    return res.rows[0] ? mapTokenRow(res.rows[0]) : null;
  }

  public async resetConsecutiveFailures(tokenId: string): Promise<void> {
    await this.pool.query(
      'UPDATE agent_tokens SET consecutive_failures = 0 WHERE id = $1 AND consecutive_failures > 0',
      [tokenId],
    );
  }

  public async consumeRenderCheckBudget(
    tokenId: string,
  ): Promise<{ allowed: boolean; used: number }> {
    return this.withTransaction(async (client) => {
      const res = await client.query<Record<string, unknown>>(
        'SELECT * FROM agent_tokens WHERE id = $1 FOR UPDATE',
        [tokenId],
      );
      const row = res.rows[0];
      if (!row) return { allowed: false, used: 0 };
      const token = mapTokenRow(row);
      if (token.renderChecksUsed >= token.budget.maxRenderChecksPerToken) {
        return { allowed: false, used: token.renderChecksUsed };
      }
      const nextUsed = token.renderChecksUsed + 1;
      await client.query('UPDATE agent_tokens SET render_checks_used = $2 WHERE id = $1', [
        tokenId,
        nextUsed,
      ]);
      return { allowed: true, used: nextUsed };
    });
  }

  public async createProposal(input: CreateProposalInput): Promise<AgentProposalRecord> {
    const res = await this.pool.query<Record<string, unknown>>(
      `INSERT INTO agent_proposals (
         project_id, document_id, base_revision, rebased_revision, idempotency_key,
         agent_label, token_id, summary, rationale, operations_jsonb, evidence_jsonb,
         conflict_nodes_jsonb, validation_preview_jsonb, lint_preview_jsonb, status
       )
       VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9,
         $10::jsonb, $11::jsonb, $12::jsonb, $13::jsonb, $14::jsonb, $15
       )
       RETURNING *`,
      [
        input.projectId,
        input.documentId,
        input.baseRevision,
        input.rebasedRevision,
        input.idempotencyKey,
        input.agentLabel,
        input.tokenId,
        input.summary,
        input.rationale,
        JSON.stringify(input.operations),
        JSON.stringify(input.evidence),
        JSON.stringify(input.conflictNodes),
        JSON.stringify(input.validationPreview),
        JSON.stringify(input.lintPreview),
        input.status,
      ],
    );
    const row = res.rows[0];
    if (!row) throw new Error('Failed to insert agent_proposals row');
    return mapProposalRow(row);
  }

  public async findProposalByIdempotency(
    projectId: string,
    tokenId: string,
    idempotencyKey: string,
  ): Promise<AgentProposalRecord | null> {
    const res = await this.pool.query<Record<string, unknown>>(
      `SELECT * FROM agent_proposals
       WHERE project_id = $1 AND token_id = $2 AND idempotency_key = $3`,
      [projectId, tokenId, idempotencyKey],
    );
    return res.rows[0] ? mapProposalRow(res.rows[0]) : null;
  }

  public async getProposal(
    projectId: string,
    proposalId: string,
  ): Promise<AgentProposalRecord | null> {
    const res = await this.pool.query<Record<string, unknown>>(
      'SELECT * FROM agent_proposals WHERE project_id = $1 AND id = $2',
      [projectId, proposalId],
    );
    return res.rows[0] ? mapProposalRow(res.rows[0]) : null;
  }

  public async listProposals(
    projectId: string,
    filter?: { status?: ProposalStatus; limit?: number },
  ): Promise<AgentProposalRecord[]> {
    const res = await this.pool.query<Record<string, unknown>>(
      `SELECT * FROM agent_proposals
       WHERE project_id = $1 AND ($2::text IS NULL OR status = $2)
       ORDER BY created_at DESC
       LIMIT COALESCE($3::int, 100)`,
      [projectId, filter?.status ?? null, filter?.limit ?? null],
    );
    return res.rows.map(mapProposalRow);
  }

  public async updateProposalStatus(
    projectId: string,
    proposalId: string,
    status: ProposalStatus,
    userFeedback?: string,
  ): Promise<AgentProposalRecord | null> {
    const res = await this.pool.query<Record<string, unknown>>(
      `UPDATE agent_proposals
       SET status = $3,
           user_feedback = COALESCE($4, user_feedback)
       WHERE project_id = $1 AND id = $2
       RETURNING *`,
      [projectId, proposalId, status, userFeedback ?? null],
    );
    return res.rows[0] ? mapProposalRow(res.rows[0]) : null;
  }

  public async pruneExpiredSessions(now = new Date()): Promise<number> {
    const res = await this.pool.query(
      'DELETE FROM agent_sessions WHERE expires_at <= $1',
      [now.toISOString()],
    );
    return res.rowCount ?? 0;
  }
}
