import {
  arcSweepAngle,
  ellipseArcPoints,
  findHatchBoundaryAtPoint,
  flattenBezierChain,
  hatchLoopsFromPaths,
  type HatchBoundaryPath,
  type HatchLoop,
  type Point2D
} from "@cad-web/cad-geometry";
import { expandBlockReference } from "./blocks";
import type { CadDocument, CadEntity, EntityId } from "./index";

/**
 * Curvas do desenho como caminhos amostrados para a detecção de contornos da hachura. Entram linhas, arcos,
 * círculos, retângulos, polylines, elipses, splines e a geometria expandida dos blocos; texto, cotas e outras
 * hachuras não delimitam região. Camadas ocultas ficam de fora.
 */

const CIRCLE_SAMPLES = 72;

function sampleArc(center: Point2D, radius: number, start: number, sweep: number): ReadonlyArray<Point2D> {
  const steps = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 36)));
  return Array.from({ length: steps + 1 }, (_unused, index) => {
    const angle = start + (sweep * index) / steps;
    return { x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius };
  });
}

function pathsOfEntity(entity: CadEntity, document: CadDocument, hidden: ReadonlySet<string>): ReadonlyArray<HatchBoundaryPath> {
  if (hidden.has(entity.layerId)) {
    return [];
  }

  switch (entity.type) {
    case "line":
      return [{ points: [entity.start, entity.end], closed: false, line: true }];
    case "circle": {
      const points = Array.from({ length: CIRCLE_SAMPLES }, (_unused, index) => {
        const angle = (index / CIRCLE_SAMPLES) * Math.PI * 2;
        return { x: entity.center.x + Math.cos(angle) * entity.radius, y: entity.center.y + Math.sin(angle) * entity.radius };
      });
      return [{ points, closed: true, arc: { center: entity.center, radius: entity.radius } }];
    }
    case "arc": {
      const sweep = arcSweepAngle(entity.startAngle, entity.endAngle, entity.clockwise);
      const signed = entity.clockwise ? sweep : -sweep;
      return [{ points: sampleArc(entity.center, entity.radius, entity.startAngle, signed), closed: false, arc: { center: entity.center, radius: entity.radius } }];
    }
    case "rectangle": {
      const rotation = entity.rotation ?? 0;
      const cos = Math.cos(rotation);
      const sin = Math.sin(rotation);
      const points = [[0, 0], [entity.width, 0], [entity.width, entity.height], [0, entity.height]].map(([dx, dy]) => ({
        x: entity.x + dx! * cos - dy! * sin,
        y: entity.y + dx! * sin + dy! * cos
      }));
      return [{ points, closed: true }];
    }
    case "polyline":
      return entity.points.length >= 2 ? [{ points: entity.points, closed: entity.closed }] : [];
    case "ellipse": {
      const closed = entity.startAngle === undefined || entity.endAngle === undefined;
      const points = ellipseArcPoints(
        { type: "ellipse", center: entity.center, radiusX: entity.radiusX, radiusY: entity.radiusY, rotation: entity.rotation, startAngle: entity.startAngle, endAngle: entity.endAngle },
        96
      );
      return [{ points: closed ? points.slice(0, -1) : points, closed }];
    }
    case "spline": {
      if (entity.controlPoints.length < 4) {
        return [];
      }

      const points = flattenBezierChain(entity.controlPoints);
      return [{ points: entity.closed ? points.slice(0, -1) : points, closed: entity.closed }];
    }
    case "block":
      return expandBlockReference(document.blocks, entity, document).flatMap((child) => pathsOfEntity(child, document, hidden));
    default:
      return [];
  }
}

export function hatchBoundaryPaths(document: CadDocument, entityIds?: ReadonlyArray<EntityId>): ReadonlyArray<HatchBoundaryPath> {
  const hidden = new Set(document.layers.filter((layer) => !layer.visible).map((layer) => layer.id));
  const wanted = entityIds === undefined ? null : new Set(entityIds);

  return document.entities.flatMap((entity) => (wanted === null || wanted.has(entity.id) ? pathsOfEntity(entity, document, hidden) : []));
}

/** Laços da região fechada que contém o ponto (mais as ilhas), ou null. */
export function detectHatchBoundary(document: CadDocument, point: Point2D): ReadonlyArray<HatchLoop> | null {
  return findHatchBoundaryAtPoint(point, hatchBoundaryPaths(document));
}

/** Laços fechados formados pelas entidades escolhidas; `open` conta as curvas que ficaram sem fechar. */
export function selectedHatchBoundary(document: CadDocument, entityIds: ReadonlyArray<EntityId>): Readonly<{ loops: ReadonlyArray<HatchLoop>; open: number }> {
  return hatchLoopsFromPaths(hatchBoundaryPaths(document, entityIds));
}
