/**
 * Tabela em grade (ACAD_TABLE do AutoCAD): disposição pura de linhas, colunas, células mescladas, quebra de texto,
 * fundos, bordas e textos. Tudo em coordenadas do mundo (Y para baixo); quem decide cor, camada e exportação é o cad-core.
 *
 * - a largura das colunas é fixa; a altura de cada linha é a mínima pedida, aumentada para caber o texto da célula
 *   (que quebra em linhas pela largura disponível);
 * - células mescladas têm uma célula dona (canto superior esquerdo) e cobrem as demais, que não são desenhadas;
 * - o título (primeira linha) e o cabeçalho (linha seguinte) têm formato próprio; as demais linhas são de dados;
 * - a tabela inteira pode girar em torno do canto superior esquerdo.
 */

import type { AnnotationShape } from "./annotation";
import { TEXT_CHAR_WIDTH_RATIO, TEXT_LINE_SPACING_RATIO, textAxes, type TextHorizontalAlign, type TextVerticalAlign } from "./text";
import type { Point2D } from "./types";

export type TableAlign =
  | "topLeft" | "topCenter" | "topRight"
  | "middleLeft" | "middleCenter" | "middleRight"
  | "bottomLeft" | "bottomCenter" | "bottomRight";

export const TABLE_ALIGNS: ReadonlyArray<TableAlign> = [
  "topLeft", "topCenter", "topRight", "middleLeft", "middleCenter", "middleRight", "bottomLeft", "bottomCenter", "bottomRight"
];

export type GridTableCell = Readonly<{
  text: string;
  align?: TableAlign | undefined;
  textHeight?: number | undefined;
  bold?: boolean | undefined;
  color?: string | undefined;
  fill?: string | undefined;
}>;

export type GridTableRoleStyle = Readonly<{
  textHeight: number;
  align: TableAlign;
  bold: boolean;
  color?: string | undefined;
  fill?: string | undefined;
}>;

export type GridTableMerge = Readonly<{ row: number; col: number; rowSpan: number; colSpan: number }>;

export type GridTableInput = Readonly<{
  // Canto superior esquerdo.
  position: Point2D;
  // Giro em radianos em torno do canto superior esquerdo (mesma convenção do texto); ausente = 0.
  rotation?: number | undefined;
  columnWidths: ReadonlyArray<number>;
  // Alturas mínimas das linhas.
  rowHeights: ReadonlyArray<number>;
  // Linhas × colunas; células ausentes ou sem texto ficam vazias.
  cells: ReadonlyArray<ReadonlyArray<GridTableCell | undefined>>;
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

export type GridTableLaidOutCell = Readonly<{
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
  // Retângulo da célula (com as mescladas) em coordenadas locais da tabela: x para a direita, y para baixo.
  x: number;
  y: number;
  width: number;
  height: number;
  // Texto já quebrado em linhas (unidas por \n).
  text: string;
  align: TableAlign;
  textHeight: number;
  bold: boolean;
  color: string | undefined;
  fill: string | undefined;
}>;

export type GridTableLayout = Readonly<{
  // Larguras e alturas reais (as alturas já crescidas pelo texto).
  columnWidths: ReadonlyArray<number>;
  rowHeights: ReadonlyArray<number>;
  // Início de cada coluna e de cada linha (uma posição a mais: o fim).
  columnX: ReadonlyArray<number>;
  rowY: ReadonlyArray<number>;
  width: number;
  height: number;
  cells: ReadonlyArray<GridTableLaidOutCell>;
}>;

const EPSILON = 1e-9;

// ------------------------------------------------------------------------------------------------
// Mesclagem
// ------------------------------------------------------------------------------------------------

/** Mesclagens válidas dentro da grade, sem sobreposição (a primeira vence) e com mais de uma célula. */
export function normalizeGridMerges(merges: ReadonlyArray<GridTableMerge>, rows: number, columns: number): GridTableMerge[] {
  const taken = new Set<number>();
  const result: GridTableMerge[] = [];

  for (const merge of merges) {
    const row = Math.trunc(merge.row);
    const col = Math.trunc(merge.col);
    const rowSpan = Math.min(Math.trunc(merge.rowSpan), rows - row);
    const colSpan = Math.min(Math.trunc(merge.colSpan), columns - col);

    if (row < 0 || col < 0 || rowSpan < 1 || colSpan < 1 || rowSpan * colSpan < 2) continue;

    const keys: number[] = [];

    for (let r = row; r < row + rowSpan; r += 1) for (let c = col; c < col + colSpan; c += 1) keys.push(r * columns + c);

    if (keys.some((key) => taken.has(key))) continue;

    keys.forEach((key) => taken.add(key));
    result.push({ row, col, rowSpan, colSpan });
  }

  return result;
}

// ------------------------------------------------------------------------------------------------
// Texto
// ------------------------------------------------------------------------------------------------

const wordWidth = (word: string, height: number): number => Array.from(word).length * TEXT_CHAR_WIDTH_RATIO * height;

/** Quebra o texto da célula em linhas que cabem na largura (palavras longas são cortadas por caractere). */
export function wrapCellText(text: string, available: number, height: number, bold = false): string[] {
  const factor = bold ? 1.06 : 1;
  const limit = Math.max(available, height * TEXT_CHAR_WIDTH_RATIO);
  const lines: string[] = [];

  for (const paragraph of text.split(/\r?\n/)) {
    const words = paragraph.split(/\s+/).filter((word) => word !== "");

    if (words.length === 0) {
      lines.push("");
      continue;
    }

    let current = "";

    const push = () => {
      lines.push(current);
      current = "";
    };

    for (const word of words) {
      const candidate = current === "" ? word : `${current} ${word}`;

      if (wordWidth(candidate, height) * factor <= limit + EPSILON) {
        current = candidate;
        continue;
      }

      if (current !== "") push();

      let rest = word;

      while (wordWidth(rest, height) * factor > limit + EPSILON && Array.from(rest).length > 1) {
        const characters = Array.from(rest);
        const fit = Math.max(1, Math.floor(limit / (TEXT_CHAR_WIDTH_RATIO * height * factor)));

        lines.push(characters.slice(0, fit).join(""));
        rest = characters.slice(fit).join("");
      }

      current = rest;
    }

    push();
  }

  return lines;
}

/** Altura que o texto ocupa na célula, sem as margens. */
export function cellTextHeight(lineCount: number, textHeight: number): number {
  return (Math.max(lineCount, 1) - 1) * TEXT_LINE_SPACING_RATIO * textHeight + textHeight;
}

// ------------------------------------------------------------------------------------------------
// Disposição
// ------------------------------------------------------------------------------------------------

function roleOf(input: GridTableInput, row: number): GridTableRoleStyle {
  if (input.titleRow && row === 0) return input.title;
  if (input.headerRow && row === (input.titleRow ? 1 : 0)) return input.header;

  return input.data;
}

/** Calcula a disposição da tabela: alturas reais, posições e o conteúdo quebrado de cada célula. */
export function gridTableLayout(input: GridTableInput): GridTableLayout {
  const rows = input.rowHeights.length;
  const columns = input.columnWidths.length;
  const merges = normalizeGridMerges(input.merges, rows, columns);
  const ownerAt = new Map<number, GridTableMerge>();
  const covered = new Set<number>();

  for (const merge of merges) {
    ownerAt.set(merge.row * columns + merge.col, merge);

    for (let r = merge.row; r < merge.row + merge.rowSpan; r += 1) {
      for (let c = merge.col; c < merge.col + merge.colSpan; c += 1) {
        if (r !== merge.row || c !== merge.col) covered.add(r * columns + c);
      }
    }
  }

  const columnX: number[] = [0];

  for (const width of input.columnWidths) columnX.push(columnX[columnX.length - 1]! + Math.max(width, 0));

  type Pending = {
    row: number;
    col: number;
    rowSpan: number;
    colSpan: number;
    text: string;
    align: TableAlign;
    textHeight: number;
    bold: boolean;
    color: string | undefined;
    fill: string | undefined;
    needed: number;
  };
  const pending: Pending[] = [];
  const heights = input.rowHeights.map((height) => Math.max(height, 0));

  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < columns; col += 1) {
      if (covered.has(row * columns + col)) continue;

      const merge = ownerAt.get(row * columns + col);
      const rowSpan = merge?.rowSpan ?? 1;
      const colSpan = merge?.colSpan ?? 1;
      const cell = input.cells[row]?.[col];
      const role = roleOf(input, row);
      const textHeight = cell?.textHeight ?? role.textHeight;
      const bold = cell?.bold ?? role.bold;
      const width = columnX[col + colSpan]! - columnX[col]!;
      const lines = cell !== undefined && cell.text !== "" ? wrapCellText(cell.text, width - 2 * input.marginX, textHeight, bold) : [];

      pending.push({
        row,
        col,
        rowSpan,
        colSpan,
        text: lines.join("\n"),
        align: cell?.align ?? role.align,
        textHeight,
        bold,
        color: cell?.color ?? role.color,
        fill: cell?.fill ?? role.fill,
        needed: lines.length === 0 ? 0 : cellTextHeight(lines.length, textHeight) + 2 * input.marginY
      });
    }
  }

  // Linhas de uma só linha da grade crescem primeiro; depois as células mescladas na vertical dividem o que faltar.
  for (const cell of pending) {
    if (cell.rowSpan === 1 && cell.needed > heights[cell.row]!) heights[cell.row] = cell.needed;
  }

  for (const cell of pending) {
    if (cell.rowSpan <= 1) continue;

    const last = cell.row + cell.rowSpan - 1;
    let sum = 0;

    for (let r = cell.row; r <= last; r += 1) sum += heights[r]!;

    if (cell.needed > sum) heights[last] = heights[last]! + (cell.needed - sum);
  }

  const rowY: number[] = [0];

  for (const height of heights) rowY.push(rowY[rowY.length - 1]! + height);

  return {
    columnWidths: input.columnWidths.map((width) => Math.max(width, 0)),
    rowHeights: heights,
    columnX,
    rowY,
    width: columnX[columns]!,
    height: rowY[rows]!,
    cells: pending.map((cell) => ({
      row: cell.row,
      col: cell.col,
      rowSpan: cell.rowSpan,
      colSpan: cell.colSpan,
      x: columnX[cell.col]!,
      y: rowY[cell.row]!,
      width: columnX[cell.col + cell.colSpan]! - columnX[cell.col]!,
      height: rowY[cell.row + cell.rowSpan]! - rowY[cell.row]!,
      text: cell.text,
      align: cell.align,
      textHeight: cell.textHeight,
      bold: cell.bold,
      color: cell.color,
      fill: cell.fill
    }))
  };
}

// ------------------------------------------------------------------------------------------------
// Desenho
// ------------------------------------------------------------------------------------------------

const ALIGN_PARTS: Readonly<Record<TableAlign, readonly [TextVerticalAlign, TextHorizontalAlign]>> = {
  topLeft: ["top", "left"],
  topCenter: ["top", "center"],
  topRight: ["top", "right"],
  middleLeft: ["middle", "left"],
  middleCenter: ["middle", "center"],
  middleRight: ["middle", "right"],
  bottomLeft: ["bottom", "left"],
  bottomCenter: ["bottom", "center"],
  bottomRight: ["bottom", "right"]
};

/** Separa o alinhamento da célula em vertical e horizontal. */
export function tableAlignParts(align: TableAlign): { vertical: TextVerticalAlign; horizontal: TextHorizontalAlign } {
  const [vertical, horizontal] = ALIGN_PARTS[align];

  return { vertical, horizontal };
}

/** Junta as partes vertical e horizontal no alinhamento da célula. */
export function tableAlignOf(vertical: "top" | "middle" | "bottom", horizontal: TextHorizontalAlign): TableAlign {
  return `${vertical}${horizontal === "left" ? "Left" : horizontal === "center" ? "Center" : "Right"}` as TableAlign;
}

/** Formas (fundos, bordas e textos) da tabela já posicionadas e giradas no mundo. */
export function gridTableShapes(input: GridTableInput, layout: GridTableLayout = gridTableLayout(input)): AnnotationShape[] {
  const rotation = input.rotation ?? 0;
  const axes = textAxes(rotation);
  // Eixo x local = sentido de leitura; eixo y local (para baixo) = oposto ao "para cima" do texto.
  const down = { x: -axes.up.x, y: -axes.up.y };
  const world = (x: number, y: number): Point2D => ({
    x: input.position.x + x * axes.direction.x + y * down.x,
    y: input.position.y + x * axes.direction.y + y * down.y
  });
  const shapes: AnnotationShape[] = [];
  const rows = layout.rowHeights.length;
  const columns = layout.columnWidths.length;
  const merges = normalizeGridMerges(input.merges, rows, columns);

  // Fundos.
  for (const cell of layout.cells) {
    if (cell.fill === undefined) continue;

    shapes.push({
      kind: "polygon",
      points: [world(cell.x, cell.y), world(cell.x + cell.width, cell.y), world(cell.x + cell.width, cell.y + cell.height), world(cell.x, cell.y + cell.height)],
      filled: true,
      color: cell.fill
    });
  }

  // Bordas: cada trecho entre duas linhas ou colunas da grade, exceto o que fica dentro de uma célula mesclada.
  const insideMerge = (r1: number, c1: number, r2: number, c2: number): boolean =>
    merges.some((merge) =>
      r1 >= merge.row && r1 < merge.row + merge.rowSpan && c1 >= merge.col && c1 < merge.col + merge.colSpan &&
      r2 >= merge.row && r2 < merge.row + merge.rowSpan && c2 >= merge.col && c2 < merge.col + merge.colSpan
    );

  for (let boundary = 0; boundary <= rows; boundary += 1) {
    const edge = boundary === 0 || boundary === rows;

    if (edge ? !input.outerBorder : !input.innerBorder) continue;

    let runStart = -1;

    for (let col = 0; col <= columns; col += 1) {
      const drawn = col < columns && (edge || !insideMerge(boundary - 1, col, boundary, col));

      if (drawn && runStart < 0) runStart = col;

      if (!drawn && runStart >= 0) {
        shapes.push({ kind: "line", start: world(layout.columnX[runStart]!, layout.rowY[boundary]!), end: world(layout.columnX[col]!, layout.rowY[boundary]!) });
        runStart = -1;
      }
    }
  }

  for (let boundary = 0; boundary <= columns; boundary += 1) {
    const edge = boundary === 0 || boundary === columns;

    if (edge ? !input.outerBorder : !input.innerBorder) continue;

    let runStart = -1;

    for (let row = 0; row <= rows; row += 1) {
      const drawn = row < rows && (edge || !insideMerge(row, boundary - 1, row, boundary));

      if (drawn && runStart < 0) runStart = row;

      if (!drawn && runStart >= 0) {
        shapes.push({ kind: "line", start: world(layout.columnX[boundary]!, layout.rowY[runStart]!), end: world(layout.columnX[boundary]!, layout.rowY[row]!) });
        runStart = -1;
      }
    }
  }

  // Textos.
  for (const cell of layout.cells) {
    if (cell.text === "") continue;

    const { vertical, horizontal } = tableAlignParts(cell.align);
    const x = horizontal === "left" ? cell.x + input.marginX : horizontal === "right" ? cell.x + cell.width - input.marginX : cell.x + cell.width / 2;
    const y = vertical === "top" ? cell.y + input.marginY : vertical === "bottom" ? cell.y + cell.height - input.marginY : cell.y + cell.height / 2;

    shapes.push({
      kind: "text",
      position: world(x, y),
      content: cell.text,
      height: cell.textHeight,
      rotation,
      horizontalAlign: horizontal,
      verticalAlign: vertical,
      ...(cell.color !== undefined ? { color: cell.color } : {}),
      ...(cell.bold ? { bold: true } : {})
    });
  }

  return shapes;
}

/** Célula (e a dona, no caso de mescladas) sob um ponto do mundo; null fora da tabela. */
export function gridTableCellAt(input: GridTableInput, layout: GridTableLayout, point: Point2D): GridTableLaidOutCell | null {
  const axes = textAxes(input.rotation ?? 0);
  const down = { x: -axes.up.x, y: -axes.up.y };
  const dx = point.x - input.position.x;
  const dy = point.y - input.position.y;
  const x = dx * axes.direction.x + dy * axes.direction.y;
  const y = dx * down.x + dy * down.y;

  return layout.cells.find((cell) => x >= cell.x - EPSILON && x <= cell.x + cell.width + EPSILON && y >= cell.y - EPSILON && y <= cell.y + cell.height + EPSILON) ?? null;
}
