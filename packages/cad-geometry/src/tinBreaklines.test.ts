import { describe, expect, it } from "vitest";
import { tinTriangle, tinTriangleCount, type SurveyVertex, type Tin } from "./tin";
import { buildConstrainedTin } from "./tinBreaklines";

const v = (x: number, y: number, z = 0): SurveyVertex => ({ x, y, z });

function hasEdge(tin: Tin, a: SurveyVertex, b: SurveyVertex): boolean {
  const same = (p: SurveyVertex, q: SurveyVertex) => Math.abs(p.x - q.x) < 1e-6 && Math.abs(p.y - q.y) < 1e-6;

  for (let t = 0; t < tinTriangleCount(tin); t++) {
    const corners = tinTriangle(tin, t);
    if (corners.some((p) => same(p, a)) && corners.some((p) => same(p, b))) return true;
  }

  return false;
}

function area(tin: Tin): number {
  let total = 0;

  for (let t = 0; t < tinTriangleCount(tin); t++) {
    const [a, b, c] = tinTriangle(tin, t);
    total += Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)) / 2;
  }

  return total;
}

function checkHalfedges(tin: Tin): void {
  for (let e = 0; e < tin.halfedges.length; e++) {
    const opposite = tin.halfedges[e]!;

    if (opposite >= 0) {
      expect(tin.halfedges[opposite]).toBe(e);
      const next = (i: number) => i - (i % 3) + ((i + 1) % 3);
      expect(tin.triangles[next(opposite)]).toBe(tin.triangles[e]);
    }
  }
}

describe("buildConstrainedTin", () => {
  // Losango: Delaunay liga os pontos de cima e de baixo; a linha de quebra força a diagonal longa.
  const diamond = [v(0, 0), v(10, 0), v(5, 1), v(5, -1)];

  it("forces the breakline edge against the Delaunay diagonal", () => {
    expect(hasEdge(buildConstrainedTin(diamond, []).tin, diamond[0]!, diamond[1]!)).toBe(false);

    const result = buildConstrainedTin(diamond, [[diamond[0]!, diamond[1]!]]);

    expect(hasEdge(result.tin, diamond[0]!, diamond[1]!)).toBe(true);
    expect(result.failedSegments).toBe(0);
    expect(area(result.tin)).toBeCloseTo(10, 9);
    checkHalfedges(result.tin);
  });

  it("splits crossing breaklines and reports the elevation conflict", () => {
    const points = [v(0, 0), v(10, 10), v(10, 0), v(0, 10)];
    const result = buildConstrainedTin(points, [
      [v(0, 0, 0), v(10, 10, 0)],
      [v(10, 0, 2), v(0, 10, 2)]
    ]);

    expect(result.intersections).toBe(1);
    expect(result.elevationConflicts).toBeGreaterThan(0);
    expect(hasEdge(result.tin, v(0, 0), v(5, 5))).toBe(true);
    expect(hasEdge(result.tin, v(5, 5), v(10, 10))).toBe(true);
    expect(hasEdge(result.tin, v(10, 0), v(5, 5))).toBe(true);
  });

  it("splits a breakline that runs over a survey point", () => {
    const result = buildConstrainedTin([v(0, 0), v(5, 0, 3), v(10, 0), v(5, 5), v(5, -5)], [[v(0, 0), v(10, 0)]]);

    expect(hasEdge(result.tin, v(0, 0), v(5, 0))).toBe(true);
    expect(hasEdge(result.tin, v(5, 0), v(10, 0))).toBe(true);
    expect(result.tin.vertices.find((p) => p.x === 5 && p.y === 0)!.z).toBe(3);
  });

  it("enforces long breaklines over a random cloud and keeps the area", () => {
    let seed = 7;
    const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 100;
    const points = [v(0, 0), v(100, 0), v(100, 100), v(0, 100), ...Array.from({ length: 600 }, () => v(random(), random(), random()))];
    const lines = [
      [v(1, 1), v(99, 97)],
      [v(3, 90), v(97, 8), v(60, 99)],
      [v(2, 50), v(98, 51)]
    ];
    const result = buildConstrainedTin(points, lines);

    expect(result.failedSegments).toBe(0);
    expect(area(result.tin)).toBeCloseTo(10000, 6);
    checkHalfedges(result.tin);

    for (const [a, b] of result.constrainedEdges) {
      expect(hasEdge(result.tin, result.tin.vertices[a]!, result.tin.vertices[b]!)).toBe(true);
    }
  });
});
