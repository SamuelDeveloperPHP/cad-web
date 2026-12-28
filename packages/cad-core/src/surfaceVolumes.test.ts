import { describe, expect, it } from "vitest";
import { CommandHistory, createEmptyDocument, GenerateSurfaceVolumeCommand, planSurfaceVolume, regionPolygon, surveyPointLayers, type CadDocument, type CadEntity, type CadLayer } from "./index";

// Duas superfícies de 10 m × 10 m (desenho em mm): "ANTES" plana na cota 100 e "DEPOIS" com plano inclinado.
function twoSurveys(depois: (x: number, y: number) => number): CadDocument {
  const base = createEmptyDocument("doc");
  const layers: CadLayer[] = [
    ...base.layers,
    { id: "antes", name: "LEV_ANTES", color: "#fff", visible: true, locked: false, order: 1 },
    { id: "depois", name: "LEV_DEPOIS", color: "#fff", visible: true, locked: false, order: 2 }
  ];
  const points: CadEntity[] = [];

  for (let i = 0; i <= 4; i++) {
    for (let j = 0; j <= 4; j++) {
      const x = i * 2500;
      const y = j * 2500;

      points.push({ id: `a${i}_${j}`, type: "point", layerId: "antes", position: { x, y }, elevation: 100 });
      points.push({ id: `d${i}_${j}`, type: "point", layerId: "depois", position: { x, y }, elevation: depois(x / 1000, y / 1000) });
    }
  }

  return { ...base, layers, entities: points };
}

const request = { base: { layerIds: ["antes"], breaklines: false }, compare: { layerIds: ["depois"], breaklines: false }, baseName: "Antes", compareName: "Depois", isopachInterval: 0, drawTable: false, idPrefix: "sv" };

describe("volume entre superfícies no desenho", () => {
  it("calcula corte e aterro em m³ a partir das camadas", () => {
    const document = twoSurveys((x) => 100 + 0.2 * (x - 5));
    const plan = planSurfaceVolume(document, request);

    // Plano que cruza a referência no meio: ∫ 0,2 (x − 5) em x de 5 a 10, por 10 m de Y.
    expect(plan.report!.result.fill).toBeCloseTo(25, 6);
    expect(plan.report!.result.cut).toBeCloseTo(25, 6);
    expect(plan.report!.result.area).toBeCloseTo(100, 6);
    expect(plan.report!.basePoints).toBe(25);
    expect(plan.warnings).toEqual([]);
  });

  it("limita à área escolhida (polilinha ou retângulo)", () => {
    const document = twoSurveys(() => 102);
    const withRegion: CadDocument = { ...document, entities: [...document.entities, { id: "area", type: "rectangle", layerId: "0", x: 0, y: 0, width: 4000, height: 5000 }] };
    const plan = planSurfaceVolume(withRegion, { ...request, regionEntityId: "area" });

    expect(plan.report!.result.fill).toBeCloseTo(2 * 20, 6);
    expect(plan.report!.region).toBe(true);
    expect(regionPolygon(withRegion.entities.find((entity) => entity.id === "area"))).toHaveLength(4);
    expect(regionPolygon(withRegion.entities.find((entity) => entity.id === "a0_0"))).toBeNull();
    expect(planSurfaceVolume(withRegion, { ...request, regionEntityId: "a0_0" }).warnings.join(" ")).toMatch(/polilinha/);
  });

  it("avisa sem pontos suficientes e quando as duas superfícies são a mesma", () => {
    const document = twoSurveys(() => 101);

    expect(planSurfaceVolume(document, { ...request, base: { layerIds: ["nenhuma"], breaklines: false } }).warnings[0]).toMatch(/referência/);
    expect(planSurfaceVolume(document, { ...request, compare: request.base }).warnings.join(" ")).toMatch(/mesmos pontos/);
  });

  it("desenha quadro, curvas de espessura e contorno num único desfazer", () => {
    const document = twoSurveys((x) => 100 + 0.2 * (x - 5));
    const withRegion: CadDocument = { ...document, entities: [...document.entities, { id: "area", type: "polyline", layerId: "0", points: [{ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 10000 }, { x: 0, y: 10000 }], closed: true }] };
    const plan = planSurfaceVolume(withRegion, { ...request, regionEntityId: "area", isopachInterval: 0.5, drawTable: true });
    const history = new CommandHistory(withRegion);

    history.execute(new GenerateSurfaceVolumeCommand(plan, true));

    const names = history.document.layers.map((layer) => layer.name);

    expect(names).toEqual(expect.arrayContaining(["VOLUME_SUPERFICIES", "ESPESSURA_CORTE", "ESPESSURA_ATERRO", "ESPESSURA_ZERO", "VOLUME_AREA"]));
    expect(history.document.entities.some((entity) => entity.type === "text" && /VOLUME ENTRE SUPERFÍCIES/.test(entity.content))).toBe(true);
    expect(history.document.entities.filter((entity) => entity.id.startsWith("sv:e")).length).toBeGreaterThan(2);

    // Refazer com `replace` não duplica o que já foi desenhado.
    const again = planSurfaceVolume(history.document, { ...request, regionEntityId: "area", isopachInterval: 0.5, drawTable: true, idPrefix: "sv2" });
    const count = history.document.entities.length;

    history.execute(new GenerateSurfaceVolumeCommand(again, true));
    expect(history.document.entities.length).toBe(count);

    history.undo();
    history.undo();
    expect(history.document.entities).toHaveLength(withRegion.entities.length);
    expect(history.document.layers).toHaveLength(withRegion.layers.length);
  });

  it("lista as camadas com pontos cotados, da mais populosa para a menos", () => {
    const document = twoSurveys(() => 101);
    const withExtra: CadDocument = { ...document, entities: [...document.entities, { id: "x", type: "point", layerId: "depois", position: { x: 1, y: 1 } }, { id: "y", type: "point", layerId: "antes", position: { x: 2, y: 2 }, elevation: 5 }] };

    expect(surveyPointLayers(withExtra)).toEqual([
      { id: "antes", name: "LEV_ANTES", count: 26 },
      { id: "depois", name: "LEV_DEPOIS", count: 25 }
    ]);
    expect(surveyPointLayers(createEmptyDocument("vazio"))).toEqual([]);
  });

  it("calcula levantamentos grandes sem estourar a pilha (sem área escolhida)", () => {
    const base = createEmptyDocument("grande");
    const layers: CadLayer[] = [
      ...base.layers,
      { id: "antes", name: "ANTES", color: "#fff", visible: true, locked: false, order: 1 },
      { id: "depois", name: "DEPOIS", color: "#fff", visible: true, locked: false, order: 2 }
    ];
    const entities: CadEntity[] = [];

    for (let i = 0; i < 150; i++) {
      for (let j = 0; j < 150; j++) {
        const position = { x: i * 1000, y: j * 1000 };

        entities.push({ id: `a${i}_${j}`, type: "point", layerId: "antes", position, elevation: 10 });
        entities.push({ id: `d${i}_${j}`, type: "point", layerId: "depois", position, elevation: 11 });
      }
    }

    const plan = planSurfaceVolume({ ...base, layers, entities }, { ...request, drawTable: true });

    // 149 m × 149 m com 1 m de diferença.
    expect(plan.report!.result.fill).toBeCloseTo(149 * 149, 3);
    expect(plan.entities.some((entity) => entity.type === "text")).toBe(true);
  }, 60_000);

  it("relata o andamento por etapas sem mudar o resultado", () => {
    const document = twoSurveys((x) => 100 + 0.2 * (x - 5));
    const steps: string[] = [];
    const plain = planSurfaceVolume(document, { ...request, isopachInterval: 0.1 });
    const watched = planSurfaceVolume(document, { ...request, isopachInterval: 0.1, progress: (stage) => steps.push(stage) });

    expect(watched).toEqual(plain);
    expect(steps).toEqual(
      expect.arrayContaining(["Triangulando a superfície de referência", "Triangulando a superfície comparada", "Sobrepondo as superfícies e somando os volumes", "Traçando as curvas de espessura"])
    );
  });
});
