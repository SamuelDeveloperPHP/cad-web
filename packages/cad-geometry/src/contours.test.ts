import { describe, expect, it } from "vitest";
import { contourLevels, generateContours, planContourLabels, polylineLength, simplifyContour, uprightAngle, type ContourLine } from "./contours";
import { buildTin, filterTin, type SurveyVertex } from "./tin";

// Cone: z = 100 − distância ao centro (50,50); as curvas de nível são circunferências.
function cone(): SurveyVertex[] {
  const vertices: SurveyVertex[] = [];

  for (let i = 0; i <= 40; i++) {
    for (let j = 0; j <= 40; j++) {
      const x = i * 2.5;
      const y = j * 2.5;
      vertices.push({ x, y, z: 100 - Math.hypot(x - 50, y - 50) });
    }
  }

  return vertices;
}

describe("contourLevels", () => {
  it("lista as cotas múltiplas da equidistância dentro da faixa", () => {
    expect(contourLevels(101.2, 104.9, { interval: 1 })).toEqual([102, 103, 104]);
    expect(contourLevels(0, 1, { interval: 0.25 })).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(contourLevels(0, 10, { interval: 5, base: 2 })).toEqual([2, 7]);
  });

  it("limita pela faixa pedida e recusa equidistância inválida", () => {
    expect(contourLevels(0, 10, { interval: 1, minElevation: 4, maxElevation: 6 })).toEqual([4, 5, 6]);
    expect(contourLevels(0, 10, { interval: 0 })).toEqual([]);
    expect(contourLevels(0, 1e9, { interval: 1e-3 })).toEqual([]);
  });
});

describe("generateContours", () => {
  it("gera circunferências fechadas na cota certa para um cone", () => {
    const surface = filterTin(buildTin(cone()));
    const lines = generateContours(surface, { interval: 10 });
    // Raio r = 100 − z; níveis 50, 60, 70, 80, 90 (r = 50 toca a borda, abertas/fechadas dependem da malha).
    const inner = lines.filter((line) => line.elevation >= 60 && line.elevation <= 90);

    expect(inner.length).toBe(4);

    for (const line of inner) {
      expect(line.closed).toBe(true);

      for (const point of line.points) {
        expect(Math.hypot(point.x - 50, point.y - 50)).toBeCloseTo(100 - line.elevation, 0);
      }

      // O perímetro aproxima 2πr.
      expect(polylineLength(line.points, true)).toBeCloseTo(2 * Math.PI * (100 - line.elevation), -1);
    }
  });

  it("interpola linearmente: pontos de cada curva ficam na cota pedida ao longo das arestas", () => {
    // Plano inclinado z = x / 10: a curva z = 5 é a reta x = 50.
    const vertices: SurveyVertex[] = [];

    for (let i = 0; i <= 10; i++) {
      for (let j = 0; j <= 10; j++) {
        vertices.push({ x: i * 10, y: j * 10, z: (i * 10) / 10 });
      }
    }

    const lines = generateContours(filterTin(buildTin(vertices)), { interval: 1 });
    const line = lines.find((candidate) => candidate.elevation === 5)!;

    expect(line.closed).toBe(false);
    expect(line.points.length).toBeGreaterThanOrEqual(2);

    for (const point of line.points) {
      expect(point.x).toBeCloseTo(50, 9);
    }

    const ys = line.points.map((p) => p.y).sort((a, b) => a - b);

    expect(ys[0]).toBeCloseTo(0, 9);
    expect(ys[ys.length - 1]).toBeCloseTo(100, 9);
  });

  it("não quebra quando vértices caem exatamente na cota", () => {
    const vertices: SurveyVertex[] = [];

    for (let i = 0; i <= 4; i++) {
      for (let j = 0; j <= 4; j++) {
        vertices.push({ x: i, y: j, z: i });
      }
    }

    const lines = generateContours(filterTin(buildTin(vertices)), { interval: 1 });

    // Cotas 1, 2, 3 (as bordas 0 e 4 coincidem com vértices e ficam em um lado só).
    expect(lines.filter((line) => line.elevation === 2).length).toBe(1);
    expect(lines.find((line) => line.elevation === 2)!.points.every((p) => Math.abs(p.x - 2) < 1e-9)).toBe(true);
  });

  it("devolve vazio sem triângulos", () => {
    expect(generateContours(filterTin(buildTin([])), { interval: 1 })).toEqual([]);
  });
});

describe("simplifyContour", () => {
  it("remove pontos colineares e mantém os extremos", () => {
    const points = Array.from({ length: 11 }, (_, index) => ({ x: index, y: 0 }));

    expect(simplifyContour(points, false, 0.01)).toEqual([{ x: 0, y: 0 }, { x: 10, y: 0 }]);
  });

  it("mantém a forma de um laço dentro da tolerância", () => {
    const circle = Array.from({ length: 200 }, (_, index) => ({ x: 50 * Math.cos((index / 200) * 2 * Math.PI), y: 50 * Math.sin((index / 200) * 2 * Math.PI) }));
    const simple = simplifyContour(circle, true, 0.2);

    expect(simple.length).toBeLessThan(circle.length);
    expect(simple.length).toBeGreaterThan(12);
  });
});

describe("planContourLabels", () => {
  const straight: ContourLine = { elevation: 10, closed: false, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] };

  it("coloca rótulos espaçados e abre o vão na linha", () => {
    const plan = planContourLabels(straight, { spacing: 40, gap: 8 });

    expect(plan.labels.map((label) => label.position.x)).toEqual([20, 60]);
    expect(plan.pieces.length).toBe(plan.labels.length + 1);
    // Os vãos somam 8 por rótulo: o comprimento dos pedaços é o total menos os vãos.
    const kept = plan.pieces.reduce((sum, piece) => sum + polylineLength(piece.points, false), 0);

    expect(kept).toBeCloseTo(100 - 8 * plan.labels.length, 9);
  });

  it("deixa curvas curtas sem rótulo e inteiras", () => {
    const plan = planContourLabels({ elevation: 1, closed: false, points: [{ x: 0, y: 0 }, { x: 5, y: 0 }] }, { spacing: 40, gap: 8 });

    expect(plan.labels).toEqual([]);
    expect(plan.pieces).toEqual([{ points: [{ x: 0, y: 0 }, { x: 5, y: 0 }], closed: false }]);
  });

  it("não rotula trechos muito curvos", () => {
    const tight: ContourLine = { elevation: 1, closed: true, points: Array.from({ length: 24 }, (_, i) => ({ x: 2 * Math.cos((i / 24) * 2 * Math.PI), y: 2 * Math.sin((i / 24) * 2 * Math.PI) })) };
    const plan = planContourLabels(tight, { spacing: 6, gap: 6 });

    expect(plan.labels).toEqual([]);
  });

  it("num laço grande abre os vãos e junta o resto num pedaço contínuo", () => {
    const circle: ContourLine = { elevation: 1, closed: true, points: Array.from({ length: 360 }, (_, i) => ({ x: 100 * Math.cos((i / 360) * 2 * Math.PI), y: 100 * Math.sin((i / 360) * 2 * Math.PI) })) };
    const plan = planContourLabels(circle, { spacing: 300, gap: 10 });

    expect(plan.labels.length).toBe(2);
    expect(plan.pieces.length).toBe(2);
    expect(plan.pieces.every((piece) => !piece.closed)).toBe(true);
  });

  it("gira o texto para ficar de pé", () => {
    expect(uprightAngle(Math.PI)).toBeCloseTo(0, 9);
    expect(uprightAngle(Math.PI * 0.75)).toBeCloseTo(-Math.PI / 4, 9);
    expect(uprightAngle(-Math.PI * 0.75)).toBeCloseTo(Math.PI / 4, 9);
    expect(uprightAngle(0.3)).toBeCloseTo(0.3, 9);
  });
});
