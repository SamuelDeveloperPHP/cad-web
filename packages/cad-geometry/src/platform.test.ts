import { describe, expect, it } from "vitest";
import {
  benchDistances,
  gradePlatform,
  isSimplePolygon,
  nearestOnOutline,
  normalizeOutline,
  outlineLength,
  planeFromPoints,
  platformElevation,
  platformSlopeTicks,
  slopeGain,
  type PlatformGradingInput,
  type PlatformPlane
} from "./platform";
import { surfaceVolume } from "./surfaceVolume";
import { buildTin, createSurfaceLocator, filterTin } from "./tin";

// Terreno de teste: plano z = base + gx·x + gy·y sobre um retângulo grande (duas triângulos bastam).
function terrainSurface(base: number, gx = 0, gy = 0, half = 300) {
  const corners = [[-half, -half], [half, -half], [half, half], [-half, half]].map(([x, y]) => ({ x: x!, y: y!, z: base + gx * x! + gy * y! }));

  return filterTin(buildTin(corners));
}

const rectangle = (width: number, height: number, x = 0, y = 0) => [
  { x, y },
  { x: x + width, y },
  { x: x + width, y: y + height },
  { x, y: y + height }
];

const flatPlane = (elevation: number, reference = { x: 0, y: 0 }): PlatformPlane => ({ reference, elevation, gradientX: 0, gradientY: 0 });

function grade(overrides: Partial<PlatformGradingInput> & { terrain: PlatformGradingInput["terrain"] }): ReturnType<typeof gradePlatform> {
  return gradePlatform({
    outline: rectangle(40, 30),
    plane: flatPlane(0),
    cut: { ratio: 1.5 },
    fill: { ratio: 2 },
    unitsPerMeter: 1,
    resolution: 0.25,
    maxReach: 100,
    ...overrides
  });
}

describe("slopeGain e bermas", () => {
  it("sem berma a altura é a distância dividida pela razão", () => {
    expect(slopeGain({ ratio: 2 }, 6)).toBeCloseTo(3, 12);
    expect(slopeGain({ ratio: 2 }, 0)).toBe(0);
    expect(slopeGain({ ratio: 2 }, -1)).toBe(0);
  });

  it("com berma há patamares horizontais entre trechos inclinados", () => {
    const slope = { ratio: 2, bench: { every: 2, width: 1 } };

    expect(slopeGain(slope, 4)).toBeCloseTo(2, 12);
    expect(slopeGain(slope, 4.5)).toBeCloseTo(2, 12);
    expect(slopeGain(slope, 5)).toBeCloseTo(2, 12);
    expect(slopeGain(slope, 7)).toBeCloseTo(3, 12);
    expect(slopeGain(slope, 10)).toBeCloseTo(4, 12);
    expect(slopeGain(slope, 14)).toBeCloseTo(6, 12);
    expect(benchDistances(slope, 12)).toEqual([4, 5, 9, 10]);
    expect(benchDistances({ ratio: 2 }, 50)).toEqual([]);
  });
});

describe("contorno e plano", () => {
  it("normaliza o contorno e reconhece polígonos simples", () => {
    expect(normalizeOutline([...rectangle(2, 2), { x: 0, y: 0 }])).toHaveLength(4);
    expect(isSimplePolygon(rectangle(2, 2))).toBe(true);
    expect(isSimplePolygon([{ x: 0, y: 0 }, { x: 2, y: 2 }, { x: 2, y: 0 }, { x: 0, y: 2 }])).toBe(false);
    expect(isSimplePolygon([{ x: 0, y: 0 }, { x: 1, y: 1 }])).toBe(false);
    expect(outlineLength(rectangle(40, 30))).toBeCloseTo(140, 12);
  });

  it("acha o ponto mais próximo do contorno e a cota do plano inclinado", () => {
    const nearest = nearestOnOutline(rectangle(10, 10), { x: 13, y: 14 });

    expect(nearest.point).toEqual({ x: 10, y: 10 });
    expect(nearest.distance).toBeCloseTo(5, 12);

    const plane = planeFromPoints({ x: 0, y: 0, z: 10 }, { x: 10, y: 0, z: 11 }, { x: 0, y: 10, z: 10.5 }, 1)!;

    expect(platformElevation(plane, { x: 10, y: 10 }, 1)).toBeCloseTo(11.5, 12);
    expect(planeFromPoints({ x: 0, y: 0, z: 1 }, { x: 1, y: 1, z: 2 }, { x: 2, y: 2, z: 3 }, 1)).toBeNull();
    // Em milímetros (1000 unidades por metro) a mesma inclinação dá a mesma cota.
    const mm = planeFromPoints({ x: 0, y: 0, z: 10 }, { x: 10000, y: 0, z: 11 }, { x: 0, y: 10000, z: 10.5 }, 1000)!;

    expect(platformElevation(mm, { x: 10000, y: 10000 }, 1000)).toBeCloseTo(11.5, 9);
  });
});

describe("plataforma sobre terreno plano (volumes analíticos)", () => {
  const L = 40;
  const W = 30;

  it("aterro: prismas nas bordas e cones nos cantos", () => {
    const terrain = terrainSurface(0);
    const locator = createSurfaceLocator(terrain);
    const h = 3;
    const r = 2;
    const result = grade({ plane: flatPlane(h), terrain: (point) => locator.elevationAt(point) });
    const volume = surfaceVolume(terrain, result.surface);
    // Plataforma + prismas triangulares nos quatro lados + quatro quartos de cone.
    const expected = L * W * h + r * h * h * (L + W) + (Math.PI / 3) * r * r * h ** 3;

    expect(volume.cut).toBeLessThan(0.5);
    expect(volume.fill).toBeCloseTo(expected, -1);
    expect(Math.abs(volume.fill - expected) / expected).toBeLessThan(0.005);
    expect(result.stats.openByReach).toBe(false);
    expect(result.stats.openByBorder).toBe(false);
    expect(result.stats.maxFillHeight).toBeGreaterThan(h - 0.3);
    expect(result.daylight.every((line) => line.kind === "fill")).toBe(true);
  });

  it("corte: mesma conta com a razão do talude de corte", () => {
    const terrain = terrainSurface(0);
    const locator = createSurfaceLocator(terrain);
    const h = 3;
    const r = 1.5;
    const result = grade({ plane: flatPlane(-h), terrain: (point) => locator.elevationAt(point) });
    const volume = surfaceVolume(terrain, result.surface);
    const expected = L * W * h + r * h * h * (L + W) + (Math.PI / 3) * r * r * h ** 3;

    expect(volume.fill).toBeLessThan(0.5);
    expect(Math.abs(volume.cut - expected) / expected).toBeLessThan(0.005);
    expect(result.daylight.every((line) => line.kind === "cut")).toBe(true);
  });

  it("refinar a malha aproxima o valor exato", () => {
    const terrain = terrainSurface(0);
    const locator = createSurfaceLocator(terrain);
    const exact = L * W * 3 + 2 * 9 * (L + W) + (Math.PI / 3) * 4 * 27;
    const error = (resolution: number): number => {
      const result = grade({ plane: flatPlane(3), terrain: (point) => locator.elevationAt(point), resolution });

      return Math.abs(surfaceVolume(terrain, result.surface).fill - exact);
    };

    expect(error(0.25)).toBeLessThan(error(1));
  });

  it("a linha de pé fica à distância h·razão do contorno e na cota do terreno", () => {
    const terrain = terrainSurface(0);
    const locator = createSurfaceLocator(terrain);
    const result = grade({ plane: flatPlane(3), terrain: (point) => locator.elevationAt(point) });
    const outline = rectangle(L, W);
    const distances = result.daylight.flatMap((line) => line.points.map((point) => nearestOnOutline(outline, point).distance));

    expect(distances.length).toBeGreaterThan(50);
    for (const distance of distances) expect(Math.abs(distance - 6)).toBeLessThan(0.3);
  });

  it("um laço fechado só de aterro vira uma única polilinha fechada", () => {
    const terrain = terrainSurface(0);
    const locator = createSurfaceLocator(terrain);
    const result = grade({ plane: flatPlane(3), terrain: (point) => locator.elevationAt(point) });

    expect(result.daylight).toHaveLength(1);
    expect(result.daylight[0]!.closed).toBe(true);
  });
});

describe("terreno inclinado", () => {
  it("corte de um lado e aterro do outro, com a cota certa no pé e na crista", () => {
    // Terreno sobe 10% em x; a plataforma horizontal fica na cota do terreno no meio dela.
    const terrain = terrainSurface(0, 0.1, 0);
    const locator = createSurfaceLocator(terrain);
    const result = grade({ plane: flatPlane(2), terrain: (point) => locator.elevationAt(point), resolution: 0.25 });
    const kinds = new Set(result.daylight.map((line) => line.kind));

    expect(kinds).toEqual(new Set(["cut", "fill"]));
    expect(result.stats.cutNodes).toBeGreaterThan(0);
    expect(result.stats.fillNodes).toBeGreaterThan(0);

    const outline = rectangle(40, 30);
    const final = createSurfaceLocator(result.surface);

    for (const line of result.daylight) {
      for (const point of line.points) {
        const nearest = nearestOnOutline(outline, point);
        const ground = locator.elevationAt(point)!;
        const expected = line.kind === "cut" ? 2 + nearest.distance / 1.5 : 2 - nearest.distance / 2;

        // O ponto da linha está no terreno e na superfície do talude (tolerância de uma célula).
        expect(Math.abs(ground - expected)).toBeLessThan(0.35);
        expect(Math.abs((final.elevationAt(point) ?? ground) - ground)).toBeLessThan(0.35);
      }
    }

    const volume = surfaceVolume(terrain, result.surface);

    expect(volume.cut).toBeGreaterThan(0);
    expect(volume.fill).toBeGreaterThan(0);
  });

  it("plano de projeto inclinado acompanha o gradiente na plataforma", () => {
    const terrain = terrainSurface(0);
    const locator = createSurfaceLocator(terrain);
    const plane: PlatformPlane = { reference: { x: 0, y: 0 }, elevation: 3, gradientX: 0.02, gradientY: 0 };
    const result = grade({ plane, terrain: (point) => locator.elevationAt(point) });
    const final = createSurfaceLocator(result.surface);

    expect(final.elevationAt({ x: 10, y: 15 })).toBeCloseTo(3.2, 6);
    expect(final.elevationAt({ x: 30, y: 15 })).toBeCloseTo(3.6, 6);
  });
});

describe("bermas", () => {
  it("a superfície tem os patamares nas distâncias esperadas e as bordas são desenhadas", () => {
    const terrain = terrainSurface(0);
    const locator = createSurfaceLocator(terrain);
    const result = gradePlatform({
      outline: rectangle(80, 60),
      plane: flatPlane(6),
      cut: { ratio: 1.5 },
      fill: { ratio: 2, bench: { every: 2, width: 1 } },
      terrain: (point) => locator.elevationAt(point),
      unitsPerMeter: 1,
      resolution: 0.25,
      maxReach: 100
    });
    const final = createSurfaceLocator(result.surface);

    // No meio do lado de baixo (y < 0), a distância ao contorno é −y.
    const heightAt = (d: number): number => final.elevationAt({ x: 40, y: -d })!;

    expect(heightAt(2)).toBeCloseTo(5, 1);
    expect(heightAt(4.5)).toBeCloseTo(4, 1);
    expect(heightAt(7)).toBeCloseTo(3, 1);
    expect(heightAt(9.5)).toBeCloseTo(2, 1);
    expect(heightAt(12)).toBeCloseTo(1, 1);
    expect(heightAt(15)).toBeCloseTo(0, 1);
    expect(result.benches.length).toBeGreaterThanOrEqual(4);
    expect(result.benches.every((line) => line.kind === "fill")).toBe(true);

    // O pé do talude está a 14 m do contorno (6 m de altura com bermas) e não a 12 m.
    const toe = result.daylight[0]!.points.map((point) => nearestOnOutline(rectangle(80, 60), point).distance);

    expect(Math.min(...toe)).toBeGreaterThan(13.5);
  });
});

describe("contorno côncavo, alcance e levantamento", () => {
  it("em L, o canto interno recebe o talude da aresta mais próxima", () => {
    const outline = [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 15 }, { x: 15, y: 15 }, { x: 15, y: 40 }, { x: 0, y: 40 }];
    const terrain = terrainSurface(0);
    const locator = createSurfaceLocator(terrain);
    const result = grade({ outline, plane: flatPlane(2), terrain: (point) => locator.elevationAt(point) });
    const final = createSurfaceLocator(result.surface);

    // No vão do L, (17, 17) fica a 2 m das duas arestas do canto interno: cota 2 − 2/2 = 1.
    // (16, 16) fica a 1 m delas: 1,5. (20, 20) fica a 5 m: 2 − 2,5 < 0, então o terreno (0) manda.
    expect(final.elevationAt({ x: 17, y: 17 })).toBeCloseTo(1, 1);
    expect(final.elevationAt({ x: 16, y: 16 })).toBeCloseTo(1.5, 1);
    expect(final.elevationAt({ x: 20, y: 20 })).toBeCloseTo(0, 1);
    expect(isSimplePolygon(outline)).toBe(true);
  });

  it("avisa quando o talude passa do alcance", () => {
    const terrain = terrainSurface(0);
    const locator = createSurfaceLocator(terrain);
    const result = grade({ plane: flatPlane(10), terrain: (point) => locator.elevationAt(point), maxReach: 8 });

    expect(result.stats.openByReach).toBe(true);
  });

  it("avisa quando o levantamento termina antes do talude", () => {
    const terrain = terrainSurface(0, 0, 0, 25);
    const locator = createSurfaceLocator(terrain);
    const result = grade({ outline: rectangle(20, 20, -10, -10), plane: flatPlane(8), terrain: (point) => locator.elevationAt(point), terrainBounds: { minX: -25, minY: -25, maxX: 25, maxY: 25 } });

    expect(result.stats.openByTerrain || result.stats.openByBorder).toBe(true);
  });

  it("limita a malha quando o teto de nós seria passado e informa a resolução usada", () => {
    const terrain = terrainSurface(0);
    const locator = createSurfaceLocator(terrain);
    const result = grade({ plane: flatPlane(3), terrain: (point) => locator.elevationAt(point), resolution: 0.1, maxNodes: 20_000 });

    expect(result.stats.resolution).toBeGreaterThan(0.1);
    expect(result.stats.nodes).toBeLessThanOrEqual(20_000);
  });

  it("recusa parâmetros inválidos", () => {
    const terrain = () => 0;

    expect(() => gradePlatform({ outline: rectangle(1, 1).slice(0, 2), plane: flatPlane(0), cut: { ratio: 1 }, fill: { ratio: 1 }, terrain, unitsPerMeter: 1, resolution: 1, maxReach: 5 })).toThrow(/3 ou mais/);
    expect(() => gradePlatform({ outline: rectangle(4, 4), plane: flatPlane(0), cut: { ratio: 0 }, fill: { ratio: 1 }, terrain, unitsPerMeter: 1, resolution: 1, maxReach: 5 })).toThrow(/razão/);
    expect(() => gradePlatform({ outline: rectangle(4, 4), plane: flatPlane(0), cut: { ratio: 1 }, fill: { ratio: 1 }, terrain, unitsPerMeter: 1, resolution: 0, maxReach: 5 })).toThrow(/resolução/);
  });
});

describe("unidade do desenho em milímetros", () => {
  it("dá o mesmo volume que o desenho em metros", () => {
    const meters = terrainSurface(0);
    const metersLocator = createSurfaceLocator(meters);
    const a = grade({ plane: flatPlane(3), terrain: (point) => metersLocator.elevationAt(point), resolution: 0.5 });
    const scaled = filterTin(buildTin([[-300, -300], [300, -300], [300, 300], [-300, 300]].map(([x, y]) => ({ x: x! * 1000, y: y! * 1000, z: 0 }))));
    const scaledLocator = createSurfaceLocator(scaled);
    const b = gradePlatform({
      outline: rectangle(40, 30).map((point) => ({ x: point.x * 1000, y: point.y * 1000 })),
      plane: flatPlane(3),
      cut: { ratio: 1.5 },
      fill: { ratio: 2 },
      terrain: (point) => scaledLocator.elevationAt(point),
      unitsPerMeter: 1000,
      resolution: 0.5,
      maxReach: 100
    });
    const va = surfaceVolume(meters, a.surface).fill;
    const vb = surfaceVolume(scaled, b.surface, { areaScale: 1e-6 }).fill;

    expect(Math.abs(va - vb) / va).toBeLessThan(1e-6);
  });
});

describe("traços de talude", () => {
  it("saem da linha de pé em direção ao contorno, alternando inteiro e meio traço", () => {
    const terrain = terrainSurface(0);
    const locator = createSurfaceLocator(terrain);
    const result = grade({ plane: flatPlane(3), terrain: (point) => locator.elevationAt(point) });
    const ticks = platformSlopeTicks(result.daylight, rectangle(40, 30), 2);

    expect(ticks.length).toBeGreaterThan(40);

    const lengths = ticks.map((tick) => Math.hypot(tick.to.x - tick.from.x, tick.to.y - tick.from.y));

    expect(lengths[0]! / lengths[1]!).toBeGreaterThan(1.6);
    expect(lengths[0]! / lengths[1]!).toBeLessThan(2.4);
    expect(platformSlopeTicks(result.daylight, rectangle(40, 30), 0)).toEqual([]);
  });
});
