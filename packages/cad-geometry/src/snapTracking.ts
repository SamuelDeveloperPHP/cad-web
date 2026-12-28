import { nearestPointOnArc, arcEndPoint, arcStartPoint } from "./arc";
import { projectPointOnSegment } from "./distance";
import { intersectPrimitives, type IntersectPrimitive } from "./intersections";
import type { Point2D } from "./types";
import { distance } from "./vector";

/**
 * Rastreamento dos snaps de extensão, paralelo e interseção aparente. Como no AutoCAD, eles dependem do que o cursor
 * já tocou: passar por uma extremidade a "adquire" (para a extensão) e passar sobre uma linha ou um arco o marca (para
 * o paralelo e a interseção aparente). Tudo são funções puras; quem guarda a memória é o serviço de snap.
 */

export type TrackingEdge =
  | Readonly<{ entityId: string; kind: "segment"; a: Point2D; b: Point2D }>
  | Readonly<{ entityId: string; kind: "arc"; type: "arc"; center: Point2D; radius: number; startAngle: number; endAngle: number; clockwise: boolean }>
  | Readonly<{ entityId: string; kind: "circle"; center: Point2D; radius: number }>;

export type TrackedExtension = Readonly<{
  edge: Extract<TrackingEdge, { kind: "segment" | "arc" }>;
  // Extremidade adquirida: início ou fim da aresta.
  end: "start" | "end";
}>;

export type SnapTracking = Readonly<{
  extensions: ReadonlyArray<TrackedExtension>;
  edges: ReadonlyArray<TrackingEdge>;
}>;

export const EMPTY_SNAP_TRACKING: SnapTracking = Object.freeze({ extensions: [], edges: [] });
export const MAX_TRACKED_EXTENSIONS = 4;
export const MAX_TRACKED_EDGES = 2;

const EPSILON = 1e-9;

export function trackingEdgePoint(extension: TrackedExtension): Point2D {
  const { edge, end } = extension;

  if (edge.kind === "segment") {
    return end === "start" ? edge.a : edge.b;
  }

  return end === "start" ? arcStartPoint(edge) : arcEndPoint(edge);
}

function edgeKey(edge: TrackingEdge): string {
  return edge.kind === "segment"
    ? `${edge.entityId}:s:${edge.a.x},${edge.a.y}:${edge.b.x},${edge.b.y}`
    : `${edge.entityId}:${edge.kind}:${edge.center.x},${edge.center.y}:${edge.radius}`;
}

function distanceToEdge(edge: TrackingEdge, point: Point2D): number {
  if (edge.kind === "segment") {
    return distance(point, projectPointOnSegment(point, edge.a, edge.b).point);
  }

  if (edge.kind === "arc") {
    return distance(point, nearestPointOnArc(point, edge));
  }

  return Math.abs(distance(point, edge.center) - edge.radius);
}

// Acrescenta no fim (o mais recente), sem repetir, descartando os mais antigos.
function remember<T>(list: ReadonlyArray<T>, item: T, key: (value: T) => string, limit: number): ReadonlyArray<T> {
  const id = key(item);

  if (list.length > 0 && key(list[list.length - 1]!) === id) {
    return list;
  }

  return [...list.filter((value) => key(value) !== id), item].slice(-limit);
}

/** O que o cursor adquire ao passar: extremidades (extensão) e arestas (paralelo e interseção aparente). */
export function acquireSnapTracking(
  previous: SnapTracking,
  edges: ReadonlyArray<TrackingEdge>,
  point: Point2D,
  // Alcance do cursor, em unidades do desenho.
  tolerance: number
): SnapTracking {
  let extensions = previous.extensions;
  let tracked = previous.edges;
  let nearest: { edge: TrackingEdge; distance: number } | null = null;

  for (const edge of edges) {
    if (edge.kind !== "circle") {
      for (const end of ["start", "end"] as const) {
        if (distance(point, trackingEdgePoint({ edge, end })) <= tolerance) {
          extensions = remember(extensions, { edge, end }, (value) => `${edgeKey(value.edge)}:${value.end}`, MAX_TRACKED_EXTENSIONS);
        }
      }
    }

    const away = distanceToEdge(edge, point);

    if (away <= tolerance && (nearest === null || away < nearest.distance)) {
      nearest = { edge, distance: away };
    }
  }

  if (nearest !== null) {
    tracked = remember(tracked, nearest.edge, edgeKey, MAX_TRACKED_EDGES);
  }

  return extensions === previous.extensions && tracked === previous.edges ? previous : { extensions, edges: tracked };
}

export type TrackingPoint = Readonly<{
  point: Point2D;
  entityId: string;
  // Caminhos tracejados que explicam o ponto na tela.
  guides: ReadonlyArray<ReadonlyArray<Point2D>>;
}>;

const angleOf = (center: Point2D, point: Point2D) => Math.atan2(point.y - center.y, point.x - center.x);

// Diferença angular pelo caminho mais curto, em (-π, π].
function angleDelta(from: number, to: number): number {
  let delta = (to - from) % (2 * Math.PI);
  if (delta > Math.PI) delta -= 2 * Math.PI;
  if (delta <= -Math.PI) delta += 2 * Math.PI;
  return delta;
}

function arcPath(center: Point2D, radius: number, from: number, delta: number): ReadonlyArray<Point2D> {
  const steps = Math.max(2, Math.ceil(Math.abs(delta) / (Math.PI / 36)));
  return Array.from({ length: steps + 1 }, (_, index) => {
    const angle = from + (delta * index) / steps;
    return { x: center.x + radius * Math.cos(angle), y: center.y + radius * Math.sin(angle) };
  });
}

/** O ponto do prolongamento de uma aresta adquirida sob o cursor; null se o cursor não está além daquela ponta. */
export function extensionPoint(extension: TrackedExtension, point: Point2D, tolerance: number): TrackingPoint | null {
  const { edge, end } = extension;
  const tip = trackingEdgePoint(extension);

  if (edge.kind === "segment") {
    const other = end === "start" ? edge.b : edge.a;
    const length = distance(other, tip);

    if (length <= EPSILON) return null;

    const direction = { x: (tip.x - other.x) / length, y: (tip.y - other.y) / length };
    const along = (point.x - tip.x) * direction.x + (point.y - tip.y) * direction.y;

    if (along <= tolerance) return null;

    const projected = { x: tip.x + direction.x * along, y: tip.y + direction.y * along };
    return { point: projected, entityId: edge.entityId, guides: [[tip, projected]] };
  }

  const reach = distance(point, edge.center);

  if (reach <= EPSILON) return null;

  const projected = {
    x: edge.center.x + ((point.x - edge.center.x) * edge.radius) / reach,
    y: edge.center.y + ((point.y - edge.center.y) * edge.radius) / reach
  };
  const other = trackingEdgePoint({ edge, end: end === "start" ? "end" : "start" });
  const angle = angleOf(edge.center, projected);
  const tipAngle = angleOf(edge.center, tip);

  // Só fora do próprio arco, além da ponta adquirida (mais perto dela que da outra).
  if (
    distance(nearestPointOnArc(projected, edge), projected) <= edge.radius * 1e-9
    || distance(projected, tip) <= tolerance
    || Math.abs(angleDelta(tipAngle, angle)) > Math.abs(angleDelta(angleOf(edge.center, other), angle))
  ) {
    return null;
  }

  return { point: projected, entityId: edge.entityId, guides: [arcPath(edge.center, edge.radius, tipAngle, angleDelta(tipAngle, angle))] };
}

/** O ponto sob o cursor no caminho paralelo a um segmento marcado, a partir do ponto de referência do desenho. */
export function parallelPoint(edge: TrackingEdge, reference: Point2D, point: Point2D, tolerance: number): TrackingPoint | null {
  if (edge.kind !== "segment") return null;

  const length = distance(edge.a, edge.b);

  if (length <= EPSILON) return null;

  const direction = { x: (edge.b.x - edge.a.x) / length, y: (edge.b.y - edge.a.y) / length };
  // A referência sobre a própria reta do segmento é prolongamento, não paralela.
  const offset = Math.abs((reference.x - edge.a.x) * direction.y - (reference.y - edge.a.y) * direction.x);
  const along = (point.x - reference.x) * direction.x + (point.y - reference.y) * direction.y;

  if (offset <= length * 1e-9 || Math.abs(along) <= tolerance) return null;

  const projected = { x: reference.x + direction.x * along, y: reference.y + direction.y * along };
  return { point: projected, entityId: edge.entityId, guides: [[reference, projected], [edge.a, edge.b]] };
}

// Interseções das retas e círculos que contêm as duas arestas.
function extendedIntersections(first: TrackingEdge, second: TrackingEdge): ReadonlyArray<Point2D> {
  if (first.kind === "segment" && second.kind === "segment") {
    const r = { x: first.b.x - first.a.x, y: first.b.y - first.a.y };
    const s = { x: second.b.x - second.a.x, y: second.b.y - second.a.y };
    const cross = r.x * s.y - r.y * s.x;

    if (Math.abs(cross) <= 1e-12 * Math.hypot(r.x, r.y) * Math.hypot(s.x, s.y)) return [];

    const t = ((second.a.x - first.a.x) * s.y - (second.a.y - first.a.y) * s.x) / cross;
    return [{ x: first.a.x + r.x * t, y: first.a.y + r.y * t }];
  }

  // Segmento × círculo: um segmento comprido o bastante para cobrir o círculo inteiro.
  const whole = (edge: TrackingEdge, other: TrackingEdge): IntersectPrimitive => {
    if (edge.kind !== "segment") return { kind: "circle", center: edge.center, radius: edge.radius };

    const length = distance(edge.a, edge.b);
    const circle = other as Exclude<TrackingEdge, { kind: "segment" }>;
    const factor = length <= EPSILON ? 0 : (distance(edge.a, circle.center) + 2 * circle.radius + length) / length;
    const d = { x: (edge.b.x - edge.a.x) * factor, y: (edge.b.y - edge.a.y) * factor };
    return { kind: "segment", a: { x: edge.a.x - d.x, y: edge.a.y - d.y }, b: { x: edge.a.x + d.x, y: edge.a.y + d.y } };
  };

  return intersectPrimitives(whole(first, second), whole(second, first));
}

// Caminho tracejado da aresta até o ponto: do extremo mais próximo (reta) ou pelo círculo (arco).
function guideTo(edge: TrackingEdge, point: Point2D): ReadonlyArray<Point2D> {
  if (edge.kind === "segment") {
    return [distance(edge.a, point) < distance(edge.b, point) ? edge.a : edge.b, point];
  }

  if (edge.kind === "circle") return [point, point];

  const start = arcStartPoint(edge);
  const end = arcEndPoint(edge);
  const tip = distance(start, point) < distance(end, point) ? start : end;
  const from = angleOf(edge.center, tip);
  return arcPath(edge.center, edge.radius, from, angleDelta(from, angleOf(edge.center, point)));
}

/** Onde as duas arestas se cruzariam se prolongadas (interseções que já existem ficam com o snap de interseção). */
export function apparentIntersectionPoints(first: TrackingEdge, second: TrackingEdge): ReadonlyArray<TrackingPoint> {
  return extendedIntersections(first, second)
    .filter((point) => {
      const slack = 1e-7 * Math.max(1, Math.abs(point.x), Math.abs(point.y));
      return distanceToEdge(first, point) > slack || distanceToEdge(second, point) > slack;
    })
    .map((point) => ({
      point,
      entityId: `${first.entityId}×${second.entityId}`,
      guides: [guideTo(first, point), guideTo(second, point)].filter((path) => distance(path[0]!, path[path.length - 1]!) > EPSILON)
    }));
}

/** As arestas em que uma extensão ou uma interseção aparente pode se apoiar, sem repetição. */
export function trackedEdgeList(tracking: SnapTracking): ReadonlyArray<TrackingEdge> {
  const unique = new Map<string, TrackingEdge>();

  for (const edge of [...tracking.extensions.map((extension) => extension.edge), ...tracking.edges]) {
    unique.set(edgeKey(edge), edge);
  }

  return [...unique.values()];
}
