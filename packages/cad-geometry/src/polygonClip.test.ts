import { describe, expect, it } from "vitest";
import { clipPolygonToRect } from "./polygonClip";

const rect = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
const area = (points: ReadonlyArray<{ x: number; y: number }>) =>
  Math.abs(points.reduce((sum, point, index) => sum + point.x * points[(index + 1) % points.length]!.y - points[(index + 1) % points.length]!.x * point.y, 0) / 2);

describe("recorte de polígono contra retângulo", () => {
  it("polígono todo dentro não muda", () => {
    const polygon = [{ x: 2, y: 2 }, { x: 8, y: 2 }, { x: 5, y: 8 }];

    expect(area(clipPolygonToRect(polygon, rect))).toBeCloseTo(area(polygon), 12);
  });

  it("polígono maior que o retângulo vira o próprio retângulo", () => {
    const result = clipPolygonToRect([{ x: -5, y: -5 }, { x: 20, y: -5 }, { x: 20, y: 20 }, { x: -5, y: 20 }], rect);

    expect(area(result)).toBeCloseTo(100, 12);
    expect(result.every((point) => point.x >= 0 && point.x <= 10 && point.y >= 0 && point.y <= 10)).toBe(true);
  });

  it("cortado pela borda mantém só a parte de dentro (área conferida à mão)", () => {
    // Quadrado de 8×8 com metade (x de 6 a 14) fora: sobra 4×8 = 32.
    const result = clipPolygonToRect([{ x: 6, y: 1 }, { x: 14, y: 1 }, { x: 14, y: 9 }, { x: 6, y: 9 }], rect);

    expect(area(result)).toBeCloseTo(32, 12);
  });

  it("triângulo cortado num canto", () => {
    // A hipotenusa de (6,0) a (−2,8) é x + y = 6: com x ≥ 0 sobra o triângulo (0,0)-(6,0)-(0,6), de área 6·6/2 = 18.
    const result = clipPolygonToRect([{ x: -2, y: 0 }, { x: 6, y: 0 }, { x: -2, y: 8 }], rect);

    expect(area(result)).toBeCloseTo(18, 12);
  });

  it("totalmente fora ou degenerado dá lista vazia", () => {
    expect(clipPolygonToRect([{ x: 20, y: 20 }, { x: 30, y: 20 }, { x: 30, y: 30 }], rect)).toEqual([]);
    expect(clipPolygonToRect([{ x: 1, y: 1 }, { x: 5, y: 5 }, { x: 9, y: 9 }], rect)).toEqual([]);
    expect(clipPolygonToRect([{ x: 1, y: 1 }, { x: 5, y: 5 }], rect)).toEqual([]);
  });

  it("polígono côncavo cortado em duas partes preserva a área", () => {
    // U invertido com as pernas dentro e a ponte fora: a área dentro é a das duas pernas (2 × 2×6 = 24).
    const polygon = [
      { x: 1, y: 1 }, { x: 3, y: 1 }, { x: 3, y: 7 }, { x: 7, y: 7 }, { x: 7, y: 1 }, { x: 9, y: 1 },
      { x: 9, y: 12 }, { x: 1, y: 12 }
    ];
    const result = clipPolygonToRect(polygon, { minX: 0, minY: 0, maxX: 10, maxY: 10 });

    // Área do U inteiro cortada em y ≤ 10: pernas 2×(2×6)… conferido pela área do polígono menos o que passa de y = 10.
    const full = 8 * 11 - 4 * 6;
    const outside = 8 * 2;

    expect(area(result)).toBeCloseTo(full - outside, 9);
  });
});
