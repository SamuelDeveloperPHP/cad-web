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
import { LiveRooms, type LiveRoom } from './liveRooms.js';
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
}

export interface RealtimeHub extends RealtimeNotifier {
  /** Passa a atender o caminho de tempo real no servidor HTTP. */
  attach(server: Server): void;
  /** Encerra todas as conexoes e para os temporizadores. */
  close(): Promise<void>;
  /** Contagens para diagnostico e testes. */
  stats(): { sessions: number; rooms: number; liveDocuments: number };
}

/** Estado de uma conexao WebSocket. */
interface Connection {
  ws: WebSocket;
  sessionId: string;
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

  const registry = new RoomRegistry();
  const liveRooms = new LiveRooms({
    db,
    ...(logger ? { logger } : {}),
    flushDebounceMs: options.flushDebounceMs ?? 2_000,
    flushMaxWaitMs: options.flushMaxWaitMs ?? 10_000,
  });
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

  function broadcast(roomKey: string, message: ServerMessage, exceptSessionId?: string): void {
    const payload = JSON.stringify(message);
    for (const sessionId of registry.sessionIdsOf(roomKey)) {
      if (sessionId === exceptSessionId) {
        continue;
      }
      const target = connections.get(sessionId);
      if (target && target.ws.readyState === WebSocket.OPEN) {
        target.ws.send(payload);
      }
    }
  }

  /** Difunde uma operacao; quem esta atrasado demais e desconectado (volta e recebe um retrato novo). */
  function broadcastOp(roomKey: string, payload: string, exceptSessionId: string): void {
    for (const sessionId of registry.sessionIdsOf(roomKey)) {
      if (sessionId === exceptSessionId) {
        continue;
      }
      const target = connections.get(sessionId);
      if (!target || target.ws.readyState !== WebSocket.OPEN) {
        continue;
      }
      if (target.ws.bufferedAmount > MAX_BUFFERED_FOR_OPS) {
        target.ws.terminate();
        continue;
      }
      target.ws.send(payload);
    }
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

  function announceReleased(roomKey: string, released: string[]): void {
    if (released.length > 0) {
      broadcast(roomKey, { t: 'locks', locked: [], unlocked: released });
    }
  }

  function dropConnection(connection: Connection): void {
    if (connection.joinTimer) {
      clearTimeout(connection.joinTimer);
    }
    connections.delete(connection.sessionId);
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
          .catch((error: unknown) => logger?.error({ err: error }, 'falha ao liberar o desenho ao vivo'));
      }
    }
  }

  async function handleJoin(
    connection: Connection,
    message: Extract<ClientMessage, { t: 'join' }>,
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
    const liveRoom = await liveRooms.ensure(roomKey, user.tenantId, message.drawingId);
    if (!liveRoom) {
      fail(connection, CLOSE_NOT_FOUND, 'not-found', 'Desenho nao encontrado');
      return;
    }
    // O socket pode ter caido enquanto o banco respondia.
    if (connection.ws.readyState !== WebSocket.OPEN) {
      if (registry.sessionIdsOf(roomKey).length === 0) {
        void liveRooms.release(liveRoom, () => registry.sessionIdsOf(roomKey).length === 0);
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
        const payload = JSON.stringify({
          t: 'cursor',
          sessionId,
          x: message.x,
          y: message.y,
          space: message.space,
        } satisfies ServerMessage);
        for (const otherId of registry.sessionIdsOf(roomKey)) {
          const other = connections.get(otherId);
          if (
            other &&
            otherId !== sessionId &&
            other.ws.readyState === WebSocket.OPEN &&
            other.ws.bufferedAmount < MAX_BUFFERED_FOR_CURSOR
          ) {
            other.ws.send(payload);
          }
        }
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

  async function process(connection: Connection, raw: RawData): Promise<void> {
    let json: unknown;
    try {
      json = JSON.parse(raw.toString());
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
        fail(connection, CLOSE_PROTOCOL, 'join-required', 'A primeira mensagem deve ser join');
        return;
      }
      await handleJoin(connection, message);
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

  wss.on('connection', (ws: WebSocket, request: IncomingMessage) => {
    const connection: Connection = {
      ws,
      sessionId: randomUUID(),
      joined: false,
      alive: true,
      tokenIat: 0,
      canUnlockOthers: false,
      clientKey: '',
      projectName: '',
      projectId: '',
      restrictions: NO_LAYER_RESTRICTIONS,
      ip: clientIp(request, options.trustProxy),
      userAgent: typeof request.headers['user-agent'] === 'string' ? request.headers['user-agent'] : undefined,
      joinedAt: Date.now(),
      opCount: 0,
      lastCursorAt: 0,
      windowStart: Date.now(),
      windowCount: 0,
      queue: Promise.resolve(),
    };
    connections.set(connection.sessionId, connection);
    connection.joinTimer = setTimeout(() => {
      if (!connection.joined) {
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
      connection.queue = connection.queue
        .then(() => process(connection, raw))
        .catch((error: unknown) => {
          logger?.error({ err: error }, 'erro no canal de tempo real');
          if (ws.readyState === WebSocket.OPEN) {
            fail(connection, 1011, 'internal', 'Erro interno');
          }
        });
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

  return {
    attach(server: Server): void {
      attachedServer = server;
      server.on('upgrade', onUpgrade);
      heartbeat = setInterval(() => {
        for (const connection of connections.values()) {
          if (!connection.alive) {
            connection.ws.terminate();
            continue;
          }
          connection.alive = false;
          connection.ws.ping();
          if (connection.joined) {
            connection.queue = connection.queue.then(() => revalidate(connection)).catch((error: unknown) => {
              logger?.warn({ err: error }, 'falha ao reler permissoes do tempo real');
            });
          }
        }
      }, heartbeatMs);
      heartbeat.unref();
    },

    notifyDrawingUpdated({ tenantId, drawingId, kind, by }): void {
      broadcast(roomKeyFor(tenantId, drawingId), {
        t: 'drawing-updated',
        kind,
        at: new Date().toISOString(),
        by,
      });
    },

    async flushDrawing(tenantId: string, drawingId: string): Promise<void> {
      const room = liveRooms.get(roomKeyFor(tenantId, drawingId));
      if (room) {
        await liveRooms.flush(room);
      }
    },

    async resetDrawing({ tenantId, drawingId, document, cause, by }): Promise<void> {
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
    },

    async refreshProject(tenantId: string, projectId: string): Promise<void> {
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
    },

    dropDrawing(tenantId: string, drawingId: string): void {
      const key = roomKeyFor(tenantId, drawingId);
      liveRooms.drop(key);
      for (const sessionId of registry.sessionIdsOf(key)) {
        const connection = connections.get(sessionId);
        if (connection) {
          fail(connection, CLOSE_NOT_FOUND, 'not-found', 'Desenho removido');
        }
      }
    },

    async close(): Promise<void> {
      if (heartbeat) {
        clearInterval(heartbeat);
      }
      attachedServer?.off('upgrade', onUpgrade);
      // Grava o que ainda nao foi para o banco antes de derrubar as conexoes.
      await liveRooms.flushAll().catch((error: unknown) => logger?.error({ err: error }, 'falha ao gravar ao encerrar'));
      liveRooms.clear();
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
