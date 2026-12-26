import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { makeTestApp, type TestApp } from '../../test/makeTestApp.js';
import { addUserAndLogin, registerAndLogin } from '../../test/helpers.js';
import { auditEvents } from '../../db/schema.js';
import { recordAudit } from './audit.service.js';
import { csvCell, decodeCursor, encodeCursor } from './audit.routes.js';

const lib = {
  format: 'cad-web.block-library',
  formatVersion: 1,
  id: 'usuario.x',
  name: 'Quadros',
  discipline: 'eletrica',
  version: '1.0.0',
  blocks: [],
};

describe('auditoria', () => {
  let ctx: TestApp;
  let admin: string;
  let ana: { id: string; token: string };
  let beto: { id: string; token: string };
  let projectId: string;
  let drawingId: string;

  const call = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', token: string, url: string, body?: object) =>
    request(ctx.app)[method](`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body);
  const events = async (token: string, query = '') => {
    const res = await call('get', token, `/audit${query}`);
    expect(res.status).toBe(200);
    return res.body as { events: Array<Record<string, any>>; nextCursor: string | null; total?: number };
  };
  const actions = async (query = '') => (await events(admin, query)).events.map((event) => event.action as string);

  beforeEach(async () => {
    ctx = await makeTestApp();
    admin = await registerAndLogin(ctx.app, 'Acme', 'admin@acme.com');
    ana = await addUserAndLogin(ctx.app, admin, 'ana@acme.com', 'member');
    beto = await addUserAndLogin(ctx.app, admin, 'beto@acme.com', 'member');
    const project = await call('post', ana.token, '/projects', { name: 'Edificio A' });
    projectId = project.body.project.id;
    const drawing = await call('post', ana.token, `/projects/${projectId}/drawings`, { name: 'Planta' });
    drawingId = drawing.body.drawing.id;
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('registra o ciclo de vida: empresa, usuarios, projeto, desenho, versoes e MR', async () => {
    await call('put', ana.token, `/drawings/${drawingId}`, { document: { v: 1 }, name: 'Planta 2' });
    const branches = await call('get', ana.token, `/drawings/${drawingId}/branches`);
    const mainId = branches.body.branches[0].id as string;
    const base = await call('post', ana.token, `/drawings/${drawingId}/commits`, { branchId: mainId, message: 'base' });
    const feature = await call('post', ana.token, `/drawings/${drawingId}/branches`, { name: 'feat', fromCommitId: base.body.commit.id });
    await call('post', ana.token, `/drawings/${drawingId}/commits`, { branchId: feature.body.branch.id, message: 'muda' });
    await call('post', ana.token, `/drawings/${drawingId}/checkout`, { commitId: base.body.commit.id });
    const mr = await call('post', ana.token, `/drawings/${drawingId}/merge-requests`, { sourceBranchId: feature.body.branch.id, targetBranchId: mainId, title: 'Traz' });
    await call('post', admin, `/merge-requests/${mr.body.mergeRequest.id}/reviews`, { decision: 'approved' });
    await call('post', admin, `/merge-requests/${mr.body.mergeRequest.id}/merge`, { document: { v: 2 } });
    await call('put', admin, `/projects/${projectId}/members/${beto.id}`, { role: 'viewer' });
    await call('put', admin, `/projects/${projectId}/members/${beto.id}`, { role: 'editor' });
    await call('delete', admin, `/projects/${projectId}/members/${beto.id}`);
    await call('patch', ana.token, `/projects/${projectId}`, { name: 'Edificio B', access: 'restricted' });
    await call('patch', admin, `/users/${beto.id}`, { role: 'guest' });
    await call('patch', admin, `/users/${beto.id}`, { password: 'novasenha123' });
    await call('post', ana.token, '/libraries', { library: lib });
    await call('delete', ana.token, `/drawings/${drawingId}`);
    await call('delete', ana.token, `/projects/${projectId}`);
    await call('delete', admin, `/users/${beto.id}`);

    const all = new Set(await actions('?limit=200'));
    for (const expected of [
      'auth.register', 'auth.login', 'user.created', 'user.role_changed', 'user.password_reset', 'user.deleted',
      'project.created', 'project.updated', 'project.deleted', 'project.member_set', 'project.member_removed',
      'drawing.created', 'drawing.saved', 'drawing.deleted', 'drawing.checkout', 'branch.created', 'commit.created',
      'mr.created', 'mr.reviewed', 'mr.merged', 'library.created',
    ]) {
      expect(all, expected).toContain(expected);
    }
  });

  it('guarda quem agiu, o alvo, o projeto, o detalhe e o ip; o nome do alvo e uma copia', async () => {
    await call('patch', ana.token, `/projects/${projectId}`, { name: 'Edificio B' });
    await call('delete', ana.token, `/projects/${projectId}`);
    const { events: list } = await events(admin, '?subject=project');
    const updated = list.find((event) => event.action === 'project.updated')!;
    expect(updated).toMatchObject({
      actorId: ana.id,
      actorEmail: 'ana@acme.com',
      entityType: 'project',
      entityLabel: 'Edificio B',
      projectId,
      outcome: 'success',
      details: { changes: { name: { from: 'Edificio A', to: 'Edificio B' } } },
    });
    expect(updated.ip).toBeTruthy();
    expect(updated.tenantId).toBeUndefined();
    // O projeto foi apagado, mas o registro continua com o nome.
    expect(list.find((event) => event.action === 'project.deleted')).toMatchObject({ entityLabel: 'Edificio B', projectId });
  });

  it('nao registra alteracao sem mudanca; registra papel anterior e novo', async () => {
    await call('patch', ana.token, `/projects/${projectId}`, { name: 'Edificio A' });
    expect(await actions('?action=project.updated')).toHaveLength(0);
    await call('patch', admin, `/users/${beto.id}`, { role: 'member' });
    expect(await actions('?action=user.role_changed')).toHaveLength(0);
    await call('patch', admin, `/users/${beto.id}`, { role: 'guest' });
    const { events: list } = await events(admin, '?action=user.role_changed');
    expect(list[0]).toMatchObject({ entityLabel: 'beto@acme.com', details: { from: 'member', to: 'guest' } });
  });

  it('registra login com sucesso e senha errada de e-mail conhecido, sem guardar a senha', async () => {
    await request(ctx.app).post('/api/v1/auth/login').send({ email: 'ana@acme.com', password: 'errada-123' });
    await request(ctx.app).post('/api/v1/auth/login').send({ email: 'ninguem@x.com', password: 'errada-123' });
    const failed = (await events(admin, '?action=auth.login_failed')).events;
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ actorEmail: 'ana@acme.com', outcome: 'failure' });
    expect(JSON.stringify(failed)).not.toContain('errada-123');
    expect((await events(admin, '?outcome=failure')).events).toHaveLength(1);
    expect((await events(admin, '?action=auth.login')).events.length).toBeGreaterThanOrEqual(2);
  });

  it('so o admin le a auditoria da empresa', async () => {
    expect((await call('get', ana.token, '/audit')).status).toBe(403);
    expect((await call('get', ana.token, '/audit/export.csv')).status).toBe(403);
    expect((await request(ctx.app).get('/api/v1/audit')).status).toBe(401);
  });

  it('filtra por acao, assunto, usuario, periodo e texto', async () => {
    expect((await events(admin, '?action=drawing.created')).events).toHaveLength(1);
    expect((await actions('?subject=user')).every((a) => a.startsWith('user.'))).toBe(true);
    const byAna = (await events(admin, `?actorId=${ana.id}`)).events;
    expect(byAna.length).toBeGreaterThan(0);
    expect(byAna.every((event) => event.actorId === ana.id)).toBe(true);
    expect((await events(admin, '?q=planta')).events.map((e) => e.action)).toContain('drawing.created');
    expect((await events(admin, '?q=ana@')).events.length).toBeGreaterThan(0);
    // % e _ da busca sao literais.
    expect((await events(admin, '?q=%25')).events).toHaveLength(0);
    const future = new Date(Date.now() + 3_600_000).toISOString();
    expect((await events(admin, `?from=${encodeURIComponent(future)}`)).events).toHaveLength(0);
    expect((await events(admin, `?to=${encodeURIComponent(future)}`)).events.length).toBeGreaterThan(0);
    expect((await call('get', admin, '/audit?action=inventada')).status).toBe(422);
    expect((await call('get', admin, '/audit?cursor=lixo')).status).toBe(422);
  });

  it('pagina por cursor sem repetir nem perder eventos e informa o total', async () => {
    const full = (await events(admin, '?limit=200')).events.map((e) => e.id);
    expect(full.length).toBeGreaterThanOrEqual(5);
    const seen: string[] = [];
    let cursor: string | null = null;
    let total: number | undefined;
    do {
      const page = await events(admin, `?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      if (cursor === null) total = page.total;
      expect(page.events.length).toBeLessThanOrEqual(2);
      seen.push(...page.events.map((e) => e.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(full);
    expect(total).toBe(full.length);
  });

  it('a auditoria do projeto e do dono do projeto e mostra so o projeto', async () => {
    await call('put', admin, `/projects/${projectId}/members/${beto.id}`, { role: 'editor' });
    const own = await call('get', ana.token, `/projects/${projectId}/audit`);
    expect(own.status).toBe(200);
    const list = own.body.events as Array<Record<string, any>>;
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((event) => event.projectId === projectId)).toBe(true);
    expect(list.map((e) => e.action)).toEqual(expect.arrayContaining(['project.created', 'drawing.created', 'project.member_set']));
    // Editor nao enxerga; quem nao tem acesso ao projeto recebe 404.
    expect((await call('get', beto.token, `/projects/${projectId}/audit`)).status).toBe(403);
    await call('patch', admin, `/projects/${projectId}`, { access: 'restricted' });
    await call('delete', admin, `/projects/${projectId}/members/${beto.id}`);
    expect((await call('get', beto.token, `/projects/${projectId}/audit`)).status).toBe(404);
    // O filtro por projeto nao vaza eventos de outro projeto.
    const other = await call('post', ana.token, '/projects', { name: 'Outro' });
    const mine = (await call('get', ana.token, `/projects/${projectId}/audit?projectId=${other.body.project.id}`)).body.events as Array<Record<string, any>>;
    expect(mine.every((event) => event.projectId === projectId)).toBe(true);
    expect((await call('get', ana.token, `/projects/${projectId}/audit/export.csv`)).status).toBe(200);
  });

  it('isola por empresa', async () => {
    const foreign = await registerAndLogin(ctx.app, 'Outra SA', 'dono@outra.com');
    const list = (await events(foreign, '?limit=200')).events;
    expect(list.map((e) => e.action)).toEqual(['auth.register']);
    expect((await call('get', foreign, `/projects/${projectId}/audit`)).status).toBe(404);
  });

  it('exporta CSV com BOM, cabecalho e celulas protegidas contra formula', async () => {
    await call('post', admin, '/users', { email: 'x@acme.com', password: 'segredo123', role: 'member' });
    await call('patch', ana.token, `/projects/${projectId}`, { name: '=HYPERLINK("http://x")' });
    const res = await call('get', admin, '/audit/export.csv?subject=project');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toContain('auditoria.csv');
    expect(res.headers['x-audit-truncated']).toBe('false');
    const body = res.text;
    expect(body.startsWith('\uFEFFdata_hora_utc,acao,resultado,usuario')).toBe(true);
    expect(body).toContain("\"'=HYPERLINK(");
    expect(body.trim().split('\r\n').length).toBe(1 + 2);
  });

  it('csvCell escapa aspas, virgulas, quebras e formulas', () => {
    expect(csvCell(null)).toBe('');
    expect(csvCell('simples')).toBe('simples');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('diz "oi"')).toBe('"diz ""oi"""');
    expect(csvCell('a\nb')).toBe('"a\nb"');
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('@x')).toBe("'@x");
  });

  it('o cursor e ida e volta e rejeita lixo', () => {
    const row = { createdAt: new Date('2026-01-02T03:04:05.678Z'), id: 'abc' };
    const back = decodeCursor(encodeCursor(row));
    expect(back.createdAt.toISOString()).toBe('2026-01-02T03:04:05.678Z');
    expect(back.id).toBe('abc');
    expect(() => decodeCursor('x')).toThrow();
  });

  it('a tabela e somente insercao: o banco recusa UPDATE e DELETE', async () => {
    const [first] = await ctx.db.select().from(auditEvents).limit(1);
    expect(first).toBeDefined();
    await expect(ctx.db.update(auditEvents).set({ action: 'x' })).rejects.toThrow();
    await expect(ctx.db.delete(auditEvents)).rejects.toThrow();
    const stillThere = await ctx.db.select().from(auditEvents);
    expect(stillThere.length).toBeGreaterThan(0);
  });

  it('falha ao gravar a auditoria vai para o log e nao derruba a acao', async () => {
    const error = vi.fn();
    const broken = { insert: () => { throw new Error('banco fora'); } } as never;
    await expect(
      recordAudit(broken, { ip: '1.2.3.4', headers: {}, log: { error } }, { tenantId: 't', actor: { id: null, email: null }, action: 'auth.login' }),
    ).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('textos longos vindos do cliente sao cortados', async () => {
    const longName = 'N'.repeat(250);
    await call('post', ana.token, '/projects', { name: longName });
    const created = (await events(admin, '?action=project.created')).events[0]!;
    expect(created.entityLabel.length).toBeLessThanOrEqual(300);
  });
});
