import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface CoreConfig {
  port: number;
  databaseUrl: string;
  documentServiceUrl: string;
  sourceIngestUrl: string;
  languageToolUrl?: string;
  artifactStorageDir: string;
  skillsDir: string;
  webHostDistDir?: string;
  secretHmacKey: string;
  maxJsonBodyBytes: number;
  maxSourceUploadBytes: number;
  ingestConcurrency: number;
  ingestTimeoutMs: number;
  renderPollTimeoutMs: number;
  corsOrigin: string;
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

export function loadConfig(env: NodeJS.ProcessEnv = process.env): CoreConfig {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const defaultSkillsDir = path.resolve(currentDir, '../../skills');

  const secretHmacKey =
    env.SECRET_HMAC_KEY?.trim() || crypto.randomBytes(32).toString('hex');

  return {
    port: parsePositiveInt(env.PORT, 4000, 'PORT'),
    databaseUrl:
      env.DATABASE_URL?.trim() || 'postgres://referat:referat@localhost:5432/referat',
    documentServiceUrl: (env.DOCUMENT_SERVICE_URL?.trim() || 'http://localhost:3000').replace(
      /\/+$/,
      '',
    ),
    sourceIngestUrl: (env.SOURCE_INGEST_URL?.trim() || 'http://localhost:8001').replace(
      /\/+$/,
      '',
    ),
    languageToolUrl: env.LANGUAGETOOL_URL?.trim()
      ? env.LANGUAGETOOL_URL.trim().replace(/\/+$/, '')
      : undefined,
    artifactStorageDir: path.resolve(
      env.ARTIFACT_STORAGE_DIR?.trim() || path.join(process.cwd(), 'data', 'artifacts'),
    ),
    skillsDir: path.resolve(env.SKILLS_DIR?.trim() || defaultSkillsDir),
    webHostDistDir: env.WEB_HOST_DIST_DIR?.trim()
      ? path.resolve(env.WEB_HOST_DIST_DIR.trim())
      : undefined,
    secretHmacKey,
    maxJsonBodyBytes: parsePositiveInt(
      env.MAX_JSON_BODY_BYTES,
      30 * 1024 * 1024,
      'MAX_JSON_BODY_BYTES',
    ),
    maxSourceUploadBytes: parsePositiveInt(
      env.MAX_SOURCE_UPLOAD_BYTES,
      50 * 1024 * 1024,
      'MAX_SOURCE_UPLOAD_BYTES',
    ),
    ingestConcurrency: parsePositiveInt(env.INGEST_CONCURRENCY, 1, 'INGEST_CONCURRENCY'),
    ingestTimeoutMs: parsePositiveInt(env.INGEST_TIMEOUT_MS, 180_000, 'INGEST_TIMEOUT_MS'),
    renderPollTimeoutMs: parsePositiveInt(env.RENDER_POLL_TIMEOUT_MS, 25_000, 'RENDER_POLL_TIMEOUT_MS'),
    corsOrigin: env.CORS_ORIGIN?.trim() || '*',
    logLevel: env.LOG_LEVEL?.trim() || 'info',
  };
}
