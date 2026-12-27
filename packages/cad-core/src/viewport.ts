import { boundingBoxContainsPoint, convertUnit, transformPoint, type BoundingBox, type Matrix2D, type Point2D } from "@cad-web/cad-geometry";
import type { ViewportEntity } from "./index";

/**
 * Janela de layout (viewport): geometria e escala. O retângulo mora no papel (mm); o modelo aparece dentro dele
 * na escala `scale` (papel:modelo, adimensional), com `center` (ponto do modelo) no centro do retângulo. As
 * transformações do papel (mover, girar, escalar, espelhar, esticar) só mudam o retângulo: a escala do modelo e o
 * enquadramento continuam os mesmos, e a janela não gira (continua com os lados paralelos ao papel).
 */

const MIN_SIZE_MM = 1;

export const VIEWPORT_MIN_SIZE_MM = MIN_SIZE_MM;

export function viewportBoundingBox(viewport: ViewportEntity): BoundingBox {
  return { minX: viewport.x, minY: viewport.y, maxX: viewport.x + viewport.width, maxY: viewport.y + viewport.height };
}

export function viewportPaperCenter(viewport: ViewportEntity): Point2D {
  return { x: viewport.x + viewport.width / 2, y: viewport.y + viewport.height / 2 };
}

function withCenter(viewport: ViewportEntity, center: Point2D): ViewportEntity {
  return { ...viewport, x: center.x - viewport.width / 2, y: center.y - viewport.height / 2 };
}

export function moveViewport(viewport: ViewportEntity, displacement: Point2D): ViewportEntity {
  return { ...viewport, x: viewport.x + displacement.x, y: viewport.y + displacement.y };
}

// Girar a seleção leva o centro da janela em volta do pivô; a janela em si continua paralela ao papel.
export function rotateViewport(viewport: ViewportEntity, pivot: Point2D, angleRadians: number): ViewportEntity {
  const center = viewportPaperCenter(viewport);
  const cos = Math.cos(angleRadians);
  const sin = Math.sin(angleRadians);
  const dx = center.x - pivot.x;
  const dy = center.y - pivot.y;
  return withCenter(viewport, { x: pivot.x + dx * cos - dy * sin, y: pivot.y + dx * sin + dy * cos });
}

// Escalar a seleção redimensiona o retângulo em torno do pivô; a escala do modelo (o conteúdo) não muda.
export function scaleViewport(viewport: ViewportEntity, pivot: Point2D, factor: number): ViewportEntity {
  if (!(factor > 0) || !Number.isFinite(factor)) {
    return viewport;
  }

  return {
    ...viewport,
    x: pivot.x + (viewport.x - pivot.x) * factor,
    y: pivot.y + (viewport.y - pivot.y) * factor,
    width: viewport.width * factor,
    height: viewport.height * factor
  };
}

export function mirrorViewport(viewport: ViewportEntity, matrix: Matrix2D): ViewportEntity {
  return withCenter(viewport, transformPoint(viewportPaperCenter(viewport), matrix));
}

/**
 * Esticar com janela de captura (como o retângulo): as arestas cujos cantos estão dentro da janela andam. Com os
 * quatro cantos dentro, a janela inteira se move; se as arestas se cruzarem, a janela fica como estava.
 */
export function stretchViewport(viewport: ViewportEntity, window: BoundingBox, displacement: Point2D): ViewportEntity {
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

/** Parte do modelo que a janela mostra, em unidades do desenho. */
export function viewportModelWindow(viewport: ViewportEntity, units: string): BoundingBox {
  const perUnit = viewportPaperPerUnit(viewport, units);
  const halfWidth = viewport.width / perUnit / 2;
  const halfHeight = viewport.height / perUnit / 2;
  return { minX: viewport.center.x - halfWidth, minY: viewport.center.y - halfHeight, maxX: viewport.center.x + halfWidth, maxY: viewport.center.y + halfHeight };
}

/** Ponto do modelo para o papel (mm, Y para baixo) pela janela. */
export function viewportModelToPaper(viewport: ViewportEntity, units: string, point: Point2D): Point2D {
  const perUnit = viewportPaperPerUnit(viewport, units);
  const center = viewportPaperCenter(viewport);
  return { x: center.x + (point.x - viewport.center.x) * perUnit, y: center.y + (point.y - viewport.center.y) * perUnit };
}

/** Ponto do papel para o modelo pela janela. */
export function viewportPaperToModel(viewport: ViewportEntity, units: string, point: Point2D): Point2D {
  const perUnit = viewportPaperPerUnit(viewport, units);
  const center = viewportPaperCenter(viewport);
  return { x: viewport.center.x + (point.x - center.x) / perUnit, y: viewport.center.y + (point.y - center.y) / perUnit };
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

/** A janela com a escala (e, se pedido, o centro) trocados, mantendo o centro atual do modelo no meio. */
export function withViewportScale(viewport: ViewportEntity, ratio: number): ViewportEntity {
  return viewport.locked === true || !(ratio > 0) || !Number.isFinite(ratio) ? viewport : { ...viewport, scale: ratio };
}
