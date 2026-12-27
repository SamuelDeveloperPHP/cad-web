import { describe, expect, it } from "vitest";
import { createProfileSampler, profileElevationAt } from "./profile";
import { buildTin, filterTin, type SurveyVertex } from "./tin";

// Telhado: z = x até x = 10 e desce de volta até x = 20.
const roof: SurveyVertex[] = [
  { x: 0, y: 0, z: 0 }, { x: 0, y: 10, z: 0 },
  { x: 10, y: 0, z: 10 }, { x: 10, y: 10, z: 10 },
  { x: 20, y: 0, z: 0 }, { x: 20, y: 10, z: 0 }
];
const surface = filterTin(buildTin(roof));

describe("createProfileSampler", () => {
  it("samples every triangle edge crossed by the path", () => {
    const runs = createProfileSampler(surface).along([{ x: -5, y: 5 }, { x: 25, y: 5 }], [0, 30]);

    expect(runs).toHaveLength(1);
    expect(runs[0]![0]!.distance).toBeCloseTo(5, 9);
    expect(runs[0]![0]!.z).toBeCloseTo(0, 9);
    expect(runs[0]![runs[0]!.length - 1]!.distance).toBeCloseTo(25, 9);
    expect(profileElevationAt(runs, 15)).toBeCloseTo(10, 9);
    expect(profileElevationAt(runs, 7.5)).toBeCloseTo(2.5, 9);
    expect(profileElevationAt(runs, 2)).toBeNull();
    expect(runs[0]!.length).toBeGreaterThanOrEqual(4);
  });

  it("handles a path along shared edges and a bent path", () => {
    const sampler = createProfileSampler(surface);
    const runs = sampler.along([{ x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }], [0, 10, 20]);

    expect(runs).toHaveLength(1);
    expect(profileElevationAt(runs, 5)).toBeCloseTo(10, 9);
    expect(profileElevationAt(runs, 15)).toBeCloseTo(5, 9);
  });

  it("breaks the profile over a hole", () => {
    const holed = filterTin(buildTin(roof), { boundary: [{ x: -1, y: -1 }, { x: 10, y: -1 }, { x: 10, y: 11 }, { x: -1, y: 11 }] });
    const runs = createProfileSampler(holed).along([{ x: 0, y: 5 }, { x: 20, y: 5 }], [0, 20]);

    expect(runs).toHaveLength(1);
    expect(runs[0]![runs[0]!.length - 1]!.distance).toBeCloseTo(10, 7);
  });
});
