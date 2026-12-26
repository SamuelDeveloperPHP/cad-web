import { createEmptyDocument, hatchPatternFill, type CadDocument, type CadEntity, type HatchEntity } from "@cad-web/cad-core";
import { flattenHatchLoop, polygonSignedArea } from "@cad-web/cad-geometry";
import { describe, expect, it } from "vitest";
import { parseDxfDocumentWithReport, serializeCadDocumentToDxfModern } from "./index";

const square = { points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }, { x: 0, y: 80 }] };
const hole = { points: [{ x: 30, y: 20 }, { x: 60, y: 20 }, { x: 60, y: 50 }, { x: 30, y: 50 }] };
// Círculo de raio 10 em (50, 50) como dois arcos de 180°.
const disc = { points: [{ x: 40, y: 50 }, { x: 60, y: 50 }], bulges: [1, 1] };

const hatch = (extra: Partial<HatchEntity> & Pick<HatchEntity, "fill">): HatchEntity => ({
  id: "h1",
  layerId: "layer_0",
  type: "hatch",
  loops: [square],
  ...extra
});

function roundTrip(entity: HatchEntity, options: Parameters<typeof serializeCadDocumentToDxfModern>[1] = {}) {
  const document: CadDocument = { ...createEmptyDocument("hatch_export"), entities: [entity as CadEntity] };
  const text = serializeCadDocumentToDxfModern(document, options);
  const result = parseDxfDocumentWithReport(text);
  return { text, ...result, hatch: result.document.entities[0] as HatchEntity };
}

const area = (entity: HatchEntity, index = 0) => Math.abs(polygonSignedArea(flattenHatchLoop(entity.loops[index]!)));

describe("HATCH na exportação DXF moderna", () => {
  it("hachura sólida com ilha e estilo volta igual", () => {
    const { hatch: back, text } = roundTrip(hatch({ fill: "solid", loops: [square, hole], islands: "outer", color: "#ff0000" }));

    expect(text).toContain("AcDbHatch");
    expect(back).toMatchObject({ type: "hatch", fill: "solid", islands: "outer", color: "#ff0000" });
    expect(back.loops).toHaveLength(2);
    expect(area(back, 0)).toBeCloseTo(8000, 4);
    expect(area(back, 1)).toBeCloseTo(900, 4);
  });

  it("arcos do laço viram bulge e voltam exatos", () => {
    const { hatch: back } = roundTrip(hatch({ fill: "solid", loops: [disc] }));

    expect(back.loops[0]!.bulges!.map((value) => Math.round(value * 1e6) / 1e6)).toEqual([1, 1]);
    expect(area(back)).toBeCloseTo(Math.PI * 100, 0);
    expect(back.loops[0]!.points[0]).toEqual({ x: 40, y: 50 });
  });

  it("padrão da biblioteca volta com nome, escala e ângulo reconhecidos e as mesmas linhas", () => {
    const original = hatch({ fill: "pattern", pattern: { name: "ANSI32", scale: 2, angle: 30 }, loops: [square, hole] });
    const { hatch: back } = roundTrip(original);

    expect(back.pattern).toMatchObject({ name: "ANSI32", scale: 2, angle: 30 });
    expect(back.pattern!.families).toBeUndefined();

    const before = hatchPatternFill(original).segments;
    const after = hatchPatternFill(back).segments;
    expect(after.length).toBe(before.length);
    expect(after[0]!.start.x).toBeCloseTo(before[0]!.start.x, 6);
    expect(after[0]!.start.y).toBeCloseTo(before[0]!.start.y, 6);
  });

  it("padrão com tracejado (BRICK) preserva a família com traços", () => {
    const original = hatch({ fill: "pattern", pattern: { name: "BRICK", scale: 1.5, angle: 0 } });
    const { hatch: back } = roundTrip(original);

    expect(back.pattern).toMatchObject({ name: "BRICK", scale: 1.5, angle: 0 });
    expect(hatchPatternFill(back).segments.length).toBe(hatchPatternFill(original).segments.length);
  });

  it("linhas próprias do padrão (importadas de outro CAD) viram padrão personalizado e voltam", () => {
    const families = [{ angle: 15, origin: { x: 2, y: 3 }, offset: { x: 1, y: 7 }, dashes: [4, -2] }];
    const original = hatch({ fill: "pattern", pattern: { name: "CUSTOMX", scale: 1, angle: 0, families } });
    const { hatch: back } = roundTrip(original);

    expect(back.pattern!.name).toBe("CUSTOMX");
    expect(back.pattern!.families![0]!.angle).toBeCloseTo(15, 9);
    expect(back.pattern!.families![0]!.offset.y).toBeCloseTo(7, 9);
    expect(back.pattern!.families![0]!.dashes).toEqual([4, -2]);
    expect(hatchPatternFill(back).segments.length).toBe(hatchPatternFill(original).segments.length);
  });

  it("unidade de saída em metros: o desenho continua com o mesmo tamanho ao reimportar", () => {
    const original = hatch({ fill: "pattern", pattern: { name: "ANSI31", scale: 4, angle: 0 }, loops: [{ points: square.points.map((point) => ({ x: point.x * 10, y: point.y * 10 })) }] });
    const { hatch: back } = roundTrip(original, { unit: "m" });

    expect(area(back)).toBeCloseTo(800000, 0);
    expect(back.pattern).toMatchObject({ name: "ANSI31" });
    expect(back.pattern!.scale).toBeCloseTo(4, 6);
  });

  it("laço sem pontos suficientes é descartado e contado", () => {
    const document: CadDocument = { ...createEmptyDocument("bad"), entities: [{ ...hatch({ fill: "solid" }), loops: [{ points: [{ x: 0, y: 0 }] }] } as CadEntity] };
    const result = parseDxfDocumentWithReport(serializeCadDocumentToDxfModern(document));

    expect(result.document.entities).toHaveLength(0);
  });
});
