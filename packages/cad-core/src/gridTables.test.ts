import { describe, expect, it } from "vitest";
import {
  annotationPrimitives,
  autoFitGridTableColumns,
  clearGridTableRange,
  createGridTable,
  deleteGridTableColumns,
  deleteGridTableRows,
  entityBoundingBox,
  expandRangeToMerges,
  gridTableCell,
  gridTableCorners,
  gridTableOwner,
  gridTableSize,
  gridTableValues,
  insertGridTableColumns,
  insertGridTableRows,
  mergeGridTableCells,
  mirrorEntity,
  moveEntity,
  pasteGridTableValues,
  rotateEntity,
  scaleEntity,
  setGridTableCell,
  setGridTableColumnWidth,
  setGridTableRange,
  setGridTableRoles,
  setGridTableRowHeight,
  stretchEntity,
  unmergeGridTableCells,
  type GridTableEntity
} from "./index";

const table = (overrides: Partial<Parameters<typeof createGridTable>[0]> = {}): GridTableEntity =>
  createGridTable({ id: "t1", layerId: "layer_0", position: { x: 100, y: 200 }, rows: 4, columns: 3, textHeight: 2.5, ...overrides });

describe("tabela em grade (ACAD_TABLE)", () => {
  it("cria com linhas, colunas e células vazias", () => {
    const entity = table();

    expect(entity.kind).toBe("gridTable");
    expect(entity.rowHeights).toHaveLength(4);
    expect(entity.columnWidths).toHaveLength(3);
    expect(entity.cells).toHaveLength(4);
    expect(entity.cells.every((row) => row.length === 3 && row.every((cell) => cell.text === ""))).toBe(true);
    expect(entity.titleRow).toBe(false);
    expect(entity.merges).toEqual([]);
  });

  it("cria com título (linha mesclada na largura toda) e cabeçalho", () => {
    const entity = table({ titleRow: true, headerRow: true });

    expect(entity.titleRow).toBe(true);
    expect(entity.headerRow).toBe(true);
    expect(entity.merges).toEqual([{ row: 0, col: 0, rowSpan: 1, colSpan: 3 }]);
  });

  it("ignora título e cabeçalho que não cabem", () => {
    const entity = table({ rows: 1, titleRow: true, headerRow: true });

    expect(entity.titleRow).toBe(false);
    expect(entity.headerRow).toBe(false);
  });

  it("escreve o texto da célula e o desenha", () => {
    const entity = setGridTableCell(table(), 1, 2, { text: "Aço CA-50", bold: true });
    const parts = annotationPrimitives(entity);

    expect(gridTableCell(entity, 1, 2)).toMatchObject({ text: "Aço CA-50", bold: true });
    expect(parts.some((part) => part.type === "text" && part.content === "Aço CA-50")).toBe(true);
    expect(parts.some((part) => part.type === "line" || part.type === "polyline")).toBe(true);
  });

  it("ignora célula fora da grade", () => {
    const entity = table();

    expect(setGridTableCell(entity, 9, 0, { text: "x" })).toBe(entity);
    expect(setGridTableCell(entity, 0, -1, { text: "x" })).toBe(entity);
  });

  it("remove uma propriedade do formato quando o valor é indefinido", () => {
    const formatted = setGridTableCell(table(), 0, 0, { text: "A", bold: true });
    const plain = setGridTableCell(formatted, 0, 0, { bold: undefined });

    expect(gridTableCell(plain, 0, 0)).toEqual({ text: "A" });
  });

  it("aplica o formato a um intervalo e esvazia o texto", () => {
    const filled = setGridTableRange(table(), { row1: 0, col1: 0, row2: 1, col2: 1 }, { text: "x", color: "#ff0000" });

    expect(gridTableCell(filled, 1, 1)).toMatchObject({ text: "x", color: "#ff0000" });
    expect(gridTableCell(filled, 2, 2).text).toBe("");

    const cleared = clearGridTableRange(filled, { row1: 0, col1: 0, row2: 0, col2: 1 });

    expect(gridTableCell(cleared, 0, 1).text).toBe("");
    expect(gridTableCell(cleared, 0, 1).color).toBe("#ff0000");
    expect(gridTableCell(cleared, 1, 0).text).toBe("x");
  });

  describe("mesclagem", () => {
    it("mescla um intervalo e guarda o texto na célula dona", () => {
      const entity = setGridTableCell(table(), 1, 1, { text: "Texto" });
      const merged = mergeGridTableCells(entity, { row1: 1, col1: 0, row2: 2, col2: 1 })!;

      expect(merged.merges).toContainEqual({ row: 1, col: 0, rowSpan: 2, colSpan: 2 });
      expect(gridTableOwner(merged, 2, 1)).toEqual({ row: 1, col: 0 });
      // A dona estava vazia: herda a primeira célula com texto.
      expect(gridTableCell(merged, 1, 0).text).toBe("Texto");
      expect(gridTableValues(merged)[2]![1]).toBe("");
    });

    it("não mescla uma célula só", () => {
      expect(mergeGridTableCells(table(), { row1: 1, col1: 1, row2: 1, col2: 1 })).toBeNull();
    });

    it("amplia o intervalo até conter por inteiro as mesclagens tocadas", () => {
      const merged = mergeGridTableCells(table(), { row1: 0, col1: 0, row2: 1, col2: 1 })!;
      const range = expandRangeToMerges(merged, { row1: 1, col1: 1, row2: 2, col2: 2 });

      expect(range).toEqual({ row1: 0, col1: 0, row2: 2, col2: 2 });
    });

    it("escrever numa célula coberta escreve na dona", () => {
      const merged = mergeGridTableCells(table(), { row1: 0, col1: 0, row2: 0, col2: 2 })!;
      const edited = setGridTableCell(merged, 0, 2, { text: "Título" });

      expect(gridTableCell(edited, 0, 0).text).toBe("Título");
    });

    it("desfaz a mesclagem e devolve nulo quando não há", () => {
      const merged = mergeGridTableCells(table(), { row1: 0, col1: 0, row2: 0, col2: 2 })!;

      expect(unmergeGridTableCells(merged, 0, 1)!.merges).toEqual([]);
      expect(unmergeGridTableCells(table(), 0, 0)).toBeNull();
    });
  });

  describe("linhas e colunas", () => {
    it("insere linhas e colunas e desloca as mesclagens", () => {
      const merged = mergeGridTableCells(table(), { row1: 2, col1: 1, row2: 3, col2: 2 })!;
      const withRow = insertGridTableRows(merged, 0, 2);

      expect(withRow.rowHeights).toHaveLength(6);
      expect(withRow.cells).toHaveLength(6);
      expect(withRow.merges).toContainEqual({ row: 4, col: 1, rowSpan: 2, colSpan: 2 });

      const withColumn = insertGridTableColumns(merged, 0);

      expect(withColumn.columnWidths).toHaveLength(4);
      expect(withColumn.cells.every((row) => row.length === 4)).toBe(true);
      expect(withColumn.merges).toContainEqual({ row: 2, col: 2, rowSpan: 2, colSpan: 2 });
    });

    it("insere dentro de uma mesclagem alargando-a", () => {
      const merged = mergeGridTableCells(table(), { row1: 1, col1: 0, row2: 3, col2: 0 })!;
      const grown = insertGridTableRows(merged, 2);

      expect(grown.merges).toContainEqual({ row: 1, col: 0, rowSpan: 4, colSpan: 1 });
    });

    it("não insere acima do título e do cabeçalho", () => {
      const entity = table({ titleRow: true, headerRow: true });
      const grown = insertGridTableRows(entity, 0, 1);

      // A nova linha entra depois do título e do cabeçalho (linha 2).
      expect(grown.titleRow).toBe(true);
      expect(grown.headerRow).toBe(true);
      expect(grown.merges).toEqual([{ row: 0, col: 0, rowSpan: 1, colSpan: 3 }]);
      expect(grown.rowHeights).toHaveLength(5);
    });

    it("apaga linhas e colunas ajustando as mesclagens", () => {
      const merged = mergeGridTableCells(setGridTableCell(table(), 1, 1, { text: "M" }), { row1: 1, col1: 1, row2: 2, col2: 2 })!;
      const fewerRows = deleteGridTableRows(merged, 2)!;

      expect(fewerRows.rowHeights).toHaveLength(3);
      expect(fewerRows.merges).toEqual([{ row: 1, col: 1, rowSpan: 1, colSpan: 2 }]);

      // Apagar a linha da dona leva o texto para a nova dona.
      const droppedOwner = deleteGridTableRows(merged, 1)!;

      expect(droppedOwner.merges).toEqual([{ row: 1, col: 1, rowSpan: 1, colSpan: 2 }]);
      expect(gridTableCell(droppedOwner, 1, 1).text).toBe("M");

      const fewerColumns = deleteGridTableColumns(merged, 1)!;

      expect(fewerColumns.columnWidths).toHaveLength(2);
      expect(gridTableCell(fewerColumns, 1, 1).text).toBe("M");
    });

    it("descarta a mesclagem que fica com uma célula só", () => {
      const merged = mergeGridTableCells(table(), { row1: 1, col1: 0, row2: 2, col2: 0 })!;
      const result = deleteGridTableRows(merged, 2)!;

      expect(result.merges).toEqual([]);
    });

    it("recusa apagar todas as linhas ou colunas", () => {
      expect(deleteGridTableRows(table({ rows: 2 }), 0, 2)).toBeNull();
      expect(deleteGridTableColumns(table({ columns: 1 }), 0, 1)).toBeNull();
    });

    it("apagar a linha do título tira o título", () => {
      const result = deleteGridTableRows(table({ titleRow: true }), 0)!;

      expect(result.titleRow).toBe(false);
      expect(result.merges).toEqual([]);
    });

    it("liga e desliga o título e o cabeçalho", () => {
      const plain = table();
      const withTitle = setGridTableRoles(plain, { titleRow: true });

      expect(withTitle.titleRow).toBe(true);
      expect(withTitle.rowHeights).toHaveLength(5);
      expect(withTitle.merges).toContainEqual({ row: 0, col: 0, rowSpan: 1, colSpan: 3 });

      const withHeader = setGridTableRoles(withTitle, { headerRow: true });

      expect(withHeader.headerRow).toBe(true);
      expect(withHeader.rowHeights).toHaveLength(6);

      const back = setGridTableRoles(withHeader, { titleRow: false, headerRow: false });

      expect(back.titleRow).toBe(false);
      expect(back.headerRow).toBe(false);
      expect(back.rowHeights).toHaveLength(4);
    });
  });

  describe("medidas", () => {
    it("muda a largura da coluna e a altura da linha", () => {
      const entity = setGridTableRowHeight(setGridTableColumnWidth(table(), 1, 40), 2, 12);

      expect(entity.columnWidths[1]).toBe(40);
      expect(entity.rowHeights[2]).toBe(12);
    });

    it("recusa medidas inválidas", () => {
      const entity = table();

      expect(setGridTableColumnWidth(entity, 1, 0)).toBe(entity);
      expect(setGridTableRowHeight(entity, 9, 5)).toBe(entity);
    });

    it("cresce a linha quando o texto quebra e dá o tamanho total", () => {
      const narrow = setGridTableColumnWidth(table(), 0, 12);
      const long = setGridTableCell(narrow, 1, 0, { text: "Texto bem comprido que precisa quebrar em linhas" });

      expect(gridTableSize(long).height).toBeGreaterThan(gridTableSize(narrow).height);
      expect(gridTableSize(long).width).toBeCloseTo(narrow.columnWidths.reduce((sum, value) => sum + value, 0), 9);
    });

    it("ajusta a largura das colunas ao texto", () => {
      const filled = setGridTableCell(setGridTableCell(table(), 1, 0, { text: "x" }), 2, 0, { text: "Descrição longa da peça" });
      const fitted = autoFitGridTableColumns(filled);

      expect(fitted.columnWidths[0]).toBeGreaterThan(filled.columnWidths[0]! * 0.5);
      // Coluna sem texto não muda.
      expect(fitted.columnWidths[1]).toBe(filled.columnWidths[1]);
    });
  });

  describe("colar dados", () => {
    it("preenche a partir de uma célula e cresce a tabela", () => {
      const pasted = pasteGridTableValues(table({ rows: 2, columns: 2 }), 1, 1, [["a", "b", "c"], ["d", "e", "f"]]);

      expect(pasted.rowHeights).toHaveLength(3);
      expect(pasted.columnWidths).toHaveLength(4);
      expect(gridTableCell(pasted, 1, 1).text).toBe("a");
      expect(gridTableCell(pasted, 2, 3).text).toBe("f");
      expect(gridTableCell(pasted, 0, 0).text).toBe("");
    });

    it("ignora uma grade vazia", () => {
      const entity = table();

      expect(pasteGridTableValues(entity, 0, 0, [])).toBe(entity);
      expect(pasteGridTableValues(entity, 0, 0, [[]])).toBe(entity);
    });
  });

  describe("transformações", () => {
    it("move", () => {
      const moved = moveEntity(table(), { x: 5, y: -5 }) as GridTableEntity;

      expect(moved.position).toEqual({ x: 105, y: 195 });
    });

    it("gira em torno de um pivô e dá os cantos girados", () => {
      const entity = table();
      const { width, height } = gridTableSize(entity);
      const rotated = rotateEntity(entity, entity.position, Math.PI / 2) as GridTableEntity;

      expect(rotated.rotation).toBeCloseTo(Math.PI / 2, 9);
      expect(rotated.position.x).toBeCloseTo(entity.position.x, 9);

      const corners = gridTableCorners(rotated);

      // O canto superior direito (largura, 0) girou 90° para baixo do canto de partida.
      expect(corners[1]!.x).toBeCloseTo(entity.position.x, 6);
      expect(corners[1]!.y).toBeCloseTo(entity.position.y + width, 6);
      expect(corners[3]!.x).toBeCloseTo(entity.position.x - height, 6);
    });

    it("escala as medidas e os textos", () => {
      const entity = table();
      const scaled = scaleEntity(entity, entity.position, 2) as GridTableEntity;

      expect(scaled.columnWidths[0]).toBeCloseTo(entity.columnWidths[0]! * 2, 9);
      expect(scaled.data.textHeight).toBeCloseTo(entity.data.textHeight * 2, 9);
      expect(scaled.position.x).toBeCloseTo(entity.position.x, 6);
      expect(gridTableSize(scaled).width).toBeCloseTo(gridTableSize(entity).width * 2, 6);
    });

    it("espelha sem inverter o texto e preservando a caixa ocupada", () => {
      const entity = setGridTableCell(table(), 0, 0, { text: "A" });
      const before = entityBoundingBox(entity);
      const mirrored = mirrorEntity(entity, { x: 0, y: 0 }, { x: 0, y: 100 }) as GridTableEntity;
      const after = entityBoundingBox(mirrored);

      expect(after.minX).toBeCloseTo(-before.maxX, 6);
      expect(after.maxX).toBeCloseTo(-before.minX, 6);
      expect(after.minY).toBeCloseTo(before.minY, 6);
      expect(annotationPrimitives(mirrored).some((part) => part.type === "text" && part.content === "A" && (part.rotation ?? 0) === 0)).toBe(true);
    });

    it("estica movendo o canto quando ele está na janela", () => {
      const entity = table();
      const moved = stretchEntity(entity, { minX: 90, minY: 190, maxX: 110, maxY: 210 }, { x: 7, y: 0 }) as GridTableEntity;
      const ignored = stretchEntity(entity, { minX: 0, minY: 0, maxX: 10, maxY: 10 }, { x: 7, y: 0 });

      expect(moved.position).toEqual({ x: 107, y: 200 });
      expect(ignored).toBe(entity);
    });
  });

  it("calcula a caixa pelos cantos da tabela", () => {
    const entity = table();
    const { width, height } = gridTableSize(entity);
    const box = entityBoundingBox(entity);

    expect(box.minX).toBeLessThanOrEqual(100);
    expect(box.maxX).toBeGreaterThanOrEqual(100 + width - 1e-6);
    expect(box.maxY).toBeGreaterThanOrEqual(200 + height - 1e-6);
  });

  it("serializa em JSON e volta igual", () => {
    const entity = mergeGridTableCells(setGridTableCell(table({ titleRow: true }), 1, 1, { text: "ç", align: "middleRight", fill: "#eeeeee" }), { row1: 2, col1: 0, row2: 3, col2: 0 })!;

    expect(JSON.parse(JSON.stringify(entity))).toEqual(entity);
  });
});
