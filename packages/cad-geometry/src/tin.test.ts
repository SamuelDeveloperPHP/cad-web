import { describe, expect, it } from "vitest";
import { buildTin, createSurfaceLocator, filterTin, tinSurfaceBounds, tinSurfaceEdges, tinTriangle, tinTriangleCount, type SurveyVertex } from "./tin";

// Gerador pseudoaleatório determinístico (mulberry32) para os testes não variarem.
function random(seed: number): () => number {
  let a = seed;

  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomPoints(count: number, seed: number): SurveyVertex[] {
  const next = random(seed);

  return Array.from({ length: count }, () => ({ x: next() * 1000, y: next() * 1000, z: next() * 50 }));
}

function triangleArea(a: SurveyVertex, b: SurveyVertex, c: SurveyVertex): number {
  return Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)) / 2;
}

function hullArea(vertices: ReadonlyArray<SurveyVertex>, hull: Uint32Array): number {
  let sum = 0;

  for (let i = 0; i < hull.length; i++) {
    const a = vertices[hull[i]!]!;
    const b = vertices[hull[(i + 1) % hull.length]!]!;
    sum += a.x * b.y - b.x * a.y;
  }

  return Math.abs(sum) / 2;
}

function circumcircleContains(a: SurveyVertex, b: SurveyVertex, c: SurveyVertex, p: SurveyVertex): boolean {
  // Determinante do teste de incírculo com orientação normalizada.
  const orient = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const ax = a.x - p.x;
  const ay = a.y - p.y;
  const bx = b.x - p.x;
  const by = b.y - p.y;
  const cx = c.x - p.x;
  const cy = c.y - p.y;
  const det = (ax * ax + ay * ay) * (bx * cy - cx * by) - (bx * bx + by * by) * (ax * cy - cx * ay) + (cx * cx + cy * cy) * (ax * by - bx * ay);

  return (orient > 0 ? det : -det) > 1e-6;
}

describe("buildTin", () => {
  it("triangula um quadrado com centro em quatro triângulos", () => {
    const tin = buildTin([
      { x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, { x: 10, y: 10, z: 0 }, { x: 0, y: 10, z: 0 }, { x: 5, y: 5, z: 5 }
    ]);

    expect(tinTriangleCount(tin)).toBe(4);
    expect(tin.hull.length).toBe(4);
  });

  it("devolve malha vazia com menos de 3 pontos ou com pontos alinhados", () => {
    expect(tinTriangleCount(buildTin([{ x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 0 }]))).toBe(0);
    expect(tinTriangleCount(buildTin([{ x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 0 }, { x: 2, y: 2, z: 0 }, { x: 3, y: 3, z: 0 }]))).toBe(0);
  });

  it("ignora pontos duplicados em XY e não finitos, e informa quais", () => {
    const tin = buildTin([
      { x: 0, y: 0, z: 1 }, { x: 10, y: 0, z: 2 }, { x: 0, y: 10, z: 3 }, { x: 0, y: 0, z: 9 }, { x: Number.NaN, y: 1, z: 0 }
    ]);

    expect(tinTriangleCount(tin)).toBe(1);
    expect([...tin.skippedVertices].sort()).toEqual([3, 4]);
  });

  it("cobre a envoltória convexa e respeita a propriedade de Delaunay (500 pontos)", () => {
    const vertices = randomPoints(500, 7);
    const tin = buildTin(vertices);
    let total = 0;
    let violations = 0;

    for (let t = 0; t < tinTriangleCount(tin); t++) {
      const [a, b, c] = tinTriangle(tin, t);
      total += triangleArea(a, b, c);

      // Nenhum outro vértice pode ficar dentro do círculo circunscrito. A conferência é contada e verificada uma
      // vez só: um expect por par triângulo-vértice (quase 500 mil) estourava o prazo do teste.
      for (const p of vertices) {
        if (p !== a && p !== b && p !== c && circumcircleContains(a, b, c, p)) {
          violations += 1;
        }
      }
    }

    expect(violations).toBe(0);
    expect(total).toBeCloseTo(hullArea(vertices, tin.hull), 3);
    // Euler: 2n − 2 − h triângulos.
    expect(tinTriangleCount(tin)).toBe(2 * vertices.length - 2 - tin.hull.length);
  });

  it("triangula grade regular (muitos pontos cocirculares) sem falhar", () => {
    const vertices: SurveyVertex[] = [];

    for (let i = 0; i < 20; i++) {
      for (let j = 0; j < 20; j++) {
        vertices.push({ x: i * 5, y: j * 5, z: i + j });
      }
    }

    const tin = buildTin(vertices);
    let total = 0;

    for (let t = 0; t < tinTriangleCount(tin); t++) {
      const [a, b, c] = tinTriangle(tin, t);
      total += triangleArea(a, b, c);
    }

    expect(total).toBeCloseTo(95 * 95, 6);
    expect(tinTriangleCount(tin)).toBe(2 * 19 * 19);
  });

  it("triangula 100 mil pontos em tempo razoável", () => {
    const vertices = randomPoints(100_000, 3);
    const started = performance.now();
    const tin = buildTin(vertices);
    const elapsed = performance.now() - started;

    expect(tinTriangleCount(tin)).toBe(2 * 100_000 - 2 - tin.hull.length);
    expect(elapsed).toBeLessThan(5000);
  });
});

describe("filterTin", () => {
  const vertices: SurveyVertex[] = [
    { x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, { x: 10, y: 10, z: 0 }, { x: 0, y: 10, z: 0 }, { x: 200, y: 5, z: 0 }
  ];

  it("remove triângulos com aresta longa", () => {
    const tin = buildTin(vertices);
    const all = filterTin(tin);
    const short = filterTin(tin, { maxEdgeLength: 20 });

    expect(all.triangleIds.length).toBeGreaterThan(short.triangleIds.length);
    expect(short.triangleIds.length).toBe(2);
    expect(tinSurfaceBounds(short)).toEqual({ minX: 0, minY: 0, maxX: 10, maxY: 10 });
  });

  it("recorta pelo contorno da área", () => {
    const tin = buildTin(vertices);
    const surface = filterTin(tin, { maxEdgeLength: 20, boundary: [{ x: -1, y: -1 }, { x: 11, y: -1 }, { x: 11, y: 4 }, { x: -1, y: 4 }] });

    expect(surface.triangleIds.length).toBeLessThanOrEqual(1);
  });

  it("remove lascas pelo ângulo mínimo", () => {
    const tin = buildTin([{ x: 0, y: 0, z: 0 }, { x: 100, y: 0, z: 0 }, { x: 50, y: 1, z: 0 }, { x: 50, y: 60, z: 0 }]);

    expect(filterTin(tin, { minAngleDegrees: 5 }).triangleIds.length).toBeLessThan(filterTin(tin).triangleIds.length);
  });

  it("lista cada aresta uma vez", () => {
    const tin = buildTin(vertices.slice(0, 4));
    const edges = tinSurfaceEdges(filterTin(tin));

    expect(edges.length).toBe(5);
  });
});

describe("createSurfaceLocator", () => {
  it("interpola a cota no plano do triângulo", () => {
    // Plano z = 2x + 3y.
    const vertices: SurveyVertex[] = [{ x: 0, y: 0, z: 0 }, { x: 10, y: 0, z: 20 }, { x: 10, y: 10, z: 50 }, { x: 0, y: 10, z: 30 }, { x: 5, y: 5, z: 25 }];
    const locator = createSurfaceLocator(filterTin(buildTin(vertices)));

    expect(locator.elevationAt({ x: 3, y: 4 })).toBeCloseTo(18, 9);
    expect(locator.elevationAt({ x: 9, y: 1 })).toBeCloseTo(21, 9);
    expect(locator.elevationAt({ x: 11, y: 4 })).toBeNull();
  });
});
