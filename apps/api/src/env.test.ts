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

describe('limites dos arquivos de imagem', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('usam 25 MB por arquivo e sem cota quando nada e configurado', () => {
    vi.stubEnv('ASSET_MAX_MB', '');
    vi.stubEnv('ASSET_TENANT_QUOTA_MB', '');
    expect(loadEnv()).toMatchObject({ assetMaxMb: 25, assetTenantQuotaMb: 0 });
  });

  it('leem os valores e recusam o que nao for inteiro dentro do intervalo', () => {
    vi.stubEnv('ASSET_MAX_MB', '40');
    vi.stubEnv('ASSET_TENANT_QUOTA_MB', '2048');
    expect(loadEnv()).toMatchObject({ assetMaxMb: 40, assetTenantQuotaMb: 2048 });
    vi.stubEnv('ASSET_MAX_MB', '0');
    expect(() => loadEnv()).toThrow(/ASSET_MAX_MB/);
    vi.stubEnv('ASSET_MAX_MB', '25');
    vi.stubEnv('ASSET_TENANT_QUOTA_MB', '-1');
    expect(() => loadEnv()).toThrow(/ASSET_TENANT_QUOTA_MB/);
    vi.stubEnv('ASSET_TENANT_QUOTA_MB', '1,5');
    expect(() => loadEnv()).toThrow(/ASSET_TENANT_QUOTA_MB/);
  });
});
