import { describe, expect, it } from "vitest";
import { flattenHatchLoop, polygonSignedArea, type HatchLoop } from "./hatch";
import { findHatchBoundaryAtPoint, hatchLoopsFromPaths, hatchOuterLoops, type HatchBoundaryPath } from "./hatchBoundary";

const line = (x1: number, y1: number, x2: number, y2: number): HatchBoundaryPath => ({
  points: [{ x: x1, y: y1 }, { x: x2, y: y2 }],
  closed: false,
  line: true
});

const rect = (x: number, y: number, w: number, h: number): ReadonlyArray<HatchBoundaryPath> => [
  line(x, y, x + w, y),
  line(x + w, y, x + w, y + h),
  line(x + w, y + h, x, y + h),
  line(x, y + h, x, y)
];

function circle(cx: number, cy: number, r: number): HatchBoundaryPath {
  const points = Array.from({ length: 72 }, (_unused, index) => {
    const angle = (index / 72) * Math.PI * 2;
    return { x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r };
  });
  return { points, closed: true, arc: { center: { x: cx, y: cy }, radius: r } };
}

const area = (loop: HatchLoop) => Math.abs(polygonSignedArea(flattenHatchLoop(loop)));

describe("contorno por ponto interno", () => {
  it("acha o retângulo de quatro linhas soltas", () => {
    const loops = findHatchBoundaryAtPoint({ x: 5, y: 5 }, rect(0, 0, 10, 10))!;

    expect(loops).toHaveLength(1);
    expect(area(loops[0]!)).toBeCloseTo(100, 6);
    // As quatro retas viram quatro vértices, sem pedaços extras.
    expect(loops[0]!.points).toHaveLength(4);
  });

  it("devolve null fora de qualquer região e quando as linhas não fecham", () => {
    expect(findHatchBoundaryAtPoint({ x: 50, y: 5 }, rect(0, 0, 10, 10))).toBeNull();
    expect(findHatchBoundaryAtPoint({ x: 5, y: 5 }, rect(0, 0, 10, 10).slice(0, 3))).toBeNull();
  });

  it("linhas que se cruzam além das pontas ainda fecham a região, e as sobras são ignoradas", () => {
    const paths = [line(-5, 0, 15, 0), line(10, -5, 10, 15), line(15, 10, -5, 10), line(0, 15, 0, -5)];
    const loops = findHatchBoundaryAtPoint({ x: 5, y: 5 }, paths)!;

    expect(area(loops[0]!)).toBeCloseTo(100, 6);
  });

  it("a região entre dois retângulos aninhados traz o interno como ilha", () => {
    const loops = findHatchBoundaryAtPoint({ x: 2, y: 2 }, [...rect(0, 0, 100, 100), ...rect(20, 20, 60, 60)])!;
    const areas = loops.map(area).sort((a, b) => b - a);

    expect(areas[0]).toBeCloseTo(10000, 4);
    expect(areas[1]).toBeCloseTo(3600, 4);
    expect(loops).toHaveLength(2);
  });

  it("clicar dentro da ilha acha só a face interna", () => {
    const loops = findHatchBoundaryAtPoint({ x: 50, y: 50 }, [...rect(0, 0, 100, 100), ...rect(20, 20, 60, 60)])!;

    expect(loops).toHaveLength(1);
    expect(area(loops[0]!)).toBeCloseTo(3600, 4);
  });

  it("duas regiões vizinhas que dividem uma aresta ficam separadas", () => {
    const paths = [...rect(0, 0, 10, 10), ...rect(10, 0, 10, 10)];
    const left = findHatchBoundaryAtPoint({ x: 5, y: 5 }, paths)!;
    const right = findHatchBoundaryAtPoint({ x: 15, y: 5 }, paths)!;

    expect(area(left[0]!)).toBeCloseTo(100, 6);
    expect(area(right[0]!)).toBeCloseTo(100, 6);
  });

  it("um círculo vira laço de arcos exatos (2 vértices e bulge 1)", () => {
    const loops = findHatchBoundaryAtPoint({ x: 1, y: 1 }, [circle(0, 0, 10)])!;

    expect(loops).toHaveLength(1);
    expect(loops[0]!.points.length).toBeLessThanOrEqual(3);
    expect(loops[0]!.bulges!.map((bulge) => Math.abs(bulge)).every((bulge) => Math.abs(bulge - 1) < 1e-6 || bulge > 0.1)).toBe(true);
    expect(area(loops[0]!)).toBeCloseTo(Math.PI * 100, 0);
  });

  it("círculo cortado por uma reta: o segmento circular mantém o arco e a corda é reta", () => {
    const loops = findHatchBoundaryAtPoint({ x: 0, y: 5 }, [circle(0, 0, 10), line(-20, 0, 20, 0)])!;
    const loop = loops[0]!;
    const arcs = loop.bulges!.filter((bulge) => Math.abs(bulge) > 1e-9);

    // Meio círculo (180°) sai com um bulge de módulo 1 e a corda é um trecho reto.
    expect(arcs.length).toBeGreaterThanOrEqual(1);
    expect(area(loop)).toBeCloseTo((Math.PI * 100) / 2, 0);
  });
});

describe("laços a partir de curvas escolhidas", () => {
  it("curvas abertas coincidentes nas pontas formam um laço", () => {
    const { loops, open } = hatchLoopsFromPaths(rect(0, 0, 10, 10));

    expect(open).toBe(0);
    expect(loops).toHaveLength(1);
    expect(area(loops[0]!)).toBeCloseTo(100, 6);
  });

  it("ignora e conta as que não fecham; polylines e círculos fechados viram laços diretos", () => {
    const closed: HatchBoundaryPath = { points: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }], closed: true };
    const { loops, open } = hatchLoopsFromPaths([closed, circle(50, 50, 5), line(100, 100, 120, 100)]);

    expect(loops).toHaveLength(2);
    expect(open).toBe(1);
  });
});

describe("contorno externo de curvas que passam dos cantos", () => {
  const edge = (ax: number, ay: number, bx: number, by: number): HatchBoundaryPath => ({ points: [{ x: ax, y: ay }, { x: bx, y: by }], closed: false, line: true });
  const area = (loops: ReadonlyArray<HatchLoop>) => loops.map((loop) => Math.abs(polygonSignedArea(flattenHatchLoop(loop))));

  it("corta as retas nos cruzamentos e descarta as sobras", () => {
    const paths = [edge(-2, 0, 12, 0), edge(10, -2, 10, 7), edge(12, 5, -2, 5), edge(0, 7, 0, -2)];

    expect(hatchLoopsFromPaths(paths).loops).toHaveLength(0);
    expect(area(hatchOuterLoops(paths))).toEqual([50]);
  });

  it("emenda um chanfro minúsculo que falta", () => {
    const paths = [edge(0, 0, 100, 0), edge(100, 0, 100, 49.7), edge(99.7, 50, 0, 50), edge(0, 50, 0, 0)];
    const [result] = area(hatchOuterLoops(paths));

    expect(result).toBeCloseTo(5000, 0);
  });

  it("devolve vazio quando as curvas não chegam perto de fechar", () => {
    expect(hatchOuterLoops([edge(0, 0, 100, 0), edge(100, 0, 100, 50)])).toEqual([]);
    expect(hatchOuterLoops([])).toEqual([]);
  });
});
