import { arcPointAtAngle, arcSweepAngle } from "./arc";
import type { Point2D } from "./types";

/**
 * Alinhamento (eixo): sequência contínua de retas, arcos e transições em espiral (clotoide) percorrida do início
 * ao fim. As distâncias são exatas (os arcos e as espirais não são aproximados por cordas).
 */

/**
 * Espiral de transição (clotoide): a curvatura varia linearmente com a distância, de `startCurvature` a
 * `endCurvature` (1/unidade do desenho; positiva = vira à direita de quem avança, o rumo cresce no sentido horário
 * da tela). `heading` é o rumo (rad, atan2(y, x) do mundo) da tangente no início.
 */
export type SpiralSegment = Readonly<{
  type: "spiral";
  start: Point2D;
  heading: number;
  length: number;
  startCurvature: number;
  endCurvature: number;
}>;

export type AlignmentSegment =
  | Readonly<{ type: "line"; start: Point2D; end: Point2D }>
  // Percorrido de startAngle até endAngle; `clockwise` segue a convenção do ArcEntity.
  | Readonly<{ type: "arc"; center: Point2D; radius: number; startAngle: number; endAngle: number; clockwise: boolean }>
  | SpiralSegment;

// Quadratura de Gauss-Legendre de 8 pontos em [-1, 1].
const GAUSS_NODES = [0.1834346424956498, 0.525532409916329, 0.7966664774136267, 0.9602898564975363];
const GAUSS_WEIGHTS = [0.362683783378362, 0.3137066458778873, 0.2223810344533745, 0.1012285362903763];

/**
 * Integra a clotoide do início até `distance`: deslocamento (x, y) e rumo, tudo no referencial em que o rumo inicial é
 * `heading`. A integral de cos/sin de um polinômio do 2º grau é feita em painéis curtos (rotação máxima de 0,4 rad
 * cada), o que dá erro de arredondamento mesmo para espirais longas.
 */
function clothoidIntegral(startCurvature: number, endCurvature: number, length: number, heading: number, distance: number): Readonly<{ dx: number; dy: number; heading: number }> {
  const rate = length > 0 ? (endCurvature - startCurvature) / length : 0;
  const headingAt = (s: number): number => heading + startCurvature * s + (rate * s * s) / 2;
  const total = Math.abs(headingAt(distance) - heading);
  const panels = Math.max(1, Math.ceil(total / 0.4), Math.ceil(distance * Math.max(Math.abs(startCurvature), Math.abs(endCurvature)) / 0.4));
  const width = distance / panels;
  let dx = 0;
  let dy = 0;

  for (let panel = 0; panel < panels; panel++) {
    const middle = (panel + 0.5) * width;

    for (let k = 0; k < GAUSS_NODES.length; k++) {
      for (const sign of [-1, 1]) {
        const theta = headingAt(middle + sign * GAUSS_NODES[k]! * width * 0.5);
        dx += GAUSS_WEIGHTS[k]! * width * 0.5 * Math.cos(theta);
        dy += GAUSS_WEIGHTS[k]! * width * 0.5 * Math.sin(theta);
      }
    }
  }

  return { dx, dy, heading: headingAt(distance) };
}

/** Ponto, rumo e curvatura da espiral a `distance` do início dela. */
export function spiralPointAt(spiral: SpiralSegment, distance: number): Readonly<{ point: Point2D; heading: number; curvature: number }> {
  const s = Math.min(Math.max(distance, 0), spiral.length);
  const { dx, dy, heading } = clothoidIntegral(spiral.startCurvature, spiral.endCurvature, spiral.length, spiral.heading, s);
  const curvature = spiral.length > 0 ? spiral.startCurvature + ((spiral.endCurvature - spiral.startCurvature) * s) / spiral.length : spiral.startCurvature;

  return { point: { x: spiral.start.x + dx, y: spiral.start.y + dy }, heading, curvature };
}

/** Constantes clássicas da espiral que sai da reta e chega a um círculo de raio `radius` (referencial local: x ao longo da tangente, y para dentro da curva). */
export type SpiralConstants = Readonly<{
  // Ângulo de espiral: rotação total da tangente (Ls / 2R).
  theta: number;
  // Fim da espiral (SC) no referencial local.
  xs: number;
  ys: number;
  // Centro do círculo no referencial local: `xc` é a distância do TS ao pé do centro (k), `yc` = R + p.
  xc: number;
  yc: number;
  // Afastamento p do círculo em relação à tangente e abscissa k do centro.
  shift: number;
}>;

export function spiralConstants(radius: number, length: number): SpiralConstants {
  if (!(length > 0)) return { theta: 0, xs: 0, ys: 0, xc: 0, yc: radius, shift: 0 };

  const { dx, dy, heading } = clothoidIntegral(0, 1 / radius, length, 0, length);
  const xc = dx - radius * Math.sin(heading);
  const yc = dy + radius * Math.cos(heading);

  return { theta: heading, xs: dx, ys: dy, xc, yc, shift: yc - radius };
}

export function segmentStartPoint(segment: AlignmentSegment): Point2D {
  if (segment.type === "spiral") return segment.start;

  return segment.type === "line" ? segment.start : arcPointAtAngle(segment.center, segment.radius, segment.startAngle);
}

export function segmentEndPoint(segment: AlignmentSegment): Point2D {
  if (segment.type === "spiral") return spiralPointAt(segment, segment.length).point;

  return segment.type === "line" ? segment.end : arcPointAtAngle(segment.center, segment.radius, segment.endAngle);
}

export function segmentLength(segment: AlignmentSegment): number {
  if (segment.type === "spiral") return segment.length;

  return segment.type === "line"
    ? Math.hypot(segment.end.x - segment.start.x, segment.end.y - segment.start.y)
    : segment.radius * arcSweepAngle(segment.startAngle, segment.endAngle, segment.clockwise);
}

export function reverseSegment(segment: AlignmentSegment): AlignmentSegment {
  if (segment.type === "spiral") {
    const end = spiralPointAt(segment, segment.length);

    // Percorrida ao contrário, a tangente gira meia volta e a curvatura troca de sinal.
    return { type: "spiral", start: end.point, heading: end.heading + Math.PI, length: segment.length, startCurvature: 0 - segment.endCurvature, endCurvature: 0 - segment.startCurvature };
  }

  return segment.type === "line"
    ? { type: "line", start: segment.end, end: segment.start }
    : { ...segment, startAngle: segment.endAngle, endAngle: segment.startAngle, clockwise: !segment.clockwise };
}

/** Desloca o trecho inteiro (usado ao mudar a origem do desenho). */
export function translateAlignmentSegment(segment: AlignmentSegment, dx: number, dy: number): AlignmentSegment {
  const shift = (point: Point2D): Point2D => ({ x: point.x + dx, y: point.y + dy });

  if (segment.type === "line") return { ...segment, start: shift(segment.start), end: shift(segment.end) };

  return segment.type === "arc" ? { ...segment, center: shift(segment.center) } : { ...segment, start: shift(segment.start) };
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

  if (segment.type === "spiral") {
    const found = spiralPointAt(segment, distance);
    point = found.point;
    tangent = { x: Math.cos(found.heading), y: Math.sin(found.heading) };
  } else if (segment.type === "line") {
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

      if (segment.type === "spiral") {
        const { curvature } = spiralPointAt(segment, Math.min(remaining, length));

        // No início da espiral a curvatura é nula (raio infinito): trata como reta.
        return Math.abs(curvature) < 1e-12 ? null : { radius: 1 / Math.abs(curvature), centerSide: curvature > 0 ? 1 : -1 };
      }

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
    } else if (segment.type === "spiral") {
      // Pelo raio mínimo da espiral (o do fim, onde a curvatura é maior).
      const sharpest = Math.max(Math.abs(segment.startCurvature), Math.abs(segment.endCurvature));
      const sweep = (Math.abs(segment.startCurvature) + Math.abs(segment.endCurvature)) * length * 0.5;
      const step = sharpest > 0 ? 2 * Math.acos(Math.max(-1, 1 - sagitta * sharpest)) : Infinity;
      pieces = Number.isFinite(step) ? Math.min(2000, Math.max(1, Math.ceil(sweep / Math.max(step, 1e-4)))) : 1;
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
