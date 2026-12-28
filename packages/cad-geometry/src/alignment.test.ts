import { describe, expect, it } from "vitest";
import {
  alignmentCurvatureAt,
  alignmentJointDistances,
  alignmentLength,
  alignmentPointAt,
  chainAlignmentPieces,
  flattenAlignment,
  reverseAlignment,
  segmentEndPoint,
  segmentStartPoint,
  type AlignmentSegment
} from "./alignment";

const line = (x0: number, y0: number, x1: number, y1: number): AlignmentSegment => ({ type: "line", start: { x: x0, y: y0 }, end: { x: x1, y: y1 } });
// Quarto de círculo de raio 10 de (10, 0) a (20, 10) com centro em (10, 10).
const curve: AlignmentSegment = { type: "arc", center: { x: 10, y: 10 }, radius: 10, startAngle: -Math.PI / 2, endAngle: 0, clockwise: true };

describe("alignment", () => {
  it("chains loose pieces in any order and direction", () => {
    const chain = chainAlignmentPieces([[line(0, 0, 10, 0)], [line(20, 30, 20, 10)], [curve]], 1e-6)!;

    expect(chain).toHaveLength(3);
    expect(segmentStartPoint(chain[0]!)).toEqual({ x: 0, y: 0 });
    expect(segmentEndPoint(chain[2]!)).toEqual({ x: 20, y: 30 });
    expect(alignmentLength(chain)).toBeCloseTo(10 + 5 * Math.PI + 20, 9);
  });

  it("returns null when a piece does not touch the chain", () => {
    expect(chainAlignmentPieces([[line(0, 0, 10, 0)], [line(11, 0, 20, 0)]], 1e-6)).toBeNull();
  });

  it("finds point, tangent and left normal along arcs", () => {
    const chain = [line(0, 0, 10, 0), curve];
    const middle = alignmentPointAt(chain, 10 + 2.5 * Math.PI);

    expect(middle.point.x).toBeCloseTo(10 + 10 * Math.SQRT1_2, 9);
    expect(middle.point.y).toBeCloseTo(10 - 10 * Math.SQRT1_2, 9);
    expect(middle.tangent.x).toBeCloseTo(Math.SQRT1_2, 9);
    expect(middle.tangent.y).toBeCloseTo(Math.SQRT1_2, 9);
    // Indo para leste, a esquerda é o norte da tela (Y do mundo negativo).
    expect(alignmentPointAt(chain, 5).left).toEqual({ x: 0, y: -1 });
    expect(alignmentJointDistances(chain)).toEqual([10]);
  });

  it("flattens with exact distances and reverses", () => {
    const flat = flattenAlignment([line(0, 0, 10, 0), curve], 0.001);

    expect(flat.distances[flat.distances.length - 1]).toBeCloseTo(10 + 5 * Math.PI, 9);
    expect(flat.points[flat.points.length - 1]!.x).toBeCloseTo(20, 9);

    const back = reverseAlignment([line(0, 0, 10, 0), curve]);
    expect(segmentStartPoint(back[0]!).x).toBeCloseTo(20, 9);
    expect(segmentEndPoint(back[1]!)).toEqual({ x: 0, y: 0 });
  });
});

describe("curvatura do eixo", () => {
  it("é nula na reta e dá o raio e o lado do centro no arco", () => {
    for (const clockwise of [true, false]) {
      const segments: AlignmentSegment[] = [{ type: "line", start: { x: -20, y: 0 }, end: { x: 0, y: 0 } }, { type: "arc", center: { x: 0, y: 10 }, radius: 10, startAngle: -Math.PI / 2, endAngle: clockwise ? 0 : -Math.PI, clockwise }];

      expect(alignmentCurvatureAt(segments, 5)).toBeNull();

      const curvature = alignmentCurvatureAt(segments, 20 + 5)!;
      const position = alignmentPointAt(segments, 25);
      // O ponto a meio caminho do centro (afastamento com o sinal do lado do centro) fica mais perto dele.
      const toward = { x: position.point.x - position.left.x * curvature.centerSide * 5, y: position.point.y - position.left.y * curvature.centerSide * 5 };

      expect(curvature.radius).toBe(10);
      expect(Math.hypot(toward.x, toward.y - 10)).toBeLessThan(Math.hypot(position.point.x, position.point.y - 10));
    }
  });
});
