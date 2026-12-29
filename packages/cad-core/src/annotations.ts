import {
  azimuthDegrees,
  buildConstrainedTin,
  cachedFlattenBezierChain,
  convertUnit,
  createSurfaceLocator,
  projectPointOnSegment,
  elevationFromReference,
  filterTin,
  formatDecimal,
  formatDegreesMinutesSeconds,
  formatLevel,
  formatSlope,
  levelMarkShapes,
  slopeInPlan,
  slopeInView,
  slopeMarkShapes,
  tableShapes,
  type AnnotationShape,
  type LevelReference,
  type LevelSymbol,
  type Point2D,
  type SlopeFormat,
  type TableShapeInput,
  type TextHorizontalAlign
} from "@cad-web/cad-geometry";
import type { BaseEntity, CadCommand, CadDocument, CadEntity, EntityId } from "./index";
import { collectTerrainSource, modelToUtm } from "./survey";
import { gridTableCorners, gridTableEntityShapes, moveGridTable, transformGridTable, type GridTableEntity } from "./gridTables";
import { expandBlockReference } from "./blocks";
import {
  moveMultiLeader,
  multiLeaderAnchors,
  multiLeaderBlockParts,
  multiLeaderEntityShapes,
  transformMultiLeader,
  type AnnotationContext,
  type MultiLeaderEntity
} from "./multileaders";
import { profileView } from "./roadwayDrawing";

/**
 * Anotações de nível e inclinação: cota de nível, declividade e tabela de coordenadas. A entidade guarda os
 * pontos e os valores; o desenho (linhas, símbolos e textos) é sempre derivado por `annotationPrimitives`, e
 * por isso tela, SVG, DXF, PDF, seleção e snaps mostram a mesma coisa.
 */

// ------------------------------------------------------------------------------------------------
// Modelo
// ------------------------------------------------------------------------------------------------

export type LevelValue =
  // Cota digitada.
  | Readonly<{ source: "manual"; elevation: number }>
  // Cota lida do terreno (ponto, curva de nível ou TIN); relida quando a anotação muda de lugar. `layerIds`
  // limita a leitura às camadas do levantamento (ausente = todas).
  | Readonly<{ source: "terrain"; elevation: number; layerIds?: ReadonlyArray<string> }>
  // Corte ou vista: a cota sai da altura Y em relação a uma referência e acompanha a anotação. Sobre o perfil
  // de um alinhamento a referência fica vinculada a ele e é relida quando o perfil é refeito ou movido.
  | Readonly<{ source: "reference"; reference: LevelReference; alignmentId?: string }>;

export type LevelMarkEntity = BaseEntity & Readonly<{
  type: "annotation";
  kind: "level";
  // Ponto cotado.
  position: Point2D;
  // Onde o texto começa.
  textPoint: Point2D;
  // Altura do texto em unidades do desenho; o símbolo é proporcional a ela.
  textHeight: number;
  symbol: LevelSymbol;
  value: LevelValue;
  // Texto antes do valor (ex.: "N.A. ") e descrição na segunda linha (ex.: "PISO ACABADO").
  prefix?: string;
  label?: string;
  decimals: number;
}>;

export type SlopeValue =
  // Cotas (m) digitadas nas duas pontas.
  | Readonly<{ source: "points"; startElevation: number; endElevation: number }>
  | Readonly<{ source: "terrain"; startElevation: number; endElevation: number; layerIds?: ReadonlyArray<string> }>
  // Perfil ou corte: a declividade sai do próprio desenho (Δy/Δx, descontado o exagero vertical).
  | Readonly<{ source: "view"; verticalExaggeration: number; alignmentId?: string }>
  // Desnível por distância do início para o fim (0,02 = 2% subindo).
  | Readonly<{ source: "manual"; rise: number }>;

export type SlopeArrow = "downhill" | "forward";

export type SlopeMarkEntity = BaseEntity & Readonly<{
  type: "annotation";
  kind: "slope";
  start: Point2D;
  end: Point2D;
  // Centro da seta; ausente = meio do trecho.
  labelPoint?: Point2D;
  textHeight: number;
  // Metros por unidade do desenho na horizontal.
  metersPerUnit: number;
  value: SlopeValue;
  format: SlopeFormat;
  decimals: number;
  prefix?: string;
  // "downhill": a seta aponta para onde desce; "forward": do início para o fim, com sinal no valor.
  arrow: SlopeArrow;
  // Escreve as cotas nos dois pontos medidos.
  showElevations?: boolean;
}>;

export type CoordinateColumn = "point" | "easting" | "northing" | "elevation" | "code" | "distance" | "azimuth";

export const COORDINATE_COLUMNS: ReadonlyArray<CoordinateColumn> = ["point", "easting", "northing", "elevation", "code", "distance", "azimuth"];

export type CoordinateRow = Readonly<{
  label: string;
  // Metros: E/N do UTM quando o desenho é georreferenciado, senão X e Y (para cima) do desenho.
  easting: number;
  northing: number;
  elevation?: number;
  code?: string;
}>;

// De onde vêm as linhas, para "Atualizar": pontos do desenho (todos, sem a lista) ou vértices de um objeto.
export type CoordinateSource =
  | Readonly<{ type: "points"; entityIds?: ReadonlyArray<string>; layerIds?: ReadonlyArray<string> }>
  | Readonly<{
      type: "vertices";
      entityId: string;
      labelPrefix: string;
      terrainElevation: boolean;
      // Camadas do levantamento de onde sai a cota do terreno (ausente = todas).
      terrainLayerIds?: ReadonlyArray<string>;
      // Textos com o nome de cada vértice (na ordem dos vértices) e onde o vértice estava quando foram postos.
      labels?: ReadonlyArray<VertexLabelLink>;
    }>;

export type VertexLabelLink = Readonly<{ id: string; at: Point2D }>;

export type CoordinateTableEntity = BaseEntity & Readonly<{
  type: "annotation";
  kind: "table";
  // Canto superior esquerdo.
  position: Point2D;
  textHeight: number;
  title: string;
  columns: ReadonlyArray<CoordinateColumn>;
  rows: ReadonlyArray<CoordinateRow>;
  georeferenced: boolean;
  // Casas decimais das coordenadas, cotas e distâncias.
  decimals: number;
  // Linhas por bloco (a tabela continua ao lado); ausente = um bloco.
  rowsPerBlock?: number;
  // Os vértices formam um polígono fechado: a última distância volta ao primeiro e há área e perímetro.
  closed?: boolean;
  source?: CoordinateSource;
}>;

export type AnnotationEntity = LevelMarkEntity | SlopeMarkEntity | CoordinateTableEntity | MultiLeaderEntity | GridTableEntity;

export function isAnnotation(entity: Readonly<{ type: string }>): entity is AnnotationEntity {
  return entity.type === "annotation";
}

/** Cota de nível e declividade: as anotações que tiram o valor do desenho (terreno ou perfil). */
export function isValueMark(entity: CadEntity): entity is LevelMarkEntity | SlopeMarkEntity {
  return entity.type === "annotation" && (entity.kind === "level" || entity.kind === "slope");
}

/** A anotação tira o valor do terreno (e precisa relê-lo quando muda de lugar). */
export function followsTerrain(entity: CadEntity): entity is LevelMarkEntity | SlopeMarkEntity {
  return isValueMark(entity) && entity.value.source === "terrain";
}

/** O alinhamento de cujo perfil a anotação tira a referência, se houver. */
function linkedProfile(entity: CadEntity): string | undefined {
  if (!isValueMark(entity)) return undefined;

  return entity.value.source === "reference" || entity.value.source === "view" ? entity.value.alignmentId : undefined;
}

/** A anotação depende do desenho (terreno ou perfil) e pode precisar de releitura. */
function followsDrawing(entity: CadEntity): entity is LevelMarkEntity | SlopeMarkEntity {
  return followsTerrain(entity) || linkedProfile(entity) !== undefined;
}

// ------------------------------------------------------------------------------------------------
// Valores e textos
// ------------------------------------------------------------------------------------------------

export function levelMarkElevation(entity: LevelMarkEntity): number {
  return entity.value.source === "reference" ? elevationFromReference(entity.value.reference, entity.position) : entity.value.elevation;
}

export function levelMarkText(entity: LevelMarkEntity): string {
  return `${entity.prefix ?? ""}${formatLevel(levelMarkElevation(entity), entity.decimals)}`;
}

/** Desnível por distância do início para o fim; null quando não dá para medir. */
export function slopeMarkRise(entity: SlopeMarkEntity): number | null {
  const value = entity.value;

  switch (value.source) {
    case "manual":
      return value.rise;
    case "view":
      return slopeInView(entity.start, entity.end, value.verticalExaggeration);
    default:
      return slopeInPlan(entity.start, entity.end, value.startElevation, value.endElevation, entity.metersPerUnit);
  }
}

export function slopeMarkText(entity: SlopeMarkEntity): string {
  const rise = slopeMarkRise(entity);

  return `${entity.prefix ?? ""}${rise === null ? "—" : formatSlope(rise, entity.format, entity.decimals, entity.arrow === "forward")}`;
}

type ColumnSpec = Readonly<{ header: string; align: TextHorizontalAlign }>;

export function coordinateColumnSpec(column: CoordinateColumn, georeferenced: boolean): ColumnSpec {
  switch (column) {
    case "point":
      return { header: "Ponto", align: "center" };
    case "easting":
      return { header: georeferenced ? "E (m)" : "X (m)", align: "right" };
    case "northing":
      return { header: georeferenced ? "N (m)" : "Y (m)", align: "right" };
    case "elevation":
      return { header: "Cota (m)", align: "right" };
    case "code":
      return { header: "Descrição", align: "left" };
    case "distance":
      return { header: "Distância (m)", align: "right" };
    case "azimuth":
      return { header: "Azimute", align: "right" };
  }
}

export type CoordinateTableContents = Readonly<{
  headers: ReadonlyArray<ColumnSpec>;
  rows: ReadonlyArray<ReadonlyArray<string>>;
  // Só em polígonos fechados com três ou mais vértices (m² e m).
  area: number | null;
  perimeter: number | null;
}>;

/** As células da tabela como são escritas (usadas no desenho e na planilha). */
export function coordinateTableContents(table: Pick<CoordinateTableEntity, "columns" | "rows" | "georeferenced" | "decimals" | "closed">): CoordinateTableContents {
  const { rows, decimals } = table;
  const closed = table.closed === true && rows.length >= 3;
  let perimeter = 0;
  let doubleArea = 0;

  const cells = rows.map((row, index) => {
    const next = index + 1 < rows.length ? rows[index + 1] : closed ? rows[0] : undefined;
    const distance = next === undefined ? null : Math.hypot(next.easting - row.easting, next.northing - row.northing);
    const azimuth = next === undefined ? null : azimuthDegrees(row, next);

    if (closed && next !== undefined && distance !== null) {
      perimeter += distance;
      // Relativo ao primeiro vértice: coordenadas UTM são grandes e perderiam precisão no produto.
      const origin = rows[0]!;
      doubleArea += (row.easting - origin.easting) * (next.northing - origin.northing) - (next.easting - origin.easting) * (row.northing - origin.northing);
    }

    return table.columns.map((column) => {
      switch (column) {
        case "point":
          return row.label;
        case "easting":
          return formatDecimal(row.easting, decimals);
        case "northing":
          return formatDecimal(row.northing, decimals);
        case "elevation":
          return row.elevation === undefined ? "—" : formatDecimal(row.elevation, decimals);
        case "code":
          return row.code ?? "";
        case "distance":
          return distance === null ? "—" : formatDecimal(distance, decimals);
        case "azimuth":
          return azimuth === null ? "—" : formatDegreesMinutesSeconds(azimuth);
      }
    });
  });

  return {
    headers: table.columns.map((column) => coordinateColumnSpec(column, table.georeferenced)),
    rows: cells,
    area: closed ? Math.abs(doubleArea) / 2 : null,
    perimeter: closed ? perimeter : null
  };
}

export function coordinateTableShapeInput(table: CoordinateTableEntity): TableShapeInput {
  const contents = coordinateTableContents(table);

  return {
    position: table.position,
    textHeight: table.textHeight,
    title: table.title,
    columns: contents.headers,
    rows: contents.rows,
    ...(table.rowsPerBlock !== undefined ? { rowsPerBlock: table.rowsPerBlock } : {}),
    ...(contents.area !== null && contents.perimeter !== null
      ? { footer: [`Área: ${formatDecimal(contents.area, 2)} m²`, `Perímetro: ${formatDecimal(contents.perimeter, table.decimals)} m`] }
      : {})
  };
}

// ------------------------------------------------------------------------------------------------
// Desenho
// ------------------------------------------------------------------------------------------------

export function annotationShapes(entity: AnnotationEntity): ReadonlyArray<AnnotationShape> {
  if (entity.kind === "level") {
    return levelMarkShapes({
      symbol: entity.symbol,
      position: entity.position,
      textPoint: entity.textPoint,
      textHeight: entity.textHeight,
      value: levelMarkText(entity),
      ...(entity.label !== undefined && entity.label !== "" ? { label: entity.label } : {})
    });
  }

  if (entity.kind === "slope") {
    const rise = slopeMarkRise(entity);
    const value = entity.value;
    const elevations = entity.showElevations === true && (value.source === "points" || value.source === "terrain")
      ? { startText: formatDecimal(value.startElevation, 2), endText: formatDecimal(value.endElevation, 2) }
      : {};

    return slopeMarkShapes({
      start: entity.start,
      end: entity.end,
      ...(entity.labelPoint !== undefined ? { labelPoint: entity.labelPoint } : {}),
      textHeight: entity.textHeight,
      value: slopeMarkText(entity),
      towardsEnd: entity.arrow === "forward" || rise === null || rise <= 0,
      ...elevations
    });
  }

  if (entity.kind === "multileader") return multiLeaderEntityShapes(entity);
  if (entity.kind === "gridTable") return gridTableEntityShapes(entity);

  return tableShapes(coordinateTableShapeInput(entity)).shapes;
}

// Entidades são imutáveis: o desenho de cada objeto é calculado uma vez. A chamada com bloco no conteúdo depende das
// definições de bloco do documento e por isso guarda também as definições com que foi calculada.
const primitiveCache = new WeakMap<AnnotationEntity, ReadonlyArray<CadEntity>>();
const blockPrimitiveCache = new WeakMap<AnnotationEntity, { blocks: AnnotationContext["blocks"]; units: AnnotationContext["units"]; primitives: ReadonlyArray<CadEntity> }>();

function shapeToEntity(shape: AnnotationShape, base: Readonly<Record<string, unknown>>, stroke: Readonly<Record<string, unknown>>, entityId: string): CadEntity {
  switch (shape.kind) {
    case "line":
      return { ...stroke, type: "line", start: shape.start, end: shape.end } as CadEntity;
    case "circle":
      return { ...stroke, type: "circle", center: shape.center, radius: shape.radius } as CadEntity;
    case "path":
      return { ...stroke, type: "polyline", points: shape.points, closed: false } as CadEntity;
    case "polygon":
      return {
        ...stroke,
        type: "polyline",
        points: shape.points,
        closed: true,
        ...(shape.filled ? { filled: true } : {}),
        ...(shape.color !== undefined ? { color: shape.color } : {})
      } as CadEntity;
    case "text":
      return {
        ...base,
        id: entityId,
        type: "text",
        position: shape.position,
        content: shape.content,
        height: shape.height,
        ...(shape.rotation !== 0 ? { rotation: shape.rotation } : {}),
        horizontalAlign: shape.horizontalAlign,
        verticalAlign: shape.verticalAlign,
        ...(shape.color !== undefined ? { color: shape.color } : {}),
        ...(shape.bold === true ? { bold: true } : {}),
        ...(shape.lineSpacing !== undefined ? { lineSpacing: shape.lineSpacing } : {})
      } as CadEntity;
  }
}

/** O desenho da anotação em entidades simples (linhas, polilinhas, círculos e textos), com o id dela. */
export function annotationPrimitives(entity: AnnotationEntity, context?: AnnotationContext): ReadonlyArray<CadEntity> {
  const needsBlocks = entity.kind === "multileader" && entity.content.kind === "block" && context?.blocks !== undefined;

  if (needsBlocks) {
    const cached = blockPrimitiveCache.get(entity);

    if (cached !== undefined && cached.blocks === context!.blocks && cached.units === context!.units) return cached.primitives;
  }

  let primitives = needsBlocks ? undefined : primitiveCache.get(entity);

  if (primitives !== undefined) {
    return primitives;
  }

  const base = {
    id: entity.id,
    layerId: entity.layerId,
    ...(entity.color !== undefined ? { color: entity.color } : {}),
    ...(entity.lineThickness !== undefined ? { lineThickness: entity.lineThickness } : {})
  };
  // Os símbolos são sempre contínuos; o tipo de linha da anotação não os traceja.
  const stroke = { ...base, lineType: "solid" as const };

  primitives = annotationShapes(entity).map((shape): CadEntity => shapeToEntity(shape, base, stroke, entity.id));

  if (entity.kind === "multileader" && entity.content.kind === "block" && context?.blocks !== undefined) {
    primitives = [...primitives, ...multiLeaderBlockParts(entity, (reference) => expandBlockReference(context.blocks, reference, context))];
    blockPrimitiveCache.set(entity, { blocks: context.blocks, units: context.units, primitives });

    return primitives;
  }

  primitiveCache.set(entity, primitives);

  return primitives;
}

/** Pontos de referência da anotação (para o snap Node). */
export function annotationAnchors(entity: AnnotationEntity): ReadonlyArray<Point2D> {
  if (entity.kind === "multileader") return multiLeaderAnchors(entity);
  if (entity.kind === "gridTable") return [entity.position, ...gridTableCorners(entity).slice(1)];

  return entity.kind === "slope" ? [entity.start, entity.end] : [entity.position];
}

// ------------------------------------------------------------------------------------------------
// Transformações
// ------------------------------------------------------------------------------------------------

export function moveAnnotation<T extends AnnotationEntity>(entity: T, displacement: Point2D): T {
  const move = (point: Point2D): Point2D => ({ x: point.x + displacement.x, y: point.y + displacement.y });
  const annotation = entity as AnnotationEntity;

  if (annotation.kind === "level") {
    return { ...entity, position: move(annotation.position), textPoint: move(annotation.textPoint) };
  }

  if (annotation.kind === "slope") {
    return { ...entity, start: move(annotation.start), end: move(annotation.end), ...(annotation.labelPoint !== undefined ? { labelPoint: move(annotation.labelPoint) } : {}) };
  }

  if (annotation.kind === "multileader") return moveMultiLeader(annotation, displacement) as unknown as T;
  if (annotation.kind === "gridTable") return moveGridTable(annotation, displacement) as unknown as T;

  return { ...entity, position: move(annotation.position) };
}

// A tabela fica sempre em pé: gira e espelha pelo centro.
function relocateTable(table: CoordinateTableEntity, map: (point: Point2D) => Point2D, textHeight: number): CoordinateTableEntity {
  const size = tableShapes(coordinateTableShapeInput(table));
  const factor = textHeight / table.textHeight;
  const center = map({ x: table.position.x + size.width / 2, y: table.position.y + size.height / 2 });

  return { ...table, textHeight, position: { x: center.x - (size.width * factor) / 2, y: center.y - (size.height * factor) / 2 } };
}

/**
 * Imagem da anotação por uma transformação de pontos (girar, escalar, espelhar). Os símbolos continuam em pé
 * e legíveis; na cota, o texto mantém a posição relativa ao ponto ao girar e troca de lado ao espelhar.
 */
export function transformAnnotation<T extends AnnotationEntity>(
  entity: T,
  map: (point: Point2D) => Point2D,
  options: Readonly<{ scale?: number; keepTextOffset?: boolean }> = {}
): T {
  const scale = options.scale ?? 1;
  const annotation = entity as AnnotationEntity;

  if (annotation.kind === "level") {
    const position = map(annotation.position);
    const textPoint = options.keepTextOffset === true
      ? { x: position.x + (annotation.textPoint.x - annotation.position.x), y: position.y + (annotation.textPoint.y - annotation.position.y) }
      : map(annotation.textPoint);

    return { ...entity, position, textPoint, textHeight: annotation.textHeight * scale };
  }

  if (annotation.kind === "slope") {
    return {
      ...entity,
      start: map(annotation.start),
      end: map(annotation.end),
      ...(annotation.labelPoint !== undefined ? { labelPoint: map(annotation.labelPoint) } : {}),
      textHeight: annotation.textHeight * scale
    };
  }

  if (annotation.kind === "multileader") return transformMultiLeader(annotation, map, scale) as unknown as T;
  if (annotation.kind === "gridTable") return transformGridTable(annotation, map, scale) as unknown as T;

  return relocateTable(annotation, map, annotation.textHeight * scale) as T;
}

// ------------------------------------------------------------------------------------------------
// Terreno
// ------------------------------------------------------------------------------------------------

// `point` é onde a cota vale: sobre a curva de nível apanhada, para a releitura encontrar o mesmo valor.
export type TerrainReading = Readonly<{ elevation: number; from: "point" | "contour" | "surface"; point: Point2D }>;

export type TerrainSampler = Readonly<{
  // `tolerance` (unidades do desenho) vale para apanhar uma curva de nível perto do ponto.
  elevationAt(point: Point2D, tolerance?: number): TerrainReading | null;
}>;

/**
 * Cota do terreno num ponto do desenho, nesta ordem: ponto topográfico no mesmo lugar, curva de nível (ou linha
 * com elevação) sob o ponto e, por fim, a superfície triangulada dos pontos e linhas de quebra.
 */
export function createTerrainSampler(document: CadDocument, layerIds?: ReadonlyArray<string>): TerrainSampler {
  const samePlace = convertUnit(1, "mm", document.units);
  const only = layerIds !== undefined && layerIds.length > 0 ? new Set(layerIds) : null;
  let surface: ReturnType<typeof createSurfaceLocator> | null = null;

  const locator = () => {
    if (surface === null) {
      const source = collectTerrainSource(document, undefined, { layerIds: layerIds ?? [] });
      surface = createSurfaceLocator(filterTin(buildConstrainedTin(source.vertices, source.breaklines ?? [], { duplicateTolerance: 1e-6 }).tin));
    }

    return surface;
  };

  return {
    elevationAt(point, tolerance = samePlace) {
      let nearest: number | null = null;
      let distance = samePlace;
      let place = point;

      for (const entity of document.entities) {
        if (entity.type !== "point" || entity.elevation === undefined || (only !== null && !only.has(entity.layerId))) continue;

        const d = Math.hypot(entity.position.x - point.x, entity.position.y - point.y);

        if (d <= distance) {
          distance = d;
          nearest = entity.elevation;
        }
      }

      if (nearest !== null) return { elevation: nearest, from: "point", point };

      distance = Math.max(tolerance, samePlace);

      for (const entity of document.entities) {
        if ((entity.type !== "polyline" && entity.type !== "spline") || entity.elevation === undefined || (only !== null && !only.has(entity.layerId))) continue;

        const path = entity.type === "spline" ? cachedFlattenBezierChain(entity.controlPoints) : entity.points;
        const count = entity.type === "polyline" && entity.closed ? path.length : path.length - 1;

        for (let index = 0; index < count; index += 1) {
          const projection = projectPointOnSegment(point, path[index]!, path[(index + 1) % path.length]!);

          if (projection.distance <= distance) {
            distance = projection.distance;
            nearest = entity.elevation;
            place = projection.point;
          }
        }
      }

      if (nearest !== null) return { elevation: nearest, from: "contour", point: place };

      const elevation = locator().elevationAt(point);

      return elevation === null ? null : { elevation, from: "surface", point };
    }
  };
}

/** Altura de texto sugerida para uma anotação nova. */
export function defaultAnnotationTextHeight(document: CadDocument): number {
  // Em desenhos de topografia o mundo é o terreno: 1,5 m, como os rótulos dos pontos.
  if (document.georeference !== undefined || document.entities.some((entity) => entity.type === "point")) {
    return convertUnit(1.5, "m", document.units);
  }

  const style = document.dimensionStyles.find((candidate) => candidate.id === document.activeDimensionStyleId) ?? document.dimensionStyles[0];

  return (style?.textHeight ?? 12) * (style?.scale ?? 1);
}

// ------------------------------------------------------------------------------------------------
// Linhas da tabela
// ------------------------------------------------------------------------------------------------

export type CoordinateRows = Readonly<{
  rows: ReadonlyArray<CoordinateRow>;
  georeferenced: boolean;
  closed: boolean;
  // Posição de cada linha no desenho (para os rótulos dos vértices).
  positions: ReadonlyArray<Point2D>;
}>;

/** Vértices que uma tabela lê de um objeto; null quando o objeto não serve. */
export function coordinateVertices(entity: CadEntity): Readonly<{ points: ReadonlyArray<Point2D>; closed: boolean }> | null {
  if (entity.type === "line") {
    return { points: [entity.start, entity.end], closed: false };
  }

  if (entity.type === "polyline") {
    const first = entity.points[0];
    const last = entity.points[entity.points.length - 1];
    // Polilinha aberta que volta ao começo conta como fechada.
    const repeated = entity.points.length > 3 && first !== undefined && last !== undefined && Math.hypot(last.x - first.x, last.y - first.y) < 1e-9;

    return { points: repeated ? entity.points.slice(0, -1) : entity.points, closed: entity.closed || repeated };
  }

  if (entity.type === "rectangle") {
    const rotation = entity.rotation ?? 0;
    const cos = Math.cos(rotation);
    const sin = Math.sin(rotation);
    const corners = [[0, 0], [entity.width, 0], [entity.width, entity.height], [0, entity.height]] as const;

    return { points: corners.map(([dx, dy]) => ({ x: entity.x + dx * cos - dy * sin, y: entity.y + dx * sin + dy * cos })), closed: true };
  }

  return null;
}

/** Linhas da tabela a partir da origem escolhida, no desenho (modelo) informado; null se o objeto sumiu. */
export function coordinateRows(document: CadDocument, source: CoordinateSource): CoordinateRows | null {
  const k = convertUnit(1, document.units, "m");
  const georeferenced = document.georeference !== undefined;
  const coordinates = (point: Point2D) => modelToUtm(document, point) ?? { easting: point.x * k, northing: point.y === 0 ? 0 : -point.y * k };

  if (source.type === "points") {
    const wanted = source.entityIds === undefined ? null : new Set(source.entityIds);
    const layers = source.layerIds !== undefined && source.layerIds.length > 0 ? new Set(source.layerIds) : null;
    const points = document.entities.flatMap((entity) =>
      entity.type === "point" && (wanted === null || wanted.has(entity.id)) && (layers === null || layers.has(entity.layerId)) ? [entity] : []
    );
    // Ordem natural pelo nome (P2 antes de P10); sem nome, a ordem do desenho.
    const sorted = [...points].sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "", "pt-BR", { numeric: true }));

    return {
      rows: sorted.map((point, index) => ({
        label: point.name ?? String(index + 1),
        ...coordinates(point.position),
        ...(point.elevation !== undefined ? { elevation: point.elevation } : {}),
        ...(point.code !== undefined ? { code: point.code } : {})
      })),
      georeferenced,
      closed: false,
      positions: sorted.map((point) => point.position)
    };
  }

  const entity = document.entities.find((candidate) => candidate.id === source.entityId);
  const vertices = entity === undefined ? null : coordinateVertices(entity);

  if (entity === undefined || vertices === null) {
    return null;
  }

  const sampler = source.terrainElevation ? createTerrainSampler(document, source.terrainLayerIds) : null;
  const own = entity.type === "polyline" ? entity.elevation : undefined;

  return {
    rows: vertices.points.map((point, index) => {
      const elevation = sampler?.elevationAt(point)?.elevation ?? own;

      return { label: `${source.labelPrefix}${index + 1}`, ...coordinates(point), ...(elevation !== undefined ? { elevation } : {}) };
    }),
    georeferenced,
    closed: vertices.closed,
    positions: vertices.points
  };
}

/** Textos com o nome de cada vértice, um pouco para fora do polígono. */
export function vertexLabelTexts(
  positions: ReadonlyArray<Point2D>,
  labels: ReadonlyArray<string>,
  textHeight: number,
  layerId: string,
  makeId: (index: number) => string
): CadEntity[] {
  const center = positions.reduce((sum, point) => ({ x: sum.x + point.x / positions.length, y: sum.y + point.y / positions.length }), { x: 0, y: 0 });

  return positions.map((point, index): CadEntity => {
    const dx = point.x - center.x;
    const dy = point.y - center.y;
    const length = Math.hypot(dx, dy);
    const ux = length > 1e-9 ? dx / length : 1;
    const uy = length > 1e-9 ? dy / length : 0;

    return {
      id: makeId(index),
      type: "text",
      layerId,
      position: { x: point.x + ux * textHeight * 0.8, y: point.y + uy * textHeight * 0.8 },
      content: labels[index] ?? "",
      height: textHeight,
      horizontalAlign: ux > 0.4 ? "left" : ux < -0.4 ? "right" : "center",
      verticalAlign: uy > 0.4 ? "top" : uy < -0.4 ? "bottom" : "middle"
    };
  });
}

// ------------------------------------------------------------------------------------------------
// Atualização
// ------------------------------------------------------------------------------------------------

export type AnnotationRefreshPlan = Readonly<{
  // Anotações com o valor novo (só as que mudaram) e os rótulos de vértice que acompanham as tabelas.
  entities: ReadonlyArray<CadEntity>;
  // Rótulos de vértices novos e os de vértices que deixaram de existir.
  added: ReadonlyArray<CadEntity>;
  removed: ReadonlyArray<EntityId>;
  // Quantas anotações mudaram.
  updated: number;
  checked: number;
  // Sem terreno no lugar, ou sem os objetos de origem: ficam com o valor anterior.
  missing: number;
}>;

function refreshedAnnotation(entity: AnnotationEntity, model: CadDocument, sampler: (layerIds?: ReadonlyArray<string>) => TerrainSampler): AnnotationEntity | "missing" | null {
  if (entity.kind === "table") {
    if (entity.source === undefined) return null;

    const data = coordinateRows(model, entity.source);

    if (data === null || data.rows.length === 0) return "missing";

    const next = { ...entity, rows: data.rows, georeferenced: data.georeferenced, closed: data.closed };

    return JSON.stringify([next.rows, next.georeferenced, next.closed]) === JSON.stringify([entity.rows, entity.georeferenced, entity.closed === true]) ? null : next;
  }

  if (!isValueMark(entity)) return null;

  const alignmentId = linkedProfile(entity);

  if (alignmentId !== undefined) {
    const view = profileView(model, alignmentId);

    if (view === null) return "missing";

    if (entity.kind === "level" && entity.value.source === "reference") {
      return JSON.stringify(view.reference) === JSON.stringify(entity.value.reference)
        ? null
        : { ...entity, value: { source: "reference", reference: view.reference, alignmentId } };
    }

    if (entity.kind === "slope" && entity.value.source === "view") {
      return view.verticalExaggeration === entity.value.verticalExaggeration
        ? null
        : { ...entity, value: { source: "view", verticalExaggeration: view.verticalExaggeration, alignmentId } };
    }
  }

  if (entity.value.source !== "terrain") return null;

  const layerIds = entity.value.layerIds;
  const kept = layerIds !== undefined ? { layerIds } : {};

  if (entity.kind === "level") {
    const reading = sampler(layerIds).elevationAt(entity.position);

    if (reading === null) return "missing";

    return Math.abs(reading.elevation - (entity.value as { elevation: number }).elevation) < 1e-9 ? null : { ...entity, value: { source: "terrain", elevation: reading.elevation, ...kept } };
  }

  const start = sampler(layerIds).elevationAt(entity.start);
  const end = sampler(layerIds).elevationAt(entity.end);
  const current = entity.value as { startElevation: number; endElevation: number };

  if (start === null || end === null) return "missing";

  return Math.abs(start.elevation - current.startElevation) < 1e-9 && Math.abs(end.elevation - current.endElevation) < 1e-9
    ? null
    : { ...entity, value: { source: "terrain", startElevation: start.elevation, endElevation: end.elevation, ...kept } };
}

/**
 * Leva os rótulos de vértice junto com a tabela. Só o rótulo de um vértice que mudou de lugar volta ao lado dele
 * (os ajustes feitos à mão nos outros ficam); rótulo apagado continua apagado.
 */
function refreshVertexLabels(
  table: CoordinateTableEntity,
  model: CadDocument,
  texts: () => ReadonlyMap<EntityId, CadEntity>
): Readonly<{ table: CoordinateTableEntity; moved: CadEntity[]; added: CadEntity[]; removed: EntityId[] }> | null {
  const source = table.source;

  if (source?.type !== "vertices" || source.labels === undefined) return null;

  const links = source.labels;
  const data = coordinateRows(model, source);

  if (data === null || data.rows.length === 0) return null;

  const names = data.rows.map((row) => row.label);
  const placed = vertexLabelTexts(data.positions, names, table.textHeight, table.layerId, (index) => links[index]?.id ?? `${table.id}_label_${index + 1}`);
  const moved: CadEntity[] = [];
  const added: CadEntity[] = [];
  const next: VertexLabelLink[] = data.positions.map((position, index) => {
    const link = links[index];
    const target = placed[index]!;

    if (link === undefined) {
      if (!texts().has(target.id)) added.push(target);
      return { id: target.id, at: position };
    }

    if (Math.hypot(link.at.x - position.x, link.at.y - position.y) <= 1e-6) return link;

    const current = texts().get(link.id);

    if (current?.type === "text" && target.type === "text") {
      moved.push({
        ...current,
        position: target.position,
        content: target.content,
        horizontalAlign: target.horizontalAlign ?? "center",
        verticalAlign: target.verticalAlign ?? "middle"
      });
    }

    return { id: link.id, at: position };
  });
  const removed = links.slice(data.positions.length).map((link) => link.id).filter((id) => texts().has(id));

  return { table: { ...table, source: { ...source, labels: next } }, moved, added, removed };
}

/** O que mudaria ao reler o terreno e os objetos de origem. `model` é o desenho de onde vêm os dados. */
export function planAnnotationRefresh(entities: ReadonlyArray<CadEntity>, model: CadDocument): AnnotationRefreshPlan {
  // Um leitor por conjunto de camadas, montado na primeira vez que alguém o pede.
  const samplers = new Map<string, TerrainSampler>();
  const lazy = (layerIds?: ReadonlyArray<string>): TerrainSampler => {
    const key = layerIds === undefined || layerIds.length === 0 ? "" : [...layerIds].sort().join("|");
    let sampler = samplers.get(key);

    if (sampler === undefined) {
      sampler = createTerrainSampler(model, layerIds);
      samplers.set(key, sampler);
    }

    return sampler;
  };
  let byId: ReadonlyMap<EntityId, CadEntity> | null = null;
  const texts = () => (byId ??= new Map(model.entities.map((entity) => [entity.id, entity] as const)));
  const changed = new Map<EntityId, CadEntity>();
  const added = new Map<EntityId, CadEntity>();
  const removed = new Set<EntityId>();
  let updated = 0;
  let checked = 0;
  let missing = 0;

  for (const entity of entities) {
    if (entity.type !== "annotation" || (entity.kind === "table" ? entity.source === undefined : !followsDrawing(entity))) continue;

    checked += 1;
    const result = refreshedAnnotation(entity, model, lazy);

    if (result === "missing") {
      missing += 1;
      continue;
    }

    let next: AnnotationEntity = result ?? entity;
    const labels = next.kind === "table" ? refreshVertexLabels(next, model, texts) : null;
    let labelsChanged = false;

    if (labels !== null) {
      labelsChanged = labels.moved.length + labels.added.length + labels.removed.length > 0
        || JSON.stringify(labels.table.source) !== JSON.stringify((next as CoordinateTableEntity).source);

      if (labelsChanged) next = labels.table;
      for (const text of labels.moved) changed.set(text.id, text);
      for (const text of labels.added) added.set(text.id, text);
      for (const id of labels.removed) removed.add(id);
    }

    if (result !== null || labelsChanged) {
      changed.set(next.id, next);
      updated += 1;
    }
  }

  return { entities: [...changed.values()], added: [...added.values()], removed: [...removed], updated, checked, missing };
}

/** Troca entidades (do modelo e dos layouts) pelas versões dadas, pelo id. */
function replaceById(document: CadDocument, replacements: ReadonlyMap<EntityId, CadEntity>): CadDocument {
  const swap = (entities: ReadonlyArray<CadEntity>): ReadonlyArray<CadEntity> =>
    entities.some((entity) => replacements.has(entity.id)) ? entities.map((entity) => replacements.get(entity.id) ?? entity) : entities;
  const layouts = document.layouts?.map((layout) => {
    const entities = swap(layout.entities);
    return entities === layout.entities ? layout : { ...layout, entities };
  });

  return { ...document, entities: swap(document.entities), ...(layouts !== undefined ? { layouts } : {}) };
}

/** Grava os valores relidos com um único desfazer. */
export class RefreshAnnotationsCommand implements CadCommand {
  readonly type = "RefreshAnnotationsCommand";
  readonly description = "Updates level, slope and coordinate annotations.";
  private previous: ReadonlyMap<EntityId, CadEntity> = new Map();
  private dropped: ReadonlyArray<Readonly<{ entity: CadEntity; index: number }>> = [];

  constructor(
    readonly updates: ReadonlyArray<CadEntity>,
    readonly added: ReadonlyArray<CadEntity> = [],
    readonly removed: ReadonlyArray<EntityId> = []
  ) {}

  get id(): string {
    return `cmd_refresh_annotations_${this.updates[0]?.id ?? "empty"}`;
  }

  execute(document: CadDocument): CadDocument {
    const next = new Map<EntityId, CadEntity>(this.updates.map((entity) => [entity.id, entity]));
    const all = [...document.entities, ...(document.layouts ?? []).flatMap((layout) => layout.entities)];
    this.previous = new Map(all.flatMap((entity) => (next.has(entity.id) ? [[entity.id, entity] as const] : [])));

    const replaced = replaceById(document, next);

    if (this.added.length === 0 && this.removed.length === 0) return replaced;

    const gone = new Set(this.removed);
    this.dropped = replaced.entities.flatMap((entity, index) => (gone.has(entity.id) ? [{ entity, index }] : []));

    return { ...replaced, entities: [...replaced.entities.filter((entity) => !gone.has(entity.id)), ...this.added] };
  }

  undo(document: CadDocument): CadDocument {
    const restored = replaceById(document, this.previous);

    if (this.added.length === 0 && this.removed.length === 0) return restored;

    const created = new Set(this.added.map((entity) => entity.id));
    const entities = restored.entities.filter((entity) => !created.has(entity.id));

    for (const { entity, index } of this.dropped) entities.splice(index, 0, entity);

    return { ...restored, entities };
  }
}

/** Posições que decidem a leitura do terreno. */
const terrainKey = (entity: LevelMarkEntity | SlopeMarkEntity): string =>
  JSON.stringify(entity.kind === "level" ? [entity.position] : [entity.start, entity.end]);

/**
 * Executa o comando e relê o terreno das anotações que ele moveu (ou copiou), num único desfazer. Devolve o
 * próprio comando quando nenhuma anotação ligada ao terreno foi afetada.
 */
export function withTerrainFollow(command: CadCommand, document: CadDocument): CadCommand {
  if (!document.entities.some(followsDrawing)) {
    return command;
  }

  const moved = (before: CadDocument, after: CadDocument): AnnotationEntity[] => {
    const previous = new Map(before.entities.flatMap((entity) => (followsDrawing(entity) ? [[entity.id, entity] as const] : [])));

    return after.entities.flatMap((entity) => {
      if (!followsDrawing(entity)) return [];

      // O perfil pode mudar sem a anotação mudar: a releitura só altera o que ficou diferente.
      if (linkedProfile(entity) !== undefined) return [entity];

      const old = previous.get(entity.id);

      return old === entity || (old !== undefined && terrainKey(old) === terrainKey(entity)) ? [] : [entity];
    });
  };
  const after = command.execute(document);

  if (planAnnotationRefresh(moved(document, after), after).entities.length === 0) {
    return command;
  }

  return new FollowTerrainCommand(command, moved);
}

class FollowTerrainCommand implements CadCommand {
  readonly type: string;
  readonly description: string;
  private refresh: RefreshAnnotationsCommand | null = null;

  constructor(
    readonly inner: CadCommand,
    private readonly moved: (before: CadDocument, after: CadDocument) => AnnotationEntity[]
  ) {
    this.type = inner.type;
    this.description = inner.description;
  }

  get id(): string {
    return this.inner.id;
  }

  execute(document: CadDocument): CadDocument {
    const after = this.inner.execute(document);
    this.refresh = new RefreshAnnotationsCommand(planAnnotationRefresh(this.moved(document, after), after).entities);

    return this.refresh.execute(after);
  }

  undo(document: CadDocument): CadDocument {
    return this.inner.undo(this.refresh === null ? document : this.refresh.undo(document));
  }
}
