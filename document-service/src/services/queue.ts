import PgBoss from 'pg-boss';
import type { AppLogger } from '../logger.ts';

export const PDF_RENDER_QUEUE = 'pdf-render';
export const ARTIFACT_CLEANUP_QUEUE = 'artifact-cleanup';

export interface RenderQueueJobData {
  jobId: string;
}

export interface RenderJobAttemptContext {
  isFinalAttempt: boolean;
}

export type RenderJobHandler = (
  jobId: string,
  context: RenderJobAttemptContext,
) => Promise<void>;
export type CleanupHandler = () => Promise<void>;

export interface IRenderQueue {
  start(renderHandler: RenderJobHandler, cleanupHandler?: CleanupHandler): Promise<void>;
  enqueueRender(jobId: string): Promise<void>;
  stop(): Promise<void>;
}

export class PgBossRenderQueue implements IRenderQueue {
  private readonly boss: PgBoss;
  private readonly concurrency: number;
  private readonly expireInSeconds: number;
  private readonly logger: AppLogger;
  private readonly pollingIntervalSeconds: number;

  constructor(options: {
    databaseUrl: string;
    concurrency: number;
    compileTimeoutMs: number;
    logger: AppLogger;
    pollingIntervalSeconds?: number;
  }) {
    this.concurrency = Math.max(1, options.concurrency);
    this.expireInSeconds = Math.max(15, Math.ceil(options.compileTimeoutMs / 1000) + 15);
    this.logger = options.logger;
    this.pollingIntervalSeconds = Math.max(0.5, options.pollingIntervalSeconds ?? 0.5);
    this.boss = new PgBoss({
      connectionString: options.databaseUrl,
    });
    this.boss.on('error', (err) => {
      this.logger.error({ err }, 'pg-boss error');
    });
  }

  public async start(
    renderHandler: RenderJobHandler,
    cleanupHandler?: CleanupHandler,
  ): Promise<void> {
    await this.boss.start();
    await this.boss.createQueue(PDF_RENDER_QUEUE, {
      name: PDF_RENDER_QUEUE,
      retryLimit: 2,
      retryDelay: 2,
      expireInSeconds: this.expireInSeconds,
    });

    // Register N concurrent workers with batchSize=1 and metadata for retry tracking
    for (let i = 0; i < this.concurrency; i++) {
      await this.boss.work<RenderQueueJobData>(
        PDF_RENDER_QUEUE,
        {
          batchSize: 1,
          includeMetadata: true,
          pollingIntervalSeconds: this.pollingIntervalSeconds,
        },
        async (jobs) => {
          for (const job of jobs) {
            const isFinalAttempt = job.retryCount >= job.retryLimit;
            await renderHandler(job.data.jobId, { isFinalAttempt });
          }
        },
      );
    }

    if (cleanupHandler) {
      await this.boss.createQueue(ARTIFACT_CLEANUP_QUEUE);
      await this.boss.schedule(ARTIFACT_CLEANUP_QUEUE, '0 * * * *', {});
      await this.boss.work(ARTIFACT_CLEANUP_QUEUE, { batchSize: 1 }, async () => {
        await cleanupHandler();
      });
    }
  }

  public async enqueueRender(jobId: string): Promise<void> {
    await this.boss.send(
      PDF_RENDER_QUEUE,
      { jobId },
      {
        singletonKey: jobId,
        retryLimit: 2,
        retryDelay: 2,
        expireInSeconds: this.expireInSeconds,
      },
    );
  }

  public async stop(): Promise<void> {
    await this.boss.stop({ graceful: true, timeout: 10_000 });
  }
}

export class InProcessRenderQueue implements IRenderQueue {
  private readonly concurrency: number;
  private readonly pending: string[] = [];
  private activeCount = 0;
  private stopped = false;
  private renderHandler?: RenderJobHandler;

  constructor(concurrency = 2) {
    this.concurrency = Math.max(1, concurrency);
  }

  public async start(renderHandler: RenderJobHandler): Promise<void> {
    this.stopped = false;
    this.renderHandler = renderHandler;
    this.pump();
  }

  public async enqueueRender(jobId: string): Promise<void> {
    if (this.stopped) {
      throw new Error('Render queue is stopped.');
    }
    this.pending.push(jobId);
    queueMicrotask(() => this.pump());
  }

  private pump(): void {
    if (this.stopped || !this.renderHandler) return;
    while (this.activeCount < this.concurrency && this.pending.length > 0) {
      const jobId = this.pending.shift();
      if (jobId === undefined) break;
      this.activeCount++;
      void this.renderHandler(jobId, { isFinalAttempt: true })
        .catch(() => undefined)
        .finally(() => {
          this.activeCount--;
          this.pump();
        });
    }
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    this.pending.length = 0;
  }
}
