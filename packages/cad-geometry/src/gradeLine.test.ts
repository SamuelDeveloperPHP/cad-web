import { describe, expect, it } from "vitest";
import { gradeElevationAt, gradeSlopes, validateGradeLine, verticalCurves } from "./gradeLine";

// +4 % até a estaca 200 m e −2 % depois, com curva de 120 m.
const grade = [
  { station: 0, elevation: 100, curveLength: 0 },
  { station: 200, elevation: 108, curveLength: 120 },
  { station: 400, elevation: 104, curveLength: 0 }
];

describe("grade line", () => {
  it("follows the tangents outside the curve and the parabola inside", () => {
    expect(gradeElevationAt(grade, 100)).toBeCloseTo(104, 9);
    expect(gradeElevationAt(grade, 140)).toBeCloseTo(105.6, 9);
    // No PIV a parábola fica A·L/8 abaixo do vértice: 0,06 × 120 / 8 = 0,9 m.
    expect(gradeElevationAt(grade, 200)).toBeCloseTo(107.1, 9);
    expect(gradeElevationAt(grade, 260)).toBeCloseTo(106.8, 9);
    expect(gradeElevationAt(grade, 401)).toBeNull();
  });

  it("describes curves and slopes", () => {
    const [curve] = verticalCurves(grade);

    expect(gradeSlopes(grade)).toEqual([0.04, -0.02]);
    expect(curve!.startStation).toBe(140);
    expect(curve!.k).toBeCloseTo(20, 9);
    expect(curve!.extreme!.station).toBeCloseTo(220, 9);
    expect(curve!.extreme!.elevation).toBeCloseTo(107.2, 9);
  });

  it("rejects overlapping curves and unordered stations", () => {
    expect(validateGradeLine(grade)).toBeNull();
    expect(validateGradeLine([grade[0]!, { ...grade[1]!, curveLength: 500 }, grade[2]!])).toMatch(/sobrepõem/);
    expect(validateGradeLine([grade[1]!, grade[0]!])).toMatch(/maior/);
  });
});
