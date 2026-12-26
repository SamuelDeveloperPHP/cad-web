import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeTestApp, type TestApp } from '../../test/makeTestApp.js';
import { addUserAndLogin, registerAndLogin } from '../../test/helpers.js';

const makeTemplate = (name: string, layers = 2) => ({
  format: 'cad-web.document-template',
  version: 1,
  template: {
    id: `usuario.${name}`,
    name,
    description: 'Camadas e cotas',
    discipline: 'electrical',
    standards: ['ABNT NBR 8403'],
    units: 'mm',
    layers: Array.from({ length: layers }, (_, i) => ({ name: `CAMADA-${i}`, color: '#ff0000', lineThickness: 2 })),
    dimensionStyles: [{ id: 'abnt', name: 'ABNT', textHeight: 2.5 }],
  },
});

describe('templates de documento na nuvem', () => {
  let ctx: TestApp;
  let admin: string;
  let ana: { id: string; token: string };
  let beto: { id: string; token: string };
  let guest: { id: string; token: string };

  const call = (method: 'get' | 'post' | 'put' | 'delete', token: string, url: string, body?: object) =>
    request(ctx.app)[method](`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body);

  beforeEach(async () => {
    ctx = await makeTestApp();
    admin = await registerAndLogin(ctx.app, 'Acme Eng', 'admin@acme.com');
    ana = await addUserAndLogin(ctx.app, admin, 'ana@acme.com', 'member');
    beto = await addUserAndLogin(ctx.app, admin, 'beto@acme.com', 'member');
    guest = await addUserAndLogin(ctx.app, admin, 'convidado@acme.com', 'guest');
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('cria e lista sem o conteudo; o detalhe traz o arquivo completo', async () => {
    const created = await call('post', ana.token, '/templates', { file: makeTemplate('Eletrica', 3) });
    expect(created.status).toBe(201);
    expect(created.body.template).toMatchObject({ name: 'Eletrica', layerCount: 3, dimensionStyleCount: 1, revision: 1, visibility: 'tenant', canEdit: true, createdByEmail: 'ana@acme.com' });

    const list = await call('get', beto.token, '/templates');
    expect(list.status).toBe(200);
    expect(list.body.templates).toHaveLength(1);
    expect(list.body.templates[0]).toMatchObject({ name: 'Eletrica', discipline: 'electrical', createdByEmail: 'ana@acme.com', canEdit: false });
    expect(list.body.templates[0].data).toBeUndefined();

    const detail = await call('get', beto.token, `/templates/${created.body.template.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.template.data.template.layers).toHaveLength(3);
    expect(detail.body.template.canEdit).toBe(false);
  });

  it('registra publicar, atualizar e excluir na auditoria', async () => {
    const created = await call('post', ana.token, '/templates', { file: makeTemplate('Eletrica', 3) });
    const id = created.body.template.id as string;
    await call('put', ana.token, `/templates/${id}`, { baseRevision: 1, visibility: 'private' });
    await call('delete', ana.token, `/templates/${id}`);
    const events = (await call('get', admin, '/audit?subject=template')).body.events as Array<Record<string, any>>;
    expect(events.map((event) => event.action).sort()).toEqual(['template.created', 'template.deleted', 'template.updated']);
    expect(events.find((event) => event.action === 'template.created')).toMatchObject({ entityLabel: 'Eletrica', details: { layers: 3 } });
  });

  it('convidado nao acessa nada', async () => {
    const created = await call('post', ana.token, '/templates', { file: makeTemplate('Eletrica') });
    expect((await call('get', guest.token, '/templates')).status).toBe(403);
    expect((await call('get', guest.token, `/templates/${created.body.template.id}`)).status).toBe(403);
    expect((await call('post', guest.token, '/templates', { file: makeTemplate('X') })).status).toBe(403);
  });

  it('template privado so aparece para o criador e para o admin (404 para os demais)', async () => {
    const created = await call('post', ana.token, '/templates', { file: makeTemplate('Rascunho'), visibility: 'private' });
    const id = created.body.template.id as string;
    expect((await call('get', beto.token, '/templates')).body.templates).toHaveLength(0);
    expect((await call('get', beto.token, `/templates/${id}`)).status).toBe(404);
    expect((await call('get', ana.token, '/templates')).body.templates).toHaveLength(1);
    const asAdmin = await call('get', admin, `/templates/${id}`);
    expect(asAdmin.status).toBe(200);
    expect(asAdmin.body.template.canEdit).toBe(true);
  });

  it('so o criador e o admin alteram e apagam (403 para quem apenas le)', async () => {
    const created = await call('post', ana.token, '/templates', { file: makeTemplate('Eletrica') });
    const id = created.body.template.id as string;
    const edit = { baseRevision: 1, file: makeTemplate('Eletrica', 5) };
    expect((await call('put', beto.token, `/templates/${id}`, edit)).status).toBe(403);
    expect((await call('delete', beto.token, `/templates/${id}`)).status).toBe(403);

    const ok = await call('put', ana.token, `/templates/${id}`, edit);
    expect(ok.status).toBe(200);
    expect(ok.body.template).toMatchObject({ revision: 2, layerCount: 5, createdByEmail: 'ana@acme.com' });
    expect((await call('put', admin, `/templates/${id}`, { baseRevision: 2, visibility: 'private' })).body.template.visibility).toBe('private');
    expect((await call('delete', admin, `/templates/${id}`)).status).toBe(204);
    expect((await call('get', ana.token, `/templates/${id}`)).status).toBe(404);
  });

  it('edicao concorrente com revisao velha e recusada (409) e nao sobrescreve', async () => {
    const created = await call('post', ana.token, '/templates', { file: makeTemplate('Eletrica') });
    const id = created.body.template.id as string;
    await call('put', ana.token, `/templates/${id}`, { baseRevision: 1, file: makeTemplate('Eletrica', 4) });
    const stale = await call('put', admin, `/templates/${id}`, { baseRevision: 1, file: makeTemplate('Eletrica', 9) });
    expect(stale.status).toBe(409);
    expect((await call('get', ana.token, `/templates/${id}`)).body.template.layerCount).toBe(4);
  });

  it('valida o envelope do arquivo e o corpo', async () => {
    expect((await call('post', ana.token, '/templates', { file: { ...makeTemplate('X'), format: 'outro' } })).status).toBe(422);
    expect((await call('post', ana.token, '/templates', { file: { ...makeTemplate('X'), template: { ...makeTemplate('X').template, layers: 'nao' } } })).status).toBe(422);
    expect((await call('post', ana.token, '/templates', { file: makeTemplate('X'), visibility: 'publica' })).status).toBe(422);
    const created = await call('post', ana.token, '/templates', { file: makeTemplate('X') });
    expect((await call('put', ana.token, `/templates/${created.body.template.id}`, { baseRevision: 1 })).status).toBe(422);
  });

  it('isola por empresa e continua legivel quando o criador e removido (criador nulo so o admin altera)', async () => {
    const created = await call('post', ana.token, '/templates', { file: makeTemplate('Eletrica') });
    const id = created.body.template.id as string;
    const foreign = await registerAndLogin(ctx.app, 'Outra SA', 'dono@outra.com');
    expect((await call('get', foreign, `/templates/${id}`)).status).toBe(404);
    expect((await call('get', foreign, '/templates')).body.templates).toHaveLength(0);

    await call('delete', admin, `/users/${ana.id}`);
    const list = await call('get', beto.token, '/templates');
    expect(list.body.templates[0]).toMatchObject({ createdBy: null, createdByEmail: null, canEdit: false });
    expect((await call('put', admin, `/templates/${id}`, { baseRevision: 1, visibility: 'tenant' })).status).toBe(200);
  });
});
