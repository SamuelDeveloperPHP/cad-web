import { z } from 'zod';
import type { EntityLock, LockKind, Peer } from './rooms.js';
import { documentDeltaSchema, type JsonDocumentDelta } from './jsonDelta.js';
import type { LayerRestrictions } from '../rbac/layerRules.js';

/** Versao do protocolo de tempo real; entra na mensagem `welcome`. */
export const REALTIME_PROTOCOL_VERSION = 2;

/** Caminho do canal WebSocket (atras do proxy, junto da API). */
export const REALTIME_PATH = '/api/v1/realtime';

/** Limites defensivos do canal. */
export const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
/** Tamanho (em caracteres) de cada pedaco do retrato do desenho enviado a quem entra. */
export const SNAPSHOT_PART_CHARS = 512 * 1024;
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
    /** Identifica este navegador entre reconexoes (as operacoes repetidas depois de uma queda sao descartadas). */
    clientId: z.string().min(8).max(64),
  }),
  z.object({
    t: z.literal('op'),
    /** Numero da operacao neste cliente, crescente; volta em `ack`/`nack`. */
    ref: z.number().int().positive(),
    delta: documentDeltaSchema,
  }),
  z.object({ t: z.literal('save'), ref: z.number().int().nonnegative().optional() }),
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

/** O que mudou no desenho fora da edicao ao vivo e avisa os demais participantes. */
export type DrawingUpdateKind = 'commit' | 'merged';

/** Por que o servidor trocou o documento ao vivo inteiro: salvar por fora (REST) ou checkout de um commit. */
export type ResetCause = 'saved' | 'checkout';

export interface WireActor {
  userId: string;
  email: string;
}

export type NackReason = 'locked' | 'forbidden' | 'invalid' | 'too-large' | 'not-ready' | 'discipline';

/** Mensagens que o servidor envia. */
export type ServerMessage =
  | {
      t: 'welcome';
      v: number;
      you: WirePeer;
      peers: WirePeer[];
      locks: WireLock[];
      /** Revisao do documento ao vivo e ultima operacao deste cliente que o servidor ja aplicou. */
      live: { rev: number; lastRef: number };
      /** Camadas de outras disciplinas que esta pessoa nao pode alterar. */
      restrictions: LayerRestrictions;
    }
  | { t: 'restrictions'; restrictions: LayerRestrictions }
  | {
      t: 'snapshot-begin';
      reason: 'join' | 'reset';
      rev: number;
      lastRef: number;
      /** Quantidade de mensagens `snapshot` que vem a seguir. */
      parts: number;
      cause?: ResetCause;
      by?: WireActor;
      at?: string;
    }
  | { t: 'snapshot'; seq: number; data: string }
  | { t: 'remote-op'; rev: number; by: string; delta: JsonDocumentDelta }
  | { t: 'ack'; ref: number; rev: number }
  | { t: 'nack'; ref: number; reason: NackReason; message: string; ids?: string[] }
  | { t: 'saved'; ref?: number; at: string; rev: number }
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
