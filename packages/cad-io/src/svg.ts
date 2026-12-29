import { annotationPrimitives, ownBlocks, ownLayers, entityBoundingBox, imageAdjustments, imageCorners, imageDefinitionOf, imageOutline, findLayout, viewportAnchor, viewportOutline, lineTypePattern, expandBlockReference, hatchBoundingBox, hatchFillLoopIndexes, hatchPatternFill, pointLabelHeight, pointLabelTexts, resolveDimensionStyle, type AnnotationEntity, type ArcEntity, type BlockReferenceEntity, type CadDocument, type CadEntity, type CircleEntity, type EllipseEntity, type HatchEntity, type ImageEntity, type CadImageDefinition, type LineEntity, type PointEntity, type PolylineEntity, type RectangleEntity, type SplineEntity, type TextEntity, type ViewportEntity } from "@cad-web/cad-core";
import type { CadJsonExportOptions } from "./json";
import { CAD_IO_APPLICATION, CAD_IO_SCHEMA_VERSION, validateCadDocument } from "./json";

export { parseSvgDocument } from "./svgImport";

export type SvgExportOptions = CadJsonExportOptions &
  Readonly<{
    strokeColor?: string;
    strokeWidth?: number;
    padding?: number;
    // Embute o JSON de cada entidade e do documento (camadas, estilos de cota, unidades) para que a
    // reimportação no CAD-WEB seja exata. Padrão: true. Outros programas ignoram esses atributos.
    embedCadData?: boolean;
    // Fornece o conteúdo de cada arquivo de imagem (em geral um data URI); sem ele, ou sem o arquivo, a imagem sai
    // como moldura com o nome. Não vai para o JSON do desenho: só o SVG visual leva os pixels.
    imageSource?: (definition: CadImageDefinition) => string | undefined;
  }>;

type ImageSource = NonNullable<SvgExportOptions["imageSource"]>;

type SvgBounds = Readonly<{
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}>;

export function serializeCadDocumentToSvg(document: CadDocument, options: SvgExportOptions = {}): string {
  return Array.from(createSvgExportChunks(document, options)).join("");
}

/**
 * Um layout (espaço de papel) como SVG em mm de papel: a folha, as entidades dela e, dentro de cada janela, o modelo na
 * escala, no enquadramento e com o giro da janela, recortado pelo contorno (retangular ou poligonal), sem as camadas
 * congeladas na janela nem as ocultas, e as molduras por último. É uma saída para ver e imprimir (não leva o JSON do
 * desenho para reimportar): o desenho inteiro, com os layouts, sai no SVG do modelo.
 */
export function serializeLayoutToSvg(document: CadDocument, layoutId: string, options: SvgExportOptions = {}): string {
  const layout = findLayout(document, layoutId);

  if (layout === undefined) {
    throw new Error(`Layout "${layoutId}" not found.`);
  }

  const precision = options.precision ?? 3;
  const strokeColor = escapeSvgAttribute(options.strokeColor ?? "#111827");
  const strokeWidth = formatNumber(options.strokeWidth ?? 1, precision);
  const { widthMm, heightMm } = layout.paper;
  const paperDocument: CadDocument = { ...document, units: "mm", displayUnit: "mm", entities: layout.entities };
  const hiddenLayers = new Set(document.layers.filter((layer) => !layer.visible).map((layer) => layer.id));
  const viewports = layout.entities.filter((entity): entity is ViewportEntity => entity.type === "viewport" && !hiddenLayers.has(entity.layerId));
  const mmPerUnit = convertUnit(1, document.units, "mm");
  const number = (value: number) => formatNumber(value, precision);
  const points = (viewport: ViewportEntity) => viewportOutline(viewport).map((point) => `${number(point.x)},${number(point.y)}`).join(" ");
  const lines: string[] = [];

  lines.push(`<svg xmlns="http://www.w3.org/2000/svg" data-application="${CAD_IO_APPLICATION}" data-schema-version="${CAD_IO_SCHEMA_VERSION}" data-document-id="${escapeSvgAttribute(document.id)}" data-layout-id="${escapeSvgAttribute(layout.id)}" data-layout-name="${escapeSvgAttribute(layout.name)}" width="${number(widthMm)}mm" height="${number(heightMm)}mm" viewBox="0 0 ${number(widthMm)} ${number(heightMm)}">`);
  lines.push(`  <rect data-role="paper" x="0" y="0" width="${number(widthMm)}" height="${number(heightMm)}" fill="#ffffff" stroke="#9ca3af" stroke-width="0.25"/>`);

  if (viewports.length > 0) {
    lines.push("  <defs>");
    viewports.forEach((viewport, index) => lines.push(`    <clipPath id="viewport-clip-${index}"><polygon points="${points(viewport)}"/></clipPath>`));
    lines.push("  </defs>");
  }

  const layerGroups = (target: CadDocument, entities: ReadonlyArray<CadEntity>, indent: string, skipLayers: ReadonlySet<string>): string[] => {
    const byLayer = new Map<string, CadEntity[]>();

    for (const entity of entities) {
      if (entity.type === "viewport" || skipLayers.has(entity.layerId)) continue;
      const list = byLayer.get(entity.layerId || "layer_0") ?? [];
      list.push(entity);
      byLayer.set(entity.layerId || "layer_0", list);
    }

    const output: string[] = [];

    for (const layer of document.layers) {
      const layerEntities = byLayer.get(layer.id);

      if (layerEntities === undefined || hiddenLayers.has(layer.id)) continue;

      const pattern = lineTypePattern(layer.lineType);
      const layerStyle = [layer.lineThickness !== undefined ? ` stroke-width="${number(layer.lineThickness)}"` : "", pattern.length > 0 ? ` stroke-dasharray="${pattern.join(" ")}"` : ""].join("");
      output.push(`${indent}<g data-layer-id="${escapeSvgAttribute(layer.id)}" data-layer-name="${escapeSvgAttribute(layer.name)}"${layerStyle}>`);

      for (const entity of layerEntities) {
        const markup = decorateEntityElement(serializeEntityToSvg(entity, precision, target, options.imageSource), entity, false, 0, pattern.length > 0);

        if (markup !== "") output.push(`${indent}  ${markup}`);
      }

      output.push(`${indent}</g>`);
    }

    return output;
  };

  lines.push(`  <g data-role="paper-entities" fill="none" stroke="${strokeColor}" stroke-width="${strokeWidth === "1" ? "0.25" : strokeWidth}" vector-effect="non-scaling-stroke">`);
  lines.push(...layerGroups(paperDocument, layout.entities, "    ", new Set()));
  lines.push("  </g>");

  viewports.forEach((viewport, index) => {
    const anchor = viewportAnchor(viewport);
    const twist = ((viewport.twist ?? 0) * 180) / Math.PI;
    const k = viewport.scale * mmPerUnit;
    const transform = [`translate(${number(anchor.x)} ${number(anchor.y)})`, ...(twist !== 0 ? [`rotate(${formatNumber(twist, 6)})`] : []), `scale(${formatNumber(k, 9)})`, `translate(${formatNumber(-viewport.center.x, precision)} ${formatNumber(-viewport.center.y, precision)})`].join(" ");
    lines.push(`  <g data-role="viewport" data-viewport-id="${escapeSvgAttribute(viewport.id)}" clip-path="url(#viewport-clip-${index})">`);
    lines.push(`    <g transform="${transform}" fill="none" stroke="${strokeColor}" stroke-width="${strokeWidth}" vector-effect="non-scaling-stroke">`);
    lines.push(...layerGroups(document, document.entities, "      ", new Set(viewport.frozenLayerIds ?? [])));
    lines.push("    </g>");
    lines.push("  </g>");
  });

  const framed = viewports.filter((viewport) => viewport.showFrame !== false);

  if (framed.length > 0) {
    lines.push(`  <g data-role="viewport-frames" fill="none" stroke="${strokeColor}" stroke-width="0.35">`);
    framed.forEach((viewport) => lines.push(`    <polygon data-viewport-id="${escapeSvgAttribute(viewport.id)}" points="${points(viewport)}"${viewport.color !== undefined ? ` stroke="${escapeSvgAttribute(viewport.color)}"` : ""}/>`));
    lines.push("  </g>");
  }

  lines.push("</svg>", "");
  return lines.join("\n");
}

export function* createSvgExportChunks(
  document: CadDocument,
  options: SvgExportOptions = {}
): Iterable<string> {
  validateCadDocument(document);

  const precision = options.precision ?? 3;
  const padding = options.padding ?? 10;
  const bounds = expandBounds(calculateDocumentBounds(document), padding);
  const width = Math.max(1, bounds.maxX - bounds.minX);
  const height = Math.max(1, bounds.maxY - bounds.minY);
  const strokeColor = escapeSvgAttribute(options.strokeColor ?? "#111827");
  const strokeWidth = formatNumber(options.strokeWidth ?? 1, precision);

  const embed = options.embedCadData !== false;
  const documentData = embed
    ? ` data-cad-document="${escapeSvgAttribute(JSON.stringify({
        units: document.units,
        displayUnit: document.displayUnit,
        // Num desenho efetivo (com referências externas lidas), o que é virtual não vai no payload: a ligação das referências
        // vai em `xrefs` e o conteúdo vem de novo da origem.
        layers: ownLayers(document),
        activeLayerId: document.activeLayerId,
        // Sem a lista (documento parcial em teste), o campo some do JSON como antes.
        dimensionStyles: document.dimensionStyles?.filter((style) => style.xref === undefined),
        activeDimensionStyleId: document.activeDimensionStyleId,
        ...(ownBlocks(document).length > 0 ? { blocks: ownBlocks(document) } : {}),
        ...(document.attributeDisplay !== undefined ? { attributeDisplay: document.attributeDisplay } : {}),
        ...(document.georeference !== undefined ? { georeference: document.georeference } : {}),
        ...(document.alignments !== undefined && document.alignments.length > 0 ? { alignments: document.alignments } : {}),
        ...(document.platforms !== undefined && document.platforms.length > 0 ? { platforms: document.platforms } : {}),
        ...(document.traverses !== undefined && document.traverses.length > 0 ? { traverses: document.traverses } : {}),
        ...(document.images !== undefined && document.images.some((image) => image.xref === undefined) ? { images: document.images.filter((image) => image.xref === undefined) } : {}),
        ...(document.xrefs !== undefined && document.xrefs.length > 0 ? { xrefs: document.xrefs } : {}),
        ...(document.layouts !== undefined && document.layouts.length > 0 ? { layouts: document.layouts } : {})
      }))}"`
    : "";

  yield `<svg xmlns="http://www.w3.org/2000/svg" data-application="${CAD_IO_APPLICATION}" data-schema-version="${CAD_IO_SCHEMA_VERSION}" data-document-id="${escapeSvgAttribute(document.id)}"${documentData} viewBox="${formatNumber(bounds.minX, precision)} ${formatNumber(bounds.minY, precision)} ${formatNumber(width, precision)} ${formatNumber(height, precision)}">\n`;
  yield `  <g fill="none" stroke="${strokeColor}" stroke-width="${strokeWidth}" vector-effect="non-scaling-stroke">\n`;

  // A exportação agrupa por camada; o índice original volta em data-cad-index para preservar a ordem de desenho.
  const entityOrder = new Map(document.entities.map((entity, index) => [entity, index]));
  const entitiesByLayer = new Map<string, CadEntity[]>();
  for (const entity of document.entities) {
    const layerId = entity.layerId || "layer_0";
    if (!entitiesByLayer.has(layerId)) {
      entitiesByLayer.set(layerId, []);
    }
    entitiesByLayer.get(layerId)!.push(entity);
  }

  for (const layer of document.layers) {
    const layerEntities = entitiesByLayer.get(layer.id) || [];
    if (layerEntities.length === 0) continue;

    // Tipo e espessura da camada ficam no grupo; as entidades herdam, como "por camada".
    const layerPattern = lineTypePattern(layer.lineType);
    const layerStyle = [
      layer.lineThickness !== undefined ? ` stroke-width="${formatNumber(layer.lineThickness, precision)}"` : "",
      layerPattern.length > 0 ? ` stroke-dasharray="${layerPattern.join(" ")}"` : ""
    ].join("");

    yield `    <g data-layer-id="${escapeSvgAttribute(layer.id)}" data-layer-name="${escapeSvgAttribute(layer.name)}"${layerStyle}>\n`;
    for (const entity of layerEntities) {
      yield `    ${decorateEntityElement(serializeEntityToSvg(entity, precision, document, options.imageSource), entity, embed, entityOrder.get(entity) ?? 0, layerPattern.length > 0)}\n`;
    }

    yield `    </g>\n`;
  }

  yield "  </g>\n";
  yield "</svg>\n";
}

/**
 * Acrescenta ao elemento raiz da entidade os atributos de aparência (cor, espessura, tracejado) e, quando
 * pedido, o JSON da entidade em data-cad-entity (fonte exata para a reimportação).
 */
function decorateEntityElement(markup: string, entity: CadEntity, embed: boolean, order: number, layerDashed = false): string {
  if (markup === "") {
    return markup;
  }

  const attributes: string[] = [];

  if (entity.type !== "text" && entity.type !== "dimension") {
    if (entity.color !== undefined) attributes.push(`stroke="${escapeSvgAttribute(entity.color)}"`);
    if (entity.lineThickness !== undefined) attributes.push(`stroke-width="${entity.lineThickness}"`);
    if (entity.lineType !== undefined) {
      const pattern = lineTypePattern(entity.lineType);

      // Contínua própria numa camada tracejada precisa desligar o tracejado herdado do grupo.
      if (pattern.length > 0) attributes.push(`stroke-dasharray="${pattern.join(" ")}"`);
      else if (layerDashed) attributes.push(`stroke-dasharray="none"`);
    }
  }

  if (embed) {
    attributes.push(`data-cad-index="${order}"`, `data-cad-entity="${escapeSvgAttribute(JSON.stringify(entity))}"`);
  }

  if (attributes.length === 0) {
    return markup;
  }

  // Os atributos entram no fim da tag de abertura (valores já escapados não contêm ">").
  const tagEnd = markup.search(/\s*\/?>/);
  return `${markup.slice(0, tagEnd)} ${attributes.join(" ")}${markup.slice(tagEnd)}`;
}

function serializeEntityToSvg(entity: CadEntity, precision: number, document: any, imageSource?: ImageSource): string {
  if (entity.type === "line") {
    return serializeLineToSvg(entity, precision);
  }

  if (entity.type === "rectangle") {
    return serializeRectangleToSvg(entity, precision);
  }

  if (entity.type === "circle") {
    return serializeCircleToSvg(entity, precision);
  }

  if (entity.type === "arc") {
    return serializeArcToSvg(entity, precision);
  }

  if (entity.type === "ellipse") {
    return serializeEllipseToSvg(entity, precision);
  }

  if (entity.type === "polyline") {
    return serializePolylineToSvg(entity, precision);
  }

  if (entity.type === "dimension") {
    return serializeDimensionToSvg(entity as any, precision, document);
  }

  if (entity.type === "text") {
    return serializeTextToSvg(entity, precision);
  }

  if (entity.type === "spline") {
    return serializeSplineToSvg(entity, precision);
  }

  if (entity.type === "block") {
    return serializeBlockReferenceToSvg(entity, precision, document);
  }

  if (entity.type === "hatch") {
    return serializeHatchToSvg(entity, precision);
  }

  if (entity.type === "point") {
    return serializePointToSvg(entity, precision, document);
  }

  if (entity.type === "annotation") {
    return serializeAnnotationToSvg(entity, precision, document);
  }

  if (entity.type === "image") {
    return serializeImageToSvg(entity, precision, document, imageSource);
  }

  return "";
}

/**
 * A referência de bloco vira um grupo com a geometria expandida (visível em qualquer programa); o JSON da
 * referência em data-cad-entity (e as definições em data-cad-document) permitem a ida e volta exata no CAD-WEB.
 */
/**
 * A imagem vira um grupo com a bitmap esticada no quadro (matriz u, v, origem), recorte poligonal por `clipPath`,
 * brilho/contraste por filtro CSS e fade por opacidade. Sem o arquivo, sai a moldura com as diagonais e o nome,
 * como na tela. O JSON da entidade em data-cad-entity garante a ida e volta exata.
 */
function serializeImageToSvg(entity: ImageEntity, precision: number, document: CadDocument, imageSource?: ImageSource): string {
  const number = (value: number) => formatNumber(value, precision);
  const outline = imageOutline(entity).map((point) => `${number(point.x)},${number(point.y)}`).join(" ");
  const definition = document.images !== undefined ? imageDefinitionOf(document, entity.imageId) : undefined;
  const source = definition !== undefined && definition.hash !== undefined ? imageSource?.(definition) : undefined;
  const frame = entity.showFrame !== false ? `<polygon points="${outline}" fill="none"/>` : "";
  const matrix = `matrix(${number(entity.u.x)} ${number(entity.u.y)} ${number(entity.v.x)} ${number(entity.v.y)} ${number(entity.origin.x)} ${number(entity.origin.y)})`;

  if (source === undefined) {
    const corners = imageCorners(entity);
    const name = escapeSvgAttribute(definition?.name ?? entity.imageId);
    const at = (point: { x: number; y: number }) => `${number(point.x)},${number(point.y)}`;
    const diagonal = (from: { x: number; y: number }, to: { x: number; y: number }) => `<line x1="${number(from.x)}" y1="${number(from.y)}" x2="${number(to.x)}" y2="${number(to.y)}"/>`;

    return `<g data-image-id="${escapeSvgAttribute(entity.imageId)}" data-image-missing="true"><polygon points="${corners.map(at).join(" ")}" fill="none"/>${diagonal(corners[0], corners[2])}${diagonal(corners[1], corners[3])}<title>${name}</title></g>`;
  }

  const adjustments = imageAdjustments(entity);
  const clipId = `cad-image-clip-${entity.id.replace(/[^A-Za-z0-9_-]/g, "_")}`;
  const clip = entity.clip !== undefined && entity.clip.length >= 3
    ? `<clipPath id="${clipId}"><polygon points="${entity.clip.map((point) => `${number(point.x)},${number(point.y)}`).join(" ")}"/></clipPath>`
    : "";
  const filter = adjustments.brightness !== 1 || adjustments.contrast !== 1 ? ` style="filter:brightness(${number(adjustments.brightness)}) contrast(${number(adjustments.contrast)})"` : "";
  const opacity = adjustments.opacity !== 1 ? ` opacity="${number(adjustments.opacity)}"` : "";
  const clipAttribute = clip !== "" ? ` clip-path="url(#${clipId})"` : "";

  return `<g data-image-id="${escapeSvgAttribute(entity.imageId)}">${clip}<image href="${escapeSvgAttribute(source)}" x="0" y="0" width="${number(entity.width)}" height="${number(entity.height)}" preserveAspectRatio="none" transform="${matrix}"${clipAttribute}${opacity}${filter}/>${frame}</g>`;
}

// Camadas ocultas de cada desenho (calculado uma vez): a geometria de bloco em camada oculta, como a das referências
// externas com a camada escondida neste desenho, não vai no SVG (a tela e o PDF também a omitem).
const hiddenLayerIdsCache = new WeakMap<CadDocument, ReadonlySet<string>>();

function hiddenLayerIdsOf(document: CadDocument): ReadonlySet<string> {
  let hidden = hiddenLayerIdsCache.get(document);

  if (hidden === undefined) {
    hidden = new Set(document.layers.filter((layer) => !layer.visible).map((layer) => layer.id));
    hiddenLayerIdsCache.set(document, hidden);
  }

  return hidden;
}

function serializeBlockReferenceToSvg(entity: BlockReferenceEntity, precision: number, document: CadDocument): string {
  const hidden = hiddenLayerIdsOf(document);
  const children = expandBlockReference(document.blocks, entity, document)
    .filter((child) => !hidden.has(child.layerId))
    .map((child) => decorateEntityElement(serializeEntityToSvg(child, precision, document), child, false, 0))
    .filter((markup) => markup !== "");

  return `<g data-block-name="${escapeSvgAttribute(entity.blockName)}">${children.length > 0 ? `\n      ${children.join("\n      ")}\n    ` : ""}</g>`;
}

// A cota de nível, a declividade e a tabela saem como um grupo com o desenho derivado (o JSON da entidade, em
// data-cad-entity, garante a ida e volta exata).
function serializeAnnotationToSvg(entity: AnnotationEntity, precision: number, document: CadDocument): string {
  const children = annotationPrimitives(entity, document)
    .map((child) => decorateEntityElement(serializeEntityToSvg(child, precision, document), child, false, 0))
    .filter((markup) => markup !== "");

  return `<g id="${escapeSvgAttribute(entity.id)}" data-entity-type="annotation" data-annotation-kind="${entity.kind}" data-layer-id="${escapeSvgAttribute(entity.layerId)}">\n      ${children.join("\n      ")}\n    </g>`;
}

/**
 * Exporta o texto como um grupo com um <text> por linha, cada um ancorado na origem calculada pelo
 * layout do kernel e girado em torno dela. O SVG usa o mesmo sistema do mundo (Y para baixo),
 * então a rotação entra sem inverter o sinal.
 */
function serializeTextToSvg(entity: TextEntity, precision: number): string {
  const layout = textLayout(entity);
  const anchor = entity.horizontalAlign === "center" ? "middle" : entity.horizontalAlign === "right" ? "end" : "start";
  const rotationDeg = ((entity.rotation ?? 0) * 180) / Math.PI;
  const widthFactor = entity.widthFactor !== undefined && entity.widthFactor > 0 ? entity.widthFactor : 1;
  const oblique = entity.oblique !== undefined && Number.isFinite(entity.oblique) ? entity.oblique : 0;
  const fontFamily = entity.fontFamily !== undefined && entity.fontFamily.trim() !== "" ? entity.fontFamily : "Arial, sans-serif";
  const fill = entity.color !== undefined ? escapeSvgAttribute(entity.color) : "currentColor";
  const styleAttributes = [
    `font-size="${formatNumber(entity.height, precision)}"`,
    `font-family="${escapeSvgAttribute(fontFamily)}"`,
    entity.bold === true ? `font-weight="bold"` : "",
    entity.italic === true ? `font-style="italic"` : "",
    entity.underline === true ? `text-decoration="underline"` : "",
    `text-anchor="${anchor}"`
  ].filter((attribute) => attribute !== "").join(" ");

  // Linhas vazias também são exportadas, para o espaçamento vertical sobreviver à ida e volta.
  const lines = layout.lines
    .map((line) => {
      const x = formatNumber(line.origin.x, precision);
      const y = formatNumber(line.origin.y, precision);
      // Largura e inclinação agem em torno da origem da linha; o SVG tem Y para baixo, então a inclinação à direita é skewX negativo.
      const operations = [
        Math.abs(rotationDeg) > 1e-9 ? `rotate(${formatNumber(rotationDeg, precision)} ${x} ${y})` : "",
        widthFactor !== 1 || oblique !== 0 ? `translate(${x} ${y})` : "",
        widthFactor !== 1 ? `scale(${formatNumber(widthFactor, 6)} 1)` : "",
        oblique !== 0 ? `skewX(${formatNumber(-oblique, 6)})` : "",
        widthFactor !== 1 || oblique !== 0 ? `translate(${formatNumber(-line.origin.x, precision)} ${formatNumber(-line.origin.y, precision)})` : ""
      ].filter((operation) => operation !== "");
      const transform = operations.length > 0 ? ` transform="${operations.join(" ")}"` : "";
      return `<text x="${x}" y="${y}"${transform} xml:space="preserve">${escapeSvgAttribute(line.content)}</text>`;
    });

  // data-position e data-vertical-align permitem reconstruir o ponto de inserção exato na importação,
  // já que o SVG só guarda a origem de cada linha na linha de base.
  const roundTripAttributes = [
    `data-position="${formatNumber(entity.position.x, precision)} ${formatNumber(entity.position.y, precision)}"`,
    `data-vertical-align="${entity.verticalAlign ?? "baseline"}"`
  ].join(" ");

  return `<g id="${escapeSvgAttribute(entity.id)}" data-entity-type="text" data-layer-id="${escapeSvgAttribute(entity.layerId)}" ${roundTripAttributes} ${styleAttributes} fill="${fill}" stroke="none">${lines.join("")}</g>`;
}

// A spline é uma cadeia de Béziers cúbicas: vira um <path> com comandos C (exato), fechado com Z.
/**
 * O ponto topográfico vira um grupo com o marcador (em unidades do desenho, tamanho fixo de 1/4 do rótulo)
 * e os textos do rótulo; o JSON da entidade em data-cad-entity garante a ida e volta exata.
 */
function serializePointToSvg(entity: PointEntity, precision: number, document: CadDocument): string {
  const half = pointLabelHeight(document, entity) * 0.4;
  const { x, y } = entity.position;
  const f = (value: number) => formatNumber(value, precision);
  const marker = entity.marker ?? "cross";
  const shapes: string[] = [];

  if (marker === "cross") {
    shapes.push(`<path d="M ${f(x - half)} ${f(y - half)} L ${f(x + half)} ${f(y + half)} M ${f(x - half)} ${f(y + half)} L ${f(x + half)} ${f(y - half)}" fill="none"/>`);
  } else if (marker === "plus") {
    shapes.push(`<path d="M ${f(x - half)} ${f(y)} L ${f(x + half)} ${f(y)} M ${f(x)} ${f(y - half)} L ${f(x)} ${f(y + half)}" fill="none"/>`);
  } else if (marker === "dot") {
    shapes.push(`<circle cx="${f(x)}" cy="${f(y)}" r="${f(half * 0.5)}" fill="currentColor"/>`);
  } else {
    shapes.push(`<circle cx="${f(x)}" cy="${f(y)}" r="${f(half)}" fill="none"/>`);
  }

  const texts = pointLabelTexts(document, entity).map((text) => serializeTextToSvg(text, precision));

  return `<g id="${escapeSvgAttribute(entity.id)}" data-entity-type="point" data-layer-id="${escapeSvgAttribute(entity.layerId)}">${shapes.join("")}${texts.join("")}</g>`;
}

function serializeSplineToSvg(entity: SplineEntity, precision: number): string {
  const chain = entity.controlPoints;
  const point = (p: { x: number; y: number }) => `${formatNumber(p.x, precision)} ${formatNumber(p.y, precision)}`;
  const commands = [`M ${point(chain[0]!)}`];

  for (let index = 1; index + 2 < chain.length; index += 3) {
    commands.push(`C ${point(chain[index]!)} ${point(chain[index + 1]!)} ${point(chain[index + 2]!)}`);
  }

  if (entity.closed) commands.push("Z");

  return `<path id="${escapeSvgAttribute(entity.id)}" data-layer-id="${escapeSvgAttribute(entity.layerId)}" data-entity-type="spline" d="${commands.join(" ")}" />`;
}

/**
 * Contorno do laço em comandos SVG: os trechos com bulge viram arcos (A), com o mesmo sentido do documento
 * (Y para baixo): bulge positivo gira no sentido dos ângulos crescentes, que no SVG é sweep-flag 1.
 */
function hatchLoopPath(loop: HatchLoop, precision: number): string {
  const point = (p: Point2D) => `${formatNumber(p.x, precision)} ${formatNumber(p.y, precision)}`;
  const count = loop.points.length;
  const commands = [`M ${point(loop.points[0]!)}`];

  for (let index = 0; index < count; index += 1) {
    const to = loop.points[(index + 1) % count]!;
    const arc = hatchBulgeArc(loop.points[index]!, to, hatchLoopBulge(loop, index));

    if (arc !== null) {
      commands.push(`A ${formatNumber(arc.radius, precision)} ${formatNumber(arc.radius, precision)} 0 ${Math.abs(arc.sweep) > Math.PI ? 1 : 0} ${arc.sweep > 0 ? 1 : 0} ${point(to)}`);
    } else if (index < count - 1) {
      commands.push(`L ${point(to)}`);
    }
  }

  commands.push("Z");
  return commands.join(" ");
}

/**
 * A hachura vira um grupo: preenchimento sólido (evenodd com os laços do estilo de ilhas) ou o contorno mais um
 * traçado com as linhas do padrão já recortadas. O JSON em data-cad-entity garante a ida e volta exata.
 */
function serializeHatchToSvg(entity: HatchEntity, precision: number): string {
  const loopIndexes = hatchFillLoopIndexes(entity);
  const fillColor = entity.color !== undefined ? escapeSvgAttribute(entity.color) : "currentColor";
  const id = `id="${escapeSvgAttribute(entity.id)}" data-layer-id="${escapeSvgAttribute(entity.layerId)}" data-entity-type="hatch"`;

  if (entity.fill === "solid") {
    const d = loopIndexes.map((index) => hatchLoopPath(entity.loops[index]!, precision)).join(" ");
    return `<path ${id} fill="${fillColor}" fill-rule="evenodd" stroke="none" d="${d}" />`;
  }

  const fill = hatchPatternFill(entity);
  const outline = entity.loops.map((loop) => hatchLoopPath(loop, precision)).join(" ");
  const lines = fill.segments
    .map((segment) => `M ${formatNumber(segment.start.x, precision)} ${formatNumber(segment.start.y, precision)} L ${formatNumber(segment.end.x, precision)} ${formatNumber(segment.end.y, precision)}`)
    .join(" ");

  // O contorno da hachura em si não é desenhado (só as linhas do padrão), como no AutoCAD.
  return `<g ${id}${fill.truncated ? ` data-truncated="true"` : ""}><path d="${outline}" fill="none" stroke="none" />${lines === "" ? "" : `<path d="${lines}" fill="none" />`}</g>`;
}

function serializePolylineToSvg(entity: PolylineEntity, precision: number): string {
  // O exportador escolhe <polygon> para closed=true e <polyline> para abertas, conforme convencao SVG.
  const pointsAttribute = entity.points
    .map((point) => `${formatNumber(point.x, precision)},${formatNumber(point.y, precision)}`)
    .join(" ");

  const tag = entity.closed ? "polygon" : "polyline";

  return [
    `<${tag} id="${escapeSvgAttribute(entity.id)}"`,
    `data-layer-id="${escapeSvgAttribute(entity.layerId)}"`,
    `data-entity-type="polyline"`,
    `data-closed="${entity.closed ? "true" : "false"}"`,
    ...(entity.filled === true ? [`fill="${entity.color !== undefined ? escapeSvgAttribute(entity.color) : "currentColor"}"`] : []),
    `points="${pointsAttribute}" />`
  ].join(" ");
}

import { convertUnit, hatchBulgeArc, hatchLoopBulge, type HatchLoop, type Point2D, bezierChainBoundingBox, textBoundingBox, textLayout, arcBoundingBox, arcEndPoint, arcStartPoint, arcSweepAngle, ellipseArcBoundingBox, ellipsePointAtParam, normalizeEllipseSweep, buildAlignedDimensionGeometry, buildLinearDimensionGeometry, buildRadiusDimensionGeometry, buildDiameterDimensionGeometry, buildAngularDimensionGeometry } from "@cad-web/cad-geometry";

function serializeDimensionToSvg(entity: any, precision: number, document: any): string {
  const resolvedStyle = resolveDimensionStyle(document, entity);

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
    geom = buildLinearDimensionGeometry(entity.definition, defaultStyle, document.units, document.displayUnit || document.units);
  } else if (entity.dimensionType === "aligned") {
    geom = buildAlignedDimensionGeometry(entity.definition, defaultStyle, document.units, document.displayUnit || document.units);
  } else if (entity.dimensionType === "radius") {
    geom = buildRadiusDimensionGeometry(entity.definition, defaultStyle, document.units, document.displayUnit || document.units);
  } else if (entity.dimensionType === "diameter") {
    geom = buildDiameterDimensionGeometry(entity.definition, defaultStyle, document.units, document.displayUnit || document.units);
  } else if (entity.dimensionType === "angular") {
    geom = buildAngularDimensionGeometry(entity.definition, defaultStyle);
  }

  const lines: string[] = [];
  
  if (geom.extensionLine1 && geom.extensionLine2) {
    lines.push(`<line x1="${formatNumber(geom.extensionLine1.start.x, precision)}" y1="${formatNumber(geom.extensionLine1.start.y, precision)}" x2="${formatNumber(geom.extensionLine1.end.x, precision)}" y2="${formatNumber(geom.extensionLine1.end.y, precision)}" />`);
    lines.push(`<line x1="${formatNumber(geom.extensionLine2.start.x, precision)}" y1="${formatNumber(geom.extensionLine2.start.y, precision)}" x2="${formatNumber(geom.extensionLine2.end.x, precision)}" y2="${formatNumber(geom.extensionLine2.end.y, precision)}" />`);
  }

  if (entity.dimensionType === "angular") {
    // O exportador desenha cotas angulares como arco SVG.
    // Os angulos ficam em radianos e o sweepFlag define o sentido.
    // O comando A usa rx ry x-axis-rotation large-arc-flag sweep-flag x y.
    const rx = geom.radius;
    const ry = geom.radius;
    // A diferenca angular define o large-arc-flag.
    let diff = geom.endAngle - geom.startAngle;
    if (diff < 0) diff += 2 * Math.PI;
    const largeArcFlag = diff > Math.PI ? 1 : 0;
    
    // O arco usa pontos absolutos ja calculados no sistema do documento.
    lines.push(`<path d="M ${formatNumber(geom.arcStart.x, precision)} ${formatNumber(geom.arcStart.y, precision)} A ${formatNumber(rx, precision)} ${formatNumber(ry, precision)} 0 ${largeArcFlag} ${geom.sweepFlag === 0 ? 0 : 1} ${formatNumber(geom.arcEnd.x, precision)} ${formatNumber(geom.arcEnd.y, precision)}" fill="none" />`);
  } else {
    lines.push(`<line x1="${formatNumber(geom.dimensionLine.start.x, precision)}" y1="${formatNumber(geom.dimensionLine.start.y, precision)}" x2="${formatNumber(geom.dimensionLine.end.x, precision)}" y2="${formatNumber(geom.dimensionLine.end.y, precision)}" />`);
  }
  if (geom.leaderLine) {
    lines.push(`<line x1="${formatNumber(geom.leaderLine.start.x, precision)}" y1="${formatNumber(geom.leaderLine.start.y, precision)}" x2="${formatNumber(geom.leaderLine.end.x, precision)}" y2="${formatNumber(geom.leaderLine.end.y, precision)}" />`);
  }

  if (defaultStyle.arrowType === "tick") {
    // O exportador desenha marcas arquitetonicas.
    const ts = defaultStyle.arrowSize * 0.5;
    if (entity.dimensionType === "angular") {
      lines.push(`<line x1="${formatNumber(geom.arcStart.x - ts, precision)}" y1="${formatNumber(geom.arcStart.y + ts, precision)}" x2="${formatNumber(geom.arcStart.x + ts, precision)}" y2="${formatNumber(geom.arcStart.y - ts, precision)}" stroke-width="1.5" />`);
      lines.push(`<line x1="${formatNumber(geom.arcEnd.x - ts, precision)}" y1="${formatNumber(geom.arcEnd.y + ts, precision)}" x2="${formatNumber(geom.arcEnd.x + ts, precision)}" y2="${formatNumber(geom.arcEnd.y - ts, precision)}" stroke-width="1.5" />`);
    } else {
      if (entity.dimensionType !== "radius") {
        lines.push(`<line x1="${formatNumber(geom.dimensionLine.start.x - ts, precision)}" y1="${formatNumber(geom.dimensionLine.start.y + ts, precision)}" x2="${formatNumber(geom.dimensionLine.start.x + ts, precision)}" y2="${formatNumber(geom.dimensionLine.start.y - ts, precision)}" stroke-width="1.5" />`);
      }
      lines.push(`<line x1="${formatNumber(geom.dimensionLine.end.x - ts, precision)}" y1="${formatNumber(geom.dimensionLine.end.y + ts, precision)}" x2="${formatNumber(geom.dimensionLine.end.x + ts, precision)}" y2="${formatNumber(geom.dimensionLine.end.y - ts, precision)}" stroke-width="1.5" />`);
    }
  } else if (defaultStyle.arrowType !== "none") {
    // O exportador gera seta cheia (polygon), seta aberta (polyline) ou ponto (circle).
    const arrowType = defaultStyle.arrowType;
    const drawArrow = (p1: {x:number, y:number}, p2: {x:number, y:number}) => {
      if (arrowType === "dot") {
        return `<circle cx="${formatNumber(p1.x, precision)}" cy="${formatNumber(p1.y, precision)}" r="${formatNumber(defaultStyle.arrowSize * 0.25, precision)}" fill="currentColor" stroke="none" />`;
      }
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const len = Math.hypot(dx, dy);
      if (len === 0) return "";
      const nx = dx / len;
      const ny = dy / len;
      const aLen = defaultStyle.arrowSize;
      const aWid = defaultStyle.arrowSize * 0.3;
      const pnt1 = { x: p1.x + nx * aLen - ny * aWid, y: p1.y + ny * aLen + nx * aWid };
      const pnt2 = { x: p1.x + nx * aLen + ny * aWid, y: p1.y + ny * aLen - nx * aWid };
      if (arrowType === "open") {
        return `<polyline points="${formatNumber(pnt1.x, precision)},${formatNumber(pnt1.y, precision)} ${formatNumber(p1.x, precision)},${formatNumber(p1.y, precision)} ${formatNumber(pnt2.x, precision)},${formatNumber(pnt2.y, precision)}" fill="none" />`;
      }
      return `<polygon points="${formatNumber(p1.x, precision)},${formatNumber(p1.y, precision)} ${formatNumber(pnt1.x, precision)},${formatNumber(pnt1.y, precision)} ${formatNumber(pnt2.x, precision)},${formatNumber(pnt2.y, precision)}" fill="currentColor" />`;
    };

    if (entity.dimensionType === "radius") {
      lines.push(drawArrow(geom.dimensionLine.end, geom.dimensionLine.start));
    } else if (entity.dimensionType === "angular") {
      lines.push(drawArrow(geom.arcStart, { x: geom.arcStart.x - Math.sin(geom.startAngle), y: geom.arcStart.y + Math.cos(geom.startAngle) }));
      lines.push(drawArrow(geom.arcEnd, { x: geom.arcEnd.x + Math.sin(geom.endAngle), y: geom.arcEnd.y - Math.cos(geom.endAngle) }));
    } else {
      lines.push(drawArrow(geom.dimensionLine.start, geom.dimensionLine.end));
      lines.push(drawArrow(geom.dimensionLine.end, geom.dimensionLine.start));
    }
  }

  const textVal = entity.textOverride || geom.formattedText;
  const rotDeg = (geom.textRotation * 180) / Math.PI;

  const textTransform = rotDeg !== 0 
    ? `transform="rotate(${formatNumber(rotDeg, precision)} ${formatNumber(geom.textPosition.x, precision)} ${formatNumber(geom.textPosition.y, precision)})"` 
    : "";

  const textColorOverride = resolvedStyle.textColor || resolvedStyle.color ? ` fill="${escapeSvgAttribute(resolvedStyle.textColor || resolvedStyle.color || "")}"` : ` fill="currentColor"`;

  const text = `<text x="${formatNumber(geom.textPosition.x, precision)}" y="${formatNumber(geom.textPosition.y, precision)}" text-anchor="middle" dominant-baseline="central" font-size="${formatNumber(defaultStyle.textHeight, precision)}px" font-family="Arial, sans-serif" ${textTransform}${textColorOverride}>${escapeSvgAttribute(textVal)}</text>`;

  const strokeOverride = resolvedStyle.lineColor || resolvedStyle.color ? ` stroke="${escapeSvgAttribute(resolvedStyle.lineColor || resolvedStyle.color || "")}"` : "";

  return `<g data-entity-type="dimension" data-dimension-type="${escapeSvgAttribute(entity.dimensionType)}" id="${escapeSvgAttribute(entity.id)}" data-layer-id="${escapeSvgAttribute(entity.layerId)}"${strokeOverride}>
    ${lines.join("\n    ")}
    ${text}
  </g>`;
}

function serializeLineToSvg(entity: LineEntity, precision: number): string {
  return [
    `<line id="${escapeSvgAttribute(entity.id)}"`,
    `data-layer-id="${escapeSvgAttribute(entity.layerId)}"`,
    `x1="${formatNumber(entity.start.x, precision)}"`,
    `y1="${formatNumber(entity.start.y, precision)}"`,
    `x2="${formatNumber(entity.end.x, precision)}"`,
    `y2="${formatNumber(entity.end.y, precision)}" />`
  ].join(" ");
}

function serializeRectangleToSvg(entity: RectangleEntity, precision: number): string {
  const attributes = [
    `<rect id="${escapeSvgAttribute(entity.id)}"`,
    `data-layer-id="${escapeSvgAttribute(entity.layerId)}"`,
    `x="${formatNumber(entity.x, precision)}"`,
    `y="${formatNumber(entity.y, precision)}"`,
    `width="${formatNumber(entity.width, precision)}"`,
    `height="${formatNumber(entity.height, precision)}"`
  ];

  if (entity.rotation !== undefined && entity.rotation !== 0) {
    attributes.push(
      `transform="rotate(${formatNumber((entity.rotation * 180) / Math.PI, precision)} ${formatNumber(entity.x, precision)} ${formatNumber(entity.y, precision)})"`
    );
  }

  attributes.push("/>");

  return attributes.join(" ");
}

function serializeCircleToSvg(entity: CircleEntity, precision: number): string {
  return [
    `<circle id="${escapeSvgAttribute(entity.id)}"`,
    `data-layer-id="${escapeSvgAttribute(entity.layerId)}"`,
    `cx="${formatNumber(entity.center.x, precision)}"`,
    `cy="${formatNumber(entity.center.y, precision)}"`,
    `r="${formatNumber(entity.radius, precision)}" />`
  ].join(" ");
}

function serializeEllipseToSvg(entity: EllipseEntity, precision: number): string {
  // Arco de elipse é exportado como <path> com o comando A (elliptical arc) do SVG.
  if (entity.startAngle !== undefined && entity.endAngle !== undefined) {
    return serializeEllipseArcToSvg(entity, precision);
  }

  // O exportador usa <ellipse> com transform rotate no centro quando há rotação.
  const attributes = [
    `<ellipse id="${escapeSvgAttribute(entity.id)}"`,
    `data-layer-id="${escapeSvgAttribute(entity.layerId)}"`,
    `data-entity-type="ellipse"`,
    `cx="${formatNumber(entity.center.x, precision)}"`,
    `cy="${formatNumber(entity.center.y, precision)}"`,
    `rx="${formatNumber(entity.radiusX, precision)}"`,
    `ry="${formatNumber(entity.radiusY, precision)}"`
  ];

  if (entity.rotation !== 0) {
    attributes.push(
      `transform="rotate(${formatNumber((entity.rotation * 180) / Math.PI, precision)} ${formatNumber(entity.center.x, precision)} ${formatNumber(entity.center.y, precision)})"`
    );
  }

  attributes.push("/>");

  return attributes.join(" ");
}

function serializeEllipseArcToSvg(entity: EllipseEntity, precision: number): string {
  const startAngle = entity.startAngle ?? 0;
  const endAngle = entity.endAngle ?? 0;
  const { sweep } = normalizeEllipseSweep(startAngle, endAngle);

  const start = ellipsePointAtParam(entity.center, entity.radiusX, entity.radiusY, entity.rotation, startAngle);
  const end = ellipsePointAtParam(entity.center, entity.radiusX, entity.radiusY, entity.rotation, startAngle + sweep);
  const xAxisRotation = (entity.rotation * 180) / Math.PI;
  const largeArcFlag = sweep > Math.PI ? 1 : 0;
  // A varredura cresce no sentido paramétrico positivo, que no sistema y-para-baixo do documento é o sweep-flag 1.
  const sweepFlag = 1;

  return [
    `<path id="${escapeSvgAttribute(entity.id)}"`,
    `data-layer-id="${escapeSvgAttribute(entity.layerId)}"`,
    `data-entity-type="ellipse"`,
    `d="M ${formatNumber(start.x, precision)} ${formatNumber(start.y, precision)} A ${formatNumber(entity.radiusX, precision)} ${formatNumber(entity.radiusY, precision)} ${formatNumber(xAxisRotation, precision)} ${largeArcFlag} ${sweepFlag} ${formatNumber(end.x, precision)} ${formatNumber(end.y, precision)}" />`
  ].join(" ");
}

function serializeArcToSvg(entity: ArcEntity, precision: number): string {
  const start = arcStartPoint(entity);
  const end = arcEndPoint(entity);
  const largeArcFlag = arcSweepAngle(entity.startAngle, entity.endAngle, entity.clockwise) > Math.PI ? 1 : 0;
  const sweepFlag = entity.clockwise ? 1 : 0;

  return [
    `<path id="${escapeSvgAttribute(entity.id)}"`,
    `data-layer-id="${escapeSvgAttribute(entity.layerId)}"`,
    `data-entity-type="arc"`,
    `d="M ${formatNumber(start.x, precision)} ${formatNumber(start.y, precision)} A ${formatNumber(entity.radius, precision)} ${formatNumber(entity.radius, precision)} 0 ${largeArcFlag} ${sweepFlag} ${formatNumber(end.x, precision)} ${formatNumber(end.y, precision)}" />`
  ].join(" ");
}

function calculateDocumentBounds(document: CadDocument): SvgBounds {
  let bounds: SvgBounds | null = null;

  for (const entity of document.entities) {
    bounds = mergeBounds(bounds, calculateEntityBounds(entity, document));
  }

  return bounds ?? {
    minX: 0,
    minY: 0,
    maxX: 100,
    maxY: 100
  };
}

function calculateEntityBounds(entity: CadEntity, document?: CadDocument): SvgBounds {
  if (entity.type === "line") {
    return {
      minX: Math.min(entity.start.x, entity.end.x),
      minY: Math.min(entity.start.y, entity.end.y),
      maxX: Math.max(entity.start.x, entity.end.x),
      maxY: Math.max(entity.start.y, entity.end.y)
    };
  }

  if (entity.type === "rectangle") {
    return calculateBoundsFromPoints(getRectangleCorners(entity));
  }

  if (entity.type === "dimension") {
    const resolvedStyle = document ? resolveDimensionStyle(document, entity as any) : ((entity as any).style || {});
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
      geom = buildLinearDimensionGeometry(entity.definition as any, defaultStyle);
    } else if (entity.dimensionType === "aligned") {
      geom = buildAlignedDimensionGeometry(entity.definition as any, defaultStyle);
    } else if (entity.dimensionType === "radius") {
      geom = buildRadiusDimensionGeometry(entity.definition as any, defaultStyle);
    } else if (entity.dimensionType === "diameter") {
      geom = buildDiameterDimensionGeometry(entity.definition as any, defaultStyle);
    } else {
      geom = buildAngularDimensionGeometry(entity.definition as any, defaultStyle);
    }
      
    return calculateBoundsFromPoints(geom.visualPoints as ReadonlyArray<Readonly<{ x: number; y: number }>>);
  }

  if (entity.type === "arc") {
    return arcBoundingBox(entity);
  }

  if (entity.type === "ellipse") {
    return ellipseArcBoundingBox({
      type: "ellipse",
      center: entity.center,
      radiusX: entity.radiusX,
      radiusY: entity.radiusY,
      rotation: entity.rotation,
      startAngle: entity.startAngle,
      endAngle: entity.endAngle
    });
  }

  if (entity.type === "polyline") {
    return calculateBoundsFromPoints(entity.points);
  }

  if (entity.type === "text") {
    return textBoundingBox(entity);
  }

  if (entity.type === "spline") {
    return bezierChainBoundingBox(entity.controlPoints);
  }

  if (entity.type === "hatch") {
    const box = hatchBoundingBox(entity);
    return { minX: box.minX, minY: box.minY, maxX: box.maxX, maxY: box.maxY };
  }

  if (entity.type === "block") {
    let bounds: SvgBounds | null = null;

    for (const child of expandBlockReference(document?.blocks, entity, document)) {
      bounds = mergeBounds(bounds, calculateEntityBounds(child, document));
    }

    return bounds ?? { minX: entity.position.x, minY: entity.position.y, maxX: entity.position.x, maxY: entity.position.y };
  }

  if (entity.type === "point") {
    const half = document === undefined ? 0 : pointLabelHeight(document, entity) * 0.4;
    let bounds: SvgBounds = { minX: entity.position.x - half, minY: entity.position.y - half, maxX: entity.position.x + half, maxY: entity.position.y + half };

    if (document !== undefined) {
      for (const label of pointLabelTexts(document, entity)) {
        bounds = mergeBounds(bounds, calculateEntityBounds(label, document));
      }
    }

    return bounds;
  }

  if (entity.type === "annotation") {
    const box = entityBoundingBox(entity);
    return { minX: box.minX, minY: box.minY, maxX: box.maxX, maxY: box.maxY };
  }

  if (entity.type === "image") {
    const box = entityBoundingBox(entity);
    return { minX: box.minX, minY: box.minY, maxX: box.maxX, maxY: box.maxY };
  }

  // As janelas de layout não são exportadas no SVG do modelo; a caixa é o próprio retângulo.
  if (entity.type === "viewport") {
    return { minX: entity.x, minY: entity.y, maxX: entity.x + entity.width, maxY: entity.y + entity.height };
  }

  return {
    minX: entity.center.x - entity.radius,
    minY: entity.center.y - entity.radius,
    maxX: entity.center.x + entity.radius,
    maxY: entity.center.y + entity.radius
  };
}

function getRectangleCorners(entity: RectangleEntity): ReadonlyArray<Readonly<{ x: number; y: number }>> {
  const corners = [
    { x: entity.x, y: entity.y },
    { x: entity.x + entity.width, y: entity.y },
    { x: entity.x + entity.width, y: entity.y + entity.height },
    { x: entity.x, y: entity.y + entity.height }
  ];

  const rotation = entity.rotation;

  if (rotation === undefined || rotation === 0) {
    return corners;
  }

  return corners.map((point) => rotatePoint(point, { x: entity.x, y: entity.y }, rotation));
}

function rotatePoint(
  point: Readonly<{ x: number; y: number }>,
  pivot: Readonly<{ x: number; y: number }>,
  angleRadians: number
): Readonly<{ x: number; y: number }> {
  const cos = Math.cos(angleRadians);
  const sin = Math.sin(angleRadians);
  const dx = point.x - pivot.x;
  const dy = point.y - pivot.y;

  return {
    x: pivot.x + dx * cos - dy * sin,
    y: pivot.y + dx * sin + dy * cos
  };
}

function calculateBoundsFromPoints(points: ReadonlyArray<Readonly<{ x: number; y: number }>>): SvgBounds {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const point of points) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }

  return { minX, minY, maxX, maxY };
}

function mergeBounds(left: SvgBounds | null, right: SvgBounds): SvgBounds {
  if (left === null) {
    return right;
  }

  return {
    minX: Math.min(left.minX, right.minX),
    minY: Math.min(left.minY, right.minY),
    maxX: Math.max(left.maxX, right.maxX),
    maxY: Math.max(left.maxY, right.maxY)
  };
}

function expandBounds(bounds: SvgBounds, padding: number): SvgBounds {
  return {
    minX: bounds.minX - padding,
    minY: bounds.minY - padding,
    maxX: bounds.maxX + padding,
    maxY: bounds.maxY + padding
  };
}

function formatNumber(value: number, precision: number): string {
  const normalizedValue = Object.is(value, -0) ? 0 : value;
  const roundedValue = Number(normalizedValue.toFixed(precision));

  return String(roundedValue);
}

function escapeSvgAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("\"", "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}
