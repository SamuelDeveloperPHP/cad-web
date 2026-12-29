import {
  arcSweepAngle,
  clipArcToPolygon,
  clipPolygonToPolygon,
  clipPolylineToPolygon,
  clipSegmentToPolygon,
  ellipseArcPoints,
  flattenBezierChain,
  flattenHatchLoop,
  getRectangleCorners,
  hatchLoopDepths,
  hatchParticipatingLoops,
  isFullEllipse,
  normalizeArcAngle,
  pointInsideOrOnPolygon,
  polygonArea,
  textBoundingBox,
  type ArcInterval,
  type HatchLoop,
  type Point2D
} from "@cad-web/cad-geometry";
import type { ArcEntity, BlockReferenceEntity, CadCommand, CadDocument, CadEntity, CircleEntity, HatchEntity, ImageEntity, PolylineEntity } from "./index";
import { imageOutline, imageWorldToPixel } from "./images";
import type { BlockDefinition } from "./index";

/**
 * Recorte de uma inserção de bloco (XCLIP do AutoCAD): as entidades já expandidas no desenho são cortadas pelo
 * polígono da inserção, de modo que tela, seleção, snaps, caixas, PDF, SVG e DXF enxerguem só o que sobra.
 *
 * Regras por tipo (a fronteira do polígono conta como dentro):
 *  - linha, polilinha, retângulo, arco e círculo: viram os pedaços de dentro (arcos continuam arcos exatos);
 *  - elipse e spline: ficam como estão quando inteiras dentro; do contrário viram polilinhas dos pedaços de dentro;
 *  - hachura: cada laço é recortado e a região preenchida é a mesma (laços entram em "normal", pela paridade);
 *  - imagem: o recorte da imagem é cruzado com o polígono, uma imagem por pedaço;
 *  - ponto: fica se estiver dentro; texto: fica inteiro se o centro da sua caixa estiver dentro.
 */

const EPSILON = 1e-9;
const TWO_PI = Math.PI * 2;

/** O polígono serve para recortar? (3 ou mais vértices e área não nula). */
export function isUsableClip(polygon: ReadonlyArray<Point2D> | undefined): polygon is ReadonlyArray<Point2D> {
  return polygon !== undefined && polygon.length >= 3 && Math.abs(polygonArea(polygon)) > EPSILON;
}

/** Recorta as entidades expandidas pelo polígono (em coordenadas do desenho). */
export function clipEntitiesToPolygon(entities: ReadonlyArray<CadEntity>, polygon: ReadonlyArray<Point2D>): CadEntity[] {
  const result: CadEntity[] = [];

  for (const entity of entities) {
    const pieces = clipEntity(entity, polygon);

    // Um pedaço só mantém o id; vários ganham um sufixo estável pela ordem.
    pieces.forEach((piece, index) => {
      result.push(pieces.length > 1 ? { ...piece, id: `${entity.id}~c${index}` } : piece);
    });
  }

  return result;
}

function clipEntity(entity: CadEntity, polygon: ReadonlyArray<Point2D>): CadEntity[] {
  switch (entity.type) {
    case "line":
      return clipSegmentToPolygon(entity.start, entity.end, polygon).map(([start, end], _index, pieces) => (pieces.length === 1 && samePoint(start, entity.start) && samePoint(end, entity.end) ? entity : { ...entity, start, end }));
    case "polyline":
      return clipPolylineEntity(entity, polygon);
    case "rectangle": {
      const pieces = clipPolylinePoints(getRectangleCorners(entity), true, polygon);

      return pieces.kind === "inside" ? [entity] : pieces.lines.map((line) => ({ ...strip(entity), type: "polyline", points: line, closed: false } as unknown as CadEntity));
    }
    case "circle":
      return clipCircle(entity, polygon);
    case "arc":
      return clipArc(entity, polygon);
    case "ellipse": {
      const full = isFullEllipse(entity);
      const sweep = full ? TWO_PI : Math.abs(normalizeSweep(entity.startAngle ?? 0, entity.endAngle ?? 0));
      const samples = Math.max(48, Math.ceil((sweep / TWO_PI) * 360));
      const sampled = ellipseArcPoints(entity, samples);
      const points = full ? sampled.slice(0, -1) : sampled;
      const pieces = clipPolylinePoints(points, full, polygon);

      return pieces.kind === "inside" ? [entity] : pieces.lines.map((line) => ({ ...strip(entity), type: "polyline", points: line, closed: false } as unknown as CadEntity));
    }
    case "spline": {
      const flat = flattenBezierChain(entity.controlPoints);
      const points = entity.closed && flat.length > 1 && samePoint(flat[0]!, flat[flat.length - 1]!) ? flat.slice(0, -1) : flat;
      const pieces = clipPolylinePoints(points, entity.closed, polygon);

      return pieces.kind === "inside"
        ? [entity]
        : pieces.lines.map((line) => ({ id: entity.id, layerId: entity.layerId, ...baseProps(entity), type: "polyline", points: line, closed: false, ...(entity.elevation !== undefined ? { elevation: entity.elevation } : {}) } as unknown as CadEntity));
    }
    case "point":
      return pointInsideOrOnPolygon(entity.position, polygon) ? [entity] : [];
    case "text": {
      const box = textBoundingBox(entity);

      return pointInsideOrOnPolygon({ x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 }, polygon) ? [entity] : [];
    }
    case "hatch":
      return clipHatch(entity, polygon);
    case "image":
      return clipImage(entity, polygon);
    default:
      // Cotas, anotações, blocos e janelas não aparecem na expansão (viram partes ou ficam de fora).
      return [entity];
  }
}

function normalizeSweep(start: number, end: number): number {
  const sweep = normalizeArcAngle(end - start);

  return sweep === 0 ? TWO_PI : sweep;
}

function samePoint(a: Point2D, b: Point2D): boolean {
  return Math.abs(a.x - b.x) <= 1e-7 && Math.abs(a.y - b.y) <= 1e-7;
}

// Propriedades comuns de estilo (cor, tipo de linha, espessura...) sem a geometria.
function baseProps(entity: CadEntity): Record<string, unknown> {
  const { type: _type, ...rest } = entity as unknown as Record<string, unknown>;
  const result: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(rest)) {
    if (!GEOMETRY_KEYS.has(key) && key !== "id" && key !== "layerId") {
      result[key] = value;
    }
  }

  return result;
}

const GEOMETRY_KEYS = new Set(["start", "end", "points", "closed", "controlPoints", "fitPoints", "center", "radius", "radiusX", "radiusY", "rotation", "startAngle", "endAngle", "clockwise", "x", "y", "width", "height", "position", "loops", "elevation"]);

function strip(entity: CadEntity): { id: string; layerId: string } & Record<string, unknown> {
  return { id: entity.id, layerId: entity.layerId, ...baseProps(entity) };
}

// ---------------------------------------------------------------------------------------------------
// Polilinhas

type PolylinePieces = Readonly<{ kind: "inside" } | { kind: "pieces"; lines: ReadonlyArray<ReadonlyArray<Point2D>> }>;

function clipPolylinePoints(points: ReadonlyArray<Point2D>, closed: boolean, polygon: ReadonlyArray<Point2D>): PolylinePieces {
  const count = points.length;
  const segments = closed ? count : count - 1;
  let whole = count >= 2;

  for (let index = 0; whole && index < segments; index += 1) {
    const from = points[index]!;
    const to = points[(index + 1) % count]!;
    const pieces = clipSegmentToPolygon(from, to, polygon);

    whole = pieces.length === 1 && samePoint(pieces[0]![0], from) && samePoint(pieces[0]![1], to);
  }

  if (whole) {
    return { kind: "inside" };
  }

  return { kind: "pieces", lines: clipPolylineToPolygon(points, closed, polygon) };
}

function clipPolylineEntity(entity: PolylineEntity, polygon: ReadonlyArray<Point2D>): CadEntity[] {
  // Polígono preenchido (setas): os pedaços são regiões, não traços.
  if (entity.filled === true && entity.closed) {
    const pieces = clipPolygonToPolygon(entity.points, polygon);
    const original = Math.abs(polygonArea(entity.points));
    const kept = pieces.reduce((sum, piece) => sum + Math.abs(polygonArea(piece)), 0);

    if (pieces.length === 0) {
      return [];
    }

    if (Math.abs(kept - original) <= Math.max(EPSILON, original * 1e-9)) {
      return [entity];
    }

    return pieces.map((points) => ({ ...entity, points }));
  }

  const clipped = clipPolylinePoints(entity.points, entity.closed, polygon);

  if (clipped.kind === "inside") {
    return [entity];
  }

  return clipped.lines.map((points) => ({ ...entity, points, closed: false }));
}

// ---------------------------------------------------------------------------------------------------
// Círculos e arcos

// Une o último e o primeiro intervalo quando o arco é uma volta inteira (a emenda passa pelo ângulo inicial).
function joinWrap(intervals: ReadonlyArray<ArcInterval>, sweep: number): ArcInterval[] {
  if (intervals.length > 1 && sweep >= TWO_PI - 1e-9) {
    const first = intervals[0]!;
    const last = intervals[intervals.length - 1]!;

    if (first.from <= 1e-9 && last.to >= sweep - 1e-9) {
      return [...intervals.slice(1, -1), { from: last.from, to: first.to + sweep }];
    }
  }

  return [...intervals];
}

function clipCircle(entity: CircleEntity, polygon: ReadonlyArray<Point2D>): CadEntity[] {
  const intervals = joinWrap(clipArcToPolygon(entity.center, entity.radius, 0, TWO_PI, 1, polygon), TWO_PI);

  if (intervals.length === 1 && intervals[0]!.from <= 1e-9 && intervals[0]!.to >= TWO_PI - 1e-9) {
    return [entity];
  }

  return intervals.map((interval) => ({ ...entity, type: "arc", startAngle: normalizeArcAngle(interval.from), endAngle: normalizeArcAngle(interval.to), clockwise: true } as unknown as ArcEntity));
}

function clipArc(entity: ArcEntity, polygon: ReadonlyArray<Point2D>): CadEntity[] {
  const sweep = arcSweepAngle(entity.startAngle, entity.endAngle, entity.clockwise);

  if (sweep <= EPSILON) {
    return [entity];
  }

  const direction = entity.clockwise ? 1 : -1;
  const intervals = clipArcToPolygon(entity.center, entity.radius, entity.startAngle, sweep, direction, polygon);

  if (intervals.length === 1 && intervals[0]!.from <= 1e-9 && intervals[0]!.to >= sweep - 1e-9) {
    return [entity];
  }

  return intervals.map((interval) => ({
    ...entity,
    startAngle: normalizeArcAngle(entity.startAngle + direction * interval.from),
    endAngle: normalizeArcAngle(entity.startAngle + direction * interval.to)
  }));
}

// ---------------------------------------------------------------------------------------------------
// Hachuras

function clipHatch(entity: HatchEntity, polygon: ReadonlyArray<Point2D>): CadEntity[] {
  const flattened = entity.loops.map((loop) => flattenHatchLoop(loop));
  const depths = hatchLoopDepths(flattened);
  const participating = hatchParticipatingLoops(depths, entity.islands ?? "normal");
  const loops: HatchLoop[] = [];
  let changed = participating.length !== entity.loops.length;

  for (const index of participating) {
    const loop = entity.loops[index]!;
    const points = flattened[index]!;
    const area = Math.abs(polygonArea(points));
    const pieces = clipPolygonToPolygon(points, polygon);
    const kept = pieces.reduce((sum, piece) => sum + Math.abs(polygonArea(piece)), 0);

    if (pieces.length === 0) {
      changed = true;
      continue;
    }

    // O laço está inteiro dentro: segue como estava (com os arcos por bulge).
    if (Math.abs(kept - area) <= Math.max(EPSILON, area * 1e-9)) {
      loops.push(loop);
      continue;
    }

    changed = true;
    loops.push(...pieces.map((piece): HatchLoop => ({ points: piece })));
  }

  if (loops.length === 0) {
    return [];
  }

  if (!changed) {
    return [entity];
  }

  // As peças recortadas de laços que se sobrepõem se alternam pela paridade, como os laços originais.
  return [{ ...entity, loops, islands: "normal" }];
}

// ---------------------------------------------------------------------------------------------------
// Imagens

function clipImage(entity: ImageEntity, polygon: ReadonlyArray<Point2D>): CadEntity[] {
  const outline = imageOutline(entity);
  const pieces = clipPolygonToPolygon(outline, polygon);

  if (pieces.length === 0) {
    return [];
  }

  const original = Math.abs(polygonArea(outline));
  const kept = pieces.reduce((sum, piece) => sum + Math.abs(polygonArea(piece)), 0);

  if (Math.abs(kept - original) <= Math.max(EPSILON, original * 1e-9)) {
    return [entity];
  }

  const result: CadEntity[] = [];

  for (const piece of pieces) {
    const pixels: Point2D[] = [];

    for (const point of piece) {
      const pixel = imageWorldToPixel(entity, point);

      if (pixel !== null) {
        pixels.push(pixel);
      }
    }

    if (pixels.length >= 3) {
      result.push({ ...entity, clip: pixels });
    }
  }

  return result;
}

// ---------------------------------------------------------------------------------------------------
// Comando

export type BlockClipChange = Readonly<{
  // Novo polígono (nas coordenadas da definição); null apaga o recorte.
  clip?: ReadonlyArray<Point2D> | null;
  // Liga (false) ou desliga (true) o recorte sem apagá-lo.
  off?: boolean;
}>;

/** Define, apaga, liga ou desliga o recorte (XCLIP) de uma inserção num único desfazer. */
export class SetBlockClipCommand implements CadCommand {
  readonly type = "SetBlockClipCommand";
  readonly description = "Sets the clip boundary of a block reference.";
  private previous: BlockReferenceEntity | undefined;

  constructor(readonly entityId: string, readonly change: BlockClipChange) {}

  get id(): string {
    return `cmd_set_block_clip_${this.entityId}`;
  }

  execute(document: CadDocument): CadDocument {
    const index = document.entities.findIndex((entity) => entity.id === this.entityId && entity.type === "block");

    if (index === -1) {
      return document;
    }

    const current = document.entities[index] as BlockReferenceEntity;
    const { clip, clipOff, ...rest } = current;
    const nextClip = this.change.clip === undefined ? clip : this.change.clip === null ? undefined : this.change.clip;
    const nextOff = this.change.clip === null ? false : this.change.off !== undefined ? this.change.off : clipOff === true;
    const next: BlockReferenceEntity = {
      ...rest,
      ...(nextClip !== undefined ? { clip: nextClip } : {}),
      ...(nextClip !== undefined && nextOff ? { clipOff: true } : {})
    };

    this.previous = current;

    return { ...document, entities: document.entities.map((entity, position) => (position === index ? next : entity)) };
  }

  undo(document: CadDocument): CadDocument {
    const previous = this.previous;

    if (previous === undefined) {
      return document;
    }

    return { ...document, entities: document.entities.map((entity) => (entity.id === this.entityId ? previous : entity)) };
  }
}

/** O polígono (nas coordenadas da definição) do retângulo de dois cantos. */
export function clipRectangle(first: Point2D, second: Point2D): ReadonlyArray<Point2D> {
  return [
    { x: Math.min(first.x, second.x), y: Math.min(first.y, second.y) },
    { x: Math.max(first.x, second.x), y: Math.min(first.y, second.y) },
    { x: Math.max(first.x, second.x), y: Math.max(first.y, second.y) },
    { x: Math.min(first.x, second.x), y: Math.max(first.y, second.y) }
  ];
}

/**
 * Leva um ponto do desenho às coordenadas da definição do bloco (o inverso da matriz da inserção): é nelas que o
 * polígono de recorte é guardado. Devolve null quando a inserção tem escala zero.
 */
export function worldToBlockPoint(reference: BlockReferenceEntity, definition: BlockDefinition, point: Point2D): Point2D | null {
  const scaleX = reference.scaleX ?? 1;
  const scaleY = reference.scaleY ?? 1;

  if (Math.abs(scaleX) < EPSILON || Math.abs(scaleY) < EPSILON) {
    return null;
  }

  const rotation = reference.rotation ?? 0;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const dx = point.x - reference.position.x;
  const dy = point.y - reference.position.y;

  return {
    x: (dx * cos + dy * sin) / scaleX + definition.basePoint.x,
    y: (-dx * sin + dy * cos) / scaleY + definition.basePoint.y
  };
}

/** O contrário: um ponto nas coordenadas da definição, no desenho (para mostrar ou gerar o contorno do recorte). */
export function blockPointToWorld(reference: BlockReferenceEntity, definition: BlockDefinition, point: Point2D): Point2D {
  const scaleX = reference.scaleX ?? 1;
  const scaleY = reference.scaleY ?? 1;
  const rotation = reference.rotation ?? 0;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const x = (point.x - definition.basePoint.x) * scaleX;
  const y = (point.y - definition.basePoint.y) * scaleY;

  return { x: reference.position.x + x * cos - y * sin, y: reference.position.y + x * sin + y * cos };
}

/** Converte um contorno desenhado no desenho em polígono de recorte (coordenadas da definição); null se algum ponto não converte. */
export function worldOutlineToBlockClip(reference: BlockReferenceEntity, definition: BlockDefinition, outline: ReadonlyArray<Point2D>): Point2D[] | null {
  const converted: Point2D[] = [];

  for (const point of outline) {
    const local = worldToBlockPoint(reference, definition, point);

    if (local === null) {
      return null;
    }

    converted.push(local);
  }

  return converted;
}
