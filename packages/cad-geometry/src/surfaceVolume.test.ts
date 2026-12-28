import { describe, expect, it } from "vitest";
import { buildTin, filterTin, type SurveyVertex } from "./tin";
import { pointsExtent, surfaceDifferenceVertices, surfaceVolume, triangulatePolygon } from "./surfaceVolume";

const surfaceOf = (vertices: SurveyVertex[]) => filterTin(buildTin(vertices));
const grid = (size: number, height: (x: number, y: number) => number, step = size / 2, origin = 0): SurveyVertex[] => {
  const vertices: SurveyVertex[] = [];

  for (let x = 0; x <= size + 1e-9; x += step) {
    for (let y = 0; y <= size + 1e-9; y += step) vertices.push({ x: origin + x, y: origin + y, z: height(origin + x, origin + y) });
  }

  return vertices;
};

describe("volume entre superfícies", () => {
  it("um plano inclinado sobre outro plano: integral exata da diferença", () => {
    const base = surfaceOf(grid(10, () => 0));
    const compare = surfaceOf(grid(10, (x) => 0.1 * x));
    const result = surfaceVolume(base, compare);

    // ∫ 0,1 x dx dy em 10 × 10 = 50.
    expect(result.fill).toBeCloseTo(50, 6);
    expect(result.cut).toBeCloseTo(0, 6);
    expect(result.net).toBeCloseTo(50, 6);
    expect(result.area).toBeCloseTo(100, 6);
    expect(result.maxFill).toBeCloseTo(1, 9);
  });

  it("onde a superfície comparada cruza a base, separa corte e aterro", () => {
    const base = surfaceOf(grid(10, () => 0));
    const compare = surfaceOf(grid(10, (x) => 0.1 * (x - 5)));
    const result = surfaceVolume(base, compare);

    // ∫ 0,1 (x − 5) em x de 5 a 10 = 1,25 por metro de Y; vezes 10 m.
    expect(result.fill).toBeCloseTo(12.5, 6);
    expect(result.cut).toBeCloseTo(12.5, 6);
    expect(result.net).toBeCloseTo(0, 6);
    expect(result.cutArea).toBeCloseTo(50, 6);
    expect(result.fillArea).toBeCloseTo(50, 6);
  });

  it("a malha das duas superfícies pode ser diferente", () => {
    const base = surfaceOf(grid(10, (x, y) => 0.02 * x + 0.01 * y, 2.5));
    const compare = surfaceOf(grid(10, (x, y) => 0.02 * x + 0.01 * y + 0.5, 3.3333333333333335));
    const result = surfaceVolume(base, compare);

    expect(result.fill).toBeCloseTo(50, 6);
    expect(result.cut).toBeCloseTo(0, 6);
  });

  it("só conta onde as duas superfícies existem", () => {
    const base = surfaceOf(grid(10, () => 0));
    const compare = surfaceOf(grid(10, () => 1, 5, 5));
    const result = surfaceVolume(base, compare);

    // Sobreposição de 5 × 5 com 1 m de altura.
    expect(result.area).toBeCloseTo(25, 6);
    expect(result.fill).toBeCloseTo(25, 6);
  });

  it("a região limita o cálculo (também côncava) e a escala converte as unidades", () => {
    const base = surfaceOf(grid(10, () => 0));
    const compare = surfaceOf(grid(10, () => 2));
    const square = surfaceVolume(base, compare, { region: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }] });
    const lShape = surfaceVolume(base, compare, { region: [{ x: 0, y: 0 }, { x: 6, y: 0 }, { x: 6, y: 3 }, { x: 3, y: 3 }, { x: 3, y: 6 }, { x: 0, y: 6 }] });
    const scaled = surfaceVolume(base, compare, { areaScale: 0.0001 });

    expect(square.fill).toBeCloseTo(32, 6);
    expect(lShape.area).toBeCloseTo(27, 6);
    expect(lShape.fill).toBeCloseTo(54, 6);
    expect(scaled.fill).toBeCloseTo(200 * 0.0001, 9);
  });

  it("superfícies iguais não têm volume", () => {
    const base = surfaceOf(grid(10, (x, y) => Math.sin(x) + y * 0.1, 1));
    const result = surfaceVolume(base, base);

    expect(result.cut).toBeCloseTo(0, 6);
    expect(result.fill).toBeCloseTo(0, 6);
  });

  it("devolve os vértices da diferença para desenhar as curvas de espessura", () => {
    const base = surfaceOf(grid(10, () => 0));
    const compare = surfaceOf(grid(10, () => 2));
    const vertices = surfaceDifferenceVertices(base, compare);

    expect(vertices.length).toBeGreaterThan(8);
    expect(vertices.every((vertex) => Math.abs(vertex.z - 2) < 1e-9)).toBe(true);
  });

  it("triangula um polígono côncavo sem perder área", () => {
    const polygon = [{ x: 0, y: 0 }, { x: 6, y: 0 }, { x: 6, y: 3 }, { x: 3, y: 3 }, { x: 3, y: 6 }, { x: 0, y: 6 }];
    const area = triangulatePolygon(polygon).reduce((sum, [a, b, c]) => sum + Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)) / 2, 0);

    expect(area).toBeCloseTo(27, 9);
  });
});

describe("caixa dos pontos", () => {
  it("mede listas muito grandes sem estourar a pilha", () => {
    const points = Array.from({ length: 400_000 }, (_, i) => ({ x: i, y: -(i + 1) }));

    expect(pointsExtent(points)).toEqual({ minX: 0, maxX: 399_999, minY: -400_000, maxY: -1 });
    expect(pointsExtent([])).toEqual({ minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity });
  });
});
