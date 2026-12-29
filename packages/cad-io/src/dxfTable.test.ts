import { describe, expect, it } from "vitest";
import { parseDxfDocument } from "./index";
import { readAcadTable } from "./dxfTable";

type Pair = readonly [number, string | number];

const dxf = (pairs: ReadonlyArray<Pair>): string => pairs.map(([code, value]) => `${code}\n${value}`).join("\n") + "\n";

// Uma célula de texto no formato do ACAD_TABLE (tipo, mesclagem, tamanho, alinhamento e valor).
const cell = (text: string, options: Readonly<{ merged?: boolean; colSpan?: number; rowSpan?: number; height?: number; align?: number }> = {}): Pair[] => [
  [171, 1], [172, 0], [173, options.merged === true ? 1 : 0], [174, 0], [175, options.colSpan ?? 1], [176, options.rowSpan ?? 1], [91, 0], [178, 0], [145, 0],
  ...(options.align !== undefined ? ([[170, options.align]] as Pair[]) : []),
  [140, options.height ?? 2.5], [301, "CELL_VALUE"], [90, 4], [1, text], [302, text], [304, "ACVALUE_END"]
];

const table = (rows: number, columns: number, cells: ReadonlyArray<Pair[]>, direction: readonly [number, number] = [1, 0]): Pair[] => [
  [0, "ACAD_TABLE"], [5, "9A"], [100, "AcDbEntity"], [8, "0"], [100, "AcDbBlockReference"], [2, "*T1"], [10, 100], [20, 200], [30, 0],
  [100, "AcDbTable"], [280, 0], [342, "AB"], [343, "AC"], [11, direction[0]], [21, direction[1]], [31, 0], [90, 0], [91, rows], [92, columns], [93, 0], [94, 0], [95, 0], [96, 0],
  ...Array.from({ length: rows }, () => [141, 8] as Pair), ...Array.from({ length: columns }, () => [142, 40] as Pair),
  ...cells.flat()
];

const file = (entities: ReadonlyArray<Pair>): string =>
  dxf([
    [0, "SECTION"], [2, "HEADER"], [9, "$ACADVER"], [1, "AC1032"], [9, "$INSUNITS"], [70, 4], [0, "ENDSEC"],
    [0, "SECTION"], [2, "TABLES"], [0, "TABLE"], [2, "LAYER"], [70, 1], [0, "LAYER"], [5, "10"], [2, "0"], [70, 0], [62, 7], [6, "Continuous"], [0, "ENDTAB"], [0, "ENDSEC"],
    [0, "SECTION"], [2, "BLOCKS"], [0, "BLOCK"], [8, "0"], [2, "*T1"], [70, 1], [10, 0], [20, 0], [30, 0], [3, "*T1"], [0, "LINE"], [8, "0"], [10, 0], [20, 0], [30, 0], [11, 40], [21, 0], [31, 0], [0, "ENDBLK"], [8, "0"], [0, "ENDSEC"],
    [0, "SECTION"], [2, "ENTITIES"], ...entities, [0, "ENDSEC"], [0, "EOF"]
  ]);

describe("ACAD_TABLE do DXF", () => {
  it("lê dimensões, mesclagens, textos e alinhamento das células", () => {
    const pairs = table(2, 2, [cell("Título", { merged: true, colSpan: 2 }), cell(""), cell("A", { align: 5 }), cell("B")]);
    const data = readAcadTable(pairs.map(([code]) => code), pairs.map(([, value]) => String(value)));

    expect(data).not.toBeNull();
    expect(data!.rows).toBe(2);
    expect(data!.columns).toBe(2);
    expect(data!.rowHeights).toEqual([8, 8]);
    expect(data!.columnWidths).toEqual([40, 40]);
    expect(data!.cells.map((item) => item.text)).toEqual(["Título", "", "A", "B"]);
    expect(data!.cells[0]).toMatchObject({ merged: true, colSpan: 2, rowSpan: 1 });
    expect(data!.cells[2]!.align).toBe(5);
  });

  it("devolve null quando o número de células não fecha com linhas × colunas", () => {
    const pairs = table(2, 2, [cell("A"), cell("B"), cell("C")]);

    expect(readAcadTable(pairs.map(([code]) => code), pairs.map(([, value]) => String(value)))).toBeNull();
  });

  it("importa como tabela editável (Y para baixo, medidas em mm, mesclagem e giro)", () => {
    const document = parseDxfDocument(file(table(2, 2, [cell("Título\\PLinha 2", { merged: true, colSpan: 2 }), cell(""), cell("A", { align: 5 }), cell("B")])));
    const entity = document.entities.find((item) => item.type === "annotation" && item.kind === "gridTable");

    if (entity?.type !== "annotation" || entity.kind !== "gridTable") throw new Error("esperada tabela");

    expect(entity.position).toEqual({ x: 100, y: -200 });
    expect(entity.columnWidths).toEqual([40, 40]);
    expect(entity.rowHeights).toEqual([8, 8]);
    expect(entity.cells[0]![0]!.text).toBe("Título\nLinha 2");
    expect(entity.cells[1]![0]).toMatchObject({ text: "A", align: "middleCenter" });
    expect(entity.cells[1]![1]!.text).toBe("B");
    expect(entity.merges).toEqual([{ row: 0, col: 0, rowSpan: 1, colSpan: 2 }]);
    expect(entity.rotation).toBeUndefined();
    // O bloco anônimo da tabela não é mais necessário... mas continua no arquivo como definição; só não há inserção.
    expect(document.entities.some((item) => item.type === "block")).toBe(false);
  });

  it("gira a tabela pela direção horizontal do arquivo", () => {
    const document = parseDxfDocument(file(table(1, 1, [cell("X")], [0, 1])));
    const entity = document.entities.find((item) => item.type === "annotation" && item.kind === "gridTable");

    if (entity?.type !== "annotation" || entity.kind !== "gridTable") throw new Error("esperada tabela");

    // 90° anti-horário na tela = −π/2 no documento (Y para baixo).
    expect(Math.abs(entity.rotation ?? 0)).toBeCloseTo(Math.PI / 2, 6);
  });

  it("sem dados reconhecidos a tabela fica como bloco com o desenho do arquivo", () => {
    const document = parseDxfDocument(file(table(2, 2, [cell("A"), cell("B"), cell("C")])));

    expect(document.entities.some((item) => item.type === "annotation")).toBe(false);
    expect(document.entities.some((item) => item.type === "block")).toBe(true);
  });
});
