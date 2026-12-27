import { fitPointsToBezierChain, type BezierChain } from "./spline";
import { tinTriangle, type TinSurface } from "./tin";
import type { Point2D } from "./types";

/**
 * Curvas de nível por "marching triangles" sobre a superfície TIN, encadeamento em polilinhas, simplificação,
 * rótulos de cota (com interrupção da linha) e ajuste em spline. Funções puras; não conhecem o documento.
 */

export type ContourLine = Readonly<{
  elevation: number;
  points: ReadonlyArray<Point2D>;
  closed: boolean;
}>;

export type ContourOptions = Readonly<{
  // Equidistância das curvas, na unidade da cota.
  interval: number;
  // Cota de referência das curvas (por padrão 0): curvas em base + k·intervalo.
  base?: number;
  // Faixa de cotas; por padrão a da superfície.
  minElevation?: number;
  maxElevation?: number;
}>;

/** Cotas das curvas que a superfície atravessa. */
export function contourLevels(minZ: number, maxZ: number, options: ContourOptions): number[] {
  const interval = options.interval;

  if (!(interval > 0) || !Number.isFinite(minZ) || !Number.isFinite(maxZ)) {
    return [];
  }

  const base = options.base ?? 0;
  const lower = Math.max(minZ, options.minElevation ?? -Infinity);
  const upper = Math.min(maxZ, options.maxElevation ?? Infinity);
  const first = Math.ceil((lower - base) / interval - 1e-9);
  const last = Math.floor((upper - base) / interval + 1e-9);
  const levels: number[] = [];

  // Trava de segurança: equidistância absurda para a faixa de cotas geraria milhões de curvas.
  if (last - first > 100_000) {
    return levels;
  }

  for (let k = first; k <= last; k++) {
    levels.push(roundLevel(base + k * interval, interval));
  }

  return levels;
}

function roundLevel(value: number, interval: number): number {
  const digits = Math.max(0, Math.min(12, 3 - Math.floor(Math.log10(interval))));

  return Number(value.toFixed(digits));
}

/** Menor e maior cota dos triângulos da superfície. */
export function surfaceElevationRange(surface: TinSurface): { min: number; max: number } | null {
  let min = Infinity;
  let max = -Infinity;

  for (const t of surface.triangleIds) {
    for (const vertex of tinTriangle(surface.tin, t)) {
      if (vertex.z < min) min = vertex.z;
      if (vertex.z > max) max = vertex.z;
    }
  }

  return min === Infinity ? null : { min, max };
}

type LevelSegments = {
  // Cada segmento liga duas arestas da malha (chave = índiceMenor * n + índiceMaior) em ordem de varredura.
  from: number[];
  to: number[];
};

/**
 * Gera as curvas de nível da superfície. Cada cota produz polilinhas abertas (que terminam na borda da malha)
 * ou fechadas. Vértices exatamente na cota são tratados como ligeiramente acima, o que evita segmentos
 * degenerados e garante curvas topologicamente consistentes.
 */
export function generateContours(surface: TinSurface, options: ContourOptions): ContourLine[] {
  const range = surfaceElevationRange(surface);

  if (range === null) {
    return [];
  }

  const levels = contourLevels(range.min, range.max, options);

  if (levels.length === 0) {
    return [];
  }

  const { tin } = surface;
  const vertexCount = tin.vertices.length;
  const interval = options.interval;
  const firstLevel = levels[0]!;
  const bySlot = new Map<number, LevelSegments>();
  const epsilon = Math.max(interval * 1e-9, 1e-12);

  const edgeKey = (a: number, b: number): number => (a < b ? a * vertexCount + b : b * vertexCount + a);

  for (const t of surface.triangleIds) {
    const i0 = tin.triangles[t * 3]!;
    const i1 = tin.triangles[t * 3 + 1]!;
    const i2 = tin.triangles[t * 3 + 2]!;
    const z0 = tin.vertices[i0]!.z;
    const z1 = tin.vertices[i1]!.z;
    const z2 = tin.vertices[i2]!.z;
    const zMin = Math.min(z0, z1, z2);
    const zMax = Math.max(z0, z1, z2);
    // Índices das cotas (em relação ao primeiro nível) cobertas por este triângulo.
    const kFirst = Math.max(0, Math.ceil((zMin - firstLevel) / interval - 1e-9));
    const kLast = Math.min(levels.length - 1, Math.floor((zMax - firstLevel) / interval + 1e-9));

    for (let k = kFirst; k <= kLast; k++) {
      const level = levels[k]!;
      // Vértice "acima" quando z ≥ cota (com leve folga a favor de "acima").
      const a0 = z0 >= level - epsilon;
      const a1 = z1 >= level - epsilon;
      const a2 = z2 >= level - epsilon;

      if (a0 === a1 && a1 === a2) {
        continue;
      }

      // A aresta que separa um vértice isolado dos outros dois: o segmento liga as duas arestas que o tocam.
      const crossing: number[] = [];

      if (a0 !== a1) crossing.push(edgeKey(i0, i1));
      if (a1 !== a2) crossing.push(edgeKey(i1, i2));
      if (a2 !== a0) crossing.push(edgeKey(i2, i0));

      if (crossing.length !== 2) {
        continue;
      }

      let slot = bySlot.get(k);

      if (slot === undefined) {
        slot = { from: [], to: [] };
        bySlot.set(k, slot);
      }

      slot.from.push(crossing[0]!);
      slot.to.push(crossing[1]!);
    }
  }

  const lines: ContourLine[] = [];

  for (const [k, slot] of [...bySlot.entries()].sort((a, b) => a[0] - b[0])) {
    const level = levels[k]!;

    lines.push(...chainSegments(slot, level, tin.vertices, vertexCount));
  }

  return lines;
}

function crossingPoint(key: number, level: number, vertices: TinSurface["tin"]["vertices"], vertexCount: number): Point2D {
  const hi = key % vertexCount;
  const lo = (key - hi) / vertexCount;
  const a = vertices[lo]!;
  const b = vertices[hi]!;
  const span = b.z - a.z;
  // Com cotas iguais (aresta rente à curva) o ponto fica no meio; o encadeamento não depende dele.
  const t = Math.abs(span) < 1e-15 ? 0.5 : Math.min(1, Math.max(0, (level - a.z) / span));

  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function chainSegments(slot: LevelSegments, level: number, vertices: TinSurface["tin"]["vertices"], vertexCount: number): ContourLine[] {
  const count = slot.from.length;
  // Cada aresta cruzada pertence a no máximo dois segmentos (os dois triângulos que a compartilham).
  const adjacency = new Map<number, number[]>();

  for (let i = 0; i < count; i++) {
    for (const key of [slot.from[i]!, slot.to[i]!]) {
      const list = adjacency.get(key);

      if (list === undefined) {
        adjacency.set(key, [i]);
      } else {
        list.push(i);
      }
    }
  }

  const used = new Uint8Array(count);
  const result: ContourLine[] = [];

  const walk = (startSegment: number, startKey: number): number[] => {
    // Percorre a cadeia saindo de `startKey` pelo segmento `startSegment`.
    const keys: number[] = [startKey];
    let segment = startSegment;
    let key = startKey;

    for (;;) {
      used[segment] = 1;
      const next = slot.from[segment] === key ? slot.to[segment]! : slot.from[segment]!;

      keys.push(next);
      key = next;

      const candidates = adjacency.get(key)!;
      const following = candidates.find((candidate) => used[candidate] === 0);

      if (following === undefined) {
        return keys;
      }

      segment = following;
    }
  };

  // Primeiro as cadeias abertas: começam em arestas cruzadas por um único segmento (borda da malha).
  for (const [key, list] of adjacency) {
    if (list.length === 1 && used[list[0]!] === 0) {
      const keys = walk(list[0]!, key);

      result.push({ elevation: level, points: keys.map((k) => crossingPoint(k, level, vertices, vertexCount)), closed: false });
    }
  }

  // O que sobrar são laços fechados.
  for (let i = 0; i < count; i++) {
    if (used[i] === 0) {
      const keys = walk(i, slot.from[i]!);

      // O último ponto repete o primeiro: fecha o laço.
      keys.pop();
      result.push({ elevation: level, points: keys.map((k) => crossingPoint(k, level, vertices, vertexCount)), closed: true });
    }
  }

  return result.filter((line) => line.points.length >= (line.closed ? 3 : 2));
}

// ------------------------------------------------------------------------------------------------
// Simplificação, comprimento e rótulos
// ------------------------------------------------------------------------------------------------

function distanceToSegment(point: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length2 = dx * dx + dy * dy;

  if (length2 === 0) {
    return Math.hypot(point.x - a.x, point.y - a.y);
  }

  const t = Math.min(1, Math.max(0, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length2));

  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));
}

/** Douglas-Peucker para uma polilinha aberta (iterativo, sem recursão profunda). */
function simplifyOpen(points: ReadonlyArray<Point2D>, tolerance: number): Point2D[] {
  if (points.length <= 2 || tolerance <= 0) {
    return [...points];
  }

  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: Array<readonly [number, number]> = [[0, points.length - 1]];

  while (stack.length > 0) {
    const [from, to] = stack.pop()!;
    let worst = -1;
    let worstDistance = 0;

    for (let i = from + 1; i < to; i++) {
      const distance = distanceToSegment(points[i]!, points[from]!, points[to]!);

      if (distance > worstDistance) {
        worstDistance = distance;
        worst = i;
      }
    }

    if (worst !== -1 && worstDistance > tolerance) {
      keep[worst] = 1;
      stack.push([from, worst], [worst, to]);
    }
  }

  return points.filter((_, index) => keep[index] === 1);
}

/** Simplifica uma curva aberta ou fechada com tolerância de desvio (mesma unidade das coordenadas). */
export function simplifyContour(points: ReadonlyArray<Point2D>, closed: boolean, tolerance: number): Point2D[] {
  if (!closed) {
    return simplifyOpen(points, tolerance);
  }

  if (points.length <= 3 || tolerance <= 0) {
    return [...points];
  }

  // Laço: divide no ponto mais distante do primeiro para não perder a "quina" do início.
  let far = 0;
  let farDistance = -1;

  for (let i = 1; i < points.length; i++) {
    const distance = Math.hypot(points[i]!.x - points[0]!.x, points[i]!.y - points[0]!.y);

    if (distance > farDistance) {
      farDistance = distance;
      far = i;
    }
  }

  const first = simplifyOpen(points.slice(0, far + 1), tolerance);
  const second = simplifyOpen([...points.slice(far), points[0]!], tolerance);
  const merged = [...first, ...second.slice(1, -1)];

  return merged.length >= 3 ? merged : [...points];
}

export function polylineLength(points: ReadonlyArray<Point2D>, closed: boolean): number {
  let total = 0;

  for (let i = 1; i < points.length; i++) {
    total += Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y);
  }

  if (closed && points.length > 1) {
    total += Math.hypot(points[0]!.x - points[points.length - 1]!.x, points[0]!.y - points[points.length - 1]!.y);
  }

  return total;
}

export type ContourLabel = Readonly<{
  position: Point2D;
  // Ângulo da linha de base em radianos no mundo (Y para baixo), já girado para o texto ficar legível.
  angle: number;
}>;

export type ContourLabelPlan = Readonly<{
  // Pedaços da curva depois de abrir os vãos dos rótulos (um só pedaço, com o `closed` original, se não houver rótulo).
  pieces: ReadonlyArray<Readonly<{ points: ReadonlyArray<Point2D>; closed: boolean }>>;
  labels: ReadonlyArray<ContourLabel>;
}>;

export type ContourLabelOptions = Readonly<{
  // Distância entre rótulos ao longo da curva; o primeiro vai a meia distância do começo.
  spacing: number;
  // Largura do vão aberto na linha para o texto.
  gap: number;
  // Curvas mais curtas que isto não recebem rótulo.
  minLength?: number;
}>;

function pointAtDistance(points: ReadonlyArray<Point2D>, cumulative: ReadonlyArray<number>, distance: number): { point: Point2D; angle: number; segment: number } {
  let segment = 1;

  while (segment < cumulative.length - 1 && cumulative[segment]! < distance) {
    segment++;
  }

  const from = points[segment - 1]!;
  const to = points[segment]!;
  const length = cumulative[segment]! - cumulative[segment - 1]!;
  const t = length === 0 ? 0 : (distance - cumulative[segment - 1]!) / length;

  return { point: { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t }, angle: Math.atan2(to.y - from.y, to.x - from.x), segment };
}

/** Mantém o ângulo entre −90° e +90° (texto de pé para quem lê). */
export function uprightAngle(angle: number): number {
  let normalized = angle;

  while (normalized > Math.PI / 2 + 1e-9) normalized -= Math.PI;
  while (normalized <= -Math.PI / 2 + 1e-9) normalized += Math.PI;

  return normalized;
}

/**
 * Planeja rótulos numa curva: posições espaçadas, ângulo do texto na tangente e os vãos na linha.
 * Os rótulos só caem em trechos razoavelmente retos (a corda do vão não pode se afastar muito da curva).
 */
export function planContourLabels(line: ContourLine, options: ContourLabelOptions): ContourLabelPlan {
  const points = line.closed ? [...line.points, line.points[0]!] : [...line.points];
  const cumulative = [0];

  for (let i = 1; i < points.length; i++) {
    cumulative.push(cumulative[i - 1]! + Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y));
  }

  const total = cumulative[cumulative.length - 1]!;
  const minLength = options.minLength ?? options.gap * 2.5;
  const unlabeled: ContourLabelPlan = { pieces: [{ points: line.points, closed: line.closed }], labels: [] };

  if (!(options.spacing > 0) || !(options.gap > 0) || total < Math.max(minLength, options.gap * 1.5)) {
    return unlabeled;
  }

  // Centros candidatos dos rótulos.
  const centers: number[] = [];

  for (let at = options.spacing / 2; at + options.gap / 2 < total - (line.closed ? 0 : options.gap / 2); at += options.spacing) {
    if (!line.closed && (at - options.gap / 2 < options.gap * 0.25 || at + options.gap / 2 > total - options.gap * 0.25)) {
      continue;
    }

    centers.push(at);
  }

  const accepted: Array<{ center: number; label: ContourLabel }> = [];

  for (const center of centers) {
    const start = center - options.gap / 2;
    const end = center + options.gap / 2;
    const a = pointAtDistance(points, cumulative, Math.max(0, start));
    const b = pointAtDistance(points, cumulative, Math.min(total, end));
    const middle = pointAtDistance(points, cumulative, center);
    const chord = Math.hypot(b.point.x - a.point.x, b.point.y - a.point.y);

    // Trecho muito curvo: a corda fica bem menor que o arco; não rotula ali.
    if (chord < (end - Math.max(0, start)) * 0.9) {
      continue;
    }

    const angle = Math.atan2(b.point.y - a.point.y, b.point.x - a.point.x);

    accepted.push({ center, label: { position: middle.point, angle: uprightAngle(angle) } });
  }

  if (accepted.length === 0) {
    return unlabeled;
  }

  // Corta a polilinha nos vãos, mantendo a ordem.
  const pieces: Array<{ points: Point2D[]; closed: boolean }> = [];
  const gaps = accepted.map(({ center }) => [Math.max(0, center - options.gap / 2), Math.min(total, center + options.gap / 2)] as const);
  let cursor = 0;

  const slice = (from: number, to: number): Point2D[] => {
    const result: Point2D[] = [pointAtDistance(points, cumulative, from).point];

    for (let i = 1; i < points.length - 1; i++) {
      if (cumulative[i]! > from + 1e-12 && cumulative[i]! < to - 1e-12) {
        result.push(points[i]!);
      }
    }

    result.push(pointAtDistance(points, cumulative, to).point);

    return result;
  };

  for (const [gapStart, gapEnd] of gaps) {
    if (gapStart - cursor > 1e-9) {
      pieces.push({ points: slice(cursor, gapStart), closed: false });
    }

    cursor = gapEnd;
  }

  if (total - cursor > 1e-9) {
    pieces.push({ points: slice(cursor, total), closed: false });
  }

  // Num laço, o último pedaço continua no primeiro: junta-os para não deixar uma emenda falsa.
  if (line.closed && pieces.length >= 2 && gaps[0]![0] > 1e-9 && gaps[gaps.length - 1]![1] < total - 1e-9) {
    const last = pieces.pop()!;
    const first = pieces.shift()!;

    pieces.push({ points: [...last.points, ...first.points.slice(1)], closed: false });
  }

  return { pieces: pieces.filter((piece) => piece.points.length >= 2), labels: accepted.map((entry) => entry.label) };
}

/** Ajuste em spline cúbica (C2) que passa pelos pontos, já como cadeia de Béziers. */
export function contourToBezier(points: ReadonlyArray<Point2D>, closed: boolean): BezierChain {
  return fitPointsToBezierChain(points, closed);
}

/** Caixa envolvente de várias curvas (para o resumo da geração). */
export function contourBounds(lines: ReadonlyArray<ContourLine>): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const line of lines) {
    for (const p of line.points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }

  return minX === Infinity ? null : { minX, minY, maxX, maxY };
}
