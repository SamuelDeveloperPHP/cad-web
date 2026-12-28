import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import type { Logger } from 'pino';
import { Redis } from 'ioredis';

/**
 * Barramento entre instancias da API para o tempo real (Redis). Cada desenho aberto tem UMA instancia dona: ela guarda
 * o documento ao vivo, a presenca e os bloqueios e decide cada operacao (a ordem das operacoes de um desenho continua
 * sendo a de um unico processo). As demais instancias mantem os sockets das pessoas ligadas a elas e repassam as
 * mensagens ao dono por aqui; o dono devolve o que cada socket deve receber.
 *
 * - Posse: chave `own:<desenho>` = id da instancia, com validade renovada enquanto a sala existe. Quem chega primeiro
 *   fica com a posse; uma posse de instancia que deixou de dar sinal de vida (`alive:<instancia>`) pode ser tomada.
 * - Mensagens: canal `inst:<instancia>` (uma caixa de entrada por instancia) e `all` (avisos para todas). O Redis
 *   entrega na ordem de publicacao, entao as mensagens de um socket chegam ao dono na ordem em que foram enviadas.
 * - Falha: o Redis fora do ar nao deixa ninguem assumir uma sala sem poder confirmar a posse; sem renovar a posse
 *   por mais de 60 % da validade, a instancia abre mao das suas salas (as pessoas reconectam e uma instancia
 *   saudavel assume, lendo o desenho do banco).
 *
 * Nao conhece o desenho nem o protocolo do cliente: so move mensagens e posses. Os efeitos ficam por conta de
 * `ClusterHandlers` (implementados por `createRealtime`).
 */

/** O que uma instancia faz quando o barramento entrega algo. */
export interface ClusterHandlers {
  /** Dono: chegou uma mensagem de um cliente ligado a outra instancia (`home`). */
  frame(input: { home: string; sessionId: string; raw: string; ip?: string; userAgent?: string }): void;
  /** Dono: o cliente de outra instancia saiu. */
  gone(home: string, sessionId: string): void;
  /** Origem: o dono mandou mensagens para sockets desta instancia. */
  deliver(items: ReadonlyArray<ClusterOutItem>): void;
  /** Origem: o dono mandou fechar um socket desta instancia. */
  close(sessionId: string, code: number, reason: string): void;
  /**
   * A assinatura do Redis caiu e voltou: mensagens entre instancias podem ter se perdido, entao toda sessao que
   * atravessa instancias e' encerrada para reconectar e receber um retrato novo.
   */
  busReset(): void;
  /** Uma instancia saiu do ar (aviso de encerramento ou chave de vida vencida). */
  instanceGone(instanceId: string): void;
  /** Dono: pedido das rotas REST de outra instancia. */
  call(method: ClusterMethod, args: Record<string, unknown>): Promise<void>;
  /** Todas: disciplinas ou membros de um projeto mudaram. */
  refreshProject(tenantId: string, projectId: string): void;
  /** Desenhos cuja posse esta nesta instancia (para renovar). */
  ownedDrawings(): string[];
  /** A posse deste desenho foi perdida (outra instancia assumiu ou nao deu para confirmar). */
  lostOwnership(drawingId: string): void;
  /** Instancias com as quais esta mantem sessoes (donos das sessoes repassadas e origens das sessoes remotas). */
  peerInstances(): string[];
}

/** Mensagem do dono para sockets de uma instancia de origem. */
export interface ClusterOutItem {
  /** Sessoes que recebem `p`. */
  s: string[];
  /** Mensagem ja serializada. */
  p: string;
  /** Descartavel (cursor): a origem pode jogar fora se o socket estiver atrasado. */
  d?: 1;
}

export type ClusterMethod = 'notify' | 'flush' | 'reset' | 'drop';

type BusMessage =
  | { k: 'frame'; home: string; s: string; raw: string; ip?: string; ua?: string }
  | { k: 'gone'; home: string; s: string }
  | { k: 'out'; items: ClusterOutItem[] }
  | { k: 'close'; s: string; code: number; reason: string }
  | { k: 'rpc'; id: string; from: string; m: ClusterMethod; a: Record<string, unknown> }
  | { k: 'rpc-reply'; id: string; ok: boolean; err?: string }
  | { k: 'instance-gone'; id: string }
  | { k: 'refresh-project'; from: string; tenantId: string; projectId: string };

export interface ClusterOptions {
  /** Endereco do Redis (`redis://host:porta/0`). */
  redisUrl: string;
  /** Nome desta instancia; padrao: maquina-processo-sufixo. */
  instanceId?: string;
  /** Prefixo das chaves e canais (isola ambientes e testes que dividem o mesmo Redis). */
  keyPrefix?: string;
  /** Validade da posse de um desenho, renovada a cada batida. */
  ownershipTtlMs?: number;
  /** Intervalo da batida (sinal de vida, renovacao das posses e conferencia das outras instancias). */
  livenessMs?: number;
  /** Espera maxima pela resposta de um pedido a outra instancia. */
  rpcTimeoutMs?: number;
  logger?: Logger;
}

// Se a chave existe e e de outra instancia viva, devolve o dono; sem dono (ou dono sem sinal de vida) toma a posse.
const CLAIM_SCRIPT = `
local current = redis.call('GET', KEYS[1])
if not current then
  redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
  return ARGV[1]
end
if current == ARGV[1] then
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
  return current
end
if redis.call('EXISTS', ARGV[3] .. current) == 0 then
  redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
  return ARGV[1]
end
return current
`;
const RENEW_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
return 0
`;
const RELEASE_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

// Quanto um pedido espera a primeira conexao com o Redis antes de tratar como indisponivel.
const START_WAIT_MS = 1_500;

type ScriptedRedis = Redis & {
  rtClaim(key: string, instance: string, ttl: number, alivePrefix: string): Promise<string>;
  rtRenew(key: string, instance: string, ttl: number): Promise<number>;
  rtRelease(key: string, instance: string): Promise<number>;
};

interface PendingCall {
  resolve(): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

export class RealtimeCluster {
  readonly instanceId: string;
  private readonly prefix: string;
  private readonly ttl: number;
  private readonly livenessMs: number;
  private readonly rpcTimeoutMs: number;
  private readonly logger: Logger | undefined;
  private readonly commands: ScriptedRedis;
  private readonly subscriber: Redis;
  private handlers: ClusterHandlers | undefined;
  private started: Promise<void> | undefined;
  private timer: NodeJS.Timeout | undefined;
  private ticking = false;
  private stopped = false;
  private lastErrorLog = 0;
  private connected = false;
  private failedAt = 0;
  private subscribed = false;
  private interrupted = false;
  private lastRenewOk = Date.now();
  private readonly pending = new Map<string, PendingCall>();
  private readonly outQueues = new Map<string, ClusterOutItem[]>();

  constructor(private readonly options: ClusterOptions) {
    this.instanceId = options.instanceId ?? `${hostname()}-${process.pid}-${randomUUID().slice(0, 8)}`;
    this.prefix = options.keyPrefix ?? 'cadweb:rt:';
    this.ttl = options.ownershipTtlMs ?? 15_000;
    this.livenessMs = options.livenessMs ?? 2_000;
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? 10_000;
    this.logger = options.logger;

    const connect = (): Redis =>
      new Redis(options.redisUrl, {
        // Comando que nao responde falha logo (a conexao cai e reconecta sozinha), em vez de segurar o tempo real.
        maxRetriesPerRequest: 2,
        commandTimeout: 5_000,
        retryStrategy: (attempt) => Math.min(attempt * 200, 2_000),
      });
    const commands = connect() as ScriptedRedis;
    commands.defineCommand('rtClaim', { numberOfKeys: 1, lua: CLAIM_SCRIPT });
    commands.defineCommand('rtRenew', { numberOfKeys: 1, lua: RENEW_SCRIPT });
    commands.defineCommand('rtRelease', { numberOfKeys: 1, lua: RELEASE_SCRIPT });
    this.commands = commands;
    // Assinante e' uma conexao a parte (no Redis, quem assina nao envia outros comandos).
    this.subscriber = connect();
    for (const connection of [this.commands, this.subscriber]) {
      connection.on('error', (error: Error) => {
        // Cada tentativa de reconexao falha com o mesmo erro: avisa uma vez por meio minuto.
        if (Date.now() - this.lastErrorLog > 30_000) {
          this.lastErrorLog = Date.now();
          this.logger?.warn({ err: error }, 'erro na conexao com o Redis do tempo real');
        }
      });
    }
  }

  /** Liga os efeitos do barramento; chamar antes de `start`. */
  bind(handlers: ClusterHandlers): void {
    this.handlers = handlers;
  }

  private key(kind: 'own' | 'alive', id: string): string {
    return `${this.prefix}${kind}:${id}`;
  }

  private channel(instanceId: string): string {
    return `${this.prefix}inst:${instanceId}`;
  }

  private get allChannel(): string {
    return `${this.prefix}all`;
  }

  /** Conecta, assina os canais e comeca as batidas. Pode ser chamado varias vezes. */
  start(): Promise<void> {
    this.started ??= (async () => {
      this.subscriber.on('message', (_channel: string, text: string) => this.receive(text));
      // Queda e volta da assinatura: o que foi publicado nesse intervalo nao chega (o Redis nao guarda).
      this.subscriber.on('close', () => {
        if (this.subscribed && !this.stopped) {
          this.interrupted = true;
        }
      });
      this.subscriber.on('ready', () => {
        if (this.interrupted && !this.stopped) {
          this.interrupted = false;
          this.logger?.warn('assinatura do Redis restabelecida: as sessoes entre instancias vao reconectar');
          this.handlers?.busReset();
        }
      });
      await this.subscriber.subscribe(this.channel(this.instanceId), this.allChannel);
      this.subscribed = true;
      await this.beat();
      this.timer = setInterval(() => void this.tick(), this.livenessMs);
      this.timer.unref();
      this.connected = true;
      this.failedAt = 0;
    })().catch((error: unknown) => {
      // Redis fora do ar na partida: a proxima chamada tenta de novo, em vez de ficar presa neste erro.
      this.started = undefined;
      this.failedAt = Date.now();
      this.subscriber.removeAllListeners('message');
      this.subscriber.removeAllListeners('close');
      this.subscriber.removeAllListeners('ready');
      throw error;
    });
    return this.started;
  }

  /** Sinal de vida: vale tres batidas, para uma batida atrasada nao derrubar a instancia. */
  private beat(): Promise<unknown> {
    return this.commands.set(this.key('alive', this.instanceId), '1', 'PX', this.livenessMs * 3);
  }

  private async tick(): Promise<void> {
    if (this.ticking || this.stopped || !this.handlers) {
      return;
    }
    this.ticking = true;
    try {
      await this.beat();
      await this.renewOwnerships();
      await this.checkPeers();
    } catch (error) {
      this.logger?.warn({ err: error }, 'falha na batida do tempo real entre instancias');
      // Sem falar com o Redis, a posse so e' certa ate' a validade: passando de 60 %, abre mao.
      if (Date.now() - this.lastRenewOk > this.ttl * 0.6) {
        this.lastRenewOk = Date.now();
        for (const drawingId of this.handlers.ownedDrawings()) {
          this.handlers.lostOwnership(drawingId);
        }
      }
    } finally {
      this.ticking = false;
    }
  }

  private async renewOwnerships(): Promise<void> {
    const handlers = this.handlers!;
    const owned = handlers.ownedDrawings();
    if (owned.length > 0) {
      const results = await Promise.all(owned.map((drawingId) => this.commands.rtRenew(this.key('own', drawingId), this.instanceId, this.ttl)));
      results.forEach((result, index) => {
        if (result === 0) {
          handlers.lostOwnership(owned[index]!);
        }
      });
    }
    this.lastRenewOk = Date.now();
  }

  private async checkPeers(): Promise<void> {
    const handlers = this.handlers!;
    const peers = handlers.peerInstances().filter((id) => id !== this.instanceId);
    if (peers.length === 0) {
      return;
    }
    const alive = await Promise.all(peers.map((id) => this.commands.exists(this.key('alive', id))));
    alive.forEach((exists, index) => {
      if (exists === 0) {
        handlers.instanceGone(peers[index]!);
      }
    });
  }

  // ---------------------------------------------------------------- posse

  /**
   * Garante o Redis antes de um comando. Na primeira partida espera a conexao; depois de uma falha, ou com a conexao
   * caida, falha na hora (e tenta reconectar ao fundo) em vez de segurar cada pedido pelo tempo limite.
   */
  private async ensureReady(): Promise<void> {
    if (this.connected) {
      if (this.commands.status !== 'ready') {
        throw new Error('Redis indisponivel');
      }
      return;
    }
    if (this.failedAt === 0) {
      // Partida em andamento: espera um tempo razoavel e, passando disso, trata como indisponivel (a partida segue).
      let timer: NodeJS.Timeout | undefined;
      const limit = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Redis indisponivel')), START_WAIT_MS);
      });
      try {
        await Promise.race([this.start(), limit]);
      } finally {
        clearTimeout(timer);
      }
      return;
    }
    if (!this.started) {
      this.start().catch(() => undefined);
    }
    throw new Error('Redis indisponivel');
  }

  /** Fica com a posse do desenho (se estiver livre ou o dono sumiu) e devolve quem e' o dono. */
  async claim(drawingId: string): Promise<string> {
    await this.ensureReady();
    return this.commands.rtClaim(this.key('own', drawingId), this.instanceId, this.ttl, `${this.prefix}alive:`);
  }

  /** O dono vivo do desenho, ou null se ninguem o tem aberto. */
  async ownerOf(drawingId: string): Promise<string | null> {
    await this.ensureReady();
    const owner = await this.commands.get(this.key('own', drawingId));
    if (owner === null) {
      return null;
    }
    if (owner === this.instanceId) {
      return owner;
    }
    return (await this.commands.exists(this.key('alive', owner))) === 1 ? owner : null;
  }

  /** Esta instancia ainda e' a dona? (conferido antes de gravar no banco, contra um dono antigo atrasado) */
  async isOwner(drawingId: string): Promise<boolean> {
    await this.ensureReady();
    return (await this.commands.get(this.key('own', drawingId))) === this.instanceId;
  }

  /** Abre mao da posse (a sala esvaziou). */
  async release(drawingId: string): Promise<void> {
    await this.ensureReady();
    await this.commands.rtRelease(this.key('own', drawingId), this.instanceId);
  }

  // ------------------------------------------------------------- mensagens

  private async publish(channel: string, message: BusMessage): Promise<number> {
    return this.commands.publish(channel, JSON.stringify(message));
  }

  private fire(channel: string, message: BusMessage): void {
    if (this.stopped) {
      return;
    }
    this.publish(channel, message).catch((error: unknown) => this.logger?.warn({ err: error, kind: message.k }, 'falha ao publicar no Redis'));
  }

  /** Origem -> dono: mensagem de um socket local. `meta` so vai na primeira. */
  sendFrame(owner: string, sessionId: string, raw: string, meta?: { ip: string | undefined; userAgent: string | undefined }): void {
    this.flushOut(owner);
    this.fire(this.channel(owner), {
      k: 'frame',
      home: this.instanceId,
      s: sessionId,
      raw,
      ...(meta?.ip !== undefined ? { ip: meta.ip } : {}),
      ...(meta?.userAgent !== undefined ? { ua: meta.userAgent } : {}),
    });
  }

  /** Origem -> dono: o socket fechou. */
  sendGone(owner: string, sessionId: string): void {
    this.fire(this.channel(owner), { k: 'gone', home: this.instanceId, s: sessionId });
  }

  /** Dono -> origem: o que os sockets `sessionIds` recebem. Agrupa o que sai no mesmo instante, numa publicacao so. */
  sendOut(home: string, sessionIds: string[], payload: string, droppable: boolean): void {
    let queue = this.outQueues.get(home);
    if (!queue) {
      queue = [];
      this.outQueues.set(home, queue);
      queueMicrotask(() => this.flushOut(home));
    }
    queue.push({ s: sessionIds, p: payload, ...(droppable ? { d: 1 as const } : {}) });
  }

  private flushOut(home: string): void {
    const queue = this.outQueues.get(home);
    if (!queue) {
      return;
    }
    this.outQueues.delete(home);
    this.fire(this.channel(home), { k: 'out', items: queue });
  }

  /** Dono -> origem: fecha o socket (depois de entregar o que estava na fila). */
  sendClose(home: string, sessionId: string, code: number, reason: string): void {
    this.flushOut(home);
    this.fire(this.channel(home), { k: 'close', s: sessionId, code, reason });
  }

  /** Avisa as demais instancias que disciplinas ou membros do projeto mudaram. */
  broadcastRefresh(tenantId: string, projectId: string): void {
    this.fire(this.allChannel, { k: 'refresh-project', from: this.instanceId, tenantId, projectId });
  }

  /** Pede ao dono que execute `method` e espera o fim; falha se o dono nao responder. */
  async call(owner: string, method: ClusterMethod, args: Record<string, unknown>): Promise<void> {
    await this.ensureReady();
    const id = randomUUID();
    const reply = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`A instancia ${owner} nao respondeu a tempo.`));
      }, this.rpcTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
    });
    reply.catch(() => undefined);
    let receivers = 0;
    try {
      receivers = await this.publish(this.channel(owner), { k: 'rpc', id, from: this.instanceId, m: method, a: args });
    } catch (error) {
      this.settle(id, false, error instanceof Error ? error.message : 'falha ao publicar');
      return reply;
    }
    if (receivers === 0) {
      this.settle(id, false, `A instancia ${owner} nao esta ouvindo.`);
    }
    return reply;
  }

  private settle(id: string, ok: boolean, err?: string): void {
    const pending = this.pending.get(id);
    if (!pending) {
      return;
    }
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (ok) {
      pending.resolve();
    } else {
      pending.reject(new Error(err ?? 'falha na chamada entre instancias'));
    }
  }

  private receive(text: string): void {
    const handlers = this.handlers;
    if (!handlers || this.stopped) {
      return;
    }
    let message: BusMessage;
    try {
      message = JSON.parse(text) as BusMessage;
    } catch {
      this.logger?.warn('mensagem invalida no barramento do tempo real');
      return;
    }
    try {
      switch (message.k) {
        case 'frame':
          handlers.frame({
            home: message.home,
            sessionId: message.s,
            raw: message.raw,
            ...(message.ip !== undefined ? { ip: message.ip } : {}),
            ...(message.ua !== undefined ? { userAgent: message.ua } : {}),
          });
          break;
        case 'gone':
          handlers.gone(message.home, message.s);
          break;
        case 'out':
          handlers.deliver(message.items);
          break;
        case 'close':
          handlers.close(message.s, message.code, message.reason);
          break;
        case 'rpc':
          void this.serve(message);
          break;
        case 'rpc-reply':
          this.settle(message.id, message.ok, message.err);
          break;
        case 'instance-gone':
          if (message.id !== this.instanceId) {
            handlers.instanceGone(message.id);
          }
          break;
        case 'refresh-project':
          if (message.from !== this.instanceId) {
            handlers.refreshProject(message.tenantId, message.projectId);
          }
          break;
      }
    } catch (error) {
      this.logger?.error({ err: error, kind: message.k }, 'erro ao tratar mensagem do barramento');
    }
  }

  private async serve(message: Extract<BusMessage, { k: 'rpc' }>): Promise<void> {
    let ok = true;
    let err: string | undefined;
    try {
      await this.handlers!.call(message.m, message.a);
    } catch (error) {
      ok = false;
      err = error instanceof Error ? error.message : 'falha';
      this.logger?.warn({ err: error, method: message.m }, 'falha ao atender pedido de outra instancia');
    }
    this.fire(this.channel(message.from), { k: 'rpc-reply', id: message.id, ok, ...(err !== undefined ? { err } : {}) });
  }

  /** O Redis responde? (usado pela prontidao do servico) */
  async ping(): Promise<boolean> {
    try {
      return (await this.commands.ping()) === 'PONG';
    } catch {
      return false;
    }
  }

  /**
   * Simula a queda do processo (testes): para as batidas e corta as conexoes sem avisar ninguem e sem apagar nada.
   * As demais instancias so percebem quando o sinal de vida expira.
   */
  abandon(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
    }
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Instancia caiu.'));
      this.pending.delete(id);
    }
    this.outQueues.clear();
    this.subscriber.disconnect();
    this.commands.disconnect();
  }

  /**
   * Encerramento ordenado: avisa as demais instancias (elas largam o que dependia desta), apaga o sinal de vida e
   * fecha as conexoes. As posses devem ter sido liberadas antes (`release`) depois de gravar as salas.
   */
  async stop(): Promise<void> {
    if (this.stopped) {
      return;
    }
    // O que ja estava na fila de saida segue antes de fechar.
    for (const home of [...this.outQueues.keys()]) {
      this.flushOut(home);
    }
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
    }
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Instancia encerrando.'));
      this.pending.delete(id);
    }
    try {
      if (this.started) {
        await this.publish(this.allChannel, { k: 'instance-gone', id: this.instanceId });
        await this.commands.del(this.key('alive', this.instanceId));
      }
    } catch (error) {
      this.logger?.warn({ err: error }, 'falha ao avisar o encerramento no Redis');
    }
    this.subscriber.disconnect();
    this.commands.disconnect();
  }
}

/** Cria o barramento entre instancias. */
export function createRealtimeCluster(options: ClusterOptions): RealtimeCluster {
  return new RealtimeCluster(options);
}
