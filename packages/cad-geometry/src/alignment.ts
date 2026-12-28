import { arcPointAtAngle, arcSweepAngle } from "./arc";
import type { Point2D } from "./types";

/**
 * Alinhamento (eixo): sequência contínua de retas e arcos percorrida do início ao fim. As distâncias são
 * exatas (os arcos não são aproximados por cordas).
 */

export type AlignmentSegment =
  | Readonly<{ type: "line"; start: Point2D; end: Point2D }>
  // Percorrido de startAngle até endAngle; `clockwise` segue a convenção do ArcEntity.
  | Readonly<{ type: "arc"; center: Point2D; radius: number; startAngle: number; endAngle: number; clockwise: boolean }>;

export function segmentStartPoint(segment: AlignmentSegment): Point2D {
  return segment.type === "line" ? segment.start : arcPointAtAngle(segment.center, segment.radius, segment.startAngle);
}

export function segmentEndPoint(segment: AlignmentSegment): Point2D {
  return segment.type === "line" ? segment.end : arcPointAtAngle(segment.center, segment.radius, segment.endAngle);
}

export function segmentLength(segment: AlignmentSegment): number {
  return segment.type === "line"
    ? Math.hypot(segment.end.x - segment.start.x, segment.end.y - segment.start.y)
    : segment.radius * arcSweepAngle(segment.startAngle, segment.endAngle, segment.clockwise);
}

export function reverseSegment(segment: AlignmentSegment): AlignmentSegment {
  return segment.type === "line"
    ? { type: "line", start: segment.end, end: segment.start }
    : { ...segment, startAngle: segment.endAngle, endAngle: segment.startAngle, clockwise: !segment.clockwise };
}

export function reverseAlignment(segments: ReadonlyArray<AlignmentSegment>): AlignmentSegment[] {
  return [...segments].reverse().map(reverseSegment);
}

/**
 * Une trechos soltos (um por entidade escolhida, cada um já em sequência) num eixo contínuo, na direção do
 * primeiro. Devolve null quando algum trecho não encosta nas pontas.
 */
export function chainAlignmentPieces(pieces: ReadonlyArray<ReadonlyArray<AlignmentSegment>>, tolerance: number): AlignmentSegment[] | null {
  const pending = pieces.filter((piece) => piece.length > 0).map((piece) => [...piece]);
  const first = pending.shift();

  if (first === undefined) return null;

  let chain = first;
  const touches = (a: Point2D, b: Point2D): boolean => Math.hypot(a.x - b.x, a.y - b.y) <= tolerance;

  while (pending.length > 0) {
    const head = segmentStartPoint(chain[0]!);
    const tail = segmentEndPoint(chain[chain.length - 1]!);
    let joined = false;

    for (let index = 0; index < pending.length && !joined; index++) {
      const piece = pending[index]!;
      const start = segmentStartPoint(piece[0]!);
      const end = segmentEndPoint(piece[piece.length - 1]!);

      if (touches(tail, start)) chain = chain.concat(piece);
      else if (touches(tail, end)) chain = chain.concat(reverseAlignment(piece));
      else if (touches(head, end)) chain = piece.concat(chain);
      else if (touches(head, start)) chain = reverseAlignment(piece).concat(chain);
      else continue;

      pending.splice(index, 1);
      joined = true;
    }

    if (!joined) return null;
  }

  return chain;
}

export function alignmentLength(segments: ReadonlyArray<AlignmentSegment>): number {
  return segments.reduce((total, segment) => total + segmentLength(segment), 0);
}

export type AlignmentPosition = Readonly<{
  point: Point2D;
  // Direção unitária de avanço.
  tangent: Point2D;
  // Normal unitária para a esquerda de quem avança (na tela, com o Y do mundo para baixo).
  left: Point2D;
}>;

function positionOnSegment(segment: AlignmentSegment, distance: number): AlignmentPosition {
  const length = segmentLength(segment);
  let point: Point2D;
  let tangent: Point2D;

  if (segment.type === "line") {
    const ratio = length > 0 ? distance / length : 0;
    tangent = length > 0 ? { x: (segment.end.x - segment.start.x) / length, y: (segment.end.y - segment.start.y) / length } : { x: 1, y: 0 };
    point = { x: segment.start.x + (segment.end.x - segment.start.x) * ratio, y: segment.start.y + (segment.end.y - segment.start.y) * ratio };
  } else {
    const direction = segment.clockwise ? 1 : -1;
    const angle = segment.startAngle + direction * (distance / segment.radius);
    point = arcPointAtAngle(segment.center, segment.radius, angle);
    tangent = { x: -Math.sin(angle) * direction, y: Math.cos(angle) * direction };
  }

  return { point, tangent, left: { x: tangent.y, y: -tangent.x } };
}

/** Posição a `distance` do início; fora do eixo, prende nas pontas. */
export function alignmentPointAt(segments: ReadonlyArray<AlignmentSegment>, distance: number): AlignmentPosition {
  let remaining = Math.max(0, distance);

  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index]!;
    const length = segmentLength(segment);

    if (remaining <= length || index === segments.length - 1) {
      return positionOnSegment(segment, Math.min(remaining, length));
    }

    remaining -= length;
  }

  return { point: { x: 0, y: 0 }, tangent: { x: 1, y: 0 }, left: { x: 0, y: -1 } };
}

export type AlignmentCurvature = Readonly<{
  // Raio do trecho (mesma unidade do desenho).
  radius: number;
  // Lado do centro da curva: −1 = esquerda de quem avança (afastamentos negativos), +1 = direita.
  centerSide: -1 | 1;
}>;

/** Curvatura do eixo a `distance` do início; null nas retas. */
export function alignmentCurvatureAt(segments: ReadonlyArray<AlignmentSegment>, distance: number): AlignmentCurvature | null {
  let remaining = Math.max(0, distance);

  for (let index = 0; index < segments.length; index++) {
    const segment = segments[index]!;
    const length = segmentLength(segment);

    if (remaining <= length || index === segments.length - 1) {
      if (segment.type === "line") return null;

      const position = positionOnSegment(segment, Math.min(remaining, length));
      const toCenter = { x: segment.center.x - position.point.x, y: segment.center.y - position.point.y };

      return { radius: segment.radius, centerSide: toCenter.x * position.left.x + toCenter.y * position.left.y > 0 ? -1 : 1 };
    }

    remaining -= length;
  }

  return null;
}

/** Distâncias (do início) das emendas entre trechos, sem o início e o fim. */
export function alignmentJointDistances(segments: ReadonlyArray<AlignmentSegment>): number[] {
  const joints: number[] = [];
  let total = 0;

  for (let index = 0; index < segments.length - 1; index++) {
    total += segmentLength(segments[index]!);
    joints.push(total);
  }

  return joints;
}

export type FlattenedAlignment = Readonly<{
  points: ReadonlyArray<Point2D>;
  // Distância exata ao longo do eixo de cada ponto.
  distances: ReadonlyArray<number>;
}>;

/** Pontos ao longo do eixo; nos arcos a corda não se afasta mais que `sagitta` da curva. */
export function flattenAlignment(segments: ReadonlyArray<AlignmentSegment>, sagitta: number): FlattenedAlignment {
  const points: Point2D[] = [];
  const distances: number[] = [];
  let total = 0;

  for (const segment of segments) {
    const length = segmentLength(segment);
    let pieces = 1;

    if (segment.type === "arc") {
      const sweep = length / segment.radius;
      const step = 2 * Math.acos(Math.max(-1, 1 - sagitta / segment.radius));
      pieces = Math.min(2000, Math.max(1, Math.ceil(sweep / Math.max(step, 1e-4))));
    }

    for (let k = points.length === 0 ? 0 : 1; k <= pieces; k++) {
      const distance = (length * k) / pieces;
      points.push(positionOnSegment(segment, distance).point);
      distances.push(total + distance);
    }

    total += length;
  }

  return { points, distances };
}
