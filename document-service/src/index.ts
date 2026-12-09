import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { createDocumentServiceApp } from './app.ts';
import { loadConfig } from './config.ts';
import { createLogger } from './logger.ts';
import { PostgresDocumentRepository } from './model/postgresRepository.ts';
import { SandboxedLatexCompiler } from './services/latexCompiler.ts';
import { PgBossRenderQueue } from './services/queue.ts';
import { FsArtifactStore } from './storage/artifactStore.ts';

const { Pool } = pg;

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config.logLevel);

  const pool = new Pool({
    connectionString: config.databaseUrl,
  });

  const repo = new PostgresDocumentRepository(pool);
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const migrationsDir = path.resolve(currentDir, '../migrations');

  await repo.runMigrations(migrationsDir);
  await repo.seedProfiles();

  const artifactStore = new FsArtifactStore(config.artifactStorageDir);
  const compiler = new SandboxedLatexCompiler({
    texBin: config.texBin,
    compileTimeoutMs: config.compileTimeoutMs,
    maxPdfBytes: config.maxPdfBytes,
  });
  const queue = new PgBossRenderQueue({
    databaseUrl: config.databaseUrl,
    concurrency: config.renderConcurrency,
    compileTimeoutMs: config.compileTimeoutMs,
    logger,
  });

  const { app, renderService } = createDocumentServiceApp({
    config,
    logger,
    repo,
    artifactStore,
    queue,
    compiler,
  });

  await queue.start(
    (jobId, context) => renderService.processRenderJob(jobId, context),
    () => renderService.cleanupExpired(),
  );

  const server = app.listen(config.port, () => {
    logger.info(
      {
        port: config.port,
        texEngine: config.texBin,
      },
      'document-service listening',
    );
  });

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down document-service');
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await queue.stop().catch(() => undefined);
    await pool.end().catch(() => undefined);
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Failed to start document-service:', err);
  process.exit(1);
});
