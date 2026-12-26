import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeTestApp, type TestApp } from '../../test/makeTestApp.js';
import { addUserAndLogin, createProject, registerAndLogin } from '../../test/helpers.js';

describe('RBAC', () => {
  let ctx: TestApp;
  let admin: string;
  let member: { id: string; token: string };
  let other: { id: string; token: string };
  let guest: { id: string; token: string };
  let projectId: string; // criado pelo admin, acesso "tenant", papel padrao editor
  let drawingId: string;

  const bearer = (token: string) => `Bearer ${token}`;
  const get = (token: string, url: string) =>
    request(ctx.app).get(`/api/v1${url}`).set('Authorization', bearer(token));
  const send = (method: 'post' | 'put' | 'patch' | 'delete', token: string, url: string, body?: object) =>
    request(ctx.app)[method](`/api/v1${url}`).set('Authorization', bearer(token)).send(body);

  beforeEach(async () => {
    ctx = await makeTestApp();
    admin = await registerAndLogin(ctx.app, 'Acme Eng', 'admin@acme.com');
    member = await addUserAndLogin(ctx.app, admin, 'membro@acme.com', 'member');
    other = await addUserAndLogin(ctx.app, admin, 'outro@acme.com', 'member');
    guest = await addUserAndLogin(ctx.app, admin, 'convidado@acme.com', 'guest');
    projectId = await createProject(ctx.app, admin, 'Edificio A');
    const drawing = await send('post', admin, `/projects/${projectId}/drawings`, {
      name: 'Planta',
      document: { v: 1 },
    });
    drawingId = drawing.body.drawing.id as string;
  });

  afterEach(async () => {
    await ctx.close();
  });

  describe('usuarios da empresa', () => {
    it('so o admin cria, altera e remove usuarios; todos listam', async () => {
      expect((await send('post', member.token, '/users', { email: 'x@acme.com', password: 'segredo123' })).status).toBe(403);
      expect((await send('patch', member.token, `/users/${other.id}`, { role: 'guest' })).status).toBe(403);
      expect((await send('delete', member.token, `/users/${other.id}`)).status).toBe(403);
      for (const token of [admin, member.token, guest.token]) {
        const list = await get(token, '/users');
        expect(list.status).toBe(200);
        expect(list.body.users).toHaveLength(4);
      }
    });

    it('cria com papel padrao member, recusa e-mail repetido e valida o corpo', async () => {
      const created = await send('post', admin, '/users', { email: 'novo@acme.com', password: 'segredo123' });
      expect(created.status).toBe(201);
      expect(created.body.user.role).toBe('member');
      expect(created.body.user.passwordHash).toBeUndefined();
      expect((await send('post', admin, '/users', { email: 'novo@acme.com', password: 'segredo123' })).status).toBe(409);
      expect((await send('post', admin, '/users', { email: 'ruim', password: 'curta' })).status).toBe(422);
      expect((await send('post', admin, '/users', { email: 'a@b.com', password: 'segredo123', role: 'dono' })).status).toBe(422);
    });

    it('o papel vem do banco: rebaixar vale na hora, com o mesmo token', async () => {
      const second = await addUserAndLogin(ctx.app, admin, 'admin2@acme.com', 'admin');
      expect((await send('post', second.token, '/users', { email: 'z@acme.com', password: 'segredo123' })).status).toBe(201);
      await send('patch', admin, `/users/${second.id}`, { role: 'member' });
      expect((await send('post', second.token, '/users', { email: 'w@acme.com', password: 'segredo123' })).status).toBe(403);
    });

    it('remover o usuario invalida o token dele', async () => {
      expect((await get(other.token, '/me')).status).toBe(200);
      expect((await send('delete', admin, `/users/${other.id}`)).status).toBe(204);
      expect((await get(other.token, '/me')).status).toBe(401);
    });

    it('nunca deixa a empresa sem administrador', async () => {
      const me = (await get(admin, '/me')).body.user.id as string;
      expect((await send('patch', admin, `/users/${me}`, { role: 'member' })).status).toBe(409);
      expect((await send('delete', admin, `/users/${me}`)).status).toBe(409);
      // Com um segundo admin, o primeiro pode sair.
      const second = await addUserAndLogin(ctx.app, admin, 'admin2@acme.com', 'admin');
      expect((await send('patch', admin, `/users/${me}`, { role: 'member' })).status).toBe(200);
      expect((await send('delete', second.token, `/users/${second.id}`)).status).toBe(409);
    });

    it('administrador redefine a senha e o usuario troca a propria', async () => {
      await send('patch', admin, `/users/${member.id}`, { password: 'novasenha123' });
      const login = await request(ctx.app).post('/api/v1/auth/login').send({ email: 'membro@acme.com', password: 'novasenha123' });
      expect(login.status).toBe(200);
      expect((await send('patch', login.body.token, '/me/password', { currentPassword: 'errada', newPassword: 'outrasenha1' })).status).toBe(401);
      expect((await send('patch', login.body.token, '/me/password', { currentPassword: 'novasenha123', newPassword: 'outrasenha1' })).status).toBe(204);
      const again = await request(ctx.app).post('/api/v1/auth/login').send({ email: 'membro@acme.com', password: 'outrasenha1' });
      expect(again.status).toBe(200);
    });

    it('nao mexe em usuarios de outra empresa', async () => {
      const foreign = await registerAndLogin(ctx.app, 'Outra SA', 'dono@outra.com');
      expect((await send('patch', foreign, `/users/${member.id}`, { role: 'guest' })).status).toBe(404);
      expect((await send('delete', foreign, `/users/${member.id}`)).status).toBe(404);
    });
  });

  describe('projetos', () => {
    it('convidado nao cria projeto; membro cria e vira dono', async () => {
      expect((await send('post', guest.token, '/projects', { name: 'X' })).status).toBe(403);
      const created = await send('post', member.token, '/projects', { name: 'Do membro' });
      expect(created.status).toBe(201);
      expect(created.body.project.role).toBe('owner');
      expect(created.body.project.permissions).toContain('member:manage');
    });

    it('projeto da empresa: membro edita, mas nao renomeia, remove, mescla nem apaga desenho dos outros', async () => {
      const detail = await get(member.token, `/projects/${projectId}`);
      expect(detail.status).toBe(200);
      expect(detail.body.project.role).toBe('editor');
      expect((await send('post', member.token, `/projects/${projectId}/drawings`, { name: 'Corte' })).status).toBe(201);
      expect((await send('put', member.token, `/drawings/${drawingId}`, { document: { v: 2 } })).status).toBe(200);
      expect((await send('patch', member.token, `/projects/${projectId}`, { name: 'Novo' })).status).toBe(403);
      expect((await send('delete', member.token, `/projects/${projectId}`)).status).toBe(403);
      expect((await send('delete', member.token, `/drawings/${drawingId}`)).status).toBe(403);
    });

    it('convidado nao ve projeto da empresa; so o que recebeu como membro', async () => {
      expect((await get(guest.token, '/projects')).body.projects).toHaveLength(0);
      expect((await get(guest.token, `/projects/${projectId}`)).status).toBe(404);
      expect((await get(guest.token, `/drawings/${drawingId}`)).status).toBe(404);

      await send('put', admin, `/projects/${projectId}/members/${guest.id}`, { role: 'viewer' });
      const list = await get(guest.token, '/projects');
      expect(list.body.projects.map((p: { id: string; role: string }) => [p.id, p.role])).toEqual([[projectId, 'viewer']]);
      expect((await get(guest.token, `/drawings/${drawingId}`)).status).toBe(200);
    });

    it('projeto restrito some para quem nao e membro (404) e o admin sempre ve', async () => {
      await send('patch', admin, `/projects/${projectId}`, { access: 'restricted' });
      expect((await get(member.token, `/projects/${projectId}`)).status).toBe(404);
      expect((await get(member.token, '/projects')).body.projects).toHaveLength(0);
      expect((await get(admin, '/projects')).body.projects).toHaveLength(1);
      await send('put', admin, `/projects/${projectId}/members/${member.id}`, { role: 'editor' });
      expect((await get(member.token, `/projects/${projectId}`)).status).toBe(200);
    });

    it('o papel explicito sobrepoe o implicito: viewer le mas nao grava', async () => {
      await send('put', admin, `/projects/${projectId}/members/${member.id}`, { role: 'viewer' });
      expect((await get(member.token, `/drawings/${drawingId}`)).body.permissions).not.toContain('drawing:write');
      const denied = await send('put', member.token, `/drawings/${drawingId}`, { document: { v: 9 } });
      expect(denied.status).toBe(403);
      expect(denied.body.error).toBe('Forbidden');
      expect((await send('post', member.token, `/projects/${projectId}/drawings`, { name: 'Y' })).status).toBe(403);
    });

    it('o papel padrao do projeto da empresa e configuravel', async () => {
      await send('patch', admin, `/projects/${projectId}`, { defaultRole: 'viewer' });
      expect((await send('put', other.token, `/drawings/${drawingId}`, { document: { v: 3 } })).status).toBe(403);
      await send('patch', admin, `/projects/${projectId}`, { defaultRole: 'maintainer' });
      expect((await send('delete', other.token, `/drawings/${drawingId}`)).status).toBe(204);
      expect((await send('patch', admin, `/projects/${projectId}`, { defaultRole: 'owner' })).status).toBe(422);
      expect((await send('patch', admin, `/projects/${projectId}`, {})).status).toBe(422);
    });

    it('dono explicito gere membros; nao-dono nao', async () => {
      const mine = (await send('post', member.token, '/projects', { name: 'Meu', access: 'restricted' })).body.project.id as string;
      expect((await send('put', member.token, `/projects/${mine}/members/${other.id}`, { role: 'editor' })).status).toBe(200);
      expect((await send('put', other.token, `/projects/${mine}/members/${guest.id}`, { role: 'viewer' })).status).toBe(403);
      const members = await get(other.token, `/projects/${mine}/members`);
      expect(members.status).toBe(200);
      expect(members.body.members.map((m: { email: string; role: string }) => [m.email, m.role])).toEqual([
        ['membro@acme.com', 'owner'],
        ['outro@acme.com', 'editor'],
      ]);
      expect(members.body.access).toBe('restricted');
      expect((await send('delete', member.token, `/projects/${mine}/members/${other.id}`)).status).toBe(204);
      expect((await get(other.token, `/projects/${mine}`)).status).toBe(404);
      expect((await send('delete', member.token, `/projects/${mine}/members/${other.id}`)).status).toBe(404);
      expect((await send('put', member.token, `/projects/${mine}/members/${other.id}`, { role: 'chefe' })).status).toBe(422);
    });

    it('nao inclui usuario de outra empresa como membro', async () => {
      const foreign = await registerAndLogin(ctx.app, 'Outra SA', 'dono@outra.com');
      const foreignId = (await get(foreign, '/me')).body.user.id as string;
      expect((await send('put', admin, `/projects/${projectId}/members/${foreignId}`, { role: 'viewer' })).status).toBe(404);
    });

    it('remover o usuario tira as participacoes dele nos projetos', async () => {
      await send('put', admin, `/projects/${projectId}/members/${other.id}`, { role: 'maintainer' });
      await send('delete', admin, `/users/${other.id}`);
      const members = await get(admin, `/projects/${projectId}/members`);
      expect(members.body.members.map((m: { email: string }) => m.email)).toEqual(['admin@acme.com']);
    });
  });

  describe('versionamento e merge requests', () => {
    async function mainBranch(token: string): Promise<string> {
      const branches = await get(token, `/drawings/${drawingId}/branches`);
      return branches.body.branches.find((b: { name: string }) => b.name === 'main').id as string;
    }

    it('viewer le branches e historico mas nao cria branch, commit, checkout nem MR', async () => {
      const mainId = await mainBranch(admin);
      const commit = await send('post', admin, `/drawings/${drawingId}/commits`, { branchId: mainId, message: 'base' });
      await send('put', admin, `/projects/${projectId}/members/${member.id}`, { role: 'viewer' });

      expect((await get(member.token, `/drawings/${drawingId}/branches`)).status).toBe(200);
      expect((await get(member.token, `/branches/${mainId}/commits`)).status).toBe(200);
      expect((await get(member.token, `/commits/${commit.body.commit.id}`)).status).toBe(200);
      expect((await send('post', member.token, `/drawings/${drawingId}/branches`, { name: 'f' })).status).toBe(403);
      expect((await send('post', member.token, `/drawings/${drawingId}/commits`, { branchId: mainId, message: 'x' })).status).toBe(403);
      expect((await send('post', member.token, `/drawings/${drawingId}/checkout`, { commitId: commit.body.commit.id })).status).toBe(403);
      expect((await send('post', member.token, `/drawings/${drawingId}/merge-requests`, { sourceBranchId: mainId, targetBranchId: mainId, title: 'x' })).status).toBe(403);
    });

    it('editor abre MR, mas so o maintainer revisa e mescla', async () => {
      const mainId = await mainBranch(admin);
      const base = await send('post', admin, `/drawings/${drawingId}/commits`, { branchId: mainId, message: 'base' });
      const feature = await send('post', member.token, `/drawings/${drawingId}/branches`, { name: 'feature', fromCommitId: base.body.commit.id });
      expect(feature.status).toBe(201);
      const featureId = feature.body.branch.id as string;
      expect((await send('post', member.token, `/drawings/${drawingId}/commits`, { branchId: featureId, message: 'muda' })).status).toBe(201);
      const mr = await send('post', member.token, `/drawings/${drawingId}/merge-requests`, { sourceBranchId: featureId, targetBranchId: mainId, title: 'Traz' });
      expect(mr.status).toBe(201);
      const mrId = mr.body.mergeRequest.id as string;

      expect((await get(member.token, `/merge-requests/${mrId}`)).status).toBe(200);
      expect((await send('post', member.token, `/merge-requests/${mrId}/reviews`, { decision: 'approved' })).status).toBe(403);
      expect((await send('post', member.token, `/merge-requests/${mrId}/merge`, { document: { v: 2 } })).status).toBe(403);

      await send('put', admin, `/projects/${projectId}/members/${member.id}`, { role: 'maintainer' });
      expect((await send('post', member.token, `/merge-requests/${mrId}/reviews`, { decision: 'approved' })).status).toBe(201);
      expect((await send('post', member.token, `/merge-requests/${mrId}/merge`, { document: { v: 2 } })).status).toBe(200);
    });

    it('sem acesso ao projeto, branch, commit e MR tambem nao existem (404)', async () => {
      const mainId = await mainBranch(admin);
      const commit = await send('post', admin, `/drawings/${drawingId}/commits`, { branchId: mainId, message: 'base' });
      await send('patch', admin, `/projects/${projectId}`, { access: 'restricted' });
      expect((await get(other.token, `/drawings/${drawingId}/branches`)).status).toBe(404);
      expect((await get(other.token, `/branches/${mainId}/commits`)).status).toBe(404);
      expect((await get(other.token, `/commits/${commit.body.commit.id}`)).status).toBe(404);
      expect((await get(other.token, `/drawings/${drawingId}/merge-requests`)).status).toBe(404);
    });
  });
});
