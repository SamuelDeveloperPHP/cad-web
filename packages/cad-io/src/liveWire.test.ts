import { describe, expect, it } from "vitest";
import { applyDocumentDelta, createEmptyDocument, diffDocumentDelta, type CadDocument, type CadEntity } from "@cad-web/cad-core";
import { liveDeltaFromWire, liveDeltaToWire, liveDocumentFromWire } from "./liveWire";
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
