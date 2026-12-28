// Motor da sincronização ao vivo do desenho (cliente). Sem React nem rede própria: recebe do transporte
// (CollaborationSession) o retrato inicial, as operações das outras pessoas e as confirmações das próprias, e
// mantém o histórico local (CommandHistory) coerente com o servidor.
//
// Modelo (o mesmo de um "cliente otimista" com servidor sequenciador):
//   - `shadow` é a réplica do documento do servidor, na última revisão que este cliente conhece;
//   - `pending` são as operações locais já aplicadas na tela e ainda não confirmadas (`ack`);
//   - o documento visível é sempre `pending` aplicado sobre `shadow`; quando algo de fora muda `shadow`
//     (operação de outra pessoa, retrato, recusa), o visível é recalculado e entregue ao histórico por
//     `applyExternal` (sem gerar evento nem operação);
//   - o servidor aplica as operações na ordem de chegada com a mesma semântica de delta do kernel, então todos
//     convergem para o mesmo documento. Itens são independentes: o último a escrever vence, por item.
import {
  SESSION_DOCUMENT_FIELDS,
  applyDocumentDelta,
  diffDocumentDelta,
  isEmptyDocumentDelta,
  splitDocumentDelta,
  type CadCommand,
  type CadDocument,
  type CommandHistory,
  type DocumentDelta,
  type HistoryChange
} from "@cad-web/cad-core";
import { checkLiveDelta, liveDeltaFromWire, liveDeltaToWire, liveDocumentFromWire } from "@cad-web/cad-io";
import type { LiveHandler, LiveState, NackReason, SnapshotBegin } from "./collaboration";

export type LiveStatus = "connecting" | "synced" | "syncing" | "offline" | "error";

// Por que o documento visível mudou por causa de fora (a interface decide como mostrar).
export type LiveChangeReason = "remote" | "snapshot" | "reset" | "rejected";

// O que o motor precisa do transporte.
export interface LiveTransport {
  sendOp(ref: number, delta: DocumentDelta): boolean;
  sendSave(ref: number): boolean;
  // Fecha a conexão e abre outra (sincronizar do zero depois de uma divergência).
  reconnectNow(): void;
}

export interface LiveSyncOptions {
  // O histórico do desenho (o do nível de cima, nunca o de um bloco em edição).
  history: CommandHistory;
  transport: LiveTransport;
  // O documento visível mudou por causa de fora e já está no histórico.
  onDocument(document: CadDocument, reason: LiveChangeReason): void;
  onNotice?(message: string): void;
  // O estado do motor mudou (status, pendências, erro).
  onChange?(): void;
  // Tamanho máximo (JSON) de cada operação enviada; deltas maiores viram várias operações.
  maxChunkBytes?: number;
  // Acima disto o motor recusa novos comandos (sem conexão, ou rede lenta demais).
  maxPendingOps?: number;
  maxPendingBytes?: number;
  // Tempo máximo esperando a confirmação de salvar / do fim das pendências.
  timeoutMs?: number;
}

interface PendingOp {
  readonly ref: number;
  // Formato do arquivo (o que viaja) e formato do documento em memória (o que se aplica aqui).
  readonly wire: DocumentDelta;
  readonly local: DocumentDelta;
  readonly bytes: number;
  readonly command: CadCommand | undefined;
  sent: boolean;
}

interface Waiter {
  resolve(value: { at: string; rev: number }): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_CHUNK_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_PENDING_OPS = 200;
const DEFAULT_MAX_PENDING_BYTES = 20 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15000;

const NACK_TEXT: Record<NackReason, string> = {
  locked: "Alteração recusada: a entidade está em uso por outra pessoa.",
  forbidden: "Alteração recusada: você não tem permissão para editar este desenho.",
  invalid: "Alteração recusada pelo servidor (dados inválidos).",
  "too-large": "Alteração recusada: grande demais para enviar.",
  "not-ready": "Alteração recusada: o desenho ainda não estava pronto no servidor.",
  // A mensagem do servidor nomeia a camada e a disciplina.
  discipline: "Alteração recusada: camada de outra disciplina."
};

// Copia as preferências de sessão (camada ativa, estilo de cota ativo, unidade de exibição) do documento local
// para o documento do servidor e garante que a camada e o estilo ativos ainda existam.
function withSessionFields(server: CadDocument, local: CadDocument): CadDocument {
  const next: Record<string, unknown> = { ...server };

  for (const field of SESSION_DOCUMENT_FIELDS) {
    const value = (local as unknown as Record<string, unknown>)[field];

    if (value === undefined) {
      delete next[field];
    } else {
      next[field] = value;
    }
  }

  const result = next as unknown as CadDocument;
  const layers = result.layers ?? [];
  const styles = result.dimensionStyles ?? [];
  const activeLayerId = layers.some((layer) => layer.id === result.activeLayerId) ? result.activeLayerId : layers[0]?.id ?? result.activeLayerId;
  const activeStyleId = styles.some((style) => style.id === result.activeDimensionStyleId)
    ? result.activeDimensionStyleId
    : (styles.find((style) => style.isDefault === true) ?? styles[0])?.id ?? result.activeDimensionStyleId;

  return activeLayerId === result.activeLayerId && activeStyleId === result.activeDimensionStyleId
    ? result
    : { ...result, activeLayerId, activeDimensionStyleId: activeStyleId };
}

export class LiveSync implements LiveHandler {
  private shadow: CadDocument | null = null;
  private pending: PendingOp[] = [];
  private nextRef = 0;
  private rev = 0;
  private canEditValue = false;
  // Verdadeiro entre o retrato desta conexão e a próxima queda: só então as operações são enviadas.
  private connectionReady = false;
  private errorValue: string | null = null;
  private unsubscribe: (() => void) | null = null;
  private attached = false;
  private pendingBytes = 0;
  private saveCounter = 0;
  private readonly savers = new Map<number, Waiter>();
  private readonly idleWaiters = new Set<{ resolve(): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();

  constructor(private readonly options: LiveSyncOptions) {}

  // --- Leitura ---

  get status(): LiveStatus {
    if (this.errorValue !== null) {
      return "error";
    }

    if (this.shadow === null) {
      return "connecting";
    }

    if (!this.connectionReady) {
      return "offline";
    }

    return this.pending.length > 0 ? "syncing" : "synced";
  }

  get error(): string | null {
    return this.errorValue;
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  get revision(): number {
    return this.rev;
  }

  get canEdit(): boolean {
    return this.canEditValue;
  }

  // Motivo para recusar um comando agora (ou null quando pode editar): é o que o guarda do histórico consulta.
  writeBlock(): string | null {
    if (this.errorValue !== null) {
      return `Sincronização interrompida: ${this.errorValue}`;
    }

    if (this.shadow === null) {
      return "Sincronizando o desenho com o servidor...";
    }

    if (!this.canEditValue) {
      return "Somente leitura: você não tem permissão para editar este desenho.";
    }

    if (this.pending.length >= (this.options.maxPendingOps ?? DEFAULT_MAX_PENDING_OPS) || this.pendingBytes >= (this.options.maxPendingBytes ?? DEFAULT_MAX_PENDING_BYTES)) {
      return this.connectionReady ? "Aguarde: as alterações ainda estão sendo enviadas." : "Sem conexão: reconecte para continuar editando.";
    }

    return null;
  }

  // --- Ciclo de vida ---

  attach(): void {
    if (this.attached) {
      return;
    }

    this.attached = true;
    this.options.history.trackExternalChanges({ excludeFields: SESSION_DOCUMENT_FIELDS });
    this.unsubscribe = this.options.history.subscribe((change) => this.onLocalChange(change));
  }

  detach(): void {
    if (!this.attached) {
      return;
    }

    this.attached = false;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.options.history.trackExternalChanges(null);
    this.failWaiters(new Error("Sincronização encerrada."));
  }

  // --- Alterações locais ---

  private onLocalChange(change: HistoryChange): void {
    // O retrato inicial é aplicado pelo próprio motor; uma troca de documento vinda de outro lugar (abrir
    // arquivo) é seguida do fim da sessão e nunca pode virar operação (apagaria o desenho da nuvem).
    if (change.kind === "replace" || this.shadow === null || this.errorValue !== null) {
      return;
    }

    const delta = change.delta;

    if (isEmptyDocumentDelta(delta)) {
      return;
    }

    const wire = liveDeltaToWire(delta);
    const pieces = splitDocumentDelta(wire, this.options.maxChunkBytes ?? DEFAULT_CHUNK_BYTES);
    const created: PendingOp[] = [];

    for (const piece of pieces) {
      const op: PendingOp = {
        ref: ++this.nextRef,
        wire: piece,
        local: liveDeltaFromWire(piece),
        bytes: JSON.stringify(piece).length,
        command: change.command,
        sent: false
      };
      this.pending.push(op);
      this.pendingBytes += op.bytes;
      created.push(op);
    }

    if (this.connectionReady) {
      for (const op of created) {
        this.send(op);
      }
    }

    this.options.onChange?.();
  }

  private send(op: PendingOp): void {
    if (this.options.transport.sendOp(op.ref, op.wire)) {
      op.sent = true;
    }
  }

  private removePending(index: number): PendingOp {
    const [op] = this.pending.splice(index, 1);
    this.pendingBytes -= op!.bytes;
    return op!;
  }

  // O documento do servidor com as operações locais ainda não confirmadas por cima.
  private visibleDocument(): CadDocument {
    let document = this.shadow!;

    for (const op of this.pending) {
      document = applyDocumentDelta(document, op.local);
    }

    return withSessionFields(document, this.options.history.currentDocument);
  }

  // Entrega ao histórico e à interface o documento visível depois de uma mudança de fora.
  private refresh(reason: LiveChangeReason): void {
    const visible = this.visibleDocument();
    this.options.history.applyExternal(visible);
    this.options.onDocument(visible, reason);
  }

  // --- Mensagens do servidor (LiveHandler) ---

  onWelcome(_live: LiveState, canEdit: boolean): void {
    this.canEditValue = canEdit;
    this.connectionReady = false;
    this.options.onChange?.();
  }

  onPermission(canEdit: boolean): void {
    this.canEditValue = canEdit;
    this.options.onChange?.();
  }

  onSnapshot(begin: SnapshotBegin, text: string): void {
    let server: CadDocument;

    try {
      server = liveDocumentFromWire(JSON.parse(text) as unknown);
    } catch (error) {
      this.fail(error instanceof Error ? `o desenho recebido é inválido (${error.message}).` : "o desenho recebido é inválido.");
      return;
    }

    const first = this.shadow === null;
    this.shadow = server;
    this.rev = begin.rev;
    // As operações que o servidor já aplicou antes deste retrato estão nele; as demais continuam valendo.
    for (let index = this.pending.length - 1; index >= 0; index -= 1) {
      if (this.pending[index]!.ref <= begin.lastRef) {
        this.removePending(index);
      }
    }

    if (begin.reason === "join") {
      // Conexão nova: nada do que foi enviado antes chegou garantidamente; tudo é reenviado.
      this.pending.forEach((op) => {
        op.sent = false;
      });
    }

    const visible = this.visibleDocument();
    const local = this.options.history.currentDocument;

    if (begin.reason === "reset" || first) {
      // Documento novo para todos: o desfazer antigo não vale mais. Se o retrato já é o que a pessoa vê, nada muda.
      const same = isEmptyDocumentDelta(diffDocumentDelta(local, visible, { excludeFields: SESSION_DOCUMENT_FIELDS }));

      if (!same || begin.reason === "reset") {
        this.options.history.replaceDocument(visible);
        this.options.onDocument(visible, begin.reason === "reset" ? "reset" : "snapshot");
      }
    } else if (!isEmptyDocumentDelta(diffDocumentDelta(local, visible, { excludeFields: SESSION_DOCUMENT_FIELDS }))) {
      this.options.history.applyExternal(visible);
      this.options.onDocument(visible, "snapshot");
    }

    this.connectionReady = true;

    for (const op of this.pending) {
      if (!op.sent) {
        this.send(op);
      }
    }

    this.options.onChange?.();
    this.settleIdleWaiters();
  }

  onRemoteOp(message: { rev: number; by: string; delta: DocumentDelta }): void {
    if (this.shadow === null) {
      return;
    }

    if (message.rev <= this.rev) {
      return;
    }

    if (message.rev !== this.rev + 1) {
      this.resync();
      return;
    }

    const checked = checkLiveDelta(liveDeltaFromWire(message.delta));

    try {
      this.shadow = applyDocumentDelta(this.shadow, checked.delta);
    } catch {
      this.resync();
      return;
    }

    this.rev = message.rev;

    if (checked.rejected > 0) {
      this.options.onNotice?.(`${checked.rejected} item(ns) inválido(s) recebido(s) de outra pessoa foram ignorados.`);
    }

    this.refresh("remote");
    this.options.onChange?.();
  }

  onAck(message: { ref: number; rev: number }): void {
    const index = this.pending.findIndex((op) => op.ref === message.ref);

    if (index < 0 || this.shadow === null) {
      return;
    }

    // As confirmações chegam na ordem em que as operações foram enviadas, e cada uma é a próxima revisão.
    if (index !== 0 || message.rev !== this.rev + 1) {
      this.resync();
      return;
    }

    const op = this.removePending(0);

    try {
      this.shadow = applyDocumentDelta(this.shadow, op.local);
    } catch {
      this.resync();
      return;
    }

    this.rev = message.rev;
    // O documento visível não muda: já tinha esta operação por cima do retrato.
    this.options.onChange?.();
    this.settleIdleWaiters();
  }

  onNack(message: { ref: number; reason: NackReason; message: string; ids?: string[] }): void {
    const index = this.pending.findIndex((op) => op.ref === message.ref);

    if (index < 0 || this.shadow === null) {
      return;
    }

    const op = this.removePending(index);

    if (op.command !== undefined) {
      this.options.history.forget(op.command);
    }

    this.refresh("rejected");
    this.options.onNotice?.(message.reason === "discipline" ? message.message : NACK_TEXT[message.reason] ?? message.message);
    this.options.onChange?.();
    this.settleIdleWaiters();
  }

  onSaved(message: { ref?: number; at: string; rev: number }): void {
    if (message.ref === undefined) {
      return;
    }

    const waiter = this.savers.get(message.ref);

    if (waiter !== undefined) {
      clearTimeout(waiter.timer);
      this.savers.delete(message.ref);
      waiter.resolve({ at: message.at, rev: message.rev });
    }
  }

  onDisconnected(): void {
    this.connectionReady = false;
    this.failWaiters(new Error("Conexão com o servidor perdida."));
    this.options.onChange?.();
  }

  // Divergência (revisão fora de ordem, operação que não se aplica): recomeça a sincronização do retrato.
  private resync(): void {
    this.connectionReady = false;
    this.options.onChange?.();
    this.options.transport.reconnectNow();
  }

  private fail(message: string): void {
    this.errorValue = message;
    this.failWaiters(new Error(message));
    this.options.onChange?.();
  }

  // --- Salvar e esperar ---

  // Grava o documento ao vivo no banco agora (depois de tudo o que este cliente já enviou).
  save(): Promise<{ at: string; rev: number }> {
    if (!this.connectionReady) {
      return Promise.reject(new Error("Sem conexão com o servidor: não foi possível salvar."));
    }

    const ref = ++this.saveCounter;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.savers.delete(ref);
        reject(new Error("O servidor não confirmou o salvamento a tempo."));
      }, this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      this.savers.set(ref, { resolve, reject, timer });

      if (!this.options.transport.sendSave(ref)) {
        clearTimeout(timer);
        this.savers.delete(ref);
        reject(new Error("Sem conexão com o servidor: não foi possível salvar."));
      }
    });
  }

  // Resolve quando o servidor confirmou todas as alterações deste cliente (útil antes de um commit).
  whenSynced(): Promise<void> {
    if (this.status === "synced") {
      return Promise.resolve();
    }

    if (this.errorValue !== null) {
      return Promise.reject(new Error(this.errorValue));
    }

    return new Promise((resolve, reject) => {
      const waiter = {
        resolve,
        reject,
        timer: setTimeout(() => {
          this.idleWaiters.delete(waiter);
          reject(new Error("As alterações ainda não foram confirmadas pelo servidor."));
        }, this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
      };
      this.idleWaiters.add(waiter);
    });
  }

  private settleIdleWaiters(): void {
    if (this.status !== "synced") {
      return;
    }

    for (const waiter of [...this.idleWaiters]) {
      clearTimeout(waiter.timer);
      this.idleWaiters.delete(waiter);
      waiter.resolve();
    }
  }

  private failWaiters(error: Error): void {
    for (const waiter of this.savers.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }

    this.savers.clear();

    for (const waiter of [...this.idleWaiters]) {
      clearTimeout(waiter.timer);
      this.idleWaiters.delete(waiter);
      waiter.reject(error);
    }
  }
}
