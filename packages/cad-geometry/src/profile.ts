import { tinSurfaceBounds, tinTriangle, type TinSurface } from "./tin";
import type { Point2D } from "./types";

/**
 * Perfil do terreno ao longo de um caminho: cruzamento exato de cada trecho com os triângulos da superfície.
 */

export type ProfileSample = Readonly<{ distance: number; z: number }>;

// Cada lista é um trecho contínuo; a superfície pode ter buracos ou terminar antes do fim do caminho.
export type ProfileRuns = ReadonlyArray<ReadonlyArray<ProfileSample>>;

export type ProfileSampler = Readonly<{
  along(points: ReadonlyArray<Point2D>, distances: ReadonlyArray<number>): ProfileRuns;
}>;

export function createProfileSampler(surface: TinSurface): ProfileSampler {
  const bounds = tinSurfaceBounds(surface);

  if (bounds === null) {
    return { along: () => [] };
  }

  const cells = Math.max(1, Math.ceil(Math.sqrt(surface.triangleIds.length / 2)));
  const width = Math.max(bounds.maxX - bounds.minX, 1e-9) / cells;
  const height = Math.max(bounds.maxY - bounds.minY, 1e-9) / cells;
  const grid: number[][] = Array.from({ length: cells * cells }, () => []);
  const column = (x: number): number => Math.min(cells - 1, Math.max(0, Math.floor((x - bounds.minX) / width)));
  const row = (y: number): number => Math.min(cells - 1, Math.max(0, Math.floor((y - bounds.minY) / height)));

  for (const t of surface.triangleIds) {
    const [a, b, c] = tinTriangle(surface.tin, t);

    for (let gx = column(Math.min(a.x, b.x, c.x)); gx <= column(Math.max(a.x, b.x, c.x)); gx++) {
      for (let gy = row(Math.min(a.y, b.y, c.y)); gy <= row(Math.max(a.y, b.y, c.y)); gy++) {
        grid[gy * cells + gx]!.push(t);
      }
    }
  }

  // Triângulos das células por onde o trecho passa (coluna a coluna).
  const candidates = (p: Point2D, q: Point2D): Set<number> => {
    const found = new Set<number>();
    const minX = Math.min(p.x, q.x);
    const maxX = Math.max(p.x, q.x);

    if (maxX < bounds.minX || minX > bounds.maxX) return found;

    for (let gx = column(minX); gx <= column(maxX); gx++) {
      let y0 = p.y;
      let y1 = q.y;

      if (Math.abs(q.x - p.x) > 1e-12) {
        const left = bounds.minX + gx * width;
        const at = (x: number): number => p.y + ((q.y - p.y) * (Math.min(maxX, Math.max(minX, x)) - p.x)) / (q.x - p.x);
        y0 = at(left);
        y1 = at(left + width);
      }

      for (let gy = row(Math.min(y0, y1)); gy <= row(Math.max(y0, y1)); gy++) {
        for (const t of grid[gy * cells + gx]!) found.add(t);
      }
    }

    return found;
  };

  // Intervalos [t0, t1] do trecho cobertos por triângulos, com a cota nas duas pontas.
  const intervals = (p: Point2D, q: Point2D): Array<{ t0: number; t1: number; z0: number; z1: number }> => {
    const result: Array<{ t0: number; t1: number; z0: number; z1: number }> = [];

    for (const id of candidates(p, q)) {
      const [a, b, c] = tinTriangle(surface.tin, id);
      const det = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);

      if (Math.abs(det) < 1e-18) continue;

      const weights = (point: Point2D): [number, number, number] => {
        const l1 = ((b.y - c.y) * (point.x - c.x) + (c.x - b.x) * (point.y - c.y)) / det;
        const l2 = ((c.y - a.y) * (point.x - c.x) + (a.x - c.x) * (point.y - c.y)) / det;

        return [l1, l2, 1 - l1 - l2];
      };
      const start = weights(p);
      const end = weights(q);
      let t0 = 0;
      let t1 = 1;

      for (let k = 0; k < 3 && t0 <= t1; k++) {
        const from = start[k]! + 1e-12;
        const delta = end[k]! - start[k]!;

        if (Math.abs(delta) < 1e-15) {
          if (from < 0) t0 = 2;
        } else if (delta > 0) {
          t0 = Math.max(t0, -from / delta);
        } else {
          t1 = Math.min(t1, -from / delta);
        }
      }

      if (t1 - t0 <= 1e-9) continue;

      const elevation = (t: number): number =>
        a.z * (start[0] + (end[0] - start[0]) * t) + b.z * (start[1] + (end[1] - start[1]) * t) + c.z * (start[2] + (end[2] - start[2]) * t);

      result.push({ t0, t1, z0: elevation(t0), z1: elevation(t1) });
    }

    return result.sort((m, n) => m.t0 - n.t0 || n.t1 - m.t1);
  };

  return {
    along(points, distances) {
      const runs: ProfileSample[][] = [];
      let run: ProfileSample[] = [];

      const push = (distance: number, z: number): void => {
        const last = run[run.length - 1];

        if (last !== undefined && distance - last.distance <= 1e-7 * Math.max(1, Math.abs(distance))) return;
        run.push({ distance, z });
      };
      const close = (): void => {
        if (run.length > 1) runs.push(run);
        run = [];
      };

      for (let i = 0; i + 1 < points.length; i++) {
        const from = distances[i]!;
        const span = distances[i + 1]! - from;

        if (span <= 0) continue;

        let covered = 0;

        for (const interval of intervals(points[i]!, points[i + 1]!)) {
          if (interval.t1 <= covered + 1e-9) continue;

          if (interval.t0 > covered + 1e-6) close();

          const t = Math.max(interval.t0, covered);
          const z = interval.z0 + ((interval.z1 - interval.z0) * (t - interval.t0)) / (interval.t1 - interval.t0);
          const at = from + span * Math.min(1, Math.max(0, t));
          const last = run[run.length - 1];

          if (last !== undefined && at - last.distance > 1e-6 * Math.max(1, span)) close();

          push(at, z);
          push(from + span * Math.min(1, interval.t1), interval.z1);
          covered = interval.t1;
        }

        if (covered < 1 - 1e-6) close();
      }

      close();

      return runs;
    }
  };
}

/** Cota interpolada numa distância do perfil; null fora dos trechos cobertos. */
export function profileElevationAt(runs: ProfileRuns, distance: number): number | null {
  for (const run of runs) {
    const first = run[0]!;
    const last = run[run.length - 1]!;
    const slack = 1e-6 * Math.max(1, Math.abs(distance));

    if (distance < first.distance - slack || distance > last.distance + slack) continue;

    let low = 0;
    let high = run.length - 1;

    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (run[middle]!.distance <= distance) low = middle;
      else high = middle;
    }

    const a = run[low]!;
    const b = run[high]!;
    const ratio = b.distance > a.distance ? Math.min(1, Math.max(0, (distance - a.distance) / (b.distance - a.distance))) : 0;

    return a.z + (b.z - a.z) * ratio;
  }

  return null;
}
