import type { Point2D } from "./types";

/**
 * Recorta um polígono (qualquer, côncavo inclusive) contra o retângulo [minX, maxX] × [minY, maxY] pelo método de
 * Sutherland–Hodgman. O resultado é a região do polígono dentro do retângulo; num polígono côncavo cortado em partes
 * separadas as partes ficam ligadas por arestas sobre a borda do retângulo, que não cobrem área e não mudam o
 * preenchimento. Devolve lista vazia quando nada sobra (menos de três vértices ou área nula).
 */
export function clipPolygonToRect(
  polygon: ReadonlyArray<Point2D>,
  rect: Readonly<{ minX: number; minY: number; maxX: number; maxY: number }>
): ReadonlyArray<Point2D> {
  const edges: ReadonlyArray<Readonly<{ inside: (point: Point2D) => boolean; cross: (a: Point2D, b: Point2D) => Point2D }>> = [
    { inside: (p) => p.x >= rect.minX, cross: (a, b) => atX(a, b, rect.minX) },
    { inside: (p) => p.x <= rect.maxX, cross: (a, b) => atX(a, b, rect.maxX) },
    { inside: (p) => p.y >= rect.minY, cross: (a, b) => atY(a, b, rect.minY) },
    { inside: (p) => p.y <= rect.maxY, cross: (a, b) => atY(a, b, rect.maxY) }
  ];
  let subject: ReadonlyArray<Point2D> = polygon;

  for (const edge of edges) {
    const next: Point2D[] = [];

    for (let index = 0; index < subject.length; index += 1) {
      const current = subject[index]!;
      const previous = subject[(index + subject.length - 1) % subject.length]!;
      const currentInside = edge.inside(current);
      const previousInside = edge.inside(previous);

      if (currentInside) {
        if (!previousInside) {
          next.push(edge.cross(previous, current));
        }

        next.push(current);
      } else if (previousInside) {
        next.push(edge.cross(previous, current));
      }
    }

    subject = next;

    if (subject.length === 0) {
      return [];
    }
  }

  // Remove vértices repetidos em sequência (o recorte cria alguns sobre a borda).
  const cleaned = subject.filter((point, index) => {
    const before = subject[(index + subject.length - 1) % subject.length]!;

    return Math.abs(point.x - before.x) > 1e-12 || Math.abs(point.y - before.y) > 1e-12;
  });

  return cleaned.length >= 3 && Math.abs(signedArea(cleaned)) > 1e-12 ? cleaned : [];
}

function atX(a: Point2D, b: Point2D, x: number): Point2D {
  const t = (x - a.x) / (b.x - a.x);

  return { x, y: a.y + (b.y - a.y) * t };
}

function atY(a: Point2D, b: Point2D, y: number): Point2D {
  const t = (y - a.y) / (b.y - a.y);

  return { x: a.x + (b.x - a.x) * t, y };
}

function signedArea(points: ReadonlyArray<Point2D>): number {
  let sum = 0;

  for (let index = 0; index < points.length; index += 1) {
    const a = points[index]!;
    const b = points[(index + 1) % points.length]!;
    sum += a.x * b.y - b.x * a.y;
  }

  return sum / 2;
}
