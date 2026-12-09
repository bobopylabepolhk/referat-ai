import PgBoss from 'pg-boss';
import type { AppLogger } from '../logger.ts';
import type {
  IIngestQueue,
  IngestJobHandler,
  SessionCleanupHandler,
} from '../ports/clients.ts';

export const SOURCE_INGEST_QUEUE = 'source-ingest';
export const SESSION_CLEANUP_QUEUE = 'session-cleanup';

interface IngestJobData {
  projectId: string;
  sourceId: string;
}

export class PgBossIngestQueue implements IIngestQueue {
  private readonly boss: PgBoss;
  private readonly concurrency: number;
  private readonly expireInSeconds: number;
  private readonly logger: AppLogger;
  private readonly pollingIntervalSeconds: number;

  constructor(options: {
    databaseUrl: string;
    concurrency: number;
    ingestTimeoutMs: number;
    logger: AppLogger;
    pollingIntervalSeconds?: number;
  }) {
    this.concurrency = Math.max(1, options.concurrency);
    this.expireInSeconds = Math.max(30, Math.ceil(options.ingestTimeoutMs / 1000) + 30);
    this.logger = options.logger;
    this.pollingIntervalSeconds = Math.max(0.5, options.pollingIntervalSeconds ?? 0.5);
    this.boss = new PgBoss({ connectionString: options.databaseUrl });
    this.boss.on('error', (err) => {
      this.logger.error({ err }, 'pg-boss error');
    });
  }

  public async start(
    ingestHandler: IngestJobHandler,
    sessionCleanupHandler?: SessionCleanupHandler,
  ): Promise<void> {
    await this.boss.start();
    await this.boss.createQueue(SOURCE_INGEST_QUEUE, {
      name: SOURCE_INGEST_QUEUE,
      retryLimit: 2,
      retryDelay: 5,
      expireInSeconds: this.expireInSeconds,
    });

    for (let i = 0; i < this.concurrency; i++) {
      await this.boss.work<IngestJobData>(
        SOURCE_INGEST_QUEUE,
        {
          batchSize: 1,
          includeMetadata: true,
          pollingIntervalSeconds: this.pollingIntervalSeconds,
        },
        async (jobs) => {
          for (const job of jobs) {
            await ingestHandler(job.data);
          }
        },
      );
    }

    if (sessionCleanupHandler) {
      await this.boss.createQueue(SESSION_CLEANUP_QUEUE);
      await this.boss.schedule(SESSION_CLEANUP_QUEUE, '0 * * * *', {});
      await this.boss.work(SESSION_CLEANUP_QUEUE, { batchSize: 1 }, async () => {
        await sessionCleanupHandler();
      });
    }
  }

  public async enqueueSourceIngest(projectId: string, sourceId: string): Promise<void> {
    await this.boss.send(
      SOURCE_INGEST_QUEUE,
      { projectId, sourceId },
      {
        singletonKey: `${projectId}:${sourceId}`,
        retryLimit: 2,
        retryDelay: 5,
        expireInSeconds: this.expireInSeconds,
      },
    );
  }

  public async stop(): Promise<void> {
    await this.boss.stop({ graceful: true, timeout: 10_000 });
  }
}

export class InProcessIngestQueue implements IIngestQueue {
  private readonly concurrency: number;
  private readonly pending: Array<{ projectId: string; sourceId: string }> = [];
  private activeCount = 0;
  private stopped = false;
  private handler?: IngestJobHandler;

  constructor(concurrency = 1) {
    this.concurrency = Math.max(1, concurrency);
  }

  public async start(ingestHandler: IngestJobHandler): Promise<void> {
    this.stopped = false;
    this.handler = ingestHandler;
    this.pump();
  }

  public async enqueueSourceIngest(projectId: string, sourceId: string): Promise<void> {
    if (this.stopped) {
      throw new Error('Ingest queue is stopped.');
    }
    this.pending.push({ projectId, sourceId });
    queueMicrotask(() => this.pump());
  }

  private pump(): void {
    if (this.stopped || !this.handler) return;
    while (this.activeCount < this.concurrency && this.pending.length > 0) {
      const next = this.pending.shift();
      if (!next) break;
      this.activeCount += 1;
      void this.handler(next)
        .catch(() => undefined)
        .finally(() => {
          this.activeCount -= 1;
          this.pump();
        });
    }
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    this.pending.length = 0;
  }
}
