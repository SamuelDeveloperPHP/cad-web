import {
  affineEllipse,
  buildAlignedDimensionGeometry,
  buildAngularDimensionGeometry,
  buildDiameterDimensionGeometry,
  buildLinearDimensionGeometry,
  buildRadiusDimensionGeometry,
  clipSegmentOutsideBox,
  estimateTextLineWidth,
  curveOfEntity,
  ellipseParamAtPoint,
  ellipsePointAtParam,
  linearPartTimesRotationScale,
  multiplyMatrices,
  normalizeEllipseSweep,
  rotationMatrix,
  transformPoint,
  translationMatrix,
  wrapAngle,
  type Matrix2D,
  type Point2D
} from "@cad-web/cad-geometry";
import { resolveDimensionStyle } from "./index";
import type {
  ArcEntity,
  BlockDefinition,
  BlockReferenceEntity,
  CadCommand,
  CadDocument,
  CadEntity,
  CircleEntity,
  DimensionEntity,
  EllipseEntity,
  PolylineEntity,
  RectangleEntity,
  TextEntity
} from "./index";

/**
 * Blocos: definições reutilizáveis (document.blocks) e referências a elas (entidade "block").
 *
 * A referência leva o ponto base da definição até `position`, com rotação e escala (X e Y independentes,
 * negativo espelha): p' = position + R(rotation)·S(scaleX, scaleY)·(p − basePoint). A geometria é sempre
 * derivada da definição (expandBlockReference), então desenho, seleção, snaps e envoltório usam as
 * mesmas entidades expandidas. Blocos aninhados compõem as matrizes; ciclos e profundidade excessiva são cortados.
 */

const MAX_DEPTH = 16;
const MAX_EXPANDED_ENTITIES = 200_000;
const EPSILON = 1e-9;
// Camada "0": as entidades do bloco nela herdam a camada da referência (como no AutoCAD).
const INHERIT_LAYER_ID = "layer_0";

export function findBlockDefinition(blocks: ReadonlyArray<BlockDefinition> | undefined, name: string): BlockDefinition | undefined {
  return blocks?.find((block) => block.name === name);
}

export function blockReferenceScale(reference: BlockReferenceEntity): Readonly<{ x: number; y: number }> {
  return { x: reference.scaleX ?? 1, y: reference.scaleY ?? 1 };
}

// Matriz que leva a geometria da definição (coordenadas originais) ao desenho.
export function blockReferenceMatrix(reference: BlockReferenceEntity, definition: BlockDefinition): Matrix2D {
  const scale = blockReferenceScale(reference);
  const linear = multiplyMatrices(
    rotationMatrix(reference.rotation ?? 0),
    { a: scale.x, b: 0, c: 0, d: scale.y, e: 0, f: 0 }
  );

  return multiplyMatrices(
    translationMatrix(reference.position.x, reference.position.y),
    multiplyMatrices(linear, translationMatrix(-definition.basePoint.x, -definition.basePoint.y))
  );
}

/**
 * Decompõe a parte linear (a, b, c, d) em rotação e escalas X/Y (com reflexão em scaleY < 0).
 * null quando há cisalhamento (não representável por rotação + escalas nos eixos locais).
 */
export function decomposeBlockLinear(linear: Readonly<{ a: number; b: number; c: number; d: number }>): Readonly<{ rotation: number; scaleX: number; scaleY: number }> | null {
  const scaleX = Math.hypot(linear.a, linear.b);

  if (scaleX < EPSILON) {
    return null;
  }

  const determinant = linear.a * linear.d - linear.b * linear.c;
  const scaleY = determinant / scaleX;
  const shear = (linear.a * linear.c + linear.b * linear.d) / (scaleX * Math.max(Math.abs(scaleY), EPSILON));

  if (Math.abs(shear) > 1e-6 || Math.abs(scaleY) < EPSILON) {
    return null;
  }

  const rotation = Math.atan2(linear.b, linear.a);
  return { rotation: Math.abs(rotation) < 1e-12 ? 0 : rotation, scaleX, scaleY };
}

/**
 * Referência refletida pela reta de ângulo axisAngle que passa por um ponto do eixo: a posição é refletida e
 * a parte linear passa a F·L. null quando o resultado teria cisalhamento (bloco com escala não uniforme girado).
 */
export function mirrorBlockReference(reference: BlockReferenceEntity, reflection: Matrix2D): BlockReferenceEntity | null {
  const scale = blockReferenceScale(reference);
  const rotation = rotationMatrix(reference.rotation ?? 0);
  const linear = {
    a: reflection.a * rotation.a * scale.x + reflection.c * rotation.b * scale.x,
    b: reflection.b * rotation.a * scale.x + reflection.d * rotation.b * scale.x,
    c: reflection.a * rotation.c * scale.y + reflection.c * rotation.d * scale.y,
    d: reflection.b * rotation.c * scale.y + reflection.d * rotation.d * scale.y
  };
  const decomposed = decomposeBlockLinear(linear);

  if (decomposed === null) {
    return null;
  }

  const { rotation: newRotation, scaleX, scaleY } = decomposed;
  const { rotation: _rotation, scaleX: _scaleX, scaleY: _scaleY, ...rest } = reference;

  return {
    ...rest,
    position: transformPoint(reference.position, reflection),
    ...(Math.abs(newRotation) > 1e-12 ? { rotation: newRotation } : {}),
    ...(Math.abs(scaleX - 1) > 1e-12 ? { scaleX } : {}),
    ...(Math.abs(scaleY - 1) > 1e-12 ? { scaleY } : {})
  };
}

// ------------------------------------------------------------------------------------------------
// Transformação de entidades por matriz afim
// ------------------------------------------------------------------------------------------------

type Linear = Readonly<{ a: number; b: number; c: number; d: number }>;

function applyLinear(linear: Linear, x: number, y: number): Point2D {
  return { x: linear.a * x + linear.c * y, y: linear.b * x + linear.d * y };
}

function isSimilarity(linear: Linear): boolean {
  const first = Math.hypot(linear.a, linear.b);
  const second = Math.hypot(linear.c, linear.d);
  const scale = Math.max(first, second, EPSILON);
  return Math.abs(linear.a * linear.c + linear.b * linear.d) <= 1e-9 * scale * scale && Math.abs(first - second) <= 1e-9 * scale;
}

function determinantOf(linear: Linear): number {
  return linear.a * linear.d - linear.b * linear.c;
}

/**
 * Imagem da entidade pela matriz. Círculos e arcos viram elipses sob escala não uniforme; retângulos
 * viram polylines quando perdem os ângulos retos; cotas não são suportadas (null).
 * Os ids e demais campos (camada, cor, estilo) são preservados.
 */
export function transformEntityByMatrix(entity: CadEntity, matrix: Matrix2D): CadEntity | null {
  const map = (point: Point2D) => transformPoint(point, matrix);
  const linear: Linear = { a: matrix.a, b: matrix.b, c: matrix.c, d: matrix.d };

  switch (entity.type) {
    case "line":
      return { ...entity, start: map(entity.start), end: map(entity.end) };
    case "polyline":
      return { ...entity, points: entity.points.map(map) };
    case "spline":
      return {
        ...entity,
        controlPoints: entity.controlPoints.map(map),
        ...(entity.fitPoints !== undefined ? { fitPoints: entity.fitPoints.map(map) } : {})
      };
    case "rectangle":
      return transformRectangle(entity, matrix, linear);
    case "circle":
      return transformCircle(entity, matrix, linear);
    case "arc":
      return transformArc(entity, matrix, linear);
    case "ellipse":
      return transformEllipse(entity, matrix);
    case "text":
      return transformText(entity, matrix, linear);
    case "dimension":
    case "block":
      return null;
  }
}

function transformRectangle(entity: RectangleEntity, matrix: Matrix2D, linear: Linear): CadEntity {
  const rotation = entity.rotation ?? 0;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const origin = transformPoint({ x: entity.x, y: entity.y }, matrix);
  const width = applyLinear(linear, cos * entity.width, sin * entity.width);
  const height = applyLinear(linear, -sin * entity.height, cos * entity.height);
  const widthLength = Math.hypot(width.x, width.y);
  const heightLength = Math.hypot(height.x, height.y);

  if (Math.abs(width.x * height.x + width.y * height.y) > 1e-9 * Math.max(widthLength * heightLength, EPSILON)) {
    // Cisalhado: deixa de ser retângulo.
    const points = [
      origin,
      { x: origin.x + width.x, y: origin.y + width.y },
      { x: origin.x + width.x + height.x, y: origin.y + width.y + height.y },
      { x: origin.x + height.x, y: origin.y + height.y }
    ];
    const { x: _x, y: _y, width: _w, height: _h, rotation: _r, type: _t, ...rest } = entity;
    return { ...rest, type: "polyline", points, closed: true } as PolylineEntity;
  }

  // Com reflexão, a altura passa a apontar para o lado oposto de rot90(largura): a origem muda para o outro canto.
  const mirrored = determinantOf(linear) < 0;
  const base = mirrored ? { x: origin.x + height.x, y: origin.y + height.y } : origin;
  const angle = Math.atan2(width.y, width.x);

  return {
    ...entity,
    x: base.x,
    y: base.y,
    width: widthLength,
    height: heightLength,
    rotation: Math.abs(angle) < 1e-12 ? 0 : angle
  };
}

function transformCircle(entity: CircleEntity, matrix: Matrix2D, linear: Linear): CadEntity {
  const center = transformPoint(entity.center, matrix);

  if (isSimilarity(linear)) {
    return { ...entity, center, radius: entity.radius * Math.hypot(linear.a, linear.b) };
  }

  const image = affineEllipse(center, applyScale(linear, entity.radius, entity.radius));
  const { radius: _radius, type: _type, ...rest } = entity;
  return { ...rest, type: "ellipse", center, radiusX: image.radiusX, radiusY: image.radiusY, rotation: image.rotation } as EllipseEntity;
}

function applyScale(linear: Linear, scaleX: number, scaleY: number): Linear {
  return { a: linear.a * scaleX, b: linear.b * scaleX, c: linear.c * scaleY, d: linear.d * scaleY };
}

function transformArc(entity: ArcEntity, matrix: Matrix2D, linear: Linear): CadEntity {
  const center = transformPoint(entity.center, matrix);
  const { span } = curveOfEntity(entity);
  const sweep = span?.sweep ?? Math.PI * 2;
  const start = span?.start ?? 0;
  const pointAt = (angle: number): Point2D => transformPoint({ x: entity.center.x + entity.radius * Math.cos(angle), y: entity.center.y + entity.radius * Math.sin(angle) }, matrix);

  if (isSimilarity(linear)) {
    const angleOf = (angle: number) => {
      const point = pointAt(angle);
      return Math.atan2(point.y - center.y, point.x - center.x);
    };
    // O arco é descrito por (início, fim, sentido); a reflexão inverte o sentido e a imagem do trecho
    // [start, start + sweep] (crescente no mundo) é percorrida no sentido oposto.
    const from = angleOf(start);
    const to = angleOf(start + sweep);
    const reflected = determinantOf(linear) < 0;

    return {
      ...entity,
      center,
      radius: entity.radius * Math.hypot(linear.a, linear.b),
      startAngle: reflected ? to : from,
      endAngle: reflected ? from : to,
      clockwise: true
    };
  }

  const image = affineEllipse(center, applyScale(linear, entity.radius, entity.radius));
  const params = orderedParams(center, image.radiusX, image.radiusY, image.rotation, [pointAt(start), pointAt(start + sweep / 2), pointAt(start + sweep)]);
  const { radius: _radius, startAngle: _s, endAngle: _e, clockwise: _c, type: _t, ...rest } = entity;

  return { ...rest, type: "ellipse", center, radiusX: image.radiusX, radiusY: image.radiusY, rotation: image.rotation, startAngle: params.start, endAngle: params.end } as EllipseEntity;
}

function transformEllipse(entity: EllipseEntity, matrix: Matrix2D): CadEntity {
  const center = transformPoint(entity.center, matrix);
  const image = affineEllipse(center, linearPartTimesRotationScale(matrix, entity.rotation, entity.radiusX, entity.radiusY));
  const base = { ...entity, center, radiusX: image.radiusX, radiusY: image.radiusY, rotation: image.rotation };

  if (entity.startAngle === undefined || entity.endAngle === undefined) {
    return base;
  }

  const { start, sweep } = normalizeEllipseSweep(entity.startAngle, entity.endAngle);
  const pointAt = (param: number) => transformPoint(ellipsePointAtParam(entity.center, entity.radiusX, entity.radiusY, entity.rotation, param), matrix);
  const params = orderedParams(center, image.radiusX, image.radiusY, image.rotation, [pointAt(start), pointAt(start + sweep / 2), pointAt(start + sweep)]);

  return { ...base, startAngle: params.start, endAngle: params.end };
}

// Parâmetros (crescentes) na elipse resultante dos três pontos do trecho, na ordem em que o trecho é percorrido.
function orderedParams(center: Point2D, radiusX: number, radiusY: number, rotation: number, [from, middle, to]: readonly [Point2D, Point2D, Point2D]): Readonly<{ start: number; end: number }> {
  const paramFrom = ellipseParamAtPoint(center, radiusX, radiusY, rotation, from);
  const paramMiddle = ellipseParamAtPoint(center, radiusX, radiusY, rotation, middle);
  const paramTo = ellipseParamAtPoint(center, radiusX, radiusY, rotation, to);
  const increasing = wrapAngle(paramMiddle - paramFrom) <= wrapAngle(paramTo - paramFrom);

  return increasing ? { start: paramFrom, end: paramTo } : { start: paramTo, end: paramFrom };
}

function transformText(entity: TextEntity, matrix: Matrix2D, linear: Linear): CadEntity {
  const rotation = entity.rotation ?? 0;
  const baseline = applyLinear(linear, Math.cos(rotation), Math.sin(rotation));
  const up = applyLinear(linear, -Math.sin(rotation), Math.cos(rotation));
  const angle = Math.atan2(baseline.y, baseline.x);

  return {
    ...entity,
    position: transformPoint(entity.position, matrix),
    height: entity.height * Math.hypot(up.x, up.y),
    ...(Math.abs(angle) > 1e-12 || entity.rotation !== undefined ? { rotation: Math.abs(angle) < 1e-12 ? 0 : angle } : {})
  };
}

// ------------------------------------------------------------------------------------------------
// Cotas dentro de blocos
// ------------------------------------------------------------------------------------------------

// O que a expansão precisa do documento para desenhar cotas: estilos e unidades. O próprio CadDocument serve.
export type BlockAnnotationContext = Readonly<Partial<Pick<CadDocument, "dimensionStyles" | "units" | "displayUnit">>>;

const DOT_SIDES = 16;

/**
 * O desenho da cota em entidades simples (linhas, arco, terminadores e texto), na mesma geometria da tela.
 * Dentro de um bloco a cota é desenhada assim e acompanha a escala e a rotação da inserção, como o bloco
 * anônimo de uma cota do AutoCAD: o valor exibido é o medido na definição.
 */
export function dimensionPrimitives(entity: DimensionEntity, context?: BlockAnnotationContext): ReadonlyArray<CadEntity> {
  const resolved = resolveDimensionStyle({ dimensionStyles: context?.dimensionStyles ?? [] } as unknown as CadDocument, entity);
  const style = {
    textHeight: resolved.textHeight ?? 12,
    arrowSize: resolved.arrowSize ?? 6,
    extensionOffset: resolved.extensionOffset ?? 2,
    extensionOvershoot: resolved.extensionOvershoot ?? 3,
    precision: resolved.precision ?? 2,
    unitSuffix: resolved.unitSuffix ?? " mm",
    arrowType: resolved.arrowType ?? "tick"
  };
  const docUnit = context?.units ?? "mm";
  const displayUnit = context?.displayUnit || docUnit;
  const definition = entity.definition as never;
  const angular = entity.dimensionType === "angular" ? buildAngularDimensionGeometry(definition, style) : null;
  const straight = angular !== null
    ? null
    : entity.dimensionType === "linear" ? buildLinearDimensionGeometry(definition, style, docUnit, displayUnit)
      : entity.dimensionType === "aligned" ? buildAlignedDimensionGeometry(definition, style, docUnit, displayUnit)
        : entity.dimensionType === "radius" ? buildRadiusDimensionGeometry(definition, style, docUnit, displayUnit)
          : buildDiameterDimensionGeometry(definition, style, docUnit, displayUnit);
  const geometry = (angular ?? straight)!;
  const content = entity.textOverride || geometry.formattedText;

  const lineColor = resolved.lineColor || resolved.color || entity.color;
  const textColor = resolved.textColor || lineColor;
  const base = {
    id: entity.id,
    layerId: entity.layerId,
    ...(lineColor !== undefined ? { color: lineColor } : {}),
    ...(entity.lineThickness !== undefined ? { lineThickness: entity.lineThickness } : {}),
    ...(entity.lineType !== undefined ? { lineType: entity.lineType } : {})
  };
  const parts: CadEntity[] = [];
  const line = (start: Point2D, end: Point2D, extra: Partial<CadEntity> = {}) => {
    parts.push({ ...base, ...extra, type: "line", start, end } as CadEntity);
  };
  // A linha é interrompida onde o texto é escrito.
  const textBox = {
    center: geometry.textPosition,
    width: estimateTextLineWidth(content, style.textHeight) + style.textHeight * 0.2,
    height: style.textHeight * 1.2,
    rotation: geometry.textRotation
  };
  const gapped = (segment: Readonly<{ start: Point2D; end: Point2D }>) => {
    for (const piece of clipSegmentOutsideBox(segment, textBox)) {
      line(piece.start, piece.end);
    }
  };

  if (geometry.extensionLine1 !== undefined && geometry.extensionLine2 !== undefined) {
    line(geometry.extensionLine1.start, geometry.extensionLine1.end);
    line(geometry.extensionLine2.start, geometry.extensionLine2.end);
  }
  if (straight?.leaderLine !== undefined) {
    gapped(straight.leaderLine);
  }
  if (angular !== null) {
    parts.push({ ...base, type: "arc", center: angular.arcCenter, radius: angular.radius, startAngle: angular.startAngle, endAngle: angular.endAngle, clockwise: true } as CadEntity);
  } else {
    gapped(straight!.dimensionLine);
  }

  const dimStart = angular !== null ? angular.arcStart : straight!.dimensionLine.start;
  const dimEnd = angular !== null ? angular.arcEnd : straight!.dimensionLine.end;
  const ends: ReadonlyArray<readonly [Point2D, Point2D]> = entity.dimensionType === "radius" ? [[dimEnd, dimStart]] : [[dimStart, dimEnd], [dimEnd, dimStart]];
  const size = style.arrowSize;

  for (const [tip, opposite] of ends) {
    if (style.arrowType === "none") {
      break;
    }
    if (style.arrowType === "tick") {
      line({ x: tip.x - size / 2, y: tip.y + size / 2 }, { x: tip.x + size / 2, y: tip.y - size / 2 }, { lineThickness: (entity.lineThickness ?? 1) * 1.5 });
      continue;
    }
    if (style.arrowType === "dot") {
      const points = Array.from({ length: DOT_SIDES }, (_, index) => {
        const angle = (index / DOT_SIDES) * Math.PI * 2;
        return { x: tip.x + Math.cos(angle) * size * 0.25, y: tip.y + Math.sin(angle) * size * 0.25 };
      });
      parts.push({ ...base, type: "polyline", points, closed: true, filled: true } as CadEntity);
      continue;
    }
    const length = Math.hypot(opposite.x - tip.x, opposite.y - tip.y);
    if (length === 0) {
      continue;
    }
    const nx = (opposite.x - tip.x) / length;
    const ny = (opposite.y - tip.y) / length;
    const points = [
      { x: tip.x + nx * size - ny * size * 0.3, y: tip.y + ny * size + nx * size * 0.3 },
      tip,
      { x: tip.x + nx * size + ny * size * 0.3, y: tip.y + ny * size - nx * size * 0.3 }
    ];
    const filled = style.arrowType === "arrow";
    parts.push({ ...base, type: "polyline", points, closed: filled, ...(filled ? { filled: true } : {}) } as CadEntity);
  }

  parts.push({
    ...base,
    ...(textColor !== undefined ? { color: textColor } : {}),
    type: "text",
    position: geometry.textPosition,
    content,
    height: style.textHeight,
    rotation: geometry.textRotation,
    horizontalAlign: "center",
    verticalAlign: "middle"
  } as CadEntity);

  return parts;
}

// O texto de cota é centrado, então meio giro o deixa legível sem tirá-lo do lugar (blocos girados ou espelhados).
function keepReadable(entity: CadEntity): CadEntity {
  if (entity.type !== "text") {
    return entity;
  }

  const rotation = entity.rotation ?? 0;
  const cos = Math.cos(rotation);
  const upsideDown = cos < -1e-9 || (Math.abs(cos) <= 1e-9 && Math.sin(rotation) > 0);

  return upsideDown ? { ...entity, rotation: Math.atan2(-Math.sin(rotation), -cos) } : entity;
}

function transformedDimensionParts(entity: DimensionEntity, matrix: Matrix2D, context: BlockAnnotationContext | undefined): ReadonlyArray<CadEntity> {
  return dimensionPrimitives(entity, context).flatMap((part) => {
    const transformed = transformEntityByMatrix(part, matrix);
    return transformed === null ? [] : [keepReadable(transformed)];
  });
}

/**
 * A cota continua sendo cota quando a matriz é uma semelhança (escala uniforme, com ou sem giro e espelho),
 * e o valor passa a ser o medido no desenho. null quando não há como representá-la (escala X diferente de Y,
 * ou cota linear girada fora de múltiplos de 90° com os pontos fora do eixo medido).
 */
export function transformDimensionByMatrix(entity: DimensionEntity, matrix: Matrix2D): DimensionEntity | null {
  const linear: Linear = { a: matrix.a, b: matrix.b, c: matrix.c, d: matrix.d };

  if (!isSimilarity(linear)) {
    return null;
  }

  const scale = Math.hypot(linear.a, linear.b);
  const map = (point: Point2D) => transformPoint(point, matrix);
  const source = entity.definition as unknown as Record<string, unknown>;
  const definition: Record<string, unknown> = { ...source };

  // As ligações com entidades da definição não valem fora dela.
  delete definition.targetEntityId;
  delete definition.firstLineId;
  delete definition.secondLineId;

  for (const key of ["firstPoint", "secondPoint", "dimensionLinePoint", "center", "leaderEndPoint", "vertex", "arcPoint"]) {
    if (definition[key] !== undefined) {
      definition[key] = map(definition[key] as Point2D);
    }
  }
  if (typeof definition.radius === "number") {
    definition.radius = definition.radius * scale;
  }

  if (entity.dimensionType !== "linear") {
    return { ...entity, definition: definition as never };
  }

  const original = entity.definition as { firstPoint: Point2D; secondPoint: Point2D };
  const horizontal = buildLinearDimensionGeometry(entity.definition as never, resolveDimensionStyle({ dimensionStyles: [] } as unknown as CadDocument, entity)).textRotation === 0;
  const tolerance = 1e-9 * Math.max(scale, 1);
  const keepsAxes = Math.abs(linear.b) <= tolerance;

  if (keepsAxes || Math.abs(linear.a) <= tolerance) {
    definition.orientation = horizontal === keepsAxes ? "horizontal" : "vertical";
    return { ...entity, definition: definition as never };
  }

  // Girada fora dos eixos: equivale a uma cota alinhada quando os dois pontos já estão no eixo medido.
  const offAxis = horizontal ? original.secondPoint.y - original.firstPoint.y : original.secondPoint.x - original.firstPoint.x;

  if (Math.abs(offAxis) > 1e-9) {
    return null;
  }

  delete definition.orientation;
  return { ...entity, dimensionType: "aligned", definition: definition as never };
}

// ------------------------------------------------------------------------------------------------
// Expansão
// ------------------------------------------------------------------------------------------------

type ExpansionCacheEntry = Readonly<{
  blocks: ReadonlyArray<BlockDefinition> | undefined;
  dimensionStyles: BlockAnnotationContext["dimensionStyles"];
  units: BlockAnnotationContext["units"];
  displayUnit: BlockAnnotationContext["displayUnit"];
  entities: ReadonlyArray<CadEntity>;
}>;

const expansionCache = new WeakMap<BlockReferenceEntity, ExpansionCacheEntry>();

/**
 * Entidades da definição transformadas para a posição da referência (ids `${referência}~${id}`; as da camada "0"
 * herdam a camada da referência). Blocos aninhados são expandidos recursivamente e cotas viram o seu desenho.
 * O resultado é cacheado por referência (imutável), pelo conjunto de definições (uma definição aninhada também
 * muda o desenho) e pelos estilos e unidades usados nas cotas.
 */
export function expandBlockReference(
  blocks: ReadonlyArray<BlockDefinition> | undefined,
  reference: BlockReferenceEntity,
  context?: BlockAnnotationContext
): ReadonlyArray<CadEntity> {
  const definition = findBlockDefinition(blocks, reference.blockName);

  if (definition === undefined) {
    return [];
  }

  const cached = expansionCache.get(reference);

  if (
    cached !== undefined
    && cached.blocks === blocks
    && cached.dimensionStyles === context?.dimensionStyles
    && cached.units === context?.units
    && cached.displayUnit === context?.displayUnit
  ) {
    return cached.entities;
  }

  const budget = { remaining: MAX_EXPANDED_ENTITIES };
  const entities: CadEntity[] = [];
  expandInto(blocks, definition, context, blockReferenceMatrix(reference, definition), reference.id, reference.layerId, 0, [reference.blockName], budget, entities);
  expansionCache.set(reference, { blocks, dimensionStyles: context?.dimensionStyles, units: context?.units, displayUnit: context?.displayUnit, entities });
  return entities;
}

function expandInto(
  blocks: ReadonlyArray<BlockDefinition> | undefined,
  definition: BlockDefinition,
  context: BlockAnnotationContext | undefined,
  matrix: Matrix2D,
  idPrefix: string,
  layerId: string,
  depth: number,
  path: ReadonlyArray<string>,
  budget: { remaining: number },
  out: CadEntity[]
): void {
  for (const entity of definition.entities) {
    if (budget.remaining <= 0) {
      return;
    }

    const inheritedLayer = entity.layerId === INHERIT_LAYER_ID || entity.layerId === "" ? layerId : entity.layerId;

    if (entity.type === "block") {
      const nested = findBlockDefinition(blocks, entity.blockName);

      // Ciclos (A contém A) e profundidade excessiva são cortados.
      if (nested === undefined || depth + 1 >= MAX_DEPTH || path.includes(entity.blockName)) {
        continue;
      }

      expandInto(blocks, nested, context, multiplyMatrices(matrix, blockReferenceMatrix(entity, nested)), `${idPrefix}~${entity.id}`, inheritedLayer, depth + 1, [...path, entity.blockName], budget, out);
      continue;
    }

    if (entity.type === "dimension") {
      transformedDimensionParts(entity, matrix, context).forEach((part, index) => {
        out.push({ ...part, id: `${idPrefix}~${entity.id}~${index}`, layerId: inheritedLayer } as CadEntity);
        budget.remaining -= 1;
      });
      continue;
    }

    const transformed = transformEntityByMatrix(entity, matrix);

    if (transformed === null) {
      continue;
    }

    out.push({ ...transformed, id: `${idPrefix}~${entity.id}`, layerId: inheritedLayer } as CadEntity);
    budget.remaining -= 1;
  }
}

/**
 * Explode de um nível (como o EXPLODE do AutoCAD): as entidades da definição transformadas para o desenho,
 * com ids novos de makeId; blocos aninhados continuam sendo referências (a própria matriz é recomposta; só
 * quando ela deixaria de ser representável, o aninhado é expandido). Cotas continuam sendo cotas quando
 * possível (ver transformDimensionByMatrix); senão viram o seu desenho.
 */
export function explodeBlockReference(
  blocks: ReadonlyArray<BlockDefinition> | undefined,
  reference: BlockReferenceEntity,
  makeId: (source: CadEntity, index: number) => string,
  context?: BlockAnnotationContext
): ReadonlyArray<CadEntity> {
  const definition = findBlockDefinition(blocks, reference.blockName);

  if (definition === undefined) {
    return [];
  }

  const matrix = blockReferenceMatrix(reference, definition);
  const results: CadEntity[] = [];

  definition.entities.forEach((entity, index) => {
    const layerId = entity.layerId === INHERIT_LAYER_ID || entity.layerId === "" ? reference.layerId : entity.layerId;
    const id = makeId(entity, index);

    if (entity.type === "block") {
      const nested = findBlockDefinition(blocks, entity.blockName);

      if (nested === undefined) {
        return;
      }

      const scale = blockReferenceScale(entity);
      const nestedLinear = multiplyMatrices(matrix, multiplyMatrices(rotationMatrix(entity.rotation ?? 0), { a: scale.x, b: 0, c: 0, d: scale.y, e: 0, f: 0 }));
      const decomposed = decomposeBlockLinear(nestedLinear);

      if (decomposed !== null) {
        const { rotation: _r, scaleX: _sx, scaleY: _sy, ...rest } = entity;
        results.push({
          ...rest,
          id,
          layerId,
          position: transformPoint(entity.position, matrix),
          ...(Math.abs(decomposed.rotation) > 1e-12 ? { rotation: decomposed.rotation } : {}),
          ...(Math.abs(decomposed.scaleX - 1) > 1e-12 ? { scaleX: decomposed.scaleX } : {}),
          ...(Math.abs(decomposed.scaleY - 1) > 1e-12 ? { scaleY: decomposed.scaleY } : {})
        });
        return;
      }

      // Sem representação como referência: expande o aninhado e usa ids derivados.
      const expanded: CadEntity[] = [];
      expandInto(blocks, nested, context, multiplyMatrices(matrix, blockReferenceMatrix(entity, nested)), id, layerId, 1, [reference.blockName, entity.blockName], { remaining: MAX_EXPANDED_ENTITIES }, expanded);
      results.push(...expanded);
      return;
    }

    if (entity.type === "dimension") {
      const moved = transformDimensionByMatrix(entity, matrix);

      if (moved !== null) {
        results.push({ ...moved, id, layerId });
      } else {
        transformedDimensionParts(entity, matrix, context).forEach((part, partIndex) => {
          results.push({ ...part, id: `${id}_${partIndex}`, layerId } as CadEntity);
        });
      }
      return;
    }

    const transformed = transformEntityByMatrix(entity, matrix);

    if (transformed !== null) {
      results.push({ ...transformed, id, layerId } as CadEntity);
    }
  });

  return results;
}

// ------------------------------------------------------------------------------------------------
// Comandos
// ------------------------------------------------------------------------------------------------

/**
 * Cria a definição de bloco e troca as entidades de origem por uma única referência (como o BLOCK do AutoCAD),
 * na posição da primeira entidade. Uma operação de histórico: o undo restaura as entidades, nas posições
 * originais, e remove a definição.
 */
export class CreateBlockCommand implements CadCommand {
  readonly type = "CreateBlockCommand";
  readonly description: string;
  // Entidades removidas e as posições originais, registradas no execute (o undo as devolve a elas).
  private removed: ReadonlyArray<Readonly<{ index: number; entity: CadEntity }>> = [];
  private addedDefinition = false;

  constructor(
    readonly definition: BlockDefinition,
    readonly sourceEntityIds: ReadonlyArray<string>,
    readonly reference: BlockReferenceEntity | null
  ) {
    this.description = `Creates block ${definition.name}.`;
  }

  get id(): string {
    return `cmd_create_block_${this.definition.name}`;
  }

  execute(document: CadDocument): CadDocument {
    const blocks = document.blocks ?? [];
    this.addedDefinition = findBlockDefinition(blocks, this.definition.name) === undefined;
    const sourceIds = new Set(this.sourceEntityIds);
    this.removed = document.entities.flatMap((entity, index) => (sourceIds.has(entity.id) ? [{ index, entity }] : []));
    const remaining = document.entities.filter((entity) => !sourceIds.has(entity.id));
    const insertionIndex = Math.min(this.removed[0]?.index ?? remaining.length, remaining.length);
    const entities = this.reference === null
      ? remaining
      : [...remaining.slice(0, insertionIndex), this.reference, ...remaining.slice(insertionIndex)];

    return { ...document, blocks: this.addedDefinition ? [...blocks, this.definition] : blocks, entities };
  }

  undo(document: CadDocument): CadDocument {
    const entities: CadEntity[] = this.reference === null ? [...document.entities] : document.entities.filter((entity) => entity.id !== this.reference!.id);

    // As posições originais crescem: inserir em ordem crescente reconstrói a lista original.
    for (const { index, entity } of this.removed) {
      entities.splice(Math.min(index, entities.length), 0, entity);
    }

    const blocks = document.blocks ?? [];

    return {
      ...document,
      blocks: this.addedDefinition ? blocks.filter((block) => block.name !== this.definition.name) : blocks,
      entities
    };
  }
}

// Remove uma definição sem referências (o chamador valida o uso); o undo a restaura na mesma posição.
export class DeleteBlockDefinitionCommand implements CadCommand {
  readonly type = "DeleteBlockDefinitionCommand";
  readonly description: string;
  private removedIndex = -1;

  constructor(readonly definition: BlockDefinition) {
    this.description = `Deletes block ${definition.name}.`;
  }

  get id(): string {
    return `cmd_delete_block_${this.definition.name}`;
  }

  execute(document: CadDocument): CadDocument {
    const blocks = document.blocks ?? [];
    this.removedIndex = blocks.findIndex((block) => block.name === this.definition.name);

    return this.removedIndex === -1 ? document : { ...document, blocks: blocks.filter((block) => block.name !== this.definition.name) };
  }

  undo(document: CadDocument): CadDocument {
    const blocks = document.blocks ?? [];

    if (findBlockDefinition(blocks, this.definition.name) !== undefined) {
      return document;
    }

    const index = this.removedIndex === -1 ? blocks.length : Math.min(this.removedIndex, blocks.length);
    return { ...document, blocks: [...blocks.slice(0, index), this.definition, ...blocks.slice(index)] };
  }
}

// Nomes de blocos que referenciam (direta ou indiretamente) a definição: serve para recusar ciclos e remoções em uso.
export function blockIsReferenced(document: CadDocument, name: string): boolean {
  const usesName = (entities: ReadonlyArray<CadEntity>) => entities.some((entity) => entity.type === "block" && entity.blockName === name);

  return usesName(document.entities) || (document.blocks ?? []).some((block) => block.name !== name && usesName(block.entities));
}

// ------------------------------------------------------------------------------------------------
// Edição de bloco
// ------------------------------------------------------------------------------------------------

/**
 * Documento de trabalho do editor de bloco: o desenho com as entidades trocadas pelas da definição. Assim todas
 * as ferramentas e comandos funcionam dentro do bloco, e camadas, estilos e definições seguem disponíveis.
 */
export function createBlockEditDocument(document: CadDocument, name: string): CadDocument | null {
  const definition = findBlockDefinition(document.blocks, name);
  return definition === undefined ? null : { ...document, entities: definition.entities };
}

// O próprio bloco e todos os que o contêm, direta ou indiretamente: inserir um deles dentro dele criaria um ciclo.
export function blockNamesContaining(blocks: ReadonlyArray<BlockDefinition> | undefined, name: string): ReadonlySet<string> {
  const names = new Set([name]);
  let grew = true;

  while (grew) {
    grew = false;

    for (const block of blocks ?? []) {
      if (!names.has(block.name) && block.entities.some((entity) => entity.type === "block" && names.has(entity.blockName))) {
        names.add(block.name);
        grew = true;
      }
    }
  }

  return names;
}

// Motivo pelo qual o documento de trabalho não pode ser salvo na definição, ou null quando pode.
export function blockRedefinitionProblem(editDocument: CadDocument, name: string): "empty" | "cycle" | "missing" | null {
  if (findBlockDefinition(editDocument.blocks, name) === undefined) {
    return "missing";
  }

  if (editDocument.entities.length === 0) {
    return "empty";
  }

  const others = (editDocument.blocks ?? []).filter((block) => block.name !== name);
  const forbidden = blockNamesContaining(others, name);

  return editDocument.entities.some((entity) => entity.type === "block" && forbidden.has(entity.blockName)) ? "cycle" : null;
}

/**
 * Salva a edição de um bloco: a definição recebe as entidades e o ponto base do documento de trabalho, e as
 * camadas, estilos e demais definições alteradas na edição são mantidas. Todas as inserções passam a mostrar o
 * novo desenho. Uma única operação de histórico.
 */
export class RedefineBlockCommand implements CadCommand {
  readonly type = "RedefineBlockCommand";
  readonly description: string;
  private previous: CadDocument | null = null;

  constructor(readonly blockName: string, readonly editDocument: CadDocument) {
    this.description = `Redefines block ${blockName}.`;
  }

  get id(): string {
    return `cmd_redefine_block_${this.blockName}`;
  }

  execute(document: CadDocument): CadDocument {
    this.previous = document;
    const edit = this.editDocument;
    const layerIds = new Set(edit.layers.map((layer) => layer.id));
    // Camadas apagadas durante a edição: o que estava nelas, no desenho ou em outros blocos, vai para a camada 0.
    const relayer = (entities: ReadonlyArray<CadEntity>): ReadonlyArray<CadEntity> =>
      entities.every((entity) => layerIds.has(entity.layerId || INHERIT_LAYER_ID))
        ? entities
        : entities.map((entity) => (layerIds.has(entity.layerId || INHERIT_LAYER_ID) ? entity : { ...entity, layerId: INHERIT_LAYER_ID }));
    const blocks = (edit.blocks ?? []).map((block) => {
      const entities = relayer(block.name === this.blockName ? edit.entities : block.entities);
      return entities === block.entities ? block : { ...block, entities };
    });

    return { ...edit, entities: relayer(document.entities), blocks };
  }

  undo(document: CadDocument): CadDocument {
    return this.previous ?? document;
  }
}

// Muda o ponto base de uma definição (o BASE do editor de blocos): as inserções ficam no lugar e o desenho se desloca.
export class SetBlockBasePointCommand implements CadCommand {
  readonly type = "SetBlockBasePointCommand";
  readonly description: string;
  private previous: Point2D | null = null;

  constructor(readonly blockName: string, readonly basePoint: Point2D) {
    this.description = `Sets the base point of block ${blockName}.`;
  }

  get id(): string {
    return `cmd_block_base_${this.blockName}`;
  }

  execute(document: CadDocument): CadDocument {
    this.previous = findBlockDefinition(document.blocks, this.blockName)?.basePoint ?? null;
    return this.withBasePoint(document, this.basePoint);
  }

  undo(document: CadDocument): CadDocument {
    return this.previous === null ? document : this.withBasePoint(document, this.previous);
  }

  private withBasePoint(document: CadDocument, basePoint: Point2D): CadDocument {
    return { ...document, blocks: (document.blocks ?? []).map((block) => (block.name === this.blockName ? { ...block, basePoint } : block)) };
  }
}
