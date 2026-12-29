import { describe, expect, it } from "vitest";
import { parseNtv2, transformUtm } from "@cad-web/cad-geometry";
import { CommandHistory, createEmptyDocument, type CadDocument, type CadEntity, type GeoReference, type PointEntity } from "./index";
import { createGeoReferenceConversionCommand, planGeoReferenceConversion } from "./georeferenceConversion";
import {
  convertSurveyPoints,
  ImportSurveyPointsCommand,
  isValidGeoReference,
  modelToLatLon,
  modelToUtm,
  planSurveyImport,
  previewSurveyConversion,
  surveyPointsInSystem,
  translateDocumentToUtm,
  utmToModel,
  type SurveyPointInput
} from "./survey";
import { planAnnotationRefresh } from "./annotations";
import { entityBoundingBox } from "./spatial";
import { dimensionPrimitives } from "./blocks";
import type { CoordinateTableEntity, LevelMarkEntity } from "./annotations";
import { levelMarkElevation } from "./annotations";

// Valores do PROJ (pyproj 3.8.0 / PROJ 9.8.1), tirados de packages/cad-geometry/test-vectors/datums-proj.json.
const SAO_PAULO_SAD69 = { easting: 333287.31176770903, northing: 7394579.31319997 };
const SAO_PAULO_SIRGAS = { easting: 333242.240762886, northing: 7394533.590764483 };
const FUSO_22 = { easting: 813915.8488452733, northing: 7785706.161439883 };
const FUSO_23 = { easting: 186063.2079761722, northing: 7785705.786038102 };

const sad69: GeoReference = { datum: "SAD69", zone: 23, hemisphere: "S", originEasting: 333000, originNorthing: 7394000 };

function documentAt(reference: GeoReference, entities: CadEntity[] = []): CadDocument {
  return { ...createEmptyDocument("topo"), units: "m", georeference: reference, entities };
}

function line(id: string, x1: number, y1: number, x2: number, y2: number): CadEntity {
  return { id, type: "line", layerId: "layer_0", start: { x: x1, y: y1 }, end: { x: x2, y: y2 } };
}

describe("georreferência com giro e escala", () => {
  it("o giro é anti-horário do eixo X do desenho até o Leste da quadrícula, e a escala multiplica as distâncias", () => {
    const rotated = documentAt({ ...sad69, originEasting: 1000, originNorthing: 2000, rotation: Math.PI / 2 });
    const scaled = documentAt({ ...sad69, originEasting: 1000, originNorthing: 2000, scale: 2 });

    // O eixo X do desenho (para a direita) passa a apontar para o Norte da quadrícula.
    const east = modelToUtm(rotated, { x: 10, y: 0 })!;

    expect(east.easting).toBeCloseTo(1000, 9);
    expect(east.northing).toBeCloseTo(2010, 9);
    // Subir na tela (y negativo) leva ao Oeste.
    const up = modelToUtm(rotated, { x: 0, y: -10 })!;

    expect(up.easting).toBeCloseTo(990, 9);
    expect(up.northing).toBeCloseTo(2000, 9);
    expect(modelToUtm(scaled, { x: 10, y: -5 })).toEqual({ easting: 1020, northing: 2010 });
  });

  it("utmToModel desfaz modelToUtm com qualquer giro, escala e unidade", () => {
    for (const units of ["m", "mm", "cm"] as const) {
      const document: CadDocument = { ...documentAt({ ...sad69, rotation: 0.0357, scale: 1.0004 }), units };

      for (const point of [{ x: 0, y: 0 }, { x: 1234.5, y: -987.25 }, { x: -50, y: 40 }]) {
        const utm = modelToUtm(document, point)!;
        const back = utmToModel(document, utm.easting, utm.northing)!;

        // Em mm, o arredondamento dos 7 milhões de metros da origem vale 1e-7 mm.
        expect(back.x).toBeCloseTo(point.x, 5);
        expect(back.y).toBeCloseTo(point.y, 5);
      }
    }
  });

  it("valida os novos campos e os data novos", () => {
    expect(isValidGeoReference({ ...sad69, datum: "SAD69_96", rotation: 0.01, scale: 1.0003 })).toBe(true);
    expect(isValidGeoReference({ ...sad69, datum: "CORREGO_ALEGRE" })).toBe(true);
    expect(isValidGeoReference({ ...sad69, rotation: Number.NaN })).toBe(false);
    expect(isValidGeoReference({ ...sad69, rotation: 20 })).toBe(false);
    expect(isValidGeoReference({ ...sad69, scale: 0 })).toBe(false);
    expect(isValidGeoReference({ ...sad69, scale: 5 })).toBe(false);
    expect(isValidGeoReference({ ...sad69, datum: "NAD27" as never })).toBe(false);
  });

  it("latitude/longitude pode sair em outro datum", () => {
    const document = documentAt({ ...sad69, originEasting: SAO_PAULO_SAD69.easting, originNorthing: SAO_PAULO_SAD69.northing });
    const own = modelToLatLon(document, { x: 0, y: 0 })!;
    const sirgas = modelToLatLon(document, { x: 0, y: 0 }, { datum: "SIRGAS2000" })!;
    const inSirgas = documentAt({ ...sad69, datum: "SIRGAS2000", originEasting: SAO_PAULO_SIRGAS.easting, originNorthing: SAO_PAULO_SIRGAS.northing });
    const reference = modelToLatLon(inSirgas, { x: 0, y: 0 })!;

    // O mesmo ponto físico: a latitude/longitude em SIRGAS vinda do SAD 69 coincide com a de quem já está em SIRGAS.
    expect(sirgas.latitude).toBeCloseTo(reference.latitude, 8);
    expect(sirgas.longitude).toBeCloseTo(reference.longitude, 8);
    expect(Math.abs(sirgas.latitude - own.latitude)).toBeGreaterThan(1e-5);
  });
});

describe("converter a georreferência do desenho", () => {
  it("SAD 69 → SIRGAS 2000 no mesmo fuso confere com o PROJ e só desloca a origem", () => {
    const document = documentAt(
      { ...sad69, originEasting: SAO_PAULO_SAD69.easting, originNorthing: SAO_PAULO_SAD69.northing },
      [line("l1", 0, 0, 80, -60), line("l2", 80, -60, 120, -10)]
    );
    const plan = planGeoReferenceConversion(document, { datum: "SIRGAS2000", zone: 23, hemisphere: "S" })!;

    expect(plan.kind).toBe("translation");
    expect(plan.method).toBe("translations");
    expect(plan.gridMiss).toBe(false);
    expect(plan.maxDeviation).toBeLessThan(0.01);
    expect(plan.to.rotation).toBeUndefined();
    expect(plan.to.scale).toBeUndefined();
    // A origem do desenho, que estava em SAD 69, cai onde o PROJ manda em SIRGAS 2000 (o desenho tem 100 m de lado).
    expect(Math.abs(plan.to.originEasting - SAO_PAULO_SIRGAS.easting)).toBeLessThan(0.01);
    expect(Math.abs(plan.to.originNorthing - SAO_PAULO_SIRGAS.northing)).toBeLessThan(0.01);

    const history = new CommandHistory(document);

    history.execute(createGeoReferenceConversionCommand(document, plan));

    expect(history.currentDocument.georeference).toEqual(plan.to);
    expect(history.currentDocument.entities).toBe(document.entities);
    history.undo();
    expect(history.currentDocument.georeference).toEqual(document.georeference);
  });

  it("na divisa dos fusos 22 e 23 o giro é a diferença de convergência e o ponto confere com o PROJ", () => {
    const reference: GeoReference = { datum: "SIRGAS2000", zone: 22, hemisphere: "S", originEasting: FUSO_22.easting - 500, originNorthing: FUSO_22.northing - 500 };
    const document = documentAt(reference, [line("l", 0, 0, 1000, -1000)]);
    const plan = planGeoReferenceConversion(document, { datum: "SIRGAS2000", zone: 23, hemisphere: "S" })!;
    const converted: CadDocument = { ...document, georeference: plan.to };
    const center = modelToUtm(converted, { x: 500, y: -500 })!;

    expect(plan.kind).toBe("similarity");
    // γ ≈ Δλ·sen φ: −1,03° no fuso 22 e +1,03° no 23 a 20° S → o norte da quadrícula gira ≈ 2,05° (0,0358 rad).
    expect(plan.to.rotation!).toBeGreaterThan(0.034);
    expect(plan.to.rotation!).toBeLessThan(0.038);
    // Na divisa os dois fusos têm a mesma escala (a mesma distância ao meridiano central, de lados opostos).
    expect(Math.abs(plan.to.scale! - 1)).toBeLessThan(1e-4);
    expect(Math.abs(center.easting - FUSO_23.easting)).toBeLessThan(0.005);
    expect(Math.abs(center.northing - FUSO_23.northing)).toBeLessThan(0.005);
  });

  it("troca de fuso longe da divisa muda a escala em décimos de por cento e E/N de qualquer ponto continua na conversão exata", () => {
    const reference: GeoReference = { datum: "SIRGAS2000", zone: 22, hemisphere: "S", originEasting: 599500, originNorthing: 7699500 };
    // Desenho de 2 km de lado: a semelhança calculada no centro precisa acertar os cantos a milímetros.
    const document = documentAt(reference, [line("l", 0, 0, 2000, -2000), line("m", 0, -2000, 2000, 0)]);
    const plan = planGeoReferenceConversion(document, { datum: "SIRGAS2000", zone: 23, hemisphere: "S" })!;

    expect(plan.kind).toBe("similarity");
    expect(plan.to.zone).toBe(23);
    expect(plan.to.rotation!).toBeGreaterThan(0.03);
    expect(plan.to.rotation!).toBeLessThan(0.045);
    // k ≈ 0,9996 no fuso 22 (a 100 km do meridiano central) e ≈ 1,0032 no 23 (a 540 km dele).
    expect(plan.to.scale!).toBeGreaterThan(1.002);
    expect(plan.to.scale!).toBeLessThan(1.005);
    expect(plan.maxDeviation).toBeLessThan(0.02);
    expect(plan.translationOnlyDeviation).toBeGreaterThan(plan.maxDeviation * 5);

    const converted: CadDocument = { ...document, georeference: plan.to };

    for (const point of [{ x: 500, y: -500 }, { x: 0, y: 0 }, { x: 2000, y: -2000 }, { x: 1000, y: 0 }]) {
      const utm = modelToUtm(document, point)!;
      const exact = transformUtm({ zone: 22, hemisphere: "S", easting: utm.easting, northing: utm.northing }, "SIRGAS2000", "SIRGAS2000", { zone: 23 });
      const kept = modelToUtm(converted, point)!;

      expect(Math.hypot(kept.easting - exact.easting, kept.northing - exact.northing)).toBeLessThan(0.02);
    }
  });

  it("trocas seguidas somam giro e escala e a volta devolve a georreferência original", () => {
    const reference: GeoReference = { datum: "SAD69", zone: 22, hemisphere: "S", originEasting: 700000, originNorthing: 7700000 };
    const document = documentAt(reference, [line("l", 0, 0, 400, -400)]);
    const there = planGeoReferenceConversion(document, { datum: "SIRGAS2000", zone: 23, hemisphere: "S" })!;
    const moved = { ...document, georeference: there.to };
    const back = planGeoReferenceConversion(moved, { datum: "SAD69", zone: 22, hemisphere: "S" })!;

    expect(back.to.originEasting).toBeCloseTo(reference.originEasting, 1);
    expect(back.to.originNorthing).toBeCloseTo(reference.originNorthing, 1);
    expect(Math.abs(back.to.rotation ?? 0)).toBeLessThan(1e-4);
    expect(Math.abs((back.to.scale ?? 1) - 1)).toBeLessThan(1e-5);

    for (const point of [{ x: 0, y: 0 }, { x: 400, y: -400 }]) {
      const original = modelToUtm(document, point)!;
      const round = modelToUtm({ ...document, georeference: back.to }, point)!;

      expect(Math.hypot(round.easting - original.easting, round.northing - original.northing)).toBeLessThan(0.02);
    }
  });

  it("desenho vazio, sem georreferência ou já no sistema pedido não gera plano", () => {
    expect(planGeoReferenceConversion(createEmptyDocument("x"), { datum: "SIRGAS2000", zone: 23, hemisphere: "S" })).toBeNull();
    expect(planGeoReferenceConversion(documentAt(sad69), { datum: "SAD69", zone: 23, hemisphere: "S" })).toBeNull();
    // Sem objetos, o ponto de referência é a própria origem.
    const empty = planGeoReferenceConversion(documentAt(sad69), { datum: "SIRGAS2000", zone: 23, hemisphere: "S" })!;

    expect(empty.extent).toBe(0);
    expect(empty.checkedRadius).toBe(1000);
    expect(empty.kind).toBe("translation");
    expect(Math.hypot(empty.to.originEasting - sad69.originEasting, empty.to.originNorthing - sad69.originNorthing)).toBeGreaterThan(40);
  });

  it("um desenho de um ponto só também recebe o giro da troca de fuso (a área conferida tem no mínimo 1 km)", () => {
    const reference: GeoReference = { datum: "SIRGAS2000", zone: 22, hemisphere: "S", originEasting: FUSO_22.easting - 100, originNorthing: FUSO_22.northing - 100 };
    const point: PointEntity = { id: "p", type: "point", layerId: "layer_0", position: { x: 100, y: -100 }, elevation: 1 };
    const plan = planGeoReferenceConversion(documentAt(reference, [point]), { datum: "SIRGAS2000", zone: 23, hemisphere: "S" })!;

    expect(plan.kind).toBe("similarity");
    expect(plan.extent).toBe(0);
    expect(plan.checkedRadius).toBe(1000);
    expect(plan.to.rotation!).toBeGreaterThan(0.034);
    expect(plan.to.rotation!).toBeLessThan(0.038);
    expect(plan.maxDeviation).toBeLessThan(0.02);

    const placed = modelToUtm({ ...documentAt(reference), georeference: plan.to }, { x: 100, y: -100 })!;

    expect(Math.abs(placed.easting - FUSO_23.easting)).toBeLessThan(0.005);
    expect(Math.abs(placed.northing - FUSO_23.northing)).toBeLessThan(0.005);
  });

  it("SIRGAS 2000 → WGS 84 só troca o rótulo do datum", () => {
    const reference: GeoReference = { datum: "SIRGAS2000", zone: 23, hemisphere: "S", originEasting: 333000, originNorthing: 7394000 };
    const plan = planGeoReferenceConversion(documentAt(reference, [line("l", 0, 0, 100, 0)]), { datum: "WGS84", zone: 23, hemisphere: "S" })!;

    expect(plan.method).toBe("identity");
    expect(plan.to.datum).toBe("WGS84");
    // O elipsoide do WGS 84 difere do GRS80 em 0,1 mm no fator de achatamento: a origem acompanha nessa ordem de grandeza.
    expect(plan.to.originEasting).toBeCloseTo(333000, 3);
    expect(plan.to.originNorthing).toBeCloseTo(7394000, 3);
    expect(plan.to.rotation).toBeUndefined();
  });

  it("um desenho muito grande (40 km) ganha semelhança porque só o deslocamento erraria mais de 1 cm", () => {
    const document = documentAt({ ...sad69, originEasting: 330000, originNorthing: 7390000 }, [line("l", 0, 0, 40000, -40000)]);
    const plan = planGeoReferenceConversion(document, { datum: "SIRGAS2000", zone: 23, hemisphere: "S" })!;

    expect(plan.translationOnlyDeviation).toBeGreaterThan(0.01);
    expect(plan.kind).toBe("similarity");
    expect(plan.maxDeviation).toBeLessThan(plan.translationOnlyDeviation);
    expect(plan.extent).toBeCloseTo(40000, 6);
  });

  it("relê as tabelas de coordenadas na mesma operação e desfaz tudo de uma vez", () => {
    const points: PointEntity[] = [
      { id: "p1", type: "point", layerId: "layer_0", position: { x: 0, y: 0 }, elevation: 5, name: "A" },
      { id: "p2", type: "point", layerId: "layer_0", position: { x: 20, y: -10 }, elevation: 6, name: "B" }
    ];
    const base = documentAt({ ...sad69, originEasting: SAO_PAULO_SAD69.easting, originNorthing: SAO_PAULO_SAD69.northing }, points);
    const table: CoordinateTableEntity = {
      id: "t", type: "annotation", kind: "table", layerId: "layer_0", position: { x: 50, y: 0 }, textHeight: 1, title: "PONTOS",
      columns: ["point", "easting", "northing"], rows: [], georeferenced: true, decimals: 3, closed: false, source: { type: "points" }
    };
    const withTable: CadDocument = { ...base, entities: [...base.entities, table] };
    // A tabela nasce com as linhas do sistema atual.
    const fresh = planAnnotationRefresh(withTable.entities, withTable);
    const document: CadDocument = { ...withTable, entities: withTable.entities.map((entity) => (entity.id === "t" ? fresh.entities[0]! : entity)) };
    const plan = planGeoReferenceConversion(document, { datum: "SIRGAS2000", zone: 23, hemisphere: "S" })!;
    const history = new CommandHistory(document);

    history.execute(createGeoReferenceConversionCommand(document, plan));

    const rows = (history.currentDocument.entities.find((entity) => entity.id === "t") as CoordinateTableEntity).rows;

    expect(rows[0]!.easting).toBeCloseTo(SAO_PAULO_SIRGAS.easting, 1);
    expect(rows[0]!.northing).toBeCloseTo(SAO_PAULO_SIRGAS.northing, 1);
    history.undo();
    expect((history.currentDocument.entities.find((entity) => entity.id === "t") as CoordinateTableEntity).rows[0]!.easting).toBeCloseTo(SAO_PAULO_SAD69.easting, 6);
    expect(history.currentDocument.georeference).toEqual(document.georeference);
  });

  it("avisa quando a área desenhada sai da grade NTv2", () => {
    const grid = parseNtv2(gridBytes());
    const document = documentAt({ datum: "SAD69", zone: 23, hemisphere: "S", originEasting: 333000, originNorthing: 7394000 }, [line("l", 0, 0, 100, 0)]);
    const inside = planGeoReferenceConversion(document, { datum: "SIRGAS2000", zone: 23, hemisphere: "S" }, { grids: { SAD69: grid } })!;

    expect(inside.method).toBe("grid");
    expect(inside.gridMiss).toBe(false);

    const outside = documentAt({ datum: "SAD69", zone: 19, hemisphere: "S", originEasting: 333000, originNorthing: 7394000 }, [line("l", 0, 0, 100, 0)]);
    const away = planGeoReferenceConversion(outside, { datum: "SIRGAS2000", zone: 19, hemisphere: "S" }, { grids: { SAD69: grid } })!;

    expect(away.gridMiss).toBe(true);
    expect(away.method).toBe("translations");
    expect(away.warnings.join(" ")).toMatch(/fora da grade/);
  });
});

describe("pontos em outro datum ou fuso", () => {
  const document = documentAt({ datum: "SIRGAS2000", zone: 23, hemisphere: "S", originEasting: 333200, originNorthing: 7394500 });
  const sadPoints: SurveyPointInput[] = [{ name: "P1", easting: SAO_PAULO_SAD69.easting, northing: SAO_PAULO_SAD69.northing, elevation: 760 }];

  it("importa um arquivo em SAD 69 para um desenho em SIRGAS 2000 convertendo ponto a ponto", () => {
    const plan = planSurveyImport(document, sadPoints, { idPrefix: "p", source: { datum: "SAD69", zone: 23, hemisphere: "S" } });
    const placed = new ImportSurveyPointsCommand(plan).execute(document);
    const utm = modelToUtm(placed, (placed.entities[0] as PointEntity).position)!;

    expect(plan.conversion).toMatchObject({ method: "translations", points: 1, gridMisses: 0, from: { datum: "SAD69" }, to: { datum: "SIRGAS2000" } });
    expect(plan.conversion!.maxShiftMeters).toBeGreaterThan(55);
    expect(plan.conversion!.maxShiftMeters).toBeLessThan(75);
    expect(utm.easting).toBeCloseTo(SAO_PAULO_SIRGAS.easting, 6);
    expect(utm.northing).toBeCloseTo(SAO_PAULO_SIRGAS.northing, 6);
    // Sem `source` ou com o mesmo sistema, nada muda.
    expect(planSurveyImport(document, sadPoints, { idPrefix: "p" }).conversion).toBeUndefined();
    expect(planSurveyImport(document, sadPoints, { idPrefix: "p", source: { datum: "SIRGAS2000", zone: 23, hemisphere: "S" } }).conversion).toBeUndefined();
  });

  it("importa de outro fuso para o do desenho (22 → 23)", () => {
    const reference = documentAt({ datum: "SIRGAS2000", zone: 23, hemisphere: "S", originEasting: 186000, originNorthing: 7785700 });
    const plan = planSurveyImport(reference, [{ easting: FUSO_22.easting, northing: FUSO_22.northing, elevation: 1 }], { idPrefix: "z", source: { datum: "SIRGAS2000", zone: 22, hemisphere: "S" } });
    const placed = new ImportSurveyPointsCommand(plan).execute(reference);
    const utm = modelToUtm(placed, (placed.entities[0] as PointEntity).position)!;

    expect(utm.easting).toBeCloseTo(FUSO_23.easting, 6);
    expect(utm.northing).toBeCloseTo(FUSO_23.northing, 6);
    // Entre fusos o deslocamento não é uma medida de datum.
    expect(plan.conversion!.maxShiftMeters).toBe(0);
  });

  it("exporta os pontos do desenho num sistema escolhido", () => {
    const placed = new ImportSurveyPointsCommand(planSurveyImport(document, [{ name: "P1", easting: SAO_PAULO_SIRGAS.easting, northing: SAO_PAULO_SIRGAS.northing, elevation: 760 }], { idPrefix: "p" })).execute(document);
    const own = surveyPointsInSystem(placed);
    const sad = surveyPointsInSystem(placed, undefined, undefined, { datum: "SAD69", zone: 23, hemisphere: "S" });

    expect(own.report).toBeNull();
    expect(sad.report).toMatchObject({ method: "translations", points: 1 });
    // A volta pelo PROJ não é exata ao décimo de milímetro: a altura elipsoidal é descartada em cada passo.
    expect(sad.points[0]!.easting).toBeCloseTo(SAO_PAULO_SAD69.easting, 3);
    expect(sad.points[0]!.northing).toBeCloseTo(SAO_PAULO_SAD69.northing, 3);
    expect(sad.points[0]!.elevation).toBe(760);
    expect(sad.points[0]!.name).toBe("P1");
  });

  it("a prévia converte só uma amostra e informa deslocamento e pontos fora da grade", () => {
    const system = { datum: "SAD69" as const, zone: 23, hemisphere: "S" as const };
    const target = { datum: "SIRGAS2000" as const, zone: 23, hemisphere: "S" as const };
    const many: SurveyPointInput[] = Array.from({ length: 5000 }, (_, index) => ({ easting: 333000 + (index % 100) * 10, northing: 7394000 + Math.floor(index / 100) * 10, elevation: 1 }));
    const report = previewSurveyConversion(many, system, target);

    expect(report.points).toBeLessThan(300);
    expect(report.method).toBe("translations");
    expect(report.maxShiftMeters).toBeGreaterThan(55);
    expect(report.maxShiftMeters).toBeLessThan(75);
    expect(previewSurveyConversion([], system, target).points).toBe(0);
    expect(previewSurveyConversion(many, target, target).method).toBe("identity");
  });

  it("converter e voltar devolve os pontos (< 1 mm) e conta quem ficou fora da grade", () => {
    const system = { datum: "SAD69" as const, zone: 23, hemisphere: "S" as const };
    const there = convertSurveyPoints(sadPoints, system, { datum: "SIRGAS2000", zone: 23, hemisphere: "S" });
    const back = convertSurveyPoints(there.points, { datum: "SIRGAS2000", zone: 23, hemisphere: "S" }, system);

    expect(back.points[0]!.easting).toBeCloseTo(sadPoints[0]!.easting, 3);
    expect(back.points[0]!.northing).toBeCloseTo(sadPoints[0]!.northing, 3);

    const grid = parseNtv2(gridBytes());
    const mixed = convertSurveyPoints(
      [{ easting: 333000, northing: 7394000, elevation: 0 }, { easting: 500000, northing: 9000000, elevation: 0 }],
      system,
      { datum: "SIRGAS2000", zone: 23, hemisphere: "S" },
      { SAD69: grid }
    );

    expect(mixed.report.gridMisses).toBe(1);
    expect(mixed.report.method).toBe("translations");
  });
});

describe("DXF em UTM reais com giro e escala", () => {
  it("as entidades giram e crescem para que as coordenadas do arquivo sejam as UTM", () => {
    const reference: GeoReference = { datum: "SIRGAS2000", zone: 23, hemisphere: "S", originEasting: 1000, originNorthing: 2000, rotation: Math.PI / 2, scale: 2 };
    const document = documentAt(reference, [line("l", 10, 0, 10, -5), { id: "c", type: "circle", layerId: "layer_0", center: { x: 4, y: -3 }, radius: 1 }]);
    const exported = translateDocumentToUtm(document);
    const moved = exported.entities[0] as Extract<CadEntity, { type: "line" }>;
    // No arquivo, X = Easting e Y = −Northing: o ponto (10, 0) do desenho vira (E = 1000, N = 2000 + 2·10).
    const start = { easting: moved.start.x, northing: -moved.start.y };
    const expected = modelToUtm(document, { x: 10, y: 0 })!;

    expect(start.easting).toBeCloseTo(expected.easting, 8);
    expect(start.northing).toBeCloseTo(expected.northing, 8);

    const end = modelToUtm(document, { x: 10, y: -5 })!;

    expect(moved.end.x).toBeCloseTo(end.easting, 8);
    expect(-moved.end.y).toBeCloseTo(end.northing, 8);

    const circle = exported.entities[1] as Extract<CadEntity, { type: "circle" }>;
    const center = modelToUtm(document, { x: 4, y: -3 })!;

    expect(circle.radius).toBeCloseTo(2, 9);
    expect(circle.center.x).toBeCloseTo(center.easting, 8);
    expect(-circle.center.y).toBeCloseTo(center.northing, 8);
  });

  it("cada tipo de entidade vai para o lugar certo (giro de 90° e escala 2, onde o centro da caixa acompanha a transformação)", () => {
    const reference: GeoReference = { datum: "SIRGAS2000", zone: 23, hemisphere: "S", originEasting: 1000, originNorthing: 2000, rotation: Math.PI / 2, scale: 2 };
    const entities: CadEntity[] = [
      line("l", 10, 0, 40, -20),
      { id: "pl", type: "polyline", layerId: "layer_0", points: [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: -10 }], closed: false },
      { id: "re", type: "rectangle", layerId: "layer_0", x: 5, y: -15, width: 20, height: 10 },
      { id: "ci", type: "circle", layerId: "layer_0", center: { x: 4, y: -3 }, radius: 3 },
      { id: "ar", type: "arc", layerId: "layer_0", center: { x: 0, y: 0 }, radius: 5, startAngle: 0, endAngle: Math.PI / 2, clockwise: false },
      { id: "el", type: "ellipse", layerId: "layer_0", center: { x: 20, y: -10 }, radiusX: 8, radiusY: 4, rotation: 0.3 },
      { id: "sp", type: "spline", layerId: "layer_0", controlPoints: [{ x: 0, y: 0 }, { x: 5, y: -8 }, { x: 12, y: -3 }, { x: 20, y: -10 }], closed: false },
      { id: "pt", type: "point", layerId: "layer_0", position: { x: 7, y: -2 }, elevation: 3 },
      { id: "ha", type: "hatch", layerId: "layer_0", fill: "solid", loops: [{ points: [{ x: 50, y: 0 }, { x: 60, y: 0 }, { x: 60, y: -20 }, { x: 50, y: -20 }] }] },
      { id: "im", type: "image", layerId: "layer_0", imageId: "img", origin: { x: 70, y: -2 }, u: { x: 1, y: 0 }, v: { x: 0, y: -1 }, width: 10, height: 8 },
      { id: "tx", type: "text", layerId: "layer_0", position: { x: 9, y: -9 }, content: "ABC", height: 2, rotation: 0.4 },
      {
        id: "dm", type: "dimension", layerId: "layer_0", dimensionType: "linear",
        definition: { firstPoint: { x: 0, y: 0 }, secondPoint: { x: 30, y: 0 }, dimensionLinePoint: { x: 15, y: -8 }, orientation: "horizontal" }
      },
      { id: "bk", type: "block", layerId: "layer_0", blockName: "B", position: { x: 12, y: -6 }, rotation: 0.2, scaleX: 1, scaleY: 1 }
    ];
    const document: CadDocument = { ...documentAt(reference, entities), blocks: [{ name: "B", basePoint: { x: 0, y: 0 }, entities: [line("bl", 0, 0, 4, 0)] }] };
    const placed = translateDocumentToUtm(document);
    // Desenho (x, y para baixo) → arquivo (E, −N), pela georreferência.
    const toFile = (point: { x: number; y: number }) => {
      const utm = modelToUtm(document, point)!;

      return { x: utm.easting, y: -utm.northing };
    };
    const close = (actual: { x: number; y: number }, expected: { x: number; y: number }) => {
      expect(actual.x).toBeCloseTo(expected.x, 6);
      expect(actual.y).toBeCloseTo(expected.y, 6);
    };
    const find = (id: string) => placed.entities.find((entity) => entity.id === id)!;
    // O centro da caixa de um objeto acompanha a transformação quando o giro é de 90° (caixas giram sem inchar).
    const center = (entity: CadEntity, blocks?: CadDocument["blocks"]) => {
      const box = entityBoundingBox(entity, blocks);

      return { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
    };

    for (const original of document.entities) {
      if (original.type === "dimension" || original.type === "text") {
        continue;
      }

      close(center(find(original.id), placed.blocks), toFile(center(original, document.blocks)));
    }

    const circle = find("ci") as Extract<CadEntity, { type: "circle" }>;
    const text = find("tx") as Extract<CadEntity, { type: "text" }>;
    const block = find("bk") as Extract<CadEntity, { type: "block" }>;

    expect(circle.radius).toBeCloseTo(6, 9);
    close(text.position, toFile({ x: 9, y: -9 }));
    expect(text.height).toBeCloseTo(4, 9);
    // O ângulo do texto (mundo, Y para baixo) acompanha o giro do desenho (−90° no mundo).
    expect(text.rotation!).toBeCloseTo(0.4 - Math.PI / 2, 9);
    close(block.position, toFile({ x: 12, y: -6 }));
    expect(block.scaleX).toBeCloseTo(2, 9);
    expect(block.scaleY).toBeCloseTo(2, 9);
    expect(block.rotation!).toBeCloseTo(0.2 - Math.PI / 2, 9);


    // A cota deixa de ser cota (a medida horizontal e o valor mudam com o giro e a escala) e vira linhas, setas e texto
    // com a mesma geometria: as linhas desenhadas ficam onde o giro e a escala as levam.
    expect(placed.entities.some((entity) => entity.type === "dimension")).toBe(false);

    const parts = placed.entities.filter((entity) => entity.id.startsWith("dm~"));
    const original = dimensionPrimitives(document.entities.find((entity) => entity.id === "dm") as Extract<CadEntity, { type: "dimension" }>, document);
    const boxCenter = (list: ReadonlyArray<CadEntity>) => {
      const boxes = list.filter((entity) => entity.type === "line").map((entity) => entityBoundingBox(entity));

      return {
        x: (Math.min(...boxes.map((box) => box.minX)) + Math.max(...boxes.map((box) => box.maxX))) / 2,
        y: (Math.min(...boxes.map((box) => box.minY)) + Math.max(...boxes.map((box) => box.maxY))) / 2
      };
    };

    expect(parts.length).toBe(original.length);
    expect(new Set(parts.map((part) => part.id)).size).toBe(parts.length);
    close(boxCenter(parts), toFile(boxCenter(original)));
    // Cada linha desenhada cresce com a escala 2 (a linha de cota, interrompida no texto, e as de chamada).
    const lengthOf = (entity: CadEntity) => (entity.type === "line" ? Math.hypot(entity.end.x - entity.start.x, entity.end.y - entity.start.y) : 0);

    original.forEach((part, index) => {
      if (part.type === "line") {
        expect(lengthOf(parts[index]!)).toBeCloseTo(2 * lengthOf(part), 6);
      }
    });
  });

  it("sem giro nem escala continua só deslocando; a cota de corte mantém o valor mesmo girada", () => {
    const reference: GeoReference = { datum: "SIRGAS2000", zone: 23, hemisphere: "S", originEasting: 1000, originNorthing: 2000 };
    const level: LevelMarkEntity = {
      id: "n", type: "annotation", kind: "level", layerId: "layer_0", position: { x: 50, y: -50 }, textPoint: { x: 54, y: -54 }, textHeight: 2, symbol: "plan", decimals: 2,
      value: { source: "reference", reference: { y: -80, elevation: 3, metersPerUnit: 1 } }
    };
    const plain = translateDocumentToUtm(documentAt(reference, [line("l", 0, 0, 1, 0)]));
    const turned = translateDocumentToUtm(documentAt({ ...reference, rotation: 0.5, scale: 1.001 }, [level]));

    expect((plain.entities[0] as Extract<CadEntity, { type: "line" }>).start).toEqual({ x: 1000, y: -2000 });
    expect(levelMarkElevation(turned.entities[0] as LevelMarkEntity)).toBeCloseTo(levelMarkElevation(level), 9);
  });

  it("a janela de layout acompanha: centro, giro da vista e escala compensam a mudança do modelo", () => {
    const reference: GeoReference = { datum: "SIRGAS2000", zone: 23, hemisphere: "S", originEasting: 1000, originNorthing: 2000, rotation: 0.1, scale: 1.01 };
    const viewport = { id: "v", type: "viewport" as const, layerId: "layer_0", x: 10, y: 10, width: 200, height: 100, center: { x: 5, y: -5 }, scale: 0.01, twist: 0.2 };
    const document: CadDocument = { ...documentAt(reference), layouts: [{ id: "lay", name: "A1", paper: { widthMm: 841, heightMm: 594 }, entities: [viewport] }] };
    const placed = translateDocumentToUtm(document).layouts![0]!.entities[0] as typeof viewport;
    const utm = modelToUtm(document, { x: 5, y: -5 })!;

    expect(placed.center.x).toBeCloseTo(utm.easting, 8);
    expect(-placed.center.y).toBeCloseTo(utm.northing, 8);
    expect(placed.scale).toBeCloseTo(0.01 / 1.01, 12);
    expect(placed.twist).toBeCloseTo(0.2 + 0.1, 12);
  });
});

// Grade NTv2 pequena (SIRGAS/SAD 69 em torno de São Paulo): 5 × 5 nós de 1° entre 26°S–22°S e 49°W–45°W, deslocamentos fixos.
function gridBytes(): Uint8Array {
  const text = (label: string, value: string): number[] => [...(label.padEnd(8) + value.padEnd(8)).split("").map((char) => char.charCodeAt(0))];
  const records: number[][] = [];
  const intRecord = (label: string, value: number): number[] => [...label.padEnd(8).split("").map((char) => char.charCodeAt(0)), value & 255, (value >> 8) & 255, (value >> 16) & 255, (value >>> 24) & 255, 0, 0, 0, 0];
  const doubleRecord = (label: string, value: number): number[] => {
    const buffer = new ArrayBuffer(8);

    new DataView(buffer).setFloat64(0, value, true);

    return [...label.padEnd(8).split("").map((char) => char.charCodeAt(0)), ...new Uint8Array(buffer)];
  };
  records.push(intRecord("NUM_OREC", 11), intRecord("NUM_SREC", 11), intRecord("NUM_FILE", 1), text("GS_TYPE", "SECONDS"), text("VERSION", "NTv2.0"), text("SYSTEM_F", "SAD69"), text("SYSTEM_T", "SIRGAS"));
  records.push(doubleRecord("MAJOR_F", 6378160), doubleRecord("MINOR_F", 6356774.719), doubleRecord("MAJOR_T", 6378137), doubleRecord("MINOR_T", 6356752.314));
  records.push(text("SUB_NAME", "SP"), text("PARENT", "NONE"), text("CREATED", "20260101"), text("UPDATED", "20260101"));
  records.push(doubleRecord("S_LAT", -26 * 3600), doubleRecord("N_LAT", -22 * 3600), doubleRecord("E_LONG", 45 * 3600), doubleRecord("W_LONG", 49 * 3600), doubleRecord("LAT_INC", 3600), doubleRecord("LONG_INC", 3600), intRecord("GS_COUNT", 25));
  const nodes = new ArrayBuffer(25 * 16);
  const view = new DataView(nodes);

  for (let index = 0; index < 25; index++) {
    // 2,1" de latitude e 1,5" de longitude (a oeste), fixos: o deslocamento é constante na grade.
    view.setFloat32(index * 16, 2.1, true);
    view.setFloat32(index * 16 + 4, 1.5, true);
    view.setFloat32(index * 16 + 8, 0.01, true);
    view.setFloat32(index * 16 + 12, 0.01, true);
  }

  return new Uint8Array([...records.flat(), ...new Uint8Array(nodes)]);
}
