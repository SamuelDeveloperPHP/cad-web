// Rotas de quem hospeda (métricas, erros e backups), protegidas por OPS_TOKEN. Ficam fora de /api: o Nginx não
// as publica. Sem OPS_TOKEN configurado elas não existem.
import { createHash, timingSafeEqual } from 'node:crypto';
import express from 'express';
import type { NextFunction, Request, RequestHandler, Response, Router } from 'express';
import { z } from 'zod';
import type { AppDatabase } from '../../db/client.js';
import { listBackupRuns, listErrorEvents, resolveErrorEvent } from '../../repositories/observability.repo.js';
import type { Metrics } from './metrics.js';

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

function requireOpsToken(token: string): RequestHandler {
  const expected = digest(`Bearer ${token}`);

  return (req: Request, res: Response, next: NextFunction) => {
    if (!timingSafeEqual(digest(req.headers.authorization ?? ''), expected)) {
      res.status(401).json({ error: 'Unauthorized', message: 'Informe a chave de operacao.' });
      return;
    }
    next();
  };
}

const listQuery = z.object({ all: z.enum(['0', '1']).optional(), limit: z.coerce.number().int().min(1).max(500).optional() });

export function opsRoutes(deps: Readonly<{ db: AppDatabase; metrics: Metrics; token: string }>): Router {
  const router = express.Router();
  const guard = requireOpsToken(deps.token);

  router.get('/metrics', guard, async (_req, res) => {
    res.type(deps.metrics.registry.contentType).send(await deps.metrics.registry.metrics());
  });

  router.get('/ops/errors', guard, async (req, res) => {
    const query = listQuery.safeParse(req.query);
    const options = query.success ? query.data : {};
    res.json({ errors: await listErrorEvents(deps.db, { includeResolved: options.all === '1', limit: options.limit ?? 100 }) });
  });

  router.post('/ops/errors/:errorId/resolve', guard, async (req: Request<{ errorId: string }>, res) => {
    const id = z.uuid().safeParse(req.params.errorId);

    if (!id.success || !(await resolveErrorEvent(deps.db, id.data))) {
      res.status(404).json({ error: 'NotFound', message: 'Erro nao encontrado.' });
      return;
    }
    res.status(204).end();
  });

  router.get('/ops/backups', guard, async (_req, res) => {
    res.json({ backups: await listBackupRuns(deps.db, 60) });
  });

  return router;
}
