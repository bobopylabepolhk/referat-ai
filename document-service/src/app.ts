import crypto from 'node:crypto';
import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import type { AppConfig } from './config.ts';
import { createPatchControllers } from './controllers/patchController.ts';
import { createRenderController } from './controllers/renderController.ts';
import { createSaveController } from './controllers/saveController.ts';
import { ApiError } from './errors.ts';
import type { AppLogger } from './logger.ts';
import type { IDocumentRepository } from './model/repository.ts';
import type { ILatexCompiler } from './services/latexCompiler.ts';
import { PatchService } from './services/patchService.ts';
import type { IRenderQueue } from './services/queue.ts';
import { RenderService } from './services/renderService.ts';
import { SaveService } from './services/saveService.ts';
import type { IArtifactStore } from './storage/artifactStore.ts';

export interface AppDependencies {
  config: AppConfig;
  logger: AppLogger;
  repo: IDocumentRepository;
  artifactStore: IArtifactStore;
  queue: IRenderQueue;
  compiler: ILatexCompiler;
}

interface RequestWithId extends Request {
  requestId?: string;
}

const MAX_RATE_LIMIT_BUCKETS = 10_000;

function isTransientStorageError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  if (typeof code !== 'string') return false;
  if (
    code === 'ECONNREFUSED' ||
    code === 'ETIMEDOUT' ||
    code === 'ENOTFOUND' ||
    code === 'ECONNRESET' ||
    code === 'EPIPE'
  ) {
    return true;
  }
  return code.startsWith('08') || code.startsWith('53') || code.startsWith('57P');
}

const RATE_CODE_BY_PATH: Record<string, string> = {
  '/save': 'SAVE_RATE_LIMITED',
  '/render': 'RENDER_RATE_LIMITED',
  '/patch/preview': 'PATCH_RATE_LIMITED',
  '/patch/apply': 'PATCH_RATE_LIMITED',
  '/lint': 'LINT_RATE_LIMITED',
  '/section': 'SECTION_RATE_LIMITED',
};

function createRateLimiter(windowMs: number, maxRequests: number) {
  const buckets = new Map<string, number[]>();
  let lastSweepAt = Date.now();

  const sweepExpired = (now: number, cutoff: number) => {
    for (const [k, list] of buckets.entries()) {
      const fresh = list.filter((ts) => ts > cutoff);
      if (fresh.length === 0) {
        buckets.delete(k);
      } else {
        buckets.set(k, fresh);
      }
    }
    lastSweepAt = now;
  };

  return function rateLimitMiddleware(
    req: Request,
    res: Response,
    next: NextFunction,
  ): void {
    const key = req.ip || 'unknown';
    const now = Date.now();
    const cutoff = now - windowMs;

    if (buckets.size > MAX_RATE_LIMIT_BUCKETS || now - lastSweepAt >= windowMs) {
      sweepExpired(now, cutoff);
    }

    const timestamps = (buckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (timestamps.length >= maxRequests) {
      buckets.set(key, timestamps);
      const oldestTs = timestamps[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldestTs + windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));

      const rateCode = RATE_CODE_BY_PATH[req.path] ?? 'RATE_LIMITED';

      next(
        new ApiError(
          429,
          rateCode,
          'Too many requests. Please slow down and retry shortly.',
        ),
      );
      return;
    }

    timestamps.push(now);
    // Refresh insertion order for bounded eviction if still over cap
    buckets.delete(key);
    buckets.set(key, timestamps);
    if (buckets.size > MAX_RATE_LIMIT_BUCKETS) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey !== undefined) buckets.delete(oldestKey);
    }
    next();
  };
}

export function createDocumentServiceApp(deps: AppDependencies): {
  app: Express;
  patchService: PatchService;
  renderService: RenderService;
  saveService: SaveService;
} {
  const app = express();
  app.disable('x-powered-by');

  const saveService = new SaveService({
    repo: deps.repo,
    artifactStore: deps.artifactStore,
    config: deps.config,
  });
  const patchService = new PatchService({
    repo: deps.repo,
    saveService,
    config: deps.config,
  });
  const renderService = new RenderService({
    repo: deps.repo,
    artifactStore: deps.artifactStore,
    queue: deps.queue,
    compiler: deps.compiler,
    config: deps.config,
    logger: deps.logger,
  });

  // Request ID & timing middleware
  app.use((req: RequestWithId, res: Response, next: NextFunction) => {
    const requestId = `req_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    const startedAt = Date.now();
    res.on('finish', () => {
      deps.logger.info(
        {
          requestId,
          method: req.method,
          path: req.path,
          statusCode: res.statusCode,
          durationMs: Date.now() - startedAt,
        },
        'http request',
      );
    });
    next();
  });

  // CORS headers for browser microfrontend integration
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Access-Control-Allow-Origin', deps.config.corsOrigin);
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, Idempotency-Key, X-Document-Secret, X-Job-Secret',
    );
    res.setHeader('Access-Control-Expose-Headers', 'Retry-After, Content-Disposition, X-Request-Id');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(createRateLimiter(deps.config.rateLimitWindowMs, deps.config.rateLimitMaxRequests));

  app.use(
    express.json({
      limit: deps.config.maxJsonBodyBytes,
      strict: true,
    }),
  );

  // Application endpoints: /save, /render, /patch/preview, /patch/apply, /lint, /section, /snapshot, /outline
  const patchControllers = createPatchControllers(patchService);
  app.post('/save', createSaveController(saveService));
  app.post('/render', createRenderController(renderService));
  app.post('/patch/preview', patchControllers.handlePatchPreview);
  app.post('/patch/apply', patchControllers.handlePatchApply);
  app.post('/lint', patchControllers.handleLint);
  app.post('/section', patchControllers.handleSection);
  app.post('/snapshot', patchControllers.handleSnapshot);
  app.post('/outline', patchControllers.handleOutline);

  // Unknown routes always return JSON
  app.use((req: RequestWithId, res: Response) => {
    res.status(404).json({
      code: 'NOT_FOUND',
      message: 'Endpoint not found.',
      requestId: req.requestId,
    });
  });

  // Central JSON error handler (never leaks raw SQL, TeX logs, secrets, or HTML)
  app.use((err: unknown, req: RequestWithId, res: Response, _next: NextFunction) => {
    const requestId = req.requestId;

    if (err instanceof ApiError) {
      res.status(err.status).json(err.toResponseBody(requestId));
      return;
    }

    const bodyParserErr = err as { type?: string; status?: number };
    if (bodyParserErr?.type === 'entity.too.large' || bodyParserErr?.status === 413) {
      res.status(413).json({
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Request payload exceeds maximum allowed size.',
        requestId,
      });
      return;
    }

    if (err instanceof SyntaxError && bodyParserErr?.status === 400) {
      res.status(400).json({
        code: 'INVALID_REQUEST',
        message: 'Malformed JSON request body.',
        requestId,
      });
      return;
    }

    if (isTransientStorageError(err)) {
      deps.logger.error({ err, requestId }, 'Storage or database temporarily unavailable');
      res.status(503).json({
        code: 'STORAGE_UNAVAILABLE',
        message: 'Database or artifact storage is temporarily unavailable.',
        requestId,
      });
      return;
    }

    deps.logger.error({ err, requestId }, 'Unhandled error in HTTP handler');
    res.status(500).json({
      code: 'INTERNAL_ERROR',
      message: 'An unexpected server error occurred.',
      requestId,
    });
  });

  return { app, patchService, renderService, saveService };
}
