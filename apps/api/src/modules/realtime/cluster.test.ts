import request from 'supertest';
import { Redis } from 'ioredis';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { drawings } from '../../db/schema.js';
import { makeTestApp, type TestApp } from '../../test/makeTestApp.js';
import { addUserAndLogin, createProject, registerAndLogin } from '../../test/helpers.js';
import { REDIS_AVAILABLE, startTestRedis, type TestRedis } from '../../test/redis.js';
import { Client, createDrawing } from '../../test/wsClient.js';

type Item = Record<string, unknown>;

const line = (id: string, x = 0): Item => ({ id, type: 'line', x });
const insert = (...items: Item[]): unknown => ({ collections: { entities: { key: 'id', insert: items } } });
const update = (...items: Item[]): unknown => ({ collections: { entities: { key: 'id', update: items } } });

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Espera a condicao ficar verdadeira (o canal entre instancias e os sinais de vida sao assincronos). */
async function until(check: () => boolean | Promise<boolean>, what: string, timeoutMs = 6000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) {
      throw new Error(`Nao aconteceu a tempo: ${what}`);
    }
    await sleep(40);
  }
}

async function readSnapshot(client: Client, reason?: 'join' | 'reset'): Promise<{ rev: number; document: Item }> {
  const begin = await client.next('snapshot-begin', (message) => reason === undefined || message.reason === reason);
  let text = '';
  for (let seq = 0; seq < begin.parts; seq += 1) {
    text += (await client.next('snapshot', (message) => message.seq === seq)).data;
  }
  return { rev: begin.rev, document: JSON.parse(text) as Item };
}

const ids = (document: Item): unknown[] => (document.entities as Item[]).map((entity) => entity.id);

describe.skipIf(!REDIS_AVAILABLE)('tempo real com varias instancias da API (Redis)', () => {
  let redis: TestRedis;
  let prefix = '';
  let counter = 0;
  let instances: Array<{ ctx: TestApp; wsUrl: string; alive: boolean }> = [];
  let admin = '';
  let projectId = '';
  let drawingId = '';
  const open: Client[] = [];

  beforeAll(async () => {
    const started = await startTestRedis();
    if (!started) {
      throw new Error('Sem Redis para os testes de varias instancias');
    }
    redis = started;
  }, 20_000);

  afterAll(async () => {
    await redis?.stop();
  });

  /** Sobe uma instancia da API sobre o banco da primeira, ligada ao mesmo Redis. */
  const spawnInstance = async (name: string, extra: { liveness?: number; ttl?: number } = {}): Promise<number> => {
    const first = instances[0]?.ctx;
    const ctx = await makeTestApp({
      ...(first ? { shareDatabaseWith: first } : {}),
      realtime: { flushDebounceMs: 60_000, flushMaxWaitMs: 60_000, heartbeatMs: 60_000 },
      cluster: {
        redisUrl: redis.url,
        instanceId: name,
        keyPrefix: prefix,
        livenessMs: extra.liveness ?? 100,
        ownershipTtlMs: extra.ttl ?? 1_500,
        rpcTimeoutMs: 3_000,
      },
    });
    const { wsUrl } = await ctx.listen();
    await ctx.realtime.ready();
    instances.push({ ctx, wsUrl, alive: true });
    return instances.length - 1;
  };

  const connect = async (index: number, token: string, clientId: string, drawing = drawingId): Promise<Client> => {
    const client = await Client.open(instances[index]!.wsUrl);
    open.push(client);
    client.send({ t: 'join', token, drawingId: drawing, clientId });
    return client;
  };
  const join = async (index: number, token: string, clientId: string) => {
    const client = await connect(index, token, clientId);
    const welcome = await client.next('welcome');
    const snapshot = await readSnapshot(client, 'join');
    return { client, welcome, snapshot };
  };
  const stored = async (): Promise<Item> => {
    const [row] = await instances[0]!.ctx.db.select().from(drawings).where(eq(drawings.id, drawingId));
    return row!.document as Item;
  };
  const ownerKey = async (): Promise<string | null> => {
    const probe = instances.find((instance) => instance.alive)!.ctx.cluster!;
    return probe.ownerOf(drawingId);
  };
  /** Derruba a instancia como numa queda: sem avisar ninguem e sem gravar nada. */
  const crash = async (index: number): Promise<void> => {
    const instance = instances[index]!;
    instance.alive = false;
    instance.ctx.cluster!.abandon();
  };

  beforeEach(async () => {
    counter += 1;
    prefix = `t${counter}-${Date.now()}:`;
    instances = [];
    await spawnInstance('inst-a');
    const app = instances[0]!.ctx.app;
    admin = await registerAndLogin(app, 'Acme', 'admin@acme.com');
    projectId = await createProject(app, admin, 'Projeto');
    drawingId = await createDrawing(app, admin, projectId);
  });

  afterEach(async () => {
    open.splice(0).forEach((client) => client.close());
    for (const instance of instances.reverse()) {
      await instance.ctx.close();
    }
    instances = [];
  });

  it('quem entra por outra instancia cai na sala da dona: presenca e documento sao os mesmos', async () => {
    await spawnInstance('inst-b');
    const editor = await addUserAndLogin(instances[0]!.ctx.app, admin, 'ed@acme.com', 'member');

    const a = await join(0, admin, 'cli-a-000001');
    expect(await ownerKey()).toBe('inst-a');
    const b = await join(1, editor.token, 'cli-b-000001');

    // A pessoa ligada a B esta na sala de A: ela ve o admin e o admin a ve.
    expect(b.welcome.peers.map((peer) => peer.email)).toEqual(['admin@acme.com']);
    const arrived = await a.client.next('peer-joined');
    expect(arrived.peer).toMatchObject({ email: 'ed@acme.com' });
    expect(b.snapshot.document).toEqual({ schemaVersion: '1.0.0', entities: [] });
    // O retrato so existe na dona; a origem nao carrega o documento ao vivo.
    expect(instances[1]!.ctx.realtime.stats().liveDocuments).toBe(0);
    expect(instances[0]!.ctx.realtime.stats().liveDocuments).toBe(1);

    b.client.close();
    expect((await a.client.next('peer-left')).sessionId).toBe(b.welcome.you.sessionId);
  });

  it('operacoes, cursores e bloqueios valem entre instancias, nos dois sentidos', async () => {
    await spawnInstance('inst-b');
    const editor = await addUserAndLogin(instances[0]!.ctx.app, admin, 'ed@acme.com', 'member');
    const a = await join(0, admin, 'cli-a-000002');
    const b = await join(1, editor.token, 'cli-b-000002');
    await a.client.next('peer-joined');

    // B -> dona -> A
    b.client.send({ t: 'op', ref: 1, delta: insert(line('e1')) });
    expect(await b.client.next('ack')).toEqual({ t: 'ack', ref: 1, rev: 1 });
    expect(await a.client.next('remote-op')).toMatchObject({ rev: 1, by: b.welcome.you.sessionId, delta: insert(line('e1')) });
    // A -> dona -> B
    a.client.send({ t: 'op', ref: 1, delta: update(line('e1', 7)) });
    expect(await a.client.next('ack')).toEqual({ t: 'ack', ref: 1, rev: 2 });
    expect(await b.client.next('remote-op')).toMatchObject({ rev: 2, by: a.welcome.you.sessionId });
    await b.client.expectNone('ack');

    // Cursor de quem esta em B chega a A, e o contrario.
    b.client.send({ t: 'cursor', x: 4, y: 5, space: 'model' });
    expect(await a.client.next('cursor')).toMatchObject({ sessionId: b.welcome.you.sessionId, x: 4, y: 5 });
    await sleep(90);
    a.client.send({ t: 'cursor', x: 8, y: 9, space: 'model' });
    expect(await b.client.next('cursor')).toMatchObject({ sessionId: a.welcome.you.sessionId, x: 8, y: 9 });

    // Bloqueio feito por B e' negado a A.
    b.client.send({ t: 'lock', ids: ['e1'], kind: 'manual' });
    expect((await b.client.next('lock-result')).denied ?? []).toEqual([]);
    await a.client.next('locks');
    a.client.send({ t: 'lock', ids: ['e1'], kind: 'manual' });
    const denied = (await a.client.next('lock-result')).denied;
    expect(denied.map((entry) => entry.id)).toEqual(['e1']);
    expect(denied[0]!.owner.sessionId).toBe(b.welcome.you.sessionId);
    // A operacao de A sobre o item de B tambem e' recusada no servidor.
    a.client.send({ t: 'op', ref: 2, delta: update(line('e1', 99)) });
    expect(await a.client.next('nack', (message) => message.ref === 2)).toMatchObject({ ref: 2 });

    // Quem chega depois, por qualquer instancia, ve o resultado.
    const c = await join(1, admin, 'cli-b-000003');
    expect(c.snapshot.document.entities).toEqual([line('e1', 7)]);
  });

  it('REST em outra instancia: salvar, ler, commit e checkout chegam a quem esta na sala da dona', async () => {
    await spawnInstance('inst-b');
    const editor = await addUserAndLogin(instances[0]!.ctx.app, admin, 'ed@acme.com', 'member');
    const a = await join(0, admin, 'cli-a-000005');
    const b = await join(1, editor.token, 'cli-b-000005');
    await a.client.next('peer-joined');
    const appB = instances[1]!.ctx.app;

    // Uma edicao ao vivo ainda nao gravada: a leitura por B forca a dona a gravar antes de ler.
    a.client.send({ t: 'op', ref: 1, delta: insert(line('live-1')) });
    await a.client.next('ack');
    await b.client.next('remote-op');
    expect(await stored()).toEqual({ schemaVersion: '1.0.0', entities: [] });
    const read = await request(appB).get(`/api/v1/drawings/${drawingId}`).set('Authorization', `Bearer ${admin}`);
    expect(ids(read.body.drawing.document)).toEqual(['live-1']);
    expect(ids(await stored())).toEqual(['live-1']);

    // Salvar por B troca o documento ao vivo da dona; as duas pessoas recebem o retrato novo.
    const put = await request(appB)
      .put(`/api/v1/drawings/${drawingId}`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ document: { schemaVersion: '1.0.0', entities: [{ id: 'saved-1' }] } });
    expect(put.status).toBe(200);
    for (const client of [a.client, b.client]) {
      const reset = await readSnapshot(client, 'reset');
      expect(ids(reset.document)).toEqual(['saved-1']);
    }

    // Commit por B avisa a sala.
    const branches = await request(appB).get(`/api/v1/drawings/${drawingId}/branches`).set('Authorization', `Bearer ${admin}`);
    const branchId = branches.body.branches[0].id as string;
    await request(appB).post(`/api/v1/drawings/${drawingId}/commits`).set('Authorization', `Bearer ${admin}`).send({ branchId, message: 'primeiro' });
    expect((await a.client.next('drawing-updated')).kind).toBe('commit');
    expect((await b.client.next('drawing-updated')).kind).toBe('commit');

    // Checkout por B tambem troca o documento da dona.
    const commits = await request(appB).get(`/api/v1/branches/${branchId}/commits`).set('Authorization', `Bearer ${admin}`);
    const checkout = await request(appB)
      .post(`/api/v1/drawings/${drawingId}/checkout`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ commitId: commits.body.commits[0].id });
    expect(checkout.status).toBe(200);
    expect(await a.client.next('snapshot-begin', (message) => message.reason === 'reset')).toMatchObject({ cause: 'checkout' });
  });

  it('REST de um desenho que ninguem tem aberto nao depende de nenhuma instancia', async () => {
    await spawnInstance('inst-b');
    const appB = instances[1]!.ctx.app;
    const put = await request(appB)
      .put(`/api/v1/drawings/${drawingId}`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ document: { schemaVersion: '1.0.0', entities: [{ id: 'z' }] } });
    expect(put.status).toBe(200);
    const read = await request(appB).get(`/api/v1/drawings/${drawingId}`).set('Authorization', `Bearer ${admin}`);
    expect(ids(read.body.drawing.document)).toEqual(['z']);
  });

  it('mudar o acesso do projeto por outra instancia vale para as sessoes ligadas a qualquer uma', async () => {
    await spawnInstance('inst-b');
    await spawnInstance('inst-c');
    const editor = await addUserAndLogin(instances[0]!.ctx.app, admin, 'ed@acme.com', 'member');
    await request(instances[0]!.ctx.app)
      .put(`/api/v1/projects/${projectId}/members/${editor.id}`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ role: 'editor' });
    const a = await join(0, admin, 'cli-a-000006');
    const c = await join(2, editor.token, 'cli-c-000006');
    expect(c.welcome.you.canEdit).toBe(true);
    await a.client.next('peer-joined');

    // O rebaixamento chega por B, onde ninguem esta ligado.
    await request(instances[1]!.ctx.app)
      .put(`/api/v1/projects/${projectId}/members/${editor.id}`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ role: 'viewer' });
    const updated = await a.client.next('peer-updated');
    expect(updated).toMatchObject({ sessionId: c.welcome.you.sessionId, canEdit: false });
  });

  it('cada pessoa so entra se tiver acesso: quem nao tem nao move a posse de nada', async () => {
    await spawnInstance('inst-b');
    const other = await registerAndLogin(instances[0]!.ctx.app, 'Outra', 'x@outra.com');
    const intruder = await connect(1, other, 'cli-b-000007');
    expect((await intruder.next('error')).code).toBe('not-found');
    expect(await intruder.closed()).toBe(4404);
    const bad = await connect(1, 'token-invalido', 'cli-b-000008');
    expect((await bad.next('error')).code).toBe('unauthorized');
    await sleep(100);
    expect(await ownerKey()).toBeNull();
  });

  it('a dona sai do ar de repente: as pessoas reconectam em outra instancia e o que foi gravado esta la', async () => {
    await spawnInstance('inst-b');
    const editor = await addUserAndLogin(instances[0]!.ctx.app, admin, 'ed@acme.com', 'member');
    const a = await join(0, admin, 'cli-a-000009');
    const b = await join(1, editor.token, 'cli-b-000009');
    await a.client.next('peer-joined');
    a.client.send({ t: 'op', ref: 1, delta: insert(line('antes')) });
    await a.client.next('ack');
    // Gravado antes da queda: sobrevive.
    await request(instances[1]!.ctx.app).get(`/api/v1/drawings/${drawingId}`).set('Authorization', `Bearer ${admin}`);
    expect(ids(await stored())).toEqual(['antes']);

    await crash(0);
    // B percebe que o sinal de vida da dona expirou e solta a sessao.
    expect(await b.client.closed()).toBe(1012);

    // A pessoa volta pelo mesmo caminho e B assume a sala, lendo o banco.
    const again = await join(1, editor.token, 'cli-b-000010');
    expect(ids(again.snapshot.document)).toEqual(['antes']);
    expect(await ownerKey()).toBe('inst-b');
    again.client.send({ t: 'op', ref: 1, delta: insert(line('depois')) });
    expect(await again.client.next('ack')).toEqual({ t: 'ack', ref: 1, rev: 1 });
  });

  it('a instancia onde a pessoa estava ligada cai: a dona desfaz a sessao e avisa os demais', async () => {
    await spawnInstance('inst-b');
    const editor = await addUserAndLogin(instances[0]!.ctx.app, admin, 'ed@acme.com', 'member');
    const a = await join(0, admin, 'cli-a-000011');
    const b = await join(1, editor.token, 'cli-b-000011');
    await a.client.next('peer-joined');
    b.client.send({ t: 'lock', ids: ['x1'], kind: 'manual' });
    await b.client.next('lock-result');
    await a.client.next('locks');

    await crash(1);
    const left = await a.client.next('peer-left');
    expect(left.sessionId).toBe(b.welcome.you.sessionId);
    // Os bloqueios de quem sumiu sao liberados.
    const freed = await a.client.next('locks', (message) => message.unlocked.includes('x1'));
    expect(freed.unlocked).toEqual(['x1']);
  });

  it('encerramento ordenado da dona: grava, devolve a posse e as pessoas reconectam sem perder nada', async () => {
    await spawnInstance('inst-b');
    const editor = await addUserAndLogin(instances[0]!.ctx.app, admin, 'ed@acme.com', 'member');
    const a = await join(0, admin, 'cli-a-000012');
    const b = await join(1, editor.token, 'cli-b-000012');
    await a.client.next('peer-joined');
    a.client.send({ t: 'op', ref: 1, delta: insert(line('antes-de-sair')) });
    await a.client.next('ack');

    instances[0]!.alive = false;
    await instances[0]!.ctx.realtime.close();
    // A gravacao do encerramento levou o que estava so na memoria.
    expect(ids(await stored())).toEqual(['antes-de-sair']);
    expect(await b.client.closed()).toBe(1012);
    expect(await ownerKey()).toBeNull();

    const again = await join(1, editor.token, 'cli-b-000013');
    expect(ids(again.snapshot.document)).toEqual(['antes-de-sair']);
    expect(await ownerKey()).toBe('inst-b');
  });

  it('a dona perde a posse (outra instancia a tomou): descarta sem gravar e as pessoas reconectam', async () => {
    await spawnInstance('inst-b');
    const a = await join(0, admin, 'cli-a-000014');
    a.client.send({ t: 'op', ref: 1, delta: insert(line('na-dona-antiga')) });
    await a.client.next('ack');

    // Tira a chave de posse e deixa B tomar (como se A tivesse ficado parada alem da validade).
    const cluster = instances[1]!.ctx.cluster!;
    const probe = (cluster as unknown as { commands: { del(key: string): Promise<number> } }).commands;
    await probe.del(`${prefix}own:${drawingId}`);
    expect(await cluster.claim(drawingId)).toBe('inst-b');

    // A percebe na proxima batida e manda a pessoa reconectar.
    expect(await a.client.closed()).toBe(1013);
    // O que so estava na memoria da dona antiga nao sobrescreve nada no banco.
    expect(await stored()).toEqual({ schemaVersion: '1.0.0', entities: [] });
    expect(instances[0]!.ctx.realtime.stats().liveDocuments).toBe(0);
  });

  it('a sala vazia devolve a posse: outra instancia assume sem esperar a validade', async () => {
    await spawnInstance('inst-b');
    const a = await join(0, admin, 'cli-a-000015');
    expect(await ownerKey()).toBe('inst-a');
    a.client.close();
    await until(async () => (await ownerKey()) === null, 'devolver a posse da sala vazia');
    const b = await join(1, admin, 'cli-b-000015');
    expect(await ownerKey()).toBe('inst-b');
    void b;
  });

  it('tres instancias: a posse e unica e todas as pessoas veem as mesmas operacoes', async () => {
    await spawnInstance('inst-b');
    await spawnInstance('inst-c');
    const second = await addUserAndLogin(instances[0]!.ctx.app, admin, 'ed@acme.com', 'member');
    const third = await addUserAndLogin(instances[0]!.ctx.app, admin, 'ed2@acme.com', 'member');
    const c = await join(2, third.token, 'cli-c-000016');
    const a = await join(0, admin, 'cli-a-000016');
    const b = await join(1, second.token, 'cli-b-000016');
    expect(await ownerKey()).toBe('inst-c');
    await c.client.next('peer-joined');
    await c.client.next('peer-joined');

    a.client.send({ t: 'op', ref: 1, delta: insert(line('de-a')) });
    b.client.send({ t: 'op', ref: 1, delta: insert(line('de-b')) });
    await a.client.next('ack');
    await b.client.next('ack');
    const seenByC = [await c.client.next('remote-op'), await c.client.next('remote-op')];
    expect(seenByC.map((message) => message.rev)).toEqual([1, 2]);
    // Cada um recebe a do outro e nunca a propria.
    const [first] = [await a.client.next('remote-op')];
    expect(first.by).toBe(b.welcome.you.sessionId);
    expect((await b.client.next('remote-op')).by).toBe(a.welcome.you.sessionId);
    await a.client.expectNone('remote-op');

    const late = await join(1, admin, 'cli-b-000017');
    expect(ids(late.snapshot.document).sort()).toEqual(['de-a', 'de-b']);
  });

  it('a assinatura do Redis cai e volta: as sessoes que atravessam instancias reconectam e nada fica preso', async () => {
    await spawnInstance('inst-b');
    const editor = await addUserAndLogin(instances[0]!.ctx.app, admin, 'ed@acme.com', 'member');
    const a = await join(0, admin, 'cli-a-000019');
    const b = await join(1, editor.token, 'cli-b-000019');
    await a.client.next('peer-joined');

    // Derruba so as conexoes de assinatura (como um reinicio do Redis ou um corte de rede curto).
    const killer = new Redis(redis.url);
    try {
      await killer.call('CLIENT', 'KILL', 'TYPE', 'pubsub');
    } finally {
      killer.disconnect();
    }
    // Quem estava ligado a B (sala da dona) e' mandado reconectar; quem esta na propria dona segue.
    expect(await b.client.closed()).toBe(1012);
    expect((await a.client.next('peer-left')).sessionId).toBe(b.welcome.you.sessionId);
    expect(a.client.closeCode).toBeNull();

    // Depois de reconectar, o canal volta a funcionar nos dois sentidos.
    const again = await join(1, editor.token, 'cli-b-000020');
    await a.client.next('peer-joined');
    again.client.send({ t: 'op', ref: 1, delta: insert(line('apos-queda')) });
    expect(await again.client.next('ack')).toEqual({ t: 'ack', ref: 1, rev: 1 });
    expect(await a.client.next('remote-op')).toMatchObject({ rev: 1 });
  });

  it('o Redis responde ao ping da prontidao e uma instancia sem Redis atendivel diz que nao', async () => {
    expect(await instances[0]!.ctx.cluster!.ping()).toBe(true);
    const res = await request(instances[0]!.ctx.app).get('/health/ready');
    expect(res.body).toEqual({ status: 'ready', redis: 'up' });
  });

  it('sem Redis nao ha edicao sem dono: a pessoa e mandada tentar de novo e o REST segue', async () => {
    const down = await makeTestApp({
      shareDatabaseWith: instances[0]!.ctx,
      realtime: { flushDebounceMs: 60_000, flushMaxWaitMs: 60_000, heartbeatMs: 60_000 },
      cluster: { redisUrl: 'redis://127.0.0.1:1', instanceId: 'inst-sem-redis', keyPrefix: prefix },
    });
    instances.push({ ctx: down, wsUrl: (await down.listen()).wsUrl, alive: true });
    const client = await connect(instances.length - 1, admin, 'cli-x-000021');
    const error = await client.next('error');
    expect(error.code).toBe('unavailable');
    expect(await client.closed()).toBe(1013);
    // O servico de REST nao depende do Redis, e a prontidao avisa sem tirar a instancia do ar.
    const read = await request(down.app).get(`/api/v1/drawings/${drawingId}`).set('Authorization', `Bearer ${admin}`);
    expect(read.status).toBe(200);
    expect((await request(down.app).get('/health/ready')).body).toEqual({ status: 'degraded', redis: 'down' });
  }, 20_000);

  it('o limite de sessoes por pessoa vale na dona, mesmo com as sessoes vindo de instancias diferentes', async () => {
    await spawnInstance('inst-b');
    const limited = await makeTestApp({
      shareDatabaseWith: instances[0]!.ctx,
      realtime: { maxSessionsPerUser: 2, flushDebounceMs: 60_000, flushMaxWaitMs: 60_000, heartbeatMs: 60_000 },
      cluster: { redisUrl: redis.url, instanceId: 'inst-d', keyPrefix: prefix, livenessMs: 100, ownershipTtlMs: 1_500 },
    });
    const { wsUrl } = await limited.listen();
    await limited.realtime.ready();
    instances.push({ ctx: limited, wsUrl, alive: true });
    const dIndex = instances.length - 1;

    // Todas sao da mesma pessoa; a dona e' a primeira a ser pedida (inst-d).
    const first = await join(dIndex, admin, 'cli-d-000018');
    const second = await join(0, admin, 'cli-a-000018');
    const third = await connect(1, admin, 'cli-b-000018');
    expect((await third.next('error')).code).toBe('too-many-sessions');
    void first;
    void second;
  });
});
