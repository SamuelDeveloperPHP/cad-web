import { polygonSignedArea } from "./hatch";
import type { Point2D } from "./index";

const EPSILON = 1e-9;

function orientation(a: Point2D, b: Point2D, c: Point2D): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function segmentsCross(a: Point2D, b: Point2D, c: Point2D, d: Point2D): boolean {
  const o1 = orientation(a, b, c);
  const o2 = orientation(a, b, d);
  const o3 = orientation(c, d, a);
  const o4 = orientation(c, d, b);
  return ((o1 > EPSILON && o2 < -EPSILON) || (o1 < -EPSILON && o2 > EPSILON)) && ((o3 > EPSILON && o4 < -EPSILON) || (o3 < -EPSILON && o4 > EPSILON));
}

/**
 * Contorno válido (para janelas e recortes): três ou mais vértices finitos, caixa de pelo menos `minExtent` nos dois eixos, área não nula e
 * nenhuma aresta cruzando outra que não seja vizinha dela.
 */
export function isValidOutline(points: ReadonlyArray<Point2D>, minExtent = 0): boolean {
  if (points.length < 3 || points.some((point) => !Number.isFinite(point.x) || !Number.isFinite(point.y))) {
    return false;
  }

  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);

  if (Math.max(...xs) - Math.min(...xs) < minExtent || Math.max(...ys) - Math.min(...ys) < minExtent) {
    return false;
  }

  if (Math.abs(polygonSignedArea(points)) < Math.max(minExtent * 1e-3, EPSILON)) {
    return false;
  }

  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      if (j === i + 1 || (i === 0 && j === points.length - 1)) continue;

      if (segmentsCross(points[i]!, points[(i + 1) % points.length]!, points[j]!, points[(j + 1) % points.length]!)) {
        return false;
      }
    }
  }

  return true;
}
