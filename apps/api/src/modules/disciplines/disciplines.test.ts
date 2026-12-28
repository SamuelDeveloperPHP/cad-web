import request from 'supertest';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { drawings } from '../../db/schema.js';
import { makeTestApp, type TestApp } from '../../test/makeTestApp.js';
import { addUserAndLogin, createProject, registerAndLogin } from '../../test/helpers.js';
import { Client, createDrawing } from '../../test/wsClient.js';

type Item = Record<string, unknown>;

const layer = (id: string, name: string, extra: Item = {}): Item => ({ id, name, color: '#fff', visible: true, locked: false, order: 0, ...extra });
const line = (id: string, layerId: string, x = 0): Item => ({ id, type: 'line', layerId, x });
const base = (): Item => ({
  schemaVersion: '1.0.0',
  layers: [layer('l0', 'Layer 0'), layer('e', 'ELE-TOMADAS'), layer('h', 'HID-AGUA')],
  entities: [line('livre', 'l0'), line('ele', 'e'), line('hid', 'h')],
});
const moved = (id: string): Item => {
  const document = base();
  document.entities = (document.entities as Item[]).map((entity) => (entity.id === id ? { ...entity, x: 99 } : entity));
  return document;
};
const entities = (delta: Item): unknown => ({ collections: { entities: { key: 'id', ...delta } } });

describe('permissoes por disciplina', () => {
  let ctx: TestApp;
  let wsUrl: string;
  let admin: string;
  let projectId: string;
  let drawingId: string;
  let hydraulic: { id: string; token: string };
  let electric: { id: string; token: string };
  const open: Client[] = [];
  let counter = 0;

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const createDiscipline = (token: string, name: string, layers: string[], userIds: string[] = []) =>
    request(ctx.app).post(`/api/v1/projects/${projectId}/disciplines`).set(auth(token)).send({ name, layers, userIds });
  const save = (token: string, document: Item) =>
    request(ctx.app).put(`/api/v1/drawings/${drawingId}`).set(auth(token)).send({ document });
  const stored = async (): Promise<Item> => {
    const [row] = await ctx.db.select().from(drawings).where(eq(drawings.id, drawingId));
    return row!.document as Item;
  };
  const join = async (token: string) => {
    const client = await Client.open(wsUrl);
    open.push(client);
    client.send({ t: 'join', token, drawingId, clientId: `cli-${(counter += 1)}-discipline` });
    const welcome = await client.next('welcome');
    await client.next('snapshot-begin');
    await client.next('snapshot');
    return { client, welcome };
  };

  beforeEach(async () => {
    ctx = await makeTestApp({ realtime: { flushDebounceMs: 60_000, flushMaxWaitMs: 60_000 } });
    wsUrl = (await ctx.listen()).wsUrl;
    admin = await registerAndLogin(ctx.app, 'Acme', 'admin@acme.com');
    projectId = await createProject(ctx.app, admin, 'Projeto');
    drawingId = await createDrawing(ctx.app, admin, projectId);
    await save(admin, base());
    hydraulic = await addUserAndLogin(ctx.app, admin, 'hidro@acme.com', 'member');
    electric = await addUserAndLogin(ctx.app, admin, 'eletrica@acme.com', 'member');
    await createDiscipline(admin, 'Elétrica', ['ELE-*'], [electric.id]);
    await createDiscipline(admin, 'Hidráulica', ['HID-*'], [hydraulic.id]);
  });

  afterEach(async () => {
    open.splice(0).forEach((client) => client.close());
    await ctx.close();
  });

  it('lista as disciplinas e o que cada um nao pode alterar', async () => {
    const mine = await request(ctx.app).get(`/api/v1/projects/${projectId}/disciplines`).set(auth(hydraulic.token));

    expect(mine.status).toBe(200);
    expect(mine.body.disciplines.map((discipline: Item) => discipline.name)).toEqual(['Elétrica', 'Hidráulica']);
    expect(mine.body.restrictions).toEqual({ blocked: [{ name: 'Elétrica', layers: ['ELE-*'] }], allowed: ['HID-*'] });

    const all = await request(ctx.app).get(`/api/v1/projects/${projectId}/disciplines`).set(auth(admin));
    expect(all.body.restrictions).toEqual({ blocked: [], allowed: [] });
    const own = await request(ctx.app).get(`/api/v1/projects/${projectId}/disciplines`).set(auth(electric.token));
    expect(own.body.restrictions.blocked).toEqual([{ name: 'Hidráulica', layers: ['HID-*'] }]);
  });

  it('so dono e mantenedor gerenciam; nome repetido e usuario de outra empresa nao entram', async () => {
    expect((await createDiscipline(hydraulic.token, 'Outra', ['X'])).status).toBe(403);
    expect((await createDiscipline(admin, 'elétrica', ['X'])).status).toBe(409);
    expect((await createDiscipline(admin, 'Vazia', [])).status).toBe(422);

    const stranger = await registerAndLogin(ctx.app, 'Beta', 'admin@beta.com');
    const foreign = await request(ctx.app).get('/api/v1/me').set(auth(stranger));
    const created = await createDiscipline(admin, 'Estrutura', ['EST-*'], [foreign.body.user.id as string]);
    expect(created.status).toBe(201);
    expect(created.body.discipline.userIds).toEqual([]);

    await request(ctx.app)
      .put(`/api/v1/projects/${projectId}/members/${hydraulic.id}`)
      .set(auth(admin))
      .send({ role: 'maintainer' });
    expect((await createDiscipline(hydraulic.token, 'Climatização', ['CLI-*'])).status).toBe(201);
  });

  it('salvar recusa a mudanca em camada de outra disciplina e aceita nas proprias e nas livres', async () => {
    const refused = await save(hydraulic.token, moved('ele'));
    expect(refused.status).toBe(403);
    expect(refused.body.message).toContain('Elétrica');
    expect(await stored()).toEqual(base());

    expect((await save(hydraulic.token, moved('hid'))).status).toBe(200);
    // Agora quem tenta desfazer o que a hidraulica mudou e a eletrica.
    expect((await save(electric.token, base())).status).toBe(403);
    expect((await save(admin, moved('ele'))).status).toBe(200);
    // Uma copia antiga de quem nao e da eletrica desfaria o trabalho dela: tambem e recusada.
    expect((await save(hydraulic.token, base())).status).toBe(403);
  });

  it('checkout que desfaria a camada de outra disciplina e recusado', async () => {
    const branches = await request(ctx.app).get(`/api/v1/drawings/${drawingId}/branches`).set(auth(admin));
    const branchId = branches.body.branches[0].id as string;
    const commit = await request(ctx.app)
      .post(`/api/v1/drawings/${drawingId}/commits`)
      .set(auth(admin))
      .send({ branchId, message: 'base' });
    await save(admin, moved('ele'));
    const checkout = (token: string) =>
      request(ctx.app).post(`/api/v1/drawings/${drawingId}/checkout`).set(auth(token)).send({ commitId: commit.body.commit.id });

    expect((await checkout(hydraulic.token)).status).toBe(403);
    expect((await checkout(admin)).status).toBe(200);
  });

  it('a edicao ao vivo recusa e nao difunde o que e de outra disciplina', async () => {
    const boss = await join(admin);
    const hydro = await join(hydraulic.token);
    expect(hydro.welcome.restrictions.blocked).toEqual([{ name: 'Elétrica', layers: ['ELE-*'] }]);
    expect(boss.welcome.restrictions.blocked).toEqual([]);

    hydro.client.send({ t: 'op', ref: 1, delta: entities({ update: [line('ele', 'e', 5)] }) });
    const nack = await hydro.client.next('nack');
    expect(nack).toMatchObject({ ref: 1, reason: 'discipline' });
    expect(nack.message).toContain('ELE-TOMADAS');
    await boss.client.expectNone('remote-op');

    hydro.client.send({ t: 'op', ref: 2, delta: entities({ insert: [line('nova', 'h')] }) });
    expect(await hydro.client.next('ack')).toMatchObject({ ref: 2 });
    await boss.client.next('remote-op');
  });

  it('selecionar objeto de outra disciplina nao o trava', async () => {
    const hydro = await join(hydraulic.token);

    hydro.client.send({ t: 'lock', ids: ['ele', 'hid'], kind: 'selection', ref: 1 });

    expect((await hydro.client.next('lock-result')).granted).toEqual(['hid']);
  });

  it('mudar os responsaveis vale na hora para quem esta com o desenho aberto', async () => {
    const hydro = await join(hydraulic.token);
    const list = await request(ctx.app).get(`/api/v1/projects/${projectId}/disciplines`).set(auth(admin));
    const electricId = (list.body.disciplines as Item[])[0]!.id as string;

    await request(ctx.app)
      .put(`/api/v1/projects/${projectId}/disciplines/${electricId}`)
      .set(auth(admin))
      .send({ name: 'Elétrica', layers: ['ELE-*'], userIds: [electric.id, hydraulic.id] })
      .expect(200);

    expect((await hydro.client.next('restrictions')).restrictions.blocked).toEqual([]);
    hydro.client.send({ t: 'op', ref: 1, delta: entities({ update: [line('ele', 'e', 5)] }) });
    expect(await hydro.client.next('ack')).toMatchObject({ ref: 1 });

    await request(ctx.app).delete(`/api/v1/projects/${projectId}/disciplines/${electricId}`).set(auth(admin)).expect(204);
  });

  it('registra as disciplinas na auditoria', async () => {
    const audit = await request(ctx.app).get(`/api/v1/projects/${projectId}/audit`).set(auth(admin));
    const actions = (audit.body.events as Item[]).map((event) => event.action);

    expect(actions.filter((action) => action === 'discipline.created')).toHaveLength(2);
  });
});
