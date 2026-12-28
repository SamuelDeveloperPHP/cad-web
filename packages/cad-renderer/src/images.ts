import { imageAdjustments, imageCorners, imageDefinitionOf, imagePixelToWorld, type CadDocument, type CadImageDefinition, type ImageEntity } from "@cad-web/cad-core";
import type { Point2D } from "@cad-web/cad-geometry";
import type { RenderStyle, Viewport } from "./types";

/**
 * Entrega a bitmap de um arquivo de imagem já com brilho e contraste aplicados (`adjustments`, 1 = sem ajuste), ou null
 * quando ela ainda não está disponível (arquivo faltando, baixando ou em formato que o navegador não decodifica). O
 * renderer não carrega nem decodifica nada: quem chama guarda as bitmaps e redesenha quando uma chega.
 */
export type ImageSource = (definition: CadImageDefinition, adjustments: Readonly<{ brightness: number; contrast: number }>) => CanvasImageSource | null | undefined;

// Abaixo destes tamanhos (px) o nome do arquivo no quadro vazio não cabe.
const MIN_LABEL_WIDTH_PX = 60;

const toScreen = (point: Point2D, viewport: Viewport): Point2D => ({ x: (point.x - viewport.origin.x) * viewport.scale, y: (point.y - viewport.origin.y) * viewport.scale });

function tracePolygon(context: CanvasRenderingContext2D, points: ReadonlyArray<Point2D>, viewport: Viewport): void {
  points.forEach((point, index) => {
    const screen = toScreen(point, viewport);

    if (index === 0) context.moveTo(screen.x, screen.y);
    else context.lineTo(screen.x, screen.y);
  });
  context.closePath();
}

/**
 * Desenha uma imagem: a bitmap esticada no quadro (vetores u e v da entidade), recortada pelo polígono, com o fade como
 * transparência e a moldura por cima. Sem a bitmap, desenha a moldura com as diagonais e o nome do arquivo. Em modo
 * de destaque (`style.overrideStroke`, a camada de seleção) só a moldura é traçada, na cor do destaque.
 */
export function renderImageEntity(context: CanvasRenderingContext2D, document: CadDocument, entity: ImageEntity, viewport: Viewport, style: RenderStyle, source?: ImageSource): void {
  const definition = imageDefinitionOf(document, entity.imageId);
  const corners = imageCorners(entity);
  const highlight = style.overrideStroke === true;
  const adjustments = imageAdjustments(entity);
  const bitmap = !highlight && definition !== undefined ? source?.(definition, { brightness: adjustments.brightness, contrast: adjustments.contrast }) ?? null : null;
  const clip = entity.clip !== undefined && entity.clip.length >= 3 ? entity.clip.map((point) => imagePixelToWorld(entity, point)) : null;

  if (bitmap !== null) {
    const origin = toScreen(entity.origin, viewport);
    const k = viewport.scale;

    context.save();

    if (clip !== null) {
      context.beginPath();
      tracePolygon(context, clip, viewport);
      context.clip();
    }

    context.globalAlpha = context.globalAlpha * adjustments.opacity;
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    // Matriz: pixel (px, py) do quadro → tela. A bitmap é esticada em width × height pixels do quadro.
    context.transform(entity.u.x * k, entity.u.y * k, entity.v.x * k, entity.v.y * k, origin.x, origin.y);
    context.drawImage(bitmap, 0, 0, entity.width, entity.height);
    context.restore();
  }

  if (entity.showFrame === false && bitmap !== null) {
    return;
  }

  context.beginPath();
  tracePolygon(context, bitmap !== null ? clip ?? corners : corners, viewport);

  // Sem a bitmap, as diagonais marcam o quadro vazio.
  if (bitmap === null) {
    const [a, b, c, d] = corners.map((corner) => toScreen(corner, viewport)) as [Point2D, Point2D, Point2D, Point2D];
    context.moveTo(a.x, a.y);
    context.lineTo(c.x, c.y);
    context.moveTo(b.x, b.y);
    context.lineTo(d.x, d.y);
  }

  context.stroke();

  if (bitmap === null && !highlight && definition !== undefined) {
    drawMissingLabel(context, definition.name, corners, viewport);
  }
}

// Nome do arquivo no canto superior esquerdo do quadro vazio, girado com ele, quando cabe.
function drawMissingLabel(context: CanvasRenderingContext2D, name: string, corners: ReadonlyArray<Point2D>, viewport: Viewport): void {
  const topLeft = toScreen(corners[0]!, viewport);
  const topRight = toScreen(corners[1]!, viewport);
  const width = Math.hypot(topRight.x - topLeft.x, topRight.y - topLeft.y);

  if (width < MIN_LABEL_WIDTH_PX) {
    return;
  }

  const size = Math.max(9, Math.min(14, width / 24));

  context.save();
  context.translate(topLeft.x, topLeft.y);
  context.rotate(Math.atan2(topRight.y - topLeft.y, topRight.x - topLeft.x));
  context.fillStyle = context.strokeStyle;
  context.font = `${size}px Arial, sans-serif`;
  context.textAlign = "left";
  context.textBaseline = "top";
  context.fillText(fitText(context, `${name} (arquivo faltando)`, width - 8), 4, 4);
  context.restore();
}

function fitText(context: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (context.measureText(text).width <= maxWidth) {
    return text;
  }

  let end = text.length;

  while (end > 1 && context.measureText(`${text.slice(0, end)}…`).width > maxWidth) {
    end -= 1;
  }

  return `${text.slice(0, end)}…`;
}
