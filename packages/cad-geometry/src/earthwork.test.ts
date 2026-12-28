import { describe, expect, it } from "vitest";
import { DEFAULT_EARTHWORK, averageEndAreaVolume, earthworkVolumes, prismoidalVolume, validateEarthworkSettings, type EarthworkSection } from "./earthwork";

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
