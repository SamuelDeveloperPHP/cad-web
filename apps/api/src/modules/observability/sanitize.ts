// Os relatórios de erro não podem levar dados pessoais nem segredos: tudo passa por aqui antes de ser gravado.

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const BEARER = /Bearer\s+[A-Za-z0-9._~+/=-]+/g;
const JWT = /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;
// Tokens de convite e de redefinição têm 40 caracteres ou mais; UUIDs (36) são preservados.
const LONG_SECRET = /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{40,}(?![A-Za-z0-9_-])/g;
const URL_QUERY = /(https?:\/\/[^\s?#)]+)[?#][^\s)]*/g;
// O Drizzle anexa os valores da consulta à mensagem (podem ser e-mails e hashes de senha).
const QUERY_PARAMS = /\n\s*params:[\s\S]*?(?=\n\s+at |$)/g;

export function sanitizeText(value: string, maxLength: number): string {
  const clean = value
    .replace(QUERY_PARAMS, '\nparams: [omitidos]')
    .replace(URL_QUERY, '$1')
    .replace(BEARER, 'Bearer [token]')
    .replace(JWT, '[token]')
    .replace(EMAIL, '[email]')
    .replace(LONG_SECRET, '[token]');

  return clean.length > maxLength ? `${clean.slice(0, maxLength - 1)}…` : clean;
}

/** Só o caminho: query e fragmento podem carregar token de convite ou de redefinição. */
export function sanitizePath(path: string): string {
  return sanitizeText(path.split(/[?#]/)[0] ?? '', 300);
}
