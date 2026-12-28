import { boundingBoxContainsPoint, convertUnit, distancePointToSegment, isValidOutline, pointInPolygon, transformPoint, type BoundingBox, type Matrix2D, type Point2D } from "@cad-web/cad-geometry";
import type { PolylineEntity, ViewportEntity } from "./index";

/**
 * Janela de layout (viewport): geometria e escala. O contorno mora no papel (mm): o retângulo x/y/width/height ou, na
 * janela poligonal, o polígono `clip` (x/y/width/height guardam então a caixa dele). O modelo aparece dentro do
 * contorno na escala `scale` (papel:modelo, adimensional), com o ponto `center` do modelo no `anchor` do papel (o
 * centro do retângulo quando não há âncora) e girado de `twist`. As transformações do papel (mover, girar, escalar,
 * espelhar, esticar) mudam o contorno; girar acrescenta o giro à vista, e editar o contorno não move o conteúdo.
 */

const MIN_SIZE_MM = 1;
const TWO_PI = Math.PI * 2;
const EPSILON = 1e-9;

export const VIEWPORT_MIN_SIZE_MM = MIN_SIZE_MM;

function boxOf(points: ReadonlyArray<Point2D>): BoundingBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const point of points) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }

  return { minX, minY, maxX, maxY };
}

/** A janela é poligonal (tem `clip` com três ou mais vértices). */
export function isClippedViewport(viewport: Pick<ViewportEntity, "clip">): boolean {
  return viewport.clip !== undefined && viewport.clip.length >= 3;
}

/** Vértices do contorno no papel (sentido horário na tela, partindo do canto superior esquerdo, no retângulo). */
export function viewportOutline(viewport: ViewportEntity): ReadonlyArray<Point2D> {
  if (isClippedViewport(viewport)) {
    return viewport.clip!;
  }

  return [
    { x: viewport.x, y: viewport.y },
    { x: viewport.x + viewport.width, y: viewport.y },
    { x: viewport.x + viewport.width, y: viewport.y + viewport.height },
    { x: viewport.x, y: viewport.y + viewport.height }
  ];
}

export function viewportBoundingBox(viewport: ViewportEntity): BoundingBox {
  return isClippedViewport(viewport) ? boxOf(viewport.clip!) : { minX: viewport.x, minY: viewport.y, maxX: viewport.x + viewport.width, maxY: viewport.y + viewport.height };
}

export function viewportPaperCenter(viewport: ViewportEntity): Point2D {
  return { x: viewport.x + viewport.width / 2, y: viewport.y + viewport.height / 2 };
}

/** Ponto do papel em que o `center` do modelo aparece. */
export function viewportAnchor(viewport: ViewportEntity): Point2D {
  return viewport.anchor ?? viewportPaperCenter(viewport);
}

/** O ponto (papel) está dentro do contorno da janela, bordas incluídas (com folga `tolerance`, em mm). */
export function viewportContainsPaperPoint(viewport: ViewportEntity, point: Point2D, tolerance = 1e-6): boolean {
  const box = viewportBoundingBox(viewport);

  if (point.x < box.minX - tolerance || point.x > box.maxX + tolerance || point.y < box.minY - tolerance || point.y > box.maxY + tolerance) {
    return false;
  }

  if (!isClippedViewport(viewport)) {
    return true;
  }

  const outline = viewport.clip!;

  if (pointInPolygon(point, outline)) {
    return true;
  }

  return outline.some((vertex, index) => distancePointToSegment(point, vertex, outline[(index + 1) % outline.length]!) <= tolerance);
}

/** O contorno da janela como polilinha fechada (seleção, snaps, destaque e desenho da moldura). */
export function viewportAsPolyline(viewport: ViewportEntity): PolylineEntity {
  return { id: viewport.id, layerId: viewport.layerId, type: "polyline", points: viewportOutline(viewport).map((point) => ({ ...point })), closed: true };
}

/** A janela com o contorno `outline` (polígono) e a caixa em dia; âncora, centro, escala e giro ficam como estavam. */
export function withViewportOutline(viewport: ViewportEntity, outline: ReadonlyArray<Point2D>): ViewportEntity {
  const box = boxOf(outline);
  return { ...viewport, clip: outline.map((point) => ({ ...point })), x: box.minX, y: box.minY, width: box.maxX - box.minX, height: box.maxY - box.minY, anchor: viewportAnchor(viewport) };
}

function reorient(viewport: ViewportEntity, outline: ReadonlyArray<Point2D>, anchor: Point2D, twist: number): ViewportEntity {
  const next = withViewportOutline(viewport, outline);
  const normalized = ((twist % TWO_PI) + TWO_PI) % TWO_PI;
  const { twist: _twist, ...rest } = next;
  return { ...rest, anchor, ...(Math.min(normalized, TWO_PI - normalized) > EPSILON ? { twist: normalized } : {}) };
}

function rotatePoint(point: Point2D, pivot: Point2D, angleRadians: number): Point2D {
  const cos = Math.cos(angleRadians);
  const sin = Math.sin(angleRadians);
  const dx = point.x - pivot.x;
  const dy = point.y - pivot.y;
  return { x: pivot.x + dx * cos - dy * sin, y: pivot.y + dx * sin + dy * cos };
}

export function moveViewport(viewport: ViewportEntity, displacement: Point2D): ViewportEntity {
  const moved = { ...viewport, x: viewport.x + displacement.x, y: viewport.y + displacement.y };
  const shift = (point: Point2D): Point2D => ({ x: point.x + displacement.x, y: point.y + displacement.y });
  return {
    ...moved,
    ...(viewport.clip === undefined ? {} : { clip: viewport.clip.map(shift) }),
    ...(viewport.anchor === undefined ? {} : { anchor: shift(viewport.anchor) })
  };
}

/**
 * Girar a seleção leva a janela inteira em volta do pivô e gira a vista junto (o modelo continua no mesmo lugar
 * dentro dela). Um retângulo que gira vira janela poligonal; girar zero não muda nada.
 */
export function rotateViewport(viewport: ViewportEntity, pivot: Point2D, angleRadians: number): ViewportEntity {
  if (Math.abs(angleRadians) <= EPSILON) {
    return viewport;
  }

  return reorient(
    viewport,
    viewportOutline(viewport).map((point) => rotatePoint(point, pivot, angleRadians)),
    rotatePoint(viewportAnchor(viewport), pivot, angleRadians),
    (viewport.twist ?? 0) + angleRadians
  );
}

// Escalar a seleção redimensiona o contorno em torno do pivô; a escala do modelo (o conteúdo) não muda.
export function scaleViewport(viewport: ViewportEntity, pivot: Point2D, factor: number): ViewportEntity {
  if (!(factor > 0) || !Number.isFinite(factor)) {
    return viewport;
  }

  const scalePoint = (point: Point2D): Point2D => ({ x: pivot.x + (point.x - pivot.x) * factor, y: pivot.y + (point.y - pivot.y) * factor });

  return {
    ...viewport,
    x: pivot.x + (viewport.x - pivot.x) * factor,
    y: pivot.y + (viewport.y - pivot.y) * factor,
    width: viewport.width * factor,
    height: viewport.height * factor,
    ...(viewport.clip === undefined ? {} : { clip: viewport.clip.map(scalePoint) }),
    ...(viewport.anchor === undefined ? {} : { anchor: scalePoint(viewport.anchor) })
  };
}

// Espelhar leva o contorno para o outro lado do eixo; o conteúdo não é espelhado (a vista continua legível).
export function mirrorViewport(viewport: ViewportEntity, matrix: Matrix2D): ViewportEntity {
  if (!isClippedViewport(viewport)) {
    const center = transformPoint(viewportPaperCenter(viewport), matrix);
    const moved = { ...viewport, x: center.x - viewport.width / 2, y: center.y - viewport.height / 2 };
    return viewport.anchor === undefined ? moved : { ...moved, anchor: transformPoint(viewport.anchor, matrix) };
  }

  return reorient(viewport, viewport.clip!.map((point) => transformPoint(point, matrix)), transformPoint(viewportAnchor(viewport), matrix), viewport.twist ?? 0);
}

/**
 * Esticar com janela de captura: no retângulo, as arestas cujos cantos estão dentro da janela andam (com os quatro
 * cantos dentro, a janela inteira se move; se as arestas se cruzarem, fica como estava). Na janela poligonal, andam os
 * vértices dentro da janela de captura, e a janela só muda se o resultado continuar um polígono simples.
 */
export function stretchViewport(viewport: ViewportEntity, window: BoundingBox, displacement: Point2D): ViewportEntity {
  if (isClippedViewport(viewport)) {
    const outline = viewport.clip!;
    const moved = outline.map((point) => (boundingBoxContainsPoint(window, point) ? { x: point.x + displacement.x, y: point.y + displacement.y } : point));

    if (!outline.some((point) => boundingBoxContainsPoint(window, point))) {
      return viewport;
    }

    if (outline.every((point) => boundingBoxContainsPoint(window, point))) {
      return moveViewport(viewport, displacement);
    }

    return viewportOutlineIsValid(moved) ? withViewportOutline(viewport, moved) : viewport;
  }

  const left = viewport.x;
  const right = viewport.x + viewport.width;
  const top = viewport.y;
  const bottom = viewport.y + viewport.height;
  const inside = (x: number, y: number) => boundingBoxContainsPoint(window, { x, y });
  const topLeft = inside(left, top);
  const topRight = inside(right, top);
  const bottomLeft = inside(left, bottom);
  const bottomRight = inside(right, bottom);

  if (!topLeft && !topRight && !bottomLeft && !bottomRight) {
    return viewport;
  }

  const nextLeft = left + (topLeft || bottomLeft ? displacement.x : 0);
  const nextRight = right + (topRight || bottomRight ? displacement.x : 0);
  const nextTop = top + (topLeft || topRight ? displacement.y : 0);
  const nextBottom = bottom + (bottomLeft || bottomRight ? displacement.y : 0);

  if (nextRight - nextLeft < MIN_SIZE_MM || nextBottom - nextTop < MIN_SIZE_MM) {
    return viewport;
  }

  return { ...viewport, x: nextLeft, y: nextTop, width: nextRight - nextLeft, height: nextBottom - nextTop };
}

/** Polígono com 3 ou mais vértices, área não nula, caixa de pelo menos 1 mm e sem arestas que se cruzam. */
export function viewportOutlineIsValid(outline: ReadonlyArray<Point2D>): boolean {
  return isValidOutline(outline, MIN_SIZE_MM);
}

/** Janela poligonal a partir de um contorno (por exemplo, uma polilinha fechada); `null` se o contorno não servir. */
export function viewportFromOutline(viewport: ViewportEntity, outline: ReadonlyArray<Point2D>): ViewportEntity | null {
  return viewportOutlineIsValid(outline) ? withViewportOutline(viewport, outline) : null;
}

/** A janela volta a ser o retângulo da caixa do contorno (sem recorte); a vista não muda. */
export function viewportToRectangle(viewport: ViewportEntity): ViewportEntity {
  const { clip: _clip, ...rest } = viewport;
  return { ...rest, anchor: viewportAnchor(viewport) };
}

// ---------------------------------------------------------------------------------------------------------------
// Escala e enquadramento

export type ViewportScale = Readonly<{ label: string; ratio: number }>;

// Escalas de uso corrente (NBR 8196: reduções 1:2 a 1:500 e ampliações 2:1 a 10:1) mais as de implantação e
// topografia (1:750 a 1:10 000).
export const VIEWPORT_STANDARD_SCALES: ReadonlyArray<ViewportScale> = Object.freeze([
  { label: "10:1", ratio: 10 },
  { label: "5:1", ratio: 5 },
  { label: "2:1", ratio: 2 },
  { label: "1:1", ratio: 1 },
  { label: "1:2", ratio: 1 / 2 },
  { label: "1:5", ratio: 1 / 5 },
  { label: "1:10", ratio: 1 / 10 },
  { label: "1:20", ratio: 1 / 20 },
  { label: "1:25", ratio: 1 / 25 },
  { label: "1:50", ratio: 1 / 50 },
  { label: "1:75", ratio: 1 / 75 },
  { label: "1:100", ratio: 1 / 100 },
  { label: "1:125", ratio: 1 / 125 },
  { label: "1:150", ratio: 1 / 150 },
  { label: "1:200", ratio: 1 / 200 },
  { label: "1:250", ratio: 1 / 250 },
  { label: "1:500", ratio: 1 / 500 },
  { label: "1:750", ratio: 1 / 750 },
  { label: "1:1000", ratio: 1 / 1000 },
  { label: "1:1500", ratio: 1 / 1500 },
  { label: "1:2000", ratio: 1 / 2000 },
  { label: "1:5000", ratio: 1 / 5000 },
  { label: "1:10000", ratio: 1 / 10000 }
]);

function formatPart(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

/** "1:100", "2:1", "1" (1:1) ou "1:133,333" para escalas fora da lista. */
export function viewportScaleLabel(ratio: number): string {
  if (!(ratio > 0) || !Number.isFinite(ratio)) {
    return "—";
  }

  const standard = VIEWPORT_STANDARD_SCALES.find((scale) => Math.abs(scale.ratio - ratio) <= scale.ratio * 1e-9);

  if (standard !== undefined) {
    return standard.label;
  }

  return ratio >= 1 ? `${formatPart(ratio)}:1` : `1:${formatPart(1 / ratio)}`;
}

/** Lê "1:50", "2:1", "50" (1:50) ou "0,5:1"; `null` se não for uma escala positiva. */
export function parseViewportScale(text: string): number | null {
  const normalized = text.trim().replace(/\s+/g, "").replace(",", ".");
  const parts = normalized.split(":");

  if (parts.length > 2 || parts.some((part) => part === "" || !/^\d*\.?\d+$/.test(part))) {
    return null;
  }

  const first = Number(parts[0]);
  const second = parts.length === 2 ? Number(parts[1]) : null;
  const ratio = second === null ? 1 / first : first / second;
  return Number.isFinite(ratio) && ratio > 0 && ratio <= 1000 && ratio >= 1 / 1_000_000 ? ratio : null;
}

/** mm de papel por unidade do desenho na escala da janela. */
export function viewportPaperPerUnit(viewport: Pick<ViewportEntity, "scale">, units: string): number {
  return viewport.scale * convertUnit(1, units, "mm");
}

/** Ponto do modelo para o papel (mm, Y para baixo) pela janela, com a escala, a âncora e o giro da vista. */
export function viewportModelToPaper(viewport: ViewportEntity, units: string, point: Point2D): Point2D {
  const perUnit = viewportPaperPerUnit(viewport, units);
  const anchor = viewportAnchor(viewport);
  const local = { x: (point.x - viewport.center.x) * perUnit, y: (point.y - viewport.center.y) * perUnit };
  const rotated = rotatePoint(local, { x: 0, y: 0 }, viewport.twist ?? 0);
  return { x: anchor.x + rotated.x, y: anchor.y + rotated.y };
}

/** Ponto do papel para o modelo pela janela (inverso de `viewportModelToPaper`). */
export function viewportPaperToModel(viewport: ViewportEntity, units: string, point: Point2D): Point2D {
  const perUnit = viewportPaperPerUnit(viewport, units);
  const anchor = viewportAnchor(viewport);
  const local = rotatePoint({ x: point.x - anchor.x, y: point.y - anchor.y }, { x: 0, y: 0 }, -(viewport.twist ?? 0));
  return { x: viewport.center.x + local.x / perUnit, y: viewport.center.y + local.y / perUnit };
}

/** Contorno da janela no modelo (unidades do desenho): a região do modelo que a janela mostra. */
export function viewportModelRegion(viewport: ViewportEntity, units: string): ReadonlyArray<Point2D> {
  return viewportOutline(viewport).map((point) => viewportPaperToModel(viewport, units, point));
}

/** Menor caixa do modelo (unidades do desenho) que contém a parte mostrada pela janela. */
export function viewportModelWindow(viewport: ViewportEntity, units: string): BoundingBox {
  return boxOf(viewportModelRegion(viewport, units));
}

/**
 * Maior escala da lista em que `bounds` (modelo) cabe no retângulo da janela, com folga (`fill`, padrão 95 %).
 * Sem uma escala da lista que sirva (modelo enorme), devolve a escala exata de ajuste.
 */
export function fitViewportScale(widthMm: number, heightMm: number, bounds: BoundingBox, units: string, fill = 0.95): number {
  const width = Math.max(bounds.maxX - bounds.minX, 1e-9);
  const height = Math.max(bounds.maxY - bounds.minY, 1e-9);
  const mmPerUnit = convertUnit(1, units, "mm");
  const exact = Math.min((widthMm * fill) / (width * mmPerUnit), (heightMm * fill) / (height * mmPerUnit));
  const fitting = VIEWPORT_STANDARD_SCALES.find((scale) => scale.ratio <= exact * (1 + 1e-9));
  return fitting?.ratio ?? exact;
}

export type ViewportFit = Readonly<{ scale: number; center: Point2D; anchor?: Point2D }>;

/**
 * Enquadra `bounds` (modelo) na janela: considera o giro da vista e, na janela poligonal, o contorno (os quatro cantos
 * da caixa do modelo ficam dentro do polígono). Escolhe a maior escala padrão que serve (ou a exata, sem uma da lista),
 * com o centro da caixa do modelo no centro da caixa do contorno (`standard: false` devolve sempre a escala exata,
 * para o zoom por janela). A âncora só entra no resultado quando a janela já
 * tem uma ou é poligonal; numa janela retangular sem âncora ela acompanha o centro do retângulo.
 */
export function fitViewportToBounds(viewport: ViewportEntity, bounds: BoundingBox, units: string, options: Readonly<{ fill?: number; standard?: boolean }> = {}): ViewportFit {
  const fill = options.fill ?? 0.95;
  const standard = options.standard ?? true;
  const box = viewportBoundingBox(viewport);
  const twist = viewport.twist ?? 0;
  const cos = Math.abs(Math.cos(twist));
  const sin = Math.abs(Math.sin(twist));
  const width = Math.max(bounds.maxX - bounds.minX, 1e-9);
  const height = Math.max(bounds.maxY - bounds.minY, 1e-9);
  const rotatedWidth = width * cos + height * sin;
  const rotatedHeight = width * sin + height * cos;
  const mmPerUnit = convertUnit(1, units, "mm");
  const center = { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 };
  const target = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
  let exact = Math.min(((box.maxX - box.minX) * fill) / (rotatedWidth * mmPerUnit), ((box.maxY - box.minY) * fill) / (rotatedHeight * mmPerUnit));

  // Na janela poligonal a caixa do modelo girada precisa caber no polígono, não só na caixa dele.
  const clipped = isClippedViewport(viewport);
  const cornersInside = (scale: number): boolean => {
    if (!clipped) {
      return true;
    }

    const candidate: ViewportEntity = { ...viewport, scale, center, anchor: target };
    return [
      { x: bounds.minX, y: bounds.minY },
      { x: bounds.maxX, y: bounds.minY },
      { x: bounds.maxX, y: bounds.maxY },
      { x: bounds.minX, y: bounds.maxY }
    ].every((corner) => viewportContainsPaperPoint(candidate, viewportModelToPaper(candidate, units, corner), 1e-6));
  };

  for (let step = 0; step < 80 && !cornersInside(exact); step += 1) {
    exact *= 0.92;
  }

  const fitting = standard ? VIEWPORT_STANDARD_SCALES.find((scale) => scale.ratio <= exact * (1 + 1e-9) && cornersInside(scale.ratio)) : undefined;
  const withAnchor = isClippedViewport(viewport) || viewport.anchor !== undefined;
  return { scale: fitting?.ratio ?? exact, center, ...(withAnchor ? { anchor: target } : {}) };
}

/** A janela com a escala (e, se pedido, o centro) trocados, mantendo o centro atual do modelo no meio. */
export function withViewportScale(viewport: ViewportEntity, ratio: number): ViewportEntity {
  return viewport.locked === true || !(ratio > 0) || !Number.isFinite(ratio) ? viewport : { ...viewport, scale: ratio };
}
