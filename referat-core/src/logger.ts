import pino, { type Logger } from 'pino';

export type AppLogger = Logger;

export function createLogger(level = 'info', silent = false): AppLogger {
  return pino({
    level: silent ? 'silent' : level,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers["x-document-secret"]',
        'headers.authorization',
        'headers["x-document-secret"]',
        'token',
        'rawToken',
        'documentSecret',
        'contentBase64',
      ],
      censor: '[REDACTED]',
    },
  });
}
