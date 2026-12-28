import { sql } from 'drizzle-orm';
import pino from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { backupRuns } from '../../db/schema.js';
import { listErrorEvents } from '../../repositories/observability.repo.js';
import { registerAndLogin, createProject } from '../../test/helpers.js';
import { makeTestApp, type TestApp } from '../../test/makeTestApp.js';
import { createMemoryMailer } from '../mail/mailer.js';
import { BACKUP_STALE_MS, backupProblem, createAlerter } from './alerts.js';
import { createErrorTracker, errorFingerprint } from './errorTracker.js';
import { errorCaptureHooks } from './logHooks.js';
import { sanitizePath, sanitizeText } from './sanitize.js';

const OPS = 'chave-de-operacao-de-teste';
const ops = { Authorization: `Bearer ${OPS}` };
const report = (extra: Record<string, unknown> = {}) => ({
  kind: 'error',
  name: 'TypeError',
  message: 'x nao e funcao',
  stack: 'TypeError: x\n    at desenhar (app.js:1:200)',
  path: '/app/',
  ...extra,
});

describe('sanitizacao dos relatorios', () => {
  it('tira e-mails, tokens, query de URL e parametros de consulta', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.assinatura';
    const text = sanitizeText(
      `falha de ana@empresa.com com Bearer abc.def e ${jwt} em https://x.com/app/?invite=segredo\nparams: a@b.com,scrypt$hash\n    at f`,
      500,
    );

    expect(text).not.toMatch(/ana@|abc\.def|eyJ|segredo|scrypt/);
    expect(text).toContain('[email]');
    expect(text).toContain('https://x.com/app/');
    expect(text).toContain('at f');
    expect(sanitizeText(`token ${'a'.repeat(43)}`, 100)).toBe('token [token]');
    expect(sanitizeText('desenho 3f2b8c1e-1111-4222-8333-444455556666', 100)).toContain('3f2b8c1e-1111');
    expect(sanitizePath('/app/?reset=abc#x')).toBe('/app/');
  });

  it('a mesma falha tem a mesma impressao digital, apesar de ids e linhas diferentes', () => {
    const one = errorFingerprint('api', 'Error', 'desenho 12 sumiu', 'Error\n    at salvar (a.js:10:5)');

    expect(errorFingerprint('api', 'Error', 'desenho 99 sumiu', 'Error\n    at salvar (a.js:88:1)')).toBe(one);
    expect(errorFingerprint('web', 'Error', 'desenho 12 sumiu', 'Error\n    at salvar (a.js:10:5)')).not.toBe(one);
  });
});

describe('observabilidade na API', () => {
  let ctx: TestApp;

  beforeEach(async () => {
    ctx = await makeTestApp({ opsToken: OPS });
  });

  afterEach(async () => {
    await ctx.close();
  });

  const errors = async () => (await request(ctx.app).get('/ops/errors').set(ops).expect(200)).body.errors as Array<Record<string, never>>;

  it('devolve o identificador da requisicao, aproveitando o que veio', async () => {
    const own = await request(ctx.app).get('/health');
    const given = await request(ctx.app).get('/health').set('X-Request-Id', 'pedido-1234-abcd');
    const hostile = await request(ctx.app).get('/health').set('X-Request-Id', 'a b<script>');

    expect(own.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(given.headers['x-request-id']).toBe('pedido-1234-abcd');
    expect(hostile.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('registra e agrupa o erro 500, sem vazar dados, e o reabre depois de resolvido', async () => {
    const token = await registerAndLogin(ctx.app, 'Acme', 'segredo@acme.com');
    await ctx.db.execute(sql`drop table projects cascade`);
    const fail = () => request(ctx.app).get('/api/v1/projects').set('Authorization', `Bearer ${token}`);

    const first = await fail();
    await fail();

    expect(first.status).toBe(500);
    expect(first.body.requestId).toBe(first.headers['x-request-id']);
    let [event] = await errors();
    expect(event).toMatchObject({ source: 'api', count: 2 });
    expect(event!['context']).toMatchObject({ method: 'GET', status: 500 });
    expect(JSON.stringify(event)).not.toContain('segredo@acme.com');

    await request(ctx.app).post(`/ops/errors/${String(event!['id'])}/resolve`).set(ops).expect(204);
    expect(await errors()).toEqual([]);
    await fail();
    [event] = await errors();
    expect(event).toMatchObject({ count: 3, resolvedAt: null });
  });

  it('corpo invalido e 400 e nao entra no registro', async () => {
    const response = await request(ctx.app).post('/api/v1/auth/login').set('Content-Type', 'application/json').send('{"email":');

    expect(response.status).toBe(400);
    expect(await errors()).toEqual([]);
  });

  it('recebe o erro do editor, agrupa, limpa o caminho e recusa campos a mais', async () => {
    await request(ctx.app).post('/api/v1/client-errors').send(report({ path: '/app/?invite=segredo' })).expect(204);
    await request(ctx.app).post('/api/v1/client-errors').send(report({ release: '1.2.3' })).expect(204);
    await request(ctx.app).post('/api/v1/client-errors').send(report({ drawing: { entities: [] } })).expect(422);

    const [event] = await errors();
    expect(event).toMatchObject({ source: 'web', name: 'TypeError', count: 2 });
    expect(JSON.stringify(event)).not.toContain('segredo');
  });

  it('metricas e operacao exigem a chave e nao guardam ids nos rotulos', async () => {
    await request(ctx.app).get('/metrics').expect(401);
    await request(ctx.app).get('/ops/errors').set('Authorization', 'Bearer errada').expect(401);
    const token = await registerAndLogin(ctx.app, 'Acme', 'admin@acme.com');
    const projectId = await createProject(ctx.app, token, 'Obra');
    await request(ctx.app).get(`/api/v1/projects/${projectId}`).set('Authorization', `Bearer ${token}`).expect(200);
    await request(ctx.app).get('/api/v1/nada-disso').set('Authorization', `Bearer ${token}`).expect(404);
    // Antes da primeira cópia não há valor de backup, e a coleta funciona.
    const empty = (await request(ctx.app).get('/metrics').set(ops).expect(200)).text;
    expect(empty).not.toMatch(/^cadweb_backup_last_[a-z_]+ /m);
    await ctx.db.insert(backupRuns).values({ status: 'success', file: 'a.dump', sizeBytes: 2048, durationSeconds: 1, verified: true });

    const text = (await request(ctx.app).get('/metrics').set(ops).expect(200)).text;

    expect(text).toContain('route="/api/v1/projects/:id"');
    expect(text).not.toContain(projectId);
    expect(text).not.toContain('nada-disso');
    expect(text).toContain('cadweb_db_up 1');
    expect(text).toContain('cadweb_realtime_sessions 0');
    expect(text).toContain('cadweb_backup_last_size_bytes 2048');
    expect(text).toContain('cadweb_backup_last_run_success 1');
    const backups = await request(ctx.app).get('/ops/backups').set(ops).expect(200);
    expect(backups.body.backups).toHaveLength(1);
  });

  it('guarda no maximo os erros distintos configurados, saindo os mais antigos', async () => {
    const tracker = createErrorTracker({ db: ctx.db, maxEvents: 2 });
    for (const message of ['primeiro', 'segundo', 'terceiro']) {
      await tracker.capture({ source: 'api', error: new Error(message) });
    }

    const stored = await listErrorEvents(ctx.db, { includeResolved: true, limit: 10 });
    expect(stored.map((event) => event.message)).toEqual(['terceiro', 'segundo']);
  });
});

describe('sem chave de operacao', () => {
  it('as rotas de operacao nao existem, e a origem recusada pelo CORS e 403', async () => {
    const ctx = await makeTestApp({ corsOrigins: ['https://app.test'] });

    await request(ctx.app).get('/metrics').expect(404);
    await request(ctx.app).get('/ops/errors').expect(404);
    await request(ctx.app).get('/health').set('Origin', 'https://outro.test').expect(403);
    await ctx.close();
  });
});

describe('avisos a quem hospeda', () => {
  const run = (status: string, at: number) => ({
    id: 'x', finishedAt: new Date(at), status, file: null, sizeBytes: null, durationSeconds: null, verified: false, message: 'disco cheio',
  });

  it('aponta backup que falhou, atrasado ou nunca feito', () => {
    const now = Date.now();

    expect(backupProblem(run('success', now), run('success', now), now, now)).toBeNull();
    expect(backupProblem(run('failed', now), run('success', now), now, now)).toContain('disco cheio');
    expect(backupProblem(run('success', now - BACKUP_STALE_MS - 1), run('success', now - BACKUP_STALE_MS - 1), now, now)).toContain('ultimo backup');
    expect(backupProblem(undefined, null, now, now)).toBeNull();
    expect(backupProblem(undefined, null, now + BACKUP_STALE_MS + 1, now)).toContain('Nenhum');
  });

  it('manda no maximo um aviso de erro por intervalo e um de backup por dia', async () => {
    const mailer = createMemoryMailer();
    let now = 0;
    const alerter = createAlerter({ mailer, to: 'ops@empresa.com', now: () => now, errorIntervalMs: 1000 });
    const event = { id: 'e', fingerprint: 'f', source: 'api', name: 'Error', message: '<falha>', stack: '', context: {}, count: 1, firstSeen: new Date(), lastSeen: new Date(), resolvedAt: null };

    alerter.newError(event);
    alerter.newError(event);
    now = 2000;
    alerter.newError(event);
    alerter.backup('parado');
    alerter.backup('parado');
    await Promise.resolve();

    expect(mailer.sent.map((mail) => mail.subject)).toEqual([
      'NexoCAD: erro novo (api)',
      'NexoCAD: erro novo (api)',
      'NexoCAD: backup com problema',
    ]);
    expect(mailer.sent[1]!.text).toContain('Outros 1');
    expect(mailer.sent[0]!.html).toContain('&lt;falha&gt;');
  });
});

describe('erros que passam pelo log', () => {
  it('registra o que o codigo anota, sem repetir o erro 500 nem anotar a saude', async () => {
    const captured: string[] = [];
    const lines: string[] = [];
    const logger = pino(
      { hooks: errorCaptureHooks((error) => captured.push((error as Error).message)) },
      { write: (line: string) => lines.push(line) },
    );
    const ctx = await makeTestApp({ logger });
    const token = await registerAndLogin(ctx.app, 'Acme', 'log@acme.com');
    await ctx.db.execute(sql`drop table projects cascade`);
    await request(ctx.app).get('/api/v1/projects').set('Authorization', `Bearer ${token}`).expect(500);
    await request(ctx.app).get('/health').expect(200);
    logger.error({ err: new Error('falha ao gravar') }, 'tempo real');
    logger.warn({ err: new Error('so um aviso') }, 'aviso');

    expect(captured).toEqual(['falha ao gravar']);
    expect(lines.filter((line) => line.includes('/health'))).toEqual([]);
    await ctx.close();
  });
});
