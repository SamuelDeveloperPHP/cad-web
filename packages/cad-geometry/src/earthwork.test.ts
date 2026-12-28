import { describe, expect, it } from "vitest";
import { DEFAULT_EARTHWORK, averageEndAreaVolume, earthworkVolumes, materialBoundariesAt, materialBoundaryValueAt, prismoidalVolume, validateEarthworkSettings, type EarthworkSection } from "./earthwork";

const section = (station: number, cut: number, fill: number, middle?: { cut: number; fill: number }): EarthworkSection => ({ station, areas: { cut, fill }, ...(middle !== undefined ? { middle } : {}) });

describe("volumes de terraplenagem", () => {
  it("a fórmula prismoidal é exata numa pirâmide; a média das áreas a superestima", () => {
    // Base de 100 m² a 30 m do vértice: V = 100 × 30 / 3.
    expect(prismoidalVolume(0, 25, 100, 30)).toBeCloseTo(1000, 9);
    expect(averageEndAreaVolume(0, 100, 30)).toBeCloseTo(1500, 9);
  });

  it("acumula corte, aterro e a ordenada de massa com a homogeneização", () => {
    const result = earthworkVolumes([section(0, 10, 0), section(20, 10, 0), section(40, 0, 20)], { method: "average", homogenization: 1.25, swell: 20 });

    expect(result.rows.map((row) => row.cutTotal)).toEqual([0, 200, 300]);
    expect(result.rows.map((row) => row.fillTotal)).toEqual([0, 0, 200]);
    expect(result.rows.map((row) => row.mass)).toEqual([0, 200, 50]);
    expect(result.totals).toMatchObject({ cut: 300, fill: 200, adjustedFill: 250, balance: 50, waste: 50, borrow: 0 });
    expect(result.totals.looseCut).toBeCloseTo(360, 9);
    expect(result.totals.looseWaste).toBeCloseTo(60, 9);
  });

  it("informa empréstimo quando falta material", () => {
    const result = earthworkVolumes([section(0, 0, 10), section(10, 0, 10)], DEFAULT_EARTHWORK);

    expect(result.totals).toMatchObject({ balance: -100, waste: 0, borrow: 100 });
  });

  it("deixa sem volume o trecho sem seção e conta o comprimento", () => {
    const result = earthworkVolumes([section(0, 10, 0), { station: 20, areas: null }, section(30, 10, 0), section(50, 10, 0)], DEFAULT_EARTHWORK);

    expect(result.missingLength).toBe(30);
    expect(result.totals.cut).toBe(200);
    expect(result.rows.map((row) => row.interval === null)).toEqual([true, true, true, false]);
  });

  it("no prismoidal usa a seção do meio e, sem ela, a média das áreas", () => {
    const result = earthworkVolumes([section(0, 0, 0), section(30, 100, 0, { cut: 25, fill: 0 }), section(60, 100, 0)], { ...DEFAULT_EARTHWORK, method: "prismoidal" });

    expect(result.rows[1]!.interval).toMatchObject({ cut: 1000, method: "prismoidal" });
    expect(result.rows[2]!.interval).toMatchObject({ cut: 3000, method: "average" });
    expect(result.fallbacks).toBe(1);
  });

  it("recusa parâmetros impossíveis", () => {
    expect(validateEarthworkSettings(DEFAULT_EARTHWORK)).toBeNull();
    expect(validateEarthworkSettings({ ...DEFAULT_EARTHWORK, homogenization: 0 })).not.toBeNull();
    expect(validateEarthworkSettings({ ...DEFAULT_EARTHWORK, swell: -1 })).not.toBeNull();
  });
});

describe("correção de curvatura (Pappus)", () => {
  const withMoments = (station: number, cut: number, centroid: number, curve?: { radius: number; centerSide: -1 | 1 }): EarthworkSection => ({
    station,
    areas: { cut, fill: 0, cutMoment: cut * centroid, fillMoment: 0 },
    ...(curve !== undefined ? { curve } : {})
  });

  it("o centroide do lado do centro encurta o caminho; do lado de fora, alonga", () => {
    const settings = { ...DEFAULT_EARTHWORK, curvature: true };
    const inside = earthworkVolumes([withMoments(0, 10, 3), withMoments(20, 10, 3, { radius: 30, centerSide: 1 })], settings);
    const outside = earthworkVolumes([withMoments(0, 10, 3), withMoments(20, 10, 3, { radius: 30, centerSide: -1 })], settings);

    // 20 × 10 × (1 − 3/30) e 20 × 10 × (1 + 3/30).
    expect(inside.totals.cut).toBeCloseTo(180, 9);
    expect(outside.totals.cut).toBeCloseTo(220, 9);
    expect(inside.totals.curvatureCut).toBeCloseTo(-20, 9);
    expect(inside.rows[1]!.interval!.curvature).toEqual({ cut: expect.closeTo(-20, 9), fill: 0 });
  });

  it("sem a opção, em reta ou com o centroide no eixo o volume não muda", () => {
    const curve = { radius: 30, centerSide: 1 as const };

    expect(earthworkVolumes([withMoments(0, 10, 3), withMoments(20, 10, 3, curve)], DEFAULT_EARTHWORK).totals.cut).toBeCloseTo(200, 9);
    expect(earthworkVolumes([withMoments(0, 10, 3), withMoments(20, 10, 3)], { ...DEFAULT_EARTHWORK, curvature: true }).totals.cut).toBeCloseTo(200, 9);
    expect(earthworkVolumes([withMoments(0, 10, 0), withMoments(20, 10, 0, curve)], { ...DEFAULT_EARTHWORK, curvature: true }).totals.cut).toBeCloseTo(200, 9);
  });

  it("sem os momentos o trecho em curva fica sem correção e é contado", () => {
    const result = earthworkVolumes([section(0, 10, 0), { ...section(20, 10, 0), curve: { radius: 30, centerSide: 1 } }], { ...DEFAULT_EARTHWORK, curvature: true });

    expect(result.totals.cut).toBeCloseTo(200, 9);
    expect(result.curvatureSkipped).toBe(1);
  });

  it("vale também para o prismoidal e para o aterro", () => {
    const sections: EarthworkSection[] = [
      { station: 0, areas: { cut: 0, fill: 10, cutMoment: 0, fillMoment: 20 } },
      { station: 30, areas: { cut: 0, fill: 10, cutMoment: 0, fillMoment: 20 }, middle: { cut: 0, fill: 10, cutMoment: 0, fillMoment: 20 }, curve: { radius: 20, centerSide: 1 } }
    ];
    const result = earthworkVolumes(sections, { ...DEFAULT_EARTHWORK, method: "prismoidal", curvature: true });

    // centroide a 2 m do eixo, raio 20: fator 0,9 sobre 30 × 10.
    expect(result.totals.fill).toBeCloseTo(270, 9);
  });
});

describe("categorias de material", () => {
  const materials = [
    { id: "solo", name: "Solo", reusable: true, swell: 20 },
    { id: "rocha", name: "Rocha", reusable: false, swell: 40, boundary: { kind: "depth" as const, points: [{ station: 0, value: 2 }] } }
  ];
  const layered = (station: number, soil: number, rock: number, fill: number): EarthworkSection => ({
    station,
    areas: { cut: soil + rock, fill, materials: [{ area: soil, moment: 0 }, { area: rock, moment: 0 }] }
  });

  it("separa o volume por camada, tira da massa o que não vira aterro e manda para o bota-fora", () => {
    const result = earthworkVolumes([layered(0, 6, 4, 5), layered(20, 6, 4, 5)], { method: "average", homogenization: 1.25, swell: 10, materials });

    expect(result.rows[1]!.interval!.materials).toEqual([120, 80]);
    expect(result.totals.materials.map((m) => [m.id, m.cut, m.loose])).toEqual([["solo", 120, 144], ["rocha", 80, 112]]);
    expect(result.totals).toMatchObject({ cut: 200, fill: 100, adjustedFill: 125, unusable: 80, balance: -5, borrow: 5 });
    expect(result.totals.waste).toBeCloseTo(80, 9);
    expect(result.totals.looseCut).toBeCloseTo(256, 9);
    expect(result.totals.looseUnusable).toBeCloseTo(112, 9);
    // A curva de massa só conta o solo aproveitável.
    expect(result.rows[1]!.mass).toBeCloseTo(120 - 125, 9);
  });

  it("cada camada pode ter a sua homogeneização", () => {
    const rockFill = [{ id: "solo", name: "Solo", reusable: true, homogenization: 1.25 }, { id: "rocha", name: "Rocha", reusable: true, homogenization: 1.5, boundary: { kind: "depth" as const, points: [{ station: 0, value: 2 }] } }];
    const result = earthworkVolumes([layered(0, 6, 4, 0), layered(20, 6, 4, 0)], { method: "average", homogenization: 1.25, swell: 0, materials: rockFill });

    // Rocha: 80 m³ de corte rendem 80 × 1,25/1,5 de aterro (no equivalente do fator geral).
    expect(result.rows[1]!.mass).toBeCloseTo(120 + 80 * (1.25 / 1.5), 9);
    expect(result.totals.unusable).toBe(0);
  });

  it("valida as camadas", () => {
    const base = DEFAULT_EARTHWORK;

    expect(validateEarthworkSettings({ ...base, materials })).toBeNull();
    expect(validateEarthworkSettings({ ...base, materials: [materials[0]!, { id: "x", name: "Sem limite", reusable: true }] })).toMatch(/Informe onde começa/);
    expect(validateEarthworkSettings({ ...base, materials: [{ ...materials[0]!, name: " " }] })).toMatch(/nome/);
    expect(validateEarthworkSettings({ ...base, materials: [materials[0]!, { ...materials[1]!, boundary: { kind: "depth", points: [{ station: 0, value: -1 }] } }] })).toMatch(/profundidade/);
  });

  it("o limite da camada é interpolado entre as estacas e mantém o valor das pontas", () => {
    const boundary = { kind: "depth" as const, points: [{ station: 100, value: 4 }, { station: 0, value: 2 }] };

    expect(materialBoundaryValueAt(boundary, -10)).toBe(2);
    expect(materialBoundaryValueAt(boundary, 50)).toBe(3);
    expect(materialBoundaryValueAt(boundary, 500)).toBe(4);
    expect(materialBoundariesAt(materials, 10)).toEqual([{ kind: "depth", value: 2 }]);
  });

  it("calcula a distribuição do transporte quando pedida", () => {
    const sections: EarthworkSection[] = [section(0, 0, 0), section(40, 10, 0), section(80, 0, 10), section(120, 0, 0)];
    const result = earthworkVolumes(sections, { ...DEFAULT_EARTHWORK, haul: { freeHaul: 20, wasteDistance: 0, borrowDistance: 0, maxHaul: 0 } });

    expect(result.haul).not.toBeNull();
    expect(result.haul!.lobes).toHaveLength(1);
    expect(result.haul!.compensated).toBeCloseTo(200, 6);
    expect(result.haul!.lobes[0]!.dmt).toBeGreaterThan(0);
    expect(earthworkVolumes(sections, DEFAULT_EARTHWORK).haul).toBeNull();
  });
});
