import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadEnv } from './env.js';

describe('configuracao do Redis (varias instancias)', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('sem REDIS_URL fica tudo na memoria de uma instancia', () => {
    vi.stubEnv('REDIS_URL', '');
    vi.stubEnv('INSTANCE_ID', '');
    vi.stubEnv('REDIS_KEY_PREFIX', '');
    expect(loadEnv()).toMatchObject({ redisUrl: undefined, instanceId: undefined, redisKeyPrefix: undefined });
  });

  it('le o endereco, o nome da instancia e o prefixo, e recusa valores invalidos', () => {
    vi.stubEnv('REDIS_URL', 'redis://redis:6379');
    vi.stubEnv('INSTANCE_ID', 'api-2');
    vi.stubEnv('REDIS_KEY_PREFIX', 'homolog:');
    expect(loadEnv()).toMatchObject({ redisUrl: 'redis://redis:6379', instanceId: 'api-2', redisKeyPrefix: 'homolog:' });
    vi.stubEnv('REDIS_URL', 'rediss://redis.exemplo.com:6380');
    expect(loadEnv().redisUrl).toBe('rediss://redis.exemplo.com:6380');
    vi.stubEnv('REDIS_URL', 'http://redis:6379');
    expect(() => loadEnv()).toThrow(/REDIS_URL/);
    vi.stubEnv('REDIS_URL', 'redis://redis:6379');
    vi.stubEnv('INSTANCE_ID', 'nome com espaco');
    expect(() => loadEnv()).toThrow(/INSTANCE_ID/);
  });
});
