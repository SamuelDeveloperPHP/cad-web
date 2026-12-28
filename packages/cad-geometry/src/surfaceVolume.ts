import { polygonSignedArea } from "./hatch";
import { createSurfaceLocator, tinSurfaceBounds, tinTriangle, type SurveyVertex, type TinSurface } from "./tin";
import type { Point2D } from "./types";

/**
 * Volume entre duas superfícies (TIN): sobrepõe os triângulos das duas malhas e, em cada pedaço onde as duas
 * são planos, integra a diferença de cotas (exata, sem grade). Corte = a superfície base acima da comparada
 * (material retirado); aterro = a comparada acima da base (material acrescentado).
 */

export type SurfaceVolumeOptions = Readonly<{
  // Limita o cálculo a este polígono (qualquer polígono simples, côncavo ou não).
  region?: ReadonlyArray<Point2D>;
  // m² por unidade² das coordenadas planas (as cotas são sempre em metros).
  areaScale?: number;
}>;

export type SurfaceVolumeResult = Readonly<{
  // Área em planta onde as duas superfícies existem (e que está na região).
  area: number;
  cutArea: number;
  fillArea: number;
  // m³.
  cut: number;
  fill: number;
  // Aterro − corte: positivo = a superfície comparada ganhou material.
  net: number;
  // Maiores espessuras (m) de corte e de aterro.
  maxCut: number;
  maxFill: number;
  // Pedaços planos integrados (diagnóstico).
  pieces: number;
}>;

type Plane = Readonly<{ c0: number; c1: number; c2: number }>;

function trianglePlane(a: SurveyVertex, b: SurveyVertex, c: SurveyVertex): Plane | null {
  const det = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);

  if (Math.abs(det) < 1e-18) return null;

  const c1 = ((b.z - a.z) * (c.y - a.y) - (c.z - a.z) * (b.y - a.y)) / det;
  const c2 = ((c.z - a.z) * (b.x - a.x) - (b.z - a.z) * (c.x - a.x)) / det;

  return { c0: a.z - c1 * a.x - c2 * a.y, c1, c2 };
}

const counterClockwise = (points: ReadonlyArray<Point2D>): Point2D[] => (polygonSignedArea(points) < 0 ? [...points].reverse() : [...points]);

/** Parte de `subject` que fica do lado esquerdo (ou sobre) de cada aresta do polígono convexo anti-horário `clip`. */
function clipConvex(subject: ReadonlyArray<Point2D>, clip: ReadonlyArray<Point2D>): Point2D[] {
  let output = [...subject];

  for (let i = 0; i < clip.length && output.length > 0; i++) {
    const a = clip[i]!;
    const b = clip[(i + 1) % clip.length]!;
    const side = (p: Point2D): number => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    const input = output;

    output = [];

    for (let j = 0; j < input.length; j++) {
      const current = input[j]!;
      const previous = input[(j + input.length - 1) % input.length]!;
      const sc = side(current);
      const sp = side(previous);

      if (sc >= 0) {
        if (sp < 0) output.push(crossPoint(previous, current, sp, sc));

        output.push(current);
      } else if (sp >= 0 && sp !== 0) {
        output.push(crossPoint(previous, current, sp, sc));
      }
    }
  }

  return output;
}

function crossPoint(a: Point2D, b: Point2D, fa: number, fb: number): Point2D {
  const t = fa / (fa - fb);

  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/** Parte do polígono convexo em que `value(p) >= 0` (função linear em x, y). */
function clipByValue(polygon: ReadonlyArray<Point2D>, value: (p: Point2D) => number): Point2D[] {
  const output: Point2D[] = [];

  for (let j = 0; j < polygon.length; j++) {
    const current = polygon[j]!;
    const previous = polygon[(j + polygon.length - 1) % polygon.length]!;
    const vc = value(current);
    const vp = value(previous);

    if (vc >= 0) {
      if (vp < 0) output.push(crossPoint(previous, current, vp, vc));

      output.push(current);
    } else if (vp > 0) {
      output.push(crossPoint(previous, current, vp, vc));
    }
  }

  return output;
}

/** Divide um polígono simples em triângulos (ear clipping). */
export function triangulatePolygon(polygon: ReadonlyArray<Point2D>): Array<readonly [Point2D, Point2D, Point2D]> {
  const points = counterClockwise(polygon);
  const remaining = points.map((_, index) => index);
  const triangles: Array<readonly [Point2D, Point2D, Point2D]> = [];
  const cross = (a: Point2D, b: Point2D, c: Point2D): number => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

  for (let guard = 0; remaining.length > 3 && guard < points.length * points.length; guard++) {
    let clipped = false;

    for (let i = 0; i < remaining.length; i++) {
      const a = points[remaining[(i + remaining.length - 1) % remaining.length]!]!;
      const b = points[remaining[i]!]!;
      const c = points[remaining[(i + 1) % remaining.length]!]!;

      if (cross(a, b, c) <= 1e-12) continue;

      const blocked = remaining.some((index) => {
        const p = points[index]!;

        if (p === a || p === b || p === c) return false;

        return cross(a, b, p) >= -1e-12 && cross(b, c, p) >= -1e-12 && cross(c, a, p) >= -1e-12;
      });

      if (blocked) continue;

      triangles.push([a, b, c]);
      remaining.splice(i, 1);
      clipped = true;
      break;
    }

    if (!clipped) break;
  }

  // Polígono degenerado: o que sobrar vira leque (não perde área em casos simples).
  for (let i = 1; i + 1 < remaining.length; i++) triangles.push([points[remaining[0]!]!, points[remaining[i]!]!, points[remaining[i + 1]!]!]);

  return triangles;
}

type TriangleRef = Readonly<{ vertices: readonly [SurveyVertex, SurveyVertex, SurveyVertex]; plane: Plane; minX: number; maxX: number; minY: number; maxY: number }>;

function collectTriangles(surface: TinSurface): TriangleRef[] {
  const triangles: TriangleRef[] = [];

  for (const id of surface.triangleIds) {
    const vertices = tinTriangle(surface.tin, id);
    const plane = trianglePlane(vertices[0], vertices[1], vertices[2]);

    if (plane === null) continue;

    triangles.push({
      vertices,
      plane,
      minX: Math.min(vertices[0].x, vertices[1].x, vertices[2].x),
      maxX: Math.max(vertices[0].x, vertices[1].x, vertices[2].x),
      minY: Math.min(vertices[0].y, vertices[1].y, vertices[2].y),
      maxY: Math.max(vertices[0].y, vertices[1].y, vertices[2].y)
    });
  }

  return triangles;
}

/** Caixa dos pontos, por laço (o `Math.min(...lista)` estoura a pilha com listas muito grandes). */
export function pointsExtent(points: ReadonlyArray<Point2D>): Readonly<{ minX: number; maxX: number; minY: number; maxY: number }> {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  return { minX, maxX, minY, maxY };
}

/** Volume (m³) entre a superfície `base` e a `compare`, na área em que as duas existem. */
export function surfaceVolume(base: TinSurface, compare: TinSurface, options: SurfaceVolumeOptions = {}): SurfaceVolumeResult {
  const scale = options.areaScale ?? 1;
  const first = collectTriangles(base);
  const second = collectTriangles(compare);
  const result = { area: 0, cutArea: 0, fillArea: 0, cut: 0, fill: 0, maxCut: 0, maxFill: 0, pieces: 0 };
  const bounds = tinSurfaceBounds(compare);

  if (first.length === 0 || second.length === 0 || bounds === null) return { ...result, net: 0 };

  // Grade de células sobre a superfície comparada.
  const cells = Math.max(1, Math.ceil(Math.sqrt(second.length / 2)));
  const width = Math.max(bounds.maxX - bounds.minX, 1e-9);
  const height = Math.max(bounds.maxY - bounds.minY, 1e-9);
  const cellX = (x: number): number => Math.min(cells - 1, Math.max(0, Math.floor(((x - bounds.minX) / width) * cells)));
  const cellY = (y: number): number => Math.min(cells - 1, Math.max(0, Math.floor(((y - bounds.minY) / height) * cells)));
  const grid: number[][] = Array.from({ length: cells * cells }, () => []);

  second.forEach((triangle, index) => {
    for (let gx = cellX(triangle.minX); gx <= cellX(triangle.maxX); gx++) {
      for (let gy = cellY(triangle.minY); gy <= cellY(triangle.maxY); gy++) grid[gy * cells + gx]!.push(index);
    }
  });

  const region = options.region !== undefined && options.region.length >= 3 ? triangulatePolygon(options.region) : null;
  const regionBox =
    options.region !== undefined && options.region.length >= 3
      ? {
          ...pointsExtent(options.region)
        }
      : null;
  const regionTriangles = region?.map((triangle) => ({ polygon: counterClockwise(triangle), ...pointsExtent(triangle) }));
  const seen = new Int32Array(second.length).fill(-1);

  const integrate = (piece: ReadonlyArray<Point2D>, dz: Plane): void => {
    if (piece.length < 3) return;

    const value = (p: Point2D): number => dz.c0 + dz.c1 * p.x + dz.c2 * p.y;

    for (const [sign, part] of [[1, clipByValue(piece, value)], [-1, clipByValue(piece, (p) => -value(p))]] as const) {
      if (part.length < 3) continue;

      let area = 0;
      let integral = 0;

      for (let i = 1; i + 1 < part.length; i++) {
        const a = part[0]!;
        const b = part[i]!;
        const c = part[i + 1]!;
        const triangleArea = Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)) / 2;

        area += triangleArea;
        integral += (triangleArea * (value(a) + value(b) + value(c))) / 3;
      }

      if (area <= 0) continue;

      let extreme = 0;

      for (const p of part) extreme = Math.max(extreme, Math.abs(value(p)));

      // `value` = comparada − base: positivo é aterro (a comparada ficou acima).
      if (sign > 0) {
        result.fillArea += area;
        result.fill += integral;
        result.maxFill = Math.max(result.maxFill, extreme);
      } else {
        result.cutArea += area;
        result.cut += -integral;
        result.maxCut = Math.max(result.maxCut, extreme);
      }
    }

    result.pieces++;
  };

  first.forEach((a, indexA) => {
    if (regionBox !== null && (a.maxX < regionBox.minX || a.minX > regionBox.maxX || a.maxY < regionBox.minY || a.minY > regionBox.maxY)) return;

    const subject = counterClockwise([a.vertices[0], a.vertices[1], a.vertices[2]]);

    for (let gx = cellX(a.minX); gx <= cellX(a.maxX); gx++) {
      for (let gy = cellY(a.minY); gy <= cellY(a.maxY); gy++) {
        for (const indexB of grid[gy * cells + gx]!) {
          if (seen[indexB] === indexA) continue;

          seen[indexB] = indexA;

          const b = second[indexB]!;

          if (b.maxX < a.minX || b.minX > a.maxX || b.maxY < a.minY || b.minY > a.maxY) continue;

          const overlap = clipConvex(subject, counterClockwise([b.vertices[0], b.vertices[1], b.vertices[2]]));

          if (overlap.length < 3) continue;

          const dz: Plane = { c0: b.plane.c0 - a.plane.c0, c1: b.plane.c1 - a.plane.c1, c2: b.plane.c2 - a.plane.c2 };

          if (regionTriangles === undefined) {
            integrate(overlap, dz);
          } else {
            for (const cell of regionTriangles) {
              if (cell.maxX < a.minX || cell.minX > a.maxX || cell.maxY < a.minY || cell.minY > a.maxY) continue;

              integrate(clipConvex(overlap, cell.polygon), dz);
            }
          }
        }
      }
    }
  });

  const squared = scale;

  return {
    area: (result.cutArea + result.fillArea) * squared,
    cutArea: result.cutArea * squared,
    fillArea: result.fillArea * squared,
    cut: result.cut * squared,
    fill: result.fill * squared,
    net: (result.fill - result.cut) * squared,
    maxCut: result.maxCut,
    maxFill: result.maxFill,
    pieces: result.pieces
  };
}

/**
 * Vértices da diferença (comparada − base) para desenhar curvas de espessura: os vértices das duas superfícies
 * onde a outra também existe, com a cota trocada pela diferença.
 */
export function surfaceDifferenceVertices(base: TinSurface, compare: TinSurface): SurveyVertex[] {
  const baseLocator = createSurfaceLocator(base);
  const compareLocator = createSurfaceLocator(compare);
  const vertices: SurveyVertex[] = [];
  const add = (surface: TinSurface, other: ReturnType<typeof createSurfaceLocator>, ownIsBase: boolean): void => {
    const used = new Set<number>();

    for (const id of surface.triangleIds) {
      const triangle = surface.tin.triangles;

      for (let k = 0; k < 3; k++) used.add(triangle[id * 3 + k]!);
    }

    for (const index of used) {
      const vertex = surface.tin.vertices[index]!;
      const otherZ = other.elevationAt(vertex);

      if (otherZ !== null) vertices.push({ x: vertex.x, y: vertex.y, z: ownIsBase ? otherZ - vertex.z : vertex.z - otherZ });
    }
  };

  add(base, compareLocator, true);
  add(compare, baseLocator, false);

  return vertices;
}
