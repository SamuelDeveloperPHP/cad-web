import { describe, expect, it } from "vitest";
import { applyDocumentDelta, createEmptyDocument, diffDocumentDelta, type CadDocument, type CadEntity } from "@cad-web/cad-core";
import { checkLiveDelta, liveDeltaFromWire, liveDeltaToWire, liveDocumentFromWire } from "./liveWire";
import { toCadJsonDocument } from "./json";

const line = (id: string): CadEntity => ({ id, type: "line", layerId: "layer_0", start: { x: 0, y: 0 }, end: { x: 5, y: 5 } }) as unknown as CadEntity;

describe("fio da sincronização ao vivo", () => {
  it("renomeia units ↔ unit nos campos do delta", () => {
    const delta = { fields: { units: "cm", attributeDisplay: "off" }, removeFields: ["units", "georeference"] };
    const wire = liveDeltaToWire(delta);

    expect(wire.fields).toEqual({ unit: "cm", attributeDisplay: "off" });
    expect(wire.removeFields).toEqual(["unit", "georeference"]);
    expect(liveDeltaFromWire(wire)).toEqual(delta);
  });

  it("um retrato do formato nativo volta a ser o mesmo documento, e o delta aplicado no JSON equivale ao do kernel", () => {
    const base: CadDocument = { ...createEmptyDocument("d"), entities: [line("a"), line("b")] };
    const next: CadDocument = { ...base, entities: [line("a"), line("c")], georeference: { datum: "WGS84", zone: 22, hemisphere: "N", originEasting: 1, originNorthing: 2 } };
    const native = JSON.parse(JSON.stringify(toCadJsonDocument(base))) as Record<string, unknown>;
    const wire = JSON.parse(JSON.stringify(liveDeltaToWire(diffDocumentDelta(base, next)))) as ReturnType<typeof liveDeltaToWire>;

    // O servidor aplica o delta (genérico) sobre o JSON nativo; o resultado tem de ser o documento `next`.
    const applied = applyDocumentDelta(native as unknown as CadDocument, wire) as unknown as Record<string, unknown>;
    const restored = liveDocumentFromWire(applied);

    expect(restored.entities).toEqual(next.entities);
    expect(restored.georeference).toEqual(next.georeference);
    expect(restored.units).toBe(base.units);
  });
});

describe("conferência dos itens recebidos", () => {
  const broken = { id: "x", type: "line", layerId: "layer_0" };

  it("devolve o próprio delta quando tudo vale", () => {
    const delta = { collections: { entities: { key: "id" as const, insert: [line("a")], update: [line("b")], remove: ["c"] } } };
    const checked = checkLiveDelta(delta);

    expect(checked.rejected).toBe(0);
    expect(checked.delta).toBe(delta);
  });

  it("descarta entidades inválidas de inserção e de atualização e conta quantas", () => {
    const delta = { collections: { entities: { key: "id" as const, insert: [line("a"), broken, { type: "line" }], update: [broken, line("b")] } } };
    const checked = checkLiveDelta(delta);

    expect(checked.rejected).toBe(3);
    expect(checked.delta.collections?.entities?.insert?.map((item) => item.id)).toEqual(["a"]);
    expect(checked.delta.collections?.entities?.update?.map((item) => item.id)).toEqual(["b"]);
  });

  it("a posição pedida por um item descartado passa ao próximo da mesma corrida", () => {
    const delta = { collections: { entities: { key: "id" as const, insert: [broken, line("a"), line("b")], after: { x: "k" } } } };
    const checked = checkLiveDelta(delta);

    expect(checked.delta.collections?.entities?.insert?.map((item) => item.id)).toEqual(["a", "b"]);
    expect(checked.delta.collections?.entities?.after).toEqual({ a: "k" });
  });

  it("confere as entidades do layout em sub-delta e as definições de bloco", () => {
    const delta = {
      collections: {
        layouts: { key: "id" as const, preserve: ["entities"], update: [{ id: "L1", name: "A3", paper: { widthMm: 420, heightMm: 297 } }], nested: { L1: { entities: { key: "id" as const, insert: [broken, line("p")] } } } },
        blocks: { key: "name" as const, insert: [{ name: "B", basePoint: { x: 0, y: 0 }, entities: [broken] }, { name: "OK", basePoint: { x: 0, y: 0 }, entities: [line("q")] }] }
      }
    };
    const checked = checkLiveDelta(delta);

    expect(checked.rejected).toBe(2);
    expect(checked.delta.collections?.layouts?.update).toHaveLength(1);
    expect(checked.delta.collections?.layouts?.nested?.L1?.entities?.insert?.map((item) => item.id)).toEqual(["p"]);
    expect(checked.delta.collections?.blocks?.insert?.map((item) => item.name)).toEqual(["OK"]);
  });
});
