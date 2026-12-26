import {
  findHatchPattern,
  flattenHatchLoop,
  hatchLoopBoundingBox,
  hatchLoopDepths,
  hatchParticipatingLoops,
  hatchPatternSegments,
  pointInHatch,
  polygonSignedArea,
  type BoundingBox,
  type HatchFamily,
  type HatchLoop,
  type HatchPatternFill,
  type Matrix2D,
  type Point2D
} from "@cad-web/cad-geometry";
import { transformPoint } from "@cad-web/cad-geometry";
import { boundingBoxContainsPoint } from "@cad-web/cad-geometry";
import type { HatchEntity } from "./index";

/**
 * Operações da entidade hachura: os contornos andam com a matriz e o padrão fica ancorado na origem do desenho,
 * como no AutoCAD (mover não desloca o padrão; girar soma o ângulo; escalar multiplica a escala do padrão; espelhar
 * mantém a direção do padrão, como MIRRHATCH = 0).
 */

const EPSILON = 1e-9;

function mapLoops(loops: ReadonlyArray<HatchLoop>, map: (point: Point2D) => Point2D, mirrored: boolean): ReadonlyArray<HatchLoop> {
  return loops.map((loop) => ({
    points: loop.points.map(map),
    ...(loop.bulges !== undefined && loop.bulges.some((bulge) => bulge !== 0)
      ? { bulges: loop.bulges.map((bulge) => (mirrored ? -bulge : bulge)) }
      : {})
  }));
}

export function moveHatch(entity: HatchEntity, displacement: Point2D): HatchEntity {
  return { ...entity, loops: mapLoops(entity.loops, (point) => ({ x: point.x + displacement.x, y: point.y + displacement.y }), false) };
}

export function rotateHatch(entity: HatchEntity, matrix: Matrix2D, angleRadians: number): HatchEntity {
  const degrees = (-angleRadians * 180) / Math.PI;

  return {
    ...entity,
    loops: mapLoops(entity.loops, (point) => transformPoint(point, matrix), false),
    ...(entity.pattern !== undefined ? { pattern: { ...entity.pattern, angle: normalizeDegrees(entity.pattern.angle + degrees) } } : {})
  };
}

export function scaleHatch(entity: HatchEntity, matrix: Matrix2D, factor: number): HatchEntity {
  return {
    ...entity,
    loops: mapLoops(entity.loops, (point) => transformPoint(point, matrix), false),
    ...(entity.pattern !== undefined ? { pattern: { ...entity.pattern, scale: entity.pattern.scale * factor } } : {})
  };
}

export function mirrorHatch(entity: HatchEntity, matrix: Matrix2D): HatchEntity {
  return { ...entity, loops: mapLoops(entity.loops, (point) => transformPoint(point, matrix), true) };
}

/**
 * Imagem da hachura por uma matriz qualquer (blocos). Em semelhanças os arcos continuam arcos e o padrão acompanha
 * giro e escala; sob escala não uniforme ou cisalhamento os arcos viram trechos retos.
 */
export function transformHatchByMatrix(entity: HatchEntity, matrix: Matrix2D): HatchEntity {
  const first = Math.hypot(matrix.a, matrix.b);
  const second = Math.hypot(matrix.c, matrix.d);
  const scale = Math.max(first, second, EPSILON);
  const similar = Math.abs(matrix.a * matrix.c + matrix.b * matrix.d) <= 1e-9 * scale * scale && Math.abs(first - second) <= 1e-9 * scale;
  const determinant = matrix.a * matrix.d - matrix.b * matrix.c;
  const map = (point: Point2D) => transformPoint(point, matrix);

  if (!similar) {
    const loops = entity.loops.map((loop) => ({ points: flattenHatchLoop(loop).map(map) }));
    return { ...entity, loops };
  }

  const turn = Math.atan2(matrix.b, matrix.a);
  const mirrored = determinant < 0;
  const degrees = (-(mirrored ? -turn : turn) * 180) / Math.PI;

  return {
    ...entity,
    loops: mapLoops(entity.loops, map, mirrored),
    ...(entity.pattern !== undefined ? { pattern: { ...entity.pattern, angle: normalizeDegrees(entity.pattern.angle + degrees), scale: entity.pattern.scale * first } } : {})
  };
}

export function hatchBoundingBox(entity: HatchEntity): BoundingBox {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const loop of entity.loops) {
    if (loop.points.length < 2) {
      continue;
    }

    const box = hatchLoopBoundingBox(loop);
    minX = Math.min(minX, box.minX);
    minY = Math.min(minY, box.minY);
    maxX = Math.max(maxX, box.maxX);
    maxY = Math.max(maxY, box.maxY);
  }

  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : { minX: 0, minY: 0, maxX: 0, maxY: 0 };
}

function normalizeDegrees(degrees: number): number {
  const wrapped = ((degrees % 360) + 360) % 360;
  return Math.abs(wrapped - 360) < 1e-9 ? 0 : wrapped;
}

export function stretchHatch(entity: HatchEntity, window: BoundingBox, move: (point: Point2D) => Point2D): HatchEntity {
  let changed = false;
  const loops = entity.loops.map((loop) => {
    const points = loop.points.map((point) => {
      if (boundingBoxContainsPoint(window, point)) {
        changed = true;
        return move(point);
      }

      return point;
    });

    return { ...loop, points };
  });

  return changed ? { ...entity, loops } : entity;
}

/** Famílias de linhas do padrão: as gravadas na entidade ou, na falta delas, as da biblioteca (vazio se desconhecido). */
export function hatchFamilies(entity: HatchEntity): ReadonlyArray<HatchFamily> {
  const pattern = entity.pattern;

  if (entity.fill !== "pattern" || pattern === undefined) {
    return [];
  }

  return pattern.families ?? findHatchPattern(pattern.name)?.families ?? [];
}

/** Índices dos laços cujas bordas delimitam a região preenchida (respeita o estilo de ilhas). */
export function hatchFillLoopIndexes(entity: HatchEntity): ReadonlyArray<number> {
  const depths = hatchLoopDepths(entity.loops.map((loop) => flattenHatchLoop(loop)));
  return hatchParticipatingLoops(depths, entity.islands ?? "normal");
}

/**
 * Área preenchida: cada laço que participa soma (profundidade par) ou desconta (ímpar) a sua área, de modo que as
 * ilhas furam a região. O arco do contorno entra pela aproximação em segmentos (erro desprezível).
 */
export function hatchArea(entity: HatchEntity): number {
  const polygons = entity.loops.map((loop) => flattenHatchLoop(loop));
  const depths = hatchLoopDepths(polygons);
  const style = entity.islands ?? "normal";
  let area = 0;

  for (const index of hatchParticipatingLoops(depths, style)) {
    const size = Math.abs(polygonSignedArea(polygons[index]!));
    area += style === "ignore" || depths[index]! % 2 === 0 ? size : -size;
  }

  return area;
}

/**
 * Um ponto dentro da região preenchida (o "ponto interno" que o DXF guarda como semente). Varre linhas horizontais
 * pela caixa da hachura e devolve o meio do primeiro trecho que está de fato dentro; null se a região for vazia.
 */
export function hatchSeedPoint(entity: HatchEntity): Point2D | null {
  const polygons = entity.loops.map((loop) => flattenHatchLoop(loop));
  const style = entity.islands ?? "normal";
  const bounds = hatchBoundingBox(entity);

  if (bounds === null) {
    return null;
  }

  for (const fraction of [0.5, 0.37, 0.63, 0.25, 0.75, 0.13, 0.87, 0.07, 0.93]) {
    const y = bounds.minY + (bounds.maxY - bounds.minY) * fraction;
    const xs: number[] = [];

    for (const polygon of polygons) {
      for (let index = 0; index < polygon.length; index += 1) {
        const a = polygon[index]!;
        const b = polygon[(index + 1) % polygon.length]!;

        if (a.y > y !== b.y > y) {
          xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
        }
      }
    }

    xs.sort((left, right) => left - right);

    for (let index = 0; index + 1 < xs.length; index += 1) {
      const point = { x: (xs[index]! + xs[index + 1]!) / 2, y };

      if (xs[index + 1]! - xs[index]! > 1e-9 && pointInHatch(point, entity.loops, style)) {
        return point;
      }
    }
  }

  return null;
}

const fillCache = new WeakMap<HatchEntity, HatchPatternFill>();

/**
 * Linhas do padrão da hachura em coordenadas do documento. O resultado é calculado uma vez por objeto (as entidades
 * são imutáveis) e reaproveitado pela tela, pelo SVG e pelo DXF.
 */
export function hatchPatternFill(entity: HatchEntity): HatchPatternFill {
  const cached = fillCache.get(entity);

  if (cached !== undefined) {
    return cached;
  }

  const families = hatchFamilies(entity);
  const pattern = entity.pattern;
  const result: HatchPatternFill = families.length === 0 || pattern === undefined
    ? { segments: [], truncated: false }
    : hatchPatternSegments(entity.loops, { families, scale: pattern.scale, angle: pattern.angle, style: entity.islands ?? "normal" });

  fillCache.set(entity, result);
  return result;
}
