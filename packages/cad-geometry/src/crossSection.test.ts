import { describe, expect, it } from "vitest";
import { designCrossSection, sectionAreaDetails, sectionAreas, sectionMaterialCuts, type SectionTemplate } from "./crossSection";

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

describe("centroides e camadas de material", () => {
  const flatTerrain = (z: number) => [{ offset: -50, z }, { offset: 50, z }];

  it("o momento dá o centroide da área de corte e de aterro", () => {
    const terrain = [{ offset: 0, z: 2 }, { offset: 10, z: 2 }];
    const design = [{ offset: 0, z: 0 }, { offset: 10, z: 0 }];
    const details = sectionAreaDetails(terrain, design);

    expect(details.cut).toBeCloseTo(20, 9);
    expect(details.cutMoment / details.cut).toBeCloseTo(5, 9);

    // O terreno cruza o projeto: dois triângulos, cada um com o centroide a 1/3 da base mais larga.
    const crossing = sectionAreaDetails([{ offset: 0, z: -1 }, { offset: 10, z: 1 }], design);

    expect(crossing.cut).toBeCloseTo(2.5, 9);
    expect(crossing.fill).toBeCloseTo(2.5, 9);
    expect(crossing.cutMoment / crossing.cut).toBeCloseTo(5 + 10 / 3, 9);
    expect(crossing.fillMoment / crossing.fill).toBeCloseTo(5 / 3, 9);
  });

  it("sectionAreas continua igual às áreas dos detalhes", () => {
    const design = designCrossSection(flatTerrain(3), 0, template);

    expect(sectionAreas(flatTerrain(3), design.points)).toEqual({ cut: sectionAreaDetails(flatTerrain(3), design.points).cut, fill: 0 });
  });

  it("divide o corte entre camadas por profundidade e por cota, e a soma dá o corte da seção", () => {
    const terrain = flatTerrain(3);
    const design = designCrossSection(terrain, 0, template).points;
    const total = sectionAreas(terrain, design).cut;

    // Talude 1:1 sobre plataforma de 10 m: largura a h acima do projeto = 10 + 2h (total 39 m²).
    const byDepth = sectionMaterialCuts(terrain, design, [{ kind: "depth", value: 1 }]);

    expect(byDepth[0]!.area).toBeCloseTo(15, 9);
    expect(byDepth[1]!.area).toBeCloseTo(24, 9);

    const byElevation = sectionMaterialCuts(terrain, design, [{ kind: "elevation", value: 1 }]);

    expect(byElevation[0]!.area).toBeCloseTo(28, 9);
    expect(byElevation[1]!.area).toBeCloseTo(11, 9);
    expect(byElevation[0]!.area + byElevation[1]!.area).toBeCloseTo(total, 9);
    // Seção simétrica: o centroide fica no eixo.
    expect(byElevation[0]!.moment).toBeCloseTo(0, 9);
  });

  it("a camada que começa abaixo do projeto não entra no corte, e a que começa acima do terreno some", () => {
    const terrain = flatTerrain(3);
    const design = designCrossSection(terrain, 0, template).points;
    const deep = sectionMaterialCuts(terrain, design, [{ kind: "elevation", value: -2 }]);

    expect(deep[1]!.area).toBeCloseTo(0, 9);
    expect(deep[0]!.area).toBeCloseTo(39, 9);

    const above = sectionMaterialCuts(terrain, design, [{ kind: "elevation", value: 10 }]);

    expect(above[0]!.area).toBeCloseTo(0, 9);
    expect(above[1]!.area).toBeCloseTo(39, 9);
  });

  it("três camadas, num terreno inclinado, somam o corte", () => {
    const terrain = [{ offset: -50, z: -2 }, { offset: 50, z: 8 }];
    const design = designCrossSection(terrain, 1, template).points;
    const total = sectionAreas(terrain, design).cut;
    const layers = sectionMaterialCuts(terrain, design, [{ kind: "depth", value: 1.5 }, { kind: "elevation", value: 3 }]);

    expect(layers.reduce((sum, layer) => sum + layer.area, 0)).toBeCloseTo(total, 9);
    expect(layers.every((layer) => layer.area >= 0)).toBe(true);
  });
});
