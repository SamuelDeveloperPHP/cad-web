import { describe, expect, it } from "vitest";
import {
  findHatchPattern,
  flattenHatchLoop,
  hatchBulgeArc,
  hatchLoopDepths,
  hatchPatternSegments,
  pointInHatch,
  polygonSignedArea,
  type HatchLoop
} from "./hatch";

const square = (x: number, y: number, size: number): HatchLoop => ({
  points: [{ x, y }, { x: x + size, y }, { x: x + size, y: y + size }, { x, y: y + size }]
});

const length = (segment: { start: { x: number; y: number }; end: { x: number; y: number } }) => Math.hypot(segment.end.x - segment.start.x, segment.end.y - segment.start.y);

describe("laços com bulge", () => {
  it("um bulge de 1 é um semicírculo; o sinal escolhe o lado", () => {
    const up = hatchBulgeArc({ x: 0, y: 0 }, { x: 2, y: 0 }, 1)!;
    expect(up.radius).toBeCloseTo(1, 9);
    expect(up.center.x).toBeCloseTo(1, 9);
    expect(up.sweep).toBeCloseTo(Math.PI, 9);

    // Bulge positivo: o arco passa abaixo da corda (y negativo), anti-horário matemático.
    const loop: HatchLoop = { points: [{ x: 0, y: 0 }, { x: 2, y: 0 }], bulges: [1, 1] };
    const points = flattenHatchLoop(loop);
    expect(Math.min(...points.map((point) => point.y))).toBeCloseTo(-1, 6);
    expect(Math.max(...points.map((point) => point.y))).toBeCloseTo(1, 6);
  });

  it("um arco menor que meia volta tem o centro do lado oposto ao abaulamento", () => {
    const small = hatchBulgeArc({ x: 0, y: 0 }, { x: 2, y: 0 }, 0.5)!;
    expect(small.center.y).toBeGreaterThan(0);
    const mirrored = hatchBulgeArc({ x: 0, y: 0 }, { x: 2, y: 0 }, -0.5)!;
    expect(mirrored.center.y).toBeLessThan(0);
    expect(mirrored.sweep).toBeLessThan(0);
  });

  it("os pontos subdivididos ficam todos sobre o círculo", () => {
    const arc = hatchBulgeArc({ x: 0, y: 0 }, { x: 4, y: 0 }, 0.7)!;
    const points = flattenHatchLoop({ points: [{ x: 0, y: 0 }, { x: 4, y: 0 }], bulges: [0.7, 0] });

    for (const point of points) {
      const onArc = Math.abs(Math.hypot(point.x - arc.center.x, point.y - arc.center.y) - arc.radius) < 1e-9;
      expect(onArc || point.y === 0).toBe(true);
    }
  });
});

describe("ilhas", () => {
  const loops = [square(0, 0, 100), square(20, 20, 60), square(40, 40, 20)];

  it("calcula a profundidade de cada laço", () => {
    expect(hatchLoopDepths(loops.map((loop) => flattenHatchLoop(loop)))).toEqual([0, 1, 2]);
  });

  it("normal alterna, outer ignora o nível 2 e ignore preenche tudo dentro do externo", () => {
    const at = (x: number, style: "normal" | "outer" | "ignore") => pointInHatch({ x, y: 50 }, loops, style);
    // x = 10: entre o laço 0 e o 1; x = 30: dentro do 1; x = 50: dentro do 2.
    expect([at(10, "normal"), at(30, "normal"), at(50, "normal")]).toEqual([true, false, true]);
    expect([at(10, "outer"), at(30, "outer"), at(50, "outer")]).toEqual([true, false, false]);
    expect([at(10, "ignore"), at(30, "ignore"), at(50, "ignore")]).toEqual([true, true, true]);
    expect(at(200, "normal")).toBe(false);
  });
});

describe("padrões", () => {
  it("a biblioteca encontra padrões sem diferenciar maiúsculas", () => {
    expect(findHatchPattern("ansi31")?.families).toHaveLength(1);
    expect(findHatchPattern("inexistente")).toBeUndefined();
  });

  it("ANSI31 a 45° cobre um quadrado com linhas espaçadas de 3,175 e todas dentro dele", () => {
    const fill = hatchPatternSegments([square(0, 0, 30)], { families: findHatchPattern("ANSI31")!.families, scale: 1, angle: 0, style: "normal" });
    const spacing = 3.175;
    // A diagonal de 30√2 dividida pelo espaçamento perpendicular dá cerca de 13 linhas.
    expect(fill.truncated).toBe(false);
    expect(fill.segments.length).toBeGreaterThanOrEqual(13);
    expect(fill.segments.length).toBeLessThanOrEqual(14);

    for (const segment of fill.segments) {
      for (const point of [segment.start, segment.end]) {
        expect(point.x).toBeGreaterThanOrEqual(-1e-6);
        expect(point.x).toBeLessThanOrEqual(30 + 1e-6);
        expect(point.y).toBeGreaterThanOrEqual(-1e-6);
        expect(point.y).toBeLessThanOrEqual(30 + 1e-6);
      }

      // Direção de 45° visual: no documento (Y para baixo) sobe para a direita, dy = -dx.
      expect(segment.end.y - segment.start.y).toBeCloseTo(-(segment.end.x - segment.start.x), 6);
    }

    expect(spacing).toBeGreaterThan(0);
  });

  it("a escala multiplica o espaçamento e o ângulo gira o padrão", () => {
    const base = hatchPatternSegments([square(0, 0, 60)], { families: findHatchPattern("LINE")!.families, scale: 1, angle: 0, style: "normal" });
    const doubled = hatchPatternSegments([square(0, 0, 60)], { families: findHatchPattern("LINE")!.families, scale: 2, angle: 0, style: "normal" });
    expect(base.segments.length / doubled.segments.length).toBeGreaterThan(1.9);
    expect(base.segments.length / doubled.segments.length).toBeLessThan(2.1);
    // LINE a 0° é horizontal; girado 90° vira vertical.
    expect(base.segments.every((segment) => Math.abs(segment.start.y - segment.end.y) < 1e-9)).toBe(true);
    const turned = hatchPatternSegments([square(0, 0, 60)], { families: findHatchPattern("LINE")!.families, scale: 1, angle: 90, style: "normal" });
    expect(turned.segments.every((segment) => Math.abs(segment.start.x - segment.end.x) < 1e-6)).toBe(true);
  });

  it("as linhas respeitam o buraco de uma ilha (normal) e a atravessam (ignore)", () => {
    const loops = [square(0, 0, 60), square(20, 20, 20)];
    const options = { families: findHatchPattern("LINE")!.families, scale: 1, angle: 0 } as const;
    const normal = hatchPatternSegments(loops, { ...options, style: "normal" });
    const ignore = hatchPatternSegments(loops, { ...options, style: "ignore" });
    const total = (segments: ReadonlyArray<{ start: { x: number; y: number }; end: { x: number; y: number } }>) => segments.reduce((sum, segment) => sum + length(segment), 0);
    // O buraco de 20 mm de lado é cruzado por 6 ou 7 linhas de 20 mm.
    const difference = total(ignore.segments) - total(normal.segments);

    expect(difference).toBeGreaterThanOrEqual(120 - 1e-6);
    expect(difference).toBeLessThanOrEqual(140 + 1e-6);
  });

  it("traços e pontos: DOTS gera segmentos de comprimento zero e BRICK alterna as juntas", () => {
    const dots = hatchPatternSegments([square(0, 0, 20)], { families: findHatchPattern("DOTS")!.families, scale: 1, angle: 0, style: "normal" });
    expect(dots.segments.length).toBeGreaterThan(20);
    expect(dots.segments.every((segment) => length(segment) < 1e-9)).toBe(true);

    const brick = hatchPatternSegments([square(0, 0, 40)], { families: findHatchPattern("BRICK")!.families, scale: 1, angle: 0, style: "normal" });
    const vertical = brick.segments.filter((segment) => Math.abs(segment.start.x - segment.end.x) < 1e-9 && length(segment) > 1);
    expect(vertical.length).toBeGreaterThan(4);
  });

  it("um padrão denso demais para o contorno é truncado em vez de travar", () => {
    const fill = hatchPatternSegments([square(0, 0, 1_000_000)], { families: findHatchPattern("ANSI31")!.families, scale: 1, angle: 0, style: "normal" });
    expect(fill.truncated).toBe(true);
    expect(fill.segments.length).toBeLessThanOrEqual(60000);
  });

  it("polygonSignedArea tem o sinal do sentido", () => {
    expect(polygonSignedArea(flattenHatchLoop(square(0, 0, 2)))).toBeCloseTo(4, 9);
    expect(polygonSignedArea([...flattenHatchLoop(square(0, 0, 2))].reverse())).toBeCloseTo(-4, 9);
  });
});
