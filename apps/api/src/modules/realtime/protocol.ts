import { z } from 'zod';
import type { EntityLock, LockKind, Peer } from './rooms.js';

/** Versao do protocolo de tempo real; entra na mensagem `welcome`. */
export const REALTIME_PROTOCOL_VERSION = 1;

/** Caminho do canal WebSocket (atras do proxy, junto da API). */
export const REALTIME_PATH = '/api/v1/realtime';

/** Limites defensivos do canal. */
export const MAX_MESSAGE_BYTES = 4 * 1024 * 1024;
export const MAX_IDS_PER_MESSAGE = 100_000;

const entityId = z.string().min(1).max(120);
const space = z.string().min(1).max(120).nullable();
const finite = z.number().finite();

/** Mensagens que o cliente envia. A primeira precisa ser `join`. */
export const clientMessageSchema = z.discriminatedUnion('t', [
  z.object({
    t: z.literal('join'),
    token: z.string().min(1).max(4096),
    drawingId: z.string().uuid(),
  }),
  z.object({ t: z.literal('cursor'), x: finite, y: finite, space }),
  z.object({ t: z.literal('cursor-leave') }),
  z.object({
    t: z.literal('lock'),
    ids: z.array(entityId).min(1).max(MAX_IDS_PER_MESSAGE),
    kind: z.enum(['selection', 'manual']),
    /** Eco devolvido em `lock-result`, para o cliente casar pedido e resposta. */
    ref: z.number().int().nonnegative().optional(),
  }),
  z.object({
    t: z.literal('unlock'),
    /** Omitido = todos os bloqueios da sessao. */
    ids: z.array(entityId).min(1).max(MAX_IDS_PER_MESSAGE).optional(),
    /** Libera tambem os de outras sessoes (exige permissao de manutencao). */
    force: z.boolean().optional(),
    ref: z.number().int().nonnegative().optional(),
  }),
  z.object({ t: z.literal('ping') }),
]);

export type ClientMessage = z.infer<typeof clientMessageSchema>;

/** Participante serializado para o cliente. */
export interface WirePeer {
  sessionId: string;
  userId: string;
  email: string;
  color: string;
  canEdit: boolean;
  cursor: { x: number; y: number; space: string | null } | null;
}

export interface WireLock {
  id: string;
  sessionId: string;
  userId: string;
  kind: LockKind;
}

/** O que mudou no desenho e avisa os demais participantes. */
export type DrawingUpdateKind = 'saved' | 'commit' | 'checkout' | 'merged';

/** Mensagens que o servidor envia. */
export type ServerMessage =
  | {
      t: 'welcome';
      v: number;
      you: WirePeer;
      peers: WirePeer[];
      locks: WireLock[];
    }
  | { t: 'peer-joined'; peer: WirePeer }
  | { t: 'peer-left'; sessionId: string }
  | { t: 'peer-updated'; sessionId: string; canEdit: boolean }
  | { t: 'cursor'; sessionId: string; x: number; y: number; space: string | null }
  | { t: 'cursor-leave'; sessionId: string }
  | { t: 'locks'; locked: WireLock[]; unlocked: string[] }
  | {
      t: 'lock-result';
      ref?: number;
      granted: string[];
      denied: Array<{ id: string; owner: WireLock }>;
      reason?: 'forbidden' | 'limit';
    }
  | { t: 'unlock-result'; ref?: number; released: string[] }
  | {
      t: 'drawing-updated';
      kind: DrawingUpdateKind;
      at: string;
      by: { userId: string; email: string };
    }
  | { t: 'pong' }
  | { t: 'error'; code: string; message: string };

export function toWirePeer(peer: Peer): WirePeer {
  return {
    sessionId: peer.sessionId,
    userId: peer.userId,
    email: peer.email,
    color: peer.color,
    canEdit: peer.canEdit,
    cursor: peer.cursor ? { ...peer.cursor } : null,
  };
}

export function toWireLock(lock: EntityLock): WireLock {
  return { id: lock.id, sessionId: lock.sessionId, userId: lock.userId, kind: lock.kind };
}
