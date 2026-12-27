import { AddLayoutCommand, CommandHistory, createEmptyDocument, createLayout, layoutViewports, type CadDocument } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import { CadIoValidationError, parseCadDocument, serializeCadDocument, createCadJsonChunks, validateCadDocument } from "./json";
import { serializeCadDocumentToDxf } from "./dxfExport";
import { serializeCadDocumentToSvg } from "./svg";

function documentWithLayout(): CadDocument {
  const model: CadDocument = { ...createEmptyDocument("m"), entities: [{ id: "l", type: "line", layerId: "layer_0", start: { x: 0, y: 0 }, end: { x: 8000, y: 4000 } }] };
  const created = createLayout(model, { id: "lay", name: "Planta", format: "A3", orientation: "landscape", sheet: { fields: { TITULO: "Térreo" } }, viewport: { id: "vp", ratio: 1 / 100 } });
  const history = new CommandHistory(model);
  history.execute(new AddLayoutCommand(created.layout, created.document));
  return history.currentDocument;
}

describe("layouts no JSON nativo", () => {
  it("ida e volta exata, com janela, trava e camadas congeladas", () => {
    const document = documentWithLayout();
    const layout = document.layouts![0]!;
    const vp = layoutViewports(layout)[0]!;
    const edited: CadDocument = { ...document, layouts: [{ ...layout, entities: layout.entities.map((entity) => (entity.id === vp.id ? { ...vp, locked: true, frozenLayerIds: ["layer_0"], showFrame: false } : entity)) }] };

    const restored = parseCadDocument(serializeCadDocument(edited));
    expect(restored.layouts).toEqual(edited.layouts);
    expect(layoutViewports(restored.layouts![0]!)[0]).toMatchObject({ locked: true, frozenLayerIds: ["layer_0"], showFrame: false, scale: 1 / 100 });
  });

  it("a gravação em pedaços traz os layouts", () => {
    const text = [...createCadJsonChunks(documentWithLayout())].join("");
    expect(JSON.parse(text).layouts).toHaveLength(1);
    expect(parseCadDocument(text).layouts?.[0]?.name).toBe("Planta");
  });

  it("documento sem layouts não ganha o campo", () => {
    const text = serializeCadDocument(createEmptyDocument("x"));
    expect(text).not.toContain("layouts");
    expect(parseCadDocument(text).layouts).toBeUndefined();
  });

  it("rejeita layout e janela inválidos", () => {
    const document = documentWithLayout();
    const layout = document.layouts![0]!;
    const vp = layoutViewports(layout)[0]!;
    const withViewport = (patch: Record<string, unknown>): CadDocument => ({ ...document, layouts: [{ ...layout, entities: layout.entities.map((entity) => (entity.id === vp.id ? ({ ...vp, ...patch } as typeof vp) : entity)) }] });

    expect(() => validateCadDocument(withViewport({ scale: 0 }))).toThrow(CadIoValidationError);
    expect(() => validateCadDocument(withViewport({ width: -5 }))).toThrow(/width/);
    expect(() => validateCadDocument(withViewport({ center: { x: "a", y: 1 } }))).toThrow(/center/);
    expect(() => validateCadDocument(withViewport({ locked: "sim" }))).toThrow(/locked/);
    expect(() => validateCadDocument(withViewport({ frozenLayerIds: [1] }))).toThrow(/frozenLayerIds/);
    expect(() => validateCadDocument({ ...document, layouts: [layout, layout] })).toThrow(/unique/);
    expect(() => validateCadDocument({ ...document, layouts: [{ ...layout, paper: { widthMm: 0, heightMm: 10 } }] })).toThrow(/paper/);
    expect(() => validateCadDocument({ ...document, layouts: "x" as never })).toThrow(/layouts/);
  });

  it("SVG e DXF do modelo ignoram os layouts sem quebrar", () => {
    const document = documentWithLayout();
    expect(serializeCadDocumentToSvg(document)).toContain("<svg");
    expect(serializeCadDocumentToDxf(document)).toContain("ENTITIES");
  });
});
