import type { NextFunction, Request, Response } from 'express';
import type { AppDatabase } from '../db/client.js';
import { resolveSession } from '../modules/auth/session.js';

/**
 * Cria o middleware que valida o JWT do cabecalho Authorization: Bearer e relê o
 * usuario no banco a cada requisicao: o papel vem do banco (nao do token), entao
 * mudar o papel ou remover o usuario vale na hora, mesmo com um token ainda valido.
 */
export function authenticate(jwtSecret: string, db: AppDatabase) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Unauthorized', message: 'Token de acesso ausente' });
      return;
    }

    const session = await resolveSession(jwtSecret, db, header.slice('Bearer '.length));
    if (!session.ok) {
      res.status(401).json({ error: 'Unauthorized', message: session.message });
      return;
    }
    // Disponibiliza a identidade autenticada (com o papel atual) para os handlers seguintes.
    const user = session.user;
    req.user = { id: user.id, tenantId: user.tenantId, role: user.role, email: user.email };
    next();
  };
}
