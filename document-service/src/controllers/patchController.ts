import type { Request, Response } from 'express';
import { extractCallerContext, type CallerContext } from '../security/auth.ts';
import type { PatchService } from '../services/patchService.ts';

function jsonHandler(
  handler: (req: Request, caller: CallerContext) => Promise<{ statusCode: number; body: unknown }>,
) {
  return async function handlePatchRoute(req: Request, res: Response): Promise<void> {
    const caller = extractCallerContext(req);
    const result = await handler(req, caller);
    res.status(result.statusCode).json(result.body);
  };
}

export function createPatchControllers(patchService: PatchService) {
  return {
    handlePatchPreview: jsonHandler(async (req, caller) => ({
      statusCode: 200,
      body: await patchService.previewPatch({ rawBody: req.body, caller }),
    })),
    handlePatchApply: jsonHandler((req, caller) =>
      patchService.applyPatch({
        rawBody: req.body,
        idempotencyKey: req.header('idempotency-key'),
        caller,
      }),
    ),
    handleLint: jsonHandler(async (req, caller) => ({
      statusCode: 200,
      body: await patchService.lintDocument({ rawBody: req.body, caller }),
    })),
    handleSection: jsonHandler(async (req, caller) => ({
      statusCode: 200,
      body: await patchService.getSection({ rawBody: req.body, caller }),
    })),
    handleSnapshot: jsonHandler(async (req, caller) => ({
      statusCode: 200,
      body: await patchService.getSnapshot({ rawBody: req.body, caller }),
    })),
    handleOutline: jsonHandler(async (req, caller) => ({
      statusCode: 200,
      body: await patchService.getOutline({ rawBody: req.body, caller }),
    })),
  };
}
