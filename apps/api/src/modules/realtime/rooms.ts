/**
 * Nucleo puro da colaboracao em tempo real (sem rede, banco nem Express): salas
 * por desenho, presenca dos participantes e bloqueio de entidades por sessao.
 *
 * Uma sala reune quem esta com o mesmo desenho (e a mesma branch) aberto. O
 * bloqueio e por entidade e pertence a uma sessao (uma aba do navegador): quem
 * tem o bloqueio edita, os demais so veem. Ao sair, a sessao libera tudo.
 */

/** Tipos de bloqueio: seguindo a selecao do usuario ou pedido de forma explicita. */
export const LOCK_KINDS = ['selection', 'manual'] as const;
export type LockKind = (typeof LOCK_KINDS)[number];

/** Cores das presencas, escolhidas pela menos usada na sala. */
export const PRESENCE_COLORS = [
  '#e6194b',
  '#3cb44b',
  '#4363d8',
  '#f58231',
  '#911eb4',
  '#0aa6b8',
  '#d81b9b',
  '#8a6d00',
  '#7a8c00',
  '#00755e',
  '#7a3b00',
  '#5b5b99',
] as const;

/** Limite de bloqueios por sessao (um desenho de 70 mil objetos cabe com folga). */
export const MAX_LOCKS_PER_SESSION = 100_000;

/** Posicao do cursor de um participante, no espaco em que ele trabalha. */
export interface CursorPosition {
  x: number;
  y: number;
  /** null = Modelo; senao o id do layout. */
  space: string | null;
}

/** Quem esta na sala, como os demais participantes o enxergam. */
export interface Peer {
  sessionId: string;
  userId: string;
  email: string;
  color: string;
  /** Pode editar (e portanto bloquear entidades). */
  canEdit: boolean;
  cursor: CursorPosition | null;
}

/** Um bloqueio ativo. */
export interface EntityLock {
  id: string;
  sessionId: string;
  userId: string;
  kind: LockKind;
}

/** Entidade que nao foi bloqueada porque ja pertence a outra sessao. */
export interface LockDenial {
  id: string;
  owner: EntityLock;
}

export interface LockOutcome {
  /** Ids que agora pertencem a sessao (novos ou ja dela). */
  granted: string[];
  denied: LockDenial[];
  /** Bloqueios novos ou com tipo alterado, para avisar a sala. */
  changed: EntityLock[];
}

export interface JoinInput {
  sessionId: string;
  userId: string;
  email: string;
  canEdit: boolean;
}

interface Room {
  key: string;
  peers: Map<string, Peer>;
  locks: Map<string, EntityLock>;
}

/** Registro de todas as salas em memoria. */
export class RoomRegistry {
  private readonly rooms = new Map<string, Room>();
  private readonly roomOfSession = new Map<string, string>();
  private readonly lockCount = new Map<string, number>();

  /** Quantidade de salas ativas (diagnostico e testes). */
  get roomCount(): number {
    return this.rooms.size;
  }

  /** Entra na sala; devolve o participante, quem ja estava e os bloqueios vigentes. */
  join(roomKey: string, input: JoinInput): { peer: Peer; peers: Peer[]; locks: EntityLock[] } {
    if (this.roomOfSession.has(input.sessionId)) {
      throw new Error('Sessao ja esta em uma sala');
    }
    let room = this.rooms.get(roomKey);
    if (!room) {
      room = { key: roomKey, peers: new Map(), locks: new Map() };
      this.rooms.set(roomKey, room);
    }
    const others = [...room.peers.values()];
    const peer: Peer = {
      sessionId: input.sessionId,
      userId: input.userId,
      email: input.email,
      color: this.pickColor(room, input.userId),
      canEdit: input.canEdit,
      cursor: null,
    };
    room.peers.set(peer.sessionId, peer);
    this.roomOfSession.set(peer.sessionId, roomKey);
    this.lockCount.set(peer.sessionId, 0);
    return { peer, peers: others, locks: [...room.locks.values()] };
  }

  /** Sai da sala liberando os bloqueios; devolve o que mudou para avisar os demais. */
  leave(sessionId: string): { roomKey: string; peer: Peer; released: string[] } | null {
    const room = this.roomOf(sessionId);
    if (!room) {
      return null;
    }
    const peer = room.peers.get(sessionId)!;
    const released = this.releaseWhere(room, (lock) => lock.sessionId === sessionId);
    room.peers.delete(sessionId);
    this.roomOfSession.delete(sessionId);
    this.lockCount.delete(sessionId);
    if (room.peers.size === 0) {
      this.rooms.delete(room.key);
    }
    return { roomKey: room.key, peer, released };
  }

  /** Participantes de uma sala. */
  peersOf(roomKey: string): Peer[] {
    return [...(this.rooms.get(roomKey)?.peers.values() ?? [])];
  }

  /** Bloqueios de uma sala. */
  locksOf(roomKey: string): EntityLock[] {
    return [...(this.rooms.get(roomKey)?.locks.values() ?? [])];
  }

  /** Sala em que a sessao esta (ou undefined). */
  roomKeyOf(sessionId: string): string | undefined {
    return this.roomOfSession.get(sessionId);
  }

  /** Sessoes de uma sala (para difundir mensagens). */
  sessionIdsOf(roomKey: string): string[] {
    return [...(this.rooms.get(roomKey)?.peers.keys() ?? [])];
  }

  peerOf(sessionId: string): Peer | undefined {
    return this.roomOf(sessionId)?.peers.get(sessionId);
  }

  /** Atualiza o cursor; devolve o participante ou undefined se a sessao nao esta em sala. */
  setCursor(sessionId: string, cursor: CursorPosition | null): Peer | undefined {
    const peer = this.peerOf(sessionId);
    if (peer) {
      peer.cursor = cursor;
    }
    return peer;
  }

  /**
   * Bloqueia entidades para a sessao. Quem ja e dono apenas troca o tipo; quem
   * pertence a outra sessao entra em `denied`. Sem permissao de edicao nada e bloqueado.
   */
  lock(sessionId: string, ids: readonly string[], kind: LockKind): LockOutcome & { forbidden: boolean; limited: boolean } {
    const room = this.roomOf(sessionId);
    const peer = room?.peers.get(sessionId);
    const outcome = { granted: [] as string[], denied: [] as LockDenial[], changed: [] as EntityLock[] };
    if (!room || !peer || !peer.canEdit) {
      return { ...outcome, forbidden: true, limited: false };
    }
    let limited = false;
    let count = this.lockCount.get(sessionId) ?? 0;
    for (const id of new Set(ids)) {
      const current = room.locks.get(id);
      if (current && current.sessionId !== sessionId) {
        outcome.denied.push({ id, owner: current });
        continue;
      }
      if (current) {
        outcome.granted.push(id);
        if (current.kind !== kind) {
          current.kind = kind;
          outcome.changed.push({ ...current });
        }
        continue;
      }
      if (count >= MAX_LOCKS_PER_SESSION) {
        limited = true;
        continue;
      }
      const created: EntityLock = { id, sessionId, userId: peer.userId, kind };
      room.locks.set(id, created);
      count += 1;
      outcome.granted.push(id);
      outcome.changed.push({ ...created });
    }
    this.lockCount.set(sessionId, count);
    return { ...outcome, forbidden: false, limited };
  }

  /** Ids travados por esta sessao. */
  lockedBy(sessionId: string): string[] {
    return [...(this.roomOf(sessionId)?.locks.values() ?? [])]
      .filter((lock) => lock.sessionId === sessionId)
      .map((lock) => lock.id);
  }

  /** Dos ids informados, os que estao bloqueados por outra sessao (a sessao `sessionId` nao conta). */
  lockedByOthers(sessionId: string, ids: Iterable<string>): string[] {
    const room = this.roomOf(sessionId);
    if (!room || room.locks.size === 0) {
      return [];
    }
    const blocked: string[] = [];
    for (const id of ids) {
      const lock = room.locks.get(id);
      if (lock && lock.sessionId !== sessionId) {
        blocked.push(id);
      }
    }
    return blocked;
  }

  /**
   * Libera bloqueios da propria sessao (todos, se `ids` for omitido). Com `force`,
   * libera tambem os de outras sessoes — quem chama ja checou a permissao.
   */
  unlock(sessionId: string, ids: readonly string[] | undefined, force: boolean): string[] {
    const room = this.roomOf(sessionId);
    if (!room) {
      return [];
    }
    const wanted = ids === undefined ? undefined : new Set(ids);
    return this.releaseWhere(
      room,
      (lock) =>
        (wanted === undefined ? lock.sessionId === sessionId : wanted.has(lock.id)) &&
        (force || lock.sessionId === sessionId),
    );
  }

  /** Muda a permissao de edicao de uma sessao; ao perder, libera os bloqueios dela. */
  setCanEdit(sessionId: string, canEdit: boolean): string[] {
    const room = this.roomOf(sessionId);
    const peer = room?.peers.get(sessionId);
    if (!room || !peer) {
      return [];
    }
    peer.canEdit = canEdit;
    return canEdit ? [] : this.releaseWhere(room, (lock) => lock.sessionId === sessionId);
  }

  private roomOf(sessionId: string): Room | undefined {
    const key = this.roomOfSession.get(sessionId);
    return key === undefined ? undefined : this.rooms.get(key);
  }

  private releaseWhere(room: Room, predicate: (lock: EntityLock) => boolean): string[] {
    const released: string[] = [];
    for (const lock of room.locks.values()) {
      if (predicate(lock)) {
        released.push(lock.id);
      }
    }
    for (const id of released) {
      const lock = room.locks.get(id)!;
      room.locks.delete(id);
      this.lockCount.set(lock.sessionId, Math.max(0, (this.lockCount.get(lock.sessionId) ?? 1) - 1));
    }
    return released;
  }

  /** O mesmo usuario mantem a mesma cor em varias abas; usuarios novos pegam a menos usada. */
  private pickColor(room: Room, userId: string): string {
    const used = new Map<string, number>();
    for (const peer of room.peers.values()) {
      if (peer.userId === userId) {
        return peer.color;
      }
      used.set(peer.color, (used.get(peer.color) ?? 0) + 1);
    }
    let best: string = PRESENCE_COLORS[0];
    let bestUse = Number.POSITIVE_INFINITY;
    for (const color of PRESENCE_COLORS) {
      const use = used.get(color) ?? 0;
      if (use < bestUse) {
        best = color;
        bestUse = use;
      }
    }
    return best;
  }
}
