import { buildTin, tinInCircle, tinOrientation, type SurveyVertex, type Tin } from "./tin";

/**
 * Triangulação com linhas de quebra (Delaunay com restrições).
 *
 * Cada trecho de uma linha de quebra passa a ser obrigatoriamente uma aresta da malha. Antes de triangular, os
 * trechos são divididos onde se cruzam e onde passam por um ponto; depois, as arestas que cortam um trecho são
 * trocadas ("flips") até ele aparecer, e a condição de Delaunay é restaurada nas demais.
 */

export type ConstrainedTinOptions = Readonly<{
  // Distância em planta abaixo da qual dois vértices são o mesmo ponto.
  duplicateTolerance?: number;
  // Diferença de cota acima da qual dois valores para o mesmo lugar contam como conflito.
  elevationTolerance?: number;
}>;

export type ConstrainedTin = Readonly<{
  tin: Tin;
  // Arestas obrigatórias (índices de vértice), na ordem em que entraram.
  constrainedEdges: ReadonlyArray<readonly [number, number]>;
  // Trechos que não puderam virar aresta (geometria degenerada).
  failedSegments: number;
  // Cruzamentos entre linhas de quebra (cada um virou um vértice).
  intersections: number;
  // Lugares com duas cotas diferentes (vale a do ponto ou a média no cruzamento).
  elevationConflicts: number;
  // Pontos repetidos em planta na lista de entrada (vale o primeiro).
  duplicatePoints: number;
}>;

type Segment = { a: number; b: number };

export function buildConstrainedTin(
  vertices: ReadonlyArray<SurveyVertex>,
  breaklines: ReadonlyArray<ReadonlyArray<SurveyVertex>>,
  options: ConstrainedTinOptions = {}
): ConstrainedTin {
  const tolerance = options.duplicateTolerance ?? 1e-6;
  const zTolerance = options.elevationTolerance ?? 0.01;

  if (breaklines.every((line) => line.length < 2)) {
    const tin = buildTin(vertices, { duplicateTolerance: tolerance });

    return { tin, constrainedEdges: [], failedSegments: 0, intersections: 0, elevationConflicts: 0, duplicatePoints: tin.skippedVertices.length };
  }

  const points: SurveyVertex[] = [];
  const cell = Math.max(tolerance, 1e-12) * 4;
  const buckets = new Map<string, number[]>();
  let elevationConflicts = 0;

  // Devolve o índice do vértice no lugar pedido, criando-o quando não há nenhum.
  const vertexFor = (vertex: SurveyVertex): number => {
    const cx = Math.floor(vertex.x / cell);
    const cy = Math.floor(vertex.y / cell);

    for (let gx = cx - 1; gx <= cx + 1; gx++) {
      for (let gy = cy - 1; gy <= cy + 1; gy++) {
        for (const index of buckets.get(`${gx},${gy}`) ?? []) {
          const other = points[index]!;

          if (Math.abs(other.x - vertex.x) <= tolerance && Math.abs(other.y - vertex.y) <= tolerance) {
            if (Math.abs(other.z - vertex.z) > zTolerance) elevationConflicts++;
            return index;
          }
        }
      }
    }

    const key = `${cx},${cy}`;
    const bucket = buckets.get(key);
    if (bucket === undefined) buckets.set(key, [points.length]);
    else bucket.push(points.length);
    points.push(vertex);
    return points.length - 1;
  };

  const finite = (vertex: SurveyVertex): boolean => Number.isFinite(vertex.x) && Number.isFinite(vertex.y) && Number.isFinite(vertex.z);

  let duplicatePoints = 0;

  for (const vertex of vertices) {
    if (!finite(vertex)) continue;

    const size = points.length;
    vertexFor(vertex);
    if (points.length === size) duplicatePoints++;
  }

  let segments: Segment[] = [];

  for (const line of breaklines) {
    let previous = -1;

    for (const vertex of line) {
      if (!finite(vertex)) continue;

      const index = vertexFor(vertex);

      if (previous >= 0 && previous !== index) segments.push({ a: previous, b: index });
      previous = index;
    }
  }

  const crossing = splitAtIntersections(points, segments, vertexFor, zTolerance);
  segments = splitAtVertices(points, crossing.segments, tolerance);
  elevationConflicts += crossing.conflicts;

  const base = buildTin(points, { duplicateTolerance: tolerance / 4 });
  const mesh = new Mesh(base);
  const constrained = new Set<string>();
  const constrainedEdges: Array<readonly [number, number]> = [];
  let failedSegments = 0;

  for (const { a, b } of segments) {
    const key = edgeKey(a, b);

    if (constrained.has(key)) continue;

    if (mesh.enforce(a, b, constrained)) {
      constrained.add(key);
      constrainedEdges.push([a, b]);
    } else {
      failedSegments++;
    }
  }

  return {
    tin: { ...base, triangles: mesh.triangles, halfedges: mesh.halfedges },
    constrainedEdges,
    failedSegments,
    intersections: crossing.count,
    elevationConflicts,
    duplicatePoints
  };
}

const edgeKey = (a: number, b: number): string => (a < b ? `${a}:${b}` : `${b}:${a}`);

/** Divide os trechos que se cruzam no meio, criando um vértice em cada cruzamento. */
function splitAtIntersections(
  points: ReadonlyArray<SurveyVertex>,
  segments: ReadonlyArray<Segment>,
  vertexFor: (vertex: SurveyVertex) => number,
  zTolerance: number
): { segments: Segment[]; count: number; conflicts: number } {
  const cuts: Array<Array<{ t: number; vertex: number }>> = segments.map(() => []);
  const boxes = segments.map(({ a, b }, index) => {
    const p = points[a]!;
    const q = points[b]!;

    return { index, minX: Math.min(p.x, q.x), maxX: Math.max(p.x, q.x), minY: Math.min(p.y, q.y), maxY: Math.max(p.y, q.y) };
  });
  boxes.sort((m, n) => m.minX - n.minX);

  let count = 0;
  let conflicts = 0;

  for (let i = 0; i < boxes.length; i++) {
    const first = boxes[i]!;

    for (let j = i + 1; j < boxes.length && boxes[j]!.minX <= first.maxX; j++) {
      const second = boxes[j]!;

      if (second.minY > first.maxY || second.maxY < first.minY) continue;

      const s = segments[first.index]!;
      const r = segments[second.index]!;

      if (s.a === r.a || s.a === r.b || s.b === r.a || s.b === r.b) continue;

      const p = points[s.a]!;
      const p2 = points[s.b]!;
      const q = points[r.a]!;
      const q2 = points[r.b]!;
      const dx = p2.x - p.x;
      const dy = p2.y - p.y;
      const ex = q2.x - q.x;
      const ey = q2.y - q.y;
      const denominator = dx * ey - dy * ex;

      if (Math.abs(denominator) <= 1e-12 * (Math.hypot(dx, dy) * Math.hypot(ex, ey))) continue;

      const t = ((q.x - p.x) * ey - (q.y - p.y) * ex) / denominator;
      const u = ((q.x - p.x) * dy - (q.y - p.y) * dx) / denominator;

      // Toques nas pontas ficam para a divisão por vértice.
      if (t <= 1e-9 || t >= 1 - 1e-9 || u <= 1e-9 || u >= 1 - 1e-9) continue;

      const z1 = p.z + (p2.z - p.z) * t;
      const z2 = q.z + (q2.z - q.z) * u;

      if (Math.abs(z1 - z2) > zTolerance) conflicts++;

      const vertex = vertexFor({ x: p.x + dx * t, y: p.y + dy * t, z: (z1 + z2) / 2 });
      cuts[first.index]!.push({ t, vertex });
      cuts[second.index]!.push({ t: u, vertex });
      count++;
    }
  }

  return { segments: applyCuts(segments, cuts), count, conflicts };
}

/** Divide os trechos que passam por cima de um vértice. */
function splitAtVertices(points: ReadonlyArray<SurveyVertex>, segments: ReadonlyArray<Segment>, tolerance: number): Segment[] {
  const order = points.map((_, index) => index).sort((a, b) => points[a]!.x - points[b]!.x);
  const xs = order.map((index) => points[index]!.x);
  const cuts = segments.map(({ a, b }) => {
    const p = points[a]!;
    const q = points[b]!;
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    const length2 = dx * dx + dy * dy;
    const length = Math.sqrt(length2);
    const minX = Math.min(p.x, q.x) - tolerance;
    const maxX = Math.max(p.x, q.x) + tolerance;
    const found: Array<{ t: number; vertex: number }> = [];
    let low = 0;
    let high = xs.length;

    while (low < high) {
      const middle = (low + high) >> 1;
      if (xs[middle]! < minX) low = middle + 1;
      else high = middle;
    }

    for (let i = low; i < xs.length && xs[i]! <= maxX; i++) {
      const vertex = order[i]!;

      if (vertex === a || vertex === b) continue;

      const v = points[vertex]!;
      const t = ((v.x - p.x) * dx + (v.y - p.y) * dy) / length2;

      if (t <= 0 || t >= 1) continue;

      if (Math.abs((v.x - p.x) * dy - (v.y - p.y) * dx) / length <= tolerance) found.push({ t, vertex });
    }

    return found;
  });

  return applyCuts(segments, cuts);
}

function applyCuts(segments: ReadonlyArray<Segment>, cuts: ReadonlyArray<Array<{ t: number; vertex: number }>>): Segment[] {
  const result: Segment[] = [];

  segments.forEach((segment, index) => {
    let previous = segment.a;

    for (const cut of [...cuts[index]!].sort((m, n) => m.t - n.t)) {
      if (cut.vertex !== previous) result.push({ a: previous, b: cut.vertex });
      previous = cut.vertex;
    }

    if (previous !== segment.b) result.push({ a: previous, b: segment.b });
  });

  return result;
}

const nextEdge = (e: number): number => e - (e % 3) + ((e + 1) % 3);
const prevEdge = (e: number): number => e - (e % 3) + ((e + 2) % 3);

/** Malha mutável por semiarestas, usada só para impor as arestas obrigatórias. */
class Mesh {
  readonly triangles: Uint32Array;
  readonly halfedges: Int32Array;
  private readonly points: ReadonlyArray<SurveyVertex>;
  // Uma semiaresta que sai de cada vértice (−1 = vértice fora da malha).
  private readonly vertexEdge: Int32Array;

  constructor(tin: Tin) {
    this.points = tin.vertices;
    this.triangles = tin.triangles.slice();
    this.halfedges = tin.halfedges.slice();
    this.vertexEdge = new Int32Array(tin.vertices.length).fill(-1);

    for (let e = 0; e < this.triangles.length; e++) this.vertexEdge[this.triangles[e]!] = e;
  }

  private outgoing(vertex: number): number[] {
    const start = this.vertexEdge[vertex]!;

    if (start < 0) return [];

    const result: number[] = [];
    let e = start;

    do {
      result.push(e);
      e = this.halfedges[prevEdge(e)]!;
    } while (e !== -1 && e !== start && result.length <= this.triangles.length);

    if (e === -1) {
      // Vértice na borda: percorre também no outro sentido.
      e = start;

      while (this.halfedges[e]! !== -1 && result.length <= this.triangles.length) {
        e = nextEdge(this.halfedges[e]!);
        result.push(e);
      }
    }

    return result;
  }

  private findEdge(u: number, v: number): number {
    for (const e of this.outgoing(u)) {
      if (this.triangles[nextEdge(e)] === v) return e;
      if (this.triangles[prevEdge(e)] === v) return prevEdge(e);
    }

    return -1;
  }

  private side(a: number, b: number, c: number): number {
    const p = this.points[a]!;
    const q = this.points[b]!;
    const r = this.points[c]!;

    return Math.sign(tinOrientation(p.x, p.y, q.x, q.y, r.x, r.y));
  }

  /** Verdadeiro quando os segmentos ab e cd se cruzam no interior dos dois. */
  private cross(a: number, b: number, c: number, d: number): boolean {
    if (a === c || a === d || b === c || b === d) return false;

    return this.side(a, b, c) * this.side(a, b, d) < 0 && this.side(c, d, a) * this.side(c, d, b) < 0;
  }

  private link(a: number, b: number): void {
    this.halfedges[a] = b;
    if (b !== -1) this.halfedges[b] = a;
  }

  /** Troca a diagonal do quadrilátero formado pela aresta `a` e a oposta; devolve a semiaresta da nova diagonal. */
  private flip(a: number): number {
    const b = this.halfedges[a]!;
    const ar = prevEdge(a);
    const bl = prevEdge(b);
    const p0 = this.triangles[ar]!;
    const p1 = this.triangles[bl]!;
    const hbl = this.halfedges[bl]!;
    const har = this.halfedges[ar]!;

    this.triangles[a] = p1;
    this.triangles[b] = p0;
    this.link(a, hbl);
    this.link(b, har);
    this.link(ar, bl);

    for (const base of [a - (a % 3), b - (b % 3)]) {
      for (let k = 0; k < 3; k++) this.vertexEdge[this.triangles[base + k]!] = base + k;
    }

    return ar;
  }

  private crossedEdges(u: number, v: number): Array<readonly [number, number]> | null {
    let edge = -1;

    for (const e of this.outgoing(u)) {
      if (this.cross(u, v, this.triangles[nextEdge(e)]!, this.triangles[prevEdge(e)]!)) {
        edge = nextEdge(e);
        break;
      }
    }

    if (edge < 0) return null;

    const crossed: Array<readonly [number, number]> = [];

    for (let guard = 0; guard <= this.triangles.length; guard++) {
      const from = this.triangles[edge]!;
      const to = this.triangles[nextEdge(edge)]!;
      const opposite = this.halfedges[edge]!;

      if (opposite < 0) return null;

      crossed.push([from, to]);
      const apex = this.triangles[prevEdge(opposite)]!;

      if (apex === v) return crossed;

      if (this.cross(u, v, from, apex)) edge = nextEdge(opposite);
      else if (this.cross(u, v, apex, to)) edge = prevEdge(opposite);
      else return null;
    }

    return null;
  }

  enforce(u: number, v: number, constrained: ReadonlySet<string>): boolean {
    if (this.vertexEdge[u]! < 0 || this.vertexEdge[v]! < 0) return false;
    if (this.findEdge(u, v) >= 0) return true;

    const queue = this.crossedEdges(u, v);

    if (queue === null || queue.some(([p, q]) => constrained.has(edgeKey(p, q)))) return false;

    const created: Array<[number, number]> = [];
    let guard = queue.length * queue.length * 4 + 1000;

    for (let index = 0; index < queue.length; index++) {
      if (--guard < 0) return false;

      const [p, q] = queue[index]!;
      const e = this.findEdge(p, q);

      if (e < 0 || this.halfedges[e]! < 0) continue;

      const r = this.triangles[prevEdge(e)]!;
      const s = this.triangles[prevEdge(this.halfedges[e]!)]!;

      // Quadrilátero não convexo: a troca fica para depois que os vizinhos mudarem.
      if (!this.cross(p, q, r, s)) {
        queue.push([p, q]);
        continue;
      }

      this.flip(e);

      if (this.cross(u, v, r, s)) queue.push([r, s]);
      else created.push([r, s]);
    }

    if (this.findEdge(u, v) < 0) return false;

    this.restore(created, new Set([...constrained, edgeKey(u, v)]));

    return true;
  }

  private restore(edges: Array<[number, number]>, constrained: ReadonlySet<string>): void {
    for (let pass = 0; pass < 32; pass++) {
      let changed = false;

      for (const edge of edges) {
        const [p, q] = edge;

        if (constrained.has(edgeKey(p, q))) continue;

        const e = this.findEdge(p, q);

        if (e < 0 || this.halfedges[e]! < 0) continue;

        const p0 = this.points[this.triangles[prevEdge(e)]!]!;
        const pr = this.points[this.triangles[e]!]!;
        const pl = this.points[this.triangles[nextEdge(e)]!]!;
        const oppositeVertex = this.triangles[prevEdge(this.halfedges[e]!)]!;
        const p1 = this.points[oppositeVertex]!;
        const r = this.triangles[prevEdge(e)]!;

        if (tinInCircle(p0.x, p0.y, pr.x, pr.y, pl.x, pl.y, p1.x, p1.y) && this.cross(p, q, r, oppositeVertex)) {
          this.flip(e);
          edge[0] = r;
          edge[1] = oppositeVertex;
          changed = true;
        }
      }

      if (!changed) return;
    }
  }
}
