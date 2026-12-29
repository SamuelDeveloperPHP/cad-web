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
import { clipEntitiesToPolygon, isUsableClip } from "./blockClip";
import { transformHatchByMatrix } from "./hatchEntity";
import { transformImageByMatrix } from "./images";
import { annotationPrimitives, levelMarkElevation, slopeMarkRise, transformAnnotation, type AnnotationEntity } from "./annotations";
import { resolveDimensionStyle } from "./index";
import type {
  ArcEntity,
  AttributeDefinition,
  AttributeDisplayMode,
  AttributeValue,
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
export const INHERIT_LAYER_ID = "layer_0";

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
    case "point":
      return { ...entity, position: map(entity.position) };
    case "text":
      return transformText(entity, matrix, linear);
    case "hatch":
      return transformHatchByMatrix(entity, matrix);
    case "annotation":
      return transformAnnotationByMatrix(entity, matrix, linear);
    case "image":
      return transformImageByMatrix(entity, matrix);
    case "dimension":
    case "block":
    case "viewport":
      return null;
  }
}

/**
 * A anotação continua sendo anotação numa semelhança, com o valor medido na definição (como as cotas). Girada,
 * uma leitura que depende da vertical do desenho é congelada no valor que tinha. null sob escala X ≠ Y.
 */
function transformAnnotationByMatrix(entity: AnnotationEntity, matrix: Matrix2D, linear: Linear): CadEntity | null {
  if (!isSimilarity(linear)) {
    return null;
  }

  const scale = Math.hypot(linear.a, linear.b);
  const map = (point: Point2D) => transformPoint(point, matrix);
  const moved = transformAnnotation(entity, map, { scale });
  // Sem giro nem inversão da vertical (o espelho de eixo vertical mantém o "para cima").
  const upright = Math.abs(linear.b) <= 1e-9 * scale && Math.abs(linear.c) <= 1e-9 * scale && linear.d > 0;

  if (entity.kind === "level" && moved.kind === "level") {
    if (entity.value.source !== "reference") return moved;

    const reference = entity.value.reference;

    return {
      ...moved,
      value: upright
        ? { source: "reference", reference: { y: moved.position.y + (reference.y - entity.position.y) * scale, elevation: reference.elevation, metersPerUnit: reference.metersPerUnit / scale } }
        : { source: "manual", elevation: levelMarkElevation(entity) }
    };
  }

  if (entity.kind === "slope" && moved.kind === "slope") {
    const rise = entity.value.source === "view" && !upright ? slopeMarkRise(entity) : null;

    return { ...moved, metersPerUnit: entity.metersPerUnit / scale, ...(rise !== null ? { value: { source: "manual", rise } } : {}) };
  }

  return moved;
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

// O que a expansão precisa do documento para desenhar cotas e atributos: estilos, unidades e o modo de
// exibição dos atributos. O próprio CadDocument serve.
export type BlockAnnotationContext = Readonly<Partial<Pick<CadDocument, "dimensionStyles" | "units" | "displayUnit" | "attributeDisplay">>>;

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
    linearFactor: resolved.linearFactor,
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
  return transformedParts(dimensionPrimitives(entity, context), matrix);
}

function transformedParts(parts: ReadonlyArray<CadEntity>, matrix: Matrix2D): ReadonlyArray<CadEntity> {
  return parts.flatMap((part) => {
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
// Atributos
// ------------------------------------------------------------------------------------------------

export type AttributeDefinitionEntity = TextEntity & Readonly<{ attribute: AttributeDefinition }>;

// Atributo de uma inserção: a definição, o que a inserção guarda e o valor em vigor.
export type ReferenceAttribute = Readonly<{
  definition: AttributeDefinitionEntity;
  stored: AttributeValue | undefined;
  value: string;
}>;

export function isAttributeDefinition(entity: CadEntity): entity is AttributeDefinitionEntity {
  return entity.type === "text" && entity.attribute !== undefined;
}

// Definições de atributo na ordem em que são perguntadas (a ordem das entidades).
export function attributeDefinitions(entities: ReadonlyArray<CadEntity>): ReadonlyArray<AttributeDefinitionEntity> {
  return entities.filter(isAttributeDefinition);
}

// Identificador como no AutoCAD: maiúsculas e sem espaços.
export function normalizeAttributeTag(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, "_");
}

export function duplicateAttributeTag(entities: ReadonlyArray<CadEntity>): string | null {
  const seen = new Set<string>();

  for (const { attribute } of attributeDefinitions(entities)) {
    if (seen.has(attribute.tag)) {
      return attribute.tag;
    }
    seen.add(attribute.tag);
  }

  return null;
}

// Valor em vigor: o da inserção ou, sem ele, o padrão. Atributo constante sempre usa o padrão.
export function attributeValueText(definition: AttributeDefinitionEntity, stored: AttributeValue | undefined): string {
  return definition.attribute.constant === true ? definition.attribute.defaultValue : stored?.value ?? definition.attribute.defaultValue;
}

// Visibilidade de um atributo de inserção conforme o ATTDISP.
export function isAttributeShown(definition: AttributeDefinitionEntity, stored: AttributeValue | undefined, display: AttributeDisplayMode | undefined): boolean {
  if (display === "on") return true;
  if (display === "off") return false;
  return !(stored?.invisible ?? definition.attribute.invisible ?? false);
}

/**
 * O texto de um atributo de inserção, ainda em coordenadas da definição: a definição com o valor no lugar do
 * identificador e os ajustes da inserção (posição, altura, rotação, cor e camada).
 */
export function attributeText(definition: AttributeDefinitionEntity, stored: AttributeValue | undefined): TextEntity {
  const { attribute: _attribute, ...base } = definition;

  return {
    ...base,
    content: attributeValueText(definition, stored),
    ...(stored?.position !== undefined ? { position: stored.position } : {}),
    ...(stored?.height !== undefined ? { height: stored.height } : {}),
    ...(stored?.rotation !== undefined ? { rotation: stored.rotation } : {}),
    ...(stored?.horizontalAlign !== undefined ? { horizontalAlign: stored.horizontalAlign } : {}),
    ...(stored?.color !== undefined ? { color: stored.color } : {}),
    ...(stored?.layerId !== undefined ? { layerId: stored.layerId } : {})
  };
}

/**
 * Imagem do texto de um atributo. Em inserções espelhadas o texto continua legível e ocupa a região
 * espelhada (o MIRRTEXT=0 do AutoCAD): troca-se o alinhamento em vez de desenhar as letras ao contrário.
 */
export function transformAttributeText<T extends TextEntity>(text: T, matrix: Matrix2D): T {
  const linear: Linear = { a: matrix.a, b: matrix.b, c: matrix.c, d: matrix.d };
  const transformed = transformText(text, matrix, linear) as T;

  if (determinantOf(linear) >= 0) {
    return transformed;
  }

  const rotation = transformed.rotation ?? 0;
  const cos = Math.cos(rotation);

  if (cos < -1e-9 || (Math.abs(cos) <= 1e-9 && Math.sin(rotation) > 0)) {
    const horizontal = transformed.horizontalAlign ?? "left";
    return {
      ...transformed,
      rotation: Math.atan2(-Math.sin(rotation), -cos),
      horizontalAlign: horizontal === "left" ? "right" : horizontal === "right" ? "left" : "center"
    };
  }

  const vertical = transformed.verticalAlign ?? "baseline";
  return { ...transformed, verticalAlign: vertical === "middle" ? "middle" : vertical === "top" ? "baseline" : "top" };
}

// Atributos de uma inserção, na ordem das definições.
export function referenceAttributes(blocks: ReadonlyArray<BlockDefinition> | undefined, reference: BlockReferenceEntity): ReadonlyArray<ReferenceAttribute> {
  const definition = findBlockDefinition(blocks, reference.blockName);

  return attributeDefinitions(definition?.entities ?? []).map((entity) => {
    const stored = reference.attributes?.[entity.attribute.tag];
    return { definition: entity, stored, value: attributeValueText(entity, stored) };
  });
}

// Valores guardados por uma inserção nova: os informados ou os padrões (constantes não são guardados).
export function createAttributeValues(definition: BlockDefinition | undefined, values: Readonly<Record<string, string>> = {}): BlockReferenceEntity["attributes"] {
  const entries = attributeDefinitions(definition?.entities ?? [])
    .filter(({ attribute }) => attribute.constant !== true)
    .map(({ attribute }) => [attribute.tag, { value: values[attribute.tag] ?? attribute.defaultValue }] as const);

  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

// ATTSYNC: mantém os valores pelos identificadores, descarta os ajustes e acrescenta os atributos novos.
export function syncAttributeValues(definition: BlockDefinition | undefined, current: BlockReferenceEntity["attributes"]): BlockReferenceEntity["attributes"] {
  const values = Object.fromEntries(Object.entries(current ?? {}).flatMap(([tag, entry]) => (entry.value === undefined ? [] : [[tag, entry.value]])));
  return createAttributeValues(definition, values);
}

// Ponto do desenho em coordenadas da definição (para mover o texto de um atributo numa inserção).
export type DrawingAttributeChanges = Readonly<{
  height?: number;
  rotation?: number;
  horizontalAlign?: "left" | "center" | "right";
}>;

/**
 * Aplica ao valor de um atributo mudanças expressas como o usuário as vê no desenho (altura e rotação do
 * texto na inserção, justificação aparente), convertendo-as para as coordenadas da definição, que é onde
 * ficam guardadas e assim acompanham a inserção quando ela é movida, girada ou redimensionada.
 */
export function attributeValueFromDrawing(
  reference: BlockReferenceEntity,
  definition: BlockDefinition,
  attribute: AttributeDefinitionEntity,
  stored: AttributeValue,
  changes: DrawingAttributeChanges
): AttributeValue {
  const tag = attribute.attribute.tag;
  const place = (value: AttributeValue) => attributeInDrawing({ ...reference, attributes: { [tag]: value } }, definition, attribute);
  const { a, b, c, d } = blockReferenceMatrix(reference, definition);
  const determinant = a * d - b * c;
  let value = stored;

  if (changes.rotation !== undefined && determinant !== 0) {
    const cos = Math.cos(changes.rotation);
    const sin = Math.sin(changes.rotation);
    // Direção da linha de base levada de volta ao espaço da definição (inversa da parte linear).
    value = { ...value, rotation: Math.atan2((-b * cos + a * sin) / determinant, (d * cos - c * sin) / determinant) };
  }

  if (changes.horizontalAlign !== undefined) {
    const own = attributeText(attribute, value).horizontalAlign ?? "left";
    const flipped = (place(value).horizontalAlign ?? "left") !== own;
    const wanted = changes.horizontalAlign;
    value = { ...value, horizontalAlign: flipped && wanted !== "center" ? (wanted === "left" ? "right" : "left") : wanted };
  }

  if (changes.height !== undefined && changes.height > 0) {
    const current = attributeText(attribute, value).height;
    value = { ...value, height: (current * changes.height) / place(value).height };
  }

  return value;
}

export function pointInBlockDefinition(reference: BlockReferenceEntity, definition: BlockDefinition, point: Point2D): Point2D {
  const { a, b, c, d, e, f } = blockReferenceMatrix(reference, definition);
  const determinant = a * d - b * c;
  const x = point.x - e;
  const y = point.y - f;

  return { x: (d * x - c * y) / determinant, y: (-b * x + a * y) / determinant };
}

/**
 * O texto de um atributo de uma inserção como aparece no desenho (posição, altura, rotação e camada já
 * resolvidas), sem considerar a visibilidade. Usado por quem grava ou edita cada atributo separadamente.
 */
export function attributeInDrawing(reference: BlockReferenceEntity, definition: BlockDefinition, attribute: AttributeDefinitionEntity): TextEntity {
  const text = attributeText(attribute, reference.attributes?.[attribute.attribute.tag]);
  const layerId = text.layerId === INHERIT_LAYER_ID || text.layerId === "" ? reference.layerId : text.layerId;

  return { ...transformAttributeText(text, blockReferenceMatrix(reference, definition)), layerId };
}

// ------------------------------------------------------------------------------------------------
// Grips e listagem
// ------------------------------------------------------------------------------------------------

export type BlockReferenceGrip = Readonly<{ id: string; point: Point2D }>;

const ATTRIBUTE_GRIP_PREFIX = "att:";

/**
 * Grips de uma inserção: o ponto de inserção e um por atributo visível (arrastar move só aquele texto).
 */
export function blockReferenceGrips(
  blocks: ReadonlyArray<BlockDefinition> | undefined,
  reference: BlockReferenceEntity,
  display?: AttributeDisplayMode
): ReadonlyArray<BlockReferenceGrip> {
  const definition = findBlockDefinition(blocks, reference.blockName);
  const attributes = referenceAttributes(blocks, reference).flatMap(({ definition: attribute, stored, value }) => (
    attribute.attribute.constant !== true && value !== "" && isAttributeShown(attribute, stored, display)
      ? [{ id: `${ATTRIBUTE_GRIP_PREFIX}${attribute.attribute.tag}`, point: attributeInDrawing(reference, definition!, attribute).position }]
      : []
  ));

  return [{ id: "insert", point: reference.position }, ...attributes];
}

// Inserção com o grip levado a point; null quando o grip não existe.
export function updateBlockReferenceByGrip(
  blocks: ReadonlyArray<BlockDefinition> | undefined,
  reference: BlockReferenceEntity,
  gripId: string,
  point: Point2D
): BlockReferenceEntity | null {
  if (gripId === "insert") {
    return { ...reference, position: { x: point.x, y: point.y } };
  }

  const definition = findBlockDefinition(blocks, reference.blockName);
  const tag = gripId.startsWith(ATTRIBUTE_GRIP_PREFIX) ? gripId.slice(ATTRIBUTE_GRIP_PREFIX.length) : null;

  if (definition === undefined || tag === null || !attributeDefinitions(definition.entities).some(({ attribute }) => attribute.tag === tag)) {
    return null;
  }

  const attributes = reference.attributes ?? {};
  return { ...reference, attributes: { ...attributes, [tag]: { ...attributes[tag], position: pointInBlockDefinition(reference, definition, point) } } };
}

export type BlockAttributeRow = Readonly<{
  blockName: string;
  layerId: string;
  // Ponto de inserção no desenho (aninhados incluídos).
  position: Point2D;
  values: Readonly<Record<string, string>>;
}>;

/**
 * Lista as inserções de blocos com atributos, inclusive as que estão dentro de outros blocos, com os valores em
 * vigor (constantes e invisíveis incluídos): base da extração para planilhas.
 */
export function extractBlockAttributes(document: CadDocument): Readonly<{ tags: ReadonlyArray<string>; rows: ReadonlyArray<BlockAttributeRow> }> {
  const tags: string[] = [];
  const rows: BlockAttributeRow[] = [];
  const visit = (reference: BlockReferenceEntity, matrix: Matrix2D, layerId: string, path: ReadonlyArray<string>) => {
    const definition = findBlockDefinition(document.blocks, reference.blockName);

    if (definition === undefined || path.length >= MAX_DEPTH || path.includes(definition.name) || rows.length >= MAX_EXPANDED_ENTITIES) {
      return;
    }

    const attributes = referenceAttributes(document.blocks, reference);

    if (attributes.length > 0) {
      for (const { definition: attribute } of attributes) {
        if (!tags.includes(attribute.attribute.tag)) tags.push(attribute.attribute.tag);
      }
      rows.push({
        blockName: definition.name,
        layerId,
        position: transformPoint(reference.position, matrix),
        values: Object.fromEntries(attributes.map(({ definition: attribute, value }) => [attribute.attribute.tag, value]))
      });
    }

    const inner = multiplyMatrices(matrix, blockReferenceMatrix(reference, definition));

    for (const entity of definition.entities) {
      if (entity.type === "block") {
        visit(entity, inner, entity.layerId === INHERIT_LAYER_ID || entity.layerId === "" ? layerId : entity.layerId, [...path, definition.name]);
      }
    }
  };

  for (const entity of document.entities) {
    if (entity.type === "block") {
      visit(entity, translationMatrix(0, 0), entity.layerId, []);
    }
  }

  return { tags, rows };
}

// Aplica change a cada referência de bloco da lista; devolve a mesma lista quando nada muda.
function mapBlockReferences(entities: ReadonlyArray<CadEntity>, change: (reference: BlockReferenceEntity) => BlockReferenceEntity): ReadonlyArray<CadEntity> {
  let changed = false;
  const result = entities.map((entity) => {
    if (entity.type !== "block") return entity;
    const next = change(entity);
    changed ||= next !== entity;
    return next;
  });

  return changed ? result : entities;
}

// Identificador antigo → novo das definições de atributo que mudaram de nome (mesma entidade).
function renamedAttributes(before: ReadonlyArray<CadEntity>, after: ReadonlyArray<CadEntity>): ReadonlyMap<string, string> {
  const current = new Map(attributeDefinitions(after).map((entity) => [entity.id, entity.attribute.tag]));
  const renames = new Map<string, string>();

  for (const entity of attributeDefinitions(before)) {
    const tag = current.get(entity.id);

    if (tag !== undefined && tag !== entity.attribute.tag) {
      renames.set(entity.attribute.tag, tag);
    }
  }

  return renames;
}

function renameAttributeValues(reference: BlockReferenceEntity, renames: ReadonlyMap<string, string>): BlockReferenceEntity {
  const entries = Object.entries(reference.attributes ?? {});

  if (!entries.some(([tag]) => renames.has(tag))) {
    return reference;
  }

  // Os renomeados entram por último: assim uma troca de nomes entre dois atributos não perde valores.
  const kept = entries.filter(([tag]) => !renames.has(tag));
  const moved = entries.flatMap(([tag, value]) => (renames.has(tag) ? [[renames.get(tag)!, value] as const] : []));
  return { ...reference, attributes: Object.fromEntries([...kept, ...moved]) };
}

function withoutOverrideLayers(reference: BlockReferenceEntity, layerIds: ReadonlySet<string>): BlockReferenceEntity {
  const attributes = Object.fromEntries(Object.entries(reference.attributes ?? {}).map(([tag, value]) => {
    if (value.layerId === undefined || layerIds.has(value.layerId)) return [tag, value];
    const { layerId: _layerId, ...rest } = value;
    return [tag, rest];
  }));

  return { ...reference, attributes };
}

/**
 * ATTSYNC: todas as inserções do bloco voltam à posição, altura e aparência da definição, mantendo os
 * valores. Uma operação de histórico.
 */
export class SyncBlockAttributesCommand implements CadCommand {
  readonly type = "SyncBlockAttributesCommand";
  readonly description: string;
  private previous: CadDocument | null = null;

  constructor(readonly blockName: string) {
    this.description = `Synchronizes the attributes of block ${blockName}.`;
  }

  get id(): string {
    return `cmd_attsync_${this.blockName}`;
  }

  execute(document: CadDocument): CadDocument {
    this.previous = document;
    const definition = findBlockDefinition(document.blocks, this.blockName);

    if (definition === undefined) {
      return document;
    }

    const sync = (entities: ReadonlyArray<CadEntity>) => mapBlockReferences(entities, (reference) => {
      if (reference.blockName !== this.blockName) return reference;
      const { attributes: _attributes, ...rest } = reference;
      const attributes = syncAttributeValues(definition, reference.attributes);
      return attributes === undefined ? rest : { ...rest, attributes };
    });

    return {
      ...document,
      entities: sync(document.entities),
      ...(document.blocks !== undefined
        ? { blocks: document.blocks.map((block) => {
          const entities = sync(block.entities);
          return entities === block.entities ? block : { ...block, entities };
        }) }
        : {})
    };
  }

  undo(document: CadDocument): CadDocument {
    if (this.previous === null) return document;
    return { ...document, entities: this.previous.entities, ...(this.previous.blocks !== undefined ? { blocks: this.previous.blocks } : {}) };
  }
}

// As definições de atributo trocam de lugar entre si segundo orderedTags; as demais entidades não se movem.
function reorderAttributeEntities(entities: ReadonlyArray<CadEntity>, orderedTags: ReadonlyArray<string>): ReadonlyArray<CadEntity> {
  const definitions = attributeDefinitions(entities);
  const rank = (entity: AttributeDefinitionEntity) => {
    const index = orderedTags.indexOf(entity.attribute.tag);
    return index === -1 ? orderedTags.length : index;
  };
  const ordered = [...definitions].sort((first, second) => rank(first) - rank(second));
  let next = 0;

  return entities.map((entity) => (isAttributeDefinition(entity) ? ordered[next++]! : entity));
}

/**
 * Muda a ordem em que os atributos são perguntados e listados (o BATTMAN/BATTORDER do AutoCAD). blockName
 * null ordena as entidades do próprio documento (editor de blocos).
 */
export class ReorderBlockAttributesCommand implements CadCommand {
  readonly type = "ReorderBlockAttributesCommand";
  readonly description = "Reorders block attributes.";
  private previous: CadDocument | null = null;

  constructor(readonly blockName: string | null, readonly orderedTags: ReadonlyArray<string>) {}

  get id(): string {
    return `cmd_attorder_${this.blockName ?? "editor"}`;
  }

  execute(document: CadDocument): CadDocument {
    this.previous = document;

    if (this.blockName === null) {
      return { ...document, entities: reorderAttributeEntities(document.entities, this.orderedTags) };
    }

    return {
      ...document,
      blocks: (document.blocks ?? []).map((block) => (
        block.name === this.blockName ? { ...block, entities: reorderAttributeEntities(block.entities, this.orderedTags) } : block
      ))
    };
  }

  undo(document: CadDocument): CadDocument {
    if (this.previous === null) return document;
    return this.blockName === null
      ? { ...document, entities: this.previous.entities }
      : { ...document, ...(this.previous.blocks !== undefined ? { blocks: this.previous.blocks } : {}) };
  }
}

// ATTDISP: muda a exibição dos atributos do desenho (uma operação de histórico, como no AutoCAD).
export class SetAttributeDisplayCommand implements CadCommand {
  readonly type = "SetAttributeDisplayCommand";
  readonly description: string;
  private previous: AttributeDisplayMode = "normal";

  constructor(readonly mode: AttributeDisplayMode) {
    this.description = `Sets the attribute display to ${mode}.`;
  }

  get id(): string {
    return `cmd_attdisp_${this.mode}`;
  }

  execute(document: CadDocument): CadDocument {
    this.previous = document.attributeDisplay ?? "normal";
    return withAttributeDisplay(document, this.mode);
  }

  undo(document: CadDocument): CadDocument {
    return withAttributeDisplay(document, this.previous);
  }
}

// "normal" não é gravado: documentos sem o campo continuam iguais.
function withAttributeDisplay(document: CadDocument, mode: AttributeDisplayMode): CadDocument {
  const { attributeDisplay: _attributeDisplay, ...rest } = document;
  return mode === "normal" ? rest : { ...rest, attributeDisplay: mode };
}

// ------------------------------------------------------------------------------------------------
// Expansão
// ------------------------------------------------------------------------------------------------

type ExpansionCacheEntry = Readonly<{
  blocks: ReadonlyArray<BlockDefinition> | undefined;
  dimensionStyles: BlockAnnotationContext["dimensionStyles"];
  units: BlockAnnotationContext["units"];
  displayUnit: BlockAnnotationContext["displayUnit"];
  attributeDisplay: BlockAnnotationContext["attributeDisplay"];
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
    && cached.attributeDisplay === context?.attributeDisplay
  ) {
    return cached.entities;
  }

  const budget = { remaining: MAX_EXPANDED_ENTITIES };
  const matrix = blockReferenceMatrix(reference, definition);
  let entities: CadEntity[] = [];
  expandInto(blocks, definition, context, matrix, reference.attributes, reference.id, reference.layerId, 0, [reference.blockName], budget, entities);

  // Recorte da inserção (XCLIP): o polígono está nas coordenadas da definição e vai para o desenho com a mesma matriz.
  if (isUsableClip(reference.clip) && reference.clipOff !== true) {
    entities = clipEntitiesToPolygon(entities, reference.clip.map((point) => transformPoint(point, matrix)));
  }

  expansionCache.set(reference, { blocks, dimensionStyles: context?.dimensionStyles, units: context?.units, displayUnit: context?.displayUnit, attributeDisplay: context?.attributeDisplay, entities });
  return entities;
}

function expandInto(
  blocks: ReadonlyArray<BlockDefinition> | undefined,
  definition: BlockDefinition,
  context: BlockAnnotationContext | undefined,
  matrix: Matrix2D,
  attributes: BlockReferenceEntity["attributes"],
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

      const nestedMatrix = multiplyMatrices(matrix, blockReferenceMatrix(entity, nested));

      // O recorte (XCLIP) de uma inserção aninhada vale só para o que ela mesma traz.
      if (isUsableClip(entity.clip) && entity.clipOff !== true) {
        const inner: CadEntity[] = [];
        expandInto(blocks, nested, context, nestedMatrix, entity.attributes, `${idPrefix}~${entity.id}`, inheritedLayer, depth + 1, [...path, entity.blockName], budget, inner);
        out.push(...clipEntitiesToPolygon(inner, entity.clip.map((point) => transformPoint(point, nestedMatrix))));
        continue;
      }

      expandInto(blocks, nested, context, nestedMatrix, entity.attributes, `${idPrefix}~${entity.id}`, inheritedLayer, depth + 1, [...path, entity.blockName], budget, out);
      continue;
    }

    if (isAttributeDefinition(entity)) {
      const value = attributes?.[entity.attribute.tag];

      if (!isAttributeShown(entity, value, context?.attributeDisplay)) {
        continue;
      }

      const text = attributeText(entity, value);

      if (text.content === "") {
        continue;
      }

      const textLayer = text.layerId === INHERIT_LAYER_ID || text.layerId === "" ? layerId : text.layerId;
      out.push({ ...transformAttributeText(text, matrix), id: `${idPrefix}~${entity.id}`, layerId: textLayer });
      budget.remaining -= 1;
      continue;
    }

    if (entity.type === "dimension" || entity.type === "annotation") {
      const parts = entity.type === "dimension" ? transformedDimensionParts(entity, matrix, context) : transformedParts(annotationPrimitives(entity, { ...context, blocks }), matrix);

      parts.forEach((part, index) => {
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
  context?: BlockAnnotationContext,
  attributeMode: "definition" | "value" = "definition"
): ReadonlyArray<CadEntity> {
  const definition = findBlockDefinition(blocks, reference.blockName);

  if (definition === undefined) {
    return [];
  }

  // Inserção recortada: o Explode devolve só o que o recorte deixa aparecer (já expandido, sem aninhados).
  if (isUsableClip(reference.clip) && reference.clipOff !== true) {
    return expandBlockReference(blocks, reference, context).map((entity, index) => ({ ...entity, id: makeId(entity, index) }));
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
      const nestedMatrix = multiplyMatrices(matrix, blockReferenceMatrix(entity, nested));
      expandInto(blocks, nested, context, nestedMatrix, entity.attributes, id, layerId, 1, [reference.blockName, entity.blockName], { remaining: MAX_EXPANDED_ENTITIES }, expanded);
      results.push(...(isUsableClip(entity.clip) && entity.clipOff !== true ? clipEntitiesToPolygon(expanded, entity.clip.map((point) => transformPoint(point, nestedMatrix))) : expanded));
      return;
    }

    if (isAttributeDefinition(entity)) {
      // Explode devolve a definição (o identificador), como no AutoCAD; o Burst deixa o valor como texto.
      if (attributeMode === "definition") {
        results.push({ ...transformAttributeText(entity, matrix), id, layerId });
        return;
      }

      const value = reference.attributes?.[entity.attribute.tag];
      const text = attributeText(entity, value);

      if (isAttributeShown(entity, value, "normal") && text.content !== "") {
        const textLayer = text.layerId === INHERIT_LAYER_ID || text.layerId === "" ? reference.layerId : text.layerId;
        results.push({ ...transformAttributeText(text, matrix), id, layerId: textLayer });
      }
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
    } else if (entity.type === "annotation") {
      transformedParts(annotationPrimitives(entity), matrix).forEach((part, partIndex) => {
        results.push({ ...part, id: `${id}_${partIndex}`, layerId } as CadEntity);
      });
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

/**
 * Acrescenta definições de bloco ao desenho (importação de biblioteca, DXF de outro desenho) em uma única operação
 * de histórico. Nomes que já existem ficam como estão; o undo remove só o que este comando acrescentou.
 */
export class AddBlockDefinitionsCommand implements CadCommand {
  readonly type = "AddBlockDefinitionsCommand";
  readonly description: string;
  // Nomes realmente acrescentados no execute (o undo remove só esses).
  private added: ReadonlyArray<string> = [];

  constructor(readonly definitions: ReadonlyArray<BlockDefinition>) {
    this.description = `Adds block definitions: ${definitions.map((definition) => definition.name).join(", ")}.`;
  }

  get id(): string {
    return `cmd_add_blocks_${this.definitions.map((definition) => definition.name).join("_")}`;
  }

  execute(document: CadDocument): CadDocument {
    const blocks = document.blocks ?? [];
    const known = new Set(blocks.map((block) => block.name));
    const fresh = this.definitions.filter((definition) => {
      if (known.has(definition.name)) {
        return false;
      }

      known.add(definition.name);
      return true;
    });

    this.added = fresh.map((definition) => definition.name);
    return fresh.length === 0 ? document : { ...document, blocks: [...blocks, ...fresh] };
  }

  undo(document: CadDocument): CadDocument {
    if (this.added.length === 0) {
      return document;
    }

    const added = new Set(this.added);
    const blocks = (document.blocks ?? []).filter((block) => !added.has(block.name));
    return { ...document, blocks };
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
export function blockRedefinitionProblem(editDocument: CadDocument, name: string): "empty" | "cycle" | "missing" | "duplicate-tag" | null {
  if (findBlockDefinition(editDocument.blocks, name) === undefined) {
    return "missing";
  }

  if (editDocument.entities.length === 0) {
    return "empty";
  }

  if (duplicateAttributeTag(editDocument.entities) !== null) {
    return "duplicate-tag";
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
    // Identificadores trocados na edição (mesma definição de atributo, outro nome): os valores acompanham.
    const renames = renamedAttributes(findBlockDefinition(document.blocks, this.blockName)?.entities ?? [], edit.entities);
    const refresh = (entities: ReadonlyArray<CadEntity>) => mapBlockReferences(relayer(entities), (reference) => {
      let next = reference.blockName === this.blockName ? renameAttributeValues(reference, renames) : reference;

      for (const value of Object.values(next.attributes ?? {})) {
        if (value.layerId !== undefined && !layerIds.has(value.layerId)) {
          next = withoutOverrideLayers(next, layerIds);
          break;
        }
      }

      return next;
    });
    const blocks = (edit.blocks ?? []).map((block) => {
      const entities = refresh(block.name === this.blockName ? edit.entities : block.entities);
      return entities === block.entities ? block : { ...block, entities };
    });

    return { ...edit, entities: refresh(document.entities), blocks };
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
