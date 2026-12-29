import {
  estimateTextLineWidth,
  gridTableLayout,
  gridTableShapes,
  normalizeGridMerges,
  TEXT_CHAR_WIDTH_RATIO,
  type AnnotationShape,
  type GridTableCell,
  type GridTableLayout,
  type GridTableMerge,
  type GridTableRoleStyle,
  type Point2D
} from "@cad-web/cad-geometry";
import type { BaseEntity } from "./index";

/**
 * Tabela em grade (ACAD_TABLE do AutoCAD): linhas e colunas com texto, células mescladas, título, cabeçalho e bordas.
 * A entidade guarda os dados; o desenho é sempre derivado (`annotationPrimitives`), como nas demais anotações. As
 * alturas de linha pedidas são mínimas: o texto da célula (que quebra pela largura) aumenta a linha quando precisa.
 */

export type GridTableEntity = BaseEntity & Readonly<{
  type: "annotation";
  kind: "gridTable";
  // Canto superior esquerdo.
  position: Point2D;
  // Giro em radianos em torno do canto superior esquerdo; ausente = 0.
  rotation?: number;
  columnWidths: ReadonlyArray<number>;
  // Alturas mínimas das linhas.
  rowHeights: ReadonlyArray<number>;
  // Linhas × colunas, sempre completas (célula vazia = texto vazio).
  cells: ReadonlyArray<ReadonlyArray<GridTableCell>>;
  merges: ReadonlyArray<GridTableMerge>;
  marginX: number;
  marginY: number;
  titleRow: boolean;
  headerRow: boolean;
  title: GridTableRoleStyle;
  header: GridTableRoleStyle;
  data: GridTableRoleStyle;
  outerBorder: boolean;
  innerBorder: boolean;
}>;

export type CellRange = Readonly<{ row1: number; col1: number; row2: number; col2: number }>;

export const MIN_GRID_ROWS = 1;
export const MIN_GRID_COLUMNS = 1;

const EMPTY_CELL: GridTableCell = { text: "" };

// ------------------------------------------------------------------------------------------------
// Criação
// ------------------------------------------------------------------------------------------------

export type GridTableCreateOptions = Readonly<{
  id: string;
  layerId: string;
  position: Point2D;
  rows: number;
  columns: number;
  textHeight: number;
  columnWidth?: number;
  rowHeight?: number;
  titleRow?: boolean;
  headerRow?: boolean;
  color?: string;
}>;

/** Estilos padrão (título, cabeçalho e dados) a partir da altura do texto. */
export function defaultGridTableStyles(textHeight: number): Readonly<{ title: GridTableRoleStyle; header: GridTableRoleStyle; data: GridTableRoleStyle; marginX: number; marginY: number }> {
  return {
    title: { textHeight: textHeight * 1.2, align: "middleCenter", bold: true },
    header: { textHeight, align: "middleCenter", bold: true },
    data: { textHeight, align: "middleLeft", bold: false },
    marginX: textHeight * 0.6,
    marginY: textHeight * 0.5
  };
}

export function createGridTable(options: GridTableCreateOptions): GridTableEntity {
  const rows = Math.max(MIN_GRID_ROWS, Math.trunc(options.rows));
  const columns = Math.max(MIN_GRID_COLUMNS, Math.trunc(options.columns));
  const styles = defaultGridTableStyles(options.textHeight);
  const rowHeight = options.rowHeight ?? options.textHeight * 2.4;
  const titleRow = options.titleRow === true && rows > 1;
  const headerRow = options.headerRow === true && rows > (titleRow ? 2 : 1);

  return {
    id: options.id,
    type: "annotation",
    kind: "gridTable",
    layerId: options.layerId,
    position: options.position,
    columnWidths: Array.from({ length: columns }, () => options.columnWidth ?? options.textHeight * 10),
    rowHeights: Array.from({ length: rows }, () => rowHeight),
    cells: Array.from({ length: rows }, () => Array.from({ length: columns }, () => EMPTY_CELL)),
    merges: titleRow && columns > 1 ? [{ row: 0, col: 0, rowSpan: 1, colSpan: columns }] : [],
    titleRow,
    headerRow,
    outerBorder: true,
    innerBorder: true,
    ...styles,
    ...(options.color !== undefined ? { color: options.color } : {})
  };
}

// ------------------------------------------------------------------------------------------------
// Disposição e desenho
// ------------------------------------------------------------------------------------------------

const layoutCache = new WeakMap<GridTableEntity, GridTableLayout>();

/** A disposição calculada (alturas reais e células), guardada por entidade. */
export function gridTableLayoutOf(entity: GridTableEntity): GridTableLayout {
  let layout = layoutCache.get(entity);

  if (layout === undefined) {
    layout = gridTableLayout(entity);
    layoutCache.set(entity, layout);
  }

  return layout;
}

export function gridTableEntityShapes(entity: GridTableEntity): AnnotationShape[] {
  return gridTableShapes(entity, gridTableLayoutOf(entity));
}

/** Tamanho total da tabela (largura e altura reais, no sistema da própria tabela). */
export function gridTableSize(entity: GridTableEntity): Readonly<{ width: number; height: number }> {
  const layout = gridTableLayoutOf(entity);

  return { width: layout.width, height: layout.height };
}

/** Os quatro cantos da tabela no mundo (com o giro), a começar pelo superior esquerdo, no sentido horário. */
export function gridTableCorners(entity: GridTableEntity): ReadonlyArray<Point2D> {
  const { width, height } = gridTableSize(entity);
  const rotation = entity.rotation ?? 0;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const at = (x: number, y: number): Point2D => ({ x: entity.position.x + x * cos - y * sin, y: entity.position.y + x * sin + y * cos });

  return [at(0, 0), at(width, 0), at(width, height), at(0, height)];
}

// ------------------------------------------------------------------------------------------------
// Células
// ------------------------------------------------------------------------------------------------

function mergeOwning(table: GridTableEntity, row: number, col: number): GridTableMerge | undefined {
  const merges = normalizeGridMerges(table.merges, table.rowHeights.length, table.columnWidths.length);

  return merges.find((merge) => row >= merge.row && row < merge.row + merge.rowSpan && col >= merge.col && col < merge.col + merge.colSpan);
}

/** A célula dona de (row, col): a própria, ou o canto superior esquerdo da mesclagem que a cobre. */
export function gridTableOwner(table: GridTableEntity, row: number, col: number): Readonly<{ row: number; col: number }> {
  const merge = mergeOwning(table, row, col);

  return merge === undefined ? { row, col } : { row: merge.row, col: merge.col };
}

export function gridTableCell(table: GridTableEntity, row: number, col: number): GridTableCell {
  return table.cells[row]?.[col] ?? EMPTY_CELL;
}

/** Textos da tabela como grade de cadeias (a célula coberta por uma mesclada fica vazia). */
export function gridTableValues(table: GridTableEntity): string[][] {
  return table.rowHeights.map((_, row) =>
    table.columnWidths.map((__, col) => {
      const owner = gridTableOwner(table, row, col);

      return owner.row === row && owner.col === col ? gridTableCell(table, row, col).text : "";
    })
  );
}

function replaceCell(table: GridTableEntity, row: number, col: number, cell: GridTableCell): GridTableEntity {
  return { ...table, cells: table.cells.map((cells, r) => (r === row ? cells.map((existing, c) => (c === col ? cell : existing)) : cells)) };
}

/** Altera o conteúdo ou o formato de uma célula (numa mesclada, vale a célula dona). */
export function setGridTableCell(table: GridTableEntity, row: number, col: number, patch: Partial<GridTableCell>): GridTableEntity {
  if (row < 0 || col < 0 || row >= table.rowHeights.length || col >= table.columnWidths.length) return table;

  const owner = gridTableOwner(table, row, col);
  const current = gridTableCell(table, owner.row, owner.col);
  const next: Record<string, unknown> = { ...current };

  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete next[key];
    else next[key] = value;
  }

  return replaceCell(table, owner.row, owner.col, next as unknown as GridTableCell);
}

/** Aplica o mesmo ajuste a todas as células de um intervalo (as cobertas por mescladas vão para a dona). */
export function setGridTableRange(table: GridTableEntity, range: CellRange, patch: Partial<GridTableCell>): GridTableEntity {
  const done = new Set<string>();
  let result = table;

  for (let row = Math.min(range.row1, range.row2); row <= Math.max(range.row1, range.row2); row += 1) {
    for (let col = Math.min(range.col1, range.col2); col <= Math.max(range.col1, range.col2); col += 1) {
      const owner = gridTableOwner(result, row, col);
      const key = `${owner.row}:${owner.col}`;

      if (done.has(key)) continue;

      done.add(key);
      result = setGridTableCell(result, owner.row, owner.col, patch);
    }
  }

  return result;
}

/** Esvazia o texto das células do intervalo (mantém o formato). */
export function clearGridTableRange(table: GridTableEntity, range: CellRange): GridTableEntity {
  return setGridTableRange(table, range, { text: "" });
}

// ------------------------------------------------------------------------------------------------
// Mesclagem
// ------------------------------------------------------------------------------------------------

function normalizeRange(table: GridTableEntity, range: CellRange): CellRange {
  const rows = table.rowHeights.length;
  const columns = table.columnWidths.length;

  return {
    row1: Math.max(0, Math.min(range.row1, range.row2)),
    col1: Math.max(0, Math.min(range.col1, range.col2)),
    row2: Math.min(rows - 1, Math.max(range.row1, range.row2)),
    col2: Math.min(columns - 1, Math.max(range.col1, range.col2))
  };
}

/** O intervalo ampliado até conter por inteiro as células mescladas que ele toca. */
export function expandRangeToMerges(table: GridTableEntity, range: CellRange): CellRange {
  let current = normalizeRange(table, range);
  const merges = normalizeGridMerges(table.merges, table.rowHeights.length, table.columnWidths.length);
  let changed = true;

  while (changed) {
    changed = false;

    for (const merge of merges) {
      const touches = merge.row <= current.row2 && merge.row + merge.rowSpan - 1 >= current.row1 && merge.col <= current.col2 && merge.col + merge.colSpan - 1 >= current.col1;

      if (!touches) continue;

      const next = {
        row1: Math.min(current.row1, merge.row),
        col1: Math.min(current.col1, merge.col),
        row2: Math.max(current.row2, merge.row + merge.rowSpan - 1),
        col2: Math.max(current.col2, merge.col + merge.colSpan - 1)
      };

      if (next.row1 !== current.row1 || next.col1 !== current.col1 || next.row2 !== current.row2 || next.col2 !== current.col2) {
        current = next;
        changed = true;
      }
    }
  }

  return current;
}

/** Mescla o intervalo numa célula só (a primeira com texto fica de dona); null com uma célula só. */
export function mergeGridTableCells(table: GridTableEntity, range: CellRange): GridTableEntity | null {
  const area = expandRangeToMerges(table, range);
  const rowSpan = area.row2 - area.row1 + 1;
  const colSpan = area.col2 - area.col1 + 1;

  if (rowSpan * colSpan < 2) return null;

  const inside = (merge: GridTableMerge) => merge.row >= area.row1 && merge.row + merge.rowSpan - 1 <= area.row2 && merge.col >= area.col1 && merge.col + merge.colSpan - 1 <= area.col2;
  let owner = gridTableCell(table, area.row1, area.col1);

  // O dono é o canto superior esquerdo; se ele está vazio, herda a primeira célula com texto.
  if (owner.text === "") {
    outer: for (let row = area.row1; row <= area.row2; row += 1) {
      for (let col = area.col1; col <= area.col2; col += 1) {
        const candidate = gridTableCell(table, row, col);

        if (candidate.text !== "") {
          owner = candidate;
          break outer;
        }
      }
    }
  }

  let result: GridTableEntity = { ...table, merges: [...table.merges.filter((merge) => !inside(merge)), { row: area.row1, col: area.col1, rowSpan, colSpan }] };

  for (let row = area.row1; row <= area.row2; row += 1) {
    for (let col = area.col1; col <= area.col2; col += 1) {
      result = replaceCell(result, row, col, row === area.row1 && col === area.col1 ? owner : EMPTY_CELL);
    }
  }

  return result;
}

/** Desfaz a mesclagem que cobre a célula (o texto fica na célula dona); null quando não há mesclagem. */
export function unmergeGridTableCells(table: GridTableEntity, row: number, col: number): GridTableEntity | null {
  const merge = mergeOwning(table, row, col);

  if (merge === undefined) return null;

  return { ...table, merges: table.merges.filter((item) => !(item.row === merge.row && item.col === merge.col)) };
}

// ------------------------------------------------------------------------------------------------
// Linhas e colunas
// ------------------------------------------------------------------------------------------------

/** Linhas especiais no topo (título e cabeçalho): nada se insere acima delas. */
function specialRows(table: GridTableEntity): number {
  return (table.titleRow ? 1 : 0) + (table.headerRow ? 1 : 0);
}

/** Insere linhas vazias antes de `index` (0 a número de linhas); a altura vem da linha vizinha. */
export function insertGridTableRows(table: GridTableEntity, index: number, count = 1): GridTableEntity {
  const rows = table.rowHeights.length;
  const at = Math.max(Math.min(Math.trunc(index), rows), Math.min(specialRows(table), rows));
  const amount = Math.max(1, Math.trunc(count));
  const columns = table.columnWidths.length;
  const reference = table.rowHeights[Math.min(Math.max(at - 1, specialRows(table)), rows - 1)] ?? table.rowHeights[rows - 1] ?? 0;

  return {
    ...table,
    rowHeights: [...table.rowHeights.slice(0, at), ...Array.from({ length: amount }, () => reference), ...table.rowHeights.slice(at)],
    cells: [...table.cells.slice(0, at), ...Array.from({ length: amount }, () => Array.from({ length: columns }, () => EMPTY_CELL)), ...table.cells.slice(at)],
    merges: table.merges.map((merge) => {
      if (merge.row >= at) return { ...merge, row: merge.row + amount };
      if (merge.row + merge.rowSpan > at) return { ...merge, rowSpan: merge.rowSpan + amount };

      return merge;
    })
  };
}

/** Insere colunas vazias antes de `index`; a largura vem da coluna vizinha. */
export function insertGridTableColumns(table: GridTableEntity, index: number, count = 1): GridTableEntity {
  const columns = table.columnWidths.length;
  const at = Math.max(0, Math.min(Math.trunc(index), columns));
  const amount = Math.max(1, Math.trunc(count));
  const reference = table.columnWidths[Math.min(Math.max(at - 1, 0), columns - 1)] ?? 0;

  return {
    ...table,
    columnWidths: [...table.columnWidths.slice(0, at), ...Array.from({ length: amount }, () => reference), ...table.columnWidths.slice(at)],
    cells: table.cells.map((cells) => [...cells.slice(0, at), ...Array.from({ length: amount }, () => EMPTY_CELL), ...cells.slice(at)]),
    merges: table.merges.map((merge) => {
      if (merge.col >= at) return { ...merge, col: merge.col + amount };
      if (merge.col + merge.colSpan > at) return { ...merge, colSpan: merge.colSpan + amount };

      return merge;
    })
  };
}

type Axis = "row" | "column";

/** Remove linhas ou colunas, ajustando as mesclagens (a dona que some passa o conteúdo à próxima célula coberta). */
function deleteLines(table: GridTableEntity, axis: Axis, from: number, count: number): GridTableEntity | null {
  const total = axis === "row" ? table.rowHeights.length : table.columnWidths.length;
  const start = Math.max(0, Math.trunc(from));
  const end = Math.min(total, start + Math.max(1, Math.trunc(count)));

  if (start >= total || end - start >= total) return null;

  const removed = end - start;
  let cells = table.cells.map((row) => [...row]);
  const merges: GridTableMerge[] = [];

  for (const merge of normalizeGridMerges(table.merges, table.rowHeights.length, table.columnWidths.length)) {
    const origin = axis === "row" ? merge.row : merge.col;
    const span = axis === "row" ? merge.rowSpan : merge.colSpan;
    const last = origin + span;
    const overlap = Math.max(0, Math.min(last, end) - Math.max(origin, start));
    const newSpan = span - overlap;

    if (newSpan <= 0) continue;

    const newOrigin = origin >= end ? origin - removed : Math.min(origin, start);

    // A dona estava no trecho removido: o conteúdo dela vai para a nova dona.
    if (origin >= start && origin < end) {
      // A parte que sobra da mesclagem começa na primeira linha (ou coluna) depois do trecho removido.
      const target = axis === "row" ? { row: end, col: merge.col } : { row: merge.row, col: end };

      cells[target.row] = cells[target.row]!.map((cell, c) => (c === target.col ? (table.cells[merge.row]?.[merge.col] ?? EMPTY_CELL) : cell));
    }

    const next = axis === "row" ? { ...merge, row: newOrigin, rowSpan: newSpan } : { ...merge, col: newOrigin, colSpan: newSpan };

    if (next.rowSpan * next.colSpan >= 2) merges.push(next);
  }

  if (axis === "row") {
    cells = cells.filter((_, row) => row < start || row >= end);
  } else {
    cells = cells.map((row) => row.filter((_, col) => col < start || col >= end));
  }

  // Apagar a linha do título ou do cabeçalho tira esse papel.
  const titleGone = axis === "row" && table.titleRow && start === 0;
  const headerIndex = table.titleRow ? 1 : 0;
  const headerGone = axis === "row" && table.headerRow && start <= headerIndex && end > headerIndex;

  return {
    ...table,
    cells,
    merges,
    rowHeights: axis === "row" ? table.rowHeights.filter((_, row) => row < start || row >= end) : table.rowHeights,
    columnWidths: axis === "column" ? table.columnWidths.filter((_, col) => col < start || col >= end) : table.columnWidths,
    titleRow: titleGone ? false : table.titleRow,
    headerRow: headerGone ? false : table.headerRow
  };
}

/** Apaga linhas; null quando sobraria nenhuma. */
export function deleteGridTableRows(table: GridTableEntity, from: number, count = 1): GridTableEntity | null {
  return deleteLines(table, "row", from, count);
}

/** Apaga colunas; null quando sobraria nenhuma. */
export function deleteGridTableColumns(table: GridTableEntity, from: number, count = 1): GridTableEntity | null {
  return deleteLines(table, "column", from, count);
}

export function setGridTableColumnWidth(table: GridTableEntity, column: number, width: number): GridTableEntity {
  if (column < 0 || column >= table.columnWidths.length || !(width > 0)) return table;

  return { ...table, columnWidths: table.columnWidths.map((value, index) => (index === column ? width : value)) };
}

export function setGridTableRowHeight(table: GridTableEntity, row: number, height: number): GridTableEntity {
  if (row < 0 || row >= table.rowHeights.length || !(height > 0)) return table;

  return { ...table, rowHeights: table.rowHeights.map((value, index) => (index === row ? height : value)) };
}

/** Liga ou desliga o título (primeira linha mesclada na largura toda) e o cabeçalho, preservando o conteúdo. */
export function setGridTableRoles(table: GridTableEntity, roles: Readonly<{ titleRow?: boolean; headerRow?: boolean }>): GridTableEntity {
  let result = table;

  if (roles.titleRow !== undefined && roles.titleRow !== result.titleRow) {
    if (roles.titleRow) {
      result = insertTitleRow(result);
    } else {
      const title = deleteGridTableRows(result, 0, 1);

      if (title !== null) result = title;
    }
  }

  if (roles.headerRow !== undefined && roles.headerRow !== result.headerRow) {
    if (roles.headerRow) {
      // O cabeçalho é a primeira linha depois do título: uma linha nova, para não trocar o papel de uma de dados.
      const index = result.titleRow ? 1 : 0;
      const grown = { ...insertGridTableRows({ ...result, headerRow: false }, index, 1), headerRow: true };

      result = grown;
    } else {
      const index = result.titleRow ? 1 : 0;
      const header = deleteGridTableRows(result, index, 1);

      if (header !== null) result = header;
    }
  }

  return result;
}

function insertTitleRow(table: GridTableEntity): GridTableEntity {
  const columns = table.columnWidths.length;
  const grown: GridTableEntity = {
    ...table,
    titleRow: false,
    rowHeights: [table.rowHeights[0] ?? 0, ...table.rowHeights],
    cells: [Array.from({ length: columns }, () => EMPTY_CELL), ...table.cells],
    merges: table.merges.map((merge) => ({ ...merge, row: merge.row + 1 }))
  };

  return {
    ...grown,
    titleRow: true,
    merges: columns > 1 ? [{ row: 0, col: 0, rowSpan: 1, colSpan: columns }, ...grown.merges] : grown.merges
  };
}

// ------------------------------------------------------------------------------------------------
// Dados
// ------------------------------------------------------------------------------------------------

/** Largura de coluna que cabe o texto (em uma linha) de todas as células que não são mescladas. */
export function autoFitGridTableColumns(table: GridTableEntity, minimum = 0): GridTableEntity {
  const merged = new Set<string>();

  for (const merge of normalizeGridMerges(table.merges, table.rowHeights.length, table.columnWidths.length)) {
    for (let r = merge.row; r < merge.row + merge.rowSpan; r += 1) for (let c = merge.col; c < merge.col + merge.colSpan; c += 1) merged.add(`${r}:${c}`);
  }

  const widths = table.columnWidths.map((current, col) => {
    let needed = 0;

    table.rowHeights.forEach((_, row) => {
      if (merged.has(`${row}:${col}`)) return;

      const cell = gridTableCell(table, row, col);
      const role = row === 0 && table.titleRow ? table.title : table.headerRow && row === (table.titleRow ? 1 : 0) ? table.header : table.data;
      const height = cell.textHeight ?? role.textHeight;
      const lines = cell.text.split(/\r?\n/);
      const widest = Math.max(0, ...lines.map((line) => estimateTextLineWidth(line, height))) * ((cell.bold ?? role.bold) ? 1.06 : 1);

      needed = Math.max(needed, widest);
    });

    return needed === 0 ? current : Math.max(minimum, needed + 2 * table.marginX + TEXT_CHAR_WIDTH_RATIO * 0.1);
  });

  return { ...table, columnWidths: widths };
}

/**
 * Preenche a tabela com uma grade de textos a partir de uma célula (colar, importar CSV), crescendo com linhas e
 * colunas novas quando a grade passa dos limites.
 */
export function pasteGridTableValues(table: GridTableEntity, startRow: number, startCol: number, values: ReadonlyArray<ReadonlyArray<string>>): GridTableEntity {
  const height = values.length;
  const width = Math.max(0, ...values.map((row) => row.length));

  if (height === 0 || width === 0) return table;

  let result = table;
  const rows = result.rowHeights.length;
  const needRows = startRow + height - rows;

  if (needRows > 0) result = insertGridTableRows(result, rows, needRows);

  const columns = result.columnWidths.length;
  const needColumns = startCol + width - columns;

  if (needColumns > 0) result = insertGridTableColumns(result, columns, needColumns);

  values.forEach((line, rowOffset) => {
    line.forEach((text, colOffset) => {
      result = setGridTableCell(result, startRow + rowOffset, startCol + colOffset, { text });
    });
  });

  return result;
}

/** Intervalo com a tabela inteira. */
export function gridTableFullRange(table: GridTableEntity): CellRange {
  return { row1: 0, col1: 0, row2: table.rowHeights.length - 1, col2: table.columnWidths.length - 1 };
}

// ------------------------------------------------------------------------------------------------
// Transformações
// ------------------------------------------------------------------------------------------------

export function moveGridTable(table: GridTableEntity, displacement: Point2D): GridTableEntity {
  return { ...table, position: { x: table.position.x + displacement.x, y: table.position.y + displacement.y } };
}

/**
 * Imagem da tabela por uma transformação de pontos: o canto e o giro acompanham e as medidas crescem com a escala.
 * Um espelho vira o giro da tabela (que continua legível: o texto não espelha).
 */
export function transformGridTable(table: GridTableEntity, map: (point: Point2D) => Point2D, scale = 1): GridTableEntity {
  const origin = map({ x: 0, y: 0 });
  const axis = map({ x: 1, y: 0 });
  const down = map({ x: 0, y: 1 });
  // Pelo espelho o texto não se inverte (como o MIRRTEXT 0 do AutoCAD): só a posição da tabela acompanha.
  const mirrored = (axis.x - origin.x) * (down.y - origin.y) - (axis.y - origin.y) * (down.x - origin.x) < 0;
  const rotation = mirrored ? table.rotation ?? 0 : (table.rotation ?? 0) + Math.atan2(axis.y - origin.y, axis.x - origin.x);
  const { width, height } = gridTableSize(table);
  const mappedCenter = map(gridTableCenter(table, width, height));
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const w = width * scale;
  const h = height * scale;
  const { rotation: _previous, ...rest } = table;

  return {
    ...rest,
    ...(Math.abs(rotation) > 1e-12 ? { rotation } : {}),
    position: { x: mappedCenter.x - (w / 2) * cos + (h / 2) * sin, y: mappedCenter.y - (w / 2) * sin - (h / 2) * cos },
    columnWidths: table.columnWidths.map((value) => value * scale),
    rowHeights: table.rowHeights.map((value) => value * scale),
    marginX: table.marginX * scale,
    marginY: table.marginY * scale,
    title: { ...table.title, textHeight: table.title.textHeight * scale },
    header: { ...table.header, textHeight: table.header.textHeight * scale },
    data: { ...table.data, textHeight: table.data.textHeight * scale },
    cells: scale === 1 ? table.cells : table.cells.map((row) => row.map((cell) => (cell.textHeight === undefined ? cell : { ...cell, textHeight: cell.textHeight * scale })))
  };
}

function gridTableCenter(table: GridTableEntity, width: number, height: number): Point2D {
  const rotation = table.rotation ?? 0;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);

  return { x: table.position.x + (width / 2) * cos - (height / 2) * sin, y: table.position.y + (width / 2) * sin + (height / 2) * cos };
}
