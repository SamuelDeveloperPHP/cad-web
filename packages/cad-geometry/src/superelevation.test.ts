import { describe, expect, it } from "vitest";
import { designCrossSection, type SectionPoint, type SectionTemplate } from "./crossSection";
import {
  mergeSuperelevationRamps,
  mergeWidening,
  stationSection,
  superelevationAt,
  superelevationRamp,
  validateSuperelevation,
  validateWidening,
  voshellWidening,
  wideningAt,
  wideningRamp,
  type SuperelevationRamp,
  type SuperelevationSettings
} from "./superelevation";

const base = { leftWidth: 3.5, rightWidth: 3.5, crossSlope: 2 };

function ramp(input: Parameters<typeof superelevationRamp>[0]): SuperelevationRamp {
  const built = superelevationRamp(input, 2);
  if ("error" in built) throw new Error(built.error);
  return built;
}

describe("tabelas de superelevação e superlargura", () => {
  it("interpola entre estacas e usa o abaulamento fora da tabela", () => {
    const settings: SuperelevationSettings = { pivot: "axis", points: [{ station: 100, left: 2, right: 2 }, { station: 140, left: -8, right: 8 }] };

    expect(superelevationAt(settings, 50, 2)).toEqual({ left: 2, right: 2 });
    expect(superelevationAt(settings, 120, 2)).toEqual({ left: -3, right: 5 });
    expect(superelevationAt(settings, 140, 2)).toEqual({ left: -8, right: 8 });
    expect(superelevationAt(settings, 200, 2)).toEqual({ left: 2, right: 2 });
    expect(superelevationAt(undefined, 120, 2)).toEqual({ left: 2, right: 2 });

    expect(wideningAt([{ station: 0, left: 0, right: 0 }, { station: 20, left: 0, right: 1 }], 10)).toEqual({ left: 0, right: 0.5 });
    expect(wideningAt(undefined, 10)).toEqual({ left: 0, right: 0 });
  });

  it("valida estacas repetidas, valores inválidos e inclinações absurdas", () => {
    expect(validateSuperelevation({ pivot: "axis", points: [{ station: 0, left: 2, right: 2 }, { station: 10, left: -8, right: 8 }] })).toBeNull();
    expect(validateSuperelevation({ pivot: "axis", points: [{ station: 10, left: 2, right: 2 }, { station: 10, left: 2, right: 2 }] })).not.toBeNull();
    expect(validateSuperelevation({ pivot: "axis", points: [{ station: 0, left: Number.NaN, right: 2 }] })).not.toBeNull();
    expect(validateSuperelevation({ pivot: "axis", points: [{ station: 0, left: 120, right: 2 }] })).not.toBeNull();
    expect(validateSuperelevation({ pivot: "topo" as never, points: [] })).not.toBeNull();
    expect(validateWidening([{ station: 0, left: 0, right: 0.6 }])).toBeNull();
    expect(validateWidening([{ station: 0, left: -1, right: 0 }])).not.toBeNull();
  });

  it("acerta o eixo conforme o eixo de giro", () => {
    const settings = (pivot: "axis" | "left" | "right"): SuperelevationSettings => ({ pivot, points: [{ station: 0, left: -8, right: 8 }, { station: 10, left: -8, right: 8 }] });
    const widening = [{ station: 0, left: 0, right: 1 }, { station: 10, left: 0, right: 1 }];

    // Eixo no eixo: o greide é a cota do eixo.
    expect(stationSection(base, settings("axis"), undefined, 5).lift).toBe(0);
    // Greide na borda direita (cai 8 % em 3,5 m): o eixo fica 0,28 m acima dela.
    expect(stationSection(base, settings("right"), undefined, 5).lift).toBeCloseTo(0.28, 12);
    // Greide na borda esquerda (sobe 8 %): o eixo fica 0,28 m abaixo.
    expect(stationSection(base, settings("left"), undefined, 5).lift).toBeCloseTo(-0.28, 12);
    // A superlargura entra na conta do lado da borda de giro.
    const widened = stationSection(base, settings("right"), widening, 5);
    expect(widened.rightWidth).toBeCloseTo(4.5, 12);
    expect(widened.lift).toBeCloseTo(0.36, 12);
    expect(widened.rightWidening).toBe(1);
  });
});

describe("rampas de superelevação", () => {
  it("monta a entrada com o lado externo plano a uma rampa da superelevação plena", () => {
    // Curva à direita (lado interno = direita), e = 8 %, rampa de 40 m, abaulamento 2 %.
    const built = ramp({ fullStart: 300, fullEnd: 400, runoffIn: 40, runoffOut: 40, e: 8, side: 1 });

    // Trecho em tangente: 40 × 2 / 8 = 10 m.
    expect(built.entry.map((point) => point.station)).toEqual([250, 270, 300]);
    expect(built.entry.map((point) => [point.left, point.right])).toEqual([[2, 2], [-2, 2], [-8, 8]]);

    const table: SuperelevationSettings = { pivot: "axis", points: [...built.entry, ...built.exit] };

    // O lado externo (esquerdo) passa por zero a uma rampa da superelevação plena.
    expect(superelevationAt(table, 260, 2).left).toBeCloseTo(0, 12);
    expect(superelevationAt(table, 260, 2).right).toBeCloseTo(2, 12);
    // Depois de a pista virar plano, os dois lados giram com a mesma taxa (e / rampa).
    expect(superelevationAt(table, 285, 2).left).toBeCloseTo(-5, 12);
    expect(superelevationAt(table, 285, 2).right).toBeCloseTo(5, 12);
    const rate = (a: number, b: number): number => (superelevationAt(table, b, 2).right - superelevationAt(table, a, 2).right) / (b - a);
    expect(rate(275, 295)).toBeCloseTo(8 / 40, 12);
    expect(superelevationAt(table, 350, 2)).toEqual({ left: -8, right: 8 });
  });

  it("a saída é a imagem da entrada e curva à esquerda troca os lados", () => {
    const right = ramp({ fullStart: 300, fullEnd: 400, runoffIn: 40, runoffOut: 60, e: 6, side: 1 });
    const left = ramp({ fullStart: 300, fullEnd: 400, runoffIn: 40, runoffOut: 60, e: 6, side: -1 });

    expect(right.exit.map((point) => point.station)).toEqual([400, 400 + 60 - 20, 400 + 60 + 20]);
    expect(right.exit[2]).toMatchObject({ left: 2, right: 2 });
    left.entry.forEach((point, index) => {
      expect(point.left).toBe(right.entry[index]!.right);
      expect(point.right).toBe(right.entry[index]!.left);
    });
  });

  it("recusa superelevação menor que o abaulamento e rampa sem comprimento", () => {
    expect("error" in superelevationRamp({ fullStart: 0, fullEnd: 10, runoffIn: 10, runoffOut: 10, e: 1, side: 1 }, 2)).toBe(true);
    expect("error" in superelevationRamp({ fullStart: 0, fullEnd: 10, runoffIn: 0, runoffOut: 10, e: 6, side: 1 }, 2)).toBe(true);
    expect("error" in superelevationRamp({ fullStart: 20, fullEnd: 10, runoffIn: 10, runoffOut: 10, e: 6, side: 1 }, 2)).toBe(true);
  });

  it("junta curvas separadas, encostadas e sobrepostas", () => {
    const a = ramp({ fullStart: 300, fullEnd: 400, runoffIn: 40, runoffOut: 40, e: 8, side: 1 });
    const far = ramp({ fullStart: 700, fullEnd: 800, runoffIn: 40, runoffOut: 40, e: 8, side: -1 });
    const separated = mergeSuperelevationRamps([a, far]);

    expect(separated.overlaps).toBe(0);
    expect(separated.points).toHaveLength(12);
    expect(validateSuperelevation({ pivot: "axis", points: separated.points })).toBeNull();

    // Curva seguinte começando exatamente onde a anterior volta ao abaulamento: a estaca em comum não repete.
    const touching = ramp({ fullStart: 490 + 50, fullEnd: 600, runoffIn: 40, runoffOut: 40, e: 8, side: -1 });
    expect(a.exit[2]!.station).toBe(450);
    const joined = mergeSuperelevationRamps([a, touching]);
    expect(joined.overlaps).toBe(0);
    expect(validateSuperelevation({ pivot: "axis", points: joined.points })).toBeNull();
    expect(joined.points.filter((point) => point.station === 450)).toHaveLength(1);

    // Curvas reversas tão próximas que as rampas se sobrepõem: giram direto de uma plena à outra.
    const near = ramp({ fullStart: 440, fullEnd: 520, runoffIn: 40, runoffOut: 40, e: 8, side: -1 });
    const overlapped = mergeSuperelevationRamps([a, near]);
    expect(overlapped.overlaps).toBe(1);
    expect(validateSuperelevation({ pivot: "axis", points: overlapped.points })).toBeNull();
    expect(superelevationAt({ pivot: "axis", points: overlapped.points }, 400, 2)).toEqual({ left: -8, right: 8 });
    expect(superelevationAt({ pivot: "axis", points: overlapped.points }, 420, 2)).toEqual({ left: 0, right: 0 });
    expect(superelevationAt({ pivot: "axis", points: overlapped.points }, 440, 2)).toEqual({ left: 8, right: -8 });
  });
});

describe("superlargura", () => {
  it("monta 0 → valor → valor → 0 no lado interno ou nos dois", () => {
    const inner = wideningRamp({ start: 100, fullStart: 140, fullEnd: 200, end: 240, value: 0.8, sides: "inner", side: 1 });
    const both = wideningRamp({ start: 100, fullStart: 140, fullEnd: 200, end: 240, value: 0.8, sides: "both", side: -1 });
    if ("error" in inner || "error" in both) throw new Error("rampa não montada");

    expect(inner.map((point) => [point.station, point.left, point.right])).toEqual([[100, 0, 0], [140, 0, 0.8], [200, 0, 0.8], [240, 0, 0]]);
    expect(both.map((point) => point.left)).toEqual([0, 0.8, 0.8, 0]);
    expect(both.map((point) => point.right)).toEqual([0, 0.8, 0.8, 0]);
    expect(wideningAt(inner, 120).right).toBeCloseTo(0.4, 12);
    expect("error" in wideningRamp({ start: 100, fullStart: 90, fullEnd: 200, end: 240, value: 1, sides: "inner", side: 1 })).toBe(true);
  });

  it("junta tabelas e mantém o maior acréscimo quando se sobrepõem", () => {
    const first = wideningRamp({ start: 0, fullStart: 20, fullEnd: 40, end: 60, value: 1, sides: "inner", side: 1 }) as ReturnType<typeof wideningRamp> & ReadonlyArray<never>;
    const second = wideningRamp({ start: 60, fullStart: 80, fullEnd: 100, end: 120, value: 0.5, sides: "inner", side: -1 }) as typeof first;
    const joined = mergeWidening([first, second]);

    expect(joined.overlaps).toBe(0);
    expect(validateWidening(joined.points)).toBeNull();
    expect(joined.points.map((point) => point.station)).toEqual([0, 20, 40, 60, 80, 100, 120]);

    const clash = mergeWidening([first, wideningRamp({ start: 50, fullStart: 70, fullEnd: 90, end: 110, value: 0.5, sides: "inner", side: -1 }) as typeof first]);
    expect(clash.overlaps).toBeGreaterThan(0);
  });

  it("fórmula de Voshell", () => {
    expect(voshellWidening(100, 2, 6.1, 60)).toBeCloseTo(2 * (100 - Math.sqrt(100 ** 2 - 6.1 ** 2)) + 60 / (10 * Math.sqrt(100)), 9);
    expect(voshellWidening(100, 2, 6.1, 60)).toBeCloseTo(0.972, 2);
    // Em raios grandes a superlargura some; raio menor que o veículo não tem solução.
    expect(voshellWidening(5000, 2, 6.1, 80)).toBeLessThan(0.13);
    expect(voshellWidening(5, 2, 6.1, 60)).toBe(0);
  });
});

describe("seção transversal com superelevação", () => {
  const template: SectionTemplate = { leftWidth: 3.5, rightWidth: 3.5, crossSlope: 2, cutSlope: 1.5, fillSlope: 1.5, benchHeight: 0, benchWidth: 0 };
  const flat: SectionPoint[] = [{ offset: -30, z: 100 }, { offset: 30, z: 100 }];

  it("sem forma própria mantém a seção-tipo", () => {
    const plain = designCrossSection(flat, 100, template);
    const same = designCrossSection(flat, 100, template, { leftWidth: 3.5, rightWidth: 3.5, leftFall: 0.02, rightFall: 0.02 });

    expect(same.points).toEqual(plain.points);
  });

  it("aplica as inclinações e as larguras de cada lado", () => {
    // Pista a 8 % para a direita (lado esquerdo sobe) e 0,8 m a mais no lado interno (direito).
    const banked = designCrossSection(flat, 100, template, { leftWidth: 3.5, rightWidth: 4.3, leftFall: -0.08, rightFall: 0.08 });
    const left = banked.points.find((point) => Math.abs(point.offset + 3.5) < 1e-9)!;
    const right = banked.points.find((point) => Math.abs(point.offset - 4.3) < 1e-9)!;

    expect(left.z).toBeCloseTo(100 + 0.08 * 3.5, 12);
    expect(right.z).toBeCloseTo(100 - 0.08 * 4.3, 12);
    // A borda esquerda sobe acima do terreno (aterro) e a direita desce abaixo dele (corte).
    expect(banked.leftKind).toBe("fill");
    expect(banked.rightKind).toBe("cut");
  });
});
