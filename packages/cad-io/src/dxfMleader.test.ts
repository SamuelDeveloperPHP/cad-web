import { describe, expect, it } from "vitest";
import { parseDxfDocument } from "./index";
import { readMleader } from "./dxfMleader";

type Pair = readonly [number, string | number];

const dxf = (pairs: ReadonlyArray<Pair>): string => pairs.map(([code, value]) => `${code}\n${value}`).join("\n") + "\n";

// Trecho do MULTILEADER gerado pelo ezdxf (R2018) com texto: contexto, chamada com duas linhas e propriedades da entidade.
const textMleader: ReadonlyArray<Pair> = [
  [0, "MULTILEADER"], [5, "8A"], [330, "17"], [100, "AcDbEntity"], [8, "0"], [100, "AcDbMLeader"], [270, 2],
  [300, "CONTEXT_DATA{"], [40, 1], [10, 48], [20, 48.75], [30, 0], [41, 2.5], [140, 4], [145, 2], [174, 1], [175, 1], [176, 0], [177, 0],
  [290, 1], [304, "Pilar P1\\PLinha 2"], [11, 0], [21, 0], [31, 1], [340, "29"], [12, 50], [22, 50], [32, 0], [13, 1], [23, 0], [33, 0],
  [42, 0], [43, 0], [44, 0], [45, 1], [170, 1], [90, -1056964608], [171, 1], [172, 1], [91, -939524096], [141, 1.5], [92, 0], [291, 0], [292, 0],
  [173, 0], [293, 0], [142, 0], [143, 0], [294, 0], [295, 1], [296, 0],
  [110, 0], [120, 0], [130, 0], [111, 1], [121, 0], [131, 0], [112, 0], [122, 1], [132, 0], [297, 0],
  [302, "LEADER{"], [290, 1], [291, 1], [10, 40], [20, 48.75], [30, 0], [11, 1], [21, 0], [31, 0], [90, 0], [40, 8],
  [304, "LEADER_LINE{"], [10, 0], [20, 0], [30, 0], [10, -10], [20, 10], [30, 0], [91, 0], [92, -1056964608], [305, "}"],
  [304, "LEADER_LINE{"], [10, 0], [20, 0], [30, 0], [10, -10], [20, -10], [30, 0], [91, 1], [92, -1056964608], [305, "}"],
  [271, 0], [303, "}"], [272, 9], [273, 9], [301, "}"],
  [340, "2C"], [90, 2147483647], [170, 1], [91, -1056964608], [341, "25"], [171, -2], [290, 1], [291, 1], [41, 8], [42, 4], [172, 2], [343, "29"],
  [173, 1], [95, 1], [174, 1], [175, 0], [92, -1056964608], [292, 0], [93, -1056964608], [10, 1], [20, 1], [30, 1], [43, 0], [176, 0], [293, 0],
  [294, 0], [178, 0], [179, 1], [45, 1], [271, 0], [272, 9], [273, 9], [295, 0]
];

// Mesmo formato, com bloco no conteúdo (BLOCK_RECORD 8B → TAG).
const blockMleader: ReadonlyArray<Pair> = [
  [0, "MULTILEADER"], [5, "8F"], [330, "17"], [100, "AcDbEntity"], [8, "0"], [100, "AcDbMLeader"], [270, 2],
  [300, "CONTEXT_DATA{"], [40, 1], [10, 98], [20, 100], [30, 0], [41, 4], [140, 4], [145, 2], [174, 1], [175, 1], [176, 0], [177, 0],
  [290, 0], [296, 1], [341, "8B"], [14, 0], [24, 0], [34, 1], [15, 100], [25, 100], [35, 0], [16, 2], [26, 2], [36, 2], [46, 0], [93, -1056964608],
  [110, 0], [120, 0], [130, 0], [111, 1], [121, 0], [131, 0], [112, 0], [122, 1], [132, 0], [297, 0],
  [302, "LEADER{"], [290, 1], [291, 1], [10, 110], [20, 100], [30, 0], [11, -1], [21, 0], [31, 0], [90, 0], [40, 8],
  [304, "LEADER_LINE{"], [10, 0], [20, 0], [30, 0], [10, 10], [20, 10], [30, 0], [91, 0], [92, -1056964608], [305, "}"],
  [271, 0], [303, "}"], [272, 9], [273, 9], [301, "}"],
  [340, "2C"], [90, 2147483647], [170, 1], [91, -1056964608], [341, "25"], [171, -2], [290, 1], [291, 1], [41, 8], [42, 4], [172, 1], [343, "29"]
];

const file = (entities: ReadonlyArray<Pair>): string =>
  dxf([
    [0, "SECTION"], [2, "HEADER"], [9, "$ACADVER"], [1, "AC1032"], [9, "$INSUNITS"], [70, 4], [0, "ENDSEC"],
    [0, "SECTION"], [2, "TABLES"],
    [0, "TABLE"], [2, "LAYER"], [70, 1], [0, "LAYER"], [5, "10"], [2, "0"], [70, 0], [62, 7], [6, "Continuous"], [0, "ENDTAB"],
    [0, "TABLE"], [2, "BLOCK_RECORD"], [70, 1], [0, "BLOCK_RECORD"], [5, "8B"], [100, "AcDbSymbolTableRecord"], [100, "AcDbBlockTableRecord"], [2, "TAG"], [0, "ENDTAB"],
    [0, "ENDSEC"],
    [0, "SECTION"], [2, "BLOCKS"], [0, "BLOCK"], [8, "0"], [2, "TAG"], [70, 0], [10, 0], [20, 0], [30, 0], [3, "TAG"], [0, "CIRCLE"], [8, "0"], [10, 0], [20, 0], [30, 0], [40, 1], [0, "ENDBLK"], [8, "0"], [0, "ENDSEC"],
    [0, "SECTION"], [2, "ENTITIES"], ...entities, [0, "ENDSEC"], [0, "EOF"]
  ]);

describe("MULTILEADER do DXF", () => {
  it("lê o contexto, as chamadas e as propriedades da entidade", () => {
    const codes = textMleader.map(([code]) => code);
    const values = textMleader.map(([, value]) => String(value));
    const data = readMleader(codes, values);

    expect(data).not.toBeNull();
    expect(data!.contentType).toBe(2);
    expect(data!.leaderType).toBe(1);
    expect(data!.charHeight).toBeCloseTo(2.5);
    expect(data!.arrowSize).toBeCloseTo(4);
    expect(data!.landingGap).toBeCloseTo(2);
    expect(data!.text?.content).toBe("Pilar P1\\PLinha 2");
    expect(data!.text?.location).toEqual({ x: 50, y: 50 });
    expect(data!.leaders).toHaveLength(1);
    expect(data!.leaders[0]!.lastPoint).toEqual({ x: 40, y: 48.75 });
    expect(data!.leaders[0]!.doglegLength).toBe(8);
    expect(data!.leaders[0]!.lines).toHaveLength(2);
    expect(data!.leaders[0]!.lines[0]!.vertices).toEqual([{ x: 0, y: 0 }, { x: -10, y: 10 }]);
  });

  it("importa a chamada com texto como objeto editável (Y para baixo, medidas em mm)", () => {
    const document = parseDxfDocument(file(textMleader));
    const entity = document.entities.find((item) => item.type === "annotation" && item.kind === "multileader");

    expect(entity).toBeDefined();
    if (entity?.type !== "annotation" || entity.kind !== "multileader") throw new Error("esperada chamada múltipla");

    expect(entity.roots).toHaveLength(1);
    const root = entity.roots[0]!;
    expect(root.joint).toEqual({ x: 40, y: -48.75 });
    expect(root.dogleg).toEqual({ x: 8, y: 0 });
    expect(root.lines).toHaveLength(2);
    expect(root.lines[0]![0]).toEqual({ x: 0, y: 0 });
    expect(root.lines[0]![1]).toEqual({ x: -10, y: -10 });
    expect(entity.content.kind).toBe("text");
    if (entity.content.kind === "text") {
      expect(entity.content.text).toBe("Pilar P1\nLinha 2");
      expect(entity.content.position).toEqual({ x: 50, y: -50 });
      expect(entity.content.height).toBeCloseTo(2.5 / 0.716, 3);
    }
    expect(entity.leaderType).toBe("straight");
    expect(entity.arrowType).toBe("arrow");
    expect(entity.arrowSize).toBeCloseTo(4);
    expect(entity.gap).toBeCloseTo(2);
  });

  it("importa a chamada com bloco no conteúdo pelo nome do registro de bloco", () => {
    const document = parseDxfDocument(file(blockMleader));
    const entity = document.entities.find((item) => item.type === "annotation" && item.kind === "multileader");

    if (entity?.type !== "annotation" || entity.kind !== "multileader") throw new Error("esperada chamada múltipla");

    expect(entity.content.kind).toBe("block");
    if (entity.content.kind === "block") {
      expect(entity.content.name).toBe("TAG");
      expect(entity.content.position).toEqual({ x: 100, y: -100 });
      expect(entity.content.scale).toBeCloseTo(2);
    }
    expect(entity.roots[0]!.joint).toEqual({ x: 110, y: -100 });
    expect(entity.roots[0]!.dogleg).toEqual({ x: -8, y: 0 });
    expect((document.blocks ?? []).some((block) => block.name === "TAG")).toBe(true);
  });

  it("ignora MULTILEADER sem linhas, avisando no relatório", () => {
    const empty: ReadonlyArray<Pair> = [[0, "MULTILEADER"], [8, "0"], [100, "AcDbMLeader"], [300, "CONTEXT_DATA{"], [40, 1], [301, "}"]];
    const document = parseDxfDocument(file(empty));

    expect(document.entities.filter((item) => item.type === "annotation")).toHaveLength(0);
  });
});
