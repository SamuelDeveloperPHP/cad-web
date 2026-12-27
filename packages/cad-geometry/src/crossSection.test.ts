import { describe, expect, it } from "vitest";
import { designCrossSection, sectionAreas, type SectionTemplate } from "./crossSection";

const template: SectionTemplate = { leftWidth: 5, rightWidth: 5, crossSlope: 0, cutSlope: 1, fillSlope: 2, benchHeight: 0, benchWidth: 0 };
const flat = (z: number) => [{ offset: -50, z }, { offset: 50, z }];

describe("cross section", () => {
  it("cuts with the cut slope and measures the trapezoid", () => {
    const design = designCrossSection(flat(3), 0, template);
    const areas = sectionAreas(flat(3), design.points);

    expect(design.leftKind).toBe("cut");
    expect(design.points[0]).toEqual({ offset: -8, z: 3 });
    expect(design.points[design.points.length - 1]).toEqual({ offset: 8, z: 3 });
    expect(areas.cut).toBeCloseTo((10 + 16) / 2 * 3, 9);
    expect(areas.fill).toBeCloseTo(0, 9);
  });

  it("fills with the fill slope", () => {
    const design = designCrossSection(flat(0), 2, template);
    const areas = sectionAreas(flat(0), design.points);

    expect(design.rightKind).toBe("fill");
    expect(design.points[design.points.length - 1]!.offset).toBeCloseTo(9, 9);
    expect(areas.fill).toBeCloseTo((10 + 18) / 2 * 2, 9);
  });

  it("handles a side-hill section with both cut and fill", () => {
    const hill = [{ offset: -50, z: -10 }, { offset: 50, z: 10 }];
    const design = designCrossSection(hill, 0, template);
    const areas = sectionAreas(hill, design.points);

    expect(design.leftKind).toBe("fill");
    expect(design.rightKind).toBe("cut");
    // Direita: terreno 0,2x, talude 1:1 a partir de (5, 0): encontro em x = 6,25. Área = 6,25 × 5 × 0,2 / 2.
    expect(areas.cut).toBeCloseTo(3.125, 9);
    // Esquerda: talude 1:2 desce de (−5, 0) e encontra o terreno em x = −8,333…
    expect(areas.fill).toBeCloseTo(2.5 + (10 / 3) * 1 / 2, 9);
  });

  it("adds benches on tall slopes", () => {
    const design = designCrossSection(flat(5), 0, { ...template, benchHeight: 2, benchWidth: 1 });
    const right = design.points.filter((point) => point.offset >= 5);

    expect(right).toEqual([{ offset: 5, z: 0 }, { offset: 7, z: 2 }, { offset: 8, z: 2 }, { offset: 10, z: 4 }, { offset: 11, z: 4 }, { offset: 12, z: 5 }]);
  });

  it("flags a slope that runs off the terrain", () => {
    const design = designCrossSection([{ offset: -6, z: 30 }, { offset: 6, z: 30 }], 0, template);

    expect(design.leftKind).toBe("open");
    expect(design.rightKind).toBe("open");
  });
});
