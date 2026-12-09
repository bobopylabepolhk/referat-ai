import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { DocumentSnapshot, FormattingProfile } from '@referat-ai/document-model';
import { exportToLatex } from '@referat-ai/tex-exporter';

const execFileAsync = promisify(execFile);

export class CompileError extends Error {
  public readonly code: string;
  public readonly nodeId?: string;
  public readonly isTransient: boolean;

  constructor(
    code: string,
    message: string,
    options?: { nodeId?: string; isTransient?: boolean },
  ) {
    super(message);
    this.name = 'CompileError';
    this.code = code;
    this.nodeId = options?.nodeId;
    this.isTransient = options?.isTransient ?? false;
  }
}

export interface ILatexCompiler {
  compile(
    snapshot: DocumentSnapshot,
    profile: FormattingProfile,
    attachmentBytes: Map<string, Uint8Array>,
  ): Promise<Uint8Array>;
}

export function buildTexCommandArgs(texFile = 'main.tex'): string[] {
  return ['-no-shell-escape', '-interaction=nonstopmode', '-halt-on-error', texFile];
}

export class SandboxedLatexCompiler implements ILatexCompiler {
  private readonly texBin: string;
  private readonly compileTimeoutMs: number;
  private readonly maxPdfBytes: number;

  constructor(
    options: { texBin?: string; compileTimeoutMs?: number; maxPdfBytes?: number } = {},
  ) {
    this.texBin = options.texBin ?? 'pdflatex';
    this.compileTimeoutMs = options.compileTimeoutMs ?? 90_000;
    this.maxPdfBytes = options.maxPdfBytes ?? 50 * 1024 * 1024;
  }

  public async compile(
    snapshot: DocumentSnapshot,
    profile: FormattingProfile,
    attachmentBytes: Map<string, Uint8Array>,
  ): Promise<Uint8Array> {
    let exported: ReturnType<typeof exportToLatex>;
    try {
      exported = exportToLatex(snapshot, profile, { strictMath: true });
    } catch (err) {
      throw new CompileError(
        'TEX_EXPORT_FAILED',
        err instanceof Error ? err.message : 'Failed to export LaTeX source.',
      );
    }

    const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'referat-tex-'));
    try {
      await fs.writeFile(path.join(workDir, 'main.tex'), exported.tex, 'utf8');

      for (const [attachmentId, relPath] of exported.assetPaths.entries()) {
        const bytes = attachmentBytes.get(attachmentId);
        if (!bytes) {
          throw new CompileError(
            'MISSING_ATTACHMENT_BYTES',
            `Missing attachment "${attachmentId}" required for compilation.`,
            { nodeId: attachmentId },
          );
        }
        const safeRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
        if (safeRel.includes('..')) {
          throw new CompileError('INVALID_ASSET_PATH', 'Invalid attachment asset path.');
        }
        const fullAssetPath = path.join(workDir, safeRel);
        await fs.mkdir(path.dirname(fullAssetPath), { recursive: true });
        await fs.writeFile(fullAssetPath, bytes);
      }

      const args = buildTexCommandArgs('main.tex');
      const env: Record<string, string> = {
        PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
        HOME: workDir,
        TEXMFVAR: path.join(workDir, '.texmf-var'),
        openout_any: 'p',
        openin_any: 'p',
      };

      const startTime = Date.now();
      for (let pass = 0; pass < 2; pass++) {
        const remaining = this.compileTimeoutMs - (Date.now() - startTime);
        if (remaining <= 0) {
          throw new CompileError(
            'TEX_TIMEOUT',
            'LaTeX compilation exceeded the allowed execution time.',
          );
        }
        try {
          await execFileAsync(this.texBin, args, {
            cwd: workDir,
            env,
            timeout: remaining,
            maxBuffer: 4 * 1024 * 1024,
          });
        } catch (err) {
          const execErr = err as { killed?: boolean; signal?: string; code?: string };
          if (execErr.killed || execErr.signal === 'SIGTERM') {
            throw new CompileError(
              'TEX_TIMEOUT',
              'LaTeX compilation exceeded the allowed execution time.',
            );
          }
          if (execErr.code === 'ENOENT') {
            throw new CompileError(
              'TEX_ENGINE_UNAVAILABLE',
              'LaTeX engine is not available in this worker.',
              { isTransient: false },
            );
          }
          throw new CompileError(
            'TEX_COMPILE_FAILED',
            'LaTeX compilation failed for this revision.',
          );
        }
      }

      const pdfPath = path.join(workDir, 'main.pdf');
      const stat = await fs.stat(pdfPath);
      if (stat.size > this.maxPdfBytes) {
        throw new CompileError(
          'PDF_TOO_LARGE',
          'Compiled PDF output exceeds maximum allowed size.',
        );
      }
      const pdfBuf = await fs.readFile(pdfPath);
      return new Uint8Array(pdfBuf);
    } finally {
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

export class StubLatexCompiler implements ILatexCompiler {
  private readonly delayMs: number;
  private readonly failForDocumentIds: Set<string>;

  constructor(options: { delayMs?: number; failForDocumentIds?: string[] } = {}) {
    this.delayMs = options.delayMs ?? 15;
    this.failForDocumentIds = new Set(options.failForDocumentIds ?? []);
  }

  public async compile(
    snapshot: DocumentSnapshot,
    profile: FormattingProfile,
    attachmentBytes: Map<string, Uint8Array>,
  ): Promise<Uint8Array> {
    if (this.delayMs > 0) {
      await new Promise((r) => setTimeout(r, this.delayMs));
    }

    if (this.failForDocumentIds.has(snapshot.documentId)) {
      throw new CompileError(
        'TEX_COMPILE_FAILED',
        'LaTeX compilation failed for this revision.',
      );
    }

    const exported = exportToLatex(snapshot, profile, { strictMath: true });
    for (const attachmentId of exported.assetPaths.keys()) {
      if (!attachmentBytes.has(attachmentId)) {
        throw new CompileError(
          'MISSING_ATTACHMENT_BYTES',
          `Missing attachment "${attachmentId}" for compilation.`,
          { nodeId: attachmentId },
        );
      }
    }

    const header = `%PDF-1.4\n% referat-ai doc=${snapshot.documentId} rev=${snapshot.revision} profile=${profile.id}@${profile.version}\n`;
    const body = `1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Count 0 >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`;
    return new Uint8Array(Buffer.from(header + body, 'utf8'));
  }
}
