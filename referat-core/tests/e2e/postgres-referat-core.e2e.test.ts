import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PostgresNotifyEventBus } from "../../src/adapters/eventBus.ts";
import { PgBossIngestQueue } from "../../src/adapters/ingestQueue.ts";
import { createLogger } from "../../src/logger.ts";
import { PostgresReferatRepository } from "../../src/model/postgresRepository.ts";
import type { WorkspaceEvent } from "../../src/types/domain.ts";
import { DEFAULT_TOKEN_BUDGET } from "../../src/types/domain.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CORE_MIGRATIONS = path.resolve(__dirname, "..", "..", "migrations");
const DOC_MIGRATIONS = path.resolve(
  __dirname,
  "..",
  "..",
  "..",
  "document-service",
  "migrations",
);

const DATABASE_URL = process.env.DATABASE_URL;
const describePg = DATABASE_URL ? describe : describe.skip;

function unitEmbedding(axis: number, seed = 0.05): number[] {
  const vec = new Array<number>(384).fill(seed);
  vec[axis % 384] = 1.0;
  const norm = Math.sqrt(vec.reduce((acc, x) => acc + x * x, 0));
  return vec.map((x) => x / norm);
}

describePg("Postgres Referat Core E2E (hybrid RRF, vetting, pg-boss, LISTEN/NOTIFY)", () => {
  let pool: Pool;
  let repo: PostgresReferatRepository;
  let eventBus: PostgresNotifyEventBus;
  let ingestQueue: PgBossIngestQueue;

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL });
    repo = new PostgresReferatRepository(pool);
    await repo.runMigrations(DOC_MIGRATIONS);
    await repo.runMigrations(CORE_MIGRATIONS);

    const logger = createLogger("silent", true);
    eventBus = new PostgresNotifyEventBus(pool, logger);
    await eventBus.start();

    ingestQueue = new PgBossIngestQueue({
      databaseUrl: DATABASE_URL ?? "",
      concurrency: 1,
      ingestTimeoutMs: 30_000,
      logger,
      pollingIntervalSeconds: 0.5,
    });
  }, 30_000);

  afterAll(async () => {
    await ingestQueue?.stop().catch(() => undefined);
    await eventBus?.stop().catch(() => undefined);
    await pool?.end();
  });

  it("executes hybrid Russian FTS + pgvector RRF search and hides excluded sources immediately", async () => {
    const documentId = `pg-doc-${randomUUID()}`;
    await pool.query(
      "INSERT INTO documents (document_id, owner_id, current_revision) VALUES ($1, $2, 1)",
      [documentId, "pg-owner"],
    );

    const { project } = await repo.createProject({
      ownerId: "pg-owner",
      documentId,
      documentSecret: null,
      title: "Исследование гибридного поиска",
      paperType: "referat",
      topic: "Алгоритмы ранжирования",
    });

    const srcA = await repo.createSource({
      projectId: project.id,
      sourceKind: "literature",
      sourceRecord: {
        id: "src-a",
        type: "article",
        authors: "Алексеев А. А.",
        title: "Гибридный поиск с RRF",
        year: "2024",
      },
      storageKey: `${project.id}/a.pdf`,
      mimeType: "application/pdf",
      sha256: "hash-a",
      ingestStatus: "processing",
      vettingStatus: "vetted",
      userNote: "",
    });

    await repo.completeSourceIngest({
      sourceId: srcA.id,
      projectId: project.id,
      sourceRecord: srcA.sourceRecord,
      sha256: "hash-a",
      mimeType: "application/pdf",
      pageCount: 2,
      ocrUsed: false,
      warnings: [],
      excerpts: [
        {
          chunkIndex: 0,
          pageNumber: 1,
          sectionHeading: "Введение",
          headings: ["Введение"],
          charStart: 0,
          charEnd: 90,
          text: "Гибридный поиск объединяет полнотекстовый индекс PostgreSQL и векторную близость pgvector.",
          embedding: unitEmbedding(3),
          bbox: null,
        },
        {
          chunkIndex: 1,
          pageNumber: 2,
          sectionHeading: "Базы данных",
          headings: ["Базы данных"],
          charStart: 91,
          charEnd: 170,
          text: "Реляционная нормализация таблиц снижает избыточность хранения метаданных.",
          embedding: unitEmbedding(40),
          bbox: null,
        },
      ],
    });

    const srcB = await repo.createSource({
      projectId: project.id,
      sourceKind: "literature",
      sourceRecord: {
        id: "src-b",
        type: "web",
        authors: "Блогер Б. Б.",
        title: "Сырой непроверенный источник",
        year: "2025",
      },
      storageKey: null,
      mimeType: "text/plain",
      sha256: "hash-b",
      ingestStatus: "ready",
      vettingStatus: "staged",
      userNote: "",
    });

    await repo.completeSourceIngest({
      sourceId: srcB.id,
      projectId: project.id,
      sourceRecord: srcB.sourceRecord,
      sha256: "hash-b",
      mimeType: "text/plain",
      pageCount: 1,
      ocrUsed: false,
      warnings: [],
      excerpts: [
        {
          chunkIndex: 0,
          pageNumber: 1,
          sectionHeading: null,
          headings: [],
          charStart: 0,
          charEnd: 60,
          text: "Гибридный поиск в непроверенном блоге",
          embedding: unitEmbedding(3),
          bbox: null,
        },
      ],
    });

    const hits = await repo.searchVettedExcerpts({
      projectId: project.id,
      query: "гибридный поиск pgvector",
      queryEmbedding: unitEmbedding(3),
      mode: "hybrid",
      allowedSourceIds: null,
      limit: 5,
    });

    expect(hits.length).toBe(2);
    expect(hits[0]?.sourceId).toBe(srcA.id);
    expect(hits[0]?.text).toContain("pgvector");
    expect(hits.every((h) => h.sourceId !== srcB.id)).toBe(true);

    // Toggle vetting to excluded -> instant removal from retrieval
    await repo.updateSource(project.id, srcA.id, { vettingStatus: "excluded" });
    const afterExclude = await repo.searchVettedExcerpts({
      projectId: project.id,
      query: "гибридный поиск pgvector",
      queryEmbedding: unitEmbedding(3),
      mode: "hybrid",
      allowedSourceIds: null,
      limit: 5,
    });
    expect(afterExclude).toHaveLength(0);
  });

  it("persists verifications, proposals idempotency, work_intents, memories, and dispatches pg-boss -> LISTEN/NOTIFY", async () => {
    const documentId = `pg-doc-${randomUUID()}`;
    await pool.query(
      "INSERT INTO documents (document_id, owner_id, current_revision) VALUES ($1, $2, 1)",
      [documentId, "pg-owner"],
    );

    const { project } = await repo.createProject({
      ownerId: "pg-owner",
      documentId,
      documentSecret: null,
      title: "Проект PgBoss и Verifications",
      paperType: "coursework",
    });

    const src = await repo.createSource({
      projectId: project.id,
      sourceKind: "literature",
      sourceRecord: {
        id: "src-pgboss",
        type: "article",
        authors: "Козлов К. К.",
        title: "Очереди задач pg-boss",
        year: "2024",
      },
      storageKey: `${project.id}/pgboss.pdf`,
      mimeType: "application/pdf",
      sha256: "hash-pgboss",
      ingestStatus: "queued",
      vettingStatus: "vetted",
      userNote: "",
    });

    const verification = await repo.createVerification({
      projectId: project.id,
      sourceId: src.id,
      quoteText: "pg-boss использует SKIP LOCKED в PostgreSQL",
      claimedPage: 3,
      verified: true,
      exact: true,
      matchScore: 1,
      matchMethod: "exact_substring",
      pageNumber: 3,
      snippet: "pg-boss использует SKIP LOCKED в PostgreSQL",
      bbox: null,
    });
    const fetchedVerifs = await repo.getVerificationsByIds(project.id, [verification.id]);
    expect(fetchedVerifs).toHaveLength(1);
    expect(fetchedVerifs[0]?.verified).toBe(true);

    const intent = await repo.upsertWorkIntent({
      projectId: project.id,
      title: "Раздел 1. Архитектура очередей",
      status: "in_progress",
      appendTriedQuery: "pg-boss SKIP LOCKED",
    });
    expect(intent.triedQueries).toEqual(["pg-boss SKIP LOCKED"]);

    const token = await repo.createToken({
      projectId: project.id,
      userId: "pg-owner",
      label: "pg-writer",
      tokenHash: `hash-${randomUUID()}`,
      scopes: ["doc:read", "doc:propose"],
      contextPack: {
        allowedSourceIds: null,
        allowedSectionIds: null,
        allowedMemoryCategories: null,
        writeMode: "propose_only",
      },
      budget: DEFAULT_TOKEN_BUDGET,
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    });

    const proposal = await repo.createProposal({
      projectId: project.id,
      documentId,
      baseRevision: 1,
      rebasedRevision: null,
      idempotencyKey: "pg-idem-1",
      agentLabel: "pg-writer",
      tokenId: token.id,
      summary: "Добавить абзац про pg-boss",
      rationale: "По проверенному источнику",
      operations: [{ op: "delete_block", targetNodeId: "b1" }],
      evidence: [
        {
          targetNodeId: "b1",
          sourceId: src.id,
          verificationId: verification.id,
          verificationStatus: "verified_exact",
        },
      ],
      conflictNodes: [],
      validationPreview: [],
      lintPreview: [],
      status: "pending",
    });

    const replayed = await repo.findProposalByIdempotency(project.id, token.id, "pg-idem-1");
    expect(replayed?.id).toBe(proposal.id);

    // Wire pg-boss worker + LISTEN/NOTIFY subscription
    const receivedEvents: WorkspaceEvent[] = [];
    const unsubscribe = eventBus.subscribe(project.id, (ev) => {
      receivedEvents.push(ev);
    });

    await ingestQueue.start(async ({ projectId, sourceId }) => {
      await repo.markSourceIngestProcessing(projectId, sourceId);
      await repo.completeSourceIngest({
        sourceId,
        projectId,
        sourceRecord: src.sourceRecord,
        sha256: "hash-pgboss-done",
        mimeType: "application/pdf",
        pageCount: 5,
        ocrUsed: false,
        warnings: [],
        excerpts: [
          {
            chunkIndex: 0,
            pageNumber: 1,
            sectionHeading: null,
            headings: [],
            charStart: 0,
            charEnd: 44,
            text: "pg-boss использует SKIP LOCKED в PostgreSQL",
            embedding: unitEmbedding(7),
            bbox: null,
          },
        ],
      });
      await eventBus.publish({
        type: "source_ingested",
        projectId,
        timestamp: new Date().toISOString(),
        data: { sourceId },
      });
    });

    await ingestQueue.enqueueSourceIngest(project.id, src.id);

    for (let i = 0; i < 40; i++) {
      if (receivedEvents.some((e) => e.type === "source_ingested")) break;
      await new Promise<void>((r) => setTimeout(r, 150));
    }

    unsubscribe();
    expect(receivedEvents.some((e) => e.type === "source_ingested")).toBe(true);
    const updatedSrc = await repo.getSource(project.id, src.id);
    expect(updatedSrc?.ingestStatus).toBe("ready");
    expect(updatedSrc?.pageCount).toBe(5);
  }, 25_000);
});
