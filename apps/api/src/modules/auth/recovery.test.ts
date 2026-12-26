import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { makeTestApp, type TestApp } from '../../test/makeTestApp.js';
import { registerAndLogin, tokenFromMail } from '../../test/helpers.js';
import { users, userTokens } from '../../db/schema.js';
import { RESET_THROTTLE_MS } from '../tokens/tokens.service.js';

describe('recuperacao de senha', () => {
  let ctx: TestApp;
  let adminToken: string;

  const post = (url: string, body: object) => request(ctx.app).post(`/api/v1${url}`).send(body);
  const forgot = (email: string) => post('/auth/forgot-password', { email });
  const login = (email: string, password: string) => post('/auth/login', { email, password });
  const clearThrottle = () => ctx.db.update(userTokens).set({ createdAt: new Date(Date.now() - 2 * RESET_THROTTLE_MS) });

  beforeEach(async () => {
    ctx = await makeTestApp();
    adminToken = await registerAndLogin(ctx.app, 'Acme', 'admin@acme.com');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await ctx.close();
  });

  it('manda o link por e-mail e a resposta e igual para conta existente e inexistente', async () => {
    const known = await forgot('admin@acme.com');
    const unknown = await forgot('ninguem@x.com');
    expect(known.status).toBe(202);
    expect(unknown.status).toBe(202);
    expect(unknown.body).toEqual(known.body);
    expect(ctx.mailer.sent).toHaveLength(1);
    expect(ctx.mailer.sent[0]!.to).toBe('admin@acme.com');
    expect(ctx.mailer.sent[0]!.text).toContain('http://app.test/app/?reset=');
    expect(ctx.mailer.sent[0]!.html).toContain('Escolher nova senha');
    // E-mail com outra caixa acha a mesma conta.
    await clearThrottle();
    await forgot('ADMIN@Acme.com');
    expect(ctx.mailer.sent).toHaveLength(2);
    expect((await post('/auth/forgot-password', { email: 'invalido' })).status).toBe(422);
  });

  it('redefine a senha: a antiga para de valer, a nova entra e o link e de uso unico', async () => {
    await forgot('admin@acme.com');
    const token = tokenFromMail(ctx.mailer.sent[0]!.text, 'reset');
    expect((await post('/auth/reset-password', { token, password: 'curta' })).status).toBe(422);
    expect((await post('/auth/reset-password', { token, password: 'novasenha99' })).status).toBe(204);
    expect((await login('admin@acme.com', 'segredo123')).status).toBe(401);
    expect((await login('admin@acme.com', 'novasenha99')).status).toBe(200);
    expect((await post('/auth/reset-password', { token, password: 'outrasenha1' })).status).toBe(400);
  });

  it('encerra as sessoes abertas antes da redefinicao, mas nao as novas', async () => {
    expect((await request(ctx.app).get('/api/v1/me').set('Authorization', `Bearer ${adminToken}`)).status).toBe(200);
    // O JWT guarda o instante em segundos: espera virar o segundo para a sessao antiga ficar anterior.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await forgot('admin@acme.com');
    const token = tokenFromMail(ctx.mailer.sent[0]!.text, 'reset');
    await post('/auth/reset-password', { token, password: 'novasenha99' });
    expect((await request(ctx.app).get('/api/v1/me').set('Authorization', `Bearer ${adminToken}`)).status).toBe(401);
    const fresh = await login('admin@acme.com', 'novasenha99');
    expect((await request(ctx.app).get('/api/v1/me').set('Authorization', `Bearer ${fresh.body.token}`)).status).toBe(200);
  });

  it('o link expira em uma hora', async () => {
    await forgot('admin@acme.com');
    const token = tokenFromMail(ctx.mailer.sent[0]!.text, 'reset');
    await ctx.db.update(userTokens).set({ expiresAt: new Date(Date.now() - 1000) });
    expect((await post('/auth/reset-password', { token, password: 'novasenha99' })).status).toBe(400);
    expect((await login('admin@acme.com', 'segredo123')).status).toBe(200);
  });

  it('um novo pedido invalida o anterior; pedidos em menos de um minuto sao ignorados', async () => {
    await forgot('admin@acme.com');
    await forgot('admin@acme.com');
    expect(ctx.mailer.sent).toHaveLength(1);
    await clearThrottle();
    await forgot('admin@acme.com');
    expect(ctx.mailer.sent).toHaveLength(2);
    const first = tokenFromMail(ctx.mailer.sent[0]!.text, 'reset');
    const second = tokenFromMail(ctx.mailer.sent[1]!.text, 'reset');
    expect((await post('/auth/reset-password', { token: first, password: 'novasenha99' })).status).toBe(400);
    expect((await post('/auth/reset-password', { token: second, password: 'novasenha99' })).status).toBe(204);
  });

  it('um convite nao serve como link de redefinicao e vice-versa', async () => {
    await request(ctx.app).post('/api/v1/users/invitations').set('Authorization', `Bearer ${adminToken}`).send({ email: 'beto@acme.com' });
    const invite = tokenFromMail(ctx.mailer.sent[0]!.text, 'invite');
    expect((await post('/auth/reset-password', { token: invite, password: 'novasenha99' })).status).toBe(400);
    await forgot('admin@acme.com');
    const reset = tokenFromMail(ctx.mailer.sent[1]!.text, 'reset');
    expect((await post('/auth/invitations/accept', { token: reset, password: 'novasenha99' })).status).toBe(400);
  });

  it('falha de envio nao muda a resposta (e nao vaza se a conta existe)', async () => {
    ctx.mailer.failNext = true;
    const res = await forgot('admin@acme.com');
    expect(res.status).toBe(202);
    expect(ctx.mailer.sent).toHaveLength(0);
  });

  it('o admin que redefine a senha de outro usuario derruba as sessoes dele', async () => {
    const created = await request(ctx.app).post('/api/v1/users').set('Authorization', `Bearer ${adminToken}`).send({ email: 'ana@acme.com', password: 'segredo123', role: 'member' });
    const ana = (await login('ana@acme.com', 'segredo123')).body.token as string;
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await request(ctx.app).patch(`/api/v1/users/${created.body.user.id}`).set('Authorization', `Bearer ${adminToken}`).send({ password: 'trocada-por-admin' });
    expect((await request(ctx.app).get('/api/v1/me').set('Authorization', `Bearer ${ana}`)).status).toBe(401);
    // Trocar a propria senha nao derruba a sessao atual.
    const fresh = (await login('ana@acme.com', 'trocada-por-admin')).body.token as string;
    await request(ctx.app).patch('/api/v1/me/password').set('Authorization', `Bearer ${fresh}`).send({ currentPassword: 'trocada-por-admin', newPassword: 'minha-nova-senha' });
    expect((await request(ctx.app).get('/api/v1/me').set('Authorization', `Bearer ${fresh}`)).status).toBe(200);
  });

  it('registra pedido e conclusao na auditoria, sem o token; so o hash fica no banco', async () => {
    await forgot('admin@acme.com');
    await forgot('ninguem@x.com');
    const token = tokenFromMail(ctx.mailer.sent[0]!.text, 'reset');
    await post('/auth/reset-password', { token, password: 'novasenha99' });
    const login2 = await login('admin@acme.com', 'novasenha99');
    const audit = await request(ctx.app).get('/api/v1/audit?subject=auth&limit=50').set('Authorization', `Bearer ${login2.body.token}`);
    const actions = (audit.body.events as Array<{ action: string }>).map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['auth.password_reset_requested', 'auth.password_reset_completed']));
    expect(actions.filter((a) => a === 'auth.password_reset_requested')).toHaveLength(1);
    expect(JSON.stringify(audit.body)).not.toContain(token);
    expect(JSON.stringify(await ctx.db.select().from(userTokens))).not.toContain(token);
    expect((await ctx.db.select().from(users)).every((u) => !u.passwordHash.includes('novasenha99'))).toBe(true);
  });

  it('o login aceita o e-mail em qualquer caixa', async () => {
    expect((await login('ADMIN@ACME.COM', 'segredo123')).status).toBe(200);
    expect((await post('/auth/register', { tenantName: 'Outra', email: 'Admin@Acme.com', password: 'segredo123' })).status).toBe(409);
  });
});
