import type { IncomingMessage } from 'node:http';

/**
 * Endereço de quem abriu a conexão, com a mesma regra do `trust proxy` numérico do Express: de trás para a frente,
 * pula um item de X-Forwarded-For por proxy confiável. Sem proxies configurados, o cabeçalho é ignorado.
 */
export function clientIp(request: Pick<IncomingMessage, 'headers' | 'socket'>, trustProxy = 0): string | undefined {
  const forwarded = String(request.headers['x-forwarded-for'] ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
  const chain = [...forwarded, request.socket.remoteAddress ?? ''];

  return chain[Math.max(0, chain.length - 1 - trustProxy)] || undefined;
}
