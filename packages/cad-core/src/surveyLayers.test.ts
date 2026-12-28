import { describe, expect, it } from "vitest";
import {
  CommandHistory,
  GenerateContoursCommand,
  ImportSurveyPointsCommand,
  alignmentPathFromEntities,
  breaklineCandidateLayers,
  defaultBreaklineLayerIds,
  analyzeAlignment,
  collectTerrainSource,
  coordinateRows,
  createAlignment,
  createEmptyDocument,
  createTerrainSampler,
  planAnnotationRefresh,
  planContours,
  planSurfaceVolume,
  planSurveyImport,
  resolveSurveyLayer,
  surveyPointsOfDocument,
  surveyOutputLayerId,
  terrainLayers,
  type CadAlignment,
  type CadDocument,
  type CadEntity,
  type ContourPlanOptions,
  type LevelMarkEntity,
  type SurveyPointInput
} from "./index";

// Levantamento de 100 m × 100 m com pontos a cada 25 m, em plano horizontal na cota `z`, deslocado de `shift` m.
function plane(z: number, shift = 0): SurveyPointInput[] {
  const points: SurveyPointInput[] = [];

  for (let i = 0; i <= 4; i++) {
    for (let j = 0; j <= 4; j++) {
      points.push({ name: `P${i * 5 + j + 1}`, easting: 333000 + shift + i * 25, northing: 7394000 + shift + j * 25, elevation: z });
    }
  }

  return points;
}

const metros = (): CadDocument => ({ ...createEmptyDocument("topo"), units: "m" });

function importInto(document: CadDocument, points: SurveyPointInput[], layerName: string | undefined, prefix: string): CadDocument {
  const plan = planSurveyImport(document, points, { idPrefix: prefix, ...(layerName !== undefined ? { layerName } : {}) });

  return new ImportSurveyPointsCommand(plan).execute(document);
}

// Dois levantamentos do mesmo terreno: "ANTES" a 100 m e "DEPOIS" a 105 m, em camadas próprias.
function twoSurveys(): CadDocument {
  return importInto(importInto(metros(), plane(100), "LEV_ANTES", "a_"), plane(105), "LEV_DEPOIS", "d_");
}

const layerIdOf = (document: CadDocument, name: string): string => document.layers.find((layer) => layer.name === name)!.id;

describe("camada de destino da importação", () => {
  it("sem nome vai para PONTOS_TOPO, como antes", () => {
    const document = importInto(metros(), plane(100), undefined, "p_");

    expect(document.layers.map((layer) => layer.name)).toContain("PONTOS_TOPO");
    expect(document.entities.every((entity) => entity.layerId === "layer_survey_points")).toBe(true);
  });

  it("cria uma camada por levantamento, com cor própria, e reaproveita a de mesmo nome sem diferenciar caixa", () => {
    const first = importInto(metros(), plane(100), "Lev Antes", "a_");
    const second = importInto(first, plane(105), "LEV_DEPOIS", "d_");
    const again = importInto(second, plane(110, 200), "  lev antes ", "x_");

    const antes = layerIdOf(again, "Lev Antes");
    const depois = layerIdOf(again, "LEV_DEPOIS");

    expect(antes).not.toBe(depois);
    expect(again.layers.filter((layer) => layer.name.toLowerCase() === "lev antes")).toHaveLength(1);
    expect(again.entities.filter((entity) => entity.layerId === antes)).toHaveLength(50);
    expect(again.entities.filter((entity) => entity.layerId === depois)).toHaveLength(25);
    expect(again.layers.find((layer) => layer.id === antes)!.color).not.toBe(again.layers.find((layer) => layer.id === depois)!.color);
  });

  it("não repete o id quando o nome limpo coincide com o de outra camada", () => {
    const base = metros();
    const withLayer: CadDocument = { ...base, layers: [...base.layers, { id: "layer_survey_morro", name: "Outro", color: "#fff", visible: true, locked: false, order: 9 }] };
    const target = resolveSurveyLayer(withLayer, "Morro");

    expect(target.existing).toBe(false);
    expect(target.id).toBe("layer_survey_morro_2");
  });

  it("limpa o nome (espaços e tamanho) e o desfazer remove a camada criada", () => {
    const document = metros();
    const history = new CommandHistory(document);
    const plan = planSurveyImport(document, plane(100), { idPrefix: "p_", layerName: `   Levantamento\n  de   2026 ${"x".repeat(100)}` });

    expect(plan.layer.name.startsWith("Levantamento de 2026 x")).toBe(true);
    expect(plan.layer.name.length).toBeLessThanOrEqual(64);

    history.execute(new ImportSurveyPointsCommand(plan));
    expect(history.currentDocument.layers.some((layer) => layer.id === plan.layer.id)).toBe(true);

    history.undo();
    expect(history.currentDocument.layers).toEqual(document.layers);
    expect(history.currentDocument.entities).toHaveLength(0);
  });

  it("importar numa camada que já existe não a recria nem a perde no desfazer", () => {
    const base = importInto(metros(), plane(100), "LEV_ANTES", "a_");
    const history = new CommandHistory(base);

    history.execute(new ImportSurveyPointsCommand(planSurveyImport(base, plane(100, 500), { idPrefix: "b_", layerName: "LEV_ANTES" })));
    expect(history.currentDocument.entities).toHaveLength(50);

    history.undo();
    expect(history.currentDocument.entities).toHaveLength(25);
    expect(history.currentDocument.layers.some((layer) => layer.name === "LEV_ANTES")).toBe(true);
  });
});

describe("camadas com cotas", () => {
  it("lista as camadas com pontos e com linhas de elevação (curvas)", () => {
    const base = twoSurveys();
    const document: CadDocument = {
      ...base,
      entities: [...base.entities, { id: "c1", type: "polyline", layerId: layerIdOf(base, "LEV_ANTES"), points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], closed: false, elevation: 100 }]
    };
    const layers = terrainLayers(document);

    expect(layers.map((layer) => [layer.name, layer.points, layer.lines])).toEqual([
      ["LEV_ANTES", 25, 1],
      ["LEV_DEPOIS", 25, 0]
    ]);
  });
});

describe("terreno por camadas", () => {
  it("sem filtro mistura as camadas e avisa; com filtro usa só as escolhidas, sem aviso", () => {
    const document = twoSurveys();
    const all = collectTerrainSource(document);

    expect(all.vertices).toHaveLength(50);
    expect(all.notes!.join(" ")).toMatch(/mistura pontos de 2 camadas \(LEV_ANTES \(25\), LEV_DEPOIS \(25\)\)/);

    const only = collectTerrainSource(document, undefined, { layerIds: [layerIdOf(document, "LEV_ANTES")] });

    expect(only.vertices).toHaveLength(25);
    expect(only.vertices.every((vertex) => vertex.z === 100)).toBe(true);
    expect(only.notes).toEqual([]);
    expect(only.layers).toEqual([{ id: layerIdOf(document, "LEV_ANTES"), name: "LEV_ANTES", count: 25 }]);
  });

  it("seleção explícita não é tratada como mistura", () => {
    const document = twoSurveys();
    const source = collectTerrainSource(document, document.entities.map((entity) => entity.id));

    expect(source.vertices).toHaveLength(50);
    expect(source.notes).toEqual([]);
  });

  it("camada escolhida que sumiu não vira 'todas': fica sem pontos e avisa", () => {
    const document = twoSurveys();
    const source = collectTerrainSource(document, undefined, { layerIds: ["layer_que_sumiu"] });

    expect(source.vertices).toHaveLength(0);
    expect(source.notes!.join(" ")).toMatch(/não existe mais/);
  });

  it("linhas de quebra: cota só dos pontos das camadas escolhidas e camadas de quebra à escolha", () => {
    const base = twoSurveys();
    const antes = layerIdOf(base, "LEV_ANTES");
    const depois = layerIdOf(base, "LEV_DEPOIS");
    // Linha sobre dois pontos que existem nas duas camadas (mesmo lugar, cotas 100 e 105).
    const line: CadEntity = { id: "q1", type: "line", layerId: "layer_breaklines", start: { x: 0, y: 0 }, end: { x: 25, y: 0 } };
    const custom: CadEntity = { id: "q2", type: "line", layerId: "minhas_quebras", start: { x: 0, y: -25 }, end: { x: 25, y: -25 } };
    const document: CadDocument = {
      ...base,
      layers: [
        ...base.layers,
        { id: "layer_breaklines", name: "LINHAS_QUEBRA", color: "#0ff", visible: true, locked: false, order: 8 },
        { id: "minhas_quebras", name: "MINHAS_QUEBRAS", color: "#0ff", visible: true, locked: false, order: 9 }
      ],
      entities: [...base.entities, line, custom]
    };

    const onlyAntes = collectTerrainSource(document, undefined, { layerIds: [antes] });
    const onlyDepois = collectTerrainSource(document, undefined, { layerIds: [depois] });

    expect(onlyAntes.breaklines).toHaveLength(1);
    expect(onlyAntes.breaklines![0]!.map((vertex) => vertex.z)).toEqual([100, 100]);
    expect(onlyDepois.breaklines![0]!.map((vertex) => vertex.z)).toEqual([105, 105]);

    // Camada de quebra à escolha: a MINHAS_QUEBRAS vale, e a LINHAS_QUEBRA sai.
    const chosen = collectTerrainSource(document, undefined, { layerIds: [antes], breaklineLayerIds: ["minhas_quebras"] });

    expect(chosen.breaklines).toHaveLength(1);
    expect(chosen.breaklines![0]![0]).toMatchObject({ x: 0, y: -25, z: 100 });

    // Lista vazia = sem linhas de quebra.
    expect(collectTerrainSource(document, undefined, { layerIds: [antes], breaklineLayerIds: [] }).breaklines).toEqual([]);
  });
});

function axisOver(document: CadDocument): CadDocument {
  return { ...document, entities: [...document.entities, { id: "axis", type: "line", layerId: "layer_0", start: { x: 10, y: -50 }, end: { x: 90, y: -50 } }] };
}

function alignmentOf(document: CadDocument, patch: Partial<CadAlignment> = {}): CadAlignment {
  const path = alignmentPathFromEntities(document, ["axis"]);
  if ("error" in path) throw new Error(path.error);

  return {
    ...createAlignment("al1", "Eixo", path.segments, path.sourceEntityIds),
    grade: [
      { station: 0, elevation: 100, curveLength: 0 },
      { station: 80, elevation: 100, curveLength: 0 }
    ],
    sections: { leftSwath: 10, rightSwath: 10, atJoints: true, extraStations: [] },
    ...patch
  };
}

describe("alinhamento por camadas", () => {
  it("o terreno é o da camada escolhida e o volume muda com ela", () => {
    const document = axisOver(twoSurveys());
    const antes = layerIdOf(document, "LEV_ANTES");
    const depois = layerIdOf(document, "LEV_DEPOIS");

    const noAntes = analyzeAlignment(document, alignmentOf(document, { surface: { layerIds: [antes] } }));
    const noDepois = analyzeAlignment(document, alignmentOf(document, { surface: { layerIds: [depois] } }));

    // Greide em 100: sobre o levantamento a 100 não há movimento; sobre o de 105 há 5 m de corte.
    expect(noAntes.rows.every((row) => row.ground !== null && Math.abs(row.ground - 100) < 1e-6)).toBe(true);
    expect(noDepois.rows.every((row) => row.ground !== null && Math.abs(row.ground - 105) < 1e-6)).toBe(true);
    expect(noAntes.warnings.join(" ")).not.toMatch(/mistura/);
    expect(noDepois.warnings.join(" ")).not.toMatch(/mistura/);
  });

  it("sem escolha o alinhamento antigo continua igual, mas avisa que o terreno mistura camadas", () => {
    const document = axisOver(twoSurveys());
    const analysis = analyzeAlignment(document, alignmentOf(document));

    expect(analysis.terrain.points).toBe(50);
    expect(analysis.warnings.join(" ")).toMatch(/mistura pontos de 2 camadas/);
  });

  it("com uma camada só no desenho não há aviso", () => {
    const document = axisOver(importInto(metros(), plane(100), undefined, "p_"));

    expect(analyzeAlignment(document, alignmentOf(document)).warnings.join(" ")).not.toMatch(/mistura/);
  });
});

const contourOptions: ContourPlanOptions = {
  interval: 1,
  majorEvery: 2,
  smoothing: "polyline",
  simplifyTolerance: 0,
  labels: { enabled: false, textHeight: 2.5, spacing: 80, decimals: 0, onlyMajor: true },
  drawTin: true,
  idPrefix: "ct_"
};

// Levantamento inclinado (cota = 100 + i), para haver curvas.
function slope(z0: number): SurveyPointInput[] {
  return plane(0).map((point) => ({ ...point, elevation: z0 + (point.easting - 333000) / 25 + 0.5 }));
}

describe("curvas de nível por conjunto", () => {
  it("cada levantamento tem as suas camadas e gerar um não apaga o outro", () => {
    const base = importInto(importInto(metros(), slope(100), "LEV_ANTES", "a_"), slope(200), "LEV_DEPOIS", "d_");
    const antes = layerIdOf(base, "LEV_ANTES");
    const depois = layerIdOf(base, "LEV_DEPOIS");
    const history = new CommandHistory(base);

    const planA = planContours(base, collectTerrainSource(base, undefined, { layerIds: [antes] }), { ...contourOptions, outputName: "LEV_ANTES" });
    history.execute(new GenerateContoursCommand(planA, true));

    expect(history.currentDocument.layers.map((layer) => layer.name)).toEqual(expect.arrayContaining(["CURVAS_MESTRAS_LEV_ANTES", "CURVAS_INTERMEDIARIAS_LEV_ANTES", "TIN_LEV_ANTES"]));
    expect(history.currentDocument.layers.map((layer) => layer.name)).not.toContain("CURVAS_MESTRAS");
    expect(planA.stats.sourcePoints).toBe(25);

    const countA = history.currentDocument.entities.filter((entity) => entity.layerId.includes("~lev_antes")).length;

    expect(countA).toBe(planA.entities.length);

    const planB = planContours(history.currentDocument, collectTerrainSource(base, undefined, { layerIds: [depois] }), { ...contourOptions, outputName: "LEV_DEPOIS", idPrefix: "cd_" });
    history.execute(new GenerateContoursCommand(planB, true));

    // As curvas de ANTES continuam; regerar o mesmo conjunto troca só as dele.
    expect(history.currentDocument.entities.filter((entity) => entity.layerId.includes("~lev_antes"))).toHaveLength(countA);
    expect(history.currentDocument.entities.filter((entity) => entity.layerId.includes("~lev_depois"))).toHaveLength(planB.entities.length);

    const again = planContours(history.currentDocument, collectTerrainSource(base, undefined, { layerIds: [depois] }), { ...contourOptions, interval: 2, outputName: "LEV_DEPOIS", idPrefix: "ce_" });
    history.execute(new GenerateContoursCommand(again, true));

    expect(history.currentDocument.entities.filter((entity) => entity.layerId.includes("~lev_antes"))).toHaveLength(countA);
    expect(history.currentDocument.entities.filter((entity) => entity.layerId.includes("~lev_depois"))).toHaveLength(again.entities.length);

    history.undo();
    history.undo();
    history.undo();
    expect(history.currentDocument.entities.filter((entity) => entity.type !== "point")).toHaveLength(0);
    expect(history.currentDocument.layers).toEqual(base.layers);
  });

  it("sem nome de conjunto mantém as camadas fixas e a regeração só mexe nelas", () => {
    const base = importInto(metros(), slope(100), "LEV_ANTES", "a_");
    const history = new CommandHistory(base);
    const named = planContours(base, collectTerrainSource(base), { ...contourOptions, outputName: "LEV_ANTES" });
    const fixed = planContours(base, collectTerrainSource(base), { ...contourOptions, idPrefix: "cf_" });

    history.execute(new GenerateContoursCommand(named, true));
    history.execute(new GenerateContoursCommand(fixed, true));

    expect(history.currentDocument.layers.map((layer) => layer.name)).toEqual(expect.arrayContaining(["CURVAS_MESTRAS", "CURVAS_MESTRAS_LEV_ANTES"]));
    expect(history.currentDocument.entities.filter((entity) => entity.type !== "point")).toHaveLength(named.entities.length + fixed.entities.length);
    expect(surveyOutputLayerId("layer_contour_major")).toBe("layer_contour_major");
    expect(surveyOutputLayerId("layer_contour_major", "Lev Antes")).toBe("layer_contour_major~lev_antes");
  });
});

describe("volume entre superfícies com linhas de quebra por camada", () => {
  it("a superfície sem a opção de linhas de quebra não usa as da camada LINHAS_QUEBRA, nem com todas as camadas", () => {
    const base = twoSurveys();
    // Uma "quebra" absurda (cota 500) numa camada de quebra, que vale só se a opção estiver ligada.
    const document: CadDocument = {
      ...base,
      layers: [...base.layers, { id: "layer_breaklines", name: "LINHAS_QUEBRA", color: "#0ff", visible: true, locked: false, order: 8 }],
      entities: [...base.entities, { id: "q1", type: "polyline", layerId: "layer_breaklines", points: [{ x: 10, y: -10 }, { x: 90, y: -10 }], closed: false, elevation: 500 }]
    };
    const antes = layerIdOf(document, "LEV_ANTES");
    const depois = layerIdOf(document, "LEV_DEPOIS");
    const request = { baseName: "A", compareName: "D", isopachInterval: 0, drawTable: false, idPrefix: "sv" };

    const without = planSurfaceVolume(document, { ...request, base: { layerIds: [antes], breaklines: false }, compare: { layerIds: [depois], breaklines: false } });
    const withBreaks = planSurfaceVolume(document, { ...request, base: { layerIds: [antes], breaklines: true }, compare: { layerIds: [depois], breaklines: false } });
    const custom = planSurfaceVolume(document, { ...request, base: { layerIds: [antes], breaklines: true, breaklineLayerIds: [] }, compare: { layerIds: [depois], breaklines: false } });

    // 100 m × 100 m com 5 m de diferença.
    expect(without.report!.result.fill).toBeCloseTo(100 * 100 * 5, 3);
    expect(without.warnings).toEqual([]);
    expect(withBreaks.report!.result.fill).not.toBeCloseTo(100 * 100 * 5, 0);
    expect(custom.report!.result.fill).toBeCloseTo(100 * 100 * 5, 3);

    // Com "todos os pontos" e sem linhas de quebra, a quebra do desenho também não entra.
    const all = planSurfaceVolume(document, { ...request, base: { layerIds: [], breaklines: false }, compare: { layerIds: [depois], breaklines: false } });

    expect(all.warnings.join(" ")).toMatch(/mistura pontos de 2 camadas/);
  });
});

describe("anotações lendo o terreno de uma camada", () => {
  const level = (layerIds?: string[]): LevelMarkEntity => ({
    id: "l1",
    type: "annotation",
    kind: "level",
    layerId: "layer_0",
    position: { x: 40, y: -40 },
    textPoint: { x: 45, y: -45 },
    textHeight: 2,
    symbol: "plan",
    value: { source: "terrain", elevation: 0, ...(layerIds !== undefined ? { layerIds } : {}) },
    decimals: 2
  });

  it("o leitor usa só as camadas escolhidas (ponto, linha com cota e superfície)", () => {
    const document = twoSurveys();
    const antes = layerIdOf(document, "LEV_ANTES");
    const depois = layerIdOf(document, "LEV_DEPOIS");
    const at = { x: 50, y: -50 };

    expect(createTerrainSampler(document, [antes]).elevationAt(at)).toMatchObject({ elevation: 100, from: "point" });
    expect(createTerrainSampler(document, [depois]).elevationAt(at)).toMatchObject({ elevation: 105, from: "point" });
    // Entre pontos: superfície só da camada.
    expect(createTerrainSampler(document, [antes]).elevationAt({ x: 37.5, y: -37.5 })).toMatchObject({ elevation: 100, from: "surface" });
    expect(createTerrainSampler(document, [depois]).elevationAt({ x: 37.5, y: -37.5 })).toMatchObject({ elevation: 105, from: "surface" });
  });

  it("atualizar relê cada anotação na sua camada e guarda a escolha", () => {
    const document = twoSurveys();
    const antes = layerIdOf(document, "LEV_ANTES");
    const depois = layerIdOf(document, "LEV_DEPOIS");
    const withNotes: CadDocument = { ...document, entities: [...document.entities, level([antes]), { ...level([depois]), id: "l2" }] };
    const plan = planAnnotationRefresh(withNotes.entities, withNotes);
    const values = Object.fromEntries(plan.entities.map((entity) => [entity.id, (entity as LevelMarkEntity).value]));

    expect(values.l1).toEqual({ source: "terrain", elevation: 100, layerIds: [antes] });
    expect(values.l2).toEqual({ source: "terrain", elevation: 105, layerIds: [depois] });
  });
});

describe("tabela de coordenadas por camada", () => {
  it("lista só os pontos das camadas escolhidas", () => {
    const document = twoSurveys();
    const antes = layerIdOf(document, "LEV_ANTES");
    const rows = coordinateRows(document, { type: "points", layerIds: [antes] })!;

    expect(rows.rows).toHaveLength(25);
    expect(rows.rows.every((row) => row.elevation === 100)).toBe(true);
    expect(coordinateRows(document, { type: "points" })!.rows).toHaveLength(50);
  });
});

describe("exportar pontos por camada", () => {
  it("devolve só os pontos das camadas escolhidas", () => {
    const document = twoSurveys();
    const depois = layerIdOf(document, "LEV_DEPOIS");

    expect(surveyPointsOfDocument(document)).toHaveLength(50);
    expect(surveyPointsOfDocument(document, undefined, [depois])).toHaveLength(25);
    expect(surveyPointsOfDocument(document, undefined, [depois]).every((point) => point.elevation === 105)).toBe(true);
  });
});

describe("camadas candidatas a linha de quebra", () => {
  it("lista as camadas com linhas, a LINHAS_QUEBRA primeiro, e as que valem por padrão", () => {
    const base = twoSurveys();
    const document: CadDocument = {
      ...base,
      layers: [
        ...base.layers,
        { id: "layer_breaklines", name: "LINHAS_QUEBRA", color: "#0ff", visible: true, locked: false, order: 8 },
        { id: "muros", name: "MUROS", color: "#fff", visible: true, locked: false, order: 9 }
      ],
      entities: [
        ...base.entities,
        { id: "m1", type: "line", layerId: "muros", start: { x: 0, y: 0 }, end: { x: 1, y: 1 } },
        { id: "m2", type: "polyline", layerId: "muros", points: [{ x: 0, y: 0 }, { x: 1, y: 0 }], closed: false }
      ]
    };

    expect(breaklineCandidateLayers(document)).toEqual([
      { id: "layer_breaklines", name: "LINHAS_QUEBRA", count: 0, isDefault: true },
      { id: "muros", name: "MUROS", count: 2, isDefault: false }
    ]);
    expect(defaultBreaklineLayerIds(document)).toEqual(["layer_breaklines"]);
    expect(defaultBreaklineLayerIds(twoSurveys())).toEqual([]);
  });
});
