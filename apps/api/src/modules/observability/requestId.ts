// Identificador da requisição: liga a resposta vista pelo usuário à linha de log e ao erro registrado.
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const ACCEPTED = /^[A-Za-z0-9._-]{8,64}$/;

export function requestId(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.headers['x-request-id'];
  const id = typeof incoming === 'string' && ACCEPTED.test(incoming) ? incoming : randomUUID();

  // O pino-http aproveita este id nos logs.
  (req as Request & { id: string }).id = id;
  res.setHeader('X-Request-Id', id);
  next();
}
