import { describe, expect, it } from "vitest";
import { DEFAULT_HAUL, distributeMass, validateHaulSettings, type MassPoint } from "./massHaul";

const curve = (...pairs: Array<[number, number]>): MassPoint[] => pairs.map(([station, mass]) => ({ station, mass }));
const settings = { ...DEFAULT_HAUL, freeHaul: 10 };

describe("distribuição do diagrama de massas", () => {
  it("um corte seguido de aterro vira um lobe: volume = ordenada máxima e DMT = área / volume", () => {
    // Sobe de 0 a 100 em 40 m e volta a 0 em mais 40 m: triângulo de base 80 → DMT = 40.
    const result = distributeMass(curve([0, 0], [40, 100], [80, 0]), settings);

    expect(result.lobes).toHaveLength(1);
    expect(result.lobes[0]).toMatchObject({ from: 0, to: 80, level: 0, direction: "forward", volume: 100, peakStation: 40 });
    expect(result.lobes[0]!.moment).toBeCloseTo(4000, 6);
    expect(result.lobes[0]!.dmt).toBeCloseTo(40, 6);
    expect(result.lobes[0]!.overhaul).toBeCloseTo(100 * 30, 6);
    expect(result.compensated).toBe(100);
    expect(result.wasteVolume).toBeCloseTo(0, 9);
    expect(result.borrowVolume).toBeCloseTo(0, 9);
    expect(result.averageDmt).toBeCloseTo(40, 6);
  });

  it("aterro antes do corte é um lobe para trás", () => {
    const result = distributeMass(curve([0, 0], [20, -50], [60, 0]), settings);

    expect(result.lobes[0]).toMatchObject({ direction: "backward", volume: 50 });
    expect(result.lobes[0]!.dmt).toBeCloseTo(30, 6);
  });

  it("se a curva termina acima, o excedente é bota-fora e o resto é compensado num degrau", () => {
    // 0 → 100 → 20: o corte de 80 m³ acima de 20 compensa; os 20 m³ que sobram vão para o bota-fora.
    const result = distributeMass(curve([0, 0], [50, 100], [100, 20]), { ...settings, wasteDistance: 500 });

    expect(result.lobes).toHaveLength(1);
    expect(result.lobes[0]).toMatchObject({ level: 20, volume: 80 });
    expect(result.lobes[0]!.from).toBeCloseTo(10, 6);
    expect(result.lobes[0]!.to).toBe(100);
    expect(result.wasteVolume).toBeCloseTo(20, 6);
    expect(result.borrowVolume).toBeCloseTo(0, 6);
    expect(result.wasteMoment).toBeCloseTo(20 * 500, 6);
    expect(result.compensated + result.wasteVolume).toBeCloseTo(100, 6);
  });

  it("acha vários degraus quando a curva sobe, desce um pouco e sobe de novo", () => {
    const result = distributeMass(curve([0, 0], [20, 100], [40, 60], [60, 150], [80, 120], [100, 200]), settings);

    expect(result.lobes.map((lobe) => [lobe.level, Math.round(lobe.volume)])).toEqual([
      [60, 40],
      [120, 30]
    ]);
    // Saldo final: 200 = bota-fora + o que não compensa.
    expect(result.wasteVolume - result.borrowVolume).toBeCloseTo(200, 6);
  });

  it("uma curva que desce e termina abaixo usa o empréstimo", () => {
    const result = distributeMass(curve([0, 0], [30, -100], [60, -40]), { ...settings, borrowDistance: 800 });

    expect(result.lobes[0]).toMatchObject({ level: -40, direction: "backward", volume: 60 });
    expect(result.borrowVolume).toBeCloseTo(40, 6);
    expect(result.borrowMoment).toBeCloseTo(40 * 800, 6);
  });

  it("lobes acima da DMT máxima não são compensados: viram bota-fora e empréstimo", () => {
    const result = distributeMass(curve([0, 0], [40, 100], [80, 0]), { ...settings, maxHaul: 30, wasteDistance: 1000, borrowDistance: 2000 });

    expect(result.lobes[0]!.economic).toBe(false);
    expect(result.compensated).toBe(0);
    expect(result.wasteVolume).toBeCloseTo(100, 6);
    expect(result.borrowVolume).toBeCloseTo(100, 6);
    expect(result.totalMoment).toBeCloseTo(100 * 1000 + 100 * 2000, 6);
  });

  it("as linhas definidas à mão valem da estaca informada até a próxima", () => {
    const points = curve([0, 0], [20, 80], [40, 30], [60, 90], [80, 0]);
    const manual = distributeMass(points, { ...settings, levels: [{ from: 0, ordinate: 0 }] });
    const auto = distributeMass(points, settings);

    expect(manual.lobes).toHaveLength(1);
    expect(manual.lobes[0]).toMatchObject({ from: 0, to: 80, volume: 90 });
    expect(auto.lobes[0]).toMatchObject({ level: 0 });
    // Uma linha só na segunda metade, a 30: compensa o morro de 40 a 80 só do trecho em diante.
    const split = distributeMass(points, { ...settings, levels: [{ from: 0, ordinate: 0 }, { from: 40, ordinate: 30 }] });

    expect(split.lobes.map((lobe) => lobe.level)).toEqual([30]);
  });

  it("curva sem variação não gera lobes e valida os parâmetros", () => {
    expect(distributeMass(curve([0, 5], [10, 5], [20, 5]), settings).lobes).toEqual([]);
    expect(distributeMass([], settings).totalMoment).toBe(0);
    expect(validateHaulSettings({ ...DEFAULT_HAUL, freeHaul: -1 })).not.toBeNull();
    expect(validateHaulSettings(DEFAULT_HAUL)).toBeNull();
  });

  it("o material que não pode virar aterro entra no bota-fora", () => {
    const result = distributeMass(curve([0, 0], [40, 100], [80, 0]), { ...settings, wasteDistance: 100 }, 30);

    expect(result.wasteVolume).toBeCloseTo(30, 9);
    expect(result.wasteMoment).toBeCloseTo(3000, 9);
  });
});
