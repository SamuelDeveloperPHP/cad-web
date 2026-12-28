import { describe, expect, it } from "vitest";
import { CommandHistory, createEmptyDocument, mirrorEntity, moveEntity, rotateEntity, scaleEntity, type CadDocument, type PointEntity } from "./index";
import {
  GenerateContoursCommand,
  ImportSurveyPointsCommand,
  SetGeoreferenceCommand,
  collectTerrainSource,
  formatElevation,
  georeferenceFromLatLon,
  modelToLatLon,
  modelToUtm,
  planContours,
  planSurveyImport,
  pointLabelTexts,
  surveyPointsOfDocument,
  suggestContourInterval,
  translateDocumentToUtm,
  utmToModel,
  type ContourPlanOptions,
  type SurveyPointInput
} from "./survey";
import { entityBoundingBox } from "./spatial";

function grid(): SurveyPointInput[] {
  const points: SurveyPointInput[] = [];

  for (let i = 0; i <= 20; i++) {
    for (let j = 0; j <= 20; j++) {
      // Morro: cota máxima de 25 m no centro.
      points.push({ name: `P${i * 21 + j + 1}`, easting: 333000 + i * 10, northing: 7394000 + j * 10, elevation: 25 - Math.hypot(i - 10, j - 10) * 2 });
    }
  }

  return points;
}

const contourOptions: ContourPlanOptions = {
  interval: 2,
  majorEvery: 5,
  smoothing: "polyline",
  simplifyTolerance: 0,
  labels: { enabled: true, textHeight: 2.5, spacing: 80, decimals: 0, onlyMajor: true },
  drawTin: false,
  idPrefix: "ct_"
};

function withPoints(options?: { units?: CadDocument["units"] }): CadDocument {
  const empty = createEmptyDocument("topo");
  const document: CadDocument = options?.units === undefined ? { ...empty, units: "m" } : { ...empty, units: options.units };
  const plan = planSurveyImport(document, grid(), { idPrefix: "pt_" });

  return new ImportSurveyPointsCommand(plan).execute(document);
}

describe("georreferência", () => {
  it("converte entre desenho e UTM (Y para baixo = Norte para cima) respeitando a unidade", () => {
    const meters: CadDocument = { ...createEmptyDocument("a"), units: "m", georeference: { datum: "SIRGAS2000", zone: 23, hemisphere: "S", originEasting: 333000, originNorthing: 7394000 } };
    const mm: CadDocument = { ...meters, units: "mm" };

    expect(modelToUtm(meters, { x: 10, y: -20 })).toEqual({ easting: 333010, northing: 7394020 });
    expect(modelToUtm(mm, { x: 10000, y: -20000 })).toEqual({ easting: 333010, northing: 7394020 });
    expect(utmToModel(meters, 333010, 7394020)).toEqual({ x: 10, y: -20 });
    expect(modelToUtm(createEmptyDocument("b"), { x: 1, y: 1 })).toBeNull();
  });

  it("volta a latitude/longitude e cria a referência a partir dela", () => {
    const reference = georeferenceFromLatLon({ latitude: -23.5505, longitude: -46.6333 }, "SIRGAS2000");
    const document: CadDocument = { ...createEmptyDocument("a"), units: "m", georeference: reference };
    const back = modelToLatLon(document, { x: 0, y: 0 });

    expect(reference.zone).toBe(23);
    expect(reference.hemisphere).toBe("S");
    expect(back!.latitude).toBeCloseTo(-23.5505, 8);
    expect(back!.longitude).toBeCloseTo(-46.6333, 8);
  });

  it("SetGeoreferenceCommand desfaz e refaz", () => {
    const history = new CommandHistory(createEmptyDocument("a"));
    const reference = { datum: "WGS84" as const, zone: 22, hemisphere: "S" as const, originEasting: 500000, originNorthing: 7000000 };

    history.execute(new SetGeoreferenceCommand(reference));
    expect(history.currentDocument.georeference).toEqual(reference);
    history.undo();
    expect(history.currentDocument.georeference).toBeUndefined();
    history.redo();
    expect(history.currentDocument.georeference).toEqual(reference);
  });

  it("exporta deslocado para as coordenadas UTM reais", () => {
    const document = withPoints();
    const moved = translateDocumentToUtm(document);
    const first = moved.entities[0] as PointEntity;
    const reference = document.georeference!;

    // Em UTM, x = Easting e (Y para baixo) y = −Northing.
    expect(first.position.x).toBeCloseTo(333000, 6);
    expect(first.position.y).toBeCloseTo(-7394000, 6);
    expect(moved.georeference).toBe(reference);
    expect(translateDocumentToUtm(createEmptyDocument("x"))).toEqual(createEmptyDocument("x"));
  });
});

describe("importar pontos", () => {
  it("cria georreferência na origem dos dados, a camada e os pontos com um único desfazer", () => {
    const document: CadDocument = { ...createEmptyDocument("topo"), units: "m" };
    const history = new CommandHistory(document);
    const plan = planSurveyImport(document, grid(), { idPrefix: "pt_", label: "both" });

    history.execute(new ImportSurveyPointsCommand(plan));

    const result = history.currentDocument;

    expect(result.entities).toHaveLength(441);
    expect(result.georeference).toMatchObject({ originEasting: 333000, originNorthing: 7394000, zone: 23, hemisphere: "S" });
    expect(result.layers.some((layer) => layer.name === "PONTOS_TOPO")).toBe(true);

    const first = result.entities[0] as PointEntity;

    expect(first.position).toEqual({ x: 0, y: 0 });
    expect(first.elevation).toBeCloseTo(25 - Math.hypot(10, 10) * 2, 9);
    expect(first.label).toBe("both");
    expect(plan.bounds).toMatchObject({ minEasting: 333000, maxEasting: 333200, minNorthing: 7394000, maxNorthing: 7394200 });

    history.undo();

    expect(history.currentDocument.entities).toHaveLength(0);
    expect(history.currentDocument.georeference).toBeUndefined();
    expect(history.currentDocument.layers).toEqual(document.layers);
  });

  it("usa a georreferência existente em vez de criar outra", () => {
    const reference = { datum: "SIRGAS2000" as const, zone: 23, hemisphere: "S" as const, originEasting: 333100, originNorthing: 7394100 };
    const document: CadDocument = { ...createEmptyDocument("topo"), units: "m", georeference: reference };
    const plan = planSurveyImport(document, [{ easting: 333110, northing: 7394120, elevation: 5 }], { idPrefix: "p" });

    expect(plan.createdGeoreference).toBe(false);
    expect(plan.entities[0]!.position).toEqual({ x: 10, y: -20 });
  });

  it("devolve as coordenadas UTM dos pontos do desenho (para exportar)", () => {
    const rows = surveyPointsOfDocument(withPoints());

    expect(rows).toHaveLength(441);
    expect(rows[0]).toMatchObject({ name: "P1", easting: 333000, northing: 7394000 });
  });

  it("rótulos: nome e cota como textos derivados", () => {
    const document = withPoints();
    const point: PointEntity = { id: "p", type: "point", layerId: "x", position: { x: 5, y: 5 }, name: "P9", elevation: 12.345, label: "both", labelHeight: 1 };
    const texts = pointLabelTexts(document, point);

    expect(texts.map((text) => text.content)).toEqual(["P9", "12,35"]);
    expect(pointLabelTexts(document, { ...point, label: "none" })).toEqual([]);
    expect(pointLabelTexts(document, { ...point, label: "elevation" }).map((text) => text.content)).toEqual(["12,35"]);
    expect(formatElevation(3, 1, ".")).toBe("3.0");
  });
});

describe("transformações de ponto", () => {
  const point: PointEntity = { id: "p", type: "point", layerId: "l", position: { x: 4, y: 0 }, elevation: 7, labelHeight: 2 };

  it("move, gira, escala e espelha mantendo a cota", () => {
    expect((moveEntity(point, { x: 1, y: 2 }) as PointEntity).position).toEqual({ x: 5, y: 2 });
    const rotated = rotateEntity(point, { x: 0, y: 0 }, Math.PI / 2) as PointEntity;

    expect(rotated.position.x).toBeCloseTo(0, 9);
    expect(rotated.position.y).toBeCloseTo(4, 9);
    expect(rotated.elevation).toBe(7);

    const scaled = scaleEntity(point, { x: 0, y: 0 }, 2) as PointEntity;

    expect(scaled.position).toEqual({ x: 8, y: 0 });
    expect(scaled.labelHeight).toBe(4);
    expect((mirrorEntity(point, { x: 0, y: -1 }, { x: 0, y: 1 }) as PointEntity).position.x).toBeCloseTo(-4, 9);
  });

  it("tem caixa envolvente de um ponto", () => {
    expect(entityBoundingBox(point)).toEqual({ minX: 4, minY: 0, maxX: 4, maxY: 0 });
  });
});

describe("curvas de nível", () => {
  it("gera curvas, mestras e rótulos a partir dos pontos do desenho", () => {
    const document = withPoints();
    const source = collectTerrainSource(document);
    const plan = planContours(document, source, contourOptions);

    expect(source.vertices).toHaveLength(441);
    expect(plan.stats.triangles).toBe(2 * 20 * 20);
    expect(plan.stats.minElevation).toBeCloseTo(25 - Math.hypot(10, 10) * 2, 9);
    expect(plan.stats.contours).toBeGreaterThan(5);
    expect(plan.stats.majorContours).toBeGreaterThan(0);
    expect(plan.usedLayers).toContain("layer_contour_major");

    const polylines = plan.entities.filter((entity) => entity.type === "polyline");

    expect(polylines.length).toBeGreaterThan(0);
    expect(polylines.every((entity) => entity.type === "polyline" && entity.elevation !== undefined && entity.elevation % 2 === 0)).toBe(true);

    // Só as mestras (a cada 10 m) recebem rótulo: cotas 10 e 20.
    const labels = plan.entities.filter((entity) => entity.type === "text");

    expect(labels.length).toBe(plan.stats.labels);
    expect(labels.every((entity) => entity.type === "text" && ["10", "20"].includes(entity.content))).toBe(true);
    expect(plan.entities.every((entity) => entity.type !== "polyline" || entity.layerId === "layer_contour_major" || entity.layerId === "layer_contour_minor")).toBe(true);
  });

  it("ajusta splines, desenha a TIN e avisa de pontos repetidos", () => {
    const document = withPoints();
    const source = collectTerrainSource(document);
    const duplicated = { vertices: [...source.vertices, source.vertices[5]!], entityIds: [...source.entityIds, "dup"] };
    const plan = planContours(document, duplicated, { ...contourOptions, smoothing: "spline", drawTin: true, labels: { ...contourOptions.labels, enabled: false } });

    expect(plan.entities.some((entity) => entity.type === "spline" && entity.elevation !== undefined && entity.fitPoints !== undefined)).toBe(true);
    expect(plan.entities.filter((entity) => entity.type === "line").length).toBe(plan.stats.tinEdges);
    expect(plan.stats.tinEdges).toBeGreaterThan(800);
    expect(plan.warnings.join(" ")).toContain("repetido");
  });

  it("recusa menos de 3 pontos e equidistância inválida sem lançar", () => {
    const document = withPoints();

    expect(planContours(document, { vertices: [], entityIds: [] }, contourOptions).warnings.length).toBe(1);
    expect(planContours(document, collectTerrainSource(document), { ...contourOptions, interval: 0 }).entities).toEqual([]);
  });

  it("filtra triângulos longos e o contorno limita a área", () => {
    const document = withPoints();
    const source = collectTerrainSource(document);
    const bounded = planContours(document, source, { ...contourOptions, boundary: [{ x: -1, y: 1 }, { x: 101, y: 1 }, { x: 101, y: -101 }, { x: -1, y: -101 }] });
    const full = planContours(document, source, contourOptions);

    expect(bounded.stats.triangles).toBeLessThan(full.stats.triangles);
  });

  it("GenerateContoursCommand: um desfazer, e regerar substitui as curvas anteriores", () => {
    const document = withPoints();
    const history = new CommandHistory(document);
    const source = collectTerrainSource(document);
    const first = planContours(document, source, contourOptions);

    history.execute(new GenerateContoursCommand(first, true));

    const afterFirst = history.currentDocument;
    const count = afterFirst.entities.length;

    expect(count).toBe(441 + first.entities.length);
    expect(afterFirst.layers.map((layer) => layer.name)).toEqual(expect.arrayContaining(["CURVAS_MESTRAS", "CURVAS_INTERMEDIARIAS", "CURVAS_COTAS"]));

    const second = planContours(afterFirst, source, { ...contourOptions, interval: 5, idPrefix: "cs_" });

    history.execute(new GenerateContoursCommand(second, true));
    expect(history.currentDocument.entities.length).toBe(441 + second.entities.length);
    // Os pontos ficam; as curvas anteriores saíram.
    expect(history.currentDocument.entities.filter((entity) => entity.type === "point")).toHaveLength(441);

    history.undo();
    expect(history.currentDocument.entities.length).toBe(count);
    history.undo();
    expect(history.currentDocument.entities.length).toBe(441);
    expect(history.currentDocument.layers.map((layer) => layer.name)).not.toContain("CURVAS_MESTRAS");
  });

  it("relata o andamento por etapas, em ordem crescente, sem mudar o resultado", () => {
    const document = withPoints();
    const source = collectTerrainSource(document);
    const steps: Array<{ stage: string; fraction: number | null }> = [];
    const plain = planContours(document, source, contourOptions);
    const watched = planContours(document, source, { ...contourOptions, drawTin: false, progress: (stage, fraction) => steps.push({ stage, fraction }) });

    expect(watched).toEqual(plain);
    expect(steps.map((step) => step.stage)).toEqual(expect.arrayContaining(["Triangulando o terreno", "Traçando as curvas de nível", "Montando as curvas e os rótulos"]));
    const fractions = steps.map((step) => step.fraction as number);

    expect(fractions.every((value) => value >= 0 && value <= 1)).toBe(true);
    expect([...fractions].sort((a, b) => a - b)).toEqual(fractions);
  });
});

describe("equidistância sugerida", () => {
  it("escolhe um valor redondo com até 30 curvas", () => {
    expect(suggestContourInterval(100, 112)).toBe(0.5);
    expect(suggestContourInterval(0, 30)).toBe(1);
    expect(suggestContourInterval(720, 790)).toBe(5);
    expect(suggestContourInterval(10, 10)).toBe(1);
    expect(suggestContourInterval(0, 100000)).toBe(100);
  });
});
