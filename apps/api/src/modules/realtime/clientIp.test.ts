import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import { clientIp } from './clientIp.js';

const request = (forwarded?: string) =>
  ({ headers: forwarded === undefined ? {} : { 'x-forwarded-for': forwarded }, socket: { remoteAddress: '172.18.0.6' } }) as unknown as IncomingMessage;

describe('endereço de quem abriu o canal ao vivo', () => {
  it('sem proxy configurado ignora o cabeçalho', () => {
    expect(clientIp(request('1.2.3.4'))).toBe('172.18.0.6');
  });

  it('pula um item por proxy, sem acreditar no que o cliente inventar', () => {
    expect(clientIp(request('203.0.113.7'), 1)).toBe('203.0.113.7');
    expect(clientIp(request('9.9.9.9, 203.0.113.7, 172.17.0.1'), 2)).toBe('203.0.113.7');
    expect(clientIp(request(), 2)).toBe('172.18.0.6');
  });
});
