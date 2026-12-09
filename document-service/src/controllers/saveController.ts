import type { Request, Response } from 'express';
import { extractCallerContext } from '../security/auth.ts';
import type { SaveService } from '../services/saveService.ts';

export function createSaveController(saveService: SaveService) {
  return async function handleSave(req: Request, res: Response): Promise<void> {
    const caller = extractCallerContext(req);
    const idempotencyKey = req.header('idempotency-key');
    const result = await saveService.executeSave({
      rawBody: req.body,
      idempotencyKey,
      caller,
    });

    res.status(result.statusCode).json(result.body);
  };
}
