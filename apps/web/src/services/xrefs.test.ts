import { describe, expect, it } from "vitest";
import { createEmptyDocument, type CadDocument, type CadXrefDefinition } from "@cad-web/cad-core";
import { XrefLoadError, XrefManager, xrefSourceKey, type XrefDeps, type XrefSourceDocument } from "./xrefs";

const doc = (id: string, xrefs: CadXrefDefinition[] = []): CadDocument => ({ ...createEmptyDocument(id), ...(xrefs.length > 0 ? { xrefs } : {}) });
const cloud = (id: string, drawingId: string, extra: Partial<CadXrefDefinition> = {}, commitId?: string): CadXrefDefinition => ({
  id,
  name: id.toUpperCase(),
  source: { kind: "cloud", drawingId, name: drawingId, ...(commitId !== undefined ? { commitId } : {}) },
  ...extra
});
const file = (id: string, hash?: string): CadXrefDefinition => ({ id, name: id.toUpperCase(), source: { kind: "file", fileName: `${id}.dxf`, ...(hash !== undefined ? { hash } : {}) } });
const HASH = "a".repeat(64);
const flush = async () => {
  for (let index = 0; index < 12; index += 1) {
    await Promise.resolve();
  }
};

type Fake = { deps: XrefDeps; drawings: Map<string, XrefSourceDocument>; files: Map<string, CadDocument>; loads: string[]; revisions: Map<string, string | null> };

function fake(): Fake {
  const drawings = new Map<string, XrefSourceDocument>();
  const files = new Map<string, CadDocument>();
  const revisions = new Map<string, string | null>();
  const loads: string[] = [];

  return {
    drawings,
    files,
    loads,
    revisions,
    deps: {
      loadCloud: async (drawingId, commitId) => {
        loads.push(commitId === undefined ? drawingId : `${drawingId}@${commitId}`);
        const found = drawings.get(drawingId);

        if (found === undefined) throw new XrefLoadError("notFound", "não existe");
        if (drawingId === "negado") throw new XrefLoadError("denied", "sem permissão");

        return found;
      },
      cloudRevision: async (drawingId) => (revisions.has(drawingId) ? revisions.get(drawingId)! : (drawings.get(drawingId)?.revision ?? null)),
      loadFile: async (hash) => files.get(hash) ?? null
    }
  };
}

describe("XrefManager", () => {
  it("lê o desenho da nuvem e entrega o conteúdo e o estado", async () => {
    const f = fake();
    f.drawings.set("d1", { document: doc("d1"), revision: "r1", name: "Estrutura" });
    const manager = new XrefManager(f.deps);

    manager.update("host", [cloud("x1", "d1")]);
    expect(manager.snapshot().infos.get("x1")?.status).toBe("loading");
    await flush();

    const snapshot = manager.snapshot();

    expect(snapshot.infos.get("x1")).toMatchObject({ status: "loaded", sourceName: "Estrutura", outdated: false, pinned: false });
    expect(snapshot.contents.get("x1")?.document.id).toBe("d1");
  });

  it("não lê de novo o que já leu e mantém a mesma instância enquanto nada muda", async () => {
    const f = fake();
    f.drawings.set("d1", { document: doc("d1"), revision: "r1", name: "A" });
    const manager = new XrefManager(f.deps);
    const definitions = [cloud("x1", "d1")];

    manager.update("host", definitions);
    await flush();
    const before = manager.snapshot();
    manager.update("host", [...definitions]);

    expect(f.loads).toEqual(["d1"]);
    expect(manager.snapshot().contents).toBe(before.contents);
    expect(manager.snapshot().infos).toBe(before.infos);
  });

  it("separa desenho inexistente, sem permissão e falha de leitura", async () => {
    const f = fake();
    f.drawings.set("negado", { document: doc("n"), revision: "r", name: "N" });
    const manager = new XrefManager(f.deps);

    manager.update("host", [cloud("x1", "some"), cloud("x2", "negado")]);
    await flush();

    expect(manager.snapshot().infos.get("x1")).toMatchObject({ status: "notFound", message: "não existe" });
    expect(manager.snapshot().infos.get("x2")).toMatchObject({ status: "denied" });
    expect(manager.snapshot().contents.size).toBe(0);
  });

  it("arquivo: sem hash fica faltando; com hash lê do navegador e destrava quando o arquivo chega", async () => {
    const f = fake();
    const manager = new XrefManager(f.deps);

    manager.update("host", [file("f1"), file("f2", HASH)]);
    await flush();
    expect(manager.snapshot().infos.get("f1")?.status).toBe("missing");
    expect(manager.snapshot().infos.get("f2")).toMatchObject({ status: "missing" });

    f.files.set(HASH, doc("arquivo"));
    manager.retryFailed();
    await flush();

    expect(manager.snapshot().infos.get("f2")).toMatchObject({ status: "loaded", sourceName: "f2.dxf", pinned: true });
    expect(manager.snapshot().contents.get("f2")?.document.id).toBe("arquivo");
  });

  it("resolve referências aninhadas e junta o conteúdo delas", async () => {
    const f = fake();
    f.drawings.set("b", { document: doc("b", [cloud("xc", "c")]), revision: "1", name: "B" });
    f.drawings.set("c", { document: doc("c"), revision: "1", name: "C" });
    const manager = new XrefManager(f.deps);

    manager.update("host", [cloud("xb", "b")]);
    await flush();

    const content = manager.snapshot().contents.get("xb")!;

    expect(content.document.id).toBe("b");
    expect(content.contents?.get("xc")?.document.id).toBe("c");
    expect(manager.snapshot().infos.get("xb")?.nestedIssues).toEqual([]);
  });

  it("não carrega a sobreposição nem a descarregada da origem", async () => {
    const f = fake();
    f.drawings.set("b", { document: doc("b", [cloud("o", "overlay", { overlay: true }), cloud("u", "unloaded", { unloaded: true })]), revision: "1", name: "B" });
    const manager = new XrefManager(f.deps);

    manager.update("host", [cloud("xb", "b")]);
    await flush();

    expect(f.loads).toEqual(["b"]);
    expect(manager.snapshot().contents.get("xb")?.contents).toBeUndefined();
  });

  it("barra o ciclo: o desenho que se referencia e a origem que volta para o desenho aberto", async () => {
    const f = fake();
    f.drawings.set("b", { document: doc("b", [cloud("volta", "host")]), revision: "1", name: "B" });
    f.drawings.set("loop", { document: doc("loop", [cloud("de-novo", "loop")]), revision: "1", name: "Loop" });
    const manager = new XrefManager(f.deps);

    manager.update("host", [cloud("self", "host"), cloud("xb", "b"), cloud("xl", "loop")]);
    await flush();

    expect(manager.snapshot().infos.get("self")?.status).toBe("cycle");
    expect(manager.snapshot().infos.get("xb")?.status).toBe("loaded");
    expect(manager.snapshot().infos.get("xb")?.nestedIssues[0]).toContain("ciclo");
    expect(manager.snapshot().infos.get("xl")?.nestedIssues[0]).toContain("ciclo");
    expect(manager.snapshot().contents.get("xb")?.contents).toBeUndefined();
  });

  it("limita a profundidade do aninhamento", async () => {
    const f = fake();

    for (let level = 0; level < 12; level += 1) {
      f.drawings.set(`n${level}`, { document: doc(`n${level}`, level < 11 ? [cloud(`x${level + 1}`, `n${level + 1}`)] : []), revision: "1", name: `N${level}` });
    }

    const manager = new XrefManager(f.deps);

    manager.update("host", [cloud("x0", "n0")]);

    for (let index = 0; index < 14; index += 1) await flush();

    const info = manager.snapshot().infos.get("x0")!;

    expect(info.status).toBe("loaded");
    expect(info.nestedIssues.join(" ")).toContain("níveis");
  });

  it("avisa que a origem mudou, recarrega e mantém a versão fixa", async () => {
    const f = fake();
    f.drawings.set("d1", { document: doc("d1"), revision: "r1", name: "A" });
    f.drawings.set("d2", { document: doc("d2"), revision: "r1", name: "B" });
    const manager = new XrefManager(f.deps);

    manager.update("host", [cloud("x1", "d1"), cloud("x2", "d2", {}, "commit-1")]);
    await flush();
    const firstContent = manager.snapshot().contents.get("x1");

    await manager.checkForUpdates();
    expect(manager.snapshot().infos.get("x1")?.outdated).toBe(false);

    f.drawings.set("d1", { document: doc("d1-v2"), revision: "r2", name: "A" });
    f.revisions.set("d2", "outra");
    await manager.checkForUpdates();

    expect(manager.snapshot().infos.get("x1")?.outdated).toBe(true);
    // A versão fixa nunca fica desatualizada.
    expect(manager.snapshot().infos.get("x2")).toMatchObject({ outdated: false, pinned: true });

    manager.reload();
    await flush();

    expect(manager.snapshot().infos.get("x1")?.outdated).toBe(false);
    expect(manager.snapshot().contents.get("x1")).not.toBe(firstContent);
    expect(manager.snapshot().contents.get("x1")?.document.id).toBe("d1-v2");
    expect(f.loads.filter((load) => load === "d2@commit-1")).toHaveLength(1);
  });

  it("recarrega sozinho quando o modo automático está ligado", async () => {
    const f = fake();
    f.drawings.set("d1", { document: doc("d1"), revision: "r1", name: "A" });
    const manager = new XrefManager(f.deps);
    manager.setAutoReload(true);

    manager.update("host", [cloud("x1", "d1")]);
    await flush();
    f.drawings.set("d1", { document: doc("d1-v2"), revision: "r2", name: "A" });
    await manager.checkForUpdates();
    await flush();

    expect(manager.snapshot().contents.get("x1")?.document.id).toBe("d1-v2");
    expect(manager.snapshot().infos.get("x1")?.outdated).toBe(false);
  });

  it("a referência descarregada não é lida e a chave da origem distingue versão e arquivo", async () => {
    const f = fake();
    f.drawings.set("d1", { document: doc("d1"), revision: "r1", name: "A" });
    const manager = new XrefManager(f.deps);

    manager.update("host", [cloud("x1", "d1", { unloaded: true })]);
    await flush();

    expect(manager.snapshot().infos.get("x1")?.status).toBe("unloaded");
    expect(f.loads).toEqual([]);
    expect(xrefSourceKey(cloud("a", "d").source)).toBe("cloud:d");
    expect(xrefSourceKey(cloud("a", "d", {}, "c").source)).toBe("cloud:d@c");
    expect(xrefSourceKey(file("a", HASH).source)).toBe(`file:${HASH}`);
    expect(xrefSourceKey(file("a").source)).toBeNull();
  });
});
