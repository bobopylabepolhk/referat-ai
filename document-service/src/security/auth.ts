import type { Request } from 'express';

export interface CallerContext {
  documentSecret?: string;
  jobSecret?: string;
}

function readHeader(req: Request, name: string): string | undefined {
  const value = req.header(name)?.trim();
  return value ? value : undefined;
}

export function extractCallerContext(req: Request): CallerContext {
  return {
    documentSecret: readHeader(req, 'x-document-secret'),
    jobSecret: readHeader(req, 'x-job-secret'),
  };
}
