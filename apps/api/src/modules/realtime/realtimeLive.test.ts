import request from 'supertest';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { drawings } from '../../db/schema.js';
import { makeTestApp, type TestApp } from '../../test/makeTestApp.js';
import { addUserAndLogin, createProject, registerAndLogin } from '../../test/helpers.js';
import { Client, createDrawing } from '../../test/wsClient.js';

type Item = Record<string, unknown>;

const line = (id: string, x = 0): Item => ({ id, type: 'line', x });
const insert = (...items: Item[]): unknown => ({ collections: { entities: { key: 'id', insert: items } } });
const update = (...items: Item[]): unknown => ({ collections: { entities: { key: 'id', update: items } } });
const remove = (...ids: string[]): unknown => ({ collections: { entities: { key: 'id', remove: ids } } });

/** Junta os pedacos do retrato que seguem um `snapshot-begin` e devolve o documento. */
async function readSnapshot(client: Client, reason?: 'join' | 'reset'): Promise<{ rev: number; lastRef: number; document: Item }> {
  const begin = await client.next('snapshot-begin', (message) => reason === undefined || message.reason === reason);
  let text = '';
  for (let seq = 0; seq < begin.parts; seq += 1) {
    text += (await client.next('snapshot', (message) => message.seq === seq)).data;
  }
  return { rev: begin.rev, lastRef: begin.lastRef, document: JSON.parse(text) as Item };
}

const ids = (document: Item): unknown[] => (document.entities as Item[]).map((entity) => entity.id);

describe('documento ao vivo (operacoes sobre WebSocket)', () => {
  let ctx: TestApp;
  let wsUrl: string;
  let admin: string;
  let projectId: string;
  let drawingId: string;
  const open: Client[] = [];
  let counter = 0;

  const connect = async (token: string, clientId = `cli-${(counter += 1)}-live-test`, drawing = drawingId): Promise<Client> => {
    const client = await Client.open(wsUrl);
    open.push(client);
    client.send({ t: 'join', token, drawingId: drawing, clientId });
    return client;
  };
  /** Entra e consome welcome + retrato; devolve o cliente e o documento inicial. */
  const join = async (token: string, clientId?: string) => {
    const client = await connect(token, clientId);
    const welcome = await client.next('welcome');
    const snapshot = await readSnapshot(client, 'join');
    return { client, welcome, snapshot };
  };
  const stored = async (): Promise<Item> => {
    const [row] = await ctx.db.select().from(drawings).where(eq(drawings.id, drawingId));
    return row!.document as Item;
  };

  beforeEach(async () => {
    // Gravacao longa por padrao: os testes provam as gravacoes forcadas (leitura, commit, salvar, saida).
    ctx = await makeTestApp({ realtime: { flushDebounceMs: 60_000, flushMaxWaitMs: 60_000 } });
    wsUrl = (await ctx.listen()).wsUrl;
    admin = await registerAndLogin(ctx.app, 'Acme', 'admin@acme.com');
    projectId = await createProject(ctx.app, admin, 'Projeto');
    drawingId = await createDrawing(ctx.app, admin, projectId);
  });

  afterEach(async () => {
    open.splice(0).forEach((client) => client.close());
    await ctx.close();
  });

  it('quem entra recebe o documento salvo no banco e a revisao 0', async () => {
    const { welcome, snapshot } = await join(admin);

    expect(welcome.v).toBe(2);
    expect(welcome.live).toEqual({ rev: 0, lastRef: 0 });
    expect(snapshot.rev).toBe(0);
    expect(snapshot.document).toEqual({ schemaVersion: '1.0.0', entities: [] });
  });

  it('uma operacao e confirmada a quem a enviou e difundida aos demais, em ordem de revisao', async () => {
    const editor = await addUserAndLogin(ctx.app, admin, 'ed@acme.com', 'member');
    const a = await join(admin);
    const b = await join(editor.token);

    a.client.send({ t: 'op', ref: 1, delta: insert(line('e1')) });
    expect(await a.client.next('ack')).toEqual({ t: 'ack', ref: 1, rev: 1 });
    const seen = await b.client.next('remote-op');
    expect(seen).toMatchObject({ rev: 1, by: a.welcome.you.sessionId });
    expect(seen.delta).toEqual(insert(line('e1')));
    await a.client.expectNone('remote-op');

    b.client.send({ t: 'op', ref: 1, delta: update(line('e1', 9)) });
    expect(await b.client.next('ack')).toEqual({ t: 'ack', ref: 1, rev: 2 });
    expect(await a.client.next('remote-op')).toMatchObject({ rev: 2, by: b.welcome.you.sessionId });

    // Quem chega depois ja ve o resultado das duas.
    const c = await join(admin);
    expect(c.welcome.live.rev).toBe(2);
    expect(c.snapshot.document.entities).toEqual([line('e1', 9)]);
  });

  it('o servidor aplica na ordem de chegada mesmo com varios editores simultaneos', async () => {
    const editor = await addUserAndLogin(ctx.app, admin, 'ed@acme.com', 'member');
    const a = await join(admin);
    const b = await join(editor.token);

    for (let index = 0; index < 5; index += 1) {
      a.client.send({ t: 'op', ref: index + 1, delta: insert(line(`a${index}`)) });
      b.client.send({ t: 'op', ref: index + 1, delta: insert(line(`b${index}`)) });
    }
    for (let index = 1; index <= 5; index += 1) {
      await a.client.next('ack', (message) => message.ref === index);
      await b.client.next('ack', (message) => message.ref === index);
    }
    const c = await join(admin);
    expect(c.welcome.live.rev).toBe(10);
    expect(ids(c.snapshot.document).sort()).toEqual(['a0', 'a1', 'a2', 'a3', 'a4', 'b0', 'b1', 'b2', 'b3', 'b4']);
  });

  it('recusa operacao que toca entidade bloqueada por outra sessao, mas aceita as demais', async () => {
    const editor = await addUserAndLogin(ctx.app, admin, 'ed@acme.com', 'member');
    const a = await join(admin);
    const b = await join(editor.token);
    a.client.send({ t: 'op', ref: 1, delta: insert(line('e1'), line('e2')) });
    await a.client.next('ack');
    a.client.send({ t: 'lock', ids: ['e1'], kind: 'selection' });
    await a.client.next('lock-result');
    await b.client.next('locks');

    b.client.send({ t: 'op', ref: 1, delta: update(line('e1', 5)) });
    expect(await b.client.next('nack')).toMatchObject({ ref: 1, reason: 'locked', ids: ['e1'] });
    b.client.send({ t: 'op', ref: 2, delta: remove('e1') });
    expect((await b.client.next('nack', (message) => message.ref === 2)).reason).toBe('locked');
    b.client.send({ t: 'op', ref: 3, delta: update(line('e2', 5)) });
    expect(await b.client.next('ack', (message) => message.ref === 3)).toMatchObject({ rev: 2 });

    // O dono do bloqueio pode alterar a sua entidade.
    a.client.send({ t: 'op', ref: 2, delta: update(line('e1', 7)) });
    expect(await a.client.next('ack', (message) => message.ref === 2)).toMatchObject({ rev: 3 });

    const c = await join(admin);
    expect(c.snapshot.document.entities).toEqual([line('e1', 7), line('e2', 5)]);
  });

  it('remover um layout inteiro conta as entidades dele para o bloqueio', async () => {
    const editor = await addUserAndLogin(ctx.app, admin, 'ed@acme.com', 'member');
    const a = await join(admin);
    const b = await join(editor.token);
    a.client.send({
      t: 'op',
      ref: 1,
      delta: { collections: { layouts: { key: 'id', insert: [{ id: 'L1', name: 'A3', entities: [line('p1')] }] } } },
    });
    await a.client.next('ack');
    a.client.send({ t: 'lock', ids: ['p1'], kind: 'manual' });
    await b.client.next('locks');

    b.client.send({ t: 'op', ref: 1, delta: { collections: { layouts: { key: 'id', remove: ['L1'] } } } });
    expect(await b.client.next('nack')).toMatchObject({ reason: 'locked', ids: ['p1'] });
  });

  it('visualizador recebe as operacoes mas nao pode enviar', async () => {
    const viewer = await addUserAndLogin(ctx.app, admin, 'view@acme.com', 'guest');
    await request(ctx.app)
      .put(`/api/v1/projects/${projectId}/members/${viewer.id}`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ role: 'viewer' });
    const a = await join(admin);
    const v = await join(viewer.token);
    expect(v.welcome.you.canEdit).toBe(false);

    a.client.send({ t: 'op', ref: 1, delta: insert(line('e1')) });
    await a.client.next('ack');
    expect((await v.client.next('remote-op')).rev).toBe(1);

    v.client.send({ t: 'op', ref: 1, delta: insert(line('x')) });
    expect(await v.client.next('nack')).toMatchObject({ reason: 'forbidden' });
    v.client.send({ t: 'save' });
    expect((await v.client.next('error')).code).toBe('forbidden');
  });

  it('operacoes invalidas sao recusadas sem alterar o documento', async () => {
    const a = await join(admin);

    // Item sem chave, chave repetida e colecao com chave errada passam no esquema mas nao na conferencia.
    a.client.send({ t: 'op', ref: 1, delta: insert({ type: 'line' }) });
    expect((await a.client.next('nack')).reason).toBe('invalid');
    a.client.send({ t: 'op', ref: 2, delta: insert(line('d'), line('d')) });
    expect((await a.client.next('nack', (message) => message.ref === 2)).reason).toBe('invalid');
    a.client.send({ t: 'op', ref: 3, delta: { collections: { blocks: { key: 'id', insert: [{ id: 'x' }] } } } });
    expect((await a.client.next('nack', (message) => message.ref === 3)).reason).toBe('invalid');

    // Fora do contrato da mensagem: colecao desconhecida, campo de sessao e campo perigoso.
    for (const delta of [
      { collections: { segredo: { key: 'id' } } },
      { fields: { activeLayerId: 'x' } },
      { fields: { entities: [] } },
    ]) {
      a.client.send({ t: 'op', ref: 9, delta });
      expect((await a.client.next('error')).code).toBe('invalid-message');
    }

    const b = await join(admin);
    expect(b.welcome.live.rev).toBe(0);
    expect(b.snapshot.document.entities).toEqual([]);
  });

  it('operacao repetida depois de reconectar com o mesmo clientId e so confirmada (nao aplica duas vezes)', async () => {
    const watcher = await join(admin);
    const first = await join(admin, 'cliente-estavel-1');
    first.client.send({ t: 'op', ref: 1, delta: insert(line('e1')) });
    await first.client.next('ack');
    await watcher.client.next('remote-op');
    first.client.close();
    await first.client.closed();

    const again = await join(admin, 'cliente-estavel-1');
    expect(again.welcome.live).toEqual({ rev: 1, lastRef: 1 });
    expect(again.snapshot.lastRef).toBe(1);
    again.client.send({ t: 'op', ref: 1, delta: insert(line('e1')) });
    expect(await again.client.next('ack')).toEqual({ t: 'ack', ref: 1, rev: 1 });
    await watcher.client.expectNone('remote-op');

    // Outro cliente do mesmo usuario tem a sua propria contagem.
    const other = await join(admin, 'cliente-outro-2');
    expect(other.welcome.live.lastRef).toBe(0);
  });

  it('o banco so recebe as alteracoes ao gravar: ler o desenho, commit, salvar e a saida do ultimo participante', async () => {
    const a = await join(admin);
    a.client.send({ t: 'op', ref: 1, delta: insert(line('e1')) });
    await a.client.next('ack');

    // Com a espera longa, o banco ainda nao viu a operacao.
    expect(await stored()).toEqual({ schemaVersion: '1.0.0', entities: [] });

    // Ler o desenho pela API grava antes de ler.
    const read = await request(ctx.app).get(`/api/v1/drawings/${drawingId}`).set('Authorization', `Bearer ${admin}`);
    expect(read.body.drawing.document.entities).toEqual([line('e1')]);

    // Commit tira o retrato do que esta sendo editado.
    a.client.send({ t: 'op', ref: 2, delta: insert(line('e2')) });
    await a.client.next('ack', (message) => message.ref === 2);
    const branches = await request(ctx.app).get(`/api/v1/drawings/${drawingId}/branches`).set('Authorization', `Bearer ${admin}`);
    const branchId = branches.body.branches[0].id as string;
    const commit = await request(ctx.app)
      .post(`/api/v1/drawings/${drawingId}/commits`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ branchId, message: 'ao vivo' });
    const detail = await request(ctx.app).get(`/api/v1/commits/${commit.body.commit.id}`).set('Authorization', `Bearer ${admin}`);
    expect(detail.body.commit.document.entities).toEqual([line('e1'), line('e2')]);

    // Salvar (mensagem save) grava na hora e confirma.
    a.client.send({ t: 'op', ref: 3, delta: insert(line('e3')) });
    await a.client.next('ack', (message) => message.ref === 3);
    a.client.send({ t: 'save', ref: 7 });
    const saved = await a.client.next('saved');
    expect(saved).toMatchObject({ ref: 7, rev: 3 });
    expect(ids(await stored())).toEqual(['e1', 'e2', 'e3']);

    // O ultimo a sair grava o que faltava e a memoria do documento e liberada.
    a.client.send({ t: 'op', ref: 4, delta: remove('e1') });
    await a.client.next('ack', (message) => message.ref === 4);
    a.client.close();
    await a.client.closed();
    for (let attempt = 0; attempt < 40 && ctx.realtime.stats().liveDocuments > 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(ctx.realtime.stats().liveDocuments).toBe(0);
    expect(ids(await stored())).toEqual(['e2', 'e3']);
  });

  it('com espera curta o documento ao vivo e gravado sozinho', async () => {
    const fast = await makeTestApp({ realtime: { flushDebounceMs: 30, flushMaxWaitMs: 200 } });
    try {
      const { wsUrl: url } = await fast.listen();
      const token = await registerAndLogin(fast.app, 'Beta', 'admin@beta.com');
      const project = await createProject(fast.app, token, 'P');
      const drawing = await createDrawing(fast.app, token, project);
      const client = await Client.open(url);
      client.send({ t: 'join', token, drawingId: drawing, clientId: 'cli-fast-test-1' });
      await client.next('welcome');
      await readSnapshot(client);
      client.send({ t: 'op', ref: 1, delta: insert(line('auto')) });
      await client.next('ack');
      let document: Item = {};
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const [row] = await fast.db.select().from(drawings).where(eq(drawings.id, drawing));
        document = row!.document as Item;
        if ((document.entities as Item[]).length > 0) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(ids(document)).toEqual(['auto']);
      client.close();
    } finally {
      await fast.close();
    }
  });

  it('salvar o desenho por fora (PUT) troca o documento ao vivo e reenvia o retrato a todos', async () => {
    const a = await join(admin);
    a.client.send({ t: 'op', ref: 1, delta: insert(line('antigo')) });
    await a.client.next('ack');

    const put = await request(ctx.app)
      .put(`/api/v1/drawings/${drawingId}`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ document: { schemaVersion: '1.0.0', entities: [line('novo')] } });
    expect(put.status).toBe(200);

    const reset = await readSnapshot(a.client, 'reset');
    expect(reset.document.entities).toEqual([line('novo')]);
    expect(reset.rev).toBe(2);
    expect(ids(await stored())).toEqual(['novo']);

    // As operacoes seguintes valem sobre o documento novo.
    a.client.send({ t: 'op', ref: 2, delta: insert(line('depois')) });
    expect(await a.client.next('ack', (message) => message.ref === 2)).toMatchObject({ rev: 3 });
    const b = await join(admin);
    expect(ids(b.snapshot.document)).toEqual(['novo', 'depois']);
  });

  it('apagar o desenho fecha as sessoes e descarta o documento ao vivo sem gravar de volta', async () => {
    const a = await join(admin);
    a.client.send({ t: 'op', ref: 1, delta: insert(line('e1')) });
    await a.client.next('ack');

    const res = await request(ctx.app).delete(`/api/v1/drawings/${drawingId}`).set('Authorization', `Bearer ${admin}`);
    expect(res.status).toBe(204);
    expect(await a.client.closed()).toBe(4404);
    expect(ctx.realtime.stats().liveDocuments).toBe(0);
    const [row] = await ctx.db.select().from(drawings).where(eq(drawings.id, drawingId));
    expect(row).toBeUndefined();
  });

  it('audita o salvar ao vivo e a sessao de edicao (so quando houve operacoes)', async () => {
    const quiet = await join(admin);
    quiet.client.close();
    await quiet.client.closed();

    const a = await join(admin);
    a.client.send({ t: 'op', ref: 1, delta: insert(line('e1')) });
    await a.client.next('ack');
    a.client.send({ t: 'save' });
    await a.client.next('saved');
    a.client.close();
    await a.client.closed();

    let actions: Array<Record<string, any>> = [];
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const res = await request(ctx.app).get('/api/v1/audit?limit=100').set('Authorization', `Bearer ${admin}`);
      actions = (res.body.events as Array<Record<string, any>>).filter((event) => String(event.action).startsWith('drawing.'));
      if (actions.some((event) => event.action === 'drawing.live_edited')) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const names = actions.map((event) => event.action);
    expect(names.filter((name) => name === 'drawing.live_edited')).toHaveLength(1);
    const savedEvent = actions.find((event) => event.action === 'drawing.saved');
    expect(savedEvent?.details).toMatchObject({ live: true });
    expect(actions.find((event) => event.action === 'drawing.live_edited')?.details).toMatchObject({ operations: 1 });
  });

  it('um cliente sem clientId nao entra (o join e invalido)', async () => {
    const client = await Client.open(wsUrl);
    open.push(client);
    client.send({ t: 'join', token: admin, drawingId });
    expect(await client.closed()).toBe(4400);
  });

  it('outra empresa nao chega ao documento ao vivo', async () => {
    const other = await registerAndLogin(ctx.app, 'Outra', 'admin@outra.com');
    const intruder = await connect(other);
    expect(await intruder.closed()).toBe(4404);
  });
});
