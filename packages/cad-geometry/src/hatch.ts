import { boundingBoxFromPoints } from "./bounding-box";
import type { BoundingBox, Point2D } from "./types";

/**
 * Geometria da hachura: contornos (laços) com arcos por bulge, estilos de ilha, biblioteca de padrões e o
 * preenchimento por famílias de linhas recortado ao contorno.
 *
 * Convenções:
 * - Um laço é sempre fechado. O bulge do vértice i (tan(θ/4) do arco até o vértice seguinte) é positivo quando o arco
 *   gira no sentido anti-horário matemático das próprias coordenadas (x, y) do documento; como o documento tem o Y
 *   para baixo, isso é o sentido horário na tela.
 * - As famílias de linhas seguem o .pat do AutoCAD, no referencial visual (Y para cima): ângulo em graus, ponto de
 *   origem, deslocamento (ao longo da linha, entre linhas) e traços (positivo desenha, negativo é vão, zero é ponto).
 *   O ângulo e a escala da hachura giram e escalam a família inteira em torno da origem do desenho.
 */

export type HatchLoop = Readonly<{
  points: ReadonlyArray<Point2D>;
  // Um bulge por vértice (o do último vai ao primeiro); ausente = todos os trechos retos.
  bulges?: ReadonlyArray<number>;
}>;

// Como as ilhas (laços dentro de laços) são tratadas: alternado, só o nível externo ou preenchendo por cima das ilhas.
export type HatchIslandStyle = "normal" | "outer" | "ignore";

export type HatchFamily = Readonly<{
  angle: number;
  origin: Point2D;
  offset: Point2D;
  dashes: ReadonlyArray<number>;
}>;

export type HatchSegment = Readonly<{ start: Point2D; end: Point2D }>;

const EPSILON = 1e-9;

// ------------------------------------------------------------------------------------------------
// Laços
// ------------------------------------------------------------------------------------------------

export function hatchLoopBulge(loop: HatchLoop, index: number): number {
  const bulge = loop.bulges?.[index] ?? 0;
  return Number.isFinite(bulge) ? bulge : 0;
}

/**
 * Centro, raio e varredura do arco de um trecho com bulge. A varredura é positiva no sentido anti-horário
 * matemático das coordenadas.
 */
export function hatchBulgeArc(from: Point2D, to: Point2D, bulge: number): { center: Point2D; radius: number; startAngle: number; sweep: number } | null {
  const chord = Math.hypot(to.x - from.x, to.y - from.y);

  if (chord < EPSILON || Math.abs(bulge) < EPSILON) {
    return null;
  }

  const sweep = 4 * Math.atan(bulge);
  const radius = chord / (2 * Math.sin(Math.abs(sweep) / 2));
  const midX = (from.x + to.x) / 2;
  const midY = (from.y + to.y) / 2;
  // Distância do meio da corda ao centro, do lado da esquerda da corda para bulge positivo.
  const sagitta = Math.sign(bulge) * radius * Math.cos(Math.abs(sweep) / 2);
  const nx = -(to.y - from.y) / chord;
  const ny = (to.x - from.x) / chord;
  const center = { x: midX + nx * sagitta, y: midY + ny * sagitta };

  return { center, radius, startAngle: Math.atan2(from.y - center.y, from.x - center.x), sweep };
}

/** Pontos do laço com os arcos subdivididos (passo angular máximo de 5°). */
export function flattenHatchLoop(loop: HatchLoop, maxStepRadians = Math.PI / 36): ReadonlyArray<Point2D> {
  const result: Point2D[] = [];
  const count = loop.points.length;

  for (let index = 0; index < count; index += 1) {
    const from = loop.points[index]!;
    const to = loop.points[(index + 1) % count]!;
    const arc = hatchBulgeArc(from, to, hatchLoopBulge(loop, index));

    result.push(from);

    if (arc === null) {
      continue;
    }

    const steps = Math.max(2, Math.ceil(Math.abs(arc.sweep) / maxStepRadians));

    for (let step = 1; step < steps; step += 1) {
      const angle = arc.startAngle + (arc.sweep * step) / steps;
      result.push({ x: arc.center.x + Math.cos(angle) * arc.radius, y: arc.center.y + Math.sin(angle) * arc.radius });
    }
  }

  return result;
}

export function hatchLoopBoundingBox(loop: HatchLoop): BoundingBox {
  return boundingBoxFromPoints(flattenHatchLoop(loop));
}

/** Área com sinal (positiva no sentido anti-horário matemático) do polígono. */
export function polygonSignedArea(points: ReadonlyArray<Point2D>): number {
  let area = 0;

  for (let index = 0; index < points.length; index += 1) {
    const a = points[index]!;
    const b = points[(index + 1) % points.length]!;
    area += a.x * b.y - b.x * a.y;
  }

  return area / 2;
}

export function pointInPolygon(point: Point2D, polygon: ReadonlyArray<Point2D>): boolean {
  let inside = false;

  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i]!;
    const b = polygon[j]!;

    if (a.y > point.y !== b.y > point.y && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }

  return inside;
}

/** O ponto está sobre a borda do polígono (ou a menos de `tolerance` dela)? */
function onPolygonBoundary(point: Point2D, polygon: ReadonlyArray<Point2D>, tolerance: number): boolean {
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[j]!;
    const b = polygon[i]!;

    // Rejeição barata pela caixa do lado antes da distância.
    if ((point.x < a.x - tolerance && point.x < b.x - tolerance) || (point.x > a.x + tolerance && point.x > b.x + tolerance) || (point.y < a.y - tolerance && point.y < b.y - tolerance) || (point.y > a.y + tolerance && point.y > b.y + tolerance)) {
      continue;
    }

    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSquared = dx * dx + dy * dy;
    const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared));

    if (Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy)) <= tolerance) {
      return true;
    }
  }

  return false;
}

/**
 * Ponto do laço que serve para testar se ele está dentro de outro: o primeiro vértice, a não ser que ele caia sobre a
 * borda de outro laço (laços recortados por um polígono compartilham trechos da borda e o teste ficaria ambíguo);
 * nesse caso tenta os próximos vértices e os meios dos primeiros lados.
 */
function hatchLoopProbe(index: number, polygons: ReadonlyArray<ReadonlyArray<Point2D>>): Point2D | undefined {
  const polygon = polygons[index]!;
  const first = polygon[0];

  if (first === undefined) {
    return undefined;
  }

  const clear = (point: Point2D) => polygons.every((other, otherIndex) => otherIndex === index || !onPolygonBoundary(point, other, 1e-7));

  if (clear(first)) {
    return first;
  }

  const limit = Math.min(polygon.length, 8);

  for (let position = 1; position < limit; position += 1) {
    if (clear(polygon[position]!)) {
      return polygon[position];
    }
  }

  for (let position = 0; position < limit; position += 1) {
    const a = polygon[position]!;
    const b = polygon[(position + 1) % polygon.length]!;
    const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };

    if (clear(middle)) {
      return middle;
    }
  }

  return first;
}

/** Profundidade de cada laço: quantos outros laços o contêm (0 = externo). */
export function hatchLoopDepths(polygons: ReadonlyArray<ReadonlyArray<Point2D>>): ReadonlyArray<number> {
  return polygons.map((polygon, index) => {
    const probe = hatchLoopProbe(index, polygons);

    if (probe === undefined) {
      return 0;
    }

    let depth = 0;

    for (let other = 0; other < polygons.length; other += 1) {
      if (other !== index && pointInPolygon(probe, polygons[other]!) && Math.abs(polygonSignedArea(polygons[other]!)) > Math.abs(polygonSignedArea(polygon))) {
        depth += 1;
      }
    }

    return depth;
  });
}

/** Índices dos laços cujas bordas alternam preenchimento e vazio, conforme o estilo de ilhas. */
export function hatchParticipatingLoops(depths: ReadonlyArray<number>, style: HatchIslandStyle): ReadonlyArray<number> {
  const limit = style === "normal" ? Number.POSITIVE_INFINITY : style === "outer" ? 1 : 0;

  return depths.flatMap((depth, index) => (depth <= limit ? [index] : []));
}

/** O ponto está na região a preencher (respeitando o estilo de ilhas)? */
export function pointInHatch(point: Point2D, loops: ReadonlyArray<HatchLoop>, style: HatchIslandStyle = "normal"): boolean {
  const polygons = loops.map((loop) => flattenHatchLoop(loop));
  const participating = hatchParticipatingLoops(hatchLoopDepths(polygons), style);
  let inside = false;

  for (const index of participating) {
    if (pointInPolygon(point, polygons[index]!)) {
      inside = !inside;
    }
  }

  return inside;
}

// ------------------------------------------------------------------------------------------------
// Padrões
// ------------------------------------------------------------------------------------------------

const family = (angle: number, ox: number, oy: number, dx: number, dy: number, ...dashes: number[]): HatchFamily => ({
  angle,
  origin: { x: ox, y: oy },
  offset: { x: dx, y: dy },
  dashes
});

export type HatchPatternInfo = Readonly<{ name: string; label: string; families: ReadonlyArray<HatchFamily> }>;

// Definições no espaçamento do acadiso.pat (milímetros) com escala 1; SOLID não tem famílias.
export const HATCH_PATTERNS: ReadonlyArray<HatchPatternInfo> = [
  { name: "ANSI31", label: "ANSI31 — ferro, uso geral", families: [family(45, 0, 0, 0, 3.175)] },
  { name: "ANSI32", label: "ANSI32 — aço", families: [family(45, 0, 0, 0, 9.525), family(45, 4.49, 0, 0, 9.525)] },
  { name: "ANSI33", label: "ANSI33 — bronze, latão", families: [family(45, 0, 0, 0, 6.35), family(45, 4.49, 0, 0, 6.35, 3.175, -1.5875)] },
  { name: "ANSI37", label: "ANSI37 — borracha, plástico", families: [family(45, 0, 0, 0, 3.175), family(135, 0, 0, 0, 3.175)] },
  { name: "LINE", label: "LINE — linhas paralelas", families: [family(0, 0, 0, 0, 3.175)] },
  { name: "NET", label: "NET — grade", families: [family(0, 0, 0, 0, 3.175), family(90, 0, 0, 0, 3.175)] },
  { name: "DOTS", label: "DOTS — pontos", families: [family(0, 0, 0, 0, 3.175, 0, -3.175)] },
  { name: "BRICK", label: "BRICK — tijolo", families: [family(0, 0, 0, 0, 6.35), family(90, 0, 0, 6.35, 12.7, 6.35, -6.35)] },
  { name: "CROSS", label: "CROSS — cruzetas", families: [family(0, 0, 0, 6.35, 6.35, 3.175, -9.525), family(90, 1.5875, -1.5875, 6.35, 6.35, 3.175, -9.525)] },
  { name: "EARTH", label: "EARTH — terra", families: [family(0, 0, 0, 6.35, 6.35, 6.35, -6.35), family(90, 3.175, 0, 6.35, 6.35, 6.35, -6.35), family(45, 0, 0, 0, 9.525)] }
];

export const HATCH_PATTERN_NAMES: ReadonlyArray<string> = HATCH_PATTERNS.map((pattern) => pattern.name);

export function findHatchPattern(name: string): HatchPatternInfo | undefined {
  const wanted = name.trim().toUpperCase();
  return HATCH_PATTERNS.find((pattern) => pattern.name === wanted);
}

// ------------------------------------------------------------------------------------------------
// Preenchimento por famílias de linhas
// ------------------------------------------------------------------------------------------------

export type HatchPatternFillOptions = Readonly<{
  families: ReadonlyArray<HatchFamily>;
  // Escala (> 0) e ângulo (graus, anti-horário na tela) da hachura.
  scale: number;
  angle: number;
  style: HatchIslandStyle;
  // Limites contra padrões densos demais para o contorno: acima deles o resultado vem truncado.
  maxSegments?: number;
  maxWork?: number;
}>;

export type HatchPatternFill = Readonly<{
  segments: ReadonlyArray<HatchSegment>;
  // true quando o limite foi atingido (o desenho completo não cabe: o chamador mostra o contorno ou um fundo).
  truncated: boolean;
}>;

const DEFAULT_MAX_SEGMENTS = 60000;
const DEFAULT_MAX_WORK = 8_000_000;

/**
 * Linhas do padrão dentro dos laços, em coordenadas do documento (Y para baixo). O cálculo corre no referencial
 * visual (Y para cima), onde os ângulos e as origens do .pat são definidos.
 */
export function hatchPatternSegments(loops: ReadonlyArray<HatchLoop>, options: HatchPatternFillOptions): HatchPatternFill {
  const maxSegments = options.maxSegments ?? DEFAULT_MAX_SEGMENTS;
  const maxWork = options.maxWork ?? DEFAULT_MAX_WORK;
  const scale = options.scale > 0 && Number.isFinite(options.scale) ? options.scale : 1;
  const polygons = loops
    .map((loop) => flattenHatchLoop(loop).map((point) => ({ x: point.x, y: -point.y })))
    .filter((polygon) => polygon.length >= 3);

  if (polygons.length === 0) {
    return { segments: [], truncated: false };
  }

  const participating = hatchParticipatingLoops(hatchLoopDepths(polygons), options.style);
  const edges: Array<readonly [Point2D, Point2D]> = [];

  for (const index of participating) {
    const polygon = polygons[index]!;

    for (let i = 0; i < polygon.length; i += 1) {
      edges.push([polygon[i]!, polygon[(i + 1) % polygon.length]!]);
    }
  }

  const box = boundingBoxFromPoints(polygons.flat());
  const corners = [
    { x: box.minX, y: box.minY }, { x: box.maxX, y: box.minY }, { x: box.maxX, y: box.maxY }, { x: box.minX, y: box.maxY }
  ];
  const hatchAngle = (options.angle * Math.PI) / 180;
  const cosH = Math.cos(hatchAngle);
  const sinH = Math.sin(hatchAngle);
  const segments: HatchSegment[] = [];
  let work = 0;
  let truncated = false;

  for (const line of options.families) {
    const theta = ((line.angle + options.angle) * Math.PI) / 180;
    const ux = Math.cos(theta);
    const uy = Math.sin(theta);
    const nx = -uy;
    const ny = ux;
    // Origem da família, escalada e girada junto com a hachura.
    const ox = (line.origin.x * cosH - line.origin.y * sinH) * scale;
    const oy = (line.origin.x * sinH + line.origin.y * cosH) * scale;
    const perpStep = line.offset.y * scale;
    const alongStep = line.offset.x * scale;

    if (Math.abs(perpStep) < EPSILON) {
      continue;
    }

    const normals = corners.map((corner) => corner.x * nx + corner.y * ny);
    const originNormal = ox * nx + oy * ny;
    const first = (Math.min(...normals) - originNormal) / perpStep;
    const last = (Math.max(...normals) - originNormal) / perpStep;
    const from = Math.ceil(Math.min(first, last) - 1e-9);
    const to = Math.floor(Math.max(first, last) + 1e-9);

    if ((to - from + 1) * Math.max(edges.length, 1) > maxWork - work || to - from + 1 > maxSegments) {
      truncated = true;
      continue;
    }

    const dashes = line.dashes.map((dash) => dash * scale);
    const period = dashes.reduce((sum, dash) => sum + Math.abs(dash), 0);

    for (let k = from; k <= to; k += 1) {
      const offsetNormal = originNormal + k * perpStep;
      const originAlong = ox * ux + oy * uy + k * alongStep;
      const crossings: number[] = [];

      work += edges.length;

      for (const [a, b] of edges) {
        const da = a.x * nx + a.y * ny - offsetNormal;
        const db = b.x * nx + b.y * ny - offsetNormal;

        if (da > 0 !== db > 0) {
          const ratio = da / (da - db);
          crossings.push((a.x + (b.x - a.x) * ratio) * ux + (a.y + (b.y - a.y) * ratio) * uy);
        }
      }

      crossings.sort((x, y) => x - y);

      for (let pair = 0; pair + 1 < crossings.length; pair += 2) {
        const start = crossings[pair]!;
        const end = crossings[pair + 1]!;

        if (end - start < EPSILON && period === 0) {
          continue;
        }

        const pieces = period > EPSILON ? dashPieces(start, end, originAlong, dashes, period) : [[start, end] as const];

        for (const [t0, t1] of pieces) {
          if (segments.length >= maxSegments) {
            truncated = true;
            break;
          }

          segments.push({
            start: { x: nx * offsetNormal + ux * t0, y: -(ny * offsetNormal + uy * t0) },
            end: { x: nx * offsetNormal + ux * t1, y: -(ny * offsetNormal + uy * t1) }
          });
        }
      }

      if (truncated && segments.length >= maxSegments) {
        return { segments, truncated };
      }
    }
  }

  return { segments, truncated };
}

// Trechos de traço dentro de [start, end], com o padrão de traços ancorado em `anchor` e repetido a cada `period`.
function dashPieces(start: number, end: number, anchor: number, dashes: ReadonlyArray<number>, period: number): ReadonlyArray<readonly [number, number]> {
  const pieces: Array<readonly [number, number]> = [];
  const firstCycle = Math.floor((start - anchor) / period);
  const lastCycle = Math.floor((end - anchor) / period);

  // Um intervalo muito longo para o traço geraria milhões de pedaços: o chamador trata o excesso como truncado.
  if (lastCycle - firstCycle > 20000) {
    return [[start, end]];
  }

  for (let cycle = firstCycle; cycle <= lastCycle; cycle += 1) {
    let position = anchor + cycle * period;

    for (const dash of dashes) {
      const length = Math.abs(dash);

      if (dash >= 0) {
        const t0 = Math.max(position, start);
        const t1 = Math.min(position + length, end);

        if (length === 0) {
          if (position >= start - EPSILON && position <= end + EPSILON) {
            pieces.push([position, position]);
          }
        } else if (t1 - t0 > EPSILON) {
          pieces.push([t0, t1]);
        }
      }

      position += length;
    }
  }

  return pieces;
}
