import { normalizeArcAngle } from "./arc";
import { segmentEndPoint, segmentLength, segmentStartPoint, reverseSegment, spiralConstants, type AlignmentSegment } from "./alignment";
import type { Point2D } from "./types";

/**
 * Curvas horizontais do eixo pelo método dos PIs: cada vértice entre duas retas (tangentes) pode ter uma curva circular
 * de raio R, com ou sem espirais de transição (clotoides) na entrada e na saída. As retas do eixo continuam sendo as
 * mesmas retas (só encurtam ou alongam); o raio e os comprimentos das espirais podem ser refeitos a qualquer hora.
 */

export type CurveSpec = Readonly<{
  // Raio da curva circular (unidade do desenho).
  radius: number;
  // Comprimento da espiral de entrada e de saída (0 = sem espiral).
  lsIn: number;
  lsOut: number;
}>;

export type AlignmentCurve = Readonly<{
  // Ordem entre os PIs do eixo (vértices entre retas com deflexão).
  index: number;
  pi: Point2D;
  // Deflexão com sinal (rad): positiva = vira à direita de quem avança.
  deflection: number;
  // Curva circular do PI; null = vértice vivo (sem curva).
  radius: number | null;
  lsIn: number;
  lsOut: number;
  // Comprimento do trecho circular (0 quando só há espirais).
  arcLength: number;
  // Distâncias do início do eixo: início e fim do grupo de curva (no vértice vivo, as duas são a distância do PI).
  startDistance: number;
  endDistance: number;
  // Comprimento das tangentes do PI até o início (TS/PC) e até o fim (ST/PT) da curva.
  tangentIn: number;
  tangentOut: number;
  // Posições em `segments` da reta anterior, da próxima e do grupo de curva entre elas.
  previousLine: number;
  nextLine: number;
  // false quando o trecho entre as retas não é espiral–arco–espiral (curvas compostas, por exemplo): não pode ser refeito aqui.
  editable: boolean;
  // Soma máxima das duas espirais que ainda deixa um trecho circular (≥ 0) para este raio e esta deflexão.
  maxSpiralTotal: number;
}>;

const EPSILON = 1e-9;

const unit = (from: Point2D, to: Point2D): Point2D => {
  const length = Math.hypot(to.x - from.x, to.y - from.y);

  return length > 0 ? { x: (to.x - from.x) / length, y: (to.y - from.y) / length } : { x: 1, y: 0 };
};

const cross = (a: Point2D, b: Point2D): number => a.x * b.y - a.y * b.x;
const dot = (a: Point2D, b: Point2D): number => a.x * b.x + a.y * b.y;

/** Interseção das retas que passam por `a` (direção `ta`) e por `b` (direção `tb`); null se paralelas. */
function intersectLines(a: Point2D, ta: Point2D, b: Point2D, tb: Point2D): Point2D | null {
  const det = cross(ta, tb);

  if (Math.abs(det) < 1e-9) return null;

  const u = cross({ x: b.x - a.x, y: b.y - a.y }, tb) / det;

  return { x: a.x + ta.x * u, y: a.y + ta.y * u };
}

type Pattern = Readonly<{ radius: number; lsIn: number; lsOut: number; arcLength: number }>;

/** Reconhece espiral? + arco? + espiral? entre duas retas; null quando o trecho não segue esse padrão. */
function parseGroup(group: ReadonlyArray<AlignmentSegment>): Pattern | null {
  if (group.length === 0 || group.length > 3) return null;

  let index = 0;
  let lsIn = 0;
  let lsOut = 0;
  let arcLength = 0;
  let radius: number | null = null;
  const agree = (value: number): boolean => radius === null || Math.abs(radius - value) <= 1e-6 * Math.max(radius, value);
  const first = group[0]!;

  if (first.type === "spiral" && Math.abs(first.startCurvature) < 1e-12 && Math.abs(first.endCurvature) > 0) {
    radius = 1 / Math.abs(first.endCurvature);
    lsIn = first.length;
    index++;
  }

  const middle = group[index];

  if (middle !== undefined && middle.type === "arc") {
    if (!agree(middle.radius)) return null;
    radius = middle.radius;
    arcLength = segmentLength(middle);
    index++;
  }

  const last = group[index];

  if (last !== undefined && last.type === "spiral" && Math.abs(last.endCurvature) < 1e-12 && Math.abs(last.startCurvature) > 0) {
    if (!agree(1 / Math.abs(last.startCurvature))) return null;
    radius = 1 / Math.abs(last.startCurvature);
    lsOut = last.length;
    index++;
  }

  return index === group.length && radius !== null ? { radius, lsIn, lsOut, arcLength } : null;
}

/** Os PIs do eixo, com a curva (se houver) de cada um. */
export function alignmentCurves(segments: ReadonlyArray<AlignmentSegment>): AlignmentCurve[] {
  const curves: AlignmentCurve[] = [];
  const starts: number[] = [];
  let total = 0;

  for (const segment of segments) {
    starts.push(total);
    total += segmentLength(segment);
  }

  starts.push(total);

  for (let a = 0; a < segments.length; a++) {
    const previous = segments[a]!;

    if (previous.type !== "line") continue;

    let b = a + 1;
    while (b < segments.length && segments[b]!.type !== "line") b++;

    if (b >= segments.length) break;

    const next = segments[b] as Extract<AlignmentSegment, { type: "line" }>;
    const group = segments.slice(a + 1, b);
    const t1 = unit(previous.start, previous.end);
    const t2 = unit(next.start, next.end);
    const deflection = Math.atan2(cross(t1, t2), dot(t1, t2));

    // Duas retas em seguida e alinhadas não formam PI (emenda de uma polilinha reta).
    if (group.length === 0 && Math.abs(deflection) < 1e-9) {
      a = b - 1;
      continue;
    }

    const pattern = group.length === 0 ? null : parseGroup(group);
    const pi = group.length === 0 ? previous.end : intersectLines(previous.start, t1, next.start, t2);
    const piPoint = pi ?? previous.end;
    const distanceIn = Math.hypot(piPoint.x - segmentEndPoint(previous).x, piPoint.y - segmentEndPoint(previous).y);
    const distanceOut = Math.hypot(piPoint.x - segmentStartPoint(next).x, piPoint.y - segmentStartPoint(next).y);
    const radius = pattern === null ? null : pattern.radius;
    const maxTotal = radius === null ? 0 : 2 * radius * Math.abs(deflection);

    curves.push({
      index: curves.length,
      pi: piPoint,
      deflection,
      radius,
      lsIn: pattern?.lsIn ?? 0,
      lsOut: pattern?.lsOut ?? 0,
      arcLength: pattern?.arcLength ?? 0,
      startDistance: starts[a + 1]!,
      endDistance: starts[b]!,
      tangentIn: group.length === 0 ? 0 : distanceIn,
      tangentOut: group.length === 0 ? 0 : distanceOut,
      previousLine: a,
      nextLine: b,
      editable: group.length === 0 || (pattern !== null && pi !== null),
      maxSpiralTotal: maxTotal
    });

    a = b - 1;
  }

  return curves;
}

export type BuiltCurve = Readonly<{
  segments: AlignmentSegment[];
  // Início (TS/PC) e fim (ST/PT) da curva sobre as retas.
  start: Point2D;
  end: Point2D;
}>;

/**
 * Monta espiral + arco + espiral que concordam as retas de direções `t1` e `t2` (unitárias, que se cruzam em `pi`).
 * Cada espiral tem o ponto de tangência no círculo de raio R; o centro do círculo fica a R + p de cada reta (p é o
 * afastamento da espiral daquela ponta), então as duas pontas podem ter comprimentos diferentes.
 */
export function buildCurve(pi: Point2D, t1: Point2D, t2: Point2D, spec: CurveSpec): BuiltCurve | { error: string } {
  const { radius, lsIn, lsOut } = spec;

  if (!Number.isFinite(radius) || radius <= 0) return { error: "O raio da curva deve ser maior que zero." };
  if (!Number.isFinite(lsIn) || !Number.isFinite(lsOut) || lsIn < 0 || lsOut < 0) return { error: "Os comprimentos das espirais não podem ser negativos." };

  const deflection = Math.atan2(cross(t1, t2), dot(t1, t2));
  const turn = Math.abs(deflection);

  if (turn < 1e-6) return { error: "As retas são alinhadas: não há curva a fazer." };
  if (turn > Math.PI - 1e-6) return { error: "As retas voltam sobre si mesmas: não há curva possível." };

  const sign = deflection > 0 ? 1 : -1;
  const inFrame = spiralConstants(radius, lsIn);
  const outFrame = spiralConstants(radius, lsOut);
  const sweep = turn - inFrame.theta - outFrame.theta;

  if (sweep < -1e-9) {
    return { error: `As espirais são longas demais para esta deflexão: a soma máxima é ${(2 * radius * turn).toFixed(3)} (unidades do desenho).` };
  }

  // Normais para dentro da curva (para a direita de quem avança numa curva à direita).
  const n1 = { x: -t1.y * sign, y: t1.x * sign };
  const n2 = { x: -t2.y * sign, y: t2.x * sign };
  const det = cross(n1, n2);
  // Centro (relativo ao PI) a yc de cada reta.
  const center = { x: (inFrame.yc * n2.y - n1.y * outFrame.yc) / det, y: (n1.x * outFrame.yc - inFrame.yc * n2.x) / det };
  const absoluteCenter = { x: pi.x + center.x, y: pi.y + center.y };
  const tsDistance = dot(center, t1) - inFrame.xc;
  const stDistance = dot(center, t2) + outFrame.xc;

  if (tsDistance > 1e-9 || stDistance < -1e-9) return { error: "A curva não cabe neste vértice: reduza o raio ou as espirais." };

  const start = { x: pi.x + t1.x * tsDistance, y: pi.y + t1.y * tsDistance };
  const end = { x: pi.x + t2.x * stDistance, y: pi.y + t2.y * stDistance };
  const startHeading = Math.atan2(t1.y, t1.x);
  const segments: AlignmentSegment[] = [];

  if (lsIn > 0) segments.push({ type: "spiral", start, heading: startHeading, length: lsIn, startCurvature: 0, endCurvature: sign / radius });

  if (sweep > 1e-9) {
    // Ponto SC, onde a espiral de entrada encontra o círculo.
    const sc = { x: start.x + t1.x * inFrame.xs + n1.x * inFrame.ys, y: start.y + t1.y * inFrame.xs + n1.y * inFrame.ys };
    const startAngle = Math.atan2(sc.y - absoluteCenter.y, sc.x - absoluteCenter.x);

    segments.push({
      type: "arc",
      center: absoluteCenter,
      radius,
      startAngle: normalizeArcAngle(startAngle),
      endAngle: normalizeArcAngle(startAngle + sign * sweep),
      clockwise: sign > 0
    });
  }

  if (lsOut > 0) {
    // A espiral de saída é a de entrada de quem percorre o eixo ao contrário, a partir do ST.
    const backwards: AlignmentSegment = { type: "spiral", start: end, heading: Math.atan2(-t2.y, -t2.x), length: lsOut, startCurvature: 0, endCurvature: -sign / radius };

    segments.push(reverseSegment(backwards));
  }

  return { segments, start, end };
}

export type CurveEdit = Readonly<{ segments: AlignmentSegment[] }> | Readonly<{ error: string }>;

/**
 * Refaz a curva do PI `curveIndex` com o raio e as espirais pedidos; `spec = null` desfaz a curva e volta ao vértice
 * vivo. As retas vizinhas só encurtam/alongam: a direção delas não muda.
 */
export function setAlignmentCurve(segments: ReadonlyArray<AlignmentSegment>, curveIndex: number, spec: CurveSpec | null): CurveEdit {
  const curve = alignmentCurves(segments)[curveIndex];

  if (curve === undefined) return { error: "Esse vértice não existe no eixo." };
  if (!curve.editable) return { error: "A curva deste vértice não é espiral–arco–espiral e não pode ser refeita aqui." };

  const previous = segments[curve.previousLine] as Extract<AlignmentSegment, { type: "line" }>;
  const next = segments[curve.nextLine] as Extract<AlignmentSegment, { type: "line" }>;
  const t1 = unit(previous.start, previous.end);
  const t2 = unit(next.start, next.end);
  const built = spec === null || spec.radius <= 0 ? null : buildCurve(curve.pi, t1, t2, spec);

  if (built !== null && "error" in built) return built;

  const start = built === null ? curve.pi : built.start;
  const end = built === null ? curve.pi : built.end;
  // As retas precisam alcançar os pontos de tangência.
  const reachIn = dot({ x: start.x - previous.start.x, y: start.y - previous.start.y }, t1);
  const reachOut = dot({ x: next.end.x - end.x, y: next.end.y - end.y }, t2);

  if (reachIn < -1e-6) return { error: "A reta anterior é curta demais para esta curva (a tangente passa do início dela)." };
  if (reachOut < -1e-6) return { error: "A reta seguinte é curta demais para esta curva (a tangente passa do fim dela)." };

  const pieces: AlignmentSegment[] = [];
  const shortened = (line: Extract<AlignmentSegment, { type: "line" }>): AlignmentSegment[] => (Math.hypot(line.end.x - line.start.x, line.end.y - line.start.y) > EPSILON ? [line] : []);

  pieces.push(...segments.slice(0, curve.previousLine));
  pieces.push(...shortened({ type: "line", start: previous.start, end: start }));
  if (built !== null) pieces.push(...built.segments);
  pieces.push(...shortened({ type: "line", start: end, end: next.end }));
  pieces.push(...segments.slice(curve.nextLine + 1));

  return { segments: pieces };
}

/** Normaliza o rumo a (-π, π]. */
export const headingDifference = (a: number, b: number): number => Math.atan2(Math.sin(a - b), Math.cos(a - b));
