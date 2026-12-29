/**
 * Chamada múltipla (MLEADER do AutoCAD): geometria pura das linhas de chamada, das setas, do apoio (dogleg), do
 * texto e da moldura. Tudo em coordenadas do mundo (Y para baixo); quem decide cor, camada e exportação é o cad-core.
 *
 * Modelo, igual ao do AutoCAD:
 * - cada raiz tem uma junção (onde as linhas terminam) e, opcionalmente, um vetor de apoio que leva da junção ao
 *   ponto de ligação com o conteúdo; todas as linhas de uma raiz compartilham o apoio;
 * - cada linha vai da seta (primeiro vértice) até a junção, sem repeti-la;
 * - o texto fica preso pelo ponto de inserção (canto superior esquerdo, central ou direito conforme o alinhamento) e o
 *   ponto de ligação de cada lado depende do tipo de ligação (0 a 8 do AutoCAD) e da largura do texto.
 */

import type { DimensionArrowType } from "./dimensions";
import type { AnnotationShape } from "./annotation";
import { textAxes, textLayout, type TextHorizontalAlign } from "./text";
import type { Point2D } from "./types";

export type MultiLeaderLineType = "straight" | "spline" | "none";

/**
 * Tipo de ligação da linha de chamada com o texto (valores 0 a 8 do AutoCAD):
 * 0 topo da primeira linha · 1 meio da primeira linha · 2 meio do texto · 3 meio da última linha ·
 * 4 base da última linha · 5 base da última linha com sublinhado · 6 base da primeira linha com sublinhado ·
 * 7 base da primeira linha · 8 base da primeira linha com sublinhado em todo o texto.
 */
export type MultiLeaderAttachment = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export const MULTILEADER_ATTACHMENTS: ReadonlyArray<MultiLeaderAttachment> = [0, 1, 2, 3, 4, 5, 6, 7, 8];

export type MultiLeaderFrame = "rectangle" | "circle";

export type MultiLeaderRootShape = Readonly<{
  // Onde as linhas da raiz terminam e começa o apoio.
  joint: Point2D;
  // Cada linha: da ponta (seta) até a junção, sem repeti-la.
  lines: ReadonlyArray<ReadonlyArray<Point2D>>;
  // Vetor da junção ao ponto de ligação do conteúdo; ausente ou nulo = sem apoio.
  dogleg?: Point2D | undefined;
}>;

export type MultiLeaderTextShape = Readonly<{
  content: string;
  // Ponto de inserção do texto: canto superior esquerdo, central ou direito conforme `align`.
  position: Point2D;
  height: number;
  rotation?: number | undefined;
  align: TextHorizontalAlign;
  lineSpacing?: number | undefined;
  frame?: MultiLeaderFrame | undefined;
  // Folga entre o texto e a linha de ligação (e a moldura).
  gap: number;
  // Tipo de ligação de cada lado do texto.
  leftAttachment: MultiLeaderAttachment;
  rightAttachment: MultiLeaderAttachment;
}>;

export type MultiLeaderShapeInput = Readonly<{
  roots: ReadonlyArray<MultiLeaderRootShape>;
  lineType: MultiLeaderLineType;
  arrowType: DimensionArrowType;
  arrowSize: number;
  text?: MultiLeaderTextShape | undefined;
}>;

const EPSILON = 1e-9;
// Distância do sublinhado à base da linha, em múltiplos da altura do texto.
export const MULTILEADER_UNDERLINE_RATIO = 0.2;

const sub = (a: Point2D, b: Point2D): Point2D => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a: Point2D, b: Point2D): Point2D => ({ x: a.x + b.x, y: a.y + b.y });
const scale = (a: Point2D, factor: number): Point2D => ({ x: a.x * factor, y: a.y * factor });
const length = (a: Point2D): number => Math.hypot(a.x, a.y);

/** Vetor unitário; null quando o vetor é nulo. */
function unit(a: Point2D): Point2D | null {
  const size = length(a);

  return size < EPSILON ? null : { x: a.x / size, y: a.y / size };
}

/** O vetor de apoio é significativo (maior que a tolerância)? */
export function hasDogleg(dogleg: Point2D | undefined): dogleg is Point2D {
  return dogleg !== undefined && length(dogleg) > EPSILON;
}

/** Ponto onde o apoio da raiz encontra o conteúdo. */
export function multiLeaderConnection(root: Pick<MultiLeaderRootShape, "joint" | "dogleg">): Point2D {
  return hasDogleg(root.dogleg) ? add(root.joint, root.dogleg) : root.joint;
}

// ------------------------------------------------------------------------------------------------
// Texto
// ------------------------------------------------------------------------------------------------

export type MultiLeaderTextBox = Readonly<{
  // Extensão no sistema do texto (x ao longo da leitura, y para cima), com a origem no ponto de inserção.
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  width: number;
  height: number;
  direction: Point2D;
  up: Point2D;
  // Raio e centro da moldura circular, em coordenadas locais.
  circle: Readonly<{ x: number; y: number; radius: number }>;
}>;

/** Caixa do texto no sistema local (a origem é o ponto de inserção; o texto desce a partir dele). */
export function multiLeaderTextBox(text: MultiLeaderTextShape): MultiLeaderTextBox {
  const layout = textLayout({
    position: text.position,
    content: text.content,
    height: text.height,
    rotation: text.rotation,
    horizontalAlign: text.align,
    verticalAlign: "top",
    lineSpacing: text.lineSpacing
  });
  const { direction, up } = layout;
  const local = layout.corners.map((corner) => ({
    x: (corner.x - text.position.x) * direction.x + (corner.y - text.position.y) * direction.y,
    y: (corner.x - text.position.x) * up.x + (corner.y - text.position.y) * up.y
  }));
  const minX = Math.min(...local.map((point) => point.x));
  const maxX = Math.max(...local.map((point) => point.x));
  const minY = Math.min(...local.map((point) => point.y));
  const maxY = Math.max(...local.map((point) => point.y));
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const radius = Math.hypot((maxX - minX) / 2, (maxY - minY) / 2) + text.gap;

  return { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY, direction, up, circle: { x: cx, y: cy, radius } };
}

function toWorld(origin: Point2D, box: Pick<MultiLeaderTextBox, "direction" | "up">, x: number, y: number): Point2D {
  return { x: origin.x + x * box.direction.x + y * box.up.x, y: origin.y + x * box.direction.y + y * box.up.y };
}

/** Altura (no sistema do texto, para cima a partir do ponto de inserção) em que a linha encosta no texto. */
function attachmentY(attachment: MultiLeaderAttachment, box: MultiLeaderTextBox, text: MultiLeaderTextShape): number {
  const h = text.height;
  const underline = h * MULTILEADER_UNDERLINE_RATIO;
  // O topo do texto é o ponto de inserção: a primeira linha ocupa de 0 a -h.
  const top = box.maxY;
  const bottom = box.minY;

  switch (attachment) {
    case 0:
      return top;
    case 1:
      return top - h / 2;
    case 2:
      return (top + bottom) / 2;
    case 3:
      return bottom + h / 2;
    case 4:
    case 5:
      return bottom - underline;
    default:
      // 6, 7 e 8: base da primeira linha.
      return top - h - underline;
  }
}

/** Ponto de ligação do texto em um dos lados (a linha de chamada termina nele). */
export function multiLeaderAttachPoint(text: MultiLeaderTextShape, side: "left" | "right"): Point2D {
  const box = multiLeaderTextBox(text);
  const attachment = side === "left" ? text.leftAttachment : text.rightAttachment;
  const y = attachmentY(attachment, box, text);
  let x: number;

  if (text.frame === "circle") {
    const dy = Math.max(-box.circle.radius, Math.min(box.circle.radius, y - box.circle.y));
    const half = Math.sqrt(Math.max(0, box.circle.radius * box.circle.radius - dy * dy));
    x = side === "left" ? box.circle.x - half : box.circle.x + half;
  } else {
    x = side === "left" ? box.minX - text.gap : box.maxX + text.gap;
  }

  return toWorld(text.position, box, x, y);
}

/** Lado do texto em que a raiz se liga: o apoio aponta para o texto (sentido de leitura = lado esquerdo). */
export function multiLeaderRootSide(root: MultiLeaderRootShape, text: Pick<MultiLeaderTextShape, "position" | "rotation">, box: MultiLeaderTextBox): "left" | "right" {
  const axes = textAxes(text.rotation ?? 0);

  if (hasDogleg(root.dogleg)) {
    return root.dogleg.x * axes.direction.x + root.dogleg.y * axes.direction.y >= 0 ? "left" : "right";
  }

  const centerX = (box.minX + box.maxX) / 2;
  const along = (root.joint.x - text.position.x) * axes.direction.x + (root.joint.y - text.position.y) * axes.direction.y;

  return along <= centerX ? "left" : "right";
}

// ------------------------------------------------------------------------------------------------
// Setas
// ------------------------------------------------------------------------------------------------

const DOT_SIDES = 20;

/** Formas da seta na ponta, apontando na direção `toward` (da ponta para dentro da linha). */
function arrowShapes(type: DimensionArrowType, tip: Point2D, toward: Point2D, size: number): { shapes: AnnotationShape[]; lineStart: Point2D } {
  const normal = { x: -toward.y, y: toward.x };

  switch (type) {
    case "arrow": {
      const base = add(tip, scale(toward, size));
      const half = size / 6;

      return {
        shapes: [{ kind: "polygon", points: [tip, add(base, scale(normal, half)), sub(base, scale(normal, half))], filled: true }],
        lineStart: base
      };
    }
    case "open": {
      const base = add(tip, scale(toward, size));
      const half = size * Math.tan(Math.PI / 12);

      return {
        shapes: [
          { kind: "line", start: tip, end: add(base, scale(normal, half)) },
          { kind: "line", start: tip, end: sub(base, scale(normal, half)) }
        ],
        lineStart: tip
      };
    }
    case "tick": {
      const slash = unit({ x: toward.x + normal.x, y: toward.y + normal.y })!;

      return {
        shapes: [{ kind: "line", start: sub(tip, scale(slash, size / 2)), end: add(tip, scale(slash, size / 2)) }],
        lineStart: tip
      };
    }
    case "dot": {
      const radius = size / 2;
      const center = add(tip, scale(toward, radius));
      const points = Array.from({ length: DOT_SIDES }, (_, index) => {
        const angle = (index / DOT_SIDES) * Math.PI * 2;
        return { x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius };
      });

      return { shapes: [{ kind: "polygon", points, filled: true }], lineStart: add(tip, scale(toward, size)) };
    }
    default:
      return { shapes: [], lineStart: tip };
  }
}

/** Curva suave (Catmull-Rom) pelos pontos, amostrada em segmentos. */
export function smoothLeaderPath(points: ReadonlyArray<Point2D>, samples = 8): Point2D[] {
  if (points.length < 3) return [...points];

  const result: Point2D[] = [points[0]!];

  for (let index = 0; index < points.length - 1; index += 1) {
    const p0 = points[Math.max(0, index - 1)]!;
    const p1 = points[index]!;
    const p2 = points[index + 1]!;
    const p3 = points[Math.min(points.length - 1, index + 2)]!;

    for (let step = 1; step <= samples; step += 1) {
      const t = step / samples;
      const t2 = t * t;
      const t3 = t2 * t;
      const blend = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);

      result.push({ x: blend(p0.x, p1.x, p2.x, p3.x), y: blend(p0.y, p1.y, p2.y, p3.y) });
    }
  }

  return result;
}

// ------------------------------------------------------------------------------------------------
// Desenho
// ------------------------------------------------------------------------------------------------

function strokeShape(points: ReadonlyArray<Point2D>): AnnotationShape[] {
  const cleaned = points.filter((point, index) => index === 0 || length(sub(point, points[index - 1]!)) > EPSILON);

  if (cleaned.length < 2) return [];
  if (cleaned.length === 2) return [{ kind: "line", start: cleaned[0]!, end: cleaned[1]! }];

  return [{ kind: "path", points: cleaned }];
}

/** Linhas de chamada, setas e apoios (sem o texto). */
export function multiLeaderLeaderShapes(input: Pick<MultiLeaderShapeInput, "roots" | "lineType" | "arrowType" | "arrowSize">): AnnotationShape[] {
  const shapes: AnnotationShape[] = [];

  if (input.lineType === "none") return shapes;

  for (const root of input.roots) {
    const dogleg = hasDogleg(root.dogleg);
    const connection = multiLeaderConnection(root);

    for (const line of root.lines) {
      // No suave o apoio entra na curva; no reto ele é desenhado uma vez por raiz.
      const path = [...line, root.joint, ...(input.lineType === "spline" && dogleg ? [connection] : [])];

      if (path.length < 2) continue;

      let points: Point2D[] = [...path];
      const direction = unit(sub(path[1]!, path[0]!));
      const firstLength = length(sub(path[1]!, path[0]!));

      if (direction !== null && input.arrowType !== "none" && input.arrowSize > 0 && firstLength > input.arrowSize) {
        const arrow = arrowShapes(input.arrowType, path[0]!, direction, input.arrowSize);

        shapes.push(...arrow.shapes);
        points[0] = arrow.lineStart;
      }

      if (input.lineType === "spline") points = smoothLeaderPath(points);

      shapes.push(...strokeShape(points));
    }

    if (dogleg && input.lineType === "straight") {
      shapes.push({ kind: "line", start: root.joint, end: connection });
    }
  }

  return shapes;
}

/** Texto, moldura e sublinhados. */
export function multiLeaderTextShapes(text: MultiLeaderTextShape, roots: ReadonlyArray<MultiLeaderRootShape>): AnnotationShape[] {
  const shapes: AnnotationShape[] = [];
  const box = multiLeaderTextBox(text);
  const rotation = text.rotation ?? 0;

  if (text.content !== "") {
    shapes.push({
      kind: "text",
      position: text.position,
      content: text.content,
      height: text.height,
      rotation,
      horizontalAlign: text.align,
      verticalAlign: "top",
      ...(text.lineSpacing !== undefined ? { lineSpacing: text.lineSpacing } : {})
    });
  }

  if (text.frame === "rectangle") {
    const gap = text.gap;
    const corners = [
      toWorld(text.position, box, box.minX - gap, box.minY - gap),
      toWorld(text.position, box, box.maxX + gap, box.minY - gap),
      toWorld(text.position, box, box.maxX + gap, box.maxY + gap),
      toWorld(text.position, box, box.minX - gap, box.maxY + gap)
    ];

    shapes.push({ kind: "polygon", points: corners, filled: false });
  } else if (text.frame === "circle") {
    shapes.push({ kind: "circle", center: toWorld(text.position, box, box.circle.x, box.circle.y), radius: box.circle.radius });
  }

  // Sublinhados dos tipos 5, 6 e 8: uma linha do ponto de ligação atravessando o texto.
  for (const root of roots) {
    const side = multiLeaderRootSide(root, text, box);
    const attachment = side === "left" ? text.leftAttachment : text.rightAttachment;

    if (attachment !== 5 && attachment !== 6 && attachment !== 8) continue;

    const start = multiLeaderAttachPoint(text, side);
    const span = box.width + text.gap * 2;
    const end = add(start, scale(box.direction, side === "left" ? span : -span));

    shapes.push({ kind: "line", start, end });
  }

  return shapes;
}

/** Todo o desenho da chamada: setas, linhas, apoios, texto e moldura. */
export function multiLeaderShapes(input: MultiLeaderShapeInput): AnnotationShape[] {
  return [
    ...multiLeaderLeaderShapes(input),
    ...(input.text !== undefined ? multiLeaderTextShapes(input.text, input.roots) : [])
  ];
}

/**
 * Posição das junções que faz o apoio de cada raiz terminar exatamente no ponto de ligação do texto (as pontas das
 * linhas não mudam). Devolve, para cada raiz, o vetor que a junção deve andar.
 */
export function multiLeaderReattachOffsets(roots: ReadonlyArray<MultiLeaderRootShape>, text: MultiLeaderTextShape): ReadonlyArray<Point2D> {
  const box = multiLeaderTextBox(text);

  return roots.map((root) => {
    const side = multiLeaderRootSide(root, text, box);
    const target = multiLeaderAttachPoint(text, side);
    const connection = multiLeaderConnection(root);

    return sub(target, connection);
  });
}
