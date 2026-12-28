import {
  arcVisualAngles,
  buildAlignedDimensionGeometry,
  buildAngularDimensionGeometry,
  buildDiameterDimensionGeometry,
  buildLinearDimensionGeometry,
  buildRadiusDimensionGeometry,
  type DimensionArrowType,
  type Point2D
} from "@cad-web/cad-geometry";
import { resolveDimensionStyle, type CadDocument, type DimensionEntity } from "@cad-web/cad-core";

/**
 * Geometria de uma cota reduzida a primitivas neutras, no mundo (mm, Y para baixo), para o exportador DXF.
 * Segue exatamente o desenho do renderer (linhas de extensão, linha de cota ou arco, guia, terminadores e texto),
 * de modo que o bloco anônimo (*D) do DXF tenha a mesma aparência da tela.
 */

export type DimensionPrimitive =
  | Readonly<{ kind: "line"; a: Point2D; b: Point2D }>
  // Arco anti-horário visual (graus), como o ARC do DXF.
  | Readonly<{ kind: "arc"; center: Point2D; radius: number; startDegrees: number; endDegrees: number }>
  | Readonly<{ kind: "polyline"; points: ReadonlyArray<Point2D> }>
  | Readonly<{ kind: "solid"; points: readonly [Point2D, Point2D, Point2D] }>
  | Readonly<{ kind: "dot"; center: Point2D; radius: number }>;

export type DimensionTextPrimitive = Readonly<{ position: Point2D; rotation: number; height: number; content: string }>;

// Pontos de definição que o DIMENSION nativo do DXF exige, por tipo de cota.
export type DimensionDefinition =
  | Readonly<{ type: "linear"; first: Point2D; second: Point2D; lineStart: Point2D; angle: number }>
  | Readonly<{ type: "aligned"; first: Point2D; second: Point2D; lineStart: Point2D }>
  | Readonly<{ type: "radius"; center: Point2D; onCircle: Point2D }>
  | Readonly<{ type: "diameter"; near: Point2D; far: Point2D }>
  | Readonly<{ type: "angular"; vertex: Point2D; first: Point2D; second: Point2D; arcPoint: Point2D }>;

export type DimensionExport = Readonly<{
  primitives: ReadonlyArray<DimensionPrimitive>;
  text: DimensionTextPrimitive;
  textPosition: Point2D;
  definition: DimensionDefinition;
  lineColor?: string;
  textColor?: string;
  arrowType: DimensionArrowType;
  textHeight: number;
}>;

type ResolvedGeometry = {
  extensionLine1?: { start: Point2D; end: Point2D };
  extensionLine2?: { start: Point2D; end: Point2D };
  dimensionLine?: { start: Point2D; end: Point2D };
  leaderLine?: { start: Point2D; end: Point2D };
  arcCenter?: Point2D;
  radius?: number;
  startAngle?: number;
  endAngle?: number;
  arcStart?: Point2D;
  arcEnd?: Point2D;
  textPosition: Point2D;
  textRotation: number;
  formattedText: string;
};

export function buildDimensionExport(document: CadDocument, entity: DimensionEntity): DimensionExport | null {
  const resolved = resolveDimensionStyle(document, entity);
  const style = {
    textHeight: resolved.textHeight ?? 12,
    arrowSize: resolved.arrowSize ?? 6,
    extensionOffset: resolved.extensionOffset ?? 2,
    extensionOvershoot: resolved.extensionOvershoot ?? 3,
    precision: resolved.precision ?? 2,
    unitSuffix: resolved.unitSuffix ?? " mm",
    linearFactor: resolved.linearFactor,
    arrowType: resolved.arrowType ?? "tick"
  } as const;
  const displayUnit = document.displayUnit || document.units;
  const definition = entity.definition as never;
  let geometry: ResolvedGeometry;
  let described: DimensionDefinition;

  switch (entity.dimensionType) {
    case "linear": {
      const built = buildLinearDimensionGeometry(definition, style, document.units, displayUnit);
      geometry = built;
      const def = entity.definition as { firstPoint: Point2D; secondPoint: Point2D };
      const horizontal = Math.abs(built.dimensionLine.end.y - built.dimensionLine.start.y) <= Math.abs(built.dimensionLine.end.x - built.dimensionLine.start.x);
      // O DXF mede o ângulo da linha de cota (0 = horizontal, 90 = vertical) no sentido visual anti-horário.
      described = { type: "linear", first: def.firstPoint, second: def.secondPoint, lineStart: built.dimensionLine.start, angle: horizontal ? 0 : 90 };
      break;
    }
    case "aligned": {
      const built = buildAlignedDimensionGeometry(definition, style, document.units, displayUnit);
      geometry = built;
      const def = entity.definition as { firstPoint: Point2D; secondPoint: Point2D };
      described = { type: "aligned", first: def.firstPoint, second: def.secondPoint, lineStart: built.dimensionLine.start };
      break;
    }
    case "radius": {
      const built = buildRadiusDimensionGeometry(definition, style, document.units, displayUnit);
      geometry = built;
      const def = entity.definition as { center: Point2D };
      described = { type: "radius", center: def.center, onCircle: built.dimensionLine.end };
      break;
    }
    case "diameter": {
      const built = buildDiameterDimensionGeometry(definition, style, document.units, displayUnit);
      geometry = built;
      described = { type: "diameter", near: built.dimensionLine.start, far: built.dimensionLine.end };
      break;
    }
    case "angular": {
      const built = buildAngularDimensionGeometry(definition, style);
      geometry = built;
      const def = entity.definition as { vertex: Point2D; firstPoint: Point2D; secondPoint: Point2D; arcPoint: Point2D };
      described = { type: "angular", vertex: def.vertex, first: def.firstPoint, second: def.secondPoint, arcPoint: def.arcPoint };
      break;
    }
    default:
      return null;
  }

  const primitives: DimensionPrimitive[] = [];
  const pushLine = (segment: { start: Point2D; end: Point2D } | undefined): void => {
    if (segment !== undefined) {
      primitives.push({ kind: "line", a: segment.start, b: segment.end });
    }
  };

  if (geometry.extensionLine1 !== undefined && geometry.extensionLine2 !== undefined) {
    pushLine(geometry.extensionLine1);
    pushLine(geometry.extensionLine2);
  }

  pushLine(geometry.leaderLine);

  let start: Point2D;
  let end: Point2D;

  if (entity.dimensionType === "angular") {
    start = geometry.arcStart!;
    end = geometry.arcEnd!;
    // O arco do mundo cresce no sentido horário visual; o ARC do DXF é anti-horário, então início e fim trocam.
    const visual = arcVisualAngles({ startAngle: geometry.startAngle!, endAngle: geometry.endAngle!, clockwise: true });
    primitives.push({ kind: "arc", center: geometry.arcCenter!, radius: geometry.radius!, startDegrees: visual.start, endDegrees: visual.end });
  } else {
    start = geometry.dimensionLine!.start;
    end = geometry.dimensionLine!.end;
    primitives.push({ kind: "line", a: start, b: end });
  }

  if (style.arrowType === "tick") {
    // Marcas arquitetônicas a 45°, nas duas pontas (o raio só tem a ponta do círculo).
    const half = style.arrowSize * 0.5;
    const tick = (point: Point2D): void => {
      primitives.push({ kind: "line", a: { x: point.x - half, y: point.y + half }, b: { x: point.x + half, y: point.y - half } });
    };

    if (entity.dimensionType !== "radius") {
      tick(start);
    }

    tick(end);
  } else if (style.arrowType !== "none") {
    const terminator = (point: Point2D, opposite: Point2D): void => {
      appendTerminator(primitives, style.arrowType, point, opposite, style.arrowSize);
    };

    if (entity.dimensionType === "radius") {
      terminator(end, start);
    } else {
      terminator(start, end);
      terminator(end, start);
    }
  }

  const text = {
    position: geometry.textPosition,
    rotation: geometry.textRotation,
    height: style.textHeight,
    content: entity.textOverride || geometry.formattedText
  };

  return {
    primitives,
    text,
    textPosition: geometry.textPosition,
    definition: described,
    ...(resolved.lineColor || resolved.color ? { lineColor: (resolved.lineColor || resolved.color) as string } : {}),
    ...(resolved.textColor || resolved.lineColor || resolved.color ? { textColor: (resolved.textColor || resolved.lineColor || resolved.color) as string } : {}),
    arrowType: style.arrowType,
    textHeight: style.textHeight
  };
}

// Seta cheia, seta aberta ou ponto na extremidade point, com o corpo voltado para opposite (mesma regra do renderer).
function appendTerminator(target: DimensionPrimitive[], type: DimensionArrowType, point: Point2D, opposite: Point2D, size: number): void {
  if (type === "dot") {
    target.push({ kind: "dot", center: point, radius: size * 0.25 });
    return;
  }

  const dx = opposite.x - point.x;
  const dy = opposite.y - point.y;
  const length = Math.hypot(dx, dy);

  if (length === 0) {
    return;
  }

  const nx = dx / length;
  const ny = dy / length;
  const width = size * 0.3;
  const left = { x: point.x + nx * size - ny * width, y: point.y + ny * size + nx * width };
  const right = { x: point.x + nx * size + ny * width, y: point.y + ny * size - nx * width };

  if (type === "open") {
    target.push({ kind: "polyline", points: [left, point, right] });
  } else if (type === "arrow") {
    target.push({ kind: "solid", points: [point, left, right] });
  }
}
