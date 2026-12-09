import crypto from 'node:crypto';
import path from 'node:path';

export interface AppConfig {
  port: number;
  databaseUrl: string;
  artifactStorageDir: string;
  secretHmacKey: string;
  maxJsonBodyBytes: number;
  maxDecodedAttachmentBytes: number;
  maxPdfBytes: number;
  compileTimeoutMs: number;
  renderRetentionMs: number;
  idempotencyRetentionMs: number;
  renderConcurrency: number;
  rateLimitWindowMs: number;
  rateLimitMaxRequests: number;
  corsOrigin: string;
  texBin: string;
  logLevel: string;
}

function parsePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid positive integer for ${name}: ${raw}`);
  }
  return parsed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const secretHmacKey =
    env.SECRET_HMAC_KEY?.trim() || crypto.randomBytes(32).toString('hex');

  return {
    port: parsePositiveInt(env.PORT, 3000, 'PORT'),
    databaseUrl:
      env.DATABASE_URL?.trim() || 'postgres://referat:referat@localhost:5432/referat',
    artifactStorageDir: path.resolve(
      env.ARTIFACT_STORAGE_DIR?.trim() || path.join(process.cwd(), 'data', 'artifacts'),
    ),
    secretHmacKey,
    maxJsonBodyBytes: parsePositiveInt(
      env.MAX_JSON_BODY_BYTES,
      20 * 1024 * 1024,
      'MAX_JSON_BODY_BYTES',
    ),
    maxDecodedAttachmentBytes: parsePositiveInt(
      env.MAX_DECODED_ATTACHMENT_BYTES,
      10 * 1024 * 1024,
      'MAX_DECODED_ATTACHMENT_BYTES',
    ),
    maxPdfBytes: parsePositiveInt(
      env.MAX_PDF_BYTES,
      50 * 1024 * 1024,
      'MAX_PDF_BYTES',
    ),
    compileTimeoutMs: parsePositiveInt(
      env.COMPILE_TIMEOUT_MS,
      90_000,
      'COMPILE_TIMEOUT_MS',
    ),
    renderRetentionMs: parsePositiveInt(
      env.RENDER_RETENTION_MS,
      24 * 60 * 60 * 1000,
      'RENDER_RETENTION_MS',
    ),
    idempotencyRetentionMs: parsePositiveInt(
      env.IDEMPOTENCY_RETENTION_MS,
      24 * 60 * 60 * 1000,
      'IDEMPOTENCY_RETENTION_MS',
    ),
    renderConcurrency: parsePositiveInt(
      env.RENDER_CONCURRENCY,
      2,
      'RENDER_CONCURRENCY',
    ),
    rateLimitWindowMs: parsePositiveInt(
      env.RATE_LIMIT_WINDOW_MS,
      60_000,
      'RATE_LIMIT_WINDOW_MS',
    ),
    rateLimitMaxRequests: parsePositiveInt(
      env.RATE_LIMIT_MAX_REQUESTS,
      120,
      'RATE_LIMIT_MAX_REQUESTS',
    ),
    corsOrigin: env.CORS_ORIGIN?.trim() || '*',
    texBin: env.TEX_ENGINE?.trim() || 'pdflatex',
    logLevel: env.LOG_LEVEL?.trim() || 'info',
  };
}
