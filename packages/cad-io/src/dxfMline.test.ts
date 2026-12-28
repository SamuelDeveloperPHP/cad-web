import type { CadEntity } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import { parseDxfDocumentWithReport } from "./index";

type Pair = readonly [number, string | number];

const dxf = (...sections: ReadonlyArray<ReadonlyArray<Pair>>) => `${sections.flat().map(([code, value]) => `${code}\n${value}`).join("\n")}\n0\nEOF\n`;
const section = (name: string, ...pairs: ReadonlyArray<Pair>): ReadonlyArray<Pair> => [[0, "SECTION"], [2, name], ...pairs, [0, "ENDSEC"]];

type Element = Readonly<{ offset: number; color?: number; lineType?: string }>;

function style(flags: number, elements: ReadonlyArray<Element>, fillColor = 256): ReadonlyArray<Pair> {
  return section("OBJECTS",
    [0, "MLINESTYLE"], [5, "1C"], [2, "PAREDE"], [70, flags], [3, ""], [62, fillColor], [51, 90], [52, 90], [71, elements.length],
    ...elements.flatMap((element): Pair[] => [[49, element.offset], [62, element.color ?? 256], [6, element.lineType ?? "BYLAYER"]])
  );
}

type Vertex = Readonly<{ at: [number, number]; direction: [number, number]; miter: [number, number]; offsets: ReadonlyArray<ReadonlyArray<number>> }>;

function mline(vertices: ReadonlyArray<Vertex>, flags = 1, extra: ReadonlyArray<Pair> = []): ReadonlyArray<Pair> {
  return [
    [0, "MLINE"], [8, "0"], ...extra, [2, "PAREDE"], [340, "1C"], [40, 1], [70, 1], [71, flags], [72, vertices.length], [73, vertices[0]!.offsets.length],
    [10, vertices[0]!.at[0]], [20, vertices[0]!.at[1]], [30, 0],
    ...vertices.flatMap((vertex): Pair[] => [
      [11, vertex.at[0]], [21, vertex.at[1]], [31, 0], [12, vertex.direction[0]], [22, vertex.direction[1]], [32, 0],
      [13, vertex.miter[0]], [23, vertex.miter[1]], [33, 0],
      ...vertex.offsets.flatMap((params): Pair[] => [[74, params.length], ...params.map((value): Pair => [41, value]), [75, 0]])
    ])
  ];
}

// Parede de 0,2 de espessura, de (0,0) a (10,0).
const straight = (first: ReadonlyArray<number> = [0], second: ReadonlyArray<number> = [0]): ReadonlyArray<Vertex> => [
  { at: [0, 0], direction: [1, 0], miter: [0, 1], offsets: [[0.1, ...first], [-0.1, ...second]] },
  { at: [10, 0], direction: [1, 0], miter: [0, 1], offsets: [[0.1, 0], [-0.1, 0]] }
];

const WALL: ReadonlyArray<Element> = [{ offset: 0.5 }, { offset: -0.5 }];

function load(entity: ReadonlyArray<Pair>, objects?: ReadonlyArray<Pair>) {
  return parseDxfDocumentWithReport(dxf(section("HEADER", [9, "$INSUNITS"], [70, 4]), section("ENTITIES", ...entity), ...(objects ? [objects] : [])));
}

const of = <T extends CadEntity["type"]>(entities: ReadonlyArray<CadEntity>, type: T) => entities.filter((entity): entity is Extract<CadEntity, { type: T }> => entity.type === type);
const lines = (entities: ReadonlyArray<CadEntity>) => of(entities, "line").map((line) => [line.start.x, line.start.y, line.end.x, line.end.y].map((value) => Math.round(value * 1000) / 1000));

describe("importação de MLINE", () => {
  it("cada elemento vira uma linha no deslocamento gravado (Y invertido), sem nada ignorado", () => {
    const { document, report } = load(mline(straight()), style(0, WALL));

    expect(report.skipped).toEqual({});
    expect(lines(document.entities)).toEqual([[0, -0.1, 10, -0.1], [0, 0.1, 10, 0.1]]);
  });

  it("em L, cada elemento é uma polilinha que acompanha a esquadria", () => {
    const corner: ReadonlyArray<Vertex> = [
      { at: [0, 0], direction: [1, 0], miter: [0, 1], offsets: [[0.1, 0], [-0.1, 0]] },
      { at: [10, 0], direction: [0, 1], miter: [-Math.SQRT1_2, Math.SQRT1_2], offsets: [[0.1 * Math.SQRT2, 0], [-0.1 * Math.SQRT2, 0]] },
      { at: [10, 5], direction: [0, 1], miter: [-1, 0], offsets: [[0.1, 0], [-0.1, 0]] }
    ];
    const polylines = of(load(mline(corner), style(0, WALL)).document.entities, "polyline");

    expect(polylines).toHaveLength(2);
    expect(polylines[0]!.closed).toBe(false);
    expect(polylines[0]!.points.map((point) => [Math.round(point.x * 1000) / 1000, Math.round(point.y * 1000) / 1000])).toEqual([[0, -0.1], [9.9, -0.1], [9.9, -5]]);
  });

  it("multilinha fechada vira polilinhas fechadas", () => {
    const d = 0.1 * Math.SQRT2;
    const s = Math.SQRT1_2;
    const square: ReadonlyArray<Vertex> = [
      { at: [0, 0], direction: [1, 0], miter: [s, s], offsets: [[d, 0], [-d, 0]] },
      { at: [4, 0], direction: [0, 1], miter: [-s, s], offsets: [[d, 0], [-d, 0]] },
      { at: [4, 4], direction: [-1, 0], miter: [-s, -s], offsets: [[d, 0], [-d, 0]] },
      { at: [0, 4], direction: [0, -1], miter: [s, -s], offsets: [[d, 0], [-d, 0]] }
    ];
    const polylines = of(load(mline(square, 3), style(0, WALL)).document.entities, "polyline");

    expect(polylines.map((polyline) => [polyline.closed, polyline.points.length])).toEqual([[true, 4], [true, 4]]);
  });

  it("respeita os cortes (vãos) gravados nos parâmetros", () => {
    const entities = load(mline(straight([0, 3, 5])), style(0, WALL)).document.entities;

    expect(lines(entities)).toEqual([[0, -0.1, 3, -0.1], [5, -0.1, 10, -0.1], [0, 0.1, 10, 0.1]]);
  });

  it("usa cor e tipo de linha de cada elemento; ByLayer fica com a cor da entidade", () => {
    const entities = load(mline(straight(), 1, [[62, 3]]), style(0, [{ offset: 0.5, color: 1, lineType: "HIDDEN" }, { offset: -0.5 }])).document.entities;

    expect(entities[0]).toMatchObject({ color: "#ff0000", lineType: "hidden" });
    expect(entities[1]).toMatchObject({ color: "#00ff00" });
    expect(entities[1]).not.toHaveProperty("lineType");
    expect(new Set(entities.map((entity) => entity.id)).size).toBe(entities.length);
  });

  it("terminações retas e redondas, e as flags que as suprimem", () => {
    const square = load(mline(straight()), style(16 | 256, WALL)).document.entities;
    expect(lines(square)).toEqual(expect.arrayContaining([[0, -0.1, 0, 0.1], [10, -0.1, 10, 0.1]]));

    const round = of(load(mline(straight()), style(64 | 1024, WALL)).document.entities, "arc");
    expect(round.map((arc) => [arc.center.x, arc.radius])).toEqual([[0, 0.1], [10, 0.1]]);
    // O semicírculo do início vai para fora (x negativo) e o do fim, para x maior que 10.
    const middle = round.map((arc) => arc.center.x + arc.radius * Math.cos((arc.startAngle + arc.endAngle) / 2));
    expect(middle[0]).toBeCloseTo(-0.1);
    expect(middle[1]).toBeCloseTo(10.1);

    expect(of(load(mline(straight(), 1 | 4 | 8), style(64 | 1024, WALL)).document.entities, "arc")).toHaveLength(0);
  });

  it("arcos internos com quatro elementos e juntas nos vértices do meio", () => {
    const four: ReadonlyArray<Vertex> = [0, 5, 10].map((x) => ({ at: [x, 0], direction: [1, 0], miter: [0, 1], offsets: [[0.3, 0], [0.1, 0], [-0.1, 0], [-0.3, 0]] }));
    const elements = [0.3, 0.1, -0.1, -0.3].map((offset) => ({ offset }));
    const entities = load(mline(four), style(2 | 32, elements)).document.entities;

    expect(of(entities, "arc").map((arc) => arc.radius)).toEqual([expect.closeTo(0.1)]);
    expect(lines(entities)).toContainEqual([5, -0.3, 5, 0.3]);
  });

  it("preenchimento do estilo vira hachura sólida, curva nas terminações redondas", () => {
    const [hatch] = of(load(mline(straight()), style(1 | 1024, WALL, 8)).document.entities, "hatch");

    expect(hatch!.fill).toBe("solid");
    expect(hatch!.color).toBeDefined();
    expect(hatch!.loops[0]!.points).toHaveLength(4);
    // Só a ponta final é redonda; o bulge negativo no documento corresponde ao arco para fora.
    expect(hatch!.loops[0]!.bulges!.filter((bulge) => bulge !== 0)).toHaveLength(1);
  });

  it("sem o estilo no arquivo, importa os elementos pela camada", () => {
    const { document, report } = load(mline(straight()));

    expect(report.skipped).toEqual({});
    expect(lines(document.entities)).toHaveLength(2);
  });

  it("MLINE sem vértices suficientes é contada no relatório", () => {
    const { report } = load([[0, "MLINE"], [8, "0"], [2, "PAREDE"], [72, 0]]);

    expect(report.skipped).toEqual({ "MLINE (without vertices)": 1 });
  });
});
