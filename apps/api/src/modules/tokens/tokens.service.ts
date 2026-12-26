import { createHash, randomBytes } from 'node:crypto';

/** Validade dos links, em milissegundos. */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const RESET_TTL_MS = 60 * 60 * 1000;
/** Intervalo minimo entre dois pedidos de redefinicao do mesmo usuario. */
export const RESET_THROTTLE_MS = 60 * 1000;

/** Token aleatorio de 256 bits (vai no link do e-mail) e o hash guardado no banco. */
export function generateToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashToken(token) };
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * Monta o link para o editor: `<APP_URL>?invite=<token>` (ou `reset`). O token vai na
 * query string; o app o le e tira da barra de enderecos na hora.
 */
export function buildLink(appUrl: string, key: 'invite' | 'reset', token: string): string {
  const url = new URL(appUrl);
  url.searchParams.set(key, token);
  return url.toString();
}
