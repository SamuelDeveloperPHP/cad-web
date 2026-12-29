import { CommandHistory, GenerateContoursCommand, ImportSurveyPointsCommand, collectTerrainSource, createEmptyDocument, planContours, planSurveyImport, type CadDocument, type PointEntity } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import { parseDxfDocument } from "./dxf";
import { serializeCadDocumentToDxf } from "./dxfExport";
import { serializeCadDocumentToDxfModern } from "./dxfExportModern";
import { CadIoValidationError, parseCadDocument, serializeCadDocument, createCadJsonChunks } from "./json";
import { createPlotPdf } from "./plot";
import { parseSvgDocument, serializeCadDocumentToSvg } from "./svg";

// Desenho em milímetros (a unidade dos desenhos do app) com 6 pontos de um plano inclinado e suas curvas de nível.
function topoDocument(): CadDocument {
  const empty = { ...createEmptyDocument("topo"), units: "mm" as const };
  const points = [
    { name: "A", easting: 333000, northing: 7394000, elevation: 10 },
    { name: "B", easting: 333100, northing: 7394000, elevation: 20 },
    { name: "C", easting: 333100, northing: 7394100, elevation: 20 },
    { name: "D", easting: 333000, northing: 7394100, elevation: 10 },
    { name: "E", easting: 333050, northing: 7394050, elevation: 15 },
    { name: "F", easting: 333050, northing: 7394000, elevation: 15 }
  ];
  const history = new CommandHistory(empty);

  history.execute(new ImportSurveyPointsCommand(planSurveyImport(empty, points, { idPrefix: "pt_", label: "both", labelHeight: 2000 })));

  const document = history.currentDocument;
  const plan = planContours(document, collectTerrainSource(document), {
    interval: 2,
    majorEvery: 5,
    smoothing: "polyline",
    simplifyTolerance: 0,
    labels: { enabled: true, textHeight: 2000, spacing: 60000, decimals: 0, onlyMajor: false },
    drawTin: false,
    idPrefix: "ct_"
  });

  history.execute(new GenerateContoursCommand(plan, true));

  return history.currentDocument;
}

describe("topografia no JSON nativo", () => {
  it("ida e volta exata de georreferência, pontos e curvas com cota", () => {
    const document = topoDocument();
    const text = serializeCadDocument(document);
    const restored = parseCadDocument(text);

    expect(restored.georeference).toEqual(document.georeference);
    expect(restored.entities).toEqual(document.entities);
    expect(restored.entities.some((entity) => entity.type === "point" && entity.elevation === 10)).toBe(true);
    expect(restored.entities.some((entity) => entity.type === "polyline" && entity.elevation === 12)).toBe(true);
    expect(parseCadDocument([...createCadJsonChunks(document)].join("")).georeference).toEqual(document.georeference);
  });

  it("guarda os data novos, o giro e a escala da georreferência (JSON e SVG) e recusa valores impossíveis", () => {
    const document = topoDocument();
    const converted = { ...document, georeference: { datum: "CORREGO_ALEGRE" as const, zone: 22, hemisphere: "S" as const, originEasting: 479064.793, originNorthing: 6677366.95, rotation: 0.0357, scale: 1.0032 } };

    expect(parseCadDocument(serializeCadDocument(converted)).georeference).toEqual(converted.georeference);
    expect(parseCadDocument([...createCadJsonChunks(converted)].join("")).georeference).toEqual(converted.georeference);
    expect(parseSvgDocument(serializeCadDocumentToSvg(converted)).georeference).toEqual(converted.georeference);
    expect(parseCadDocument(serializeCadDocument({ ...document, georeference: { ...document.georeference!, datum: "SAD69_96" } })).georeference?.datum).toBe("SAD69_96");

    for (const bad of [{ rotation: Number.NaN }, { rotation: 40 }, { scale: 0 }, { scale: 3 }, { datum: "NAD27" }]) {
      expect(() => parseCadDocument(serializeCadDocument({ ...document, georeference: { ...document.georeference!, ...bad } as never }))).toThrow(CadIoValidationError);
    }
  });

  it("rejeita georreferência e ponto inválidos", () => {
    const document = topoDocument();

    expect(() => parseCadDocument(serializeCadDocument({ ...document, georeference: { ...document.georeference!, zone: 99 } }))).toThrow(CadIoValidationError);
    const broken = { ...document, entities: [{ id: "p", type: "point", layerId: "layer_0", position: { x: 0, y: 0 }, elevation: Number.NaN } as unknown as PointEntity] };

    expect(() => serializeCadDocument(broken)).toThrow(CadIoValidationError);
    expect(() => serializeCadDocument({ ...document, entities: [{ id: "p", type: "point", layerId: "layer_0", position: { x: 0, y: 0 }, label: "tudo" } as unknown as PointEntity] })).toThrow(CadIoValidationError);
  });
});

describe("topografia no SVG", () => {
  it("exporta marcadores e rótulos e reimporta o documento exato", () => {
    const document = topoDocument();
    const svg = serializeCadDocumentToSvg(document);

    expect(svg).toContain('data-entity-type="point"');
    expect(svg).toContain("10,00");
    expect(svg).toContain('data-cad-entity');

    const back = parseSvgDocument(svg);

    expect(back.georeference).toEqual(document.georeference);
    expect(back.entities.filter((entity) => entity.type === "point")).toEqual(document.entities.filter((entity) => entity.type === "point"));
    expect(back.entities.filter((entity) => entity.type === "polyline").map((entity) => (entity as { elevation?: number }).elevation)).toEqual(
      document.entities.filter((entity) => entity.type === "polyline").map((entity) => (entity as { elevation?: number }).elevation)
    );
  });
});

describe("topografia no DXF", () => {
  it("R12: POINT com Z na unidade do desenho (mm), rótulos como TEXT e polilinhas com elevação", () => {
    const dxf = serializeCadDocumentToDxf(topoDocument());

    expect(dxf).toMatch(/\nPOINT\n/);
    expect(dxf).toMatch(/\nPOINT\n8\nPONTOS_TOPO\n10\n0\n20\n0\n30\n10000\n/);
    expect(dxf.split("\nTEXT\n").length).toBeGreaterThan(6);
  });

  it("R12 → importação devolve os pontos com a cota e as curvas com a elevação", () => {
    const document = topoDocument();
    const back = parseDxfDocument(serializeCadDocumentToDxf(document));
    const points = back.entities.filter((entity): entity is PointEntity => entity.type === "point");

    expect(points).toHaveLength(6);
    expect(points.map((point) => point.elevation).sort((a, b) => a! - b!)).toEqual([10, 10, 15, 15, 20, 20]);

    const elevations = back.entities.filter((entity) => entity.type === "polyline" && entity.elevation !== undefined).map((entity) => (entity as { elevation: number }).elevation);

    expect(elevations.length).toBeGreaterThan(0);
    expect(new Set(elevations).has(12)).toBe(true);
  });

  it("R2000/R2018: POINT e LWPOLYLINE com elevação (grupo 38) na unidade de saída", () => {
    const dxf = serializeCadDocumentToDxfModern(topoDocument(), { version: "R2018", unit: "m" }).replace(/\r\n/g, "\n");

    expect(dxf).toMatch(/\nPOINT\n/);
    expect(dxf).toMatch(/\n38\n12(\.0)?\n/);

    const back = parseDxfDocument(dxf);

    expect(back.entities.filter((entity) => entity.type === "point")).toHaveLength(6);
    expect(back.entities.some((entity) => entity.type === "polyline" && entity.elevation === 12)).toBe(true);
  });
});

describe("topografia no PDF", () => {
  it("planta com pontos e curvas gera o PDF sem pular entidades", async () => {
    const result = await createPlotPdf(topoDocument(), { area: { kind: "extents" } });

    expect(result).not.toBeNull();
    expect(result!.bytes.length).toBeGreaterThan(500);
    expect(result!.pageCount).toBe(1);
  });
});
