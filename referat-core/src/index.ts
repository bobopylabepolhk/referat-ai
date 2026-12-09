import { Pool } from "pg";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadConfig } from "./config.ts";
import { createLogger } from "./logger.ts";
import { createReferatCoreApp } from "./app.ts";
import { FsArtifactStore } from "./adapters/artifactStore.ts";
import { PostgresNotifyEventBus } from "./adapters/eventBus.ts";
import { HttpDocumentServiceClient } from "./adapters/httpDocumentServiceClient.ts";
import { HttpSourceIngestClient } from "./adapters/httpSourceIngestClient.ts";
import { PgBossIngestQueue } from "./adapters/ingestQueue.ts";
import { HttpLanguageToolClient } from "./adapters/languageToolClient.ts";
import { PostgresReferatRepository } from "./model/postgresRepository.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config.logLevel);
  const pool = new Pool({ connectionString: config.databaseUrl });
  const repo = new PostgresReferatRepository(pool);

  const migrationsDir = path.resolve(__dirname, "..", "migrations");
  await repo.runMigrations(migrationsDir);

  const eventBus = new PostgresNotifyEventBus(pool, logger);
  const ingestQueue = new PgBossIngestQueue({
    databaseUrl: config.databaseUrl,
    concurrency: config.ingestConcurrency,
    ingestTimeoutMs: config.ingestTimeoutMs,
    logger,
  });
  const artifactStore = new FsArtifactStore(config.artifactStorageDir);
  const documentService = new HttpDocumentServiceClient(config.documentServiceUrl);
  const sourceIngest = new HttpSourceIngestClient(
    config.sourceIngestUrl,
    config.ingestTimeoutMs,
  );
  const languageTool = config.languageToolUrl
    ? new HttpLanguageToolClient(config.languageToolUrl)
    : undefined;

  const runtime = createReferatCoreApp({
    config,
    logger,
    repo,
    documentService,
    sourceIngest,
    languageTool,
    eventBus,
    ingestQueue,
    artifactStore,
  });

  await runtime.startBackground();

  const server = runtime.app.listen(config.port, () => {
    logger.info({ port: config.port }, "referat-core listening");
  });

  const shutdown = async () => {
    logger.info("Shutting down referat-core...");
    await runtime.stopBackground();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.end();
    process.exit(0);
  };

  process.on("SIGINT", () => {
    void shutdown();
  });
  process.on("SIGTERM", () => {
    void shutdown();
  });
}

void main().catch((err) => {
  console.error("Fatal startup error:", err);
  process.exit(1);
});
