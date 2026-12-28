// Erros do editor no navegador. A rota é pública (um erro pode acontecer antes do login), por isso é pequena,
// limitada por endereço e não devolve nada.
import express from 'express';
import type { Request, Router } from 'express';
import { rateLimit, type Store } from 'express-rate-limit';
import { z } from 'zod';
import type { ErrorTracker } from './errorTracker.js';

const clientError = z
  .object({
    kind: z.enum(['error', 'rejection', 'render']),
    name: z.string().max(100),
    message: z.string().max(2000),
    stack: z.string().max(8000).optional(),
    path: z.string().max(300),
    release: z.string().max(60).optional(),
  })
  .strict();

export function clientErrorRoutes(deps: Readonly<{ errors: ErrorTracker; rateLimit: boolean; rateLimitStore?: Store }>): Router {
  const router = express.Router();

  if (deps.rateLimit) {
    router.use(
      rateLimit({
        windowMs: 60_000,
        limit: 30,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        ...(deps.rateLimitStore ? { store: deps.rateLimitStore } : {}),
      }),
    );
  }

  router.post('/', express.json({ limit: '16kb' }), async (req: Request, res) => {
    const report = clientError.safeParse(req.body);

    if (!report.success) {
      res.status(422).json({ error: 'ValidationError', message: 'Relatorio de erro invalido.' });
      return;
    }

    const { kind, name, message, stack, path, release } = report.data;
    await deps.errors.capture({
      source: 'web',
      name,
      message,
      stack: stack ?? '',
      context: {
        kind,
        path,
        userAgent: (req.headers['user-agent'] ?? '').slice(0, 200),
        ...(release !== undefined ? { release } : {}),
      },
    });
    res.status(204).end();
  });

  return router;
}
