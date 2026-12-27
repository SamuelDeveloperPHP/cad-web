import request from 'supertest';
import { WebSocket } from 'ws';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeTestApp, type TestApp } from '../../test/makeTestApp.js';
import { addUserAndLogin, createProject, registerAndLogin } from '../../test/helpers.js';
import type { ServerMessage } from './protocol.js';

/** Cliente de teste: guarda as mensagens e deixa esperar por uma delas. */
class Client {
  readonly messages: ServerMessage[] = [];
  closeCode: number | null = null;
  private waiters: Array<() => void> = [];

  private constructor(readonly ws: WebSocket) {
    ws.on('message', (raw) => {
      this.messages.push(JSON.parse(raw.toString()) as ServerMessage);
      this.wake();
    });
    ws.on('close', (code) => {
      this.closeCode = code;
      this.wake();
    });
  }

  static async open(url: string, origin?: string): Promise<Client> {
    const ws = new WebSocket(url, origin ? { origin } : undefined);
    const client = new Client(ws);
    await new Promise<void>((resolve) => {
      ws.once('open', () => resolve());
      ws.once('error', () => resolve());
      ws.once('unexpected-response', () => resolve());
    });
    return client;
  }

  send(message: unknown): void {
    this.ws.send(JSON.stringify(message));
  }

  private wake(): void {
    const waiters = this.waiters;
    this.waiters = [];
    waiters.forEach((resolve) => resolve());
  }

  /** Espera por uma mensagem do tipo (ainda nao consumida), com limite de tempo. */
  async next<T extends ServerMessage['t']>(
    type: T,
    predicate: (message: Extract<ServerMessage, { t: T }>) => boolean = () => true,
  ): Promise<Extract<ServerMessage, { t: T }>> {
    const deadline = Date.now() + 3000;
    for (;;) {
      const index = this.messages.findIndex(
        (message) => message.t === type && predicate(message as Extract<ServerMessage, { t: T }>),
      );
      if (index >= 0) {
        return this.messages.splice(index, 1)[0] as Extract<ServerMessage, { t: T }>;
      }
      if (Date.now() > deadline) {
        throw new Error(`Mensagem ${type} nao chegou; recebidas: ${JSON.stringify(this.messages)}`);
      }
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
  }

  async closed(): Promise<number> {
    const deadline = Date.now() + 3000;
    while (this.closeCode === null) {
      if (Date.now() > deadline) {
        throw new Error('Socket nao fechou');
      }
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
    return this.closeCode;
  }

  /** Garante que nenhuma mensagem do tipo chega nos proximos instantes. */
  async expectNone(type: ServerMessage['t'], waitMs = 150): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    expect(this.messages.filter((message) => message.t === type)).toEqual([]);
  }

  close(): void {
    this.ws.close();
  }
}

async function createDrawing(app: TestApp['app'], token: string, projectId: string, name = 'Planta'): Promise<string> {
  const res = await request(app)
    .post(`/api/v1/projects/${projectId}/drawings`)
    .set('Authorization', `Bearer ${token}`)
    .send({ name, document: { schemaVersion: '1.0.0', entities: [] } });
  return res.body.drawing.id as string;
}

describe('colaboracao em tempo real (WebSocket)', () => {
  let ctx: TestApp;
  let wsUrl: string;
  let admin: string;
  let projectId: string;
  let drawingId: string;
  const open: Client[] = [];

  const connect = async (token: string, drawing = drawingId, origin?: string): Promise<Client> => {
    const client = await Client.open(wsUrl, origin);
    open.push(client);
    client.send({ t: 'join', token, drawingId: drawing });
    return client;
  };

  beforeEach(async () => {
    ctx = await makeTestApp();
    wsUrl = (await ctx.listen()).wsUrl;
    admin = await registerAndLogin(ctx.app, 'Acme', 'admin@acme.com');
    projectId = await createProject(ctx.app, admin, 'Projeto');
    drawingId = await createDrawing(ctx.app, admin, projectId);
  });

  afterEach(async () => {
    open.splice(0).forEach((client) => client.close());
    await ctx.close();
  });

  it('entra na sala e recebe welcome; os demais veem quem chegou e quem saiu', async () => {
    const editor = await addUserAndLogin(ctx.app, admin, 'ed@acme.com', 'member');
    const a = await connect(admin);
    const welcomeA = await a.next('welcome');
    expect(welcomeA.you).toMatchObject({ email: 'admin@acme.com', canEdit: true });
    expect(welcomeA.peers).toEqual([]);

    const b = await connect(editor.token);
    const welcomeB = await b.next('welcome');
    expect(welcomeB.peers.map((peer) => peer.email)).toEqual(['admin@acme.com']);
    expect(welcomeB.you.color).not.toBe(welcomeA.you.color);

    const joined = await a.next('peer-joined');
    expect(joined.peer.email).toBe('ed@acme.com');

    b.close();
    const left = await a.next('peer-left');
    expect(left.sessionId).toBe(welcomeB.you.sessionId);
    expect(ctx.realtime.stats().sessions).toBe(1);
  });

  it('rejeita token invalido, mensagem que nao e join e JSON quebrado', async () => {
    const bad = await connect('token-falso');
    expect(await bad.closed()).toBe(4401);

    const noJoin = await Client.open(wsUrl);
    open.push(noJoin);
    noJoin.send({ t: 'ping' });
    expect(await noJoin.closed()).toBe(4400);

    const broken = await Client.open(wsUrl);
    open.push(broken);
    broken.ws.send('isto nao e json');
    expect(await broken.closed()).toBe(4400);
  });

  it('nao deixa entrar em desenho de outra empresa nem inexistente', async () => {
    const other = await registerAndLogin(ctx.app, 'Outra', 'x@outra.com');
    const foreign = await connect(other, drawingId);
    expect(await foreign.closed()).toBe(4404);

    const missing = await connect(admin, '00000000-0000-4000-8000-000000000000');
    expect(await missing.closed()).toBe(4404);
  });

  it('fecha quem nao envia join a tempo', async () => {
    const quick = await makeTestApp({ realtime: { joinTimeoutMs: 120 } });
    try {
      const { wsUrl: url } = await quick.listen();
      const idle = await Client.open(url);
      open.push(idle);
      expect(await idle.closed()).toBe(4401);
    } finally {
      await quick.close();
    }
  });

  it('respeita o limite de sessoes por usuario', async () => {
    const limited = await makeTestApp({ realtime: { maxSessionsPerUser: 2 } });
    try {
      const { wsUrl: url } = await limited.listen();
      const token = await registerAndLogin(limited.app, 'Acme', 'a@acme.com');
      const project = await createProject(limited.app, token, 'P');
      const drawing = await createDrawing(limited.app, token, project);
      const clients: Client[] = [];
      for (let i = 0; i < 3; i += 1) {
        const client = await Client.open(url);
        open.push(client);
        client.send({ t: 'join', token, drawingId: drawing });
        clients.push(client);
        if (i < 2) {
          await client.next('welcome');
        }
      }
      expect(await clients[2]!.closed()).toBe(4429);
    } finally {
      await limited.close();
    }
  });

  it('confere a origem quando ha lista de origens permitidas', async () => {
    const strict = await makeTestApp({ realtime: { allowedOrigins: ['https://cad.exemplo.com'] } });
    try {
      const { wsUrl: url } = await strict.listen();
      const status = await new Promise<number>((resolve) => {
        const raw = new WebSocket(url, { origin: 'https://evil.example' });
        raw.on('unexpected-response', (_request, response) => {
          resolve(response.statusCode ?? 0);
          raw.terminate();
        });
        raw.on('error', () => undefined);
      });
      expect(status).toBe(403);

      const token = await registerAndLogin(strict.app, 'Acme', 'a@acme.com');
      const project = await createProject(strict.app, token, 'P');
      const drawing = await createDrawing(strict.app, token, project);
      const good = await Client.open(url, 'https://cad.exemplo.com');
      open.push(good);
      good.send({ t: 'join', token, drawingId: drawing });
      await good.next('welcome');
    } finally {
      await strict.close();
    }
  });

  it('difunde o cursor aos demais (nunca ao proprio) e o some ao sair do desenho', async () => {
    const editor = await addUserAndLogin(ctx.app, admin, 'ed@acme.com', 'member');
    const a = await connect(admin);
    const aWelcome = await a.next('welcome');
    const b = await connect(editor.token);
    await b.next('welcome');
    await a.next('peer-joined');

    a.send({ t: 'cursor', x: 12.5, y: -3, space: null });
    const seen = await b.next('cursor');
    expect(seen).toMatchObject({ sessionId: aWelcome.you.sessionId, x: 12.5, y: -3, space: null });
    await a.expectNone('cursor');

    a.send({ t: 'cursor-leave' });
    expect((await b.next('cursor-leave')).sessionId).toBe(aWelcome.you.sessionId);

    // Um participante que chega depois ja recebe o ultimo cursor conhecido.
    a.send({ t: 'cursor', x: 1, y: 2, space: 'layout-1' });
    await b.next('cursor');
    const c = await connect(admin);
    const cWelcome = await c.next('welcome');
    const peerA = cWelcome.peers.find((peer) => peer.sessionId === aWelcome.you.sessionId);
    expect(peerA?.cursor).toEqual({ x: 1, y: 2, space: 'layout-1' });
  });

  it('ignora cursores enviados em rajada (limite por conexao)', async () => {
    const editor = await addUserAndLogin(ctx.app, admin, 'ed@acme.com', 'member');
    const a = await connect(admin);
    await a.next('welcome');
    const b = await connect(editor.token);
    await b.next('welcome');
    await a.next('peer-joined');
    for (let i = 0; i < 50; i += 1) {
      a.send({ t: 'cursor', x: i, y: i, space: null });
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    const received = b.messages.filter((message) => message.t === 'cursor');
    expect(received.length).toBeGreaterThan(0);
    expect(received.length).toBeLessThan(50);
  });

  it('bloqueia entidades, nega a quem pede depois e libera ao desbloquear', async () => {
    const editor = await addUserAndLogin(ctx.app, admin, 'ed@acme.com', 'member');
    const a = await connect(admin);
    const aWelcome = await a.next('welcome');
    const b = await connect(editor.token);
    await b.next('welcome');
    await a.next('peer-joined');

    a.send({ t: 'lock', ids: ['e1', 'e2'], kind: 'selection', ref: 7 });
    const result = await a.next('lock-result');
    expect(result).toMatchObject({ ref: 7, granted: ['e1', 'e2'], denied: [] });
    const broadcastToB = await b.next('locks');
    expect(broadcastToB.locked.map((lock) => lock.id)).toEqual(['e1', 'e2']);
    expect(broadcastToB.locked[0]).toMatchObject({ sessionId: aWelcome.you.sessionId, kind: 'selection' });

    b.send({ t: 'lock', ids: ['e2', 'e3'], kind: 'selection' });
    const denied = await b.next('lock-result');
    expect(denied.granted).toEqual(['e3']);
    expect(denied.denied).toHaveLength(1);
    expect(denied.denied[0]).toMatchObject({ id: 'e2', owner: { userId: aWelcome.you.userId } });

    // Quem so tem o bloqueio de outra sessao nao consegue liberar.
    b.send({ t: 'unlock', ids: ['e1'] });
    expect((await b.next('unlock-result')).released).toEqual([]);

    a.send({ t: 'unlock', ids: ['e1'], ref: 9 });
    expect(await a.next('unlock-result')).toMatchObject({ ref: 9, released: ['e1'] });
    const freed = await b.next('locks', (message) => message.unlocked.includes('e1'));
    expect(freed.unlocked).toEqual(['e1']);

    b.send({ t: 'lock', ids: ['e1'], kind: 'manual' });
    expect((await b.next('lock-result')).granted).toEqual(['e1']);
  });

  it('novos participantes recebem os bloqueios existentes e a saida os libera', async () => {
    const editor = await addUserAndLogin(ctx.app, admin, 'ed@acme.com', 'member');
    const a = await connect(admin);
    await a.next('welcome');
    a.send({ t: 'lock', ids: ['e1', 'e2', 'e3'], kind: 'manual' });
    await a.next('lock-result');

    const b = await connect(editor.token);
    const welcome = await b.next('welcome');
    expect(welcome.locks.map((lock) => lock.id).sort()).toEqual(['e1', 'e2', 'e3']);

    a.close();
    const released = await b.next('locks', (message) => message.unlocked.length > 0);
    expect(released.unlocked.sort()).toEqual(['e1', 'e2', 'e3']);
  });

  it('visualizador participa da presenca mas nao bloqueia', async () => {
    const viewer = await addUserAndLogin(ctx.app, admin, 'ver@acme.com', 'member');
    await request(ctx.app)
      .put(`/api/v1/projects/${projectId}/members/${viewer.id}`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ role: 'viewer' });
    const a = await connect(admin);
    await a.next('welcome');
    a.send({ t: 'lock', ids: ['e1'], kind: 'manual' });
    await a.next('lock-result');
    await a.next('locks');

    const v = await connect(viewer.token);
    const welcome = await v.next('welcome');
    expect(welcome.you.canEdit).toBe(false);
    expect(welcome.locks.map((lock) => lock.id)).toEqual(['e1']);
    v.send({ t: 'lock', ids: ['e9'], kind: 'selection' });
    const result = await v.next('lock-result');
    expect(result).toMatchObject({ granted: [], reason: 'forbidden' });
    await a.expectNone('locks');
  });

  it('so quem tem permissao de manutencao libera bloqueios de outros', async () => {
    const editor = await addUserAndLogin(ctx.app, admin, 'ed@acme.com', 'member');
    const maintainer = await addUserAndLogin(ctx.app, admin, 'man@acme.com', 'member');
    await request(ctx.app)
      .put(`/api/v1/projects/${projectId}/members/${editor.id}`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ role: 'editor' });
    await request(ctx.app)
      .put(`/api/v1/projects/${projectId}/members/${maintainer.id}`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ role: 'maintainer' });

    const owner = await connect(editor.token);
    await owner.next('welcome');
    owner.send({ t: 'lock', ids: ['e1', 'e2'], kind: 'manual' });
    await owner.next('lock-result');

    const peer = await connect(admin);
    await peer.next('welcome');
    peer.send({ t: 'lock', ids: ['x'], kind: 'manual' });
    await peer.next('lock-result');
    // Admin e' dono implicito do projeto: pode forcar. O editor nao.
    const other = await connect(editor.token);
    await other.next('welcome');
    other.send({ t: 'unlock', ids: ['x'], force: true });
    expect((await other.next('unlock-result')).released).toEqual([]);

    const boss = await connect(maintainer.token);
    await boss.next('welcome');
    boss.send({ t: 'unlock', ids: ['e1'], force: true });
    expect((await boss.next('unlock-result')).released).toEqual(['e1']);
    const notice = await owner.next('locks', (message) => message.unlocked.includes('e1'));
    expect(notice.unlocked).toEqual(['e1']);
  });

  it('avisa a sala quando o desenho e salvo, tem commit ou checkout', async () => {
    const editor = await addUserAndLogin(ctx.app, admin, 'ed@acme.com', 'member');
    const otherDrawing = await createDrawing(ctx.app, admin, projectId, 'Outra planta');
    const watcher = await connect(editor.token);
    await watcher.next('welcome');
    const bystander = await connect(editor.token, otherDrawing);
    await bystander.next('welcome');

    const put = await request(ctx.app)
      .put(`/api/v1/drawings/${drawingId}`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ document: { schemaVersion: '1.0.0', entities: [{ id: 'z' }] } });
    expect(put.status).toBe(200);
    const saved = await watcher.next('drawing-updated');
    expect(saved).toMatchObject({ kind: 'saved', by: { email: 'admin@acme.com' } });
    expect(Date.parse(saved.at)).not.toBeNaN();

    const branches = await request(ctx.app)
      .get(`/api/v1/drawings/${drawingId}/branches`)
      .set('Authorization', `Bearer ${admin}`);
    const branchId = branches.body.branches[0].id as string;
    await request(ctx.app)
      .post(`/api/v1/drawings/${drawingId}/commits`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ branchId, message: 'primeiro' });
    expect((await watcher.next('drawing-updated')).kind).toBe('commit');

    const commits = await request(ctx.app)
      .get(`/api/v1/branches/${branchId}/commits`)
      .set('Authorization', `Bearer ${admin}`);
    await request(ctx.app)
      .post(`/api/v1/drawings/${drawingId}/checkout`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ commitId: commits.body.commits[0].id });
    expect((await watcher.next('drawing-updated')).kind).toBe('checkout');

    // Quem esta em outro desenho nao recebe nada.
    await bystander.expectNone('drawing-updated');
  });

  it('rebaixar o papel libera os bloqueios e remover o acesso encerra a sessao', async () => {
    const fast = await makeTestApp({ realtime: { heartbeatMs: 80 } });
    try {
      const { wsUrl: url } = await fast.listen();
      const adminToken = await registerAndLogin(fast.app, 'Acme', 'admin@acme.com');
      const editor = await addUserAndLogin(fast.app, adminToken, 'ed@acme.com', 'member');
      const project = await createProject(fast.app, adminToken, 'P');
      const drawing = await createDrawing(fast.app, adminToken, project);
      await request(fast.app)
        .put(`/api/v1/projects/${project}/members/${editor.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ role: 'editor' });

      const watcher = await Client.open(url);
      open.push(watcher);
      watcher.send({ t: 'join', token: adminToken, drawingId: drawing });
      await watcher.next('welcome');
      const ed = await Client.open(url);
      open.push(ed);
      ed.send({ t: 'join', token: editor.token, drawingId: drawing });
      const edWelcome = await ed.next('welcome');
      expect(edWelcome.you.canEdit).toBe(true);
      ed.send({ t: 'lock', ids: ['e1'], kind: 'manual' });
      await ed.next('lock-result');
      await watcher.next('locks');

      await request(fast.app)
        .put(`/api/v1/projects/${project}/members/${editor.id}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ role: 'viewer' });
      const updated = await watcher.next('peer-updated');
      expect(updated).toMatchObject({ sessionId: edWelcome.you.sessionId, canEdit: false });
      const freed = await watcher.next('locks', (message) => message.unlocked.includes('e1'));
      expect(freed.unlocked).toEqual(['e1']);

      await request(fast.app)
        .patch(`/api/v1/projects/${project}`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ access: 'restricted' });
      await request(fast.app)
        .delete(`/api/v1/projects/${project}/members/${editor.id}`)
        .set('Authorization', `Bearer ${adminToken}`);
      expect(await ed.closed()).toBe(4404);
      await watcher.next('peer-left');
    } finally {
      await fast.close();
    }
  });

  it('valida as mensagens depois do join sem derrubar a sessao', async () => {
    const a = await connect(admin);
    await a.next('welcome');
    a.send({ t: 'lock', ids: [], kind: 'manual' });
    expect((await a.next('error')).code).toBe('invalid-message');
    a.send({ t: 'lock', ids: ['e1'], kind: 'inventado' });
    expect((await a.next('error')).code).toBe('invalid-message');
    a.send({ t: 'cursor', x: 'a', y: 1, space: null });
    expect((await a.next('error')).code).toBe('invalid-message');
    a.send({ t: 'join', token: admin, drawingId });
    expect((await a.next('error')).code).toBe('already-joined');
    a.send({ t: 'ping' });
    await a.next('pong');
  });
});
