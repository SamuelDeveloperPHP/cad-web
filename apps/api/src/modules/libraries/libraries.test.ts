import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeTestApp, type TestApp } from '../../test/makeTestApp.js';
import { addUserAndLogin, registerAndLogin } from '../../test/helpers.js';

const makeLibrary = (name: string, blocks = 2) => ({
  format: 'cad-web.block-library',
  formatVersion: 1,
  id: `usuario.${name}`,
  name,
  discipline: 'eletrica',
  version: '1.0.0',
  blocks: Array.from({ length: blocks }, (_, i) => ({
    id: `b${i}`,
    title: `Bloco ${i}`,
    category: 'Geral',
    tags: [],
    definition: { name: `B${i}`, basePoint: { x: 0, y: 0 }, entities: [] },
  })),
});

describe('bibliotecas de blocos na nuvem', () => {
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
    const created = await call('post', ana.token, '/libraries', { library: makeLibrary('Quadros', 3) });
    expect(created.status).toBe(201);
    expect(created.body.library).toMatchObject({ name: 'Quadros', blockCount: 3, revision: 1, visibility: 'tenant', canEdit: true });

    const list = await call('get', beto.token, '/libraries');
    expect(list.status).toBe(200);
    expect(list.body.libraries).toHaveLength(1);
    expect(list.body.libraries[0]).toMatchObject({ name: 'Quadros', discipline: 'eletrica', createdByEmail: 'ana@acme.com', canEdit: false });
    expect(list.body.libraries[0].data).toBeUndefined();

    const detail = await call('get', beto.token, `/libraries/${created.body.library.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.library.data.blocks).toHaveLength(3);
    expect(detail.body.library.canEdit).toBe(false);
  });

  it('convidado nao acessa nada', async () => {
    const created = await call('post', ana.token, '/libraries', { library: makeLibrary('Quadros') });
    expect((await call('get', guest.token, '/libraries')).status).toBe(403);
    expect((await call('get', guest.token, `/libraries/${created.body.library.id}`)).status).toBe(403);
    expect((await call('post', guest.token, '/libraries', { library: makeLibrary('X') })).status).toBe(403);
  });

  it('biblioteca privada so aparece para o criador e para o admin (404 para os demais)', async () => {
    const created = await call('post', ana.token, '/libraries', { library: makeLibrary('Rascunho'), visibility: 'private' });
    const id = created.body.library.id as string;
    expect((await call('get', beto.token, '/libraries')).body.libraries).toHaveLength(0);
    expect((await call('get', beto.token, `/libraries/${id}`)).status).toBe(404);
    expect((await call('get', ana.token, '/libraries')).body.libraries).toHaveLength(1);
    const asAdmin = await call('get', admin, `/libraries/${id}`);
    expect(asAdmin.status).toBe(200);
    expect(asAdmin.body.library.canEdit).toBe(true);
  });

  it('so o criador e o admin alteram e apagam (403 para quem apenas le)', async () => {
    const created = await call('post', ana.token, '/libraries', { library: makeLibrary('Quadros') });
    const id = created.body.library.id as string;
    const edit = { baseRevision: 1, library: makeLibrary('Quadros', 5) };
    expect((await call('put', beto.token, `/libraries/${id}`, edit)).status).toBe(403);
    expect((await call('delete', beto.token, `/libraries/${id}`)).status).toBe(403);

    const ok = await call('put', ana.token, `/libraries/${id}`, edit);
    expect(ok.status).toBe(200);
    expect(ok.body.library).toMatchObject({ revision: 2, blockCount: 5 });
    expect((await call('put', admin, `/libraries/${id}`, { baseRevision: 2, visibility: 'private' })).body.library.visibility).toBe('private');
    expect((await call('delete', admin, `/libraries/${id}`)).status).toBe(204);
    expect((await call('get', ana.token, `/libraries/${id}`)).status).toBe(404);
  });

  it('edicao concorrente com revisao velha e recusada (409) e nao sobrescreve', async () => {
    const created = await call('post', ana.token, '/libraries', { library: makeLibrary('Quadros') });
    const id = created.body.library.id as string;
    await call('put', ana.token, `/libraries/${id}`, { baseRevision: 1, library: makeLibrary('Quadros', 4) });
    const stale = await call('put', admin, `/libraries/${id}`, { baseRevision: 1, library: makeLibrary('Quadros', 9) });
    expect(stale.status).toBe(409);
    expect((await call('get', ana.token, `/libraries/${id}`)).body.library.blockCount).toBe(4);
  });

  it('valida o envelope do arquivo e o corpo', async () => {
    expect((await call('post', ana.token, '/libraries', { library: { ...makeLibrary('X'), format: 'outro' } })).status).toBe(422);
    expect((await call('post', ana.token, '/libraries', { library: { ...makeLibrary('X'), blocks: 'nao' } })).status).toBe(422);
    expect((await call('post', ana.token, '/libraries', { library: makeLibrary('X'), visibility: 'publica' })).status).toBe(422);
    const created = await call('post', ana.token, '/libraries', { library: makeLibrary('X') });
    expect((await call('put', ana.token, `/libraries/${created.body.library.id}`, { baseRevision: 1 })).status).toBe(422);
  });

  it('isola por empresa e some com o usuario removido ainda legivel (criador nulo so o admin altera)', async () => {
    const created = await call('post', ana.token, '/libraries', { library: makeLibrary('Quadros') });
    const id = created.body.library.id as string;
    const foreign = await registerAndLogin(ctx.app, 'Outra SA', 'dono@outra.com');
    expect((await call('get', foreign, `/libraries/${id}`)).status).toBe(404);
    expect((await call('get', foreign, '/libraries')).body.libraries).toHaveLength(0);

    await call('delete', admin, `/users/${ana.id}`);
    const list = await call('get', beto.token, '/libraries');
    expect(list.body.libraries[0]).toMatchObject({ createdBy: null, createdByEmail: null, canEdit: false });
    expect((await call('put', admin, `/libraries/${id}`, { baseRevision: 1, visibility: 'tenant' })).status).toBe(200);
  });
});
