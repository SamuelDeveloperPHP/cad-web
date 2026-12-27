import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CollaborationSession, type CollabPeer, type CollabSocket } from "./collaboration";

// Socket falso: guarda o que a sessão enviou e deixa o teste "responder" como o servidor.
class FakeSocket implements CollabSocket {
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  closedWith: number | null = null;

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(code?: number): void {
    this.closedWith = code ?? null;
    this.readyState = 3;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  receive(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }

  drop(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }

  sentOfType(type: string): Array<Record<string, unknown>> {
    return this.sent.filter((message) => message.t === type);
  }
}

const me: CollabPeer = { sessionId: "me", userId: "u-me", email: "eu@x.com", color: "#e6194b", canEdit: true, cursor: null };
const ana: CollabPeer = { sessionId: "ana", userId: "u-ana", email: "ana@x.com", color: "#3cb44b", canEdit: true, cursor: null };

describe("CollaborationSession", () => {
  let sockets: FakeSocket[];
  let clock: number;
  let token: string | null;

  const make = (extra: Partial<ConstructorParameters<typeof CollaborationSession>[0]> = {}) =>
    new CollaborationSession({
      url: "ws://x/api/v1/realtime",
      drawingId: "d1",
      getToken: () => token,
      createSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      now: () => clock,
      ...extra
    });

  const goOnline = (session: CollaborationSession, peers: CollabPeer[] = [], locks: unknown[] = []): FakeSocket => {
    session.connect();
    const socket = sockets[sockets.length - 1]!;
    socket.open();
    socket.receive({ t: "welcome", v: 1, you: me, peers, locks });
    return socket;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    sockets = [];
    clock = 1_000_000;
    token = "tok";
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("envia o join com o token ao abrir e fica online no welcome", () => {
    const session = make();
    session.connect();
    expect(session.status).toBe("connecting");
    sockets[0]!.open();
    expect(sockets[0]!.sent[0]).toEqual({ t: "join", token: "tok", drawingId: "d1" });
    sockets[0]!.receive({ t: "welcome", v: 1, you: me, peers: [ana], locks: [] });
    expect(session.status).toBe("online");
    expect(session.you?.email).toBe("eu@x.com");
    expect(session.peers.map((peer) => peer.email)).toEqual(["ana@x.com"]);
  });

  it("sem token não conecta e informa o erro", () => {
    token = null;
    const session = make();
    session.connect();
    expect(session.status).toBe("error");
    expect(session.error).toMatch(/login/i);
    expect(sockets).toHaveLength(0);
  });

  it("acompanha quem entra, sai e muda de permissão", () => {
    const session = make();
    const socket = goOnline(session);
    socket.receive({ t: "peer-joined", peer: ana });
    expect(session.peers).toHaveLength(1);
    socket.receive({ t: "peer-updated", sessionId: "ana", canEdit: false });
    expect(session.peerBySession("ana")?.canEdit).toBe(false);
    socket.receive({ t: "peer-left", sessionId: "ana" });
    expect(session.peers).toHaveLength(0);
  });

  it("limita o envio do cursor, ignora repetições e some com cursores antigos", () => {
    const session = make({ cursorIntervalMs: 50, cursorTtlMs: 5000 });
    const socket = goOnline(session, [ana]);
    session.sendCursor(1, 2, null);
    session.sendCursor(3, 4, null);
    expect(socket.sentOfType("cursor")).toHaveLength(1);
    clock += 60;
    session.sendCursor(1, 2, null);
    expect(socket.sentOfType("cursor")).toHaveLength(1);
    session.sendCursor(5, 6, "L1");
    expect(socket.sentOfType("cursor")).toHaveLength(2);

    socket.receive({ t: "cursor", sessionId: "ana", x: 10, y: 20, space: null });
    expect(session.visibleCursors(null).map((peer) => peer.email)).toEqual(["ana@x.com"]);
    expect(session.visibleCursors("L1")).toEqual([]);
    clock += 6000;
    expect(session.visibleCursors(null)).toEqual([]);
    socket.receive({ t: "cursor", sessionId: "ana", x: 11, y: 21, space: null });
    socket.receive({ t: "cursor-leave", sessionId: "ana" });
    expect(session.visibleCursors(null)).toEqual([]);
  });

  it("a seleção vira bloqueio automático e só a diferença é enviada", () => {
    const session = make();
    const socket = goOnline(session);
    session.setSelection(["e1", "e2"]);
    expect(socket.sentOfType("lock")).toHaveLength(1);
    expect(socket.sentOfType("lock")[0]).toMatchObject({ ids: ["e1", "e2"], kind: "selection" });
    socket.receive({
      t: "locks",
      locked: [
        { id: "e1", sessionId: "me", userId: "u-me", kind: "selection" },
        { id: "e2", sessionId: "me", userId: "u-me", kind: "selection" }
      ],
      unlocked: []
    });
    expect([...session.heldIds.keys()]).toEqual(["e1", "e2"]);
    expect(session.lockedByOthers.size).toBe(0);

    session.setSelection(["e2", "e3"]);
    expect(socket.sentOfType("lock")[1]).toMatchObject({ ids: ["e3"] });
    expect(socket.sentOfType("unlock")[0]).toMatchObject({ ids: ["e1"] });
    // A mesma seleção de novo não gera tráfego.
    const before = socket.sent.length;
    session.setSelection(["e3", "e2"]);
    expect(socket.sent.length).toBe(before);
  });

  it("bloqueios de outras pessoas ficam em lockedByOthers e atualizam em tempo real", () => {
    const session = make();
    const socket = goOnline(session, [ana], [{ id: "x1", sessionId: "ana", userId: "u-ana", kind: "manual" }]);
    expect(session.lockedByOthers.get("x1")?.userId).toBe("u-ana");
    socket.receive({ t: "locks", locked: [{ id: "x2", sessionId: "ana", userId: "u-ana", kind: "selection" }], unlocked: ["x1"] });
    expect([...session.lockedByOthers.keys()]).toEqual(["x2"]);
  });

  it("não pede o que já é de outra pessoa e avisa os ids negados pelo servidor", () => {
    const session = make();
    const socket = goOnline(session, [ana], [{ id: "x1", sessionId: "ana", userId: "u-ana", kind: "manual" }]);
    const denied = vi.fn();
    session.onDenied(denied);
    session.setSelection(["x1", "e1"]);
    expect(socket.sentOfType("lock")[0]).toMatchObject({ ids: ["e1"] });

    // Corrida: outra pessoa pegou o e1 antes do pedido chegar.
    const owner = { id: "e1", sessionId: "ana", userId: "u-ana", kind: "selection" };
    socket.receive({ t: "lock-result", granted: [], denied: [{ id: "e1", owner }] });
    expect(denied).toHaveBeenCalledWith(["e1"]);
    expect(session.lockedByOthers.has("e1")).toBe(true);
  });

  it("bloqueio manual permanece sem seleção e a liberação o remove", () => {
    const session = make();
    const socket = goOnline(session);
    session.lockManual(["m1"]);
    expect(socket.sentOfType("lock")[0]).toMatchObject({ ids: ["m1"], kind: "manual" });
    socket.receive({ t: "locks", locked: [{ id: "m1", sessionId: "me", userId: "u-me", kind: "manual" }], unlocked: [] });
    session.setSelection(["e1"]);
    session.setSelection([]);
    expect(socket.sentOfType("unlock").some((message) => (message.ids as string[]).includes("m1"))).toBe(false);
    expect(session.manualCount).toBe(1);
    session.unlockManual();
    expect(socket.sentOfType("unlock").some((message) => (message.ids as string[]).includes("m1"))).toBe(true);
    expect(session.manualCount).toBe(0);
  });

  it("visualizador não pede bloqueios", () => {
    const session = make();
    session.connect();
    const socket = sockets[0]!;
    socket.open();
    socket.receive({ t: "welcome", v: 1, you: { ...me, canEdit: false }, peers: [], locks: [] });
    session.setSelection(["e1"]);
    expect(socket.sentOfType("lock")).toHaveLength(0);
    // Ao ganhar permissão, o que já estava selecionado é bloqueado.
    socket.receive({ t: "peer-updated", sessionId: "me", canEdit: true });
    expect(socket.sentOfType("lock")[0]).toMatchObject({ ids: ["e1"] });
  });

  it("reconecta com espera crescente e refaz os bloqueios desejados", () => {
    const session = make();
    const first = goOnline(session);
    session.lockManual(["m1"]);
    first.drop(1006);
    expect(session.status).toBe("reconnecting");
    expect(session.peers).toEqual([]);
    vi.advanceTimersByTime(999);
    expect(sockets).toHaveLength(1);
    vi.advanceTimersByTime(2);
    expect(sockets).toHaveLength(2);

    sockets[1]!.drop(1006);
    vi.advanceTimersByTime(1999);
    expect(sockets).toHaveLength(2);
    vi.advanceTimersByTime(2);
    expect(sockets).toHaveLength(3);

    sockets[2]!.open();
    sockets[2]!.receive({ t: "welcome", v: 1, you: me, peers: [], locks: [] });
    expect(session.status).toBe("online");
    expect(sockets[2]!.sentOfType("lock")[0]).toMatchObject({ ids: ["m1"], kind: "manual" });
  });

  it("não reconecta em fechamento fatal e mostra o motivo", () => {
    const session = make();
    const socket = goOnline(session);
    socket.drop(4404);
    expect(session.status).toBe("error");
    expect(session.error).toMatch(/não encontrado/i);
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
  });

  it("disconnect encerra sem reconectar e limpa o estado", () => {
    const session = make();
    const socket = goOnline(session, [ana]);
    session.disconnect();
    expect(socket.closedWith).toBe(1000);
    expect(session.status).toBe("closed");
    expect(session.peers).toEqual([]);
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(1);
  });

  it("guarda o aviso de desenho atualizado por outra pessoa, mas não o dos próprios salvamentos", () => {
    const session = make();
    const socket = goOnline(session);
    socket.receive({ t: "drawing-updated", kind: "saved", at: "2026-01-01T00:00:00Z", by: { userId: "u-me", email: "eu@x.com" } });
    expect(session.notice).toBeNull();
    socket.receive({ t: "drawing-updated", kind: "saved", at: "2026-01-01T00:00:00Z", by: { userId: "u-ana", email: "ana@x.com" } });
    expect(session.notice).toMatchObject({ kind: "saved", by: { email: "ana@x.com" } });
    session.dismissNotice();
    expect(session.notice).toBeNull();
  });

  it("avisa os inscritos a cada mudança", () => {
    const session = make();
    const listener = vi.fn();
    session.subscribe(listener);
    const socket = goOnline(session);
    const calls = listener.mock.calls.length;
    socket.receive({ t: "peer-joined", peer: ana });
    expect(listener.mock.calls.length).toBeGreaterThan(calls);
    expect(session.getVersion()).toBeGreaterThan(0);
  });

  it("libera à força em blocos", () => {
    const session = make();
    const socket = goOnline(session);
    session.forceUnlock(["a", "b"]);
    expect(socket.sentOfType("unlock")[0]).toMatchObject({ ids: ["a", "b"], force: true });
  });
});
