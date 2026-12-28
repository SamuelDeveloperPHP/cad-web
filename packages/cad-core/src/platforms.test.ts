import { describe, expect, it } from "vitest";
import {
  CommandHistory,
  applyDocumentDelta,
  createEmptyDocument,
  createPlatform,
  diffDocumentDelta,
  diffDocuments,
  findPlatformByOutline,
  mergeDocuments,
  planPlatform,
  platformPlane,
  RemovePlatformCommand,
  SavePlatformCommand,
  translateDocumentToUtm,
  validatePlatform,
  type CadDocument,
  type CadEntity,
  type CadLayer,
  type CadPlatform
} from "./index";

// Terreno de 200 m × 200 m (desenho em mm), pontos a cada 20 m, na cota dada por `height` (m).
function terrainDocument(height: (xMeters: number, yMeters: number) => number, layerId = "terreno"): CadDocument {
  const base = createEmptyDocument("doc");
  const layers: CadLayer[] = [...base.layers, { id: layerId, name: "LEV_TERRENO", color: "#fff", visible: true, locked: false, order: 1 }];
  const points: CadEntity[] = [];

  for (let i = -5; i <= 15; i++) {
    for (let j = -5; j <= 15; j++) {
      points.push({ id: `p${i}_${j}`, type: "point", layerId, position: { x: i * 20000, y: j * 20000 }, elevation: height(i * 20, j * 20) });
    }
  }

  return { ...base, layers, entities: points };
}

// Plataforma de 40 m × 30 m (mm) com cota de projeto e taludes 1,5H:1V (corte) e 2H:1V (aterro).
function platformAt(elevation: number, id = "plat"): CadPlatform {
  return {
    ...createPlatform(id, "Galpão", [{ x: 80000, y: 80000 }, { x: 120000, y: 80000 }, { x: 120000, y: 110000 }, { x: 80000, y: 110000 }]),
    elevation: { mode: "flat", elevation },
    resolution: 0.25,
    maxReach: 40,
    drawing: { contourInterval: 0, ticks: false, tickSpacing: 5, benches: false, table: false }
  };
}

const L = 40;
const W = 30;

describe("plataforma de terraplanagem no desenho", () => {
  it("aterro sobre terreno plano: volume do desenho bate com o analítico, em m³", () => {
    const document = terrainDocument(() => 100);
    const plan = planPlatform(document, platformAt(103));
    const expected = L * W * 3 + 2 * 9 * (L + W) + (Math.PI / 3) * 4 * 27;
    const report = plan.report!;

    expect(plan.warnings).toEqual([]);
    expect(Math.abs(report.total.fill - expected) / expected).toBeLessThan(0.005);
    expect(report.total.cut).toBeLessThan(0.5);
    // Só a plataforma: área × altura exata.
    expect(report.platform.fill).toBeCloseTo(L * W * 3, 0);
    expect(report.slopeFill).toBeCloseTo(report.total.fill - report.platform.fill, 6);
    expect(report.area).toBeCloseTo(L * W, 6);
    expect(report.perimeter).toBeCloseTo(2 * (L + W), 6);
    expect(report.minElevation).toBe(103);
    expect(report.maxFillHeight).toBeGreaterThan(2.7);
    expect(report.open).toBe(false);
  });

  it("corte: usa o talude de corte e inverte o saldo", () => {
    const document = terrainDocument(() => 100);
    const plan = planPlatform(document, platformAt(97));
    const expected = L * W * 3 + 1.5 * 9 * (L + W) + (Math.PI / 3) * 2.25 * 27;
    const report = plan.report!;

    expect(Math.abs(report.total.cut - expected) / expected).toBeLessThan(0.005);
    expect(report.total.fill).toBeLessThan(0.5);
    expect(report.balance).toBeGreaterThan(0);
  });

  it("fator de aterro corrige o saldo", () => {
    const document = terrainDocument(() => 100);
    const plan = planPlatform(document, { ...platformAt(103), fillFactor: 1.25 });
    const report = plan.report!;

    expect(report.correctedFill).toBeCloseTo(report.total.fill * 1.25, 6);
    expect(report.balance).toBeCloseTo(report.total.cut - report.total.fill * 1.25, 6);
  });

  it("desenha pé, crista, bermas, traços, curvas e quadro nas camadas próprias", () => {
    const document = terrainDocument((x) => 100 + 0.05 * (x - 100));
    const platform: CadPlatform = {
      ...platformAt(100),
      cut: { ratio: 1.5, benchEvery: 3, benchWidth: 1.5 },
      fill: { ratio: 2, benchEvery: 3, benchWidth: 1.5 },
      drawing: { contourInterval: 0.5, ticks: true, tickSpacing: 5, benches: true, table: true }
    };
    const plan = planPlatform(document, platform);
    const byLayer = new Map<string, number>();

    for (const entity of plan.entities) byLayer.set(entity.layerId, (byLayer.get(entity.layerId) ?? 0) + 1);

    expect(plan.report).not.toBeNull();
    expect([...byLayer.keys()].sort()).toEqual(expect.arrayContaining(["layer_platform_fill_toe", "layer_platform_cut_crest", "layer_platform_ticks", "layer_platform_contours", "layer_platform_table"]));
    expect(plan.usedLayers).toContain("layer_platform_table");
    expect(plan.entities.every((entity) => entity.id.startsWith("plat:"))).toBe(true);

    const table = plan.entities.find((entity) => entity.type === "text" && entity.layerId === "layer_platform_table");

    expect(table?.type === "text" && table.content).toMatch(/PLATAFORMA GALPÃO/);
    expect(table?.type === "text" && table.content).toMatch(/CORTE: .* m³/);
    expect(table?.type === "text" && table.content).toMatch(/ATERRO: .* m³/);
  });

  it("restringe o terreno às camadas escolhidas", () => {
    const document = terrainDocument(() => 100);
    const other: CadDocument = { ...document, layers: [...document.layers, { id: "outra", name: "OUTRO", color: "#fff", visible: true, locked: false, order: 2 }], entities: [...document.entities, ...document.entities.map((entity) => ({ ...entity, id: `o${entity.id}`, layerId: "outra", elevation: 90 }) as CadEntity)] };
    const onlyFirst = planPlatform(other, { ...platformAt(103), surface: { layerIds: ["terreno"] } }).report!;
    const onlySecond = planPlatform(other, { ...platformAt(103), surface: { layerIds: ["outra"] } }).report!;

    expect(onlyFirst.total.fill).toBeLessThan(onlySecond.total.fill);
    expect(onlySecond.platform.fill).toBeCloseTo(L * W * 13, 0);
  });

  it("avisa quando o terreno acaba antes do talude e quando não há terreno", () => {
    const document = terrainDocument(() => 100);
    const small: CadDocument = { ...document, entities: document.entities.filter((entity) => entity.type === "point" && entity.position.x >= 60000 && entity.position.x <= 140000 && entity.position.y >= 60000 && entity.position.y <= 140000) };
    const plan = planPlatform(small, platformAt(115));

    expect(plan.report?.open).toBe(true);
    expect(plan.warnings.join(" ")).toMatch(/talude/);
    expect(planPlatform({ ...document, entities: [] }, platformAt(103)).warnings.join(" ")).toMatch(/pelo menos 3 pontos/);
  });

  it("recusa dados inválidos com mensagens em português", () => {
    const platform = platformAt(103);

    expect(validatePlatform(platform).errors).toEqual([]);
    expect(validatePlatform({ ...platform, outline: platform.outline.slice(0, 2) }).errors.join(" ")).toMatch(/3 ou mais/);
    expect(validatePlatform({ ...platform, outline: [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }] }).errors.join(" ")).toMatch(/cruzam/);
    expect(validatePlatform({ ...platform, cut: { ratio: 0 } }).errors.join(" ")).toMatch(/razão/);
    expect(validatePlatform({ ...platform, fill: { ratio: 2, benchEvery: 3 } }).errors.join(" ")).toMatch(/berma/);
    expect(validatePlatform({ ...platform, resolution: 0 }).errors.join(" ")).toMatch(/resolução/);
    expect(validatePlatform({ ...platform, name: " " }).errors.join(" ")).toMatch(/nome/);
    expect(validatePlatform({ ...platform, elevation: { mode: "points", points: [{ vertex: 0, elevation: 1 }, { vertex: 0, elevation: 2 }, { vertex: 2, elevation: 3 }] } }).errors.join(" ")).toMatch(/três vértices/);
    expect(planPlatform(terrainDocument(() => 100), { ...platform, cut: { ratio: 0 } }).report).toBeNull();
  });

  it("plano pela direção e declividade, e por três vértices", () => {
    const tilt = platformPlane({ ...platformAt(100), elevation: { mode: "tilt", elevation: 100, percent: 10, direction: 0 } }, 1000)!;
    const north = platformPlane({ ...platformAt(100), elevation: { mode: "tilt", elevation: 100, percent: 10, direction: 90 } }, 1000)!;

    expect(tilt.gradientX).toBeCloseTo(0.1, 12);
    expect(Math.abs(tilt.gradientY)).toBeLessThan(1e-12);
    // 90° = para cima na tela = Y menor no mundo.
    expect(north.gradientY).toBeCloseTo(-0.1, 12);

    const points = platformPlane({ ...platformAt(100), elevation: { mode: "points", points: [{ vertex: 0, elevation: 100 }, { vertex: 1, elevation: 102 }, { vertex: 3, elevation: 101 }] } }, 1000)!;

    // 40 m em X sobem 2 m; 30 m em Y sobem 1 m (gradiente em m/m).
    expect(points.gradientX).toBeCloseTo(2 / 40, 12);
    expect(points.gradientY).toBeCloseTo(1 / 30, 12);
  });

  it("plataforma inclinada: o relatório informa a faixa de cotas", () => {
    const document = terrainDocument(() => 100);
    const plan = planPlatform(document, { ...platformAt(100), elevation: { mode: "tilt", elevation: 100, percent: 5, direction: 0 } });

    expect(plan.report!.minElevation).toBeCloseTo(100, 9);
    expect(plan.report!.maxElevation).toBeCloseTo(102, 9);
  });

  it("relata o andamento por etapas sem mudar o resultado", () => {
    const document = terrainDocument(() => 100);
    const steps: Array<number | null> = [];
    const plain = planPlatform(document, platformAt(103));
    const watched = planPlatform(document, platformAt(103), { progress: (_stage, fraction) => steps.push(fraction) });

    expect(watched).toEqual(plain);
    expect(steps.length).toBeGreaterThanOrEqual(5);
    expect(steps).toEqual([...steps].sort((a, b) => (a as number) - (b as number)));
  });
});

describe("plataforma pelo contorno selecionado", () => {
  const platform = platformAt(103);

  it("reconhece o mesmo polígono em outro ponto de partida e sentido", () => {
    const outline = platform.outline;

    expect(findPlatformByOutline([platform], outline)).toBe(platform);
    expect(findPlatformByOutline([platform], [...outline.slice(2), ...outline.slice(0, 2)])).toBe(platform);
    expect(findPlatformByOutline([platform], [...outline].reverse())).toBe(platform);
    expect(findPlatformByOutline([platform], [...outline, outline[0]!])).toBe(platform);
  });

  it("não confunde com outro polígono nem com contorno vazio", () => {
    expect(findPlatformByOutline([platform], [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }, { x: 0, y: 5 }])).toBeUndefined();
    expect(findPlatformByOutline([platform], platform.outline.slice(0, 3))).toBeUndefined();
    expect(findPlatformByOutline([], platform.outline)).toBeUndefined();
    expect(findPlatformByOutline([platform], [])).toBeUndefined();
  });
});

describe("comandos da plataforma", () => {
  it("salva a definição e o desenho num único desfazer, refaz sem duplicar", () => {
    const document = terrainDocument(() => 100);
    const platform: CadPlatform = { ...platformAt(103), drawing: { contourInterval: 0, ticks: true, tickSpacing: 5, benches: false, table: true } };
    const history = new CommandHistory(document);
    const plan = planPlatform(document, platform);

    history.execute(new SavePlatformCommand(platform, plan));

    const first = history.currentDocument;

    expect(first.platforms).toHaveLength(1);
    expect(first.entities.length).toBe(document.entities.length + plan.entities.length);
    expect(first.layers.some((layer) => layer.name === "PLATAFORMA_PE_ATERRO")).toBe(true);
    expect(first.entities.filter((entity) => entity.id.startsWith("plat:")).every((entity) => first.layers.some((layer) => layer.id === entity.layerId))).toBe(true);

    // Salvar de novo (outra cota) substitui o desenho anterior, sem acumular.
    const changed = { ...platform, elevation: { mode: "flat" as const, elevation: 104 } };

    history.execute(new SavePlatformCommand(changed, planPlatform(first, changed)));

    const second = history.currentDocument;

    expect(second.platforms).toHaveLength(1);
    expect(second.entities.filter((entity) => entity.id.startsWith("plat:")).length).toBeGreaterThan(0);
    expect(second.entities.filter((entity) => entity.id.startsWith("plat:")).length).toBeLessThan(first.entities.length);

    history.undo();
    expect(history.currentDocument.platforms![0]!.elevation).toEqual({ mode: "flat", elevation: 103 });
    expect(history.currentDocument.entities).toEqual(first.entities);

    history.undo();
    expect(history.currentDocument.platforms).toBeUndefined();
    expect(history.currentDocument.entities).toEqual(document.entities);
    expect(history.currentDocument.layers).toEqual(document.layers);

    history.redo();
    expect(history.currentDocument.platforms).toHaveLength(1);
  });

  it("sem plano grava só a definição e deixa o desenho como está", () => {
    const document = terrainDocument(() => 100);
    const platform = platformAt(103);
    const history = new CommandHistory(document);

    history.execute(new SavePlatformCommand(platform, planPlatform(document, platform)));

    const drawn = history.currentDocument.entities.length;

    history.execute(new SavePlatformCommand({ ...platform, name: "Renomeada" }));
    expect(history.currentDocument.platforms![0]!.name).toBe("Renomeada");
    expect(history.currentDocument.entities).toHaveLength(drawn);
  });

  it("remove a plataforma e o que ela desenhou, com desfazer", () => {
    const document = terrainDocument(() => 100);
    const platform = { ...platformAt(103), drawing: { contourInterval: 0, ticks: true, tickSpacing: 5, benches: false, table: true } };
    const history = new CommandHistory(document);

    history.execute(new SavePlatformCommand(platform, planPlatform(document, platform)));
    const saved = history.currentDocument;

    history.execute(new RemovePlatformCommand(platform.id));
    expect(history.currentDocument.platforms).toBeUndefined();
    expect(history.currentDocument.entities).toEqual(document.entities);

    history.undo();
    expect(history.currentDocument.platforms).toEqual(saved.platforms);
    expect(history.currentDocument.entities).toEqual(saved.entities);
  });
});

describe("plataformas em diff, merge, delta e georreferência", () => {
  const base = terrainDocument(() => 100);
  const withPlatform = (platform: CadPlatform): CadDocument => ({ ...base, platforms: [platform] });

  it("diff lista adicionadas, removidas e alteradas", () => {
    const a = withPlatform(platformAt(103));
    const b = withPlatform({ ...platformAt(103), name: "Outro" });

    expect(diffDocuments(base, a).platforms.added).toHaveLength(1);
    expect(diffDocuments(a, base).platforms.removed).toHaveLength(1);
    expect(diffDocuments(a, b).platforms.modified).toHaveLength(1);
    expect(diffDocuments(a, a).platforms).toEqual({ added: [], removed: [], modified: [] });
  });

  it("merge 3-vias trata a plataforma como unidade e acusa conflito", () => {
    const original = withPlatform(platformAt(103));
    const ours = withPlatform({ ...platformAt(103), name: "Nossa" });
    const theirs: CadDocument = { ...original, platforms: [...original.platforms!, platformAt(105, "outra")] };
    const merged = mergeDocuments(original, ours, theirs);

    expect(merged.conflicts).toEqual([]);
    expect(merged.merged!.platforms!.map((platform) => platform.id)).toEqual(["plat", "outra"]);
    expect(merged.merged!.platforms![0]!.name).toBe("Nossa");

    const conflict = mergeDocuments(original, ours, withPlatform({ ...platformAt(103), name: "Deles" }));

    expect(conflict.merged).toBeNull();
    expect(conflict.conflicts[0]).toMatchObject({ entityId: "plat", kind: "modified-both" });
    expect(conflict.conflicts[0]!.platform?.ours?.name).toBe("Nossa");
  });

  it("o delta ao vivo leva a plataforma e remove quando some", () => {
    const a = withPlatform(platformAt(103));
    const delta = diffDocumentDelta(base, a);

    expect(applyDocumentDelta(base, delta).platforms).toEqual(a.platforms);

    const back = applyDocumentDelta(a, diffDocumentDelta(a, base));

    expect(back.platforms ?? []).toEqual([]);
  });

  it("acompanha o deslocamento para coordenadas UTM", () => {
    const document: CadDocument = { ...withPlatform({ ...platformAt(103), drawing: { contourInterval: 0, ticks: false, tickSpacing: 5, benches: false, table: true, tableOrigin: { x: 130000, y: 80000 } } }), georeference: { datum: "SIRGAS2000", zone: 23, hemisphere: "S", originEasting: 500000, originNorthing: 7000000 } };
    const moved = translateDocumentToUtm(document);
    const platform = moved.platforms![0]!;

    // mm: +500000 m = +5e8 em X; −7e9 em Y (Y para baixo).
    expect(platform.outline[0]).toEqual({ x: 80000 + 500000 * 1000, y: 80000 - 7000000 * 1000 });
    expect(platform.drawing.tableOrigin).toEqual({ x: 130000 + 500000 * 1000, y: 80000 - 7000000 * 1000 });
  });
});
