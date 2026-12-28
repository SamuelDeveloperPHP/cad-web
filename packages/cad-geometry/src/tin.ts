import { pointInPolygon } from "./hatch";
import type { BoundingBox, Point2D } from "./types";

/**
 * Triangulação de Delaunay (TIN) de uma nuvem de pontos com cota.
 *
 * Algoritmo: varredura radial a partir do círculo circunscrito de uma semente, com envoltória convexa
 * mantida em lista ligada e "flips" recursivos de arestas ilegais (a mesma família do Delaunator; O(n log n)
 * em média). Tudo em Float64, sem dependências.
 */

export type SurveyVertex = Readonly<{
  x: number;
  y: number;
  z: number;
}>;

export type Tin = Readonly<{
  // Vértices originais (os índices dos triângulos apontam para esta lista).
  vertices: ReadonlyArray<SurveyVertex>;
  // Três índices de vértice por triângulo.
  triangles: Uint32Array;
  // Semiaresta oposta de cada semiaresta (−1 = aresta da borda).
  halfedges: Int32Array;
  // Índices dos vértices da envoltória convexa, em ordem.
  hull: Uint32Array;
  // Vértices que não entraram na malha (duplicados em XY).
  skippedVertices: ReadonlyArray<number>;
}>;

export type TinOptions = Readonly<{
  // Distância (mesma unidade das coordenadas) abaixo da qual dois pontos em XY são o mesmo ponto.
  duplicateTolerance?: number;
}>;

const EDGE_STACK_SIZE = 512;

export function tinOrientation(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  // Positivo quando a→b→c gira no sentido anti-horário (eixos matemáticos).
  const l = (ay - cy) * (bx - cx);
  const r = (ax - cx) * (by - cy);
  return Math.abs(l - r) >= 3.3306690738754716e-16 * Math.abs(l + r) ? l - r : 0;
}

export function tinInCircle(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, px: number, py: number): boolean {
  const dx = ax - px;
  const dy = ay - py;
  const ex = bx - px;
  const ey = by - py;
  const fx = cx - px;
  const fy = cy - py;
  const ap = dx * dx + dy * dy;
  const bp = ex * ex + ey * ey;
  const cp = fx * fx + fy * fy;

  return dx * (ey * cp - bp * fy) - dy * (ex * cp - bp * fx) + ap * (ex * fy - ey * fx) < 0;
}

function circumradius2(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const ex = cx - ax;
  const ey = cy - ay;
  const bl = dx * dx + dy * dy;
  const cl = ex * ex + ey * ey;
  const d = 0.5 / (dx * ey - dy * ex);
  const x = (ey * bl - dy * cl) * d;
  const y = (dx * cl - ex * bl) * d;

  return x * x + y * y;
}

function circumcenter(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): Point2D {
  const dx = bx - ax;
  const dy = by - ay;
  const ex = cx - ax;
  const ey = cy - ay;
  const bl = dx * dx + dy * dy;
  const cl = ex * ex + ey * ey;
  const d = 0.5 / (dx * ey - dy * ex);

  return { x: ax + (ey * bl - dy * cl) * d, y: ay + (dx * cl - ex * bl) * d };
}

/** Remove pontos repetidos em XY (a primeira ocorrência vence). Devolve os índices mantidos. */
function uniqueIndexes(vertices: ReadonlyArray<SurveyVertex>, tolerance: number): { kept: number[]; skipped: number[] } {
  const kept: number[] = [];
  const skipped: number[] = [];
  const cell = Math.max(tolerance, 1e-12) * 4;
  const grid = new Map<string, number[]>();

  for (let index = 0; index < vertices.length; index++) {
    const vertex = vertices[index]!;

    if (!Number.isFinite(vertex.x) || !Number.isFinite(vertex.y) || !Number.isFinite(vertex.z)) {
      skipped.push(index);
      continue;
    }

    const cx = Math.floor(vertex.x / cell);
    const cy = Math.floor(vertex.y / cell);
    let duplicate = false;

    for (let gx = cx - 1; gx <= cx + 1 && !duplicate; gx++) {
      for (let gy = cy - 1; gy <= cy + 1 && !duplicate; gy++) {
        const bucket = grid.get(`${gx},${gy}`);

        if (bucket === undefined) {
          continue;
        }

        for (const other of bucket) {
          const o = vertices[other]!;

          if (Math.abs(o.x - vertex.x) <= tolerance && Math.abs(o.y - vertex.y) <= tolerance) {
            duplicate = true;
            break;
          }
        }
      }
    }

    if (duplicate) {
      skipped.push(index);
      continue;
    }

    const key = `${cx},${cy}`;
    const bucket = grid.get(key);

    if (bucket === undefined) {
      grid.set(key, [index]);
    } else {
      bucket.push(index);
    }

    kept.push(index);
  }

  return { kept, skipped };
}

/** Triangula os pontos. Com menos de 3 pontos ou todos alinhados, a malha sai vazia. */
export function buildTin(vertices: ReadonlyArray<SurveyVertex>, options: TinOptions = {}): Tin {
  const { kept, skipped } = uniqueIndexes(vertices, options.duplicateTolerance ?? 1e-9);
  const n = kept.length;
  const empty: Tin = { vertices, triangles: new Uint32Array(0), halfedges: new Int32Array(0), hull: new Uint32Array(0), skippedVertices: skipped };

  if (n < 3) {
    return empty;
  }

  // Coordenadas compactas (só os pontos mantidos); os índices voltam para os originais no fim.
  const coords = new Float64Array(n * 2);

  for (let i = 0; i < n; i++) {
    const vertex = vertices[kept[i]!]!;
    coords[2 * i] = vertex.x;
    coords[2 * i + 1] = vertex.y;
  }

  const maxTriangles = Math.max(2 * n - 5, 0);
  const triangles = new Uint32Array(maxTriangles * 3);
  const halfedges = new Int32Array(maxTriangles * 3);
  const hashSize = Math.ceil(Math.sqrt(n));
  const hullPrev = new Uint32Array(n);
  const hullNext = new Uint32Array(n);
  const hullTri = new Uint32Array(n);
  const hullHash = new Int32Array(hashSize).fill(-1);
  const ids = new Uint32Array(n);
  const dists = new Float64Array(n);
  const edgeStack = new Uint32Array(EDGE_STACK_SIZE);
  let trianglesLen = 0;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (let i = 0; i < n; i++) {
    const x = coords[2 * i]!;
    const y = coords[2 * i + 1]!;

    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    ids[i] = i;
  }

  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  let minDist = Infinity;
  let i0 = 0;
  let i1 = 0;
  let i2 = 0;

  for (let i = 0; i < n; i++) {
    const d = (cx - coords[2 * i]!) ** 2 + (cy - coords[2 * i + 1]!) ** 2;

    if (d < minDist) {
      i0 = i;
      minDist = d;
    }
  }

  const i0x = coords[2 * i0]!;
  const i0y = coords[2 * i0 + 1]!;
  minDist = Infinity;

  for (let i = 0; i < n; i++) {
    if (i === i0) continue;

    const d = (i0x - coords[2 * i]!) ** 2 + (i0y - coords[2 * i + 1]!) ** 2;

    if (d < minDist && d > 0) {
      i1 = i;
      minDist = d;
    }
  }

  let i1x = coords[2 * i1]!;
  let i1y = coords[2 * i1 + 1]!;
  let minRadius = Infinity;

  for (let i = 0; i < n; i++) {
    if (i === i0 || i === i1) continue;

    const r = circumradius2(i0x, i0y, i1x, i1y, coords[2 * i]!, coords[2 * i + 1]!);

    if (r < minRadius) {
      i2 = i;
      minRadius = r;
    }
  }

  let i2x = coords[2 * i2]!;
  let i2y = coords[2 * i2 + 1]!;

  if (!Number.isFinite(minRadius)) {
    // Todos os pontos alinhados: não há triângulo.
    return empty;
  }

  if (tinOrientation(i0x, i0y, i1x, i1y, i2x, i2y) < 0) {
    const swapIndex = i1;
    i1 = i2;
    i2 = swapIndex;
    const swapX = i1x;
    i1x = i2x;
    i2x = swapX;
    const swapY = i1y;
    i1y = i2y;
    i2y = swapY;
  }

  const center = circumcenter(i0x, i0y, i1x, i1y, i2x, i2y);

  for (let i = 0; i < n; i++) {
    dists[i] = (coords[2 * i]! - center.x) ** 2 + (coords[2 * i + 1]! - center.y) ** 2;
  }

  ids.sort((a, b) => dists[a]! - dists[b]! || coords[2 * a]! - coords[2 * b]! || coords[2 * a + 1]! - coords[2 * b + 1]!);

  let hullStart = i0;
  let hullSize = 3;

  hullNext[i0] = hullPrev[i2] = i1;
  hullNext[i1] = hullPrev[i0] = i2;
  hullNext[i2] = hullPrev[i1] = i0;
  hullTri[i0] = 0;
  hullTri[i1] = 1;
  hullTri[i2] = 2;

  const hashKey = (x: number, y: number): number => {
    const dx = x - center.x;
    const dy = y - center.y;
    const p = dx / (Math.abs(dx) + Math.abs(dy));
    const angle = (dy > 0 ? 3 - p : 1 + p) / 4;

    return Math.floor(angle * hashSize) % hashSize;
  };

  hullHash[hashKey(i0x, i0y)] = i0;
  hullHash[hashKey(i1x, i1y)] = i1;
  hullHash[hashKey(i2x, i2y)] = i2;

  const link = (a: number, b: number): void => {
    halfedges[a] = b;

    if (b !== -1) {
      halfedges[b] = a;
    }
  };

  const addTriangle = (a: number, b: number, c: number, ha: number, hb: number, hc: number): number => {
    const t = trianglesLen;

    triangles[t] = a;
    triangles[t + 1] = b;
    triangles[t + 2] = c;
    link(t, ha);
    link(t + 1, hb);
    link(t + 2, hc);
    trianglesLen += 3;

    return t;
  };

  const legalize = (start: number): number => {
    let a = start;
    let stackSize = 0;
    let ar = 0;

    for (;;) {
      const b = halfedges[a]!;
      const a0 = a - (a % 3);

      ar = a0 + ((a + 2) % 3);

      if (b === -1) {
        if (stackSize === 0) break;
        a = edgeStack[--stackSize]!;
        continue;
      }

      const b0 = b - (b % 3);
      const al = a0 + ((a + 1) % 3);
      const bl = b0 + ((b + 2) % 3);
      const p0 = triangles[ar]!;
      const pr = triangles[a]!;
      const pl = triangles[al]!;
      const p1 = triangles[bl]!;

      const illegal = tinInCircle(
        coords[2 * p0]!, coords[2 * p0 + 1]!,
        coords[2 * pr]!, coords[2 * pr + 1]!,
        coords[2 * pl]!, coords[2 * pl + 1]!,
        coords[2 * p1]!, coords[2 * p1 + 1]!
      );

      if (illegal) {
        triangles[a] = p1;
        triangles[b] = p0;

        const hbl = halfedges[bl]!;

        if (hbl === -1) {
          let e = hullStart;

          do {
            if (hullTri[e] === bl) {
              hullTri[e] = a;
              break;
            }

            e = hullPrev[e]!;
          } while (e !== hullStart);
        }

        link(a, hbl);
        link(b, halfedges[ar]!);
        link(ar, bl);

        const br = b0 + ((b + 1) % 3);

        if (stackSize < edgeStack.length) {
          edgeStack[stackSize++] = br;
        }
      } else {
        if (stackSize === 0) break;
        a = edgeStack[--stackSize]!;
      }
    }

    return ar;
  };

  halfedges.fill(-1);
  addTriangle(i0, i1, i2, -1, -1, -1);

  let xp = 0;
  let yp = 0;

  for (let k = 0; k < n; k++) {
    const i = ids[k]!;
    const x = coords[2 * i]!;
    const y = coords[2 * i + 1]!;

    if (k > 0 && Math.abs(x - xp) <= 1e-12 && Math.abs(y - yp) <= 1e-12) continue;

    xp = x;
    yp = y;

    if (i === i0 || i === i1 || i === i2) continue;

    let start = 0;
    const key = hashKey(x, y);

    for (let j = 0; j < hashSize; j++) {
      start = hullHash[(key + j) % hashSize]!;

      if (start !== -1 && start !== hullNext[start]) break;
    }

    start = hullPrev[start]!;
    let e = start;
    let q = hullNext[e]!;

    while (tinOrientation(x, y, coords[2 * e]!, coords[2 * e + 1]!, coords[2 * q]!, coords[2 * q + 1]!) >= 0) {
      e = q;

      if (e === start) {
        e = -1;
        break;
      }

      q = hullNext[e]!;
    }

    if (e === -1) continue;

    let t = addTriangle(e, i, hullNext[e]!, -1, -1, hullTri[e]!);

    hullTri[i] = legalize(t + 2);
    hullTri[e] = t;
    hullSize++;

    let next = hullNext[e]!;

    q = hullNext[next]!;

    while (tinOrientation(x, y, coords[2 * next]!, coords[2 * next + 1]!, coords[2 * q]!, coords[2 * q + 1]!) < 0) {
      t = addTriangle(next, i, q, hullTri[i]!, -1, hullTri[next]!);
      hullTri[i] = legalize(t + 2);
      hullNext[next] = next;
      hullSize--;
      next = q;
      q = hullNext[next]!;
    }

    if (e === start) {
      q = hullPrev[e]!;

      while (tinOrientation(x, y, coords[2 * q]!, coords[2 * q + 1]!, coords[2 * e]!, coords[2 * e + 1]!) < 0) {
        t = addTriangle(q, i, e, -1, hullTri[e]!, hullTri[q]!);
        legalize(t + 2);
        hullTri[q] = t;
        hullNext[e] = e;
        hullSize--;
        e = q;
        q = hullPrev[e]!;
      }
    }

    hullStart = hullPrev[i] = e;
    hullNext[e] = hullPrev[next] = i;
    hullNext[i] = next;
    hullHash[hashKey(x, y)] = i;
    hullHash[hashKey(coords[2 * e]!, coords[2 * e + 1]!)] = e;
  }

  const hull = new Uint32Array(hullSize);
  let h = hullStart;

  for (let i = 0; i < hullSize; i++) {
    hull[i] = kept[h]!;
    h = hullNext[h]!;
  }

  // Volta aos índices originais.
  const finalTriangles = new Uint32Array(trianglesLen);

  for (let i = 0; i < trianglesLen; i++) {
    finalTriangles[i] = kept[triangles[i]!]!;
  }

  return { vertices, triangles: finalTriangles, halfedges: halfedges.slice(0, trianglesLen), hull, skippedVertices: skipped };
}

export function tinTriangleCount(tin: Tin): number {
  return tin.triangles.length / 3;
}

/** Os três pontos (com cota) do triângulo `index`. */
export function tinTriangle(tin: Tin, index: number): readonly [SurveyVertex, SurveyVertex, SurveyVertex] {
  const base = index * 3;

  return [tin.vertices[tin.triangles[base]!]!, tin.vertices[tin.triangles[base + 1]!]!, tin.vertices[tin.triangles[base + 2]!]!];
}

export type TinFilter = Readonly<{
  // Remove triângulos com alguma aresta maior que isto (tira os "leques" falsos da borda côncava).
  maxEdgeLength?: number;
  // Mantém só os triângulos cujo centro está dentro deste polígono (contorno da área levantada).
  boundary?: ReadonlyArray<Point2D>;
  // Remove triângulos com ângulo interno menor que este (graus); tira as lascas da borda.
  minAngleDegrees?: number;
}>;

/** Resultado de `filterTin`: uma lista de triângulos mantidos, no mesmo formato de índices do TIN. */
export type TinSurface = Readonly<{
  tin: Tin;
  // Índices (de triângulo) dos triângulos que fazem parte da superfície.
  triangleIds: Uint32Array;
}>;

/** Escolhe os triângulos que formam a superfície (todos, quando não há filtro). */
export function filterTin(tin: Tin, filter: TinFilter = {}): TinSurface {
  const count = tinTriangleCount(tin);
  const kept: number[] = [];
  const maxEdge2 = filter.maxEdgeLength !== undefined && filter.maxEdgeLength > 0 ? filter.maxEdgeLength ** 2 : Infinity;
  const minCos = filter.minAngleDegrees !== undefined && filter.minAngleDegrees > 0 ? Math.cos((filter.minAngleDegrees * Math.PI) / 180) : 2;

  for (let t = 0; t < count; t++) {
    const [a, b, c] = tinTriangle(tin, t);
    const ab = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
    const bc = (c.x - b.x) ** 2 + (c.y - b.y) ** 2;
    const ca = (a.x - c.x) ** 2 + (a.y - c.y) ** 2;

    if (ab > maxEdge2 || bc > maxEdge2 || ca > maxEdge2) {
      continue;
    }

    if (minCos <= 1) {
      // Cosseno do maior ângulo interno pela lei dos cossenos; o menor ângulo é o oposto ao lado menor.
      const sides = [ab, bc, ca].sort((x, y) => x - y);
      const small = Math.sqrt(sides[0]!);
      const mid = Math.sqrt(sides[1]!);
      const large = Math.sqrt(sides[2]!);
      const cosSmallest = (mid * mid + large * large - small * small) / (2 * mid * large);

      if (cosSmallest > minCos) {
        continue;
      }
    }

    if (filter.boundary !== undefined && filter.boundary.length >= 3) {
      const centroid = { x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3 };

      if (!pointInPolygon(centroid, filter.boundary)) {
        continue;
      }
    }

    kept.push(t);
  }

  return { tin, triangleIds: Uint32Array.from(kept) };
}

/** Caixa envolvente dos pontos de uma superfície. */
export function tinSurfaceBounds(surface: TinSurface): BoundingBox | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const t of surface.triangleIds) {
    for (const v of tinTriangle(surface.tin, t)) {
      if (v.x < minX) minX = v.x;
      if (v.y < minY) minY = v.y;
      if (v.x > maxX) maxX = v.x;
      if (v.y > maxY) maxY = v.y;
    }
  }

  return minX === Infinity ? null : { minX, minY, maxX, maxY };
}

/** Arestas únicas (pares de vértices) da superfície, para desenhar a malha. */
export function tinSurfaceEdges(surface: TinSurface): ReadonlyArray<readonly [number, number]> {
  const edges: Array<readonly [number, number]> = [];
  const seen = new Set<number>();
  const n = surface.tin.vertices.length;

  for (const t of surface.triangleIds) {
    for (let k = 0; k < 3; k++) {
      const a = surface.tin.triangles[t * 3 + k]!;
      const b = surface.tin.triangles[t * 3 + ((k + 1) % 3)]!;
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      const key = lo * n + hi;

      if (!seen.has(key)) {
        seen.add(key);
        edges.push([lo, hi]);
      }
    }
  }

  return edges;
}

/**
 * Índice espacial simples (grade) para achar o triângulo de um ponto e interpolar a cota (plano do triângulo).
 */
export type SurfaceLocator = Readonly<{
  elevationAt(point: Point2D): number | null;
}>;

export function createSurfaceLocator(surface: TinSurface): SurfaceLocator {
  const bounds = tinSurfaceBounds(surface);

  if (bounds === null) {
    return { elevationAt: () => null };
  }

  const triangleCount = surface.triangleIds.length;
  const cells = Math.max(1, Math.ceil(Math.sqrt(triangleCount / 2)));
  const width = Math.max(bounds.maxX - bounds.minX, 1e-9);
  const height = Math.max(bounds.maxY - bounds.minY, 1e-9);
  const grid: number[][] = Array.from({ length: cells * cells }, () => []);
  const cellX = (x: number): number => Math.min(cells - 1, Math.max(0, Math.floor(((x - bounds.minX) / width) * cells)));
  const cellY = (y: number): number => Math.min(cells - 1, Math.max(0, Math.floor(((y - bounds.minY) / height) * cells)));

  for (const t of surface.triangleIds) {
    const [a, b, c] = tinTriangle(surface.tin, t);
    const x0 = cellX(Math.min(a.x, b.x, c.x));
    const x1 = cellX(Math.max(a.x, b.x, c.x));
    const y0 = cellY(Math.min(a.y, b.y, c.y));
    const y1 = cellY(Math.max(a.y, b.y, c.y));

    for (let gx = x0; gx <= x1; gx++) {
      for (let gy = y0; gy <= y1; gy++) {
        grid[gy * cells + gx]!.push(t);
      }
    }
  }

  return {
    elevationAt(point) {
      if (point.x < bounds.minX || point.x > bounds.maxX || point.y < bounds.minY || point.y > bounds.maxY) {
        return null;
      }

      const bucket = grid[cellY(point.y) * cells + cellX(point.x)]!;

      for (const t of bucket) {
        const [a, b, c] = tinTriangle(surface.tin, t);
        const det = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);

        if (Math.abs(det) < 1e-18) {
          continue;
        }

        const l1 = ((b.y - c.y) * (point.x - c.x) + (c.x - b.x) * (point.y - c.y)) / det;
        const l2 = ((c.y - a.y) * (point.x - c.x) + (a.x - c.x) * (point.y - c.y)) / det;
        const l3 = 1 - l1 - l2;
        const slack = -1e-9;

        if (l1 >= slack && l2 >= slack && l3 >= slack) {
          return l1 * a.z + l2 * b.z + l3 * c.z;
        }
      }

      return null;
    }
  };
}

/**
 * Monta um `Tin` a partir de vértices e triângulos já prontos (malha regular de uma plataforma, por exemplo).
 * As semiarestas opostas são calculadas; `hull` fica vazio porque a malha pode ter furos e bordas côncavas.
 */
export function tinFromTriangles(vertices: ReadonlyArray<SurveyVertex>, triangles: ReadonlyArray<number>): Tin {
  const indices = Uint32Array.from(triangles);
  const halfedges = new Int32Array(indices.length).fill(-1);
  const open = new Map<number, number>();
  const count = Math.max(1, vertices.length);

  for (let e = 0; e < indices.length; e++) {
    const a = indices[e]!;
    const b = indices[e % 3 === 2 ? e - 2 : e + 1]!;
    const opposite = open.get(b * count + a);

    if (opposite !== undefined) {
      halfedges[e] = opposite;
      halfedges[opposite] = e;
      open.delete(b * count + a);
    } else {
      open.set(a * count + b, e);
    }
  }

  return { vertices, triangles: indices, halfedges, hull: new Uint32Array(0), skippedVertices: [] };
}
