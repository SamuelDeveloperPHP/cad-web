import { describe, expect, it } from "vitest";
import {
  alignmentCurvatureAt,
  alignmentLength,
  alignmentPointAt,
  flattenAlignment,
  reverseAlignment,
  reverseSegment,
  segmentEndPoint,
  segmentLength,
  segmentStartPoint,
  spiralConstants,
  spiralPointAt,
  translateAlignmentSegment,
  type AlignmentSegment,
  type SpiralSegment
} from "./alignment";
import { alignmentCurves, buildCurve, setAlignmentCurve } from "./alignmentCurves";

const deg = (value: number): number => (value * Math.PI) / 180;
const line = (x0: number, y0: number, x1: number, y1: number): AlignmentSegment => ({ type: "line", start: { x: x0, y: y0 }, end: { x: x1, y: y1 } });
const unit = (angle: number) => ({ x: Math.cos(angle), y: Math.sin(angle) });

/** Duas retas que se cruzam no PI (0, 0): a primeira vem do oeste e a segunda sai com deflexão `turnDegrees` (positiva = à direita). */
function corner(turnDegrees: number, lengthIn = 2000, lengthOut = 2000): AlignmentSegment[] {
  const t2 = unit(deg(turnDegrees));

  return [line(-lengthIn, 0, 0, 0), line(0, 0, t2.x * lengthOut, t2.y * lengthOut)];
}

/** A tangente do eixo é contínua nas emendas e os pontos de ligação coincidem. */
function expectSmooth(segments: ReadonlyArray<AlignmentSegment>): void {
  let distance = 0;

  for (let index = 0; index < segments.length - 1; index++) {
    distance += segmentLength(segments[index]!);
    const end = segmentEndPoint(segments[index]!);
    const start = segmentStartPoint(segments[index + 1]!);
    const before = alignmentPointAt(segments, Math.max(0, distance - 1e-7));
    const after = alignmentPointAt(segments, distance + 1e-7);

    expect(Math.hypot(end.x - start.x, end.y - start.y)).toBeLessThan(1e-7);
    expect(Math.hypot(before.tangent.x - after.tangent.x, before.tangent.y - after.tangent.y)).toBeLessThan(1e-5);
  }
}

describe("clotoide", () => {
  it("segue as séries clássicas de X, Y, p e k (R = 300, Ls = 100)", () => {
    const constants = spiralConstants(300, 100);

    expect(constants.theta).toBeCloseTo(100 / 600, 12);
    expect(constants.xs).toBeCloseTo(100 - 100 ** 3 / (40 * 300 ** 2) + 100 ** 5 / (3456 * 300 ** 4), 4);
    expect(constants.ys).toBeCloseTo(100 ** 2 / (6 * 300) - 100 ** 4 / (336 * 300 ** 3), 3);
    expect(constants.shift).toBeCloseTo(100 ** 2 / (24 * 300) - 100 ** 4 / (2688 * 300 ** 3), 3);
    expect(constants.xc).toBeCloseTo(100 / 2 - 100 ** 3 / (240 * 300 ** 2), 3);
  });

  it("devolve o comprimento exato: a corda da espiral integra o arco", () => {
    const spiral: SpiralSegment = { type: "spiral", start: { x: 5, y: -3 }, heading: deg(25), length: 120, startCurvature: 0, endCurvature: 1 / 250 };
    const flat = flattenAlignment([spiral], 0.001);
    let chords = 0;

    for (let index = 1; index < flat.points.length; index++) {
      chords += Math.hypot(flat.points[index]!.x - flat.points[index - 1]!.x, flat.points[index]!.y - flat.points[index - 1]!.y);
    }

    expect(chords).toBeGreaterThan(119.99);
    expect(chords).toBeLessThanOrEqual(120 + 1e-9);
    expect(flat.distances[flat.distances.length - 1]).toBeCloseTo(120, 9);
  });

  it("a curvatura cresce linearmente e o raio local é o inverso dela", () => {
    const spiral: SpiralSegment = { type: "spiral", start: { x: 0, y: 0 }, heading: 0, length: 100, startCurvature: 0, endCurvature: 1 / 200 };

    expect(alignmentCurvatureAt([spiral], 0)).toBeNull();
    expect(alignmentCurvatureAt([spiral], 50)!.radius).toBeCloseTo(400, 6);
    expect(alignmentCurvatureAt([spiral], 100)!.radius).toBeCloseTo(200, 6);
    // Curvatura positiva vira à direita: o centro fica à direita de quem avança (afastamento positivo).
    expect(alignmentCurvatureAt([spiral], 100)!.centerSide).toBe(1);
    expect(spiralPointAt(spiral, 100).heading).toBeCloseTo(100 / (2 * 200), 12);
  });

  it("percorrida ao contrário volta pelo mesmo caminho", () => {
    const spiral: SpiralSegment = { type: "spiral", start: { x: 10, y: 20 }, heading: deg(70), length: 90, startCurvature: 1 / 400, endCurvature: 1 / 150 };
    const back = reverseSegment(spiral);

    expect(Math.hypot(segmentStartPoint(back).x - segmentEndPoint(spiral).x, segmentStartPoint(back).y - segmentEndPoint(spiral).y)).toBeLessThan(1e-9);
    expect(Math.hypot(segmentEndPoint(back).x - 10, segmentEndPoint(back).y - 20)).toBeLessThan(1e-9);

    // Um ponto qualquer da ida é o ponto simétrico da volta.
    const forward = alignmentPointAt([spiral], 30).point;
    const reverse = alignmentPointAt([back], 60).point;
    expect(Math.hypot(forward.x - reverse.x, forward.y - reverse.y)).toBeLessThan(1e-9);

    // Invertida duas vezes, devolve o mesmo trecho.
    const again = reverseSegment(back) as SpiralSegment;
    expect(again.start.x).toBeCloseTo(10, 9);
    expect(again.startCurvature).toBeCloseTo(1 / 400, 15);
    expect(Math.cos(again.heading)).toBeCloseTo(Math.cos(spiral.heading), 9);
  });

  it("desloca a espiral sem mudar a forma", () => {
    const spiral: SpiralSegment = { type: "spiral", start: { x: 0, y: 0 }, heading: 0, length: 50, startCurvature: 0, endCurvature: 1 / 100 };
    const moved = translateAlignmentSegment(spiral, 100, -40);

    expect(segmentEndPoint(moved).x - segmentEndPoint(spiral).x).toBeCloseTo(100, 9);
    expect(segmentEndPoint(moved).y - segmentEndPoint(spiral).y).toBeCloseTo(-40, 9);
  });
});

describe("curva espiral–arco–espiral", () => {
  it("coincide com a fórmula de Ts = (R + p) tan(Δ/2) + k e fecha a concordância", () => {
    const R = 300;
    const Ls = 100;
    const built = buildCurve({ x: 0, y: 0 }, unit(0), unit(deg(60)), { radius: R, lsIn: Ls, lsOut: Ls });

    expect("error" in built).toBe(false);
    if ("error" in built) return;

    const constants = spiralConstants(R, Ls);
    const ts = (R + constants.shift) * Math.tan(deg(30)) + constants.xc;

    expect(built.start.x).toBeCloseTo(-ts, 7);
    expect(built.start.y).toBeCloseTo(0, 9);
    expect(built.end.x).toBeCloseTo(ts * Math.cos(deg(60)), 7);
    expect(built.end.y).toBeCloseTo(ts * Math.sin(deg(60)), 7);
    expect(built.segments.map((segment) => segment.type)).toEqual(["spiral", "arc", "spiral"]);

    const arc = built.segments[1]!;
    const arcSweep = segmentLength(arc) / R;
    expect(arcSweep).toBeCloseTo(deg(60) - 2 * constants.theta, 9);
    expect(alignmentLength(built.segments)).toBeCloseTo(2 * Ls + R * arcSweep, 9);

    // Liga as duas retas sem folga nem quebra de tangente.
    const all: AlignmentSegment[] = [line(-1000, 0, built.start.x, built.start.y), ...built.segments, line(built.end.x, built.end.y, built.end.x + 500 * Math.cos(deg(60)), built.end.y + 500 * Math.sin(deg(60)))];
    expectSmooth(all);
  });

  it("curva à esquerda é a imagem espelhada da curva à direita", () => {
    const right = buildCurve({ x: 0, y: 0 }, unit(0), unit(deg(50)), { radius: 250, lsIn: 80, lsOut: 80 });
    const left = buildCurve({ x: 0, y: 0 }, unit(0), unit(deg(-50)), { radius: 250, lsIn: 80, lsOut: 80 });

    if ("error" in right || "error" in left) throw new Error("curva não montada");

    expect(left.start.x).toBeCloseTo(right.start.x, 9);
    expect(left.end.x).toBeCloseTo(right.end.x, 9);
    expect(left.end.y).toBeCloseTo(-right.end.y, 9);
    expect(alignmentCurvatureAt([left.segments[1]!], 1)!.centerSide).toBe(-1);
    expect(alignmentCurvatureAt([right.segments[1]!], 1)!.centerSide).toBe(1);
  });

  it("sem espirais é a concordância circular simples (T = R tan(Δ/2))", () => {
    const built = buildCurve({ x: 0, y: 0 }, unit(0), unit(deg(90)), { radius: 100, lsIn: 0, lsOut: 0 });

    if ("error" in built) throw new Error(built.error);

    expect(built.segments.map((segment) => segment.type)).toEqual(["arc"]);
    expect(built.start.x).toBeCloseTo(-100, 9);
    expect(built.end.y).toBeCloseTo(100, 9);
    expect(segmentLength(built.segments[0]!)).toBeCloseTo((100 * Math.PI) / 2, 9);
  });

  it("aceita espirais de comprimentos diferentes e continua suave", () => {
    const built = buildCurve({ x: 0, y: 0 }, unit(0), unit(deg(70)), { radius: 200, lsIn: 120, lsOut: 60 });

    if ("error" in built) throw new Error(built.error);

    const t2 = unit(deg(70));
    const all: AlignmentSegment[] = [line(-1000, 0, built.start.x, built.start.y), ...built.segments, line(built.end.x, built.end.y, built.end.x + 800 * t2.x, built.end.y + 800 * t2.y)];

    expectSmooth(all);
    // As tangentes do PI são diferentes quando as espirais são.
    expect(-built.start.x).not.toBeCloseTo(Math.hypot(built.end.x, built.end.y), 1);
    expect((built.segments[0] as SpiralSegment).length).toBe(120);
    expect((built.segments[2] as SpiralSegment).length).toBe(60);
  });

  it("recusa raio inválido, retas alinhadas e espirais longas demais", () => {
    expect("error" in buildCurve({ x: 0, y: 0 }, unit(0), unit(deg(40)), { radius: 0, lsIn: 0, lsOut: 0 })).toBe(true);
    expect("error" in buildCurve({ x: 0, y: 0 }, unit(0), unit(0), { radius: 100, lsIn: 0, lsOut: 0 })).toBe(true);
    // Δ = 20° (0,349 rad): a soma máxima das espirais é 2 R Δ = 69,8 para R = 100.
    expect("error" in buildCurve({ x: 0, y: 0 }, unit(0), unit(deg(20)), { radius: 100, lsIn: 40, lsOut: 40 })).toBe(true);
    expect("error" in buildCurve({ x: 0, y: 0 }, unit(0), unit(deg(20)), { radius: 100, lsIn: 30, lsOut: 30 })).toBe(false);
  });

  it("sem trecho circular quando as espirais usam toda a deflexão (clotoide pura)", () => {
    const delta = deg(20);
    const built = buildCurve({ x: 0, y: 0 }, unit(0), unit(delta), { radius: 100, lsIn: 2 * 100 * delta * 0.5, lsOut: 2 * 100 * delta * 0.5 });

    if ("error" in built) throw new Error(built.error);

    expect(built.segments.map((segment) => segment.type)).toEqual(["spiral", "spiral"]);
  });
});

describe("curvas do eixo", () => {
  it("lista o PI vivo, refaz a curva com espirais e volta ao vértice vivo", () => {
    const original = corner(60);
    const before = alignmentCurves(original);

    expect(before).toHaveLength(1);
    expect(before[0]!.radius).toBeNull();
    expect(before[0]!.deflection).toBeCloseTo(deg(60), 12);

    const edited = setAlignmentCurve(original, 0, { radius: 300, lsIn: 100, lsOut: 100 });
    if ("error" in edited) throw new Error(edited.error);

    expect(edited.segments.map((segment) => segment.type)).toEqual(["line", "spiral", "arc", "spiral", "line"]);

    const curve = alignmentCurves(edited.segments)[0]!;
    expect(curve.radius).toBeCloseTo(300, 9);
    expect(curve.lsIn).toBeCloseTo(100, 9);
    expect(curve.lsOut).toBeCloseTo(100, 9);
    expect(curve.pi.x).toBeCloseTo(0, 6);
    expect(curve.pi.y).toBeCloseTo(0, 6);
    expect(curve.editable).toBe(true);
    expect(curve.tangentIn).toBeCloseTo(curve.tangentOut, 6);
    expect(curve.maxSpiralTotal).toBeCloseTo(2 * 300 * deg(60), 9);
    expectSmooth(edited.segments);

    // Troca só o comprimento das espirais.
    const longer = setAlignmentCurve(edited.segments, 0, { radius: 300, lsIn: 140, lsOut: 60 });
    if ("error" in longer) throw new Error(longer.error);
    const changed = alignmentCurves(longer.segments)[0]!;
    expect(changed.lsIn).toBeCloseTo(140, 9);
    expect(changed.lsOut).toBeCloseTo(60, 9);
    expectSmooth(longer.segments);

    // Desfaz a curva: voltam as duas retas originais.
    const back = setAlignmentCurve(longer.segments, 0, null);
    if ("error" in back) throw new Error(back.error);
    expect(back.segments).toHaveLength(2);
    expect(back.segments[0]).toMatchObject({ type: "line", start: { x: -2000, y: 0 } });
    expect((back.segments[0] as { end: { x: number; y: number } }).end.x).toBeCloseTo(0, 6);
    expect((back.segments[1] as { end: { x: number; y: number } }).end.x).toBeCloseTo(2000 * Math.cos(deg(60)), 6);
  });

  it("reconhece curvas circulares prontas (do Fillet) e as converte em espiral", () => {
    const built = buildCurve({ x: 0, y: 0 }, unit(0), unit(deg(75)), { radius: 120, lsIn: 0, lsOut: 0 });
    if ("error" in built) throw new Error(built.error);

    const t2 = unit(deg(75));
    const segments: AlignmentSegment[] = [line(-500, 0, built.start.x, built.start.y), ...built.segments, line(built.end.x, built.end.y, 500 * t2.x, 500 * t2.y)];
    const [curve] = alignmentCurves(segments);

    expect(curve!.radius).toBeCloseTo(120, 9);
    expect(curve!.lsIn).toBe(0);
    expect(curve!.arcLength).toBeCloseTo(120 * deg(75), 9);

    const transition = setAlignmentCurve(segments, 0, { radius: 120, lsIn: 50, lsOut: 50 });
    if ("error" in transition) throw new Error(transition.error);
    expect(transition.segments.map((segment) => segment.type)).toEqual(["line", "spiral", "arc", "spiral", "line"]);
    expectSmooth(transition.segments);
  });

  it("recusa quando a reta vizinha é curta demais ou a espiral é longa demais", () => {
    const short = corner(60, 50, 2000);
    const tooShort = setAlignmentCurve(short, 0, { radius: 300, lsIn: 100, lsOut: 100 });
    expect("error" in tooShort).toBe(true);

    const tooLong = setAlignmentCurve(corner(30), 0, { radius: 100, lsIn: 80, lsOut: 80 });
    expect("error" in tooLong).toBe(true);

    expect("error" in setAlignmentCurve(corner(30), 5, null)).toBe(true);
  });

  it("deixa em paz emendas retas, curvas compostas e eixos sem PI", () => {
    expect(alignmentCurves([line(0, 0, 10, 0), line(10, 0, 20, 0)])).toHaveLength(0);

    const compound: AlignmentSegment[] = [
      line(-100, 0, 0, 0),
      { type: "arc", center: { x: 0, y: 100 }, radius: 100, startAngle: -Math.PI / 2, endAngle: 0, clockwise: true },
      { type: "arc", center: { x: 100, y: 100 }, radius: 50, startAngle: Math.PI, endAngle: -Math.PI / 2, clockwise: false },
      line(150, 100, 150, 400)
    ];
    const curves = alignmentCurves(compound);

    expect(curves).toHaveLength(1);
    expect(curves[0]!.editable).toBe(false);
    expect("error" in setAlignmentCurve(compound, 0, { radius: 100, lsIn: 0, lsOut: 0 })).toBe(true);
  });

  it("o eixo com espiral pode ser invertido e continua o mesmo caminho", () => {
    const edited = setAlignmentCurve(corner(55), 0, { radius: 250, lsIn: 90, lsOut: 70 });
    if ("error" in edited) throw new Error(edited.error);

    const reversed = reverseAlignment(edited.segments);
    const length = alignmentLength(edited.segments);

    expect(alignmentLength(reversed)).toBeCloseTo(length, 9);

    for (const fraction of [0.1, 0.45, 0.5, 0.52, 0.9]) {
      const a = alignmentPointAt(edited.segments, length * fraction).point;
      const b = alignmentPointAt(reversed, length * (1 - fraction)).point;

      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(1e-6);
    }

    const [curve] = alignmentCurves(reversed);
    expect(curve!.lsIn).toBeCloseTo(70, 9);
    expect(curve!.lsOut).toBeCloseTo(90, 9);
  });
});
