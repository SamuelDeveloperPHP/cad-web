import express from 'express';
import type { Router } from 'express';
import { sql } from 'drizzle-orm';
import type { AppDatabase } from '../db/client.js';

/**
 * Monta as rotas de saude do servico: liveness em `/` (o processo esta no ar)
 * e readiness em `/ready` (o processo consegue falar com o banco). O Redis (varias instancias) entra como aviso:
 * sem ele a API continua atendendo o REST, so o tempo real entre instancias fica parado; tirar a instancia do ar
 * por isso derrubaria tudo, entao a resposta segue 200 com `redis: "down"` e `status: "degraded"`.
 */
export function createHealthRouter(db: AppDatabase, redisCheck?: () => Promise<boolean>): Router {
  const router = express.Router();

  // Liveness: responde sempre que o processo esta de pe.
  router.get('/', (_req, res) => {
    res.json({
      status: 'ok',
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
    });
  });

  // Readiness: so fica pronto se o banco responde a uma consulta trivial.
  router.get('/ready', async (_req, res) => {
    try {
      await db.execute(sql`select 1`);
      if (redisCheck) {
        const redisUp = await redisCheck().catch(() => false);
        res.json({ status: redisUp ? 'ready' : 'degraded', redis: redisUp ? 'up' : 'down' });
        return;
      }
      res.json({ status: 'ready' });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });

  return router;
}
