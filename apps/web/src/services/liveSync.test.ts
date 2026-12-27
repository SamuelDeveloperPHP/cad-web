import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CommandHistory,
  CommandRejectedError,
  CreateEntityCommand,
  CreateLayerCommand,
  DeleteEntitiesCommand,
  MoveEntitiesCommand,
  SESSION_DOCUMENT_FIELDS,
  SetActiveLayerCommand,
  UpdateEntityCommand,
  applyDocumentDelta,
  createEmptyDocument,
  diffDocumentDelta,
  isEmptyDocumentDelta,
  type CadDocument,
  type CadEntity,
  type DocumentDelta
} from "@cad-web/cad-core";
import { liveDocumentFromWire, toCadJsonDocument } from "@cad-web/cad-io";
import { CollaborationSession, type CollabSocket } from "./collaboration";
import { LiveSync, type LiveChangeReason } from "./liveSync";

// ---------------------------------------------------------------------------------------------------
// Servidor simulado: guarda o documento no formato nativo, numera as revisões, aplica as operações na ordem de
// chegada e entrega as mensagens por filas (uma de subida e outra de descida por conexão) que o teste esvazia na
// ordem que quiser, para simular latência, concorrência e quedas.

interface Conn {
  id: number;
  socket: LiveSocket;
  alive: boolean;
  clientKey: string;
  userId: string;
  sessionId: string;
  canEdit: boolean;
  up: Array<Record<string, unknown>>;
  down: Array<{ kind: "open" } | { kind: "msg"; message: unknown } | { kind: "close"; code: number }>;
}

class LiveSocket implements CollabSocket {
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  conn!: Conn;

  constructor(private readonly server: FakeServer) {}

  send(data: string): void {
    if (this.readyState === 1 && this.conn.alive) {
      this.conn.up.push(JSON.parse(data) as Record<string, unknown>);
    }
  }

  close(): void {
    this.readyState = 3;
    this.server.closeFromClient(this.conn);
  }
}

type Json = Record<string, unknown>;

class FakeServer {
  doc: Json;
  rev = 0;
  readonly lastRef = new Map<string, number>();
  readonly conns: Conn[] = [];
  readonly viewers = new Set<string>();
  // Decide se uma operação é recusada por bloqueio (devolve os ids) — por padrão, nunca.
  lockCheck: (conn: Conn, delta: DocumentDelta) => string[] = () => [];
  private connCounter = 0;
  chunkChars = 4000;
  applied: Array<{ by: string; ref: number; rev: number }> = [];

  constructor(initial: CadDocument) {
    this.doc = JSON.parse(JSON.stringify(toCadJsonDocument(initial))) as Json;
  }

  accept(): LiveSocket {
    const socket = new LiveSocket(this);
    const conn: Conn = {
      id: (this.connCounter += 1),
      socket,
      alive: true,
      clientKey: "",
      userId: "",
      sessionId: `s${this.connCounter}`,
      canEdit: true,
      up: [],
      down: [{ kind: "open" }]
    };
    socket.conn = conn;
    this.conns.push(conn);
    return socket;
  }

  closeFromClient(conn: Conn): void {
    conn.alive = false;
    conn.up.length = 0;
    conn.down.length = 0;
  }

  // Queda de rede: o que estava a caminho se perde e o cliente percebe o fechamento na hora.
  drop(conn: Conn): void {
    if (!conn.alive) {
      return;
    }

    conn.alive = false;
    conn.up.length = 0;
    conn.down.length = 0;
    conn.socket.readyState = 3;
    conn.socket.onclose?.({ code: 1006 });
  }

  private tell(conn: Conn, message: unknown): void {
    if (conn.alive) {
      conn.down.push({ kind: "msg", message });
    }
  }

  private sendSnapshot(conn: Conn, extra: Json): void {
    const text = JSON.stringify(this.doc);
    const parts: string[] = [];

    for (let start = 0; start < text.length; start += this.chunkChars) {
      parts.push(text.slice(start, start + this.chunkChars));
    }

    this.tell(conn, { t: "snapshot-begin", rev: this.rev, lastRef: this.lastRef.get(conn.clientKey) ?? 0, parts: parts.length, ...extra });
    parts.forEach((data, seq) => this.tell(conn, { t: "snapshot", seq, data }));
  }

  // Troca o documento ao vivo inteiro (salvar por fora, checkout).
  reset(next: CadDocument, cause: "saved" | "checkout" = "saved"): void {
    this.doc = JSON.parse(JSON.stringify(toCadJsonDocument(next))) as Json;
    this.rev += 1;

    for (const conn of this.conns) {
      this.sendSnapshot(conn, { reason: "reset", cause, by: { userId: "admin", email: "admin@x.com" }, at: "2026-01-01T00:00:00.000Z" });
    }
  }

  private process(conn: Conn, message: Json): void {
    switch (message.t) {
      case "join": {
        conn.clientKey = `${String(message.token)}:${String(message.clientId)}`;
        conn.userId = String(message.token);
        conn.canEdit = !this.viewers.has(conn.userId);
        this.tell(conn, {
          t: "welcome",
          v: 2,
          you: { sessionId: conn.sessionId, userId: conn.userId, email: `${conn.userId}@x.com`, color: "#fff", canEdit: conn.canEdit, cursor: null },
          peers: [],
          locks: [],
          live: { rev: this.rev, lastRef: this.lastRef.get(conn.clientKey) ?? 0 }
        });
        this.sendSnapshot(conn, { reason: "join" });
        break;
      }
      case "op": {
        const ref = message.ref as number;
        const delta = message.delta as DocumentDelta;

        if (ref <= (this.lastRef.get(conn.clientKey) ?? 0)) {
          this.tell(conn, { t: "ack", ref, rev: this.rev });
          break;
        }

        if (!conn.canEdit) {
          this.tell(conn, { t: "nack", ref, reason: "forbidden", message: "somente leitura" });
          break;
        }

        const locked = this.lockCheck(conn, delta);

        if (locked.length > 0) {
          this.tell(conn, { t: "nack", ref, reason: "locked", message: "bloqueada", ids: locked });
          break;
        }

        this.doc = applyDocumentDelta(this.doc as unknown as CadDocument, delta) as unknown as Json;
        this.rev += 1;
        this.lastRef.set(conn.clientKey, ref);
        this.applied.push({ by: conn.userId, ref, rev: this.rev });
        this.tell(conn, { t: "ack", ref, rev: this.rev });

        for (const other of this.conns) {
          if (other !== conn && other.alive && other.clientKey !== "") {
            this.tell(other, { t: "remote-op", rev: this.rev, by: conn.sessionId, delta });
          }
        }

        break;
      }
      case "save":
        this.tell(conn, { t: "saved", ref: message.ref, at: "2026-01-01T00:00:00.000Z", rev: this.rev });
        break;
      default:
        break;
    }
  }

  // Entrega a próxima mensagem de uma fila escolhida por `pick` (0..1); false quando não há nada a fazer.
  step(pick: () => number = () => 0): boolean {
    const queues: Array<{ conn: Conn; dir: "up" | "down" }> = [];

    for (const conn of this.conns) {
      if (conn.alive && conn.up.length > 0) {
        queues.push({ conn, dir: "up" });
      }

      if (conn.alive && conn.down.length > 0) {
        queues.push({ conn, dir: "down" });
      }
    }

    if (queues.length === 0) {
      return false;
    }

    const { conn, dir } = queues[Math.min(queues.length - 1, Math.floor(pick() * queues.length))]!;

    if (dir === "up") {
      this.process(conn, conn.up.shift()!);
      return true;
    }

    const event = conn.down.shift()!;
    const socket = conn.socket;

    if (event.kind === "open") {
      socket.readyState = 1;
      socket.onopen?.({});
    } else if (event.kind === "msg") {
      socket.onmessage?.({ data: JSON.stringify(event.message) });
    } else {
      socket.readyState = 3;
      socket.onclose?.({ code: event.code });
    }

    return true;
  }

  pump(pick?: () => number): void {
    for (let guard = 0; this.step(pick); guard += 1) {
      if (guard > 200000) {
        throw new Error("a fila de mensagens não esvazia");
      }
    }
  }

  get document(): CadDocument {
    return liveDocumentFromWire(this.doc);
  }
}

// ---------------------------------------------------------------------------------------------------

interface Client {
  name: string;
  history: CommandHistory;
  session: CollaborationSession;
  live: LiveSync;
  reasons: LiveChangeReason[];
  notices: string[];
  conn(): Conn;
}

function makeClient(server: FakeServer, name: string, initial: CadDocument): Client {
  const history = new CommandHistory(initial);
  const reasons: LiveChangeReason[] = [];
  const notices: string[] = [];
  const session = new CollaborationSession({
    url: "ws://x",
    drawingId: "d",
    getToken: () => name,
    createSocket: () => server.accept(),
    clientId: `cliente-${name}`,
    now: () => 0
  });
  const live = new LiveSync({
    history,
    transport: session,
    onDocument: (_document, reason) => reasons.push(reason),
    onNotice: (message) => notices.push(message),
    onChange: () => session.notifyChange(),
    timeoutMs: 5000
  });
  session.setLiveHandler(live);
  history.setGuard(() => {
    const blocked = live.writeBlock();
    return blocked === null ? null : { message: blocked, ids: [] };
  });
  live.attach();
  session.connect();

  return {
    name,
    history,
    session,
    live,
    reasons,
    notices,
    conn: () => [...server.conns].reverse().find((conn) => conn.userId === name || conn.clientKey.startsWith(`${name}:`))!
  };
}

const line = (id: string, x = 0): CadEntity => ({ id, type: "line", layerId: "layer_0", start: { x, y: 0 }, end: { x: x + 10, y: 0 } }) as unknown as CadEntity;

const baseDocument = (): CadDocument => ({ ...createEmptyDocument("d"), entities: [line("a"), line("b")] });

const idsOf = (document: CadDocument): string[] => document.entities.map((entity) => entity.id);

// Dois documentos iguais, ignorando as preferências de sessão (que cada pessoa tem as suas).
function expectSame(left: CadDocument, right: CadDocument): void {
  expect(left.entities).toEqual(right.entities);
  expect(left.layers).toEqual(right.layers);
  expect(left.dimensionStyles).toEqual(right.dimensionStyles);
  expect(isEmptyDocumentDelta(diffDocumentDelta(left, right, { excludeFields: SESSION_DOCUMENT_FIELDS }))).toBe(true);
}

// Conecta todos e deixa o retrato de entrada chegar.
function connectAll(server: FakeServer, ...clients: Client[]): void {
  server.pump();
  clients.forEach((client) => expect(client.live.status).toBe("synced"));
}

describe("sincronização ao vivo (motor + sessão + servidor simulado)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("entra com o retrato do servidor; sendo igual ao que já se vê, nada é trocado", () => {
    const server = new FakeServer(baseDocument());
    const ana = makeClient(server, "ana", baseDocument());

    expect(ana.live.status).toBe("connecting");
    expect(ana.live.writeBlock()).toMatch(/Sincronizando/);
    server.pump();

    expect(ana.live.status).toBe("synced");
    expect(ana.reasons).toEqual([]);
    expect(ana.live.writeBlock()).toBeNull();
    expect(ana.live.revision).toBe(0);
  });

  it("entra com o retrato do servidor quando o documento local está desatualizado", () => {
    const server = new FakeServer({ ...baseDocument(), entities: [line("a"), line("b"), line("c")] });
    const ana = makeClient(server, "ana", baseDocument());
    server.pump();

    expect(idsOf(ana.history.currentDocument)).toEqual(["a", "b", "c"]);
    expect(ana.reasons).toEqual(["snapshot"]);
    expect(ana.history.canUndo).toBe(false);
  });

  it("uma alteração chega às outras pessoas e é confirmada a quem a fez", () => {
    const server = new FakeServer(baseDocument());
    const ana = makeClient(server, "ana", baseDocument());
    const beto = makeClient(server, "beto", baseDocument());
    connectAll(server, ana, beto);

    ana.history.execute(new CreateEntityCommand(line("c", 50)));
    expect(ana.live.status).toBe("syncing");
    expect(ana.live.pendingCount).toBe(1);
    server.pump();

    expect(ana.live.status).toBe("synced");
    expect(idsOf(beto.history.currentDocument)).toEqual(["a", "b", "c"]);
    expect(beto.reasons).toEqual(["remote"]);
    expectSame(ana.history.currentDocument, server.document);
    expectSame(beto.history.currentDocument, server.document);
    expect(ana.live.revision).toBe(1);
    expect(beto.live.revision).toBe(1);
  });

  it("alterações simultâneas em itens diferentes convergem; no mesmo item, a última a chegar vence", () => {
    const server = new FakeServer(baseDocument());
    const ana = makeClient(server, "ana", baseDocument());
    const beto = makeClient(server, "beto", baseDocument());
    connectAll(server, ana, beto);

    ana.history.execute(new MoveEntitiesCommand(["a"], { x: 5, y: 0 }));
    ana.history.execute(new CreateEntityCommand(line("x", 100)));
    beto.history.execute(new MoveEntitiesCommand(["b"], { x: 0, y: 7 }));
    beto.history.execute(new UpdateEntityCommand("a", { start: { x: -1, y: -1 } } as Partial<CadEntity>));
    // Antes de qualquer entrega, cada um vê só o que fez.
    expect(idsOf(ana.history.currentDocument)).toEqual(["a", "b", "x"]);

    server.pump();

    expectSame(ana.history.currentDocument, server.document);
    expectSame(beto.history.currentDocument, server.document);
    expect(idsOf(server.document)).toEqual(["a", "b", "x"]);
    expect(ana.live.pendingCount + beto.live.pendingCount).toBe(0);
  });

  it("preserva o que o usuário está fazendo: a camada ativa é só dele", () => {
    const server = new FakeServer(baseDocument());
    const ana = makeClient(server, "ana", baseDocument());
    const beto = makeClient(server, "beto", baseDocument());
    connectAll(server, ana, beto);

    ana.history.execute(new CreateLayerCommand({ id: "layer_x", name: "X", color: "#f00", visible: true, locked: false, order: 1 }));
    ana.history.execute(new SetActiveLayerCommand("layer_x"));
    server.pump();

    expect(beto.history.currentDocument.layers.map((layer) => layer.id)).toEqual(["layer_0", "layer_x"]);
    expect(beto.history.currentDocument.activeLayerId).toBe("layer_0");
    expect(ana.history.currentDocument.activeLayerId).toBe("layer_x");
    expect((server.doc as { activeLayerId?: string }).activeLayerId).not.toBe("layer_x");
  });

  it("a camada ativa que outra pessoa apagou volta para uma camada que existe", () => {
    const withLayer: CadDocument = { ...baseDocument(), layers: [...baseDocument().layers, { id: "layer_x", name: "X", color: "#f00", visible: true, locked: false, order: 1 }] };
    const server = new FakeServer(withLayer);
    const ana = makeClient(server, "ana", withLayer);
    const beto = makeClient(server, "beto", withLayer);
    connectAll(server, ana, beto);

    beto.history.execute(new SetActiveLayerCommand("layer_x"));
    expect(beto.history.currentDocument.activeLayerId).toBe("layer_x");
    ana.history.applyExternal(ana.history.currentDocument);
    // Ana apaga a camada X por outro caminho do servidor (delta direto).
    const removal: DocumentDelta = { collections: { layers: { key: "id", remove: ["layer_x"] } } };
    server.conns.forEach((conn) => conn.alive && conn.down.push({ kind: "msg", message: { t: "remote-op", rev: server.rev + 1, by: "outro", delta: removal } }));
    server.doc = applyDocumentDelta(server.doc as unknown as CadDocument, removal) as unknown as Json;
    server.rev += 1;
    server.pump();

    expect(beto.history.currentDocument.layers.map((layer) => layer.id)).toEqual(["layer_0"]);
    expect(beto.history.currentDocument.activeLayerId).toBe("layer_0");
  });

  it("alteração recusada por bloqueio volta ao que o servidor tem, avisa e sai do desfazer", () => {
    const server = new FakeServer(baseDocument());
    server.lockCheck = (_conn, delta) => (JSON.stringify(delta).includes('"b"') ? ["b"] : []);
    const ana = makeClient(server, "ana", baseDocument());
    const beto = makeClient(server, "beto", baseDocument());
    connectAll(server, ana, beto);

    beto.history.execute(new MoveEntitiesCommand(["a"], { x: 1, y: 0 }));
    beto.history.execute(new MoveEntitiesCommand(["b"], { x: 9, y: 9 }));
    server.pump();

    expect(beto.notices).toEqual([expect.stringContaining("em uso por outra pessoa")]);
    expectSame(beto.history.currentDocument, server.document);
    expect((server.document.entities[1] as unknown as { start: { x: number } }).start.x).toBe(0);
    expect(beto.reasons).toContain("rejected");
    // O comando recusado não está mais no desfazer: desfazer volta o movimento de "a".
    beto.history.undo();
    expect(beto.history.canUndo).toBe(false);
    server.pump();
    expectSame(beto.history.currentDocument, baseDocument());
    expectSame(ana.history.currentDocument, baseDocument());
  });

  it("desfazer depois de alterações de outras pessoas só mexe no que o comando tocou", () => {
    const server = new FakeServer(baseDocument());
    const ana = makeClient(server, "ana", baseDocument());
    const beto = makeClient(server, "beto", baseDocument());
    connectAll(server, ana, beto);

    ana.history.execute(new CreateEntityCommand(line("c", 30)));
    server.pump();
    beto.history.execute(new CreateEntityCommand(line("d", 60)));
    server.pump();

    ana.history.undo();
    server.pump();

    expect(idsOf(server.document)).toEqual(["a", "b", "d"]);
    expect(idsOf(beto.history.currentDocument)).toEqual(["a", "b", "d"]);
    ana.history.redo();
    server.pump();
    expect(idsOf(server.document)).toEqual(["a", "b", "d", "c"]);
  });

  it("visualizador não edita: o guarda recusa e o servidor também", () => {
    const server = new FakeServer(baseDocument());
    server.viewers.add("vera");
    const vera = makeClient(server, "vera", baseDocument());
    server.pump();

    expect(vera.live.canEdit).toBe(false);
    expect(vera.live.writeBlock()).toMatch(/Somente leitura/);
    expect(() => vera.history.execute(new CreateEntityCommand(line("z")))).toThrow(CommandRejectedError);
    expect(vera.history.currentDocument.entities).toHaveLength(2);
  });

  it("sem conexão, as alterações ficam na fila e seguem quando volta; operações já aplicadas não se repetem", () => {
    const server = new FakeServer(baseDocument());
    const ana = makeClient(server, "ana", baseDocument());
    const beto = makeClient(server, "beto", baseDocument());
    connectAll(server, ana, beto);

    // A primeira operação chega ao servidor, mas a confirmação se perde junto com a conexão.
    ana.history.execute(new CreateEntityCommand(line("c", 30)));
    server.step(); // sobe a operação de ana (o servidor aplica)
    expect(idsOf(server.document)).toEqual(["a", "b", "c"]);
    server.drop(ana.conn());
    expect(ana.live.status).toBe("offline");

    // Sem rede, ana segue trabalhando; beto também.
    ana.history.execute(new CreateEntityCommand(line("e", 70)));
    beto.history.execute(new CreateEntityCommand(line("d", 60)));
    expect(ana.live.pendingCount).toBe(2);
    server.pump();

    // A reconexão acontece depois do atraso; tudo converge e "c" não é repetida.
    vi.advanceTimersByTime(2000);
    server.pump();

    expect(ana.live.status).toBe("synced");
    expect(idsOf(server.document).sort()).toEqual(["a", "b", "c", "d", "e"]);
    expectSame(ana.history.currentDocument, server.document);
    expectSame(beto.history.currentDocument, server.document);
    expect(server.applied.filter((entry) => entry.by === "ana").map((entry) => entry.ref)).toEqual([1, 2]);
  });

  it("troca do documento ao vivo (salvar por fora/checkout) substitui o desenho e zera o desfazer", () => {
    const server = new FakeServer(baseDocument());
    const ana = makeClient(server, "ana", baseDocument());
    connectAll(server, ana);
    ana.history.execute(new CreateEntityCommand(line("c")));
    server.pump();
    expect(ana.history.canUndo).toBe(true);

    server.reset({ ...baseDocument(), entities: [line("z")] }, "checkout");
    server.pump();

    expect(idsOf(ana.history.currentDocument)).toEqual(["z"]);
    expect(ana.history.canUndo).toBe(false);
    expect(ana.reasons).toContain("reset");
    expect(ana.session.notice).toMatchObject({ kind: "checkout", by: { email: "admin@x.com" } });
  });

  it("operação enviada logo antes da troca do documento vale sobre o documento novo", () => {
    const server = new FakeServer(baseDocument());
    const ana = makeClient(server, "ana", baseDocument());
    connectAll(server, ana);

    ana.history.execute(new CreateEntityCommand(line("c")));
    // A troca chega ao servidor antes da operação de ana.
    server.reset({ ...baseDocument(), entities: [line("z")] });
    server.pump();

    expect(idsOf(server.document)).toEqual(["z", "c"]);
    expect(idsOf(ana.history.currentDocument)).toEqual(["z", "c"]);
    expect(ana.live.status).toBe("synced");
  });

  it("revisão fora de ordem pede um retrato novo (reconecta) e converge", () => {
    const server = new FakeServer(baseDocument());
    const ana = makeClient(server, "ana", baseDocument());
    const beto = makeClient(server, "beto", baseDocument());
    connectAll(server, ana, beto);
    const before = server.conns.length;

    beto.history.execute(new CreateEntityCommand(line("c", 30)));
    server.pump();
    // Uma mensagem se perde: ana recebe a revisão 3 sem ter visto a 2.
    ana.conn().down.push({ kind: "msg", message: { t: "remote-op", rev: 99, by: "x", delta: {} } });
    server.pump();
    server.pump();

    expect(server.conns.length).toBeGreaterThan(before);
    expect(ana.live.status).toBe("synced");
    expectSame(ana.history.currentDocument, server.document);
  });

  it("itens inválidos vindos de outra pessoa são ignorados com aviso", () => {
    const server = new FakeServer(baseDocument());
    const ana = makeClient(server, "ana", baseDocument());
    connectAll(server, ana);

    const delta: DocumentDelta = { collections: { entities: { key: "id", insert: [{ id: "ruim", type: "line", layerId: "layer_0" }, line("boa", 5)] } } };
    ana.conn().down.push({ kind: "msg", message: { t: "remote-op", rev: 1, by: "x", delta } });
    server.rev = 1;
    server.pump();

    expect(idsOf(ana.history.currentDocument)).toEqual(["a", "b", "boa"]);
    expect(ana.notices[0]).toMatch(/inválido/);
  });

  it("salvar espera a confirmação do servidor; sem conexão, falha", async () => {
    const server = new FakeServer(baseDocument());
    const ana = makeClient(server, "ana", baseDocument());
    connectAll(server, ana);

    ana.history.execute(new CreateEntityCommand(line("c")));
    const saved = ana.live.save();
    server.pump();

    await expect(saved).resolves.toMatchObject({ rev: 1 });

    server.drop(ana.conn());
    await expect(ana.live.save()).rejects.toThrow(/Sem conexão/);
  });

  it("whenSynced resolve quando as alterações foram confirmadas", async () => {
    const server = new FakeServer(baseDocument());
    const ana = makeClient(server, "ana", baseDocument());
    connectAll(server, ana);

    ana.history.execute(new CreateEntityCommand(line("c")));
    const synced = ana.live.whenSynced();
    server.pump();

    await expect(synced).resolves.toBeUndefined();
  });

  it("recusa novos comandos quando há pendências demais (sem conexão)", () => {
    const server = new FakeServer(baseDocument());
    const ana = makeClient(server, "ana", baseDocument());
    const small = new LiveSync({
      history: ana.history,
      transport: ana.session,
      onDocument: () => undefined,
      maxPendingOps: 2
    });
    ana.live.detach();
    ana.session.setLiveHandler(small);
    small.attach();
    ana.session.disconnect();
    ana.session.setLiveHandler(small);
    ana.session.connect();
    server.pump();
    expect(small.status).toBe("synced");
    server.drop(ana.conn());

    ana.history.setGuard(() => {
      const blocked = small.writeBlock();
      return blocked === null ? null : { message: blocked, ids: [] };
    });
    ana.history.execute(new CreateEntityCommand(line("c1")));
    ana.history.execute(new CreateEntityCommand(line("c2")));

    expect(() => ana.history.execute(new CreateEntityCommand(line("c3")))).toThrow(/Sem conexão/);
  });

  it("divide uma alteração enorme em várias operações e todas chegam", () => {
    const server = new FakeServer(baseDocument());
    const ana = makeClient(server, "ana", baseDocument());
    const beto = makeClient(server, "beto", baseDocument());
    connectAll(server, ana, beto);
    const small = new LiveSync({ history: ana.history, transport: ana.session, onDocument: () => undefined, maxChunkBytes: 4000 });
    ana.live.detach();
    ana.session.setLiveHandler(small);
    small.attach();
    server.pump();
    // O novo motor assume depois de receber um retrato; força um para ele.
    ana.session.reconnectNow();
    server.pump();
    vi.advanceTimersByTime(100);
    server.pump();

    const many = Array.from({ length: 200 }, (_, index) => line(`n${index}`, index));
    ana.history.execute(new DeleteEntitiesCommand(["a"]));
    ana.history.execute({
      type: "Bulk",
      description: "cria 200",
      id: "bulk",
      execute: (document: CadDocument) => ({ ...document, entities: [...document.entities, ...many] }),
      undo: (document: CadDocument) => document
    } as never);
    expect(small.pendingCount).toBeGreaterThan(2);
    server.pump();

    expect(server.document.entities).toHaveLength(201);
    expectSame(beto.history.currentDocument, server.document);
    expect(small.status).toBe("synced");
  });
});

// ---------------------------------------------------------------------------------------------------
// Convergência: vários clientes, comandos aleatórios (criar, mover, atualizar, apagar, desfazer, refazer),
// entregas em ordem aleatória, quedas de rede e recusas do servidor. No fim todos têm o documento do servidor.

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function runRandomSession(seed: number, options: { clients: number; steps: number; drops: number; rejects: number }): { applied: number; connections: number; notices: number } {
  const random = mulberry32(seed);
  const server = new FakeServer(baseDocument());
  server.chunkChars = 1500;
  server.lockCheck = () => (random() < options.rejects ? ["a"] : []);
  const names = ["ana", "beto", "caio", "dora", "enzo"].slice(0, options.clients);
  const clients = names.map((name) => makeClient(server, name, baseDocument()));
  server.pump();
  let serial = 0;

  const act = (client: Client): void => {
    const document = client.history.currentDocument;
    const ids = document.entities.map((entity) => entity.id);
    const roll = random();

    try {
      if (roll < 0.3 || ids.length === 0) {
        client.history.execute(new CreateEntityCommand(line(`${client.name}-${(serial += 1)}`, Math.floor(random() * 500))));
      } else if (roll < 0.5) {
        client.history.execute(new MoveEntitiesCommand([ids[Math.floor(random() * ids.length)]!], { x: Math.floor(random() * 20), y: Math.floor(random() * 20) }));
      } else if (roll < 0.62) {
        client.history.execute(new UpdateEntityCommand(ids[Math.floor(random() * ids.length)]!, { layerId: random() < 0.5 ? "layer_0" : "layer_y" } as Partial<CadEntity>));
      } else if (roll < 0.74) {
        client.history.execute(new DeleteEntitiesCommand([ids[Math.floor(random() * ids.length)]!]));
      } else if (roll < 0.78) {
        client.history.execute(new CreateLayerCommand({ id: `layer_${client.name}_${(serial += 1)}`, name: "L", color: "#0f0", visible: true, locked: false, order: serial }));
      } else if (roll < 0.9) {
        client.history.undo();
      } else {
        client.history.redo();
      }
    } catch (error) {
      if (!(error instanceof CommandRejectedError)) {
        throw error;
      }
    }
  };

  for (let step = 0; step < options.steps; step += 1) {
    const roll = random();

    if (roll < 0.3) {
      act(clients[Math.floor(random() * clients.length)]!);
    } else if (roll < 1 - options.drops) {
      server.step(random);
    } else {
      const client = clients[Math.floor(random() * clients.length)]!;
      const conn = client.conn();

      if (conn?.alive) {
        server.drop(conn);
      }

      vi.advanceTimersByTime(random() < 0.5 ? 1200 : 40000);
    }
  }

  // Fim: todos reconectam e as filas esvaziam.
  for (let round = 0; round < 6; round += 1) {
    vi.advanceTimersByTime(40000);
    server.pump(random);
  }

  const expected = server.document;

  for (const client of clients) {
    expect(client.live.status, `${client.name} (semente ${seed})`).toBe("synced");
    expect(client.live.pendingCount).toBe(0);
    expect(client.history.currentDocument.entities, `${client.name} (semente ${seed})`).toEqual(expected.entities);
    expectSame(client.history.currentDocument, expected);
  }

  return { applied: server.applied.length, connections: server.conns.length, notices: clients.reduce((total, client) => total + client.notices.length, 0) };
}

describe("convergência com comandos aleatórios", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  for (let seed = 1; seed <= 12; seed += 1) {
    it(`3 clientes, entregas fora de ordem (semente ${seed})`, () => {
      const stats = runRandomSession(seed, { clients: 3, steps: 600, drops: 0, rejects: 0 });

      expect(stats.applied).toBeGreaterThan(30);
      expect(stats.connections).toBe(3);
    });
  }

  for (let seed = 101; seed <= 116; seed += 1) {
    it(`4 clientes com quedas de rede e recusas (semente ${seed})`, () => {
      const stats = runRandomSession(seed, { clients: 4, steps: 900, drops: 0.02, rejects: 0.08 });

      expect(stats.applied).toBeGreaterThan(30);
      expect(stats.connections).toBeGreaterThan(4);
    });
  }

  it("com muitos clientes e muitas alterações, ainda converge", () => {
    const stats = runRandomSession(777, { clients: 5, steps: 4000, drops: 0.01, rejects: 0.03 });

    expect(stats.applied).toBeGreaterThan(200);
  });
});
