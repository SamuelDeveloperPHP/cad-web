import { createEmptyDocument, type CadDocument, type CadEntity, type LineType } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import { parseDxfDocument } from "./dxf";
import { serializeCadDocumentToDxf } from "./dxfExport";
import { serializeCadDocumentToDxfModern } from "./dxfExportModern";
import { serializeCadDocumentToSvg } from "./svg";
import { parseSvgDocument } from "./svg";
import { CadIoValidationError, parseCadDocument, serializeCadDocument } from "./json";

const line = (id: string, layerId: string, extra: Partial<CadEntity> = {}): CadEntity => ({ id, layerId, type: "line", start: { x: 0, y: 0 }, end: { x: 10, y: -10 }, ...extra }) as CadEntity;

function sample(): CadDocument {
  const base = createEmptyDocument("ls");
  return {
    ...base,
    layers: [
      ...base.layers,
      { id: "l_eixo", name: "EIXO", color: "#ff0000", visible: true, locked: false, order: 1, lineType: "center", lineThickness: 1.4 },
      { id: "l_oculta", name: "OCULTA", color: "#00ff00", visible: true, locked: false, order: 2, lineType: "hidden" }
    ],
    entities: [line("a", "l_eixo"), line("b", "l_eixo", { lineType: "solid", lineThickness: 2.8 }), line("c", "l_oculta"), line("d", "layer_0", { lineType: "dashdot" })]
  };
}

const TYPES: ReadonlyArray<readonly [string, LineType]> = [
  ["CONTINUOUS", "solid"], ["DASHED", "dashed"], ["ACAD_ISO02W100", "dashed"], ["DOT", "dotted"], ["DOTTED", "dotted"],
  ["DASHDOT", "dashdot"], ["DASHDOT2", "dashdot"], ["PHANTOM", "dashdot"], ["DIVIDE", "dashdot"], ["BORDER", "dashdot"],
  ["CENTER", "center"], ["CENTER2", "center"], ["CENTERX2", "center"], ["HIDDEN", "hidden"], ["HIDDEN2", "hidden"]
];

const dxfLayer = (lineType: string) =>
  ["0", "SECTION", "2", "HEADER", "0", "ENDSEC", "0", "SECTION", "2", "TABLES", "0", "TABLE", "2", "LAYER", "0", "LAYER", "2", "L", "70", "0", "62", "7", "6", lineType, "0", "ENDTAB", "0", "ENDSEC", "0", "SECTION", "2", "ENTITIES", "0", "LINE", "8", "L", "10", "0", "20", "0", "11", "1", "21", "0", "0", "ENDSEC", "0", "EOF"].join("\n");

describe("tipos de linha na importação do DXF", () => {
  it.each(TYPES)("o tipo %s da camada vira %s", (name, expected) => {
    const layer = parseDxfDocument(dxfLayer(name)).layers.find((candidate) => candidate.name === "L")!;
    expect(layer.lineType).toBe(expected === "solid" ? undefined : expected);
  });
});

describe("tipo e espessura de linha da camada na exportação", () => {
  const roundTrip = (dxf: string) => parseDxfDocument(dxf);

  it.each([
    ["R12", (document: CadDocument) => serializeCadDocumentToDxf(document)],
    ["R2000", (document: CadDocument) => serializeCadDocumentToDxfModern(document, { version: "R2000" })],
    ["R2018", (document: CadDocument) => serializeCadDocumentToDxfModern(document, { version: "R2018" })]
  ])("%s: a camada mantém o tipo e a entidade só guarda o que difere", (_name, serialize) => {
    const imported = roundTrip(serialize(sample()));
    const eixo = imported.layers.find((layer) => layer.name === "EIXO")!;
    const oculta = imported.layers.find((layer) => layer.name === "OCULTA")!;

    expect(eixo.lineType).toBe("center");
    expect(oculta.lineType).toBe("hidden");
    // Dois tipos declarados na tabela e usados na entidade 'dashdot' que pertence à camada 0.
    expect(imported.entities.map((entity) => entity.lineType)).toEqual([undefined, "solid", undefined, "dashdot"]);
  });

  it("R2000/R2018 gravam a espessura da camada (370) e a da entidade", () => {
    const imported = roundTrip(serializeCadDocumentToDxfModern(sample(), { version: "R2018" }));
    const eixo = imported.layers.find((layer) => layer.name === "EIXO")!;

    expect(eixo.lineThickness).toBeCloseTo(1.4, 6);
    expect(imported.entities[1]!.lineThickness).toBeCloseTo(2.8, 6);
    expect(imported.entities[0]!.lineThickness).toBeUndefined();
  });

  it("a tabela LTYPE declara todos os tipos (o AutoCAD recusa nome de tipo sem declaração)", () => {
    for (const dxf of [serializeCadDocumentToDxf(sample()), serializeCadDocumentToDxfModern(sample(), { version: "R2018" })]) {
      for (const name of ["CONTINUOUS", "DASHED", "DOT", "DASHDOT", "CENTER", "HIDDEN"]) {
        expect(dxf.split(/\r?\n/).some((value) => value.trim().toUpperCase() === name)).toBe(true);
      }
    }
  });
});

describe("tipo e espessura de linha da camada no SVG", () => {
  it("vão no grupo da camada, a entidade contínua desliga o tracejado herdado e a ida e volta preserva a camada", () => {
    const svg = serializeCadDocumentToSvg(sample());

    expect(svg).toContain('data-layer-id="l_eixo" data-layer-name="EIXO" stroke-width="1.4" stroke-dasharray="16 3 4 3"');
    expect(svg).toContain('stroke-dasharray="none"');
    expect(svg).toContain('stroke-dasharray="12 3 2 3"');

    const back = parseSvgDocument(svg);
    expect(back.layers.find((layer) => layer.id === "l_eixo")).toMatchObject({ lineType: "center", lineThickness: 1.4 });
  });
});

describe("validação do tipo e da espessura da camada no JSON", () => {
  it("ida e volta preserva e recusa valores inválidos", () => {
    const back = parseCadDocument(serializeCadDocument(sample()));
    expect(back.layers[1]).toMatchObject({ lineType: "center", lineThickness: 1.4 });

    const bad = (layer: object) => () => parseCadDocument(serializeCadDocument({ ...sample(), layers: [{ ...sample().layers[0]!, ...layer }] } as CadDocument));
    expect(bad({ lineType: "ondulada" })).toThrow(CadIoValidationError);
    expect(bad({ lineThickness: -1 })).toThrow(CadIoValidationError);
    expect(bad({ lineThickness: "grossa" })).toThrow(CadIoValidationError);
  });
});
