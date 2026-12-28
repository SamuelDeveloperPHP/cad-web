// Cliente da colaboração em tempo real (canal WebSocket da API): presença, cursores, bloqueio de entidades e o
// transporte da sincronização ao vivo do desenho (retrato, operações, confirmações). Sem React: a sessão guarda o
// estado, avisa os interessados (subscribe) e reconecta sozinha. O protocolo espelha
// apps/api/src/modules/realtime/protocol.ts (o front não importa o backend; os tipos são repetidos aqui).
import { NO_LAYER_RESTRICTIONS, type DocumentDelta, type LayerRestrictions } from "@cad-web/cad-core";

export type LockKind = "selection" | "manual";

export interface CollabPeer {
  sessionId: string;
  userId: string;
  email: string;
  color: string;
  canEdit: boolean;
  cursor: { x: number; y: number; space: string | null } | null;
}

export interface CollabLock {
  id: string;
  sessionId: string;
  userId: string;
  kind: LockKind;
}

// O que mudou no desenho: commit e merge chegam como aviso; salvar por fora e checkout trocam o documento ao vivo.
export type DrawingUpdateKind = "saved" | "commit" | "checkout" | "merged";

export type NackReason = "locked" | "forbidden" | "invalid" | "too-large" | "not-ready" | "discipline";

export interface LiveState {
  rev: number;
  lastRef: number;
}

export interface SnapshotBegin {
  reason: "join" | "reset";
  rev: number;
  lastRef: number;
  cause?: "saved" | "checkout";
  by?: { userId: string; email: string };
  at?: string;
}

// Quem recebe a sincronização ao vivo (o motor em liveSync.ts): a sessão só transporta.
export interface LiveHandler {
  // Conexão aceita (depois do welcome); o retrato chega em seguida.
  onWelcome(live: LiveState, canEdit: boolean): void;
  // Retrato completo do desenho (entrada ou troca do documento inteiro), já remontado.
  onSnapshot(begin: SnapshotBegin, text: string): void;
  onRemoteOp(message: { rev: number; by: string; delta: DocumentDelta }): void;
  onAck(message: { ref: number; rev: number }): void;
  onNack(message: { ref: number; reason: NackReason; message: string; ids?: string[] }): void;
  onSaved(message: { ref?: number; at: string; rev: number }): void;
  // A pessoa passou a (não) poder editar (mudança de papel).
  onPermission(canEdit: boolean): void;
  // A conexão caiu (a sessão reconecta sozinha) ou a sessão terminou.
  onDisconnected(): void;
}

export interface DrawingUpdateNotice {
  kind: DrawingUpdateKind;
  at: string;
  by: { userId: string; email: string };
}

export type CollabStatus = "idle" | "connecting" | "online" | "reconnecting" | "closed" | "error";

type ServerMessage =
  | { t: "welcome"; v: number; you: CollabPeer; peers: CollabPeer[]; locks: CollabLock[]; live: LiveState; restrictions?: LayerRestrictions }
  | { t: "restrictions"; restrictions: LayerRestrictions }
  | ({ t: "snapshot-begin"; parts: number } & SnapshotBegin)
  | { t: "snapshot"; seq: number; data: string }
  | { t: "remote-op"; rev: number; by: string; delta: DocumentDelta }
  | { t: "ack"; ref: number; rev: number }
  | { t: "nack"; ref: number; reason: NackReason; message: string; ids?: string[] }
  | { t: "saved"; ref?: number; at: string; rev: number }
  | { t: "peer-joined"; peer: CollabPeer }
  | { t: "peer-left"; sessionId: string }
  | { t: "peer-updated"; sessionId: string; canEdit: boolean }
  | { t: "cursor"; sessionId: string; x: number; y: number; space: string | null }
  | { t: "cursor-leave"; sessionId: string }
  | { t: "locks"; locked: CollabLock[]; unlocked: string[] }
  | { t: "lock-result"; ref?: number; granted: string[]; denied: Array<{ id: string; owner: CollabLock }>; reason?: "forbidden" | "limit" }
  | { t: "unlock-result"; ref?: number; released: string[] }
  | { t: "drawing-updated"; kind: DrawingUpdateKind; at: string; by: { userId: string; email: string } }
  | { t: "pong" }
  | { t: "error"; code: string; message: string };

// Subconjunto do WebSocket do navegador usado aqui (permite um socket falso nos testes).
export interface CollabSocket {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export interface CollaborationOptions {
  url: string;
  drawingId: string;
  // Lido a cada (re)conexão, para usar o token mais recente.
  getToken(): string | null;
  createSocket?(url: string): CollabSocket;
  // Identifica este navegador entre reconexões (o servidor descarta operações repetidas depois de uma queda).
  clientId?: string;
  // Intervalo mínimo entre cursores enviados.
  cursorIntervalMs?: number;
  // Cursor sem atualização por mais que isto some da tela.
  cursorTtlMs?: number;
  now?(): number;
}

const SOCKET_OPEN = 1;

// O retrato é entregue em pedaços; este limite protege contra um servidor que anuncie partes demais.
const MAX_SNAPSHOT_PARTS = 4096;

function newClientId(): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return `c-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

// Códigos de fechamento em que reconectar não adianta (token, acesso, protocolo, limite).
const FATAL_CLOSE_CODES = new Set([4400, 4401, 4403, 4404, 4429]);

const FATAL_MESSAGES: Record<number, string> = {
  4400: "Protocolo inválido.",
  4401: "Sessão expirada ou inválida: entre novamente.",
  4403: "Sem acesso a este desenho.",
  4404: "Desenho não encontrado.",
  4429: "Muitas sessões abertas para este usuário."
};

const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 15000;
const PING_INTERVAL_MS = 25000;
// Tamanho máximo de ids por mensagem de bloqueio (o servidor aceita bem mais; isto só limita o quadro).
const LOCK_CHUNK = 5000;

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) {
    return false;
  }

  for (const id of a) {
    if (!b.has(id)) {
      return false;
    }
  }

  return true;
}

// Uma sessão de colaboração em um desenho da nuvem.
export class CollaborationSession {
  private socket: CollabSocket | null = null;
  private listeners = new Set<() => void>();
  private versionCounter = 0;
  private statusValue: CollabStatus = "idle";
  private errorValue: string | null = null;
  private youValue: CollabPeer | null = null;
  // Fica durante as quedas de conexão: quem edita sem rede continua sob a mesma regra.
  private restrictionsValue: LayerRestrictions = NO_LAYER_RESTRICTIONS;
  private readonly peersMap = new Map<string, CollabPeer>();
  private readonly cursorSeen = new Map<string, number>();
  private readonly locksMap = new Map<string, CollabLock>();
  private noticeValue: DrawingUpdateNotice | null = null;
  private attempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  private lastCursorSent = 0;
  private lastCursorKey = "";
  private refCounter = 0;
  // O que o usuário quer ter bloqueado: seleção (automático) e bloqueios manuais.
  private selectionIds: ReadonlySet<string> = new Set();
  private readonly manualIds = new Set<string>();
  // O que já foi pedido ao servidor e confirmado como nosso.
  private readonly held = new Map<string, LockKind>();
  private denialListener: ((ids: ReadonlyArray<string>) => void) | null = null;
  private lastDenied: ReadonlyArray<CollabLock> = [];
  private lastLockReason: "forbidden" | "limit" | null = null;
  private liveHandler: LiveHandler | null = null;
  private incoming: { begin: SnapshotBegin; parts: number; chunks: string[] } | null = null;
  readonly clientId: string;

  constructor(private readonly options: CollaborationOptions) {
    this.clientId = options.clientId ?? newClientId();
  }

  // O motor de sincronização ao vivo (opcional: sem ele a sessão só faz presença e bloqueios).
  setLiveHandler(handler: LiveHandler | null): void {
    this.liveHandler = handler;
  }

  get live(): LiveHandler | null {
    return this.liveHandler;
  }

  // Avisa a interface de uma mudança que não veio do servidor (estado do motor, por exemplo).
  notifyChange(): void {
    this.bump();
  }

  get isOnline(): boolean {
    return this.statusValue === "online" && this.socket !== null && this.socket.readyState === SOCKET_OPEN;
  }

  // Envia uma operação (delta do documento); false quando não há conexão.
  sendOp(ref: number, delta: DocumentDelta): boolean {
    return this.send({ t: "op", ref, delta });
  }

  // Pede ao servidor que grave o documento ao vivo agora.
  sendSave(ref: number): boolean {
    return this.send({ t: "save", ref });
  }

  // Fecha a conexão e abre outra na hora (para sincronizar do zero depois de uma divergência).
  reconnectNow(): void {
    if (this.stopped || this.socket === null) {
      return;
    }

    const socket = this.socket;
    socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
    socket.close(4000, "resync");
    this.dropConnection();
    this.attempts = 0;
    this.statusValue = "reconnecting";
    this.bump();
    this.open("reconnecting");
  }

  // Limpa o que depende da conexão (participantes, bloqueios, retrato em andamento).
  private dropConnection(): void {
    this.socket = null;
    this.clearTimers();
    this.peersMap.clear();
    this.locksMap.clear();
    this.held.clear();
    this.youValue = null;
    this.incoming = null;
    this.rebuildOthers();
    this.liveHandler?.onDisconnected();
  }

  // --- Leitura (para a interface) ---

  get version(): number {
    return this.versionCounter;
  }

  get status(): CollabStatus {
    return this.statusValue;
  }

  get error(): string | null {
    return this.errorValue;
  }

  get you(): CollabPeer | null {
    return this.youValue;
  }

  get canEdit(): boolean {
    return this.youValue?.canEdit ?? false;
  }

  // Camadas de outras disciplinas, que esta pessoa vê mas não altera.
  get restrictions(): LayerRestrictions {
    return this.restrictionsValue;
  }

  get peers(): ReadonlyArray<CollabPeer> {
    return [...this.peersMap.values()];
  }

  get notice(): DrawingUpdateNotice | null {
    return this.noticeValue;
  }

  get locks(): ReadonlyMap<string, CollabLock> {
    return this.locksMap;
  }

  // Bloqueios de outras sessões: é o que impede editar.
  get lockedByOthers(): ReadonlyMap<string, CollabLock> {
    return this.othersCache.map;
  }

  private othersCache: { stamp: number; map: Map<string, CollabLock> } = { stamp: -1, map: new Map() };
  private locksStamp = 0;

  private rebuildOthers(): void {
    const me = this.youValue?.sessionId;
    const map = new Map<string, CollabLock>();

    for (const lock of this.locksMap.values()) {
      if (lock.sessionId !== me) {
        map.set(lock.id, lock);
      }
    }

    this.othersCache = { stamp: ++this.locksStamp, map };
  }

  // Bloqueios próprios confirmados pelo servidor.
  get heldIds(): ReadonlyMap<string, LockKind> {
    return this.held;
  }

  peerBySession(sessionId: string): CollabPeer | undefined {
    return this.peersMap.get(sessionId);
  }

  // Cursores recentes de quem está no mesmo espaço (null = Modelo; senão o id do layout).
  visibleCursors(space: string | null): CollabPeer[] {
    const ttl = this.options.cursorTtlMs ?? 10000;
    const now = (this.options.now ?? Date.now)();

    return [...this.peersMap.values()].filter((peer) => {
      const seen = this.cursorSeen.get(peer.sessionId);
      return peer.cursor !== null && peer.cursor.space === space && seen !== undefined && now - seen <= ttl;
    });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getVersion = (): number => this.versionCounter;

  // Chamado quando o servidor nega bloqueios (ex.: alguém selecionou antes): a interface tira da seleção.
  onDenied(listener: ((ids: ReadonlyArray<string>) => void) | null): void {
    this.denialListener = listener;
  }

  // --- Ciclo de vida ---

  connect(): void {
    this.stopped = false;
    this.open("connecting");
  }

  disconnect(): void {
    this.stopped = true;
    this.clearTimers();
    const socket = this.socket;
    this.socket = null;

    if (socket !== null) {
      socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
      socket.close(1000, "leave");
    }

    this.statusValue = "closed";
    this.peersMap.clear();
    this.locksMap.clear();
    this.held.clear();
    this.incoming = null;
    this.rebuildOthers();
    this.liveHandler?.onDisconnected();
    this.bump();
  }

  private open(status: CollabStatus): void {
    const token = this.options.getToken();

    if (token === null) {
      this.fail("Faça login para colaborar.");
      return;
    }

    this.statusValue = status;
    this.errorValue = null;
    this.bump();

    const create = this.options.createSocket ?? ((url: string) => new WebSocket(url) as unknown as CollabSocket);
    const socket = create(this.options.url);
    this.socket = socket;

    socket.onopen = () => {
      socket.send(JSON.stringify({ t: "join", token, drawingId: this.options.drawingId, clientId: this.clientId }));
    };
    socket.onmessage = (event) => {
      if (typeof event.data !== "string") {
        return;
      }

      try {
        this.handle(JSON.parse(event.data) as ServerMessage);
      } catch {
        // Mensagem malformada do servidor é ignorada.
      }
    };
    socket.onclose = (event) => {
      if (this.socket !== socket) {
        return;
      }

      this.dropConnection();

      if (this.stopped) {
        return;
      }

      if (FATAL_CLOSE_CODES.has(event.code)) {
        this.fail(FATAL_MESSAGES[event.code] ?? "Conexão encerrada.");
        return;
      }

      this.statusValue = "reconnecting";
      this.bump();
      const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** this.attempts);
      this.attempts += 1;
      this.reconnectTimer = setTimeout(() => this.open("reconnecting"), delay);
    };
    socket.onerror = () => {
      // O onclose que se segue trata a reconexão.
    };
  }

  private fail(message: string): void {
    this.stopped = true;
    this.statusValue = "error";
    this.errorValue = message;
    this.bump();
  }

  private clearTimers(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private send(message: unknown): boolean {
    if (this.socket !== null && this.socket.readyState === SOCKET_OPEN && this.statusValue === "online") {
      this.socket.send(JSON.stringify(message));
      return true;
    }

    return false;
  }

  private bump(): void {
    this.versionCounter += 1;
    this.listeners.forEach((listener) => listener());
  }

  // --- Mensagens do servidor ---

  private handle(message: ServerMessage): void {
    switch (message.t) {
      case "welcome": {
        this.attempts = 0;
        this.youValue = message.you;
        this.restrictionsValue = message.restrictions ?? NO_LAYER_RESTRICTIONS;
        this.peersMap.clear();
        this.locksMap.clear();
        message.peers.forEach((peer) => this.setPeer(peer));
        message.locks.forEach((lock) => this.locksMap.set(lock.id, lock));
        this.statusValue = "online";
        this.held.clear();
        this.rebuildOthers();
        this.pingTimer = setInterval(() => this.send({ t: "ping" }), PING_INTERVAL_MS);
        // Depois de reconectar, pede de novo o que o usuário queria bloqueado.
        this.syncLocks();
        this.liveHandler?.onWelcome(message.live, message.you.canEdit);
        break;
      }
      case "restrictions":
        this.restrictionsValue = message.restrictions;
        // O que deixou de ser de outra disciplina pode voltar a ser travado pela seleção.
        this.syncLocks();
        break;
      case "snapshot-begin": {
        const { t: _t, parts, ...begin } = message;

        if (parts > MAX_SNAPSHOT_PARTS) {
          this.reconnectNow();
          return;
        }

        this.incoming = { begin, parts, chunks: [] };

        if (parts === 0) {
          this.finishSnapshot();
        }

        break;
      }
      case "snapshot": {
        if (this.incoming !== null && message.seq === this.incoming.chunks.length && typeof message.data === "string") {
          this.incoming.chunks.push(message.data);

          if (this.incoming.chunks.length >= this.incoming.parts) {
            this.finishSnapshot();
          }
        }

        break;
      }
      case "remote-op":
        this.liveHandler?.onRemoteOp(message);
        break;
      case "ack":
        this.liveHandler?.onAck(message);
        break;
      case "nack":
        this.liveHandler?.onNack(message);
        break;
      case "saved":
        this.liveHandler?.onSaved(message);
        break;
      case "peer-joined":
        this.setPeer(message.peer);
        break;
      case "peer-left": {
        this.peersMap.delete(message.sessionId);
        this.cursorSeen.delete(message.sessionId);
        break;
      }
      case "peer-updated": {
        if (message.sessionId === this.youValue?.sessionId && this.youValue !== null) {
          this.youValue = { ...this.youValue, canEdit: message.canEdit };

          if (!message.canEdit) {
            this.held.clear();
          } else {
            this.syncLocks();
          }

          this.liveHandler?.onPermission(message.canEdit);
        }

        const peer = this.peersMap.get(message.sessionId);

        if (peer !== undefined) {
          this.peersMap.set(message.sessionId, { ...peer, canEdit: message.canEdit });
        }

        break;
      }
      case "cursor": {
        const peer = this.peersMap.get(message.sessionId);

        if (peer !== undefined) {
          this.peersMap.set(message.sessionId, { ...peer, cursor: { x: message.x, y: message.y, space: message.space } });
          this.cursorSeen.set(message.sessionId, (this.options.now ?? Date.now)());
        }

        break;
      }
      case "cursor-leave": {
        const peer = this.peersMap.get(message.sessionId);

        if (peer !== undefined) {
          this.peersMap.set(message.sessionId, { ...peer, cursor: null });
        }

        break;
      }
      case "locks": {
        const me = this.youValue?.sessionId;

        for (const lock of message.locked) {
          this.locksMap.set(lock.id, lock);

          if (lock.sessionId === me) {
            this.held.set(lock.id, lock.kind);
          }
        }

        for (const id of message.unlocked) {
          this.locksMap.delete(id);
          this.held.delete(id);
        }

        this.rebuildOthers();
        // Bloqueio liberado à força ou por mudança de papel: se ainda é desejado, tenta de novo.
        if (message.unlocked.length > 0) {
          this.syncLocks();
        }
        break;
      }
      case "lock-result": {
        this.lastLockReason = message.reason ?? null;
        this.lastDenied = message.denied.map((denial) => denial.owner);

        for (const id of message.granted) {
          if (!this.held.has(id)) {
            this.held.set(id, this.wantedKind(id) ?? "selection");
          }
        }

        if (message.denied.length > 0) {
          const ids = message.denied.map((denial) => denial.id);

          for (const denial of message.denied) {
            this.locksMap.set(denial.id, denial.owner);
            this.manualIds.delete(denial.id);
          }

          this.selectionIds = new Set([...this.selectionIds].filter((id) => !ids.includes(id)));
          this.rebuildOthers();
          this.denialListener?.(ids);
        }

        break;
      }
      case "unlock-result":
        break;
      case "drawing-updated":
        if (message.by.userId !== this.youValue?.userId) {
          this.noticeValue = { kind: message.kind, at: message.at, by: message.by };
        }

        break;
      case "pong":
        break;
      case "error":
        // Erros fatais chegam também como fechamento do socket; aqui só os não fatais.
        break;
    }

    this.bump();
  }

  // Junta os pedaços do retrato e entrega ao motor; a troca do documento por outra pessoa também vira aviso.
  private finishSnapshot(): void {
    const incoming = this.incoming;
    this.incoming = null;

    if (incoming === null) {
      return;
    }

    const { begin } = incoming;

    if (begin.reason === "reset" && begin.cause !== undefined && begin.by !== undefined && begin.by.userId !== this.youValue?.userId) {
      this.noticeValue = { kind: begin.cause, at: begin.at ?? new Date().toISOString(), by: begin.by };
    }

    this.liveHandler?.onSnapshot(begin, incoming.chunks.join(""));
  }

  private setPeer(peer: CollabPeer): void {
    this.peersMap.set(peer.sessionId, peer);

    if (peer.cursor !== null) {
      this.cursorSeen.set(peer.sessionId, (this.options.now ?? Date.now)());
    }
  }

  dismissNotice(): void {
    if (this.noticeValue !== null) {
      this.noticeValue = null;
      this.bump();
    }
  }

  get lastDeniedOwners(): ReadonlyArray<CollabLock> {
    return this.lastDenied;
  }

  get lastReason(): "forbidden" | "limit" | null {
    return this.lastLockReason;
  }

  // --- Cursor ---

  sendCursor(x: number, y: number, space: string | null): void {
    const now = (this.options.now ?? Date.now)();
    const interval = this.options.cursorIntervalMs ?? 40;

    if (now - this.lastCursorSent < interval) {
      return;
    }

    const key = `${x}|${y}|${space ?? ""}`;

    if (key === this.lastCursorKey) {
      return;
    }

    if (this.send({ t: "cursor", x, y, space })) {
      this.lastCursorSent = now;
      this.lastCursorKey = key;
    }
  }

  leaveCursor(): void {
    this.lastCursorKey = "";

    if (this.send({ t: "cursor-leave" })) {
      this.lastCursorSent = 0;
    }
  }

  // --- Bloqueios ---

  // A seleção atual vira bloqueio automático (os que o usuário já tem de forma manual continuam).
  setSelection(ids: ReadonlyArray<string>): void {
    const next = new Set(ids);

    if (sameSet(next, this.selectionIds)) {
      return;
    }

    this.selectionIds = next;
    this.syncLocks();
  }

  // Bloqueia de forma explícita (permanece mesmo sem seleção, até liberar).
  lockManual(ids: ReadonlyArray<string>): void {
    ids.forEach((id) => this.manualIds.add(id));
    this.syncLocks();
  }

  unlockManual(ids?: ReadonlyArray<string>): void {
    if (ids === undefined) {
      this.manualIds.clear();
    } else {
      ids.forEach((id) => this.manualIds.delete(id));
    }

    this.syncLocks();
  }

  // Libera bloqueios de outras sessões (exige papel de manutenção no servidor).
  forceUnlock(ids: ReadonlyArray<string>): void {
    for (let start = 0; start < ids.length; start += LOCK_CHUNK) {
      this.send({ t: "unlock", ids: ids.slice(start, start + LOCK_CHUNK), force: true, ref: ++this.refCounter });
    }
  }

  get manualCount(): number {
    return this.manualIds.size;
  }

  hasManual(id: string): boolean {
    return this.manualIds.has(id);
  }

  private wantedKind(id: string): LockKind | null {
    if (this.manualIds.has(id)) {
      return "manual";
    }

    return this.selectionIds.has(id) ? "selection" : null;
  }

  // Compara o que se quer com o que o servidor já confirmou e envia só a diferença.
  private syncLocks(): void {
    if (this.statusValue !== "online" || !this.canEdit) {
      return;
    }

    const toLock = new Map<LockKind, string[]>();
    const toUnlock: string[] = [];
    const wanted = new Map<string, LockKind>();

    for (const id of this.selectionIds) {
      wanted.set(id, "selection");
    }

    for (const id of this.manualIds) {
      wanted.set(id, "manual");
    }

    for (const [id, kind] of wanted) {
      if (this.locksMap.get(id)?.sessionId !== undefined && this.locksMap.get(id)?.sessionId !== this.youValue?.sessionId) {
        // Já é de outra pessoa: o servidor negaria; a interface tira da seleção.
        continue;
      }

      if (this.held.get(id) !== kind) {
        const list = toLock.get(kind) ?? [];
        list.push(id);
        toLock.set(kind, list);
      }
    }

    for (const id of this.held.keys()) {
      if (!wanted.has(id)) {
        toUnlock.push(id);
      }
    }

    for (const [kind, ids] of toLock) {
      for (let start = 0; start < ids.length; start += LOCK_CHUNK) {
        this.send({ t: "lock", ids: ids.slice(start, start + LOCK_CHUNK), kind, ref: ++this.refCounter });
      }
    }

    for (let start = 0; start < toUnlock.length; start += LOCK_CHUNK) {
      const chunk = toUnlock.slice(start, start + LOCK_CHUNK);
      this.send({ t: "unlock", ids: chunk, ref: ++this.refCounter });
      chunk.forEach((id) => this.held.delete(id));
    }
  }
}
