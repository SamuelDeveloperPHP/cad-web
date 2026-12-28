import { pointInPolygon } from "./hatch";
import { tinFromTriangles, type SurveyVertex, type TinSurface } from "./tin";
import type { Point2D } from "./types";

/**
 * Plataforma de terraplanagem: um contorno fechado com cota de projeto (horizontal ou plano inclinado) e taludes
 * de corte e aterro que se apoiam no terreno. Matemática pura: sem documento, sem camadas, sem React.
 *
 * Método (talude por distância ao contorno): em cada ponto fora da plataforma, a superfície de corte sobe e a de
 * aterro desce a partir da cota do ponto mais próximo do contorno, com a razão H:V do talude (e bermas
 * opcionais). O terreno é "preso" entre as duas (`clamp`), mas só na região ligada à plataforma, que é achada
 * por propagação a partir dela. Nos cantos externos o talude vira cone; nos internos, os taludes se encontram.
 * A superfície final é uma malha regular (a cota é contínua, então o erro de volume é de segunda ordem na
 * resolução) e o volume contra o terreno sai da sobreposição exata das duas TINs (`surfaceVolume`).
 *
 * As coordenadas planas estão na unidade do desenho; `unitsPerMeter` converte para metros. Cotas, razões e
 * larguras de berma são sempre em metros.
 */

export type PlatformBench = Readonly<{
  // Altura (m) de talude entre uma berma e a seguinte.
  every: number;
  // Largura (m) da berma, na horizontal.
  width: number;
}>;

export type PlatformSlope = Readonly<{
  // Horizontal por 1 vertical (1,5 = 1,5H:1V).
  ratio: number;
  bench?: PlatformBench;
}>;

/** Plano de projeto: cota (m) no ponto de referência e gradiente (m de cota por m na horizontal) em x e em y. */
export type PlatformPlane = Readonly<{
  reference: Point2D;
  elevation: number;
  gradientX: number;
  gradientY: number;
}>;

export type PlatformGradingInput = Readonly<{
  outline: ReadonlyArray<Point2D>;
  plane: PlatformPlane;
  cut: PlatformSlope;
  fill: PlatformSlope;
  // Cota (m) do terreno num ponto; null fora da área levantada.
  terrain(point: Point2D): number | null;
  unitsPerMeter: number;
  // Lado da malha (m).
  resolution: number;
  // Distância horizontal máxima (m) do talude ao contorno.
  maxReach: number;
  // Limite da área levantada (opcional): a malha não passa dele.
  terrainBounds?: Readonly<{ minX: number; minY: number; maxX: number; maxY: number }> | null;
  // Teto de nós da malha; acima dele a resolução é aumentada.
  maxNodes?: number;
}>;

export type PlatformLineKind = "cut" | "fill";

export type PlatformLine = Readonly<{
  points: ReadonlyArray<Point2D>;
  closed: boolean;
  kind: PlatformLineKind;
}>;

export type PlatformGradingStats = Readonly<{
  // Resolução efetivamente usada (m); maior que a pedida quando a malha estouraria o teto de nós.
  resolution: number;
  nodes: number;
  platformNodes: number;
  cutNodes: number;
  fillNodes: number;
  // Maiores alturas (m) de talude de corte e de aterro.
  maxCutHeight: number;
  maxFillHeight: number;
  // Taludes que não chegaram ao terreno: pela distância máxima, pelo fim da malha ou pelo fim do levantamento.
  openByReach: boolean;
  openByBorder: boolean;
  openByTerrain: boolean;
  // Nós da plataforma sem terreno levantado embaixo.
  platformWithoutTerrain: number;
}>;

export type PlatformGrading = Readonly<{
  surface: TinSurface;
  // Parte da superfície que é projeto (plataforma e taludes), sem a faixa de células de terreno natural em volta.
  design: TinSurface;
  // Linhas de pé (aterro) e de crista (corte) do talude, ou seja, onde ele encontra o terreno.
  daylight: ReadonlyArray<PlatformLine>;
  // Bordas das bermas (corte e aterro).
  benches: ReadonlyArray<PlatformLine>;
  stats: PlatformGradingStats;
}>;

const EPSILON_HEIGHT = 1e-4;

const UNVISITED = 0;
const PLATFORM = 1;
const CUT = 2;
const FILL = 3;
const FREE = 4;
const NO_TERRAIN = 5;

/** Cota (m) do plano de projeto no ponto. */
export function platformElevation(plane: PlatformPlane, point: Point2D, unitsPerMeter: number): number {
  return plane.elevation + (plane.gradientX * (point.x - plane.reference.x) + plane.gradientY * (point.y - plane.reference.y)) / unitsPerMeter;
}

/**
 * Plano que passa por três pontos com cota (cota em m). Devolve null se os pontos estão alinhados.
 */
export function planeFromPoints(a: SurveyVertex, b: SurveyVertex, c: SurveyVertex, unitsPerMeter: number): PlatformPlane | null {
  const det = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);

  if (Math.abs(det) < 1e-12) return null;

  const gx = ((b.z - a.z) * (c.y - a.y) - (c.z - a.z) * (b.y - a.y)) / det;
  const gy = ((c.z - a.z) * (b.x - a.x) - (b.z - a.z) * (c.x - a.x)) / det;

  // O gradiente acima é cota por unidade do desenho; passa a cota por metro na horizontal.
  return { reference: { x: a.x, y: a.y }, elevation: a.z, gradientX: gx * unitsPerMeter, gradientY: gy * unitsPerMeter };
}

/** Altura (m) de talude vencida a `distance` metros do contorno: com bermas, patamares horizontais entre trechos inclinados. */
export function slopeGain(slope: PlatformSlope, distance: number): number {
  if (distance <= 0) return 0;

  const bench = slope.bench;

  if (bench === undefined || !(bench.every > 0)) return distance / slope.ratio;

  const run = bench.every * slope.ratio;
  const cycle = run + Math.max(0, bench.width);
  const whole = Math.floor(distance / cycle);
  const rest = distance - whole * cycle;

  return whole * bench.every + Math.min(rest, run) / slope.ratio;
}

/** Distâncias (m) ao contorno em que as bermas começam e terminam, até `maxDistance`. */
export function benchDistances(slope: PlatformSlope, maxDistance: number): number[] {
  const bench = slope.bench;

  if (bench === undefined || !(bench.every > 0) || !(bench.width > 0)) return [];

  const run = bench.every * slope.ratio;
  const cycle = run + bench.width;
  const result: number[] = [];

  for (let n = 0; n * cycle + run < maxDistance; n++) {
    result.push(n * cycle + run, (n + 1) * cycle);
  }

  return result.filter((value) => value < maxDistance);
}

/** Tira o ponto de fechamento repetido e os pontos consecutivos iguais. */
export function normalizeOutline(points: ReadonlyArray<Point2D>): Point2D[] {
  const result: Point2D[] = [];

  for (const point of points) {
    const last = result[result.length - 1];

    if (last === undefined || Math.hypot(point.x - last.x, point.y - last.y) > 1e-9) result.push({ x: point.x, y: point.y });
  }

  while (result.length > 1 && Math.hypot(result[0]!.x - result[result.length - 1]!.x, result[0]!.y - result[result.length - 1]!.y) <= 1e-9) result.pop();

  return result;
}

function segmentsCross(a: Point2D, b: Point2D, c: Point2D, d: Point2D): boolean {
  const orient = (p: Point2D, q: Point2D, r: Point2D): number => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = orient(a, b, c);
  const d2 = orient(a, b, d);
  const d3 = orient(c, d, a);
  const d4 = orient(c, d, b);

  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** O contorno é um polígono simples (sem cruzamentos entre arestas)? */
export function isSimplePolygon(points: ReadonlyArray<Point2D>): boolean {
  const polygon = normalizeOutline(points);
  const n = polygon.length;

  if (n < 3) return false;

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      // Arestas vizinhas só dividem o vértice.
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;

      if (segmentsCross(polygon[i]!, polygon[(i + 1) % n]!, polygon[j]!, polygon[(j + 1) % n]!)) return false;
    }
  }

  return true;
}

export type OutlineNearest = Readonly<{ point: Point2D; distance: number }>;

/** Ponto do contorno mais próximo de `point` e a distância até ele (unidade do desenho). */
export function nearestOnOutline(outline: ReadonlyArray<Point2D>, point: Point2D): OutlineNearest {
  let best = Infinity;
  let bx = outline[0]!.x;
  let by = outline[0]!.y;

  for (let i = 0; i < outline.length; i++) {
    const a = outline[i]!;
    const b = outline[(i + 1) % outline.length]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length2 = dx * dx + dy * dy;
    const t = length2 <= 1e-18 ? 0 : Math.min(1, Math.max(0, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length2));
    const px = a.x + dx * t;
    const py = a.y + dy * t;
    const d2 = (point.x - px) ** 2 + (point.y - py) ** 2;

    if (d2 < best) {
      best = d2;
      bx = px;
      by = py;
    }
  }

  return { point: { x: bx, y: by }, distance: Math.sqrt(best) };
}

/** Menor parâmetro t (0..1) em que o segmento a→b cruza o contorno, ou null. */
function firstOutlineHit(outline: ReadonlyArray<Point2D>, a: Point2D, b: Point2D): number | null {
  let best: number | null = null;
  const rx = b.x - a.x;
  const ry = b.y - a.y;

  for (let i = 0; i < outline.length; i++) {
    const c = outline[i]!;
    const d = outline[(i + 1) % outline.length]!;
    const sx = d.x - c.x;
    const sy = d.y - c.y;
    const denominator = rx * sy - ry * sx;

    if (Math.abs(denominator) < 1e-18) continue;

    const t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / denominator;
    const u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / denominator;

    if (t >= -1e-9 && t <= 1 + 1e-9 && u >= -1e-9 && u <= 1 + 1e-9 && (best === null || t < best)) best = Math.min(1, Math.max(0, t));
  }

  return best;
}

type IsoVertex = { gx: number; gy: number; tag: number };
type IsoLine = { points: IsoVertex[]; closed: boolean };

type IsoOptions = Readonly<{
  // Células que podem gerar segmentos (padrão: todas).
  cellOk?(ix: number, iy: number): boolean;
  // Fração (0..1) do nó i0 ao nó i1 em que a linha cruza a aresta; padrão: interpolação linear.
  locate?(i0: number, i1: number, v0: number, v1: number): number;
  // Marca do cruzamento (guardada no vértice).
  tag?(i0: number, i1: number): number;
  // Descarta o segmento se devolver false (coordenadas em unidades de malha).
  keep?(ix: number, iy: number, ax: number, ay: number, bx: number, by: number): boolean;
}>;

// Pares de arestas ligados em cada caso do marching squares (bits: c0 = (0,0), c1 = (1,0), c2 = (1,1), c3 = (0,1);
// arestas: 0 = baixo, 1 = direita, 2 = cima, 3 = esquerda). Os casos 5 e 10 são tratados à parte (sela).
const SQUARE_CASES: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  [], [[3, 0]], [[0, 1]], [[3, 1]], [[1, 2]], [], [[0, 2]], [[3, 2]],
  [[2, 3]], [[0, 2]], [], [[1, 2]], [[3, 1]], [[0, 1]], [[3, 0]], []
];

/**
 * Linhas de nível zero de um campo escalar em malha regular (valor > 0 = "dentro"), encadeadas em polilinhas.
 * Nas selas, os nós "dentro" em diagonal ficam ligados (a mesma vizinhança de 8 da propagação).
 */
function isoLines(nx: number, ny: number, value: (index: number) => number, options: IsoOptions = {}): IsoLine[] {
  const adjacency = new Map<number, number[]>();
  const vertices = new Map<number, IsoVertex>();

  const edgeId = (edge: number, ix: number, iy: number): number => {
    switch (edge) {
      case 0: return (iy * nx + ix) * 2;
      case 1: return (iy * nx + ix + 1) * 2 + 1;
      case 2: return ((iy + 1) * nx + ix) * 2;
      default: return (iy * nx + ix) * 2 + 1;
    }
  };

  const vertexOf = (id: number): IsoVertex => {
    const cached = vertices.get(id);

    if (cached !== undefined) return cached;

    const node = id >> 1;
    const vertical = (id & 1) === 1;
    const i0 = node;
    const i1 = vertical ? node + nx : node + 1;
    const v0 = value(i0);
    const v1 = value(i1);
    const raw = options.locate !== undefined ? options.locate(i0, i1, v0, v1) : v0 === v1 ? 0.5 : v0 / (v0 - v1);
    const t = Math.min(1, Math.max(0, raw));
    const ix = node % nx;
    const iy = (node - ix) / nx;
    const vertex: IsoVertex = { gx: ix + (vertical ? 0 : t), gy: iy + (vertical ? t : 0), tag: options.tag !== undefined ? options.tag(i0, i1) : 0 };

    vertices.set(id, vertex);

    return vertex;
  };

  const link = (a: number, b: number): void => {
    (adjacency.get(a) ?? adjacency.set(a, []).get(a)!).push(b);
    (adjacency.get(b) ?? adjacency.set(b, []).get(b)!).push(a);
  };

  for (let iy = 0; iy < ny - 1; iy++) {
    for (let ix = 0; ix < nx - 1; ix++) {
      const n0 = iy * nx + ix;
      const v0 = value(n0);
      const v1 = value(n0 + 1);
      const v2 = value(n0 + nx + 1);
      const v3 = value(n0 + nx);
      const code = (v0 > 0 ? 1 : 0) | (v1 > 0 ? 2 : 0) | (v2 > 0 ? 4 : 0) | (v3 > 0 ? 8 : 0);

      if (code === 0 || code === 15) continue;
      if (options.cellOk !== undefined && !options.cellOk(ix, iy)) continue;

      let pairs: ReadonlyArray<readonly [number, number]> = SQUARE_CASES[code]!;

      if (code === 5) pairs = [[0, 1], [2, 3]];
      else if (code === 10) pairs = [[3, 0], [1, 2]];

      for (const [ea, eb] of pairs) {
        const a = edgeId(ea, ix, iy);
        const b = edgeId(eb, ix, iy);

        if (options.keep !== undefined) {
          const va = vertexOf(a);
          const vb = vertexOf(b);

          if (!options.keep(ix, iy, va.gx, va.gy, vb.gx, vb.gy)) continue;
        }

        link(a, b);
      }
    }
  }

  const lines: IsoLine[] = [];
  const seen = new Set<number>();

  const walk = (start: number): number[] => {
    const path: number[] = [start];
    seen.add(start);
    let current = start;

    for (;;) {
      const next = (adjacency.get(current) ?? []).find((candidate) => !seen.has(candidate));

      if (next === undefined) break;

      seen.add(next);
      path.push(next);
      current = next;
    }

    return path;
  };

  for (const [id, neighbors] of adjacency) {
    if (neighbors.length === 1 && !seen.has(id)) {
      lines.push({ points: walk(id).map(vertexOf), closed: false });
    }
  }

  for (const id of adjacency.keys()) {
    if (!seen.has(id)) {
      const path = walk(id);

      lines.push({ points: path.map(vertexOf), closed: path.length > 2 });
    }
  }

  return lines;
}

/** Divide uma linha em trechos de mesmo tipo (corte ou aterro); o ponto de troca pertence aos dois trechos. */
function splitByKind(line: IsoLine, toPoint: (vertex: IsoVertex) => Point2D): PlatformLine[] {
  const points = line.points;
  const n = points.length;

  if (n < 2) return [];

  const kindOf = (vertex: IsoVertex): PlatformLineKind => (vertex.tag === CUT ? "cut" : "fill");
  const segments = line.closed ? n : n - 1;
  // O trecho entre dois vértices leva o tipo do primeiro.
  const kinds = Array.from({ length: segments }, (_, index) => kindOf(points[index]!));

  if (new Set(kinds).size === 1) {
    return [{ points: points.map(toPoint), closed: line.closed, kind: kinds[0]! }];
  }

  // Laço misto: começa num ponto de troca para não partir um trecho ao meio.
  const start = line.closed ? kinds.findIndex((kind, index) => kind !== kinds[(index + segments - 1) % segments]) : 0;
  const result: PlatformLine[] = [];
  let run: Point2D[] = [toPoint(points[start]!)];
  let runKind = kinds[start]!;

  for (let step = 0; step < segments; step++) {
    const index = (start + step) % segments;
    const kind = kinds[index]!;

    if (kind !== runKind) {
      result.push({ points: run, closed: false, kind: runKind });
      run = [run[run.length - 1]!];
      runKind = kind;
    }

    run.push(toPoint(points[(index + 1) % n]!));
  }

  result.push({ points: run, closed: false, kind: runKind });

  return result;
}

/** Cria a malha final da plataforma com os taludes e devolve também as linhas de pé/crista e das bermas. */
export function gradePlatform(input: PlatformGradingInput): PlatformGrading {
  const upm = input.unitsPerMeter;
  const outline = normalizeOutline(input.outline);

  if (outline.length < 3) throw new Error("O contorno da plataforma precisa de 3 ou mais vértices.");
  if (!(upm > 0)) throw new Error("A unidade do desenho precisa ser positiva.");
  if (!(input.cut.ratio > 0) || !(input.fill.ratio > 0)) throw new Error("A razão H:V dos taludes precisa ser maior que zero.");
  if (!(input.resolution > 0)) throw new Error("A resolução da malha precisa ser maior que zero.");

  const reach = Math.max(0, input.maxReach);
  let step = input.resolution * upm;
  const box = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };

  for (const point of outline) {
    box.minX = Math.min(box.minX, point.x);
    box.maxX = Math.max(box.maxX, point.x);
    box.minY = Math.min(box.minY, point.y);
    box.maxY = Math.max(box.maxY, point.y);
  }

  const pad = reach * upm + 2 * step;
  const tb = input.terrainBounds ?? null;
  // A malha cobre o contorno e, em volta, o alcance dos taludes dentro da área levantada.
  const extent = {
    minX: Math.min(box.minX - 2 * step, tb !== null ? Math.max(box.minX - pad, tb.minX) : box.minX - pad),
    minY: Math.min(box.minY - 2 * step, tb !== null ? Math.max(box.minY - pad, tb.minY) : box.minY - pad),
    maxX: Math.max(box.maxX + 2 * step, tb !== null ? Math.min(box.maxX + pad, tb.maxX) : box.maxX + pad),
    maxY: Math.max(box.maxY + 2 * step, tb !== null ? Math.min(box.maxY + pad, tb.maxY) : box.maxY + pad)
  };
  const maxNodes = input.maxNodes ?? 3_000_000;
  const dims = (): [number, number] => [Math.floor((extent.maxX - extent.minX) / step) + 1, Math.floor((extent.maxY - extent.minY) / step) + 1];
  let [nx, ny] = dims();

  while (nx * ny > maxNodes) {
    step *= 1.25;
    [nx, ny] = dims();
  }

  const total = nx * ny;
  const state = new Uint8Array(total);
  const elevation = new Float64Array(total).fill(Number.NaN);
  const field = new Float64Array(total).fill(-1);
  const distanceMeters = new Float32Array(total).fill(Number.NaN);
  const worldX = (ix: number): number => extent.minX + ix * step;
  const worldY = (iy: number): number => extent.minY + iy * step;
  const position = (index: number): Point2D => ({ x: worldX(index % nx), y: worldY(Math.floor(index / nx)) });

  let platformNodes = 0;
  let cutNodes = 0;
  let fillNodes = 0;
  let maxCutHeight = 0;
  let maxFillHeight = 0;
  let openByReach = false;
  let openByBorder = false;
  let openByTerrain = false;
  let platformWithoutTerrain = 0;
  const platform: number[] = [];

  // 1. Nós dentro do contorno: cota do plano de projeto.
  const ixFrom = Math.max(0, Math.floor((box.minX - extent.minX) / step) - 1);
  const ixTo = Math.min(nx - 1, Math.ceil((box.maxX - extent.minX) / step) + 1);
  const iyFrom = Math.max(0, Math.floor((box.minY - extent.minY) / step) - 1);
  const iyTo = Math.min(ny - 1, Math.ceil((box.maxY - extent.minY) / step) + 1);

  for (let iy = iyFrom; iy <= iyTo; iy++) {
    for (let ix = ixFrom; ix <= ixTo; ix++) {
      const point = { x: worldX(ix), y: worldY(iy) };

      if (!pointInPolygon(point, outline)) continue;

      const index = iy * nx + ix;
      const design = platformElevation(input.plane, point, upm);
      const ground = input.terrain(point);

      state[index] = PLATFORM;
      elevation[index] = design;
      field[index] = Math.max(1e-6, ground === null ? 0 : Math.abs(ground - design));
      distanceMeters[index] = 0;
      platformNodes++;
      platform.push(index);

      if (ground === null) platformWithoutTerrain++;
    }
  }

  // 2. Propagação para fora: um nó é "do talude" quando o terreno passa da superfície de corte ou de aterro.
  const queue: number[] = [];

  const evaluate = (index: number): void => {
    const point = position(index);
    const ground = input.terrain(point);
    const nearest = nearestOnOutline(outline, point);
    const d = nearest.distance / upm;

    distanceMeters[index] = d;

    if (ground === null) {
      state[index] = NO_TERRAIN;
      field[index] = -1;
      openByTerrain = true;

      return;
    }

    const base = platformElevation(input.plane, nearest.point, upm);
    const cutSurface = base + slopeGain(input.cut, d);
    const fillSurface = base - slopeGain(input.fill, d);
    const excessCut = ground - cutSurface;
    const excessFill = fillSurface - ground;
    const excess = Math.max(excessCut, excessFill);

    if (excess > EPSILON_HEIGHT && d <= reach) {
      const isCut = excessCut >= excessFill;

      state[index] = isCut ? CUT : FILL;
      elevation[index] = isCut ? cutSurface : fillSurface;
      field[index] = excess;
      queue.push(index);

      if (isCut) {
        cutNodes++;
        maxCutHeight = Math.max(maxCutHeight, cutSurface - base);
      } else {
        fillNodes++;
        maxFillHeight = Math.max(maxFillHeight, base - fillSurface);
      }

      return;
    }

    state[index] = FREE;
    elevation[index] = ground;
    field[index] = Math.min(excess, -1e-9);

    if (excess > EPSILON_HEIGHT) openByReach = true;
  };

  const visitNeighbors = (index: number): void => {
    const ix = index % nx;
    const iy = (index - ix) / nx;

    if (ix === 0 || iy === 0 || ix === nx - 1 || iy === ny - 1) {
      openByBorder = openByBorder || state[index] === CUT || state[index] === FILL;
      return;
    }

    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const neighbor = index + dy * nx + dx;

        if (state[neighbor] === UNVISITED) evaluate(neighbor);
      }
    }
  };

  for (const index of platform) {
    const ix = index % nx;
    const iy = (index - ix) / nx;

    if (ix === 0 || iy === 0 || ix === nx - 1 || iy === ny - 1) continue;

    visitNeighbors(index);
  }

  for (let head = 0; head < queue.length; head++) {
    visitNeighbors(queue[head]!);
  }

  // 3. Malha: toda célula com algum canto na plataforma ou no talude e os quatro cantos com cota.
  const vertexIndex = new Int32Array(total).fill(-1);
  const vertices: SurveyVertex[] = [];
  const vertexAffected: boolean[] = [];
  const triangles: number[] = [];
  const affected = (index: number): boolean => state[index] === PLATFORM || state[index] === CUT || state[index] === FILL;
  const usable = (index: number): boolean => state[index] !== UNVISITED && state[index] !== NO_TERRAIN && Number.isFinite(elevation[index]!);

  const vertexFor = (index: number): number => {
    let id = vertexIndex[index]!;

    if (id < 0) {
      const point = position(index);

      id = vertices.length;
      vertices.push({ x: point.x, y: point.y, z: elevation[index]! });
      vertexAffected.push(affected(index));
      vertexIndex[index] = id;
    }

    return id;
  };

  for (let iy = 0; iy < ny - 1; iy++) {
    for (let ix = 0; ix < nx - 1; ix++) {
      const a = iy * nx + ix;
      const b = a + 1;
      const c = a + nx + 1;
      const d = a + nx;

      if (!(affected(a) || affected(b) || affected(c) || affected(d))) continue;
      if (!(usable(a) && usable(b) && usable(c) && usable(d))) continue;

      const ia = vertexFor(a);
      const ib = vertexFor(b);
      const ic = vertexFor(c);
      const id = vertexFor(d);

      // A diagonal liga os dois cantos de cotas mais próximas (acompanha melhor a quebra do talude).
      if (Math.abs(elevation[a]! - elevation[c]!) <= Math.abs(elevation[b]! - elevation[d]!)) {
        triangles.push(ia, ib, ic, ia, ic, id);
      } else {
        triangles.push(ia, ib, id, ib, ic, id);
      }
    }
  }

  const tin = tinFromTriangles(vertices, triangles);
  const surface: TinSurface = { tin, triangleIds: Uint32Array.from({ length: triangles.length / 3 }, (_, index) => index) };
  const designIds: number[] = [];

  for (let t = 0; t < triangles.length / 3; t++) {
    if (vertexAffected[triangles[t * 3]!]! && vertexAffected[triangles[t * 3 + 1]!]! && vertexAffected[triangles[t * 3 + 2]!]!) designIds.push(t);
  }

  const design: TinSurface = { tin, triangleIds: Uint32Array.from(designIds) };
  const toWorld = (vertex: IsoVertex): Point2D => ({ x: extent.minX + vertex.gx * step, y: extent.minY + vertex.gy * step });

  // 4. Linhas de pé e de crista: onde o campo (excesso do terreno sobre a superfície do talude) cruza zero.
  const daylightLines = isoLines(nx, ny, (index) => (affected(index) ? field[index]! : Math.min(field[index]!, -1e-9)), {
    locate(i0, i1, v0, v1) {
      const positive = v0 > 0 ? i0 : i1;
      const other = positive === i0 ? i1 : i0;

      // Sem terreno do outro lado, a linha fica no meio da aresta (e o talude é marcado como aberto).
      if (state[other] === NO_TERRAIN || state[other] === UNVISITED) return 0.5;

      const vp = positive === i0 ? v0 : v1;
      const vo = positive === i0 ? v1 : v0;
      let t = vp / (vp - vo);

      if (state[positive] === PLATFORM) {
        // Entre a plataforma e o terreno livre, a linha não passa de dentro do contorno.
        const hit = firstOutlineHit(outline, position(positive), position(other));

        if (hit !== null) t = Math.max(t, hit);
      }

      return positive === i0 ? t : 1 - t;
    },
    tag(i0, i1) {
      const positive = affected(i0) ? i0 : i1;
      const other = positive === i0 ? i1 : i0;

      if (state[positive] === CUT) return CUT;
      if (state[positive] === FILL) return FILL;

      // Plataforma encostada no terreno livre: corte se o terreno está acima do plano de projeto.
      return Number.isFinite(elevation[other]!) && elevation[other]! >= platformElevation(input.plane, position(other), upm) ? CUT : FILL;
    }
  });

  const daylight = daylightLines.flatMap((line) => splitByKind(line, toWorld));

  // 5. Bordas das bermas: linhas de distância constante ao contorno, dentro do talude de cada tipo.
  const benches: PlatformLine[] = [];

  for (const [kind, slope, code] of [["cut", input.cut, CUT], ["fill", input.fill, FILL]] as const) {
    let maxDistance = 0;

    for (let index = 0; index < total; index++) {
      if (state[index] === code) maxDistance = Math.max(maxDistance, distanceMeters[index]!);
    }

    for (const level of benchDistances(slope, maxDistance)) {
      const lines = isoLines(nx, ny, (index) => (Number.isFinite(distanceMeters[index]!) ? distanceMeters[index]! - level : -1), {
        cellOk(ix, iy) {
          const a = iy * nx + ix;

          return state[a] === code || state[a + 1] === code || state[a + nx] === code || state[a + nx + 1] === code;
        },
        keep(ix, iy, ax, ay, bx, by) {
          // Só o trecho dentro do talude: o campo de excesso, interpolado no meio do segmento, é positivo.
          const mx = (ax + bx) / 2;
          const my = (ay + by) / 2;
          const fx = Math.min(1, Math.max(0, mx - ix));
          const fy = Math.min(1, Math.max(0, my - iy));
          const base = iy * nx + ix;
          const corner = (index: number): number => (state[index] === code ? field[index]! : -1e-9);
          const value = corner(base) * (1 - fx) * (1 - fy) + corner(base + 1) * fx * (1 - fy) + corner(base + nx) * (1 - fx) * fy + corner(base + nx + 1) * fx * fy;

          return value > 0;
        }
      });

      for (const line of lines) {
        if (line.points.length >= 2) benches.push({ points: line.points.map(toWorld), closed: line.closed, kind });
      }
    }
  }

  return {
    surface,
    design,
    daylight,
    benches,
    stats: {
      resolution: step / upm,
      nodes: total,
      platformNodes,
      cutNodes,
      fillNodes,
      maxCutHeight,
      maxFillHeight,
      openByReach,
      openByBorder,
      openByTerrain,
      platformWithoutTerrain
    }
  };
}

/**
 * Traços de talude: de espaço em espaço ao longo da linha de pé/crista, um traço até o contorno da plataforma
 * (alternando traço inteiro e meio traço, como nas pranchas de terraplanagem).
 */
export function platformSlopeTicks(
  lines: ReadonlyArray<PlatformLine>,
  outline: ReadonlyArray<Point2D>,
  spacing: number
): Array<Readonly<{ from: Point2D; to: Point2D; kind: PlatformLineKind }>> {
  const result: Array<{ from: Point2D; to: Point2D; kind: PlatformLineKind }> = [];

  if (!(spacing > 0)) return result;

  const polygon = normalizeOutline(outline);

  for (const line of lines) {
    const points = line.closed ? [...line.points, line.points[0]!] : [...line.points];
    let carried = 0;
    let index = 0;

    for (let i = 0; i + 1 < points.length; i++) {
      const a = points[i]!;
      const b = points[i + 1]!;
      const length = Math.hypot(b.x - a.x, b.y - a.y);

      if (length <= 1e-12) continue;

      let along = spacing - carried;

      while (along <= length + 1e-9) {
        const t = Math.min(1, along / length);
        const origin = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
        const nearest = nearestOnOutline(polygon, origin).point;
        const factor = index % 2 === 0 ? 1 : 0.5;

        result.push({ from: origin, to: { x: origin.x + (nearest.x - origin.x) * factor, y: origin.y + (nearest.y - origin.y) * factor }, kind: line.kind });
        index++;
        along += spacing;
      }

      carried = length - (along - spacing);
    }
  }

  return result;
}

/** Perímetro (unidade do desenho) do contorno. */
export function outlineLength(outline: ReadonlyArray<Point2D>): number {
  const polygon = normalizeOutline(outline);

  return polygon.reduce((sum, point, index) => sum + Math.hypot(polygon[(index + 1) % polygon.length]!.x - point.x, polygon[(index + 1) % polygon.length]!.y - point.y), 0);
}
