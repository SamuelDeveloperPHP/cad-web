import { describe, expect, it } from "vitest";
import { applyXrefs, AttachXrefCommand, createEmptyDocument, diffDocumentDelta, type BlockReferenceEntity, type CadDocument, type CadXrefDefinition } from "@cad-web/cad-core";
import { CadIoValidationError, checkLiveDelta, parseCadDocument, parseSvgDocument, serializeCadDocument, serializeCadDocumentToSvg } from "./index";

const HASH = "cd".repeat(32);
const cloud: CadXrefDefinition = {
  id: "x1",
  name: "Estrutura",
  source: { kind: "cloud", drawingId: "d1", name: "Estrutura.cad", commitId: "c9" },
  layerOverrides: { paredes: { visible: false, color: "#00ff00", lineType: "dashed", lineThickness: 0.5 } }
};
const file: CadXrefDefinition = { id: "x2", name: "Hidraulica", source: { kind: "file", fileName: "hidr.dxf", hash: HASH }, overlay: true, unloaded: true };
const reference: BlockReferenceEntity = {
  id: "r1",
  type: "block",
  layerId: "layer_0",
  blockName: "Estrutura",
  position: { x: 10, y: 20 },
  rotation: 0.5,
  scaleX: 2,
  clip: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }],
  clipOff: true
};

function documentWithXrefs(): CadDocument {
  const base = createEmptyDocument("doc");
  const attached = new AttachXrefCommand(cloud, reference).execute(base);

  return { ...attached, xrefs: [...(attached.xrefs ?? []), file] };
}

describe("JSON com referências externas", () => {
  it("ida e volta preserva as referências e o recorte da inserção", () => {
    const parsed = parseCadDocument(serializeCadDocument(documentWithXrefs()));

    expect(parsed.xrefs).toEqual([cloud, file]);
    expect(parsed.entities.find((item) => item.type === "block")).toEqual(reference);
  });

  it("documento sem referências não leva o campo", () => {
    expect(serializeCadDocument(createEmptyDocument("doc"))).not.toContain('"xrefs"');
  });

  it("recusa origem inválida, nome repetido ou proibido, hash ruim e recorte curto", () => {
    const bad = (change: (document: Record<string, any>) => void) => {
      const document = JSON.parse(serializeCadDocument(documentWithXrefs()));
      change(document);
      return () => parseCadDocument(JSON.stringify(document));
    };

    expect(bad((document) => { document.xrefs[0].source = { kind: "nuvem" }; })).toThrow(CadIoValidationError);
    expect(bad((document) => { document.xrefs[1].source.hash = "xyz"; })).toThrow(CadIoValidationError);
    expect(bad((document) => { document.xrefs[1].name = "estrutura"; })).toThrow(CadIoValidationError);
    expect(bad((document) => { document.xrefs[1].name = "A|B"; })).toThrow(CadIoValidationError);
    expect(bad((document) => { document.xrefs[1].id = "x1"; })).toThrow(CadIoValidationError);
    expect(bad((document) => { document.xrefs[0].overlay = "sim"; })).toThrow(CadIoValidationError);
    expect(bad((document) => { document.xrefs[0].layerOverrides.paredes.lineType = "ondulado"; })).toThrow(CadIoValidationError);
    expect(bad((document) => { document.xrefs[0].layerOverrides.paredes.visible = 1; })).toThrow(CadIoValidationError);
    expect(bad((document) => { document.xrefs = {}; })).toThrow(CadIoValidationError);
    expect(bad((document) => { document.entities[0].clip = [{ x: 0, y: 0 }, { x: 1, y: 1 }]; })).toThrow(CadIoValidationError);
    expect(bad((document) => { document.entities[0].clip[1] = { x: "a", y: 0 }; })).toThrow(CadIoValidationError);
    expect(bad((document) => { document.entities[0].clipOff = "sim"; })).toThrow(CadIoValidationError);
  });
});

describe("canal ao vivo", () => {
  it("aceita as referências e o recorte e descarta as inválidas", () => {
    const delta = diffDocumentDelta(createEmptyDocument("doc"), documentWithXrefs());

    expect(checkLiveDelta(delta).rejected).toBe(0);

    const broken = JSON.parse(JSON.stringify(delta));
    broken.collections.xrefs.insert[0].source = { kind: "file" };
    broken.collections.entities.insert[0].clip = [{ x: 0, y: 0 }];

    expect(checkLiveDelta(broken).rejected).toBe(2);
  });
});

describe("SVG com referências externas", () => {
  it("ida e volta pelo SVG preserva as referências", () => {
    const parsed = parseSvgDocument(serializeCadDocumentToSvg(documentWithXrefs()));

    expect(parsed.xrefs).toEqual([cloud, file]);
  });

  it("o SVG do desenho efetivo desenha a referência, mas não grava camadas e blocos virtuais no payload", () => {
    const origin: CadDocument = {
      ...createEmptyDocument("origem"),
      layers: [{ id: "layer_0", name: "0", color: "#ffffff", visible: true, locked: false, order: 0 }, { id: "paredes", name: "Paredes", color: "#ff0000", visible: true, locked: false, order: 1 }],
      entities: [{ id: "w", type: "line", layerId: "paredes", start: { x: 0, y: 0 }, end: { x: 80, y: 0 } }]
    };
    // A camada PAREDES da origem vem escondida pela sobrescrita da referência de teste: aqui ela entra visível.
    const real = documentWithXrefs();
    const visible: CadDocument = { ...real, xrefs: real.xrefs!.map((xref) => (xref.id === "x1" ? { ...xref, layerOverrides: {} } : xref)) };
    const effective = applyXrefs(visible, new Map([["x1", { document: origin }]]));

    expect(effective.layers.some((layer) => layer.xref !== undefined)).toBe(true);

    const svg = serializeCadDocumentToSvg(effective);
    const parsed = parseSvgDocument(svg);

    // A geometria da referência aparece no desenho (a linha da origem, na camada virtual).
    expect(svg).toContain('data-layer-id="xref:x1:paredes"');
    expect(parsed.layers.every((layer) => layer.xref === undefined)).toBe(true);
    expect((parsed.blocks ?? []).every((block) => block.xref === undefined)).toBe(true);
    expect(parsed.xrefs).toEqual([{ ...cloud, layerOverrides: {} }, file]);
    expect(parsed.layers.map((layer) => layer.id)).toEqual(real.layers.map((layer) => layer.id));

    // Com a camada escondida neste desenho (sobrescrita do `cloud` original), a linha dela some do SVG.
    const hidden = applyXrefs(real, new Map([["x1", { document: origin }]]));

    expect(serializeCadDocumentToSvg(hidden)).not.toContain('data-layer-id="xref:x1:paredes"');
  });
});
