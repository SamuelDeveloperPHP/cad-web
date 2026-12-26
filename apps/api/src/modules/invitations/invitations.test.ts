import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { makeTestApp, type TestApp } from '../../test/makeTestApp.js';
import { addUserAndLogin, registerAndLogin, tokenFromMail } from '../../test/helpers.js';
import { userTokens } from '../../db/schema.js';

describe('convites por e-mail', () => {
  let ctx: TestApp;
  let admin: string;
  let ana: { id: string; token: string };

  const call = (method: 'get' | 'post' | 'delete' | 'patch', token: string | null, url: string, body?: object) => {
    const req = request(ctx.app)[method](`/api/v1${url}`);
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req.send(body);
  };
  const invite = (email: string, role = 'member') => call('post', admin, '/users/invitations', { email, role });

  beforeEach(async () => {
    ctx = await makeTestApp();
    admin = await registerAndLogin(ctx.app, 'Acme Engenharia', 'admin@acme.com');
    ana = await addUserAndLogin(ctx.app, admin, 'ana@acme.com', 'member');
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('o admin convida: envia o e-mail com o link, lista como pendente e nao devolve o token', async () => {
    const res = await invite('Nova.Pessoa@Acme.com', 'guest');
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ emailSent: true, invitation: { email: 'nova.pessoa@acme.com', role: 'guest' } });
    // Em desenvolvimento, sem SMTP, o link volta na resposta (igual ao do e-mail).
    expect(res.body.devLink).toBe(`http://app.test/app/?invite=${tokenFromMail(ctx.mailer.sent[0]!.text, 'invite')}`);
    expect(JSON.stringify(res.body)).not.toContain('tokenHash');

    expect(ctx.mailer.sent).toHaveLength(1);
    const mail = ctx.mailer.sent[0]!;
    expect(mail.to).toBe('nova.pessoa@acme.com');
    expect(mail.subject).toContain('Acme Engenharia');
    expect(mail.text).toContain('admin@acme.com');
    expect(mail.text).toContain('http://app.test/app/?invite=');
    expect(mail.html).toContain('Aceitar convite');

    const list = await call('get', admin, '/users/invitations');
    expect(list.body.invitations).toHaveLength(1);
    expect(list.body.invitations[0]).toMatchObject({ email: 'nova.pessoa@acme.com', role: 'guest', invitedByEmail: 'admin@acme.com', expired: false });
  });

  it('em producao o link nunca volta na resposta, so no e-mail', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const prod = await makeTestApp();
    try {
      const token = await registerAndLogin(prod.app, 'Prod SA', 'admin@prod.com');
      const res = await request(prod.app).post('/api/v1/users/invitations').set('Authorization', `Bearer ${token}`).send({ email: 'x@prod.com' });
      expect(res.status).toBe(201);
      expect(res.body.devLink).toBeUndefined();
      expect(JSON.stringify(res.body)).not.toContain('invite=');
      expect(prod.mailer.sent).toHaveLength(1);
    } finally {
      vi.unstubAllEnvs();
      await prod.close();
    }
  });

  it('so o admin convida, lista, reenvia e revoga', async () => {
    expect((await call('post', ana.token, '/users/invitations', { email: 'x@acme.com' })).status).toBe(403);
    expect((await call('get', ana.token, '/users/invitations')).status).toBe(403);
    expect((await call('post', null, '/users/invitations', { email: 'x@acme.com' })).status).toBe(401);
    const created = await invite('x@acme.com');
    const id = created.body.invitation.id as string;
    expect((await call('post', ana.token, `/users/invitations/${id}/resend`)).status).toBe(403);
    expect((await call('delete', ana.token, `/users/invitations/${id}`)).status).toBe(403);
  });

  it('recusa e-mail invalido e e-mail que ja e usuario (de qualquer caixa)', async () => {
    expect((await invite('nao-e-email')).status).toBe(422);
    expect((await call('post', admin, '/users/invitations', { email: 'x@acme.com', role: 'dono' })).status).toBe(422);
    expect((await invite('ANA@acme.com')).status).toBe(409);
    expect(ctx.mailer.sent).toHaveLength(0);
  });

  it('o convidado aceita: ve os dados no link, define a senha, ja entra e vira usuario com o papel', async () => {
    await invite('beto@acme.com', 'guest');
    const token = tokenFromMail(ctx.mailer.sent[0]!.text, 'invite');

    const lookup = await call('post', null, '/auth/invitations/lookup', { token });
    expect(lookup.status).toBe(200);
    expect(lookup.body.invitation).toMatchObject({ email: 'beto@acme.com', role: 'guest', tenantName: 'Acme Engenharia' });

    expect((await call('post', null, '/auth/invitations/accept', { token, password: 'curta' })).status).toBe(422);
    const accepted = await call('post', null, '/auth/invitations/accept', { token, password: 'senhaforte1' });
    expect(accepted.status).toBe(201);
    expect(accepted.body.user).toMatchObject({ email: 'beto@acme.com', role: 'guest' });
    expect(accepted.body.tenant.name).toBe('Acme Engenharia');

    // O token devolvido ja autentica e o login com a senha escolhida funciona.
    expect((await call('get', accepted.body.token, '/me')).body.user.email).toBe('beto@acme.com');
    expect((await call('post', null, '/auth/login', { email: 'beto@acme.com', password: 'senhaforte1' })).status).toBe(200);
    expect((await call('get', admin, '/users')).body.users.map((u: { email: string }) => u.email)).toContain('beto@acme.com');
    // Saiu da lista de pendentes.
    expect((await call('get', admin, '/users/invitations')).body.invitations).toHaveLength(0);
  });

  it('o link e de uso unico: a segunda tentativa e recusada (inclusive em paralelo)', async () => {
    await invite('beto@acme.com');
    const token = tokenFromMail(ctx.mailer.sent[0]!.text, 'invite');
    const [a, b] = await Promise.all([
      call('post', null, '/auth/invitations/accept', { token, password: 'senhaforte1' }),
      call('post', null, '/auth/invitations/accept', { token, password: 'outrasenha2' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 400]);
    expect((await call('post', null, '/auth/invitations/lookup', { token })).status).toBe(400);
    expect((await call('get', admin, '/users')).body.users.filter((u: { email: string }) => u.email === 'beto@acme.com')).toHaveLength(1);
  });

  it('token errado, adulterado ou ausente recebe sempre a mesma resposta 400', async () => {
    const message = (await call('post', null, '/auth/invitations/lookup', { token: 'x'.repeat(43) })).body.message;
    expect(message).toBe('Link invalido ou expirado');
    expect((await call('post', null, '/auth/invitations/lookup', {})).status).toBe(400);
    expect((await call('post', null, '/auth/invitations/accept', { token: 'x'.repeat(43), password: 'senhaforte1' })).status).toBe(400);
  });

  it('link expirado nao vale e aparece como expirado na lista', async () => {
    await invite('beto@acme.com');
    const token = tokenFromMail(ctx.mailer.sent[0]!.text, 'invite');
    await ctx.db.update(userTokens).set({ expiresAt: new Date(Date.now() - 1000) });
    expect((await call('post', null, '/auth/invitations/lookup', { token })).status).toBe(400);
    expect((await call('post', null, '/auth/invitations/accept', { token, password: 'senhaforte1' })).status).toBe(400);
    expect((await call('get', admin, '/users/invitations')).body.invitations[0].expired).toBe(true);
  });

  it('reenviar invalida o link anterior e renova; convidar de novo faz o mesmo', async () => {
    const created = await invite('beto@acme.com');
    const first = tokenFromMail(ctx.mailer.sent[0]!.text, 'invite');
    const resent = await call('post', admin, `/users/invitations/${created.body.invitation.id}/resend`);
    expect(resent.status).toBe(200);
    const second = tokenFromMail(ctx.mailer.sent[1]!.text, 'invite');
    expect(second).not.toBe(first);
    expect((await call('post', null, '/auth/invitations/lookup', { token: first })).status).toBe(400);
    expect((await call('post', null, '/auth/invitations/lookup', { token: second })).status).toBe(200);

    await invite('beto@acme.com', 'admin');
    const third = tokenFromMail(ctx.mailer.sent[2]!.text, 'invite');
    expect((await call('post', null, '/auth/invitations/lookup', { token: second })).status).toBe(400);
    expect((await call('post', null, '/auth/invitations/lookup', { token: third })).body.invitation.role).toBe('admin');
    expect((await call('get', admin, '/users/invitations')).body.invitations).toHaveLength(1);
    // O id do convite antigo ja nao e pendente.
    expect((await call('post', admin, `/users/invitations/${created.body.invitation.id}/resend`)).status).toBe(404);
  });

  it('revogar derruba o link e remove da lista', async () => {
    const created = await invite('beto@acme.com');
    const token = tokenFromMail(ctx.mailer.sent[0]!.text, 'invite');
    expect((await call('delete', admin, `/users/invitations/${created.body.invitation.id}`)).status).toBe(204);
    expect((await call('post', null, '/auth/invitations/lookup', { token })).status).toBe(400);
    expect((await call('get', admin, '/users/invitations')).body.invitations).toHaveLength(0);
    expect((await call('delete', admin, `/users/invitations/${created.body.invitation.id}`)).status).toBe(404);
  });

  it('se o e-mail virou usuario no meio do caminho, o aceite e recusado (409) e nada e criado', async () => {
    await invite('beto@acme.com');
    const token = tokenFromMail(ctx.mailer.sent[0]!.text, 'invite');
    await call('post', admin, '/users', { email: 'beto@acme.com', password: 'segredo123', role: 'member' });
    expect((await call('post', null, '/auth/invitations/accept', { token, password: 'senhaforte1' })).status).toBe(409);
    expect((await call('post', admin, `/users/invitations/${(await call('get', admin, '/users/invitations')).body.invitations[0].id}/resend`)).status).toBe(409);
  });

  it('falha no envio: o convite fica criado, emailSent=false e o reenvio funciona', async () => {
    ctx.mailer.failNext = true;
    const res = await invite('beto@acme.com');
    expect(res.status).toBe(201);
    expect(res.body.emailSent).toBe(false);
    expect(ctx.mailer.sent).toHaveLength(0);
    const resent = await call('post', admin, `/users/invitations/${res.body.invitation.id}/resend`);
    expect(resent.body.emailSent).toBe(true);
    expect(ctx.mailer.sent).toHaveLength(1);
  });

  it('so guarda o hash do token e isola por empresa', async () => {
    await invite('beto@acme.com');
    const token = tokenFromMail(ctx.mailer.sent[0]!.text, 'invite');
    const rows = await ctx.db.select().from(userTokens);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tokenHash).not.toBe(token);
    expect(JSON.stringify(rows)).not.toContain(token);
    const foreign = await registerAndLogin(ctx.app, 'Outra SA', 'dono@outra.com');
    expect((await call('get', foreign, '/users/invitations')).body.invitations).toHaveLength(0);
    expect((await call('delete', foreign, `/users/invitations/${rows[0]!.id}`)).status).toBe(404);
    expect((await call('post', foreign, `/users/invitations/${rows[0]!.id}/resend`)).status).toBe(404);
  });

  it('registra na auditoria: criado, reenviado, revogado e aceito', async () => {
    const created = await invite('beto@acme.com');
    await call('post', admin, `/users/invitations/${created.body.invitation.id}/resend`);
    const token = tokenFromMail(ctx.mailer.sent[1]!.text, 'invite');
    await call('post', null, '/auth/invitations/accept', { token, password: 'senhaforte1' });
    const other = await invite('carla@acme.com');
    await call('delete', admin, `/users/invitations/${other.body.invitation.id}`);
    const audit = await call('get', admin, '/audit?subject=invite&limit=50');
    const actions = (audit.body.events as Array<{ action: string }>).map((e) => e.action).sort();
    expect(actions).toEqual(['invite.accepted', 'invite.created', 'invite.created', 'invite.resent', 'invite.revoked']);
    expect(JSON.stringify(audit.body)).not.toContain(token);
  });
});
