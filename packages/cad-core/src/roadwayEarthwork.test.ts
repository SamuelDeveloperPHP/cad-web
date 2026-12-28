import { describe, expect, it } from "vitest";
import { alignmentPathFromEntities, analyzeAlignment, createAlignment, planAlignmentDrawing, createEmptyDocument, type CadAlignment, type CadDocument, type CadEntity } from "./index";

// Terreno plano (cota 100) de 500 m × 500 m com pontos a cada 50 m; desenho em mm. O eixo é dado à parte.
function flatTerrain(axis: CadEntity, extent = 250000): CadDocument {
  const base = createEmptyDocument("doc");
  const points: CadEntity[] = [];

  for (let i = -extent / 50000; i <= extent / 50000 + 4; i++) {
    for (let j = -extent / 50000; j <= extent / 50000 + 4; j++) {
      points.push({ id: `p${i}_${j}`, type: "point", layerId: base.activeLayerId, position: { x: i * 50000, y: j * 50000 }, elevation: 100 });
    }
  }

  return { ...base, entities: [...points, axis] };
}

const lineAxis = (length: number): CadEntity => ({ id: "axis", type: "line", layerId: "layer_0", start: { x: 0, y: 0 }, end: { x: length, y: 0 } });

function alignmentOver(document: CadDocument, patch: Partial<CadAlignment> = {}): CadAlignment {
  const path = alignmentPathFromEntities(document, ["axis"]);
  if ("error" in path) throw new Error(path.error);

  return {
    ...createAlignment("al1", "Eixo", path.segments, path.sourceEntityIds),
    grade: [
      { station: 0, elevation: 106, curveLength: 0 },
      { station: 100, elevation: 106, curveLength: 0 }
    ],
    template: { leftWidth: 5, rightWidth: 5, crossSlope: 0, cutSlope: 1, fillSlope: 4, benchHeight: 0, benchWidth: 0 },
    sections: { leftSwath: 20, rightSwath: 20, atJoints: true, extraStations: [] },
    ...patch
  };
}

describe("talude que não alcança o terreno", () => {
  // Aterro de 6 m com talude 4:1 e plataforma de 5 m de cada lado: o pé do talude fica a 29 m do eixo.
  const document = flatTerrain(lineAxis(100000));
  const exact = 100 * (10 + 58) * 3;

  it("alarga a faixa sozinho até o talude alcançar o terreno", () => {
    const analysis = analyzeAlignment(document, alignmentOver(document));

    expect(analysis.earthwork!.totals.fill).toBeCloseTo(exact, 3);
    expect(analysis.sections.every((section) => section.open === undefined)).toBe(true);
    expect(analysis.sections[0]!.leftSwath).toBe(40);
    expect(analysis.warnings.join(" ")).toMatch(/faixa foi alargada/);
  });

  it("com a faixa máxima curta o volume fica subestimado e a seção é marcada", () => {
    const analysis = analyzeAlignment(document, alignmentOver(document, { sections: { leftSwath: 20, rightSwath: 20, atJoints: true, extraStations: [], maxSwath: 20 } }));

    expect(analysis.earthwork!.totals.fill).toBeLessThan(exact);
    expect(analysis.sections[0]!.open).toEqual({ left: "swath", right: "swath" });
    expect(analysis.warnings.join(" ")).toMatch(/faixa máxima/);
  });

  it("quando o levantamento acaba antes do talude, avisa; estendendo o terreno, fecha a seção e marca como estimada", () => {
    // Levantamento de só 22 m para cada lado do eixo.
    const narrow = flatTerrain(lineAxis(100000), 0);
    const strip: CadEntity[] = [];

    for (let i = -2; i <= 8; i++) {
      for (const y of [-22000, 0, 22000]) strip.push({ id: `s${i}_${y}`, type: "point", layerId: narrow.activeLayerId, position: { x: i * 15000, y }, elevation: 100 });
    }

    const trimmed: CadDocument = { ...narrow, entities: [...strip, lineAxis(100000)] };
    const open = analyzeAlignment(trimmed, alignmentOver(trimmed));

    expect(open.sections[0]!.open!.left).toBe("survey");
    expect(open.earthwork!.totals.fill).toBeLessThan(exact);
    expect(open.warnings.join(" ")).toMatch(/levantamento termina antes/);

    const extended = analyzeAlignment(trimmed, alignmentOver(trimmed, { sections: { leftSwath: 20, rightSwath: 20, atJoints: true, extraStations: [], terrainExtension: "flat" } }));

    expect(extended.sections[0]!.estimated).toBe(true);
    expect(extended.sections[0]!.open).toBeUndefined();
    // O terreno é plano, então a extensão na horizontal dá o volume exato.
    expect(extended.earthwork!.totals.fill).toBeCloseTo(exact, 3);
    expect(extended.warnings.join(" ")).toMatch(/prolongado/);
  });
});

describe("correção de curvatura", () => {
  // Arco de 100 m de raio (90°), em mm, com o centro à esquerda de quem avança ou à direita.
  const arcAxis = (clockwise: boolean): CadEntity => ({ id: "axis", type: "arc", layerId: "layer_0", center: { x: 0, y: 100000 }, radius: 100000, startAngle: -Math.PI / 2, endAngle: clockwise ? 0 : -Math.PI, clockwise });
  const volumes = (clockwise: boolean, leftWidth: number, rightWidth: number, curvature: boolean) => {
    const document = flatTerrain(arcAxis(clockwise), 250000);
    const alignment = alignmentOver(document, {
      grade: [
        { station: 0, elevation: 102, curveLength: 0 },
        { station: 157.08, elevation: 102, curveLength: 0 }
      ],
      template: { leftWidth, rightWidth, crossSlope: 0, cutSlope: 1, fillSlope: 1, benchHeight: 0, benchWidth: 0 },
      earthwork: { method: "average", homogenization: 1, swell: 0, curvature },
      sections: { leftSwath: 30, rightSwath: 30, atJoints: true, extraStations: [] },
      stationInterval: 10
    });

    return analyzeAlignment(document, alignment).earthwork!.totals;
  };

  it("com o lado largo do lado do centro o volume diminui; do lado de fora, aumenta; o bruto não muda", () => {
    const wideInside = volumes(true, 2, 8, true);
    const wideOutside = volumes(true, 8, 2, true);
    const raw = volumes(true, 2, 8, false);

    expect(raw.fill).toBeCloseTo(volumes(true, 8, 2, false).fill, 6);
    expect(Math.min(wideInside.fill, wideOutside.fill)).toBeLessThan(raw.fill);
    expect(Math.max(wideInside.fill, wideOutside.fill)).toBeGreaterThan(raw.fill);
    expect(wideInside.curvatureFill).toBeCloseTo(wideInside.fill - raw.fill, 6);
  });

  it("não depende do sentido do eixo: refletir o desenho e as larguras dá o mesmo volume corrigido", () => {
    const forward = volumes(true, 2, 8, true);
    const mirrored = volumes(false, 8, 2, true);

    expect(mirrored.fill).toBeCloseTo(forward.fill, 3);
  });

  it("o resultado confere com o teorema de Pappus: raio efetivo do centroide", () => {
    const raw = volumes(true, 2, 8, false);
    const corrected = volumes(true, 2, 8, true);
    // Seção: plataforma 10 m a 2 m de altura com taludes 1:1 → centroide a ~3 m do eixo do lado largo; raio 100 m.
    const ratio = corrected.fill / raw.fill;

    expect(Math.abs(ratio - 1)).toBeGreaterThan(0.01);
    expect(Math.abs(ratio - 1)).toBeLessThan(0.05);
  });

  it("em linha reta a opção não muda nada", () => {
    const document = flatTerrain(lineAxis(100000));
    const base = alignmentOver(document);
    const plain = analyzeAlignment(document, base).earthwork!.totals.fill;
    const corrected = analyzeAlignment(document, { ...base, earthwork: { method: "average", homogenization: 1, swell: 0, curvature: true } });

    expect(corrected.earthwork!.totals.fill).toBeCloseTo(plain, 6);
    expect(corrected.warnings.join(" ")).toMatch(/não tem trechos em arco/);
  });
});

describe("materiais e transporte no alinhamento", () => {
  // Corte de 3 m (grade 97) com uma camada de rocha que começa a 1,5 m abaixo do terreno.
  const document = flatTerrain(lineAxis(100000));
  const cutAlignment = (patch: Partial<CadAlignment["earthwork"] & object> = {}): CadAlignment =>
    alignmentOver(document, {
      grade: [
        { station: 0, elevation: 97, curveLength: 0 },
        { station: 100, elevation: 97, curveLength: 0 }
      ],
      earthwork: {
        method: "average",
        homogenization: 1.2,
        swell: 25,
        materials: [
          { id: "solo", name: "Solo", reusable: true },
          { id: "rocha", name: "Rocha", reusable: false, swell: 50, boundary: { kind: "depth", points: [{ station: 0, value: 1.5 }] } }
        ],
        ...patch
      }
    });

  it("separa o corte por camada e o que não é reaproveitado vai para o bota-fora", () => {
    const analysis = analyzeAlignment(document, cutAlignment());
    const totals = analysis.earthwork!.totals;
    const [soil, rock] = totals.materials;

    // Corte de 3 m, taludes 1:1 e plataforma de 10 m (largura 10 + 2h a h do projeto), em 100 m:
    // camada de cima (h de 1,5 a 3) = 21,75 m²; rocha (h de 0 a 1,5) = 17,25 m².
    expect(soil!.cut + rock!.cut).toBeCloseTo(totals.cut, 6);
    expect(soil!.cut).toBeCloseTo(2175, 6);
    expect(rock!.cut).toBeCloseTo(1725, 6);
    expect(totals.unusable).toBeCloseTo(rock!.cut, 9);
    // Sem aterro, o solo também sobra: bota-fora = saldo (2.175) + rocha (1.725).
    expect(totals.waste).toBeCloseTo(totals.balance + totals.unusable, 9);
    expect(totals.looseUnusable).toBeCloseTo(rock!.cut * 1.5, 9);
  });

  it("calcula a distribuição de transporte quando pedida", () => {
    const analysis = analyzeAlignment(document, cutAlignment({ haul: { freeHaul: 20, wasteDistance: 1000, borrowDistance: 0, maxHaul: 0 } }));
    const haul = analysis.earthwork!.haul!;

    expect(haul).not.toBeNull();
    expect(haul.wasteVolume).toBeGreaterThan(0);
    expect(haul.wasteMoment).toBeCloseTo(haul.wasteVolume * 1000, 6);
    expect(analyzeAlignment(document, cutAlignment()).earthwork!.haul).toBeNull();
  });
});

describe("quadro de volumes com transporte", () => {
  it("desenha as linhas de compensação, os materiais e a correção no quadro", () => {
    const document = flatTerrain(lineAxis(200000));
    const alignment = alignmentOver(document, {
      grade: [
        { station: 0, elevation: 98, curveLength: 0 },
        { station: 100, elevation: 98, curveLength: 0 },
        { station: 100.01, elevation: 102, curveLength: 0 },
        { station: 200, elevation: 102, curveLength: 0 }
      ],
      template: { leftWidth: 5, rightWidth: 5, crossSlope: 0, cutSlope: 1, fillSlope: 1, benchHeight: 0, benchWidth: 0 },
      earthwork: {
        method: "average",
        homogenization: 1,
        swell: 0,
        curvature: true,
        materials: [
          { id: "solo", name: "Solo", reusable: true },
          { id: "rocha", name: "Rocha", reusable: false, boundary: { kind: "depth", points: [{ station: 0, value: 1.5 }] } }
        ],
        haul: { freeHaul: 40, wasteDistance: 600, borrowDistance: 900, maxHaul: 0 }
      }
    });
    const analysis = analyzeAlignment(document, alignment);
    const drawing = planAlignmentDrawing(document, alignment, ["volumes"]);
    const entities = drawing.groups.volumes ?? [];
    const layerOf = (name: string) => drawing.layers.find((layer) => layer.name === name)?.id;
    const texts = entities.flatMap((entity) => (entity.type === "text" ? [entity.content] : []));

    expect(analysis.earthwork!.haul!.lobes.length).toBeGreaterThan(0);
    expect(entities.some((entity) => entity.layerId === layerOf("VOLUME_TRANSPORTE"))).toBe(true);
    expect(texts.some((text) => /DMT/.test(text))).toBe(true);
    expect(texts.some((text) => /Correção de curvatura \(Pappus\)/.test(text))).toBe(true);
    expect(texts.some((text) => /Rocha: .* \(não reaproveitável\)/.test(text))).toBe(true);
    expect(texts.some((text) => /Transporte: compensação longitudinal/.test(text))).toBe(true);
  });
});
