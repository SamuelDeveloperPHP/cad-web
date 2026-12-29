import { segmentCircleIntersections } from "./intersections";
import type { Point2D } from "./types";

/**
 * Recorte de curvas e polígonos por um polígono qualquer (côncavo inclusive), usado no recorte de blocos e de
 * referências externas. Tudo é puro: as funções devolvem pedaços novos e não alteram a entrada.
 *
 * A fronteira do polígono conta como dentro: um segmento que corre sobre a aresta é mantido.
 */

const EPSILON = 1e-9;
const TWO_PI = Math.PI * 2;

export type Segment2D = readonly [Point2D, Point2D];

/** Pedaço de arco: de `from` até `to`, em radianos medidos a partir do início do arco, no sentido do arco (0 ≤ from < to ≤ sweep). */
export type ArcInterval = Readonly<{ from: number; to: number }>;

function distance(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function samePoint(a: Point2D, b: Point2D, tolerance = 1e-7): boolean {
  return Math.abs(a.x - b.x) <= tolerance && Math.abs(a.y - b.y) <= tolerance;
}

export function polygonArea(points: ReadonlyArray<Point2D>): number {
  let sum = 0;

  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]!;
    const next = points[(index + 1) % points.length]!;
    sum += current.x * next.y - next.x * current.y;
  }

  return sum / 2;
}

/** Distância do ponto ao segmento. */
function distanceToSegment(point: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;

  if (lengthSquared === 0) {
    return distance(point, a);
  }

  const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared));

  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));
}

/** O ponto está dentro do polígono ou sobre a borda (a tolerância é a distância à borda). */
export function pointInsideOrOnPolygon(point: Point2D, polygon: ReadonlyArray<Point2D>, tolerance = 1e-7): boolean {
  let inside = false;

  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index, index += 1) {
    const a = polygon[index]!;
    const b = polygon[previous]!;

    if (distanceToSegment(point, a, b) <= tolerance) {
      return true;
    }

    if (a.y > point.y !== b.y > point.y && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }

  return inside;
}

/** Parâmetros t (0..1) em que o segmento a→b cruza a borda do polígono, mais os vértices da borda que caem sobre o segmento. */
function boundaryParameters(a: Point2D, b: Point2D, polygon: ReadonlyArray<Point2D>): number[] {
  const parameters: number[] = [];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;

  for (let index = 0; index < polygon.length; index += 1) {
    const p = polygon[index]!;
    const q = polygon[(index + 1) % polygon.length]!;
    const ex = q.x - p.x;
    const ey = q.y - p.y;
    const denominator = dx * ey - dy * ex;

    if (Math.abs(denominator) > EPSILON * Math.max(1, Math.sqrt(lengthSquared) * Math.hypot(ex, ey))) {
      const t = ((p.x - a.x) * ey - (p.y - a.y) * ex) / denominator;
      const u = ((p.x - a.x) * dy - (p.y - a.y) * dx) / denominator;

      if (t > 0 && t < 1 && u >= -EPSILON && u <= 1 + EPSILON) {
        parameters.push(t);
      }

      continue;
    }

    // Paralelos: se colineares, os vértices da aresta que caem sobre o segmento dividem o segmento.
    if (lengthSquared > 0 && distanceToSegment(p, a, b) <= 1e-9 && distanceToSegment(q, a, b) <= 1e-9) {
      for (const vertex of [p, q]) {
        const t = ((vertex.x - a.x) * dx + (vertex.y - a.y) * dy) / lengthSquared;

        if (t > 0 && t < 1) {
          parameters.push(t);
        }
      }
    }
  }

  return parameters;
}

/** Pedaços do segmento a→b que estão dentro do polígono (ou sobre a borda). */
export function clipSegmentToPolygon(a: Point2D, b: Point2D, polygon: ReadonlyArray<Point2D>): Segment2D[] {
  if (polygon.length < 3) {
    return [];
  }

  const breaks = [0, ...boundaryParameters(a, b, polygon).sort((left, right) => left - right), 1];
  const pieces: Segment2D[] = [];
  let startT: number | null = null;
  let lastTo = 0;

  for (let index = 0; index + 1 < breaks.length; index += 1) {
    const from = breaks[index]!;
    const to = breaks[index + 1]!;

    if (to - from <= 1e-12) {
      continue;
    }

    const middleT = (from + to) / 2;
    const inside = pointInsideOrOnPolygon({ x: a.x + middleT * (b.x - a.x), y: a.y + middleT * (b.y - a.y) }, polygon);

    if (inside) {
      startT ??= from;
    } else if (startT !== null) {
      pieces.push([pointAt(a, b, startT), pointAt(a, b, lastTo)]);
      startT = null;
    }

    lastTo = to;
  }

  if (startT !== null) {
    pieces.push([pointAt(a, b, startT), pointAt(a, b, lastTo)]);
  }

  return pieces;
}

function pointAt(a: Point2D, b: Point2D, t: number): Point2D {
  if (t <= 0) {
    return a;
  }

  if (t >= 1) {
    return b;
  }

  return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
}

/**
 * Pedaços de uma polilinha que ficam dentro do polígono. Os trechos contínuos viram uma polilinha só; numa polilinha
 * fechada, o pedaço que atravessa o primeiro vértice é unido.
 */
export function clipPolylineToPolygon(points: ReadonlyArray<Point2D>, closed: boolean, polygon: ReadonlyArray<Point2D>): Point2D[][] {
  const count = points.length;

  if (count < 2 || polygon.length < 3) {
    return [];
  }

  const segments = closed ? count : count - 1;
  const pieces: Point2D[][] = [];
  let current: Point2D[] | null = null;
  const startsAtFirst: boolean[] = [];

  for (let index = 0; index < segments; index += 1) {
    const from = points[index]!;
    const to = points[(index + 1) % count]!;

    for (const [start, end] of clipSegmentToPolygon(from, to, polygon)) {
      if (current !== null && samePoint(current[current.length - 1]!, start)) {
        current.push(end);
      } else {
        current = [start, end];
        pieces.push(current);
        startsAtFirst.push(index === 0 && samePoint(start, points[0]!));
      }
    }
  }

  if (closed && pieces.length > 1) {
    const first = pieces[0]!;
    const last = pieces[pieces.length - 1]!;

    if (startsAtFirst[0] === true && samePoint(last[last.length - 1]!, first[0]!)) {
      pieces[pieces.length - 1] = [...last, ...first.slice(1)];
      pieces.shift();
    }
  }

  return pieces;
}

/** Ângulo normalizado em [0, 2π). */
function normalizeAngle(angle: number): number {
  const normalized = angle % TWO_PI;

  return normalized < 0 ? normalized + TWO_PI : normalized;
}

/**
 * Pedaços de um arco (centro, raio, ângulo inicial e varredura `sweep` > 0 no sentido `direction`: +1 = ângulo crescendo,
 * −1 = decrescendo) que ficam dentro do polígono, como intervalos de varredura a partir do início do arco.
 */
export function clipArcToPolygon(center: Point2D, radius: number, startAngle: number, sweep: number, direction: 1 | -1, polygon: ReadonlyArray<Point2D>): ArcInterval[] {
  if (polygon.length < 3 || radius <= 0 || sweep <= 0) {
    return [];
  }

  const breaks = [0, sweep];

  for (let index = 0; index < polygon.length; index += 1) {
    const p = polygon[index]!;
    const q = polygon[(index + 1) % polygon.length]!;

    for (const point of segmentCircleIntersections(p, q, center, radius, 1e-9)) {
      const angle = Math.atan2(point.y - center.y, point.x - center.x);
      const along = direction > 0 ? normalizeAngle(angle - startAngle) : normalizeAngle(startAngle - angle);

      if (along > 1e-9 && along < sweep - 1e-9) {
        breaks.push(along);
      }
    }
  }

  breaks.sort((left, right) => left - right);

  const intervals: ArcInterval[] = [];

  for (let index = 0; index + 1 < breaks.length; index += 1) {
    const from = breaks[index]!;
    const to = breaks[index + 1]!;

    if (to - from <= 1e-9) {
      continue;
    }

    const angle = startAngle + direction * ((from + to) / 2);
    const middle = { x: center.x + radius * Math.cos(angle), y: center.y + radius * Math.sin(angle) };

    if (!pointInsideOrOnPolygon(middle, polygon)) {
      continue;
    }

    const last = intervals[intervals.length - 1];

    if (last !== undefined && Math.abs(last.to - from) <= 1e-9) {
      intervals[intervals.length - 1] = { from: last.from, to };
    } else {
      intervals.push({ from, to });
    }
  }

  return intervals;
}

// ---------------------------------------------------------------------------------------------------
// Polígono contra polígono

/** Recorta um polígono (qualquer, côncavo inclusive) contra um polígono convexo, pelo método de Sutherland–Hodgman. */
export function clipPolygonToConvex(subject: ReadonlyArray<Point2D>, convex: ReadonlyArray<Point2D>): Point2D[] {
  if (subject.length < 3 || convex.length < 3) {
    return [];
  }

  const counterClockwise = polygonArea(convex) >= 0 ? convex : [...convex].reverse();
  let output: Point2D[] = [...subject];

  for (let index = 0; index < counterClockwise.length && output.length > 0; index += 1) {
    const a = counterClockwise[index]!;
    const b = counterClockwise[(index + 1) % counterClockwise.length]!;
    const side = (point: Point2D) => (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x);
    const input = output;
    output = [];

    for (let position = 0; position < input.length; position += 1) {
      const current = input[position]!;
      const previous = input[(position + input.length - 1) % input.length]!;
      const currentSide = side(current);
      const previousSide = side(previous);
      const currentInside = currentSide >= -1e-12;
      const previousInside = previousSide >= -1e-12;

      if (currentInside) {
        if (!previousInside) {
          output.push(crossing(previous, current, previousSide, currentSide));
        }

        output.push(current);
      } else if (previousInside) {
        output.push(crossing(previous, current, previousSide, currentSide));
      }
    }
  }

  // Tira vértices repetidos em sequência.
  const cleaned = output.filter((point, position) => !samePoint(point, output[(position + output.length - 1) % output.length]!, 1e-10));

  return cleaned.length >= 3 && Math.abs(polygonArea(cleaned)) > 1e-12 ? cleaned : [];
}

function crossing(a: Point2D, b: Point2D, sideA: number, sideB: number): Point2D {
  const t = sideA / (sideA - sideB);

  return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
}

function isConvex(polygon: ReadonlyArray<Point2D>): boolean {
  let sign = 0;

  for (let index = 0; index < polygon.length; index += 1) {
    const a = polygon[index]!;
    const b = polygon[(index + 1) % polygon.length]!;
    const c = polygon[(index + 2) % polygon.length]!;
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);

    if (Math.abs(cross) <= 1e-12) {
      continue;
    }

    const current = cross > 0 ? 1 : -1;

    if (sign !== 0 && current !== sign) {
      return false;
    }

    sign = current;
  }

  return true;
}

/** Triangulação por "corte de orelhas" de um polígono simples (qualquer orientação). */
function triangulate(polygon: ReadonlyArray<Point2D>): number[][] {
  const indices = polygon.map((_, index) => index);

  if (polygonArea(polygon) < 0) {
    indices.reverse();
  }

  const triangles: number[][] = [];
  let guard = indices.length * indices.length + 10;

  while (indices.length > 3 && guard > 0) {
    guard -= 1;
    let clipped = false;

    for (let position = 0; position < indices.length; position += 1) {
      const previous = indices[(position + indices.length - 1) % indices.length]!;
      const current = indices[position]!;
      const next = indices[(position + 1) % indices.length]!;
      const a = polygon[previous]!;
      const b = polygon[current]!;
      const c = polygon[next]!;
      const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);

      if (cross <= 1e-12) {
        continue;
      }

      const containsOther = indices.some((other) => {
        if (other === previous || other === current || other === next) {
          return false;
        }

        const p = polygon[other]!;
        const d1 = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
        const d2 = (c.x - b.x) * (p.y - b.y) - (c.y - b.y) * (p.x - b.x);
        const d3 = (a.x - c.x) * (p.y - c.y) - (a.y - c.y) * (p.x - c.x);

        return d1 >= -1e-12 && d2 >= -1e-12 && d3 >= -1e-12;
      });

      if (!containsOther) {
        triangles.push([previous, current, next]);
        indices.splice(position, 1);
        clipped = true;
        break;
      }
    }

    if (!clipped) {
      // Polígono degenerado (vértices colineares ou quase auto-intersectante): sai do que sobrou como um leque.
      break;
    }
  }

  if (indices.length >= 3) {
    for (let position = 1; position + 1 < indices.length; position += 1) {
      triangles.push([indices[0]!, indices[position]!, indices[position + 1]!]);
    }
  }

  return triangles;
}

/**
 * Divide um polígono simples em poucas peças convexas (triangulação e junção de peças vizinhas enquanto a junção
 * continua convexa, como no algoritmo de Hertel–Mehlhorn). O polígono já convexo volta como está.
 */
export function convexDecomposition(polygon: ReadonlyArray<Point2D>): Point2D[][] {
  if (polygon.length < 3) {
    return [];
  }

  if (isConvex(polygon)) {
    return [[...polygon]];
  }

  let parts = triangulate(polygon);
  let merged = true;

  while (merged) {
    merged = false;

    outer: for (let first = 0; first < parts.length; first += 1) {
      for (let second = first + 1; second < parts.length; second += 1) {
        const joined = joinAlongSharedEdge(parts[first]!, parts[second]!);

        if (joined !== null && isConvex(joined.map((index) => polygon[index]!))) {
          parts = parts.filter((_, position) => position !== first && position !== second);
          parts.push(joined);
          merged = true;
          break outer;
        }
      }
    }
  }

  return parts.map((part) => part.map((index) => polygon[index]!));
}

// Une duas peças que dividem uma aresta (percorrida em sentidos opostos); null se não dividem nenhuma.
function joinAlongSharedEdge(a: ReadonlyArray<number>, b: ReadonlyArray<number>): number[] | null {
  for (let i = 0; i < a.length; i += 1) {
    const from = a[i]!;
    const to = a[(i + 1) % a.length]!;

    for (let j = 0; j < b.length; j += 1) {
      if (b[j] === to && b[(j + 1) % b.length] === from) {
        // Percorre `a` de `to` até `from` e fecha com os vértices de `b` entre `from` e `to`.
        const result: number[] = [];

        for (let k = 1; k <= a.length; k += 1) {
          result.push(a[(i + k) % a.length]!);
        }

        for (let k = 2; k < b.length; k += 1) {
          result.push(b[(j + k) % b.length]!);
        }

        return result;
      }
    }
  }

  return null;
}

/**
 * Recorta um polígono simples contra outro (qualquer). Devolve as peças do polígono que ficam dentro, cada uma um
 * polígono simples; peças de uma divisão convexa do recorte podem dividir arestas (a união é exatamente a interseção).
 */
export function clipPolygonToPolygon(subject: ReadonlyArray<Point2D>, clip: ReadonlyArray<Point2D>): Point2D[][] {
  const pieces: Point2D[][] = [];

  for (const part of convexDecomposition(clip)) {
    const clipped = clipPolygonToConvex(subject, part);

    if (clipped.length >= 3) {
      pieces.push(clipped);
    }
  }

  return pieces;
}
