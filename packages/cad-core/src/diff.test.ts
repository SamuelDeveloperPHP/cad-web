import { describe, expect, it } from "vitest";
import { createEmptyDocument, diffDocuments, mergeDocuments, type CadDocument, type CadEntity } from "./index";

function docWith(entities: CadEntity[]): CadDocument {
  return { ...createEmptyDocument("doc"), entities };
}

function line(id: string, endX: number): CadEntity {
  return { id, layerId: "layer_0", type: "line", start: { x: 0, y: 0 }, end: { x: endX, y: 0 } };
}

describe("diffDocuments", () => {
  it("detecta entidades adicionadas, removidas e modificadas", () => {
    const previous = docWith([line("a", 10), line("b", 20)]);
    const next = docWith([line("b", 99), line("c", 30)]);

    const diff = diffDocuments(previous, next);

    expect(diff.added.map((e) => e.id)).toEqual(["c"]);
    expect(diff.removed.map((e) => e.id)).toEqual(["a"]);
    expect(diff.modified.map((m) => m.after.id)).toEqual(["b"]);
    expect(diff.modified[0]?.before.type).toBe("line");
  });

  it("documentos iguais nao acusam mudanca", () => {
    const diff = diffDocuments(docWith([line("a", 10)]), docWith([line("a", 10)]));

    expect(diff.added).toHaveLength(0);
    expect(diff.removed).toHaveLength(0);
    expect(diff.modified).toHaveLength(0);
  });

  it("ignora a ordem das propriedades na comparacao", () => {
    const reordered: CadEntity = {
      type: "line",
      end: { y: 0, x: 10 },
      start: { y: 0, x: 0 },
      layerId: "layer_0",
      id: "a",
    };

    const diff = diffDocuments(docWith([line("a", 10)]), docWith([reordered]));

    expect(diff.modified).toHaveLength(0);
  });
});

describe("layouts no diff e no merge", () => {
  const layout = (id: string, name: string, extra = 0) => ({ id, name, paper: { widthMm: 420, heightMm: 297 }, entities: Array.from({ length: extra }, (_, index): CadEntity => ({ id: `${id}-${index}`, type: "line", layerId: "layer_0", start: { x: 0, y: 0 }, end: { x: 1, y: index } })) });
  const withLayouts = (layouts: ReadonlyArray<ReturnType<typeof layout>>): CadDocument => ({ ...createEmptyDocument("d"), layouts });

  it("diff conta layouts adicionados, removidos e modificados", () => {
    const before = withLayouts([layout("a", "A"), layout("b", "B")]);
    const after = withLayouts([layout("a", "A", 2), layout("c", "C")]);
    const diff = diffDocuments(before, after);

    expect(diff.layouts.added.map((entry) => entry.id)).toEqual(["c"]);
    expect(diff.layouts.removed.map((entry) => entry.id)).toEqual(["b"]);
    expect(diff.layouts.modified.map((entry) => entry.after.id)).toEqual(["a"]);
    expect(diffDocuments(createEmptyDocument("x"), createEmptyDocument("y")).layouts).toEqual({ added: [], removed: [], modified: [] });
  });

  it("merge: alteração de um lado fica, layout novo entra e conflito no mesmo layout é reportado", () => {
    const base = withLayouts([layout("a", "A")]);
    const ours = withLayouts([layout("a", "A", 1)]);
    const theirs = withLayouts([layout("a", "A"), layout("n", "Novo")]);
    const result = mergeDocuments(base, ours, theirs);

    expect(result.conflicts).toEqual([]);
    expect(result.merged?.layouts?.map((entry) => [entry.id, entry.entities.length])).toEqual([["a", 1], ["n", 0]]);

    const conflict = mergeDocuments(base, withLayouts([layout("a", "A", 1)]), withLayouts([layout("a", "Outro nome")]));
    expect(conflict.merged).toBeNull();
    expect(conflict.conflicts).toMatchObject([{ entityId: "a", kind: "modified-both" }]);
    expect(conflict.conflicts[0]?.layout?.ours?.entities).toHaveLength(1);

    const deleted = mergeDocuments(base, withLayouts([layout("a", "A", 1)]), withLayouts([]));
    expect(deleted.conflicts).toMatchObject([{ kind: "modified-deleted" }]);
    expect(mergeDocuments(base, base, withLayouts([])).merged?.layouts).toEqual([]);
  });
});
