import { describe, expect, it } from "vitest";
import {
  cellTextHeight,
  gridTableCellAt,
  gridTableLayout,
  gridTableShapes,
  normalizeGridMerges,
  tableAlignOf,
  tableAlignParts,
  wrapCellText,
  type GridTableInput,
  type GridTableRoleStyle
} from "./gridTable";

const role = (extra: Partial<GridTableRoleStyle> = {}): GridTableRoleStyle => ({ textHeight: 2.5, align: "middleLeft", bold: false, ...extra });

const table = (extra: Partial<GridTableInput> = {}): GridTableInput => ({
  position: { x: 10, y: 20 },
  columnWidths: [40, 20],
  rowHeights: [8, 8, 8],
  cells: [
    [{ text: "Item" }, { text: "Qtd" }],
    [{ text: "Parafuso" }, { text: "10" }],
    [{ text: "Porca" }, { text: "10" }]
  ],
  merges: [],
  marginX: 1.5,
  marginY: 1,
  titleRow: false,
  headerRow: false,
  title: role({ textHeight: 4, align: "middleCenter", bold: true }),
  header: role({ bold: true, align: "middleCenter" }),
  data: role(),
  outerBorder: true,
  innerBorder: true,
  ...extra
});

describe("wrapCellText", () => {
  it("mantém o texto curto em uma linha", () => {
    expect(wrapCellText("Porca", 40, 2.5)).toEqual(["Porca"]);
  });

  it("quebra nas palavras quando passa da largura", () => {
    expect(wrapCellText("parafuso sextavado aço carbono zincado", 30, 2.5).length).toBeGreaterThan(1);
  });

  it("respeita quebras explícitas e linhas vazias", () => {
    expect(wrapCellText("a\n\nb", 100, 2.5)).toEqual(["a", "", "b"]);
  });

  it("corta palavra maior que a célula por caractere", () => {
    const lines = wrapCellText("abcdefghijklmnopqrstuvwxyz", 10, 2.5);

    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join("")).toBe("abcdefghijklmnopqrstuvwxyz");
  });

  it("altura do texto cresce com as linhas", () => {
    expect(cellTextHeight(1, 2.5)).toBe(2.5);
    expect(cellTextHeight(3, 2.5)).toBeCloseTo(2.5 + 2 * 1.4 * 2.5, 9);
  });
});

describe("normalizeGridMerges", () => {
  it("descarta mesclagens inválidas, de uma célula e sobrepostas", () => {
    const merges = normalizeGridMerges(
      [
        { row: 0, col: 0, rowSpan: 1, colSpan: 2 },
        { row: 0, col: 1, rowSpan: 2, colSpan: 1 },
        { row: 5, col: 0, rowSpan: 1, colSpan: 2 },
        { row: 2, col: 1, rowSpan: 1, colSpan: 1 },
        { row: 1, col: 0, rowSpan: 9, colSpan: 9 }
      ],
      3,
      3
    );

    expect(merges).toEqual([{ row: 0, col: 0, rowSpan: 1, colSpan: 2 }, { row: 1, col: 0, rowSpan: 2, colSpan: 3 }]);
  });
});

describe("gridTableLayout", () => {
  it("soma larguras e alturas", () => {
    const layout = gridTableLayout(table());

    expect(layout.width).toBe(60);
    expect(layout.height).toBe(24);
    expect(layout.columnX).toEqual([0, 40, 60]);
    expect(layout.rowY).toEqual([0, 8, 16, 24]);
    expect(layout.cells).toHaveLength(6);
  });

  it("a linha cresce para caber o texto quebrado", () => {
    const layout = gridTableLayout(table({ cells: [[{ text: "um texto bem comprido que precisa quebrar em várias linhas" }, { text: "x" }]], columnWidths: [30, 20], rowHeights: [8] }));

    expect(layout.rowHeights[0]).toBeGreaterThan(8);
    expect(layout.cells[0]!.text).toContain("\n");
  });

  it("não encolhe a altura mínima", () => {
    expect(gridTableLayout(table({ rowHeights: [20, 8, 8] })).rowHeights[0]).toBe(20);
  });

  it("célula mesclada na horizontal soma as larguras", () => {
    const layout = gridTableLayout(table({ merges: [{ row: 0, col: 0, rowSpan: 1, colSpan: 2 }] }));
    const owner = layout.cells.find((cell) => cell.row === 0)!;

    expect(layout.cells).toHaveLength(5);
    expect(owner.width).toBe(60);
    expect(owner.colSpan).toBe(2);
  });

  it("mesclada na vertical que precisa de mais altura aumenta a última linha", () => {
    const layout = gridTableLayout(
      table({
        columnWidths: [20, 20],
        rowHeights: [6, 6],
        cells: [[{ text: "um texto comprido que ocupa muitas linhas dentro da célula" }, { text: "" }], [{ text: "" }, { text: "" }]],
        merges: [{ row: 0, col: 0, rowSpan: 2, colSpan: 1 }]
      })
    );
    const owner = layout.cells.find((cell) => cell.row === 0 && cell.col === 0)!;

    expect(owner.height).toBeGreaterThan(12);
    expect(layout.rowHeights[1]).toBeGreaterThan(6);
  });

  it("título e cabeçalho usam o formato dos papéis", () => {
    const layout = gridTableLayout(table({ titleRow: true, headerRow: true }));
    const [title, header, data] = [layout.cells[0]!, layout.cells[2]!, layout.cells[4]!];

    expect(title.textHeight).toBe(4);
    expect(title.bold).toBe(true);
    expect(header.bold).toBe(true);
    expect(data.bold).toBe(false);
    expect(data.align).toBe("middleLeft");
  });

  it("a célula sobrescreve o formato do papel", () => {
    const layout = gridTableLayout(table({ cells: [[{ text: "X", align: "bottomRight", textHeight: 5, bold: true, color: "#ff0000", fill: "#eeeeee" }]], columnWidths: [30], rowHeights: [10] }));
    const cell = layout.cells[0]!;

    expect(cell).toMatchObject({ align: "bottomRight", textHeight: 5, bold: true, color: "#ff0000", fill: "#eeeeee" });
  });
});

describe("gridTableShapes", () => {
  it("desenha as bordas externas e internas sem repetir trechos", () => {
    const shapes = gridTableShapes(table());
    const lines = shapes.filter((shape) => shape.kind === "line");

    // 4 linhas horizontais (3 linhas + 1) e 3 verticais (2 colunas + 1), cada uma de uma peça só.
    expect(lines).toHaveLength(7);
    expect(shapes.filter((shape) => shape.kind === "text")).toHaveLength(6);
  });

  it("não desenha a divisão interna de células mescladas", () => {
    const merged = gridTableShapes(table({ merges: [{ row: 0, col: 0, rowSpan: 1, colSpan: 2 }] }));
    const lines = merged.filter((shape) => shape.kind === "line");

    // A vertical entre as duas colunas passa a ter duas peças (sem a primeira linha mesclada)... uma só, da linha 1 em diante.
    const verticals = lines.filter((shape) => shape.kind === "line" && Math.abs(shape.start.x - shape.end.x) < 1e-9 && Math.abs(shape.start.x - 50) < 1e-9);

    expect(verticals).toHaveLength(1);
    if (verticals[0]?.kind === "line") expect(Math.abs(verticals[0].end.y - verticals[0].start.y)).toBeCloseTo(16, 9);
  });

  it("sem borda interna só sobra o contorno", () => {
    const lines = gridTableShapes(table({ innerBorder: false })).filter((shape) => shape.kind === "line");

    expect(lines).toHaveLength(4);
    expect(gridTableShapes(table({ innerBorder: false, outerBorder: false })).filter((shape) => shape.kind === "line")).toHaveLength(0);
  });

  it("fundos viram polígonos preenchidos com a cor", () => {
    const filled = gridTableShapes(table({ cells: [[{ text: "A", fill: "#ffee00" }]], columnWidths: [20], rowHeights: [8] }));
    const fill = filled.find((shape) => shape.kind === "polygon");

    expect(fill).toMatchObject({ kind: "polygon", filled: true, color: "#ffee00" });
  });

  it("o texto fica dentro da célula conforme o alinhamento", () => {
    const left = gridTableShapes(table({ cells: [[{ text: "A", align: "middleLeft" }]], columnWidths: [20], rowHeights: [8] })).find((shape) => shape.kind === "text");
    const right = gridTableShapes(table({ cells: [[{ text: "A", align: "bottomRight" }]], columnWidths: [20], rowHeights: [8] })).find((shape) => shape.kind === "text");
    const center = gridTableShapes(table({ cells: [[{ text: "A", align: "topCenter" }]], columnWidths: [20], rowHeights: [8] })).find((shape) => shape.kind === "text");

    expect(left).toMatchObject({ position: { x: 11.5, y: 24 }, horizontalAlign: "left", verticalAlign: "middle" });
    expect(right).toMatchObject({ position: { x: 28.5, y: 27 }, horizontalAlign: "right", verticalAlign: "bottom" });
    expect(center).toMatchObject({ position: { x: 20, y: 21 }, horizontalAlign: "center", verticalAlign: "top" });
  });

  it("girar a tabela leva todos os pontos em torno do canto", () => {
    const shapes = gridTableShapes(table({ rotation: Math.PI / 2, innerBorder: false, outerBorder: true }));
    const horizontals = shapes.filter((shape) => shape.kind === "line" && Math.abs(shape.start.x - shape.end.x) < 1e-9);
    const text = shapes.find((shape) => shape.kind === "text");

    // Girada 90°: o que era horizontal vira vertical e a tabela cresce para a esquerda e para baixo.
    expect(horizontals.length).toBe(2);
    expect(text && text.kind === "text" && text.rotation).toBeCloseTo(Math.PI / 2, 9);
    expect(Math.max(...shapes.flatMap((shape) => (shape.kind === "line" ? [shape.start.x, shape.end.x] : [])))).toBeCloseTo(10, 9);
  });

  it("acha a célula sob um ponto, também com a tabela girada", () => {
    const input = table({ rotation: Math.PI / 2 });
    const layout = gridTableLayout(input);

    // Girada 90° o eixo x local aponta para baixo no mundo (x local = y mundo - 20).
    expect(gridTableCellAt(input, layout, { x: 5, y: 20 + 45 })?.col).toBe(1);
    expect(gridTableCellAt(input, layout, { x: -100, y: -100 })).toBeNull();
    expect(gridTableCellAt(table(), gridTableLayout(table()), { x: 12, y: 40 })?.row).toBe(2);
  });

  it("converte o alinhamento nas duas partes e de volta", () => {
    expect(tableAlignParts("bottomRight")).toEqual({ vertical: "bottom", horizontal: "right" });
    expect(tableAlignOf("middle", "center")).toBe("middleCenter");
  });
});
