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
import {
  MAX_MESSAGE_BYTES,
  REALTIME_PATH,
  REALTIME_PROTOCOL_VERSION,
  clientMessageSchema,
  toWireLock,
  toWirePeer,
  type ClientMessage,
  type DrawingUpdateKind,
  type ServerMessage,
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
}

export interface RealtimeOptions {
  db: AppDatabase;
  jwtSecret: string;
  logger?: Logger;
  /** Origens aceitas no handshake; ausente aceita qualquer uma (dev/testes). */
  allowedOrigins?: readonly string[];
  /** Tempo maximo entre abrir o socket e o `join`. */
  joinTimeoutMs?: number;
  /** Intervalo do ping de vida (e da releitura de permissoes). */
  heartbeatMs?: number;
  /** Maximo de sessoes simultaneas por usuario. */
  maxSessionsPerUser?: number;
}

export interface RealtimeHub extends RealtimeNotifier {
  /** Passa a atender o caminho de tempo real no servidor HTTP. */
  attach(server: Server): void;
  /** Encerra todas as conexoes e para os temporizadores. */
  close(): Promise<void>;
  /** Contagens para diagnostico e testes. */
  stats(): { sessions: number; rooms: number };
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
    // O socket pode ter caido enquanto o banco respondia.
    if (connection.ws.readyState !== WebSocket.OPEN) {
      return;
    }

    if (connection.joinTimer) {
      clearTimeout(connection.joinTimer);
      delete connection.joinTimer;
    }
    const roomKey = roomKeyFor(user.tenantId, message.drawingId);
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

    send(connection, {
      t: 'welcome',
      v: REALTIME_PROTOCOL_VERSION,
      you: toWirePeer(joined.peer),
      peers: joined.peers.map(toWirePeer),
      locks: joined.locks.map(toWireLock),
    });
    broadcast(roomKey, { t: 'peer-joined', peer: toWirePeer(joined.peer) }, connection.sessionId);
  }

  function handleMessage(connection: Connection, message: ClientMessage): void {
    const roomKey = connection.roomKey!;
    const sessionId = connection.sessionId;
    switch (message.t) {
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
        const outcome = registry.lock(sessionId, message.ids, message.kind);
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
    handleMessage(connection, message);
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

  wss.on('connection', (ws: WebSocket) => {
    const connection: Connection = {
      ws,
      sessionId: randomUUID(),
      joined: false,
      alive: true,
      tokenIat: 0,
      canUnlockOthers: false,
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

    async close(): Promise<void> {
      if (heartbeat) {
        clearInterval(heartbeat);
      }
      attachedServer?.off('upgrade', onUpgrade);
      for (const connection of connections.values()) {
        connection.ws.terminate();
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },

    stats(): { sessions: number; rooms: number } {
      return { sessions: connections.size, rooms: registry.roomCount };
    },
  };
}
