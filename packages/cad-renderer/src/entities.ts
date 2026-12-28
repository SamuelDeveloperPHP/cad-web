import { visibleColor } from "./contrast";
import { hatchFamilies, hatchFillLoopIndexes, hatchPatternFill, pointLabelTexts, resolveDimensionStyle, type CadDocument, type DimensionEntity, type HatchEntity, type PointEntity, type TextEntity } from "@cad-web/cad-core";
import { estimateTextLineWidth, textLayout, buildLinearDimensionGeometry, buildAlignedDimensionGeometry, buildRadiusDimensionGeometry, buildDiameterDimensionGeometry, buildAngularDimensionGeometry, hatchBulgeArc, hatchLoopBulge, type HatchLoop, type Point2D } from "@cad-web/cad-geometry";
import { worldToScreen } from "./viewport";
import type { Viewport } from "./types";

// Abaixo desta altura de fonte em pixels o texto da cota é omitido: ficaria ilegível e a medição/desenho é cara.
export const LOD_DIMENSION_TEXT_MIN_PX = 5;
// Abaixo desta altura de fonte em pixels a entidade de texto é desenhada como traços (greeking).
export const LOD_TEXT_MIN_PX = 4;
// Fonte padrão do texto, a mesma do texto de cota.
export const DEFAULT_TEXT_FONT = "Arial, sans-serif";

/**
 * Desenha uma cota com o estado de traço (cor, espessura e tracejado) já configurado no contexto pelo chamador.
 * A cota é um desenho composto (linhas de extensão, guia, terminadores e texto) e por isso não entra nos lotes de traço.
 */
export function renderDimensionEntity(
  context: CanvasRenderingContext2D,
  document: CadDocument,
  entity: DimensionEntity,
  viewport: Viewport,
  background?: string
): void {
  const resolvedStyle = resolveDimensionStyle(document, entity as any);
  const visible = (color: string) => (background === undefined ? color : visibleColor(color, background));

  // A cota usa a cor sobrescrita quando o estilo a define.
  if (resolvedStyle.lineColor) {
    context.strokeStyle = visible(resolvedStyle.lineColor);
  } else if (resolvedStyle.color) {
    context.strokeStyle = visible(resolvedStyle.color);
  }

  const defaultStyle = {
    textHeight: resolvedStyle.textHeight ?? 12,
    arrowSize: resolvedStyle.arrowSize ?? 6,
    extensionOffset: resolvedStyle.extensionOffset ?? 2,
    extensionOvershoot: resolvedStyle.extensionOvershoot ?? 3,
    precision: resolvedStyle.precision ?? 2,
    unitSuffix: resolvedStyle.unitSuffix ?? " mm",
    linearFactor: resolvedStyle.linearFactor,
    arrowType: resolvedStyle.arrowType ?? "tick",
  };

  let geom: any;
  if (entity.dimensionType === "linear") {
    geom = buildLinearDimensionGeometry(entity.definition as any, defaultStyle, document.units, document.displayUnit || document.units);
  } else if (entity.dimensionType === "aligned") {
    geom = buildAlignedDimensionGeometry(entity.definition as any, defaultStyle, document.units, document.displayUnit || document.units);
  } else if (entity.dimensionType === "radius") {
    geom = buildRadiusDimensionGeometry(entity.definition as any, defaultStyle, document.units, document.displayUnit || document.units);
  } else if (entity.dimensionType === "diameter") {
    geom = buildDiameterDimensionGeometry(entity.definition as any, defaultStyle, document.units, document.displayUnit || document.units);
  } else if (entity.dimensionType === "angular") {
    geom = buildAngularDimensionGeometry(entity.definition as any, defaultStyle);
  }

  // O renderizador desenha linhas de extensao quando a geometria as fornece.
  if (geom.extensionLine1 && geom.extensionLine2) {
    const ext1Start = worldToScreen(geom.extensionLine1.start, viewport);
    const ext1End = worldToScreen(geom.extensionLine1.end, viewport);
    const ext2Start = worldToScreen(geom.extensionLine2.start, viewport);
    const ext2End = worldToScreen(geom.extensionLine2.end, viewport);

    context.beginPath();
    context.moveTo(ext1Start.x, ext1Start.y);
    context.lineTo(ext1End.x, ext1End.y);
    context.moveTo(ext2Start.x, ext2Start.y);
    context.lineTo(ext2End.x, ext2End.y);
    context.stroke();
  }

  // O renderizador desenha a linha guia quando a geometria a fornece.
  if (geom.leaderLine) {
    const leaderStart = worldToScreen(geom.leaderLine.start, viewport);
    const leaderEnd = worldToScreen(geom.leaderLine.end, viewport);
    
    context.beginPath();
    context.moveTo(leaderStart.x, leaderStart.y);
    context.lineTo(leaderEnd.x, leaderEnd.y);
    context.stroke();
  }

  let dimStart: any;
  let dimEnd: any;

  // O renderizador desenha a linha de cota ou o arco angular.
  if (entity.dimensionType === "angular") {
    const center = worldToScreen(geom.arcCenter, viewport);
    const radius = geom.radius * viewport.scale;
    context.beginPath();
    // Mundo e tela têm o Y para baixo: os ângulos vão para o Canvas sem inverter o sinal.
    context.arc(center.x, center.y, radius, geom.startAngle, geom.endAngle, geom.sweepFlag === 0);
    context.stroke();
    
    dimStart = worldToScreen(geom.arcStart, viewport);
    dimEnd = worldToScreen(geom.arcEnd, viewport);
  } else {
    dimStart = worldToScreen(geom.dimensionLine.start, viewport);
    dimEnd = worldToScreen(geom.dimensionLine.end, viewport);
    
    context.beginPath();
    context.moveTo(dimStart.x, dimStart.y);
    context.lineTo(dimEnd.x, dimEnd.y);
    context.stroke();
  }

  const tickSizeScreen = defaultStyle.arrowSize * viewport.scale;

  if (defaultStyle.arrowType === "tick") {
    // O renderizador desenha marcas arquitetonicas em 45 graus nas extremidades.
    const tickDx = tickSizeScreen * 0.5;
    const tickDy = tickSizeScreen * 0.5;

    context.beginPath();
    if (entity.dimensionType !== "radius") {
      context.moveTo(dimStart.x - tickDx, dimStart.y + tickDy);
      context.lineTo(dimStart.x + tickDx, dimStart.y - tickDy);
    }
    context.moveTo(dimEnd.x - tickDx, dimEnd.y + tickDy);
    context.lineTo(dimEnd.x + tickDx, dimEnd.y - tickDy);
    // As marcas usam traco levemente mais espesso.
    const oldLineWidth = context.lineWidth;
    context.lineWidth = oldLineWidth * 1.5;
    context.stroke();
    context.lineWidth = oldLineWidth;
  } else if (defaultStyle.arrowType !== "none") {
    // Seta cheia, seta aberta ou ponto: o terminador aponta para a extremidade, vindo do lado oposto.
    const arrowType = defaultStyle.arrowType;
    const drawTerminator = (point: Point2D, opposite: Point2D) => {
      drawDimensionTerminator(context, arrowType, point, opposite, tickSizeScreen);
    };

    if (entity.dimensionType === "radius") {
      drawTerminator(dimEnd, dimStart);
    } else {
      drawTerminator(dimStart, dimEnd);
      drawTerminator(dimEnd, dimStart);
    }
  }

  // O renderizador desenha o texto da cota, omitindo-o quando ficaria pequeno demais para ser legível (LOD).
  const fontSizeScreen = defaultStyle.textHeight * viewport.scale;

  if (fontSizeScreen >= LOD_DIMENSION_TEXT_MIN_PX) {
    const textPos = worldToScreen(geom.textPosition, viewport);
    const textVal = entity.textOverride || geom.formattedText;

    context.save();
    context.translate(textPos.x, textPos.y);
    context.rotate(geom.textRotation);

    context.font = `${fontSizeScreen}px Arial, sans-serif`;
    context.textAlign = "center";
    context.textBaseline = "middle";

    // O fundo do texto preserva legibilidade sem ocultar demais o desenho.
    const textMetrics = context.measureText(textVal);
    const textWidth = textMetrics.width;
    const padding = fontSizeScreen * 0.1; // O padding reduzido evita excesso de mascara.

    context.fillStyle = "rgba(17, 19, 21, 0.85)"; // A opacidade reduzida mantem o fundo discreto.
    context.fillRect(-textWidth/2 - padding, -fontSizeScreen/2 - padding, textWidth + padding*2, fontSizeScreen + padding*2);

    context.fillStyle = resolvedStyle.textColor ? visible(resolvedStyle.textColor) : context.strokeStyle;
    context.fillText(textVal, 0, 0);

    context.restore();
  }
}

/**
 * Desenha um terminador de cota (seta cheia, seta aberta ou ponto) na extremidade point, com o corpo
 * voltado para opposite. As medidas estão em pixels de tela.
 */
function drawDimensionTerminator(
  context: CanvasRenderingContext2D,
  arrowType: "arrow" | "open" | "dot",
  point: Point2D,
  opposite: Point2D,
  sizeScreen: number
): void {
  if (arrowType === "dot") {
    context.beginPath();
    context.arc(point.x, point.y, sizeScreen * 0.25, 0, Math.PI * 2);
    context.fillStyle = context.strokeStyle;
    context.fill();
    return;
  }

  const dirX = opposite.x - point.x;
  const dirY = opposite.y - point.y;
  const len = Math.hypot(dirX, dirY);
  if (len === 0) return;
  const nx = dirX / len;
  const ny = dirY / len;
  const arrowLen = sizeScreen;
  const arrowWidth = sizeScreen * 0.3;
  const left = { x: point.x + nx * arrowLen - ny * arrowWidth, y: point.y + ny * arrowLen + nx * arrowWidth };
  const right = { x: point.x + nx * arrowLen + ny * arrowWidth, y: point.y + ny * arrowLen - nx * arrowWidth };

  context.beginPath();
  context.moveTo(left.x, left.y);
  context.lineTo(point.x, point.y);
  context.lineTo(right.x, right.y);

  if (arrowType === "arrow") {
    context.closePath();
    context.fillStyle = context.strokeStyle;
    context.fill();
  } else {
    // A seta aberta é só o contorno em "V", sem preenchimento.
    context.stroke();
  }
}

// Famílias genéricas do CSS não levam aspas; nomes de fonte com espaço precisam delas.
const GENERIC_FONT_FAMILIES = new Set(["serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui"]);

export function cssFontFamily(fontFamily: string | undefined): string {
  const name = (fontFamily ?? "").trim();

  if (name === "") {
    return DEFAULT_TEXT_FONT;
  }

  if (GENERIC_FONT_FAMILIES.has(name.toLowerCase())) {
    return name;
  }

  return `"${name.replace(/["\\]/g, "")}", sans-serif`;
}

// A largura estimada pelo kernel é folgada (serve ao envoltório); os traços usam a média real da Arial, para
// não passarem das caixas em que o texto cabe quando lido.
const GREEK_WIDTH_SCALE = 0.8;

/**
 * Acrescenta ao caminho atual os traços do texto pequeno demais para ser legível ("greeking"): uma linha na altura
 * média de cada linha de texto. O chamador define cor e espessura e traça o caminho (em lote com outros textos).
 */
export function appendTextGreekingPath(context: CanvasRenderingContext2D, entity: TextEntity, viewport: Viewport): void {
  const layout = textLayout(entity);
  const align = entity.horizontalAlign ?? "left";

  for (const line of layout.lines) {
    const width = estimateTextLineWidth(line.content, entity.height) * GREEK_WIDTH_SCALE * (entity.widthFactor !== undefined && entity.widthFactor > 0 ? entity.widthFactor : 1);
    if (width <= 0) continue;
    const startOffset = align === "center" ? -width / 2 : align === "right" ? -width : 0;
    // A linha média fica a ~0,35 da altura acima da linha de base.
    const lift = entity.height * 0.35;
    const start = {
      x: line.origin.x + layout.direction.x * startOffset + layout.up.x * lift,
      y: line.origin.y + layout.direction.y * startOffset + layout.up.y * lift
    };
    const end = { x: start.x + layout.direction.x * width, y: start.y + layout.direction.y * width };
    const startScreen = worldToScreen(start, viewport);
    const endScreen = worldToScreen(end, viewport);
    context.moveTo(startScreen.x, startScreen.y);
    context.lineTo(endScreen.x, endScreen.y);
  }
}

// Tamanho do marcador do ponto topográfico na tela, em pixels (não acompanha o zoom, como o ponto do AutoCAD).
export const POINT_MARKER_PX = 6;
// Abaixo desta altura de fonte em pixels o rótulo do ponto é omitido (milhares de pontos no zoom aberto).
export const LOD_POINT_LABEL_MIN_PX = 3;

/**
 * Desenha um ponto topográfico: marcador de tamanho fixo na tela e, quando o rótulo é legível, o nome e a cota
 * como texto (derivados pelo kernel, os mesmos do SVG, do DXF e do PDF). O estado de traço vem do chamador.
 */
export function renderPointEntity(context: CanvasRenderingContext2D, document: CadDocument, entity: PointEntity, viewport: Viewport): void {
  const center = worldToScreen(entity.position, viewport);
  const half = POINT_MARKER_PX / 2;
  const marker = entity.marker ?? "cross";

  context.save();
  context.setLineDash([]);
  context.lineWidth = 1;
  context.fillStyle = context.strokeStyle;
  context.beginPath();

  if (marker === "cross") {
    context.moveTo(center.x - half, center.y - half);
    context.lineTo(center.x + half, center.y + half);
    context.moveTo(center.x - half, center.y + half);
    context.lineTo(center.x + half, center.y - half);
    context.stroke();
  } else if (marker === "plus") {
    context.moveTo(center.x - half, center.y);
    context.lineTo(center.x + half, center.y);
    context.moveTo(center.x, center.y - half);
    context.lineTo(center.x, center.y + half);
    context.stroke();
  } else if (marker === "dot") {
    context.arc(center.x, center.y, half * 0.6, 0, Math.PI * 2);
    context.fill();
  } else {
    context.arc(center.x, center.y, half, 0, Math.PI * 2);
    context.stroke();
  }

  context.restore();

  if (entity.label === undefined || entity.label === "none") {
    return;
  }

  for (const label of pointLabelTexts(document, entity)) {
    if (label.height * viewport.scale >= LOD_POINT_LABEL_MIN_PX) {
      renderTextEntity(context, label, viewport);
    }
  }
}

/**
 * Desenha uma entidade de texto usando o layout do kernel (origem de cada linha na linha de base e
 * alinhamento), de modo que ancoragem, envoltório e hit-test coincidam com o que aparece na tela.
 * Abaixo de LOD_TEXT_MIN_PX o texto vira traços na linha média ("greeking"), mais barato e ainda
 * indicando onde há texto.
 */
export function renderTextEntity(context: CanvasRenderingContext2D, entity: TextEntity, viewport: Viewport): void {
  const layout = textLayout(entity);
  const fontSizeScreen = entity.height * viewport.scale;
  const rotation = entity.rotation ?? 0;
  const align = entity.horizontalAlign ?? "left";

  context.save();
  context.setLineDash([]);
  context.fillStyle = context.strokeStyle;

  if (fontSizeScreen < LOD_TEXT_MIN_PX) {
    context.lineWidth = 1;
    context.beginPath();
    appendTextGreekingPath(context, entity, viewport);
    context.stroke();
    context.restore();
    return;
  }

  const style = `${entity.italic === true ? "italic " : ""}${entity.bold === true ? "bold " : ""}`;
  context.font = `${style}${fontSizeScreen}px ${cssFontFamily(entity.fontFamily)}`;
  context.textAlign = align;
  context.textBaseline = "alphabetic";

  const widthFactor = entity.widthFactor !== undefined && entity.widthFactor > 0 ? entity.widthFactor : 1;
  const slant = entity.oblique !== undefined && Number.isFinite(entity.oblique) ? Math.tan((Math.max(-85, Math.min(85, entity.oblique)) * Math.PI) / 180) : 0;

  for (const line of layout.lines) {
    if (line.content === "") continue;
    const origin = worldToScreen(line.origin, viewport);
    context.save();
    context.translate(origin.x, origin.y);
    // O mundo não é espelhado na tela (Y para baixo em ambos), então a rotação é aplicada sem inverter o sinal.
    if (rotation !== 0) context.rotate(rotation);
    // Largura (escala em X) e inclinação (cisalhamento: o topo anda para a direita com ângulo positivo).
    if (widthFactor !== 1 || slant !== 0) context.transform(widthFactor, 0, -slant, 1, 0, 0);
    context.fillText(line.content, 0, 0);

    if (entity.underline === true) {
      // Sublinhado como no AutoCAD: um traço logo abaixo da linha de base, com a largura medida da fonte e o alinhamento.
      const measured = context.measureText(line.content).width;
      const start = align === "center" ? -measured / 2 : align === "right" ? -measured : 0;
      const offset = Math.max(1, fontSizeScreen * 0.1);
      context.lineWidth = Math.max(1, fontSizeScreen * 0.05);
      context.beginPath();
      context.moveTo(start, offset);
      context.lineTo(start + measured, offset);
      context.stroke();
    }

    context.restore();
  }

  context.restore();
}

// Abaixo deste espaçamento em pixels as linhas do padrão viram um fundo uniforme (evita moiré e custo inútil).
export const HATCH_MIN_SPACING_PX = 2.5;
const HATCH_DENSE_FILL_ALPHA = 0.3;

// Acrescenta o laço ao caminho atual, em pixels; os trechos com bulge viram arcos exatos do Canvas.
function appendHatchLoop(context: CanvasRenderingContext2D, loop: HatchLoop, viewport: Viewport): void {
  const count = loop.points.length;

  if (count < 3) {
    return;
  }

  const first = worldToScreen(loop.points[0]!, viewport);
  context.moveTo(first.x, first.y);

  for (let index = 0; index < count; index += 1) {
    const from = loop.points[index]!;
    const to = loop.points[(index + 1) % count]!;
    const arc = hatchBulgeArc(from, to, hatchLoopBulge(loop, index));

    if (arc !== null) {
      const center = worldToScreen(arc.center, viewport);
      context.arc(center.x, center.y, arc.radius * viewport.scale, arc.startAngle, arc.startAngle + arc.sweep, arc.sweep < 0);
    } else if (index < count - 1) {
      const point = worldToScreen(to, viewport);
      context.lineTo(point.x, point.y);
    }
  }

  context.closePath();
}

/**
 * Desenha a hachura: preenchimento sólido (evenodd, com os laços do estilo de ilhas) ou as linhas do padrão já
 * recortadas ao contorno. A cor é a do traço configurado no contexto. Padrões densos demais para a escala atual
 * viram um fundo translúcido; padrões truncados (contorno enorme com espaçamento mínimo) também.
 */
export function renderHatchEntity(context: CanvasRenderingContext2D, entity: HatchEntity, viewport: Viewport): void {
  context.save();
  context.setLineDash([]);
  context.fillStyle = context.strokeStyle;

  const fillRegion = (alpha: number): void => {
    context.globalAlpha *= alpha;
    context.beginPath();

    for (const index of hatchFillLoopIndexes(entity)) {
      appendHatchLoop(context, entity.loops[index]!, viewport);
    }

    context.fill("evenodd");
    context.globalAlpha /= alpha;
  };

  if (entity.fill === "solid") {
    fillRegion(1);
    context.restore();
    return;
  }

  const families = hatchFamilies(entity);
  const scale = entity.pattern?.scale ?? 1;
  const spacing = Math.min(...families.map((family) => Math.abs(family.offset.y) * scale), Number.POSITIVE_INFINITY);

  if (families.length === 0) {
    // Padrão desconhecido e sem definição: só o contorno, para a hachura continuar visível e selecionável.
    context.beginPath();
    for (const loop of entity.loops) appendHatchLoop(context, loop, viewport);
    context.stroke();
    context.restore();
    return;
  }

  const fill = hatchPatternFill(entity);

  if (spacing * viewport.scale < HATCH_MIN_SPACING_PX || (fill.truncated && fill.segments.length === 0)) {
    fillRegion(HATCH_DENSE_FILL_ALPHA);
    context.restore();
    return;
  }

  context.lineWidth = Math.min(context.lineWidth, 1);
  // Os pontos do padrão (traço de comprimento zero) só aparecem com a ponta arredondada.
  context.lineCap = "round";
  context.beginPath();

  for (const segment of fill.segments) {
    const start = worldToScreen(segment.start, viewport);
    const end = worldToScreen(segment.end, viewport);
    context.moveTo(start.x, start.y);
    context.lineTo(end.x, end.y);
  }

  context.stroke();
  context.restore();
}
