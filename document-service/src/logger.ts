import pino, { type Logger } from 'pino';

export type AppLogger = Logger;

export function createLogger(level = 'info', silent = false): AppLogger {
  return pino({
    level: silent ? 'silent' : level,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers["x-document-secret"]',
        'req.headers["x-job-secret"]',
        'req.headers["idempotency-key"]',
        'headers.authorization',
        'headers["x-document-secret"]',
        'headers["x-job-secret"]',
        'headers["idempotency-key"]',
        'documentSecret',
        'jobSecret',
        'snapshot',
        'attachments',
      ],
      censor: '[REDACTED]',
    },
  });
}
