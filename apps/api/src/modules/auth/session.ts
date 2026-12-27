import type { AppDatabase } from '../../db/client.js';
import type { User } from '../../db/schema.js';
import { findUserById } from '../../repositories/users.repo.js';
import { verifyToken } from './auth.service.js';

/** Motivo pelo qual um token deixou de valer (mensagem segura para devolver ao cliente). */
export type SessionFailure = { ok: false; message: string };

/** Sessao valida: o usuario atual do banco (o papel nunca vem do token). */
export type SessionSuccess = { ok: true; user: User; iat: number };

/**
 * Resolve um JWT em usuario: confere assinatura e validade, que o usuario ainda
 * existe na mesma empresa e que o token nao foi emitido antes de uma redefinicao
 * de senha. Usado pelo middleware HTTP e pelo canal de tempo real.
 */
export async function resolveSession(
  jwtSecret: string,
  db: AppDatabase,
  token: string,
): Promise<SessionSuccess | SessionFailure> {
  let claims;
  try {
    claims = await verifyToken(token, jwtSecret);
  } catch {
    return { ok: false, message: 'Token invalido ou expirado' };
  }

  // Falha de banco aqui propaga (vira 500 no HTTP), nao e tratada como token invalido.
  const user = await findUserById(db, claims.sub);
  // Usuario removido ou token de outra empresa: o token nao vale mais.
  if (!user || user.tenantId !== claims.tid) {
    return { ok: false, message: 'Token invalido ou expirado' };
  }
  // Sessoes emitidas antes de uma redefinicao de senha deixam de valer.
  if (!isSessionStillValid(user, claims.iat)) {
    return { ok: false, message: 'Sessao encerrada: entre novamente' };
  }
  return { ok: true, user, iat: claims.iat };
}

/** O token (emitido em `iat`, em segundos) ainda vale para o usuario? Falso apos redefinir a senha. */
export function isSessionStillValid(user: Pick<User, 'sessionsValidFrom'>, iat: number): boolean {
  return !(user.sessionsValidFrom && iat < Math.floor(user.sessionsValidFrom.getTime() / 1000));
}
