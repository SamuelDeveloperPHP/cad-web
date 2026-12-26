import type { NextFunction, Request, Response } from 'express';
import type { AppDatabase } from '../db/client.js';
import { verifyToken } from '../modules/auth/auth.service.js';
import { findUserById } from '../repositories/users.repo.js';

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

    const token = header.slice('Bearer '.length);
    let claims;
    try {
      claims = await verifyToken(token, jwtSecret);
    } catch {
      res.status(401).json({ error: 'Unauthorized', message: 'Token invalido ou expirado' });
      return;
    }

    // Falha de banco aqui vira 500 (nao 401): o erro segue para o errorHandler.
    const user = await findUserById(db, claims.sub);
    // Usuario removido ou token de outra empresa: o token nao vale mais.
    if (!user || user.tenantId !== claims.tid) {
      res.status(401).json({ error: 'Unauthorized', message: 'Token invalido ou expirado' });
      return;
    }
    // Sessoes emitidas antes de uma redefinicao de senha deixam de valer.
    if (
      user.sessionsValidFrom &&
      claims.iat < Math.floor(user.sessionsValidFrom.getTime() / 1000)
    ) {
      res.status(401).json({ error: 'Unauthorized', message: 'Sessao encerrada: entre novamente' });
      return;
    }
    // Disponibiliza a identidade autenticada (com o papel atual) para os handlers seguintes.
    req.user = { id: user.id, tenantId: user.tenantId, role: user.role, email: user.email };
    next();
  };
}
