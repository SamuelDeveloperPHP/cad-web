import request from 'supertest';
import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { makeTestApp, type TestApp } from '../test/makeTestApp.js';
import { REDIS_AVAILABLE, startTestRedis, type TestRedis } from '../test/redis.js';
import { RedisRateLimitStore } from './redisRateLimitStore.js';

describe.skipIf(!REDIS_AVAILABLE)('limite de tentativas em Redis', () => {
  let redis: TestRedis;
  const stores: RedisRateLimitStore[] = [];
  const apps: TestApp[] = [];
  let counter = 0;
  // Redis de CI/dev pode ser compartilhado e durar: cada execucao usa chaves proprias.
  const runId = Date.now().toString(36);

  beforeAll(async () => {
    const started = await startTestRedis();
    if (!started) throw new Error('Sem Redis para os testes');
    redis = started;
  }, 20_000);

  afterAll(async () => {
    await redis?.stop();
  });

  afterEach(async () => {
    await Promise.all(stores.splice(0).map((store) => store.shutdown()));
    for (const app of apps.splice(0).reverse()) await app.close();
  });

  const makeStore = (prefix: string, name = 'auth', url = redis.url): RedisRateLimitStore => {
    const store = new RedisRateLimitStore({ redisUrl: url, keyPrefix: prefix, name });
    store.init({ windowMs: 60_000 } as never);
    stores.push(store);
    return store;
  };

  it('conta por chave, com a janela vindo do Redis, e duas instancias somam no mesmo contador', async () => {
    counter += 1;
    const prefix = `rl${runId}-${counter}:`;
    const a = makeStore(prefix);
    const b = makeStore(prefix);
    await Promise.all([a.ready(), b.ready()]);

    expect((await a.increment('1.2.3.4')).totalHits).toBe(1);
    expect((await b.increment('1.2.3.4')).totalHits).toBe(2);
    const third = await a.increment('1.2.3.4');
    expect(third.totalHits).toBe(3);
    // A janela esta em curso: o reinicio fica entre agora e 60 s.
    const left = third.resetTime!.getTime() - Date.now();
    expect(left).toBeGreaterThan(50_000);
    expect(left).toBeLessThanOrEqual(60_000);
    // Outro cliente tem o seu contador.
    expect((await a.increment('5.6.7.8')).totalHits).toBe(1);

    await b.decrement('1.2.3.4');
    expect((await a.increment('1.2.3.4')).totalHits).toBe(3);
    await a.resetKey('1.2.3.4');
    expect((await b.increment('1.2.3.4')).totalHits).toBe(1);
  });

  it('cada limitador e cada prefixo tem o seu contador', async () => {
    counter += 1;
    const auth = makeStore(`rl${runId}-${counter}:`, 'auth');
    const errors = makeStore(`rl${runId}-${counter}:`, 'client-errors');
    const other = makeStore(`rl${runId}-${counter}x:`, 'auth');
    await Promise.all([auth.ready(), errors.ready(), other.ready()]);
    await auth.increment('k');
    await auth.increment('k');
    expect((await errors.increment('k')).totalHits).toBe(1);
    expect((await other.increment('k')).totalHits).toBe(1);
  });

  it('a janela vence: o contador volta a zero', async () => {
    counter += 1;
    const store = new RedisRateLimitStore({ redisUrl: redis.url, keyPrefix: `rl${runId}-${counter}:`, name: 'curta' });
    store.init({ windowMs: 200 } as never);
    stores.push(store);
    await store.ready();
    expect((await store.increment('k')).totalHits).toBe(1);
    expect((await store.increment('k')).totalHits).toBe(2);
    await new Promise((resolve) => setTimeout(resolve, 260));
    expect((await store.increment('k')).totalHits).toBe(1);
  });

  it('sem Redis conta na memoria da instancia em vez de recusar tudo', async () => {
    // Porta fechada: nada escuta.
    const store = makeStore('rl:', 'auth', 'redis://127.0.0.1:1');
    expect(await store.ready(300)).toBe(false);
    expect((await store.increment('k')).totalHits).toBe(1);
    expect((await store.increment('k')).totalHits).toBe(2);
    await store.decrement('k');
    expect((await store.increment('k')).totalHits).toBe(2);
    await store.resetKey('k');
    expect((await store.increment('k')).totalHits).toBe(1);
  });

  it('duas instancias da API dividem o limite de tentativas de login (429 na 51a, mesmo repartidas)', async () => {
    counter += 1;
    const prefix = `rl${runId}-${counter}:`;
    const storeFor = (name: string) => makeStore(prefix, name);
    // O contador local so atende na falta do Redis: espera as conexoes subirem para o teste ser deterministico.
    const first = await makeTestApp({ rateLimit: true, rateLimitStore: storeFor });
    apps.push(first);
    const second = await makeTestApp({ rateLimit: true, rateLimitStore: storeFor, shareDatabaseWith: first });
    apps.push(second);

    await Promise.all(stores.map((store) => store.ready()));

    const attempt = (app: TestApp) =>
      request(app.app).post('/api/v1/auth/login').send({ email: 'ninguem@acme.com', password: 'errada-errada' });
    for (let index = 0; index < 50; index += 1) {
      const res = await attempt(index % 2 === 0 ? first : second);
      expect(res.status).toBe(401);
    }
    // Cada instancia viu so 25; juntas passaram do limite.
    expect((await attempt(first)).status).toBe(429);
    expect((await attempt(second)).status).toBe(429);
  }, 60_000);

  it('o Redis fica limpo de chaves sem validade (toda chave do limite expira)', async () => {
    counter += 1;
    const prefix = `rl${runId}-${counter}:`;
    const store = makeStore(prefix);
    await store.ready();
    await store.increment('k');
    const probe = new Redis(redis.url);
    try {
      const keys = await probe.keys(`${prefix}*`);
      expect(keys).toHaveLength(1);
      expect(await probe.pttl(keys[0]!)).toBeGreaterThan(0);
    } finally {
      probe.disconnect();
    }
  });
});
