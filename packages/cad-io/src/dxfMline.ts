/**
 * MLINE (multilinha) e MLINESTYLE do DXF. O documento não tem multilinha: cada elemento vira linha ou polilinha,
 * com as terminações, as juntas e o preenchimento do estilo, como o EXPLODE do AutoCAD. A justificação e a escala
 * já vêm aplicadas nos parâmetros de cada vértice. Tudo aqui está nas unidades e nos eixos do arquivo (Y para cima).
 */

import type { Point2D } from "@cad-web/cad-geometry";

export type MlineElementStyle = Readonly<{ colorIndex: number; trueColor?: number; lineType: string }>;

export type MlineStyle = Readonly<{
  flags: number;
  fillColorIndex: number;
  fillTrueColor?: number;
  elements: ReadonlyArray<MlineElementStyle>;
}>;

export type MlineVertex = Readonly<{
  point: Point2D;
  // Direção do segmento que começa no vértice e direção da junta (esquadria), ambas unitárias.
  direction: Point2D;
  miter: Point2D;
  // Por elemento: distância ao longo da junta e, depois, onde o traço começa, para, recomeça...
  params: ReadonlyArray<ReadonlyArray<number>>;
}>;

export type MlineData = Readonly<{ styleName: string; styleHandle: string; flags: number; vertices: ReadonlyArray<MlineVertex> }>;

// `element` indica de qual elemento do estilo vêm a cor e o tipo de linha.
export type MlinePath = { points: Point2D[]; closed: boolean; element: number };
export type MlineArc = Readonly<{ center: Point2D; radius: number; startRad: number; endRad: number; element: number }>;
export type MlineFillLoop = Readonly<{ points: ReadonlyArray<Point2D>; bulges?: ReadonlyArray<number> }>;
export type MlineGeometry = Readonly<{ paths: ReadonlyArray<MlinePath>; arcs: ReadonlyArray<MlineArc>; fill: ReadonlyArray<MlineFillLoop> }>;

const STYLE_FILL = 1;
const STYLE_JOINTS = 2;
const STYLE_START_SQUARE = 16;
const STYLE_START_INNER_ARCS = 32;
const STYLE_START_ROUND = 64;
const STYLE_END_SQUARE = 256;
const STYLE_END_INNER_ARCS = 512;
const STYLE_END_ROUND = 1024;
const MLINE_CLOSED = 2;
const MLINE_NO_START_CAPS = 4;
const MLINE_NO_END_CAPS = 8;

function toNumber(value: string | undefined, fallback = 0): number {
  const parsed = Number(value?.trim());
  return value !== undefined && Number.isFinite(parsed) ? parsed : fallback;
}

export function readMlineStyle(codes: ReadonlyArray<number>, values: ReadonlyArray<string>): Readonly<{ handle: string; name: string; style: MlineStyle }> | null {
  let handle = "";
  let name = "";
  let flags = 0;
  let fillColorIndex = 256;
  let fillTrueColor: number | undefined;
  let inElements = false;
  const elements: Array<{ colorIndex: number; trueColor?: number; lineType: string }> = [];

  codes.forEach((code, index) => {
    const value = values[index]!;

    if (code === 5) handle = value.trim();
    else if (code === 2) name = value.trim();
    else if (code === 70) flags = toNumber(value);
    else if (code === 71) inElements = true;
    else if (inElements && code === 49) elements.push({ colorIndex: 256, lineType: "BYLAYER" });
    else if (code === 62) {
      const element = elements[elements.length - 1];
      if (inElements && element !== undefined) element.colorIndex = toNumber(value, 256);
      else fillColorIndex = toNumber(value, 256);
    } else if (code === 420) {
      const element = elements[elements.length - 1];
      if (inElements && element !== undefined) element.trueColor = toNumber(value);
      else fillTrueColor = toNumber(value);
    } else if (code === 6 && inElements && elements.length > 0) {
      elements[elements.length - 1]!.lineType = value.trim();
    }
  });

  if (name === "" && handle === "") {
    return null;
  }

  return { handle, name, style: { flags, fillColorIndex, ...(fillTrueColor !== undefined ? { fillTrueColor } : {}), elements } };
}

export function parseMline(codes: ReadonlyArray<number>, values: ReadonlyArray<string>): MlineData | null {
  let styleName = "";
  let styleHandle = "";
  let flags = 0;
  const vertices: Array<{ point: { x: number; y: number }; direction: { x: number; y: number }; miter: { x: number; y: number }; params: number[][] }> = [];
  // Quantos valores ainda pertencem ao elemento corrente (grupo 74) e à área de preenchimento (75).
  let parameters = 0;

  codes.forEach((code, index) => {
    const value = values[index]!;
    const vertex = vertices[vertices.length - 1];

    if (code === 2) styleName = value.trim();
    else if (code === 340) styleHandle = value.trim();
    else if (code === 71) flags = toNumber(value);
    else if (code === 11) vertices.push({ point: { x: toNumber(value), y: 0 }, direction: { x: 1, y: 0 }, miter: { x: 0, y: 1 }, params: [] });
    else if (vertex === undefined) return;
    else if (code === 21) vertex.point.y = toNumber(value);
    else if (code === 12) vertex.direction.x = toNumber(value);
    else if (code === 22) vertex.direction.y = toNumber(value);
    else if (code === 13) vertex.miter.x = toNumber(value);
    else if (code === 23) vertex.miter.y = toNumber(value);
    else if (code === 74) {
      parameters = toNumber(value);
      vertex.params.push([]);
    } else if (code === 41 && parameters > 0) {
      vertex.params[vertex.params.length - 1]!.push(toNumber(value));
      parameters -= 1;
    }
  });

  if (vertices.length < 2 || vertices.some((vertex) => vertex.params.length === 0 || vertex.params.some((list) => list.length === 0))) {
    return null;
  }

  return { styleName, styleHandle, flags, vertices };
}

const along = (origin: Point2D, direction: Point2D, distance: number): Point2D => ({ x: origin.x + direction.x * distance, y: origin.y + direction.y * distance });
const dot = (a: Point2D, b: Point2D): number => a.x * b.x + a.y * b.y;
const minus = (a: Point2D, b: Point2D): Point2D => ({ x: a.x - b.x, y: a.y - b.y });

// Trechos visíveis de um elemento num segmento: os pares (início, fim) depois do deslocamento; o último pode ficar aberto.
function visibleIntervals(cuts: ReadonlyArray<number>, length: number): Array<[number, number]> {
  if (cuts.length === 0) {
    return [[0, length]];
  }

  const result: Array<[number, number]> = [];

  for (let index = 0; index < cuts.length; index += 2) {
    result.push([cuts[index]!, cuts[index + 1] ?? length]);
  }

  return result;
}

// Semicírculo de `from` a `to` que avança no sentido `outward`: ângulos anti-horários e bulge equivalente.
function halfCircle(from: Point2D, to: Point2D, outward: Point2D): Readonly<{ center: Point2D; radius: number; startRad: number; endRad: number; bulge: number }> {
  const center = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
  const arm = minus(from, center);
  const angle = Math.atan2(arm.y, arm.x);
  const counterClockwise = dot({ x: -arm.y, y: arm.x }, outward) > 0;
  const startRad = counterClockwise ? angle : angle + Math.PI;

  return { center, radius: Math.hypot(arm.x, arm.y), startRad, endRad: startRad + Math.PI, bulge: counterClockwise ? 1 : -1 };
}

export function buildMline(data: MlineData, style: MlineStyle | undefined): MlineGeometry {
  const { vertices } = data;
  const count = vertices.length;
  const closed = (data.flags & MLINE_CLOSED) !== 0 && count > 2;
  const elementCount = Math.min(...vertices.map((vertex) => vertex.params.length));
  const elementPoint = (vertex: number, element: number): Point2D => along(vertices[vertex]!.point, vertices[vertex]!.miter, vertices[vertex]!.params[element]![0]!);
  const segmentCount = closed ? count : count - 1;
  const paths: MlinePath[] = [];

  for (let element = 0; element < elementCount; element += 1) {
    const elementPaths: MlinePath[] = [];
    // Se o trecho anterior chegou até o vértice, o seguinte continua a mesma polilinha.
    let open: MlinePath | null = null;
    let firstReachesStart = false;
    let complete = true;

    for (let segment = 0; segment < segmentCount; segment += 1) {
      const vertex = vertices[segment]!;
      const from = elementPoint(segment, element);
      const to = elementPoint((segment + 1) % count, element);
      const length = dot(minus(to, from), vertex.direction);
      const tolerance = 1e-6 * Math.max(1, Math.abs(length));
      const intervals = visibleIntervals(vertex.params[element]!.slice(1), length);
      let reachedEnd = false;

      for (const [index, [start, end]] of intervals.entries()) {
        const fromStart = Math.abs(start) <= tolerance;
        const toEnd = Math.abs(end - length) <= tolerance;

        if (Math.abs(end - start) <= tolerance) {
          continue;
        }

        const a = fromStart ? from : along(from, vertex.direction, start);
        const b = toEnd ? to : along(from, vertex.direction, end);

        if (open !== null && index === 0 && fromStart) {
          open.points.push(b);
        } else {
          open = { points: [a, b], closed: false, element };
          elementPaths.push(open);
          if (segment === 0 && fromStart) firstReachesStart = true;
        }

        reachedEnd = toEnd;
      }

      if (intervals.length !== 1 || !reachedEnd || Math.abs(intervals[0]![0]) > tolerance) complete = false;
      if (!reachedEnd) open = null;
    }

    if (closed && elementPaths.length > 0) {
      const first = elementPaths[0]!;
      const last = elementPaths[elementPaths.length - 1]!;

      if (complete && elementPaths.length === 1) {
        first.points.pop();
        first.closed = true;
      } else if (first !== last && firstReachesStart && open === last) {
        first.points = [...last.points.slice(0, -1), ...first.points];
        elementPaths.pop();
      }
    }

    paths.push(...elementPaths);
  }

  const arcs: MlineArc[] = [];
  const fill: MlineFillLoop[] = [];
  const flags = style?.flags ?? 0;

  // Elementos do mais externo de um lado ao mais externo do outro.
  const ordered = Array.from({ length: elementCount }, (_unused, index) => index).sort((a, b) => vertices[0]!.params[b]![0]! - vertices[0]!.params[a]![0]!);
  const outer = ordered[0]!;
  const inner = ordered[ordered.length - 1]!;

  if (elementCount < 2) {
    return { paths, arcs, fill };
  }

  const cross = (vertex: number): void => {
    paths.push({ points: [elementPoint(vertex, outer), elementPoint(vertex, inner)], closed: false, element: outer });
  };

  if ((flags & STYLE_JOINTS) !== 0) {
    for (let vertex = closed ? 0 : 1; vertex < (closed ? count : count - 1); vertex += 1) cross(vertex);
  }

  let startRound = 0;
  let endRound = 0;

  if (!closed) {
    const last = count - 1;
    const forward = vertices[0]!.direction;
    const backward = { x: -forward.x, y: -forward.y };
    // No último vértice a direção gravada é a do segmento que chega.
    const arriving = vertices[last - 1]!.direction;

    const cap = (vertex: number, outward: Point2D, square: number, round: number, innerArcs: number): number => {
      let bulge = 0;

      if ((flags & square) !== 0) cross(vertex);

      if ((flags & round) !== 0) {
        const half = halfCircle(elementPoint(vertex, outer), elementPoint(vertex, inner), outward);
        arcs.push({ center: half.center, radius: half.radius, startRad: half.startRad, endRad: half.endRad, element: outer });
        bulge = half.bulge;
      }

      if ((flags & innerArcs) !== 0) {
        for (let index = 1; index < elementCount - 1 - index; index += 1) {
          const a = ordered[index]!;
          const half = halfCircle(elementPoint(vertex, a), elementPoint(vertex, ordered[elementCount - 1 - index]!), outward);
          arcs.push({ center: half.center, radius: half.radius, startRad: half.startRad, endRad: half.endRad, element: a });
        }
      }

      return bulge;
    };

    if ((data.flags & MLINE_NO_START_CAPS) === 0) startRound = cap(0, backward, STYLE_START_SQUARE, STYLE_START_ROUND, STYLE_START_INNER_ARCS);
    if ((data.flags & MLINE_NO_END_CAPS) === 0) endRound = cap(last, arriving, STYLE_END_SQUARE, STYLE_END_ROUND, STYLE_END_INNER_ARCS);
  }

  if ((flags & STYLE_FILL) !== 0) {
    const outerSide = vertices.map((_vertex, index) => elementPoint(index, outer));
    const innerSide = vertices.map((_vertex, index) => elementPoint(index, inner));

    if (closed) {
      fill.push({ points: outerSide }, { points: innerSide });
    } else {
      // Contorno: um lado na ida e o outro na volta; a terminação redonda curva a ligação entre eles.
      const points = [...outerSide, ...innerSide.reverse()];
      const bulges = points.map(() => 0);
      bulges[count - 1] = endRound;
      // Na volta, a ligação vai do elemento interno ao externo: o sentido do arco se inverte.
      bulges[points.length - 1] = -startRound;
      fill.push({ points, ...(startRound !== 0 || endRound !== 0 ? { bulges } : {}) });
    }
  }

  return { paths, arcs, fill };
}
