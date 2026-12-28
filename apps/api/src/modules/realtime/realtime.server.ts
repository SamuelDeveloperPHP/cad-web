import { randomUUID } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import type { Logger } from 'pino';
import { WebSocketServer, WebSocket, type RawData } from 'ws';
import type { AppDatabase } from '../../db/client.js';
import { HttpError } from '../../errors.js';
import { findUserById } from '../../repositories/users.repo.js';
import { isSessionStillValid, resolveSession } from '../auth/session.js';
import { authorizeDrawing, type AuthUser } from '../rbac/access.js';
import { recordAudit } from '../audit/audit.service.js';
import { clientIp } from './clientIp.js';
import { applyJsonDocumentDelta, DeltaError, validateDeltaItems } from './jsonDelta.js';
import {
  describeLayerViolations,
  findDisciplineViolations,
  hasLayerRestrictions,
  NO_LAYER_RESTRICTIONS,
  restrictedEntityIds,
  type LayerRestrictions,
  type LayerViolation,
} from '../rbac/layerRules.js';
import { loadRestrictions } from '../disciplines/disciplines.service.js';
import { unavailable } from '../../errors.js';
import { LiveRooms, type LiveRoom } from './liveRooms.js';
import type { ClusterHandlers, ClusterMethod, ClusterOutItem, RealtimeCluster } from './cluster.js';
import { RemoteSocket } from './remoteSocket.js';
import {
  MAX_MESSAGE_BYTES,
  REALTIME_PATH,
  REALTIME_PROTOCOL_VERSION,
  SNAPSHOT_PART_CHARS,
  clientMessageSchema,
  toWireLock,
  toWirePeer,
  type ClientMessage,
  type DrawingUpdateKind,
  type NackReason,
  type ResetCause,
  type ServerMessage,
  type WireActor,
} from './protocol.js';
import { RoomRegistry } from './rooms.js';

/** Notificador usado pelas rotas REST para avisar quem esta com o desenho aberto. */
export interface RealtimeNotifier {
  notifyDrawingUpdated(input: {
    tenantId: string;
    drawingId: string;
    kind: DrawingUpdateKind;
    by: { userId: string; email: string };
  }): void;
  /** Grava agora o documento ao vivo do desenho (se estiver aberto) para que a leitura no banco o veja. */
  flushDrawing(tenantId: string, drawingId: string): Promise<void>;
  /**
   * O servidor trocou o documento do desenho (salvar por fora, checkout): troca o documento ao vivo
   * e reenvia o retrato a todos. Nao faz nada se ninguem esta com o desenho aberto.
   */
  resetDrawing(input: {
    tenantId: string;
    drawingId: string;
    document: Record<string, unknown>;
    cause: ResetCause;
    by: WireActor;
  }): Promise<void>;
  /** O desenho foi apagado: fecha as sessoes e descarta o documento ao vivo sem gravar. */
  dropDrawing(tenantId: string, drawingId: string): void;
  /** Disciplinas ou membros do projeto mudaram: rele o acesso de quem esta com um desenho dele aberto. */
  refreshProject(tenantId: string, projectId: string): Promise<void>;
}

export interface RealtimeOptions {
  db: AppDatabase;
  jwtSecret: string;
  logger?: Logger;
  /** Origens aceitas no handshake; ausente aceita qualquer uma (dev/testes). */
  allowedOrigins?: readonly string[];
  /** Quantos proxies ha na frente (mesma regra do HTTP), para a auditoria guardar o endereco do cliente. */
  trustProxy?: number;
  /** Tempo maximo entre abrir o socket e o `join`. */
  joinTimeoutMs?: number;
  /** Intervalo do ping de vida (e da releitura de permissoes). */
  heartbeatMs?: number;
  /** Maximo de sessoes simultaneas por usuario. */
  maxSessionsPerUser?: number;
  /** Espera sem operacoes antes de gravar o documento ao vivo no banco. */
  flushDebounceMs?: number;
  /** Maximo que uma alteracao do documento ao vivo fica sem ser gravada. */
  flushMaxWaitMs?: number;
  /**
   * Barramento entre instancias da API (Redis). Ausente = uma instancia so, como antes. Com ele, cada desenho aberto
   * tem uma instancia dona; as outras repassam a ela as mensagens dos sockets que mantem (ver `cluster.ts`).
   */
  cluster?: RealtimeCluster;
}

export interface RealtimeHub extends RealtimeNotifier {
  /** Passa a atender o caminho de tempo real no servidor HTTP. */
  attach(server: Server): void;
  /** Encerra todas as conexoes e para os temporizadores. */
  close(): Promise<void>;
  /** Pronto para atender (com varias instancias, o barramento ja conectou). */
  ready(): Promise<void>;
  /** Contagens para diagnostico e testes. */
  stats(): { sessions: number; rooms: number; liveDocuments: number };
}

/** Estado de uma conexao WebSocket. */
interface Connection {
  /** O socket da pessoa, ou (na instancia dona) o representante do socket de outra instancia. */
  ws: WebSocket | RemoteSocket;
  sessionId: string;
  /** Instancia dona da sala, quando o socket e' daqui mas a sala e' de outra: as mensagens vao para la. */
  forwardTo?: string;
  /** Ja foi desfeita (a saida de uma sessao acontece uma vez, mesmo que o aviso chegue duas). */
  dropped: boolean;
  joined: boolean;
  alive: boolean;
  user?: AuthUser;
  /** Instante de emissao do token (segundos), para detectar redefinicao de senha. */
  tokenIat: number;
  drawingId?: string;
  roomKey?: string;
  canUnlockOthers: boolean;
  /** Identificador do navegador entre reconexoes, preso ao usuario (`usuario:cliente`). */
  clientKey: string;
  liveRoom?: LiveRoom;
  projectName: string;
  projectId: string;
  /** Camadas que esta pessoa nao pode alterar (disciplinas do projeto). */
  restrictions: LayerRestrictions;
  ip: string | undefined;
  userAgent: string | undefined;
  joinedAt: number;
  /** Operacoes aceitas nesta sessao (vai para a auditoria ao sair). */
  opCount: number;
  lastCursorAt: number;
  windowStart: number;
  windowCount: number;
  // Fila: as mensagens de uma conexao sao tratadas na ordem em que chegam, mesmo as assincronas.
  queue: Promise<void>;
  joinTimer?: NodeJS.Timeout;
}

// Codigos de fechamento (faixa 4000-4999 e' livre para a aplicacao).
const CLOSE_UNAUTHORIZED = 4401;
const CLOSE_FORBIDDEN = 4403;
const CLOSE_NOT_FOUND = 4404;
const CLOSE_PROTOCOL = 4400;
const CLOSE_LIMIT = 4429;
// Codigos padrao: o cliente reconecta e entra de novo (com outra instancia dona, se for o caso).
const CLOSE_MOVED = 1013;
const CLOSE_RESTART = 1012;

// Acima disso o socket esta atrasado demais para acompanhar as operacoes: reconecta e recebe um retrato novo.
const MAX_BUFFERED_FOR_OPS = 64 * 1024 * 1024;
const MAX_NACK_IDS = 200;
const MIN_CURSOR_INTERVAL_MS = 20;
const MAX_MESSAGES_PER_SECOND = 400;
const MAX_BUFFERED_FOR_CURSOR = 512 * 1024;

/**
 * Cria o servico de colaboracao em tempo real: presenca, cursores e bloqueio de
 * entidades por sessao, sobre WebSocket (`/api/v1/realtime`). O token JWT vai na
 * primeira mensagem (`join`), nunca na URL, para nao aparecer em logs de acesso.
 * O estado vive em memoria deste processo (uma instancia da API).
 */
export function createRealtime(options: RealtimeOptions): RealtimeHub {
  const { db, jwtSecret, logger } = options;
  const joinTimeoutMs = options.joinTimeoutMs ?? 10_000;
  const heartbeatMs = options.heartbeatMs ?? 30_000;
  const maxSessionsPerUser = options.maxSessionsPerUser ?? 20;

  const cluster = options.cluster;
  const registry = new RoomRegistry();
  const liveRooms = new LiveRooms({
    db,
    ...(logger ? { logger } : {}),
    flushDebounceMs: options.flushDebounceMs ?? 2_000,
    flushMaxWaitMs: options.flushMaxWaitMs ?? 10_000,
    ...(cluster
      ? {
          canWrite: (room: LiveRoom) => cluster.isOwner(room.drawingId),
          onWriteDenied: (room: LiveRoom) => loseRoom(room.drawingId),
        }
      : {}),
  });
  let closing = false;
  const connections = new Map<string, Connection>();
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  let heartbeat: NodeJS.Timeout | undefined;
  let attachedServer: Server | undefined;

  const roomKeyFor = (tenantId: string, drawingId: string): string => `${tenantId}:${drawingId}`;

  function send(connection: Connection, message: ServerMessage): void {
    if (connection.ws.readyState === WebSocket.OPEN) {
      connection.ws.send(JSON.stringify(message));
    }
  }

  /**
   * Escreve num socket local aplicando a regra de atraso: operacao vai ate' o limite alto (acima disso o socket
   * e' derrubado, volta e recebe um retrato novo); cursor e' descartavel e nao enfileira mais quando o socket atrasa.
   */
  function writeLocal(ws: WebSocket, payload: string, kind: 'op' | 'cursor'): void {
    if (kind === 'op') {
      if (ws.bufferedAmount > MAX_BUFFERED_FOR_OPS) {
        ws.terminate();
        return;
      }
    } else if (ws.bufferedAmount >= MAX_BUFFERED_FOR_CURSOR) {
      return;
    }
    ws.send(payload);
  }

  /**
   * Envia a mesma mensagem a todos da sala (menos `exceptSessionId`): sockets locais direto e, para as sessoes
   * de outras instancias, uma publicacao por instancia de origem (a origem entrega a cada socket).
   */
  function fanout(roomKey: string, payload: string, kind: 'control' | 'op' | 'cursor', exceptSessionId?: string): void {
    let remote: Map<string, string[]> | undefined;
    for (const sessionId of registry.sessionIdsOf(roomKey)) {
      if (sessionId === exceptSessionId) {
        continue;
      }
      const target = connections.get(sessionId);
      if (!target || target.ws.readyState !== WebSocket.OPEN) {
        continue;
      }
      if (target.ws instanceof RemoteSocket) {
        const ids = (remote ??= new Map()).get(target.ws.home);
        if (ids) {
          ids.push(sessionId);
        } else {
          remote.set(target.ws.home, [sessionId]);
        }
      } else if (kind === 'control') {
        target.ws.send(payload);
      } else {
        writeLocal(target.ws, payload, kind);
      }
    }
    if (remote && cluster) {
      for (const [home, ids] of remote) {
        cluster.sendOut(home, ids, payload, kind === 'cursor');
      }
    }
  }

  function broadcast(roomKey: string, message: ServerMessage, exceptSessionId?: string): void {
    fanout(roomKey, JSON.stringify(message), 'control', exceptSessionId);
  }

  /** Difunde uma operacao; quem esta atrasado demais e desconectado (volta e recebe um retrato novo). */
  function broadcastOp(roomKey: string, payload: string, exceptSessionId: string): void {
    fanout(roomKey, payload, 'op', exceptSessionId);
  }

  /** Envia o documento ao vivo, em pedacos, para um participante (entrada ou troca inteira). */
  function sendSnapshot(
    connection: Connection,
    room: LiveRoom,
    begin: { reason: 'join' | 'reset'; cause?: ResetCause; by?: WireActor },
  ): void {
    const parts = room.doc.snapshotParts(SNAPSHOT_PART_CHARS);
    send(connection, {
      t: 'snapshot-begin',
      reason: begin.reason,
      rev: room.doc.rev,
      lastRef: room.doc.lastRefOf(connection.clientKey),
      parts: parts.length,
      ...(begin.cause !== undefined ? { cause: begin.cause } : {}),
      ...(begin.by !== undefined ? { by: begin.by } : {}),
      at: new Date().toISOString(),
    });
    parts.forEach((data, seq) => send(connection, { t: 'snapshot', seq, data }));
  }

  function nack(connection: Connection, ref: number, reason: NackReason, message: string, ids?: string[]): void {
    send(connection, {
      t: 'nack',
      ref,
      reason,
      message,
      ...(ids !== undefined ? { ids: ids.slice(0, MAX_NACK_IDS) } : {}),
    });
  }

  function fail(connection: Connection, closeCode: number, code: string, message: string): void {
    send(connection, { t: 'error', code, message });
    connection.ws.close(closeCode, code);
  }

  /** Ninguem mais usa o desenho nesta instancia: abre mao da posse (e retoma se alguem entrou no meio da troca). */
  async function giveUpOwnershipIfIdle(drawingId: string, roomKey: string): Promise<void> {
    if (!cluster || closing) {
      return;
    }
    const idle = (): boolean => liveRooms.get(roomKey) === undefined && registry.sessionIdsOf(roomKey).length === 0;
    if (!idle()) {
      return;
    }
    await cluster.release(drawingId);
    if (!idle()) {
      // Alguem entrou enquanto a posse era devolvida: a sala continua aqui, entao a posse tambem.
      if ((await cluster.claim(drawingId)) !== cluster.instanceId) {
        loseRoom(drawingId);
      }
    }
  }

  /** A sala deixou de ser desta instancia: descarta sem gravar e manda as pessoas reconectarem (ao novo dono). */
  function loseRoom(drawingId: string): void {
    for (const room of liveRooms.all()) {
      if (room.drawingId !== drawingId) {
        continue;
      }
      liveRooms.drop(room.key);
      for (const sessionId of registry.sessionIdsOf(room.key)) {
        const connection = connections.get(sessionId);
        if (connection) {
          send(connection, { t: 'error', code: 'moved', message: 'O desenho mudou de servidor: reconectando' });
          connection.ws.close(CLOSE_MOVED, 'moved');
        }
      }
    }
  }

  function announceReleased(roomKey: string, released: string[]): void {
    if (released.length > 0) {
      broadcast(roomKey, { t: 'locks', locked: [], unlocked: released });
    }
  }

  function dropConnection(connection: Connection): void {
    if (connection.dropped) {
      return;
    }
    connection.dropped = true;
    if (connection.joinTimer) {
      clearTimeout(connection.joinTimer);
    }
    connections.delete(connection.sessionId);
    if (connection.forwardTo !== undefined) {
      // O socket e' daqui, a sala e' de outra instancia: o dono desfaz a sessao.
      cluster?.sendGone(connection.forwardTo, connection.sessionId);
      return;
    }
    const left = registry.leave(connection.sessionId);
    if (left) {
      broadcast(left.roomKey, { t: 'peer-left', sessionId: connection.sessionId });
      announceReleased(left.roomKey, left.released);
    }
    const room = connection.liveRoom;
    if (room && connection.user) {
      if (connection.opCount > 0) {
        void recordAudit(
          db,
          { ip: connection.ip, headers: { 'user-agent': connection.userAgent ?? '' }, ...(logger ? { log: logger } : {}) },
          {
            tenantId: room.tenantId,
            actor: { id: connection.user.id, email: connection.user.email },
            action: 'drawing.live_edited',
            entityType: 'drawing',
            entityId: room.drawingId,
            entityLabel: room.drawingName,
            projectId: room.projectId,
            details: {
              project: connection.projectName,
              operations: connection.opCount,
              seconds: Math.round((Date.now() - connection.joinedAt) / 1000),
            },
          },
        );
      }
      if (registry.sessionIdsOf(room.key).length === 0) {
        // Ultima pessoa saiu: grava o que faltava e libera a memoria do documento.
        void liveRooms
          .release(room, () => registry.sessionIdsOf(room.key).length === 0)
          .then(() => giveUpOwnershipIfIdle(room.drawingId, room.key))
          .catch((error: unknown) => logger?.error({ err: error }, 'falha ao liberar o desenho ao vivo'));
      }
    }
  }

  /** A sala e' de outra instancia: este socket passa a ser so um tubo ate' ela. */
  function forwardToOwner(connection: Connection, owner: string, rawText: string): void {
    if (connection.joinTimer) {
      clearTimeout(connection.joinTimer);
      delete connection.joinTimer;
    }
    connection.forwardTo = owner;
    cluster!.sendFrame(owner, connection.sessionId, rawText, { ip: connection.ip, userAgent: connection.userAgent });
  }

  async function handleJoin(
    connection: Connection,
    message: Extract<ClientMessage, { t: 'join' }>,
    rawText: string,
  ): Promise<void> {
    const session = await resolveSession(jwtSecret, db, message.token);
    if (!session.ok) {
      fail(connection, CLOSE_UNAUTHORIZED, 'unauthorized', session.message);
      return;
    }
    const user: AuthUser = {
      id: session.user.id,
      tenantId: session.user.tenantId,
      role: session.user.role,
      email: session.user.email,
    };
    let grant;
    try {
      grant = await authorizeDrawing(db, user, message.drawingId, 'drawing:read');
    } catch (error) {
      if (error instanceof HttpError && error.status === 403) {
        fail(connection, CLOSE_FORBIDDEN, 'forbidden', 'Sem acesso a este desenho');
      } else if (error instanceof HttpError) {
        fail(connection, CLOSE_NOT_FOUND, 'not-found', 'Desenho nao encontrado');
      } else {
        throw error;
      }
      return;
    }
    const sessionsOfUser = [...connections.values()].filter((other) => other.user?.id === user.id).length;
    if (sessionsOfUser >= maxSessionsPerUser) {
      fail(connection, CLOSE_LIMIT, 'too-many-sessions', 'Muitas sessoes abertas para este usuario');
      return;
    }
    const roomKey = roomKeyFor(user.tenantId, message.drawingId);
    if (cluster) {
      // So depois de autenticar: quem nao tem acesso ao desenho nao move a posse de nada.
      let owner: string;
      try {
        owner = await cluster.claim(message.drawingId);
      } catch (error) {
        // Sem o Redis nao ha como saber quem manda no desenho: recusa (nunca edita sem dono) e a pessoa tenta de novo.
        logger?.warn({ err: error, drawingId: message.drawingId }, 'tempo real indisponivel: Redis nao respondeu');
        fail(connection, CLOSE_MOVED, 'unavailable', 'Tempo real temporariamente indisponivel; reconectando');
        return;
      }
      if (owner !== cluster.instanceId) {
        if (connection.ws instanceof RemoteSocket) {
          // Pedido repassado a uma instancia que deixou de ser a dona no meio do caminho: a pessoa reconecta.
          connection.ws.close(CLOSE_MOVED, 'moved');
        } else {
          forwardToOwner(connection, owner, rawText);
        }
        return;
      }
    }
    const liveRoom = await liveRooms.ensure(roomKey, user.tenantId, message.drawingId);
    if (!liveRoom) {
      fail(connection, CLOSE_NOT_FOUND, 'not-found', 'Desenho nao encontrado');
      void giveUpOwnershipIfIdle(message.drawingId, roomKey);
      return;
    }
    // O socket pode ter caido enquanto o banco respondia.
    if (connection.ws.readyState !== WebSocket.OPEN) {
      if (registry.sessionIdsOf(roomKey).length === 0) {
        void liveRooms
          .release(liveRoom, () => registry.sessionIdsOf(roomKey).length === 0)
          .then(() => giveUpOwnershipIfIdle(message.drawingId, roomKey))
          .catch((error: unknown) => logger?.error({ err: error }, 'falha ao liberar o desenho ao vivo'));
      }
      return;
    }

    if (connection.joinTimer) {
      clearTimeout(connection.joinTimer);
      delete connection.joinTimer;
    }
    const canEdit = grant.permissions.includes('drawing:write');
    const joined = registry.join(roomKey, {
      sessionId: connection.sessionId,
      userId: user.id,
      email: user.email,
      canEdit,
    });
    connection.joined = true;
    connection.user = user;
    connection.tokenIat = session.iat;
    connection.drawingId = message.drawingId;
    connection.roomKey = roomKey;
    connection.canUnlockOthers = grant.permissions.includes('drawing:unlock-others');
    connection.clientKey = `${user.id}:${message.clientId}`;
    connection.liveRoom = liveRoom;
    connection.projectName = grant.project.name;
    connection.projectId = grant.project.id;
    connection.restrictions = await loadRestrictions(db, user.tenantId, grant.project.id, user.id, grant.role);
    connection.joinedAt = Date.now();

    send(connection, {
      t: 'welcome',
      v: REALTIME_PROTOCOL_VERSION,
      you: toWirePeer(joined.peer),
      peers: joined.peers.map(toWirePeer),
      locks: joined.locks.map(toWireLock),
      live: { rev: liveRoom.doc.rev, lastRef: liveRoom.doc.lastRefOf(connection.clientKey) },
      restrictions: connection.restrictions,
    });
    sendSnapshot(connection, liveRoom, { reason: 'join' });
    broadcast(roomKey, { t: 'peer-joined', peer: toWirePeer(joined.peer) }, connection.sessionId);
  }

  async function handleMessage(connection: Connection, message: ClientMessage): Promise<void> {
    const roomKey = connection.roomKey!;
    const sessionId = connection.sessionId;
    switch (message.t) {
      case 'op': {
        const room = connection.liveRoom;
        if (!room) {
          nack(connection, message.ref, 'not-ready', 'Documento ao vivo indisponivel');
          return;
        }
        if (!registry.peerOf(sessionId)?.canEdit) {
          nack(connection, message.ref, 'forbidden', 'Sem permissao para editar este desenho');
          return;
        }
        // Repetida depois de uma reconexao: ja foi aplicada, so confirma.
        if (message.ref <= room.doc.lastRefOf(connection.clientKey)) {
          send(connection, { t: 'ack', ref: message.ref, rev: room.doc.rev });
          return;
        }
        try {
          validateDeltaItems(message.delta);
        } catch (error) {
          if (error instanceof DeltaError) {
            nack(connection, message.ref, 'invalid', 'Operacao invalida');
            return;
          }
          throw error;
        }
        const blocked = registry.lockedByOthers(sessionId, room.doc.touched(message.delta));
        if (blocked.length > 0) {
          nack(connection, message.ref, 'locked', 'Entidades bloqueadas por outra pessoa', blocked);
          return;
        }
        if (hasLayerRestrictions(connection.restrictions)) {
          let violations: LayerViolation[];
          try {
            violations = findDisciplineViolations(
              room.doc.document,
              applyJsonDocumentDelta(room.doc.document, message.delta),
              connection.restrictions,
            );
          } catch (error) {
            logger?.warn({ err: error }, 'delta recusado ao conferir disciplinas');
            nack(connection, message.ref, 'invalid', 'Operacao invalida');
            return;
          }
          if (violations.length > 0) {
            nack(connection, message.ref, 'discipline', describeLayerViolations(violations));
            return;
          }
        }
        let rev: number;
        try {
          rev = room.doc.apply(connection.clientKey, message.ref, message.delta);
        } catch (error) {
          logger?.warn({ err: error }, 'delta recusado ao aplicar');
          nack(connection, message.ref, 'invalid', 'Operacao invalida');
          return;
        }
        connection.opCount += 1;
        send(connection, { t: 'ack', ref: message.ref, rev });
        broadcastOp(roomKey, JSON.stringify({ t: 'remote-op', rev, by: sessionId, delta: message.delta } satisfies ServerMessage), sessionId);
        liveRooms.schedule(room);
        return;
      }
      case 'save': {
        const room = connection.liveRoom;
        if (!room || !connection.user) {
          return;
        }
        if (!registry.peerOf(sessionId)?.canEdit) {
          send(connection, { t: 'error', code: 'forbidden', message: 'Sem permissao para salvar este desenho' });
          return;
        }
        await liveRooms.flush(room);
        const at = new Date().toISOString();
        send(connection, { t: 'saved', ...(message.ref !== undefined ? { ref: message.ref } : {}), at, rev: room.doc.rev });
        void recordAudit(
          db,
          { ip: connection.ip, headers: { 'user-agent': connection.userAgent ?? '' }, ...(logger ? { log: logger } : {}) },
          {
            tenantId: room.tenantId,
            actor: { id: connection.user.id, email: connection.user.email },
            action: 'drawing.saved',
            entityType: 'drawing',
            entityId: room.drawingId,
            entityLabel: room.drawingName,
            projectId: room.projectId,
            details: { project: connection.projectName, live: true },
          },
        );
        return;
      }
      case 'join':
        send(connection, { t: 'error', code: 'already-joined', message: 'Sessao ja entrou na sala' });
        return;
      case 'ping':
        send(connection, { t: 'pong' });
        return;
      case 'cursor': {
        const now = Date.now();
        if (now - connection.lastCursorAt < MIN_CURSOR_INTERVAL_MS) {
          return;
        }
        connection.lastCursorAt = now;
        registry.setCursor(sessionId, { x: message.x, y: message.y, space: message.space });
        // Cursor e' descartavel: se o destino esta atrasado, nao enfileira mais.
        fanout(
          roomKey,
          JSON.stringify({ t: 'cursor', sessionId, x: message.x, y: message.y, space: message.space } satisfies ServerMessage),
          'cursor',
          sessionId,
        );
        return;
      }
      case 'cursor-leave':
        registry.setCursor(sessionId, null);
        broadcast(roomKey, { t: 'cursor-leave', sessionId }, sessionId);
        return;
      case 'lock': {
        // Ninguem trava o que nao pode alterar: selecionar um objeto de outra disciplina nao o prende.
        const excluded = connection.liveRoom
          ? restrictedEntityIds(connection.liveRoom.doc.document, connection.restrictions, message.ids)
          : new Set<string>();
        const wanted = excluded.size === 0 ? message.ids : message.ids.filter((id) => !excluded.has(id));
        const outcome = registry.lock(sessionId, wanted, message.kind);
        send(connection, {
          t: 'lock-result',
          ...(message.ref !== undefined ? { ref: message.ref } : {}),
          granted: outcome.granted,
          denied: outcome.denied.map((denial) => ({ id: denial.id, owner: toWireLock(denial.owner) })),
          ...(outcome.forbidden ? { reason: 'forbidden' as const } : outcome.limited ? { reason: 'limit' as const } : {}),
        });
        if (outcome.changed.length > 0) {
          broadcast(roomKey, { t: 'locks', locked: outcome.changed.map(toWireLock), unlocked: [] });
        }
        return;
      }
      case 'unlock': {
        const released = registry.unlock(sessionId, message.ids, message.force === true && connection.canUnlockOthers);
        send(connection, {
          t: 'unlock-result',
          ...(message.ref !== undefined ? { ref: message.ref } : {}),
          released,
        });
        announceReleased(roomKey, released);
        return;
      }
    }
  }

  async function process(connection: Connection, raw: RawData | string): Promise<void> {
    if (closing) {
      return;
    }
    const text = typeof raw === 'string' ? raw : raw.toString();
    // A sala e' de outra instancia: o que chega daqui segue para o dono, que trata e responde.
    if (connection.forwardTo !== undefined) {
      cluster!.sendFrame(connection.forwardTo, connection.sessionId, text);
      return;
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      fail(connection, CLOSE_PROTOCOL, 'invalid-message', 'Mensagem invalida');
      return;
    }
    const parsed = clientMessageSchema.safeParse(json);
    if (!parsed.success) {
      if (connection.joined) {
        send(connection, { t: 'error', code: 'invalid-message', message: 'Mensagem invalida' });
      } else {
        fail(connection, CLOSE_PROTOCOL, 'invalid-message', 'A primeira mensagem deve ser join');
      }
      return;
    }
    const message = parsed.data;
    if (!connection.joined) {
      if (message.t !== 'join') {
        // Mensagem de uma sessao que o dono ja desfez (ele perdeu a sala no meio do caminho): a pessoa reconecta.
        const stale = connection.ws instanceof RemoteSocket;
        fail(connection, stale ? CLOSE_MOVED : CLOSE_PROTOCOL, 'join-required', 'A primeira mensagem deve ser join');
        return;
      }
      await handleJoin(connection, message, text);
      return;
    }
    await handleMessage(connection, message);
  }

  /** Relê usuario e permissoes: remocao e mudanca de papel valem durante a sessao. */
  async function revalidate(connection: Connection): Promise<void> {
    if (!connection.joined || !connection.user || !connection.drawingId || !connection.roomKey) {
      return;
    }
    const user = await findUserById(db, connection.user.id);
    if (!user || user.tenantId !== connection.user.tenantId || !isSessionStillValid(user, connection.tokenIat)) {
      fail(connection, CLOSE_UNAUTHORIZED, 'unauthorized', 'Sessao encerrada');
      return;
    }
    const fresh: AuthUser = { id: user.id, tenantId: user.tenantId, role: user.role, email: user.email };
    connection.user = fresh;
    try {
      const grant = await authorizeDrawing(db, fresh, connection.drawingId, 'drawing:read');
      const canEdit = grant.permissions.includes('drawing:write');
      connection.canUnlockOthers = grant.permissions.includes('drawing:unlock-others');
      const restrictions = await loadRestrictions(db, fresh.tenantId, grant.project.id, fresh.id, grant.role);
      if (JSON.stringify(restrictions) !== JSON.stringify(connection.restrictions)) {
        connection.restrictions = restrictions;
        send(connection, { t: 'restrictions', restrictions });
        // O que passou a ser de outra disciplina deixa de ficar travado por esta sessao.
        const held = connection.liveRoom
          ? [...restrictedEntityIds(connection.liveRoom.doc.document, restrictions, registry.lockedBy(connection.sessionId))]
          : [];
        if (held.length > 0) {
          announceReleased(connection.roomKey, registry.unlock(connection.sessionId, held, false));
        }
      }
      const peer = registry.peerOf(connection.sessionId);
      if (peer && peer.canEdit !== canEdit) {
        const released = registry.setCanEdit(connection.sessionId, canEdit);
        broadcast(connection.roomKey, { t: 'peer-updated', sessionId: connection.sessionId, canEdit });
        announceReleased(connection.roomKey, released);
      }
    } catch (error) {
      if (error instanceof HttpError) {
        fail(connection, error.status === 403 ? CLOSE_FORBIDDEN : CLOSE_NOT_FOUND, 'access-revoked', 'Acesso ao desenho encerrado');
        return;
      }
      throw error;
    }
  }

  function createConnection(ws: WebSocket | RemoteSocket, sessionId: string, ip: string | undefined, userAgent: string | undefined): Connection {
    const connection: Connection = {
      ws,
      sessionId,
      dropped: false,
      joined: false,
      alive: true,
      tokenIat: 0,
      canUnlockOthers: false,
      clientKey: '',
      projectName: '',
      projectId: '',
      restrictions: NO_LAYER_RESTRICTIONS,
      ip,
      userAgent,
      joinedAt: Date.now(),
      opCount: 0,
      lastCursorAt: 0,
      windowStart: Date.now(),
      windowCount: 0,
      queue: Promise.resolve(),
    };
    connections.set(sessionId, connection);
    return connection;
  }

  /** Trata as mensagens de uma conexao na ordem em que chegam, mesmo as assincronas. */
  function enqueue(connection: Connection, raw: RawData | string): void {
    connection.queue = connection.queue
      .then(() => process(connection, raw))
      .catch((error: unknown) => {
        logger?.error({ err: error }, 'erro no canal de tempo real');
        if (connection.ws.readyState === WebSocket.OPEN) {
          fail(connection, 1011, 'internal', 'Erro interno');
        }
      });
  }

  wss.on('connection', (ws: WebSocket, request: IncomingMessage) => {
    const connection = createConnection(
      ws,
      randomUUID(),
      clientIp(request, options.trustProxy),
      typeof request.headers['user-agent'] === 'string' ? request.headers['user-agent'] : undefined,
    );
    connection.joinTimer = setTimeout(() => {
      if (!connection.joined && connection.forwardTo === undefined) {
        fail(connection, CLOSE_UNAUTHORIZED, 'join-timeout', 'Tempo esgotado para entrar na sala');
      }
    }, joinTimeoutMs);

    ws.on('pong', () => {
      connection.alive = true;
    });
    ws.on('message', (raw) => {
      const now = Date.now();
      if (now - connection.windowStart >= 1000) {
        connection.windowStart = now;
        connection.windowCount = 0;
      }
      connection.windowCount += 1;
      if (connection.windowCount > MAX_MESSAGES_PER_SECOND) {
        fail(connection, CLOSE_LIMIT, 'rate-limit', 'Mensagens demais');
        return;
      }
      enqueue(connection, raw);
    });
    ws.on('close', () => dropConnection(connection));
    ws.on('error', (error) => {
      logger?.warn({ err: error }, 'erro de socket no tempo real');
    });
  });

  function originAllowed(request: IncomingMessage): boolean {
    const allowed = options.allowedOrigins;
    const origin = request.headers.origin;
    // Sem lista configurada, ou sem Origin (cliente que nao e navegador), vale o token.
    if (!allowed || origin === undefined) {
      return true;
    }
    return allowed.includes(origin);
  }

  function onUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const path = (request.url ?? '').split('?')[0];
    if (path !== REALTIME_PATH) {
      return;
    }
    if (!originAllowed(request)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  }

  // ------------------------------------------------- notificacoes das rotas REST

  const localNotify = (input: { tenantId: string; drawingId: string; kind: DrawingUpdateKind; by: { userId: string; email: string } }): void => {
    broadcast(roomKeyFor(input.tenantId, input.drawingId), {
      t: 'drawing-updated',
      kind: input.kind,
      at: new Date().toISOString(),
      by: input.by,
    });
  };

  const localFlush = async (tenantId: string, drawingId: string): Promise<void> => {
    const room = liveRooms.get(roomKeyFor(tenantId, drawingId));
    if (room) {
      await liveRooms.flush(room);
    }
  };

  const localReset = async ({
    tenantId,
    drawingId,
    document,
    cause,
    by,
  }: {
    tenantId: string;
    drawingId: string;
    document: Record<string, unknown>;
    cause: ResetCause;
    by: WireActor;
  }): Promise<void> => {
    const key = roomKeyFor(tenantId, drawingId);
    const room = liveRooms.get(key);
    if (!room) {
      return;
    }
    room.doc.replace(document);
    for (const sessionId of registry.sessionIdsOf(key)) {
      const connection = connections.get(sessionId);
      if (connection && connection.ws.readyState === WebSocket.OPEN) {
        sendSnapshot(connection, room, { reason: 'reset', cause, by });
      }
    }
    // O banco ja pode ter recebido o documento por fora; regravar garante que o fim da fila seja o documento ao vivo.
    await liveRooms.flush(room);
  };

  const localDrop = (tenantId: string, drawingId: string): void => {
    const key = roomKeyFor(tenantId, drawingId);
    liveRooms.drop(key);
    for (const sessionId of registry.sessionIdsOf(key)) {
      const connection = connections.get(sessionId);
      if (connection) {
        fail(connection, CLOSE_NOT_FOUND, 'not-found', 'Desenho removido');
      }
    }
    if (cluster) {
      void giveUpOwnershipIfIdle(drawingId, key).catch((error: unknown) => logger?.warn({ err: error }, 'falha ao liberar a posse do desenho removido'));
    }
  };

  const localRefresh = async (tenantId: string, projectId: string): Promise<void> => {
    const affected = [...connections.values()].filter(
      (connection) => connection.joined && connection.projectId === projectId && connection.user?.tenantId === tenantId,
    );
    // Na fila de cada conexao, para nao atropelar uma operacao em andamento.
    await Promise.all(
      affected.map((connection) => {
        connection.queue = connection.queue
          .then(() => revalidate(connection))
          .catch((error: unknown) => logger?.warn({ err: error }, 'falha ao reler o acesso do projeto'));
        return connection.queue;
      }),
    );
  };

  /**
   * Executa `local` onde o desenho esta aberto: aqui, se a sala e' desta instancia; senao na dona (pelo Redis);
   * se ninguem o tem aberto, nao ha nada a fazer.
   */
  async function atOwner(
    tenantId: string,
    drawingId: string,
    method: ClusterMethod,
    args: Record<string, unknown>,
    local: () => void | Promise<void>,
  ): Promise<void> {
    const key = roomKeyFor(tenantId, drawingId);
    if (!cluster || liveRooms.get(key) !== undefined || registry.sessionIdsOf(key).length > 0) {
      await local();
      return;
    }
    let owner: string | null;
    try {
      owner = await cluster.ownerOf(drawingId);
    } catch (error) {
      // Sem o Redis nao ha como saber, mas tambem nao ha sala viva em lugar nenhum por muito tempo (cada instancia
      // abre mao das suas posses ao perder o Redis): o REST segue pelo banco em vez de falhar.
      logger?.warn({ err: error, drawingId }, 'Redis nao respondeu ao consultar a dona do desenho; seguindo pelo banco');
      return;
    }
    if (owner === null) {
      return;
    }
    if (owner === cluster.instanceId) {
      await local();
      return;
    }
    try {
      await cluster.call(owner, method, args);
    } catch (error) {
      // A dona existe mas nao respondeu: seguir poderia ler ou gravar por cima de edicoes ao vivo ainda nao gravadas.
      logger?.error({ err: error, drawingId, owner, method }, 'a instancia dona do desenho nao respondeu');
      throw unavailable('O desenho esta em uso em outro servidor que nao respondeu; tente de novo em instantes.');
    }
  }

  // ------------------------------------------------- mensagens entre instancias

  const clusterHandlers: ClusterHandlers = {
    frame({ home, sessionId, raw, ip, userAgent }): void {
      if (closing) {
        return;
      }
      let connection = connections.get(sessionId);
      if (!connection) {
        const socket = new RemoteSocket(cluster!, home, sessionId, () => {
          const gone = connections.get(sessionId);
          if (gone) {
            dropConnection(gone);
          }
        });
        connection = createConnection(socket, sessionId, ip, userAgent);
      } else if (!(connection.ws instanceof RemoteSocket)) {
        return;
      }
      enqueue(connection, raw);
    },
    gone(home, sessionId): void {
      const connection = connections.get(sessionId);
      if (connection && connection.ws instanceof RemoteSocket && connection.ws.home === home) {
        connection.ws.markClosed();
        dropConnection(connection);
      }
    },
    deliver(items: ReadonlyArray<ClusterOutItem>): void {
      for (const item of items) {
        for (const sessionId of item.s) {
          const connection = connections.get(sessionId);
          if (!connection || connection.ws instanceof RemoteSocket || connection.ws.readyState !== WebSocket.OPEN) {
            continue;
          }
          writeLocal(connection.ws, item.p, item.d === 1 ? 'cursor' : 'op');
        }
      }
    },
    close(sessionId, code, reason): void {
      const connection = connections.get(sessionId);
      if (connection && !(connection.ws instanceof RemoteSocket)) {
        connection.ws.close(code, reason);
      }
    },
    busReset(): void {
      for (const connection of [...connections.values()]) {
        if (connection.forwardTo !== undefined) {
          connection.ws.close(CLOSE_RESTART, 'bus-reset');
        } else if (connection.ws instanceof RemoteSocket) {
          connection.ws.markClosed();
          dropConnection(connection);
        }
      }
    },
    instanceGone(instanceId): void {
      for (const connection of [...connections.values()]) {
        if (connection.forwardTo === instanceId) {
          // O dono desta sala saiu do ar: a pessoa reconecta e uma instancia saudavel assume (lendo o banco).
          connection.ws.close(CLOSE_RESTART, 'owner-gone');
        } else if (connection.ws instanceof RemoteSocket && connection.ws.home === instanceId) {
          connection.ws.markClosed();
          dropConnection(connection);
        }
      }
    },
    async call(method, args): Promise<void> {
      const input = args as { tenantId: string; drawingId: string };
      switch (method) {
        case 'notify':
          localNotify(args as unknown as Parameters<typeof localNotify>[0]);
          return;
        case 'flush':
          await localFlush(input.tenantId, input.drawingId);
          return;
        case 'reset':
          await localReset(args as unknown as Parameters<typeof localReset>[0]);
          return;
        case 'drop':
          localDrop(input.tenantId, input.drawingId);
          return;
      }
    },
    refreshProject(tenantId, projectId): void {
      void localRefresh(tenantId, projectId);
    },
    ownedDrawings(): string[] {
      return [...new Set(liveRooms.all().map((room) => room.drawingId))];
    },
    lostOwnership(drawingId): void {
      logger?.warn({ drawingId }, 'posse do desenho perdida: as sessoes vao reconectar');
      loseRoom(drawingId);
    },
    peerInstances(): string[] {
      const peers = new Set<string>();
      for (const connection of connections.values()) {
        if (connection.forwardTo !== undefined) {
          peers.add(connection.forwardTo);
        } else if (connection.ws instanceof RemoteSocket) {
          peers.add(connection.ws.home);
        }
      }
      return [...peers];
    },
  };
  cluster?.bind(clusterHandlers);

  return {
    attach(server: Server): void {
      attachedServer = server;
      server.on('upgrade', onUpgrade);
      heartbeat = setInterval(() => {
        for (const connection of connections.values()) {
          // O socket de outra instancia e' vigiado por ela; aqui so se relê o acesso.
          if (!(connection.ws instanceof RemoteSocket)) {
            if (!connection.alive) {
              connection.ws.terminate();
              continue;
            }
            connection.alive = false;
            connection.ws.ping();
          }
          if (connection.joined) {
            connection.queue = connection.queue.then(() => revalidate(connection)).catch((error: unknown) => {
              logger?.warn({ err: error }, 'falha ao reler permissoes do tempo real');
            });
          }
        }
      }, heartbeatMs);
      heartbeat.unref();
      if (cluster) {
        void cluster.start().catch((error: unknown) => logger?.error({ err: error }, 'falha ao conectar o tempo real ao Redis'));
      }
    },

    ready(): Promise<void> {
      return cluster ? cluster.start() : Promise.resolve();
    },

    notifyDrawingUpdated(input): void {
      if (!cluster) {
        localNotify(input);
        return;
      }
      atOwner(input.tenantId, input.drawingId, 'notify', input, () => localNotify(input)).catch((error: unknown) =>
        logger?.warn({ err: error }, 'falha ao avisar a instancia dona do desenho'),
      );
    },

    flushDrawing(tenantId: string, drawingId: string): Promise<void> {
      return atOwner(tenantId, drawingId, 'flush', { tenantId, drawingId }, () => localFlush(tenantId, drawingId));
    },

    resetDrawing(input): Promise<void> {
      return atOwner(input.tenantId, input.drawingId, 'reset', input, () => localReset(input));
    },

    async refreshProject(tenantId: string, projectId: string): Promise<void> {
      // Quem tem o desenho aberto pode estar em qualquer instancia: todas releem as sessoes que mantem.
      cluster?.broadcastRefresh(tenantId, projectId);
      await localRefresh(tenantId, projectId);
    },

    dropDrawing(tenantId: string, drawingId: string): void {
      if (!cluster) {
        localDrop(tenantId, drawingId);
        return;
      }
      atOwner(tenantId, drawingId, 'drop', { tenantId, drawingId }, () => localDrop(tenantId, drawingId)).catch((error: unknown) =>
        logger?.warn({ err: error }, 'falha ao descartar o desenho removido na instancia dona'),
      );
    },

    async close(): Promise<void> {
      closing = true;
      if (heartbeat) {
        clearInterval(heartbeat);
      }
      attachedServer?.off('upgrade', onUpgrade);
      // Grava o que ainda nao foi para o banco antes de derrubar as conexoes.
      await liveRooms.flushAll().catch((error: unknown) => logger?.error({ err: error }, 'falha ao gravar ao encerrar'));
      const owned = clusterHandlers.ownedDrawings();
      liveRooms.clear();
      if (cluster) {
        // As posses voltam ao Redis para outra instancia assumir ja, e as demais sabem que esta saiu.
        await Promise.all(owned.map((drawingId) => cluster.release(drawingId).catch(() => undefined)));
        await cluster.stop();
      }
      for (const connection of connections.values()) {
        connection.ws.terminate();
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },

    stats(): { sessions: number; rooms: number; liveDocuments: number } {
      return { sessions: connections.size, rooms: registry.roomCount, liveDocuments: liveRooms.size };
    },
  };
}
