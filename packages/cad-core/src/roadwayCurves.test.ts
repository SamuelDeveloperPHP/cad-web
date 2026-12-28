import { spiralConstants } from "@cad-web/cad-geometry";
import { describe, expect, it } from "vitest";
import {
  alignmentCurveTable,
  alignmentPathFromEntities,
  alignmentStations,
  analyzeAlignment,
  createAlignment,
  createEmptyDocument,
  editAlignmentCurve,
  planAlignmentDrawing,
  suggestSuperelevation,
  type CadAlignment,
  type CadDocument,
  type CadEntity
} from "./index";

const deg = (value: number): number => (value * Math.PI) / 180;

// Terreno plano em 100 m (grade de 20 m, 400 m × 300 m, desenho em mm) e um eixo com um PI em (200, 100) m: 180 m para leste
// e depois 150 m numa direção 60° à direita (Y para baixo).
function setup(): { document: CadDocument; alignment: CadAlignment } {
  const base = createEmptyDocument("doc");
  const points: CadEntity[] = [];

  for (let i = 0; i <= 20; i++) {
    for (let j = 0; j <= 15; j++) {
      points.push({ id: `p${i}_${j}`, type: "point", layerId: base.activeLayerId, position: { x: i * 20000, y: j * 20000 }, elevation: 100 });
    }
  }

  const pi = { x: 200000, y: 100000 };
  const out = { x: pi.x + 150000 * Math.cos(deg(60)), y: pi.y + 150000 * Math.sin(deg(60)) };
  const axis: CadEntity = { id: "axis", type: "polyline", layerId: base.activeLayerId, closed: false, points: [{ x: 20000, y: 100000 }, pi, out] };
  const document: CadDocument = { ...base, entities: [...points, axis] };
  const path = alignmentPathFromEntities(document, ["axis"]);
  if ("error" in path) throw new Error(path.error);

  return {
    document,
    alignment: {
      ...createAlignment("al1", "Eixo A", path.segments, path.sourceEntityIds),
      grade: [
        { station: 0, elevation: 100, curveLength: 0 },
        { station: 400, elevation: 100, curveLength: 0 }
      ],
      template: { leftWidth: 5, rightWidth: 5, crossSlope: 2, cutSlope: 1, fillSlope: 1, benchHeight: 0, benchWidth: 0 },
      sections: { leftSwath: 20, rightSwath: 20, atJoints: true, extraStations: [] }
    }
  };
}

function withCurve(radius = 150, lsIn = 60, lsOut = 60): { document: CadDocument; alignment: CadAlignment } {
  const { document, alignment } = setup();
  const edited = editAlignmentCurve(document, alignment, 0, { radius, lsIn, lsOut });
  if ("error" in edited) throw new Error(edited.error);

  return { document, alignment: edited.alignment };
}

describe("tabela de curvas", () => {
  it("lista o PI vivo e calcula as estacas da curva com espirais", () => {
    const { document, alignment } = setup();
    const [corner] = alignmentCurveTable(document, alignment);

    expect(corner).toMatchObject({ index: 0, kind: "corner", radius: null, lsIn: 0, lsOut: 0 });
    expect(corner!.deflection).toBeCloseTo(60, 9);
    expect(corner!.startStation).toBeCloseTo(180, 6);

    const edited = editAlignmentCurve(document, alignment, 0, { radius: 150, lsIn: 60, lsOut: 60 });
    if ("error" in edited) throw new Error(edited.error);

    const [row] = alignmentCurveTable(document, edited.alignment);
    const constants = spiralConstants(150, 60);
    const tangent = (150 + constants.shift) * Math.tan(deg(30)) + constants.xc;

    expect(row).toMatchObject({ kind: "spiral", editable: true });
    expect(row!.radius).toBeCloseTo(150, 6);
    expect(row!.tangentIn).toBeCloseTo(tangent, 6);
    expect(row!.tangentOut).toBeCloseTo(tangent, 6);
    expect(row!.startStation).toBeCloseTo(180 - tangent, 6);
    expect(row!.scStation).toBeCloseTo(row!.startStation + 60, 9);
    expect(row!.csStation - row!.scStation).toBeCloseTo(150 * (deg(60) - 2 * constants.theta), 6);
    expect(row!.endStation - row!.csStation).toBeCloseTo(60, 9);
    expect(row!.arcLength).toBeCloseTo(150 * (deg(60) - 2 * constants.theta), 6);
    // O eixo tem o comprimento certo: as retas encurtam e a curva ocupa o lugar do canto.
    expect(edited.alignment.segments.map((segment) => segment.type)).toEqual(["line", "spiral", "arc", "spiral", "line"]);
  });

  it("desfaz a curva e explica por que não cabe", () => {
    const { document, alignment } = withCurve();
    const back = editAlignmentCurve(document, alignment, 0, null);

    if ("error" in back) throw new Error(back.error);
    expect(alignmentCurveTable(document, back.alignment)[0]).toMatchObject({ kind: "corner" });

    const tooLong = editAlignmentCurve(document, alignment, 0, { radius: 150, lsIn: 200, lsOut: 200 });
    expect("error" in tooLong && tooLong.error).toContain("espirais somam 400");

    // Raio tão grande que a tangente passa do início da reta (180 m).
    const tooBig = editAlignmentCurve(document, alignment, 0, { radius: 600, lsIn: 0, lsOut: 0 });
    expect("error" in tooBig && tooBig.error).toContain("curta demais");
    expect("error" in editAlignmentCurve(document, alignment, 3, null)).toBe(true);
  });
});

describe("superelevação e superlargura no alinhamento", () => {
  it("gera as tabelas de uma curva com espiral (rampa = espiral) e superlargura no lado interno", () => {
    const { document, alignment } = withCurve();
    const [row] = alignmentCurveTable(document, alignment);
    const suggestion = suggestSuperelevation(document, alignment, {
      pivot: "axis",
      curves: [{ index: 0, superelevation: 6, widening: 0.6 }],
      runoff: 40,
      tangentShare: 0.7,
      wideningSides: "inner"
    });

    expect(suggestion.warnings).toEqual([]);

    const points = suggestion.superelevation!.points;
    // Tangente de rampa = 60 × 2 / 6 = 20 m antes do TS; plena no SC e no CS; volta ao abaulamento 20 m depois do ST.
    expect(points.map((point) => Math.round(point.station * 1000) / 1000)).toEqual(
      [row!.startStation - 20, row!.startStation + 20, row!.scStation, row!.csStation, row!.endStation - 20, row!.endStation + 20].map((value) => Math.round(value * 1000) / 1000)
    );
    // Curva à direita: o lado interno é o direito.
    expect(points[2]).toMatchObject({ left: -6, right: 6 });
    expect(points[0]).toMatchObject({ left: 2, right: 2 });

    const widening = suggestion.widening!;
    expect(widening.map((point) => point.right)).toEqual([0, 0.6, 0.6, 0]);
    expect(widening.every((point) => point.left === 0)).toBe(true);
    expect(widening[0]!.station).toBeCloseTo(row!.startStation, 6);
  });

  it("usa a rampa dada e a fração na reta quando a curva não tem espiral", () => {
    const { document, alignment } = setup();
    const circular = editAlignmentCurve(document, alignment, 0, { radius: 150, lsIn: 0, lsOut: 0 });
    if ("error" in circular) throw new Error(circular.error);

    const [row] = alignmentCurveTable(document, circular.alignment);
    const suggestion = suggestSuperelevation(document, circular.alignment, {
      pivot: "right",
      curves: [{ index: 0, superelevation: 8, widening: 0 }],
      runoff: 40,
      tangentShare: 0.75,
      wideningSides: "inner"
    });
    const points = suggestion.superelevation!.points;

    expect(suggestion.superelevation!.pivot).toBe("right");
    expect(suggestion.widening).toBeUndefined();
    // Plena a 25 % da rampa depois do PC (10 m); o lado externo fica plano 40 m antes disso.
    expect(points[2]!.station).toBeCloseTo(row!.startStation + 10, 6);
    expect(points[3]!.station).toBeCloseTo(row!.endStation - 10, 6);
  });

  it("avisa de curvas sem curva, superelevação menor que o abaulamento e curva curta", () => {
    const { document, alignment } = setup();
    const withoutCurve = suggestSuperelevation(document, alignment, { pivot: "axis", curves: [{ index: 0, superelevation: 6, widening: 0 }], runoff: 40, tangentShare: 0.7, wideningSides: "inner" });

    expect(withoutCurve.superelevation).toBeUndefined();
    expect(withoutCurve.warnings[0]).toContain("não tem curva");

    const curved = withCurve().alignment;
    const flat = suggestSuperelevation(document, curved, { pivot: "axis", curves: [{ index: 0, superelevation: 1, widening: 0 }], runoff: 40, tangentShare: 0.7, wideningSides: "inner" });
    expect(flat.superelevation).toBeUndefined();
    expect(flat.warnings[0]).toContain("menor que o abaulamento");
  });

  it("aplica a superelevação nas seções: inclinação, cota do eixo e bordas", () => {
    const { document, alignment: base } = withCurve();
    const { superelevation, widening } = suggestSuperelevation(document, base, {
      pivot: "axis",
      curves: [{ index: 0, superelevation: 6, widening: 0.6 }],
      runoff: 40,
      tangentShare: 0.7,
      wideningSides: "inner"
    });
    const alignment: CadAlignment = { ...base, superelevation: superelevation!, widening: widening! };
    const analysis = analyzeAlignment(document, alignment);

    expect(analysis.warnings).toEqual([]);
    // As estacas das tabelas ganham seção.
    const stations = alignmentStations(document, alignment);
    for (const point of superelevation!.points) expect(stations.some((station) => Math.abs(station - point.station) < 0.011)).toBe(true);

    const [row] = alignmentCurveTable(document, alignment);
    const circular = analysis.sections.find((section) => section.station > row!.scStation + 5 && section.station < row!.csStation - 5)!;

    expect(circular.platform.leftSlope).toBeCloseTo(-6, 9);
    expect(circular.platform.rightSlope).toBeCloseTo(6, 9);
    expect(circular.platform.rightWidth).toBeCloseTo(5.6, 9);
    expect(circular.platform.leftWidth).toBeCloseTo(5, 9);
    expect(circular.platform.lift).toBe(0);
    expect(circular.designElevation).toBeCloseTo(100, 9);

    const points = circular.design!.points;
    // Borda esquerda sobe 6 % × 5 m = 0,30 m; a direita (5,6 m) desce 0,336 m.
    expect(points.find((point) => Math.abs(point.offset + 5) < 1e-9)!.z).toBeCloseTo(100.3, 9);
    expect(points.find((point) => Math.abs(point.offset - 5.6) < 1e-9)!.z).toBeCloseTo(100 - 0.336, 9);
    expect(circular.leftSwath).toBeGreaterThan(0);

    // Fora da curva a seção-tipo vale: abaulamento de 2 % e largura básica.
    const tangent = analysis.sections[0]!;
    expect(tangent.platform.leftSlope).toBe(2);
    expect(tangent.platform.rightWidth).toBe(5);
    expect(analysis.platform.length).toBe(analysis.rows.length);
    expect(analysis.platform.find((entry) => Math.abs(entry.station - circular.station) < 1e-9)!.rightSlope).toBeCloseTo(6, 9);
  });

  it("com o greide numa borda, o eixo sobe pela queda daquele lado", () => {
    const { document, alignment: base } = withCurve();
    const { superelevation } = suggestSuperelevation(document, base, {
      pivot: "right",
      curves: [{ index: 0, superelevation: 6, widening: 0 }],
      runoff: 40,
      tangentShare: 0.7,
      wideningSides: "inner"
    });
    const analysis = analyzeAlignment(document, { ...base, superelevation: superelevation! });
    const [row] = alignmentCurveTable(document, base);
    const circular = analysis.sections.find((section) => section.station > row!.scStation + 5 && section.station < row!.csStation - 5)!;

    // A borda direita fica no greide (100,00) e o eixo 6 % × 5 m acima dela.
    expect(circular.platform.lift).toBeCloseTo(0.3, 9);
    expect(circular.designElevation).toBeCloseTo(100.3, 9);
    expect(circular.design!.points.find((point) => Math.abs(point.offset - 5) < 1e-9)!.z).toBeCloseTo(100, 9);
    // O quadro do perfil continua em cota de greide (a da borda de giro).
    expect(analysis.rows.find((entry) => entry.station === circular.station)!.design).toBeCloseTo(100, 9);
    expect(analysis.platform.find((entry) => entry.station === circular.station)!.axis).toBeCloseTo(100.3, 9);
  });

  it("tabela com defeito é avisada e o cálculo segue com a seção-tipo", () => {
    const { document, alignment } = withCurve();
    const analysis = analyzeAlignment(document, { ...alignment, superelevation: { pivot: "axis", points: [{ station: 10, left: 2, right: 2 }, { station: 10, left: -6, right: 6 }] } });

    expect(analysis.warnings.some((warning) => warning.includes("Superelevação"))).toBe(true);
    expect(analysis.sections.every((section) => section.platform.leftSlope === 2)).toBe(true);
  });
});

describe("desenhos com espiral e superelevação", () => {
  it("rotula TS, SC, CS e ST na planta e inclui as linhas de superelevação no perfil", () => {
    const { document, alignment: base } = withCurve();
    const { superelevation, widening } = suggestSuperelevation(document, base, {
      pivot: "axis",
      curves: [{ index: 0, superelevation: 6, widening: 0.6 }],
      runoff: 40,
      tangentShare: 0.7,
      wideningSides: "inner"
    });
    const alignment: CadAlignment = { ...base, superelevation: superelevation!, widening: widening! };
    const drawing = planAlignmentDrawing(document, alignment, ["plan", "profile", "sections"]);
    const entities = Object.values(drawing.groups).flat();
    const texts = entities.flatMap((entity) => (entity.type === "text" ? [entity.content] : []));

    for (const name of ["TS", "SC", "CS", "ST"]) expect(texts.some((content) => content.startsWith(`${name} `))).toBe(true);
    expect(texts).toContain("SUPERELEV. ESQ. (%)");
    expect(texts).toContain("SUPERLARG. DIR. (m)");
    expect(texts.some((content) => content.startsWith("Ls="))).toBe(true);
    expect(texts.some((content) => content.includes("Inclin. E -6,00 %   D 6,00 %"))).toBe(true);
    expect(texts.some((content) => content.includes("Superlargura E 0,00   D 0,60 m"))).toBe(true);
    // A espiral do eixo vira polilinha na camada do alinhamento.
    expect(entities.some((entity) => entity.type === "polyline" && entity.id.includes(":plan:"))).toBe(true);
    expect(new Set(entities.map((entity) => entity.id)).size).toBe(entities.length);
  });
});
