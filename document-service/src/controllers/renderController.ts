import type { Request, Response } from 'express';
import { ApiError } from '../errors.ts';
import { extractCallerContext } from '../security/auth.ts';
import type { RenderService } from '../services/renderService.ts';

export function createRenderController(renderService: RenderService) {
  return async function handleRender(req: Request, res: Response): Promise<void> {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new ApiError(400, 'INVALID_REQUEST', 'Request body must be a JSON object.');
    }

    const caller = extractCallerContext(req);
    const action = (body as { action?: unknown }).action;

    if (action === 'submit') {
      const result = await renderService.submit({ rawBody: body, caller });
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      res.status(result.statusCode).json(result.body);
      return;
    }

    if (action === 'status') {
      const statusBody = await renderService.getStatus({ rawBody: body, caller });
      res.status(200).json(statusBody);
      return;
    }

    if (action === 'result') {
      const result = await renderService.getResult({ rawBody: body, caller });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).send(Buffer.from(result.pdfBytes));
      return;
    }

    throw new ApiError(
      400,
      'INVALID_REQUEST',
      'Invalid or missing render action. Expected "submit", "status", or "result".',
    );
  };
}
