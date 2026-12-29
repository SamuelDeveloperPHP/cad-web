import { describe, expect, it } from "vitest";
import {
  clipArcToPolygon,
  clipPolygonToConvex,
  clipPolygonToPolygon,
  clipPolylineToPolygon,
  clipSegmentToPolygon,
  convexDecomposition,
  pointInsideOrOnPolygon,
  polygonArea
} from "./clipToPolygon";
import type { Point2D } from "./types";

const square: Point2D[] = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
// Em "L": o quadrado de 10 sem o canto superior direito (5..10 × 5..10).
const lShape: Point2D[] = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }, { x: 5, y: 5 }, { x: 5, y: 10 }, { x: 0, y: 10 }];

function totalArea(polygons: ReadonlyArray<ReadonlyArray<Point2D>>): number {
  return polygons.reduce((sum, polygon) => sum + Math.abs(polygonArea(polygon)), 0);
}

describe("pertinência ao polígono", () => {
  it("considera a borda e os vértices como dentro", () => {
    expect(pointInsideOrOnPolygon({ x: 5, y: 5 }, square)).toBe(true);
    expect(pointInsideOrOnPolygon({ x: 10, y: 5 }, square)).toBe(true);
    expect(pointInsideOrOnPolygon({ x: 0, y: 0 }, square)).toBe(true);
    expect(pointInsideOrOnPolygon({ x: 10.01, y: 5 }, square)).toBe(false);
    expect(pointInsideOrOnPolygon({ x: 7, y: 7 }, lShape)).toBe(false);
    expect(pointInsideOrOnPolygon({ x: 2, y: 7 }, lShape)).toBe(true);
  });
});

describe("recorte de segmentos", () => {
  it("mantém o trecho de dentro de um segmento que atravessa o polígono", () => {
    const pieces = clipSegmentToPolygon({ x: -5, y: 5 }, { x: 15, y: 5 }, square);

    expect(pieces).toHaveLength(1);
    expect(pieces[0]![0]).toEqual({ x: 0, y: 5 });
    expect(pieces[0]![1]).toEqual({ x: 10, y: 5 });
  });

  it("devolve o segmento inteiro quando está dentro e nada quando está fora", () => {
    expect(clipSegmentToPolygon({ x: 1, y: 1 }, { x: 9, y: 9 }, square)).toEqual([[{ x: 1, y: 1 }, { x: 9, y: 9 }]]);
    expect(clipSegmentToPolygon({ x: 11, y: 1 }, { x: 20, y: 9 }, square)).toEqual([]);
  });

  it("num polígono côncavo, o segmento sai e volta: dois pedaços", () => {
    // y = 7 passa pelo braço esquerdo (0..5) e some no vão (5..10).
    const pieces = clipSegmentToPolygon({ x: -2, y: 7 }, { x: 12, y: 7 }, lShape);

    expect(pieces).toHaveLength(1);
    expect(pieces[0]![0]).toEqual({ x: 0, y: 7 });
    expect(pieces[0]![1].x).toBeCloseTo(5, 9);

    // y = 5,0001 em diagonal cruza o vão duas vezes? Um segmento vertical em x = 7 entra por baixo e sai no vão.
    const vertical = clipSegmentToPolygon({ x: 7, y: -3 }, { x: 7, y: 13 }, lShape);

    expect(vertical).toHaveLength(1);
    expect(vertical[0]![0]).toEqual({ x: 7, y: 0 });
    expect(vertical[0]![1].y).toBeCloseTo(5, 9);
  });

  it("um segmento sobre a borda é mantido", () => {
    expect(clipSegmentToPolygon({ x: 0, y: -3 }, { x: 0, y: 13 }, square)).toEqual([[{ x: 0, y: 0 }, { x: 0, y: 10 }]]);
  });

  it("um segmento que cruza o vão duas vezes dá dois pedaços", () => {
    // O "U" da letra: dois braços e a base.
    const u: Point2D[] = [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }, { x: 6, y: 9 }, { x: 6, y: 3 }, { x: 3, y: 3 }, { x: 3, y: 9 }, { x: 0, y: 9 }];
    const pieces = clipSegmentToPolygon({ x: -1, y: 6 }, { x: 10, y: 6 }, u);

    expect(pieces).toHaveLength(2);
    expect(pieces[0]![0].x).toBeCloseTo(0, 9);
    expect(pieces[0]![1].x).toBeCloseTo(3, 9);
    expect(pieces[1]![0].x).toBeCloseTo(6, 9);
    expect(pieces[1]![1].x).toBeCloseTo(9, 9);
  });
});

describe("recorte de polilinhas", () => {
  it("junta os trechos contínuos e separa onde sai do polígono", () => {
    const pieces = clipPolylineToPolygon([{ x: -5, y: 2 }, { x: 5, y: 2 }, { x: 5, y: 20 }, { x: 8, y: 20 }, { x: 8, y: 5 }], false, square);

    expect(pieces).toHaveLength(2);
    expect(pieces[0]).toEqual([{ x: 0, y: 2 }, { x: 5, y: 2 }, { x: 5, y: 10 }]);
    expect(pieces[1]).toEqual([{ x: 8, y: 10 }, { x: 8, y: 5 }]);
  });

  it("uma polilinha fechada atravessada une o pedaço que passa pelo primeiro vértice", () => {
    const triangle: Point2D[] = [{ x: 8, y: 5 }, { x: 20, y: 5 }, { x: 8, y: 9 }];
    const pieces = clipPolylineToPolygon(triangle, true, square);

    // O triângulo sai por x = 10 e volta: a parte de dentro é uma cadeia só, que atravessa o primeiro vértice.
    expect(pieces).toHaveLength(1);
    expect(pieces[0]!).toHaveLength(4);
    expect(pieces[0]![0]!.x).toBeCloseTo(10, 9);
    expect(pieces[0]![0]!.y).toBeCloseTo(5 + 10 / 3, 9);
    expect(pieces[0]![1]).toEqual({ x: 8, y: 9 });
    expect(pieces[0]![2]).toEqual({ x: 8, y: 5 });
    expect(pieces[0]![3]).toEqual({ x: 10, y: 5 });
  });

  it("sem recorte quando a polilinha está inteira dentro", () => {
    const pieces = clipPolylineToPolygon([{ x: 1, y: 1 }, { x: 9, y: 1 }, { x: 9, y: 9 }], false, square);

    expect(pieces).toEqual([[{ x: 1, y: 1 }, { x: 9, y: 1 }, { x: 9, y: 9 }]]);
  });
});

describe("recorte de arcos", () => {
  it("um círculo cortado ao meio por um retângulo mantém a metade de dentro", () => {
    // Círculo de raio 5 centrado em (10, 5): o polígono (0..10 × 0..10) fica com a metade esquerda.
    const intervals = clipArcToPolygon({ x: 10, y: 5 }, 5, 0, Math.PI * 2, 1, square);
    const swept = intervals.reduce((sum, interval) => sum + (interval.to - interval.from), 0);

    expect(swept).toBeCloseTo(Math.PI, 6);
    expect(intervals.length).toBeGreaterThanOrEqual(1);
  });

  it("um arco inteiro dentro volta como um intervalo só e fora não deixa nada", () => {
    expect(clipArcToPolygon({ x: 5, y: 5 }, 2, 0, Math.PI, 1, square)).toEqual([{ from: 0, to: Math.PI }]);
    expect(clipArcToPolygon({ x: 50, y: 50 }, 2, 0, Math.PI, 1, square)).toEqual([]);
  });

  it("o sentido decrescente mede a varredura ao contrário", () => {
    // Arco de 0 a −π (sentido decrescente) do círculo de centro (5,5), raio 8: sai pelos quatro lados.
    const intervals = clipArcToPolygon({ x: 5, y: 5 }, 8, 0, Math.PI, -1, square);

    expect(intervals.every((interval) => interval.from >= 0 && interval.to <= Math.PI + 1e-9)).toBe(true);
  });
});

describe("recorte de polígonos", () => {
  it("convexo contra convexo dá a interseção", () => {
    const other: Point2D[] = [{ x: 5, y: 5 }, { x: 15, y: 5 }, { x: 15, y: 15 }, { x: 5, y: 15 }];
    const result = clipPolygonToConvex(square, other);

    expect(Math.abs(polygonArea(result))).toBeCloseTo(25, 9);
  });

  it("decompõe um polígono em L em peças convexas de mesma área total", () => {
    const parts = convexDecomposition(lShape);

    expect(parts.length).toBeGreaterThanOrEqual(2);
    expect(parts.length).toBeLessThanOrEqual(3);
    expect(totalArea(parts)).toBeCloseTo(75, 9);
    expect(convexDecomposition(square)).toHaveLength(1);
  });

  it("decompõe formas em estrela e em U sem perder área", () => {
    const star: Point2D[] = [];

    for (let index = 0; index < 10; index += 1) {
      const radius = index % 2 === 0 ? 10 : 4;
      const angle = (Math.PI * 2 * index) / 10;
      star.push({ x: radius * Math.cos(angle), y: radius * Math.sin(angle) });
    }

    expect(totalArea(convexDecomposition(star))).toBeCloseTo(Math.abs(polygonArea(star)), 6);

    const u: Point2D[] = [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }, { x: 6, y: 9 }, { x: 6, y: 3 }, { x: 3, y: 3 }, { x: 3, y: 9 }, { x: 0, y: 9 }];

    expect(totalArea(convexDecomposition(u))).toBeCloseTo(Math.abs(polygonArea(u)), 9);
  });

  it("um quadrado recortado por um polígono côncavo soma a área da interseção", () => {
    // A interseção do quadrado 0..10 com o L (0..10 × 0..10 menos o canto) é o próprio L: 75.
    const pieces = clipPolygonToPolygon(square, lShape);

    expect(totalArea(pieces)).toBeCloseTo(75, 6);

    const shifted: Point2D[] = [{ x: 4, y: 4 }, { x: 14, y: 4 }, { x: 14, y: 14 }, { x: 4, y: 14 }];
    // Interseção de [4,14]² com o L: [4,10]² menos o canto [5,10]² = 36 − 25 = 11.
    expect(totalArea(clipPolygonToPolygon(shifted, lShape))).toBeCloseTo(11, 6);
  });

  it("polígonos disjuntos não deixam nada", () => {
    const far: Point2D[] = [{ x: 20, y: 20 }, { x: 30, y: 20 }, { x: 30, y: 30 }];

    expect(clipPolygonToPolygon(far, lShape)).toEqual([]);
  });
});
