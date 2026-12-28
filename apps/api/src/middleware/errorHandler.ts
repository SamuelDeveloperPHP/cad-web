import type { ErrorRequestHandler, NextFunction, Request, Response } from 'express';
import type { Logger } from 'pino';
import { env } from '../env.js';
import { HttpError } from '../errors.js';
import type { ErrorTracker } from '../modules/observability/errorTracker.js';
import { routeLabel } from '../modules/observability/metrics.js';

/** Falhas do leitor de corpo (JSON invalido, grande demais): o status 4xx ja vem no erro. */
const clientFault = (err: unknown): number | null => {
  const { status, type } = (err ?? {}) as { status?: unknown; type?: unknown };
  return typeof type === 'string' && typeof status === 'number' && status >= 400 && status < 500 ? status : null;
};

// Trata erros nao capturados, registra e devolve uma resposta JSON padronizada.
// Mantem a assinatura de quatro argumentos que o Express exige para
// reconhecer o middleware como tratador de erros.
export function createErrorHandler(errors: ErrorTracker): ErrorRequestHandler {
  return (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
    // Erros HTTP esperados viram a resposta correspondente, sem poluir o log de erros.
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.code, message: err.message });
      return;
    }

    const status = clientFault(err);
    if (status !== null) {
      res.status(status).json({ error: 'BadRequest', message: 'Corpo da requisicao invalido ou grande demais.' });
      return;
    }

    const { id, log } = req as Request & { id?: string; log?: Logger };
    const context = { method: req.method, route: routeLabel(req), path: req.originalUrl, status: 500, requestId: id };

    // `tracked` avisa o gancho do logger que o erro ja foi registrado aqui.
    if (log) log.error({ err, tracked: true }, 'erro nao tratado');
    else if (env.nodeEnv !== 'test') console.error('[api] erro nao tratado:', err);
    void errors.capture({ source: 'api', error: err, context });

    // Em producao, nao expoe detalhes internos ao cliente; so uma mensagem generica.
    const message =
      env.nodeEnv === 'production'
        ? 'Erro interno inesperado'
        : err instanceof Error
          ? err.message
          : 'Erro interno inesperado';

    res.status(500).json({ error: 'InternalServerError', message, requestId: id });
  };
}
