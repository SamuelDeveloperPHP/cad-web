/**
 * Leitura do objeto ACAD_TABLE (tabela do AutoCAD) a partir dos grupos do DXF: dimensões, textos, alinhamento e
 * mesclagens das células, em unidades do arquivo. A conversão para a tabela editável fica no importador; quando os
 * grupos não fecham (número de células diferente de linhas × colunas), devolve null e o importador usa o desenho
 * do bloco anônimo (*T) da própria tabela.
 */

export type AcadTableCell = Readonly<{
  text: string;
  // 1 = texto, 2 = bloco (o bloco da célula não é lido).
  type: number;
  merged: boolean;
  colSpan: number;
  rowSpan: number;
  textHeight: number | null;
  // 1–9 (esquerda/centro/direita × alto/meio/baixo, em linhas), como no AutoCAD; null = padrão.
  align: number | null;
}>;

export type AcadTableData = Readonly<{
  rows: number;
  columns: number;
  rowHeights: ReadonlyArray<number>;
  columnWidths: ReadonlyArray<number>;
  // Direção horizontal da tabela (grupos 11 e 21).
  direction: Readonly<{ x: number; y: number }>;
  // Células em ordem de linha (row-major), rows × columns.
  cells: ReadonlyArray<AcadTableCell>;
}>;

const MAX_CELLS = 250_000;

function num(text: string | undefined, fallback = 0): number {
  const value = Number((text ?? "").trim());

  return Number.isFinite(value) ? value : fallback;
}

/** Lê a tabela dos grupos (código, valor) do registro; null quando a estrutura não é a esperada. */
export function readAcadTable(codes: ReadonlyArray<number>, values: ReadonlyArray<string>): AcadTableData | null {
  const start = codes.findIndex((code, index) => code === 100 && (values[index] ?? "").trim() === "AcDbTable");

  if (start < 0) return null;

  let rows = 0;
  let columns = 0;
  let direction = { x: 1, y: 0 };
  const rowHeights: number[] = [];
  const columnWidths: number[] = [];
  let firstCell = -1;

  for (let index = start + 1; index < codes.length; index += 1) {
    const code = codes[index]!;
    const value = values[index] ?? "";

    if (code === 171) {
      firstCell = index;
      break;
    }

    switch (code) {
      case 11: direction = { x: num(value, 1), y: num(values[index + 1], 0) }; break;
      case 91: rows = Math.trunc(num(value)); break;
      case 92: columns = Math.trunc(num(value)); break;
      case 141: rowHeights.push(num(value)); break;
      case 142: columnWidths.push(num(value)); break;
      default: break;
    }
  }

  if (!(rows >= 1) || !(columns >= 1) || rows * columns > MAX_CELLS || firstCell < 0) return null;
  if (rowHeights.length !== rows || columnWidths.length !== columns) return null;
  if (rowHeights.some((height) => !(height > 0)) || columnWidths.some((width) => !(width > 0))) return null;

  // Cada célula começa no grupo 171 (tipo da célula) e vai até o próximo 171.
  const starts: number[] = [];

  for (let index = firstCell; index < codes.length; index += 1) {
    if (codes[index] === 171) starts.push(index);
  }

  if (starts.length !== rows * columns) return null;

  const cells = starts.map((from, order): AcadTableCell => {
    const to = starts[order + 1] ?? codes.length;
    let type = 1;
    let merged = false;
    let colSpan = 1;
    let rowSpan = 1;
    let textHeight: number | null = null;
    let align: number | null = null;
    let primary = "";
    let secondary = "";
    let insideValue = false;

    for (let index = from; index < to; index += 1) {
      const code = codes[index]!;
      const value = values[index] ?? "";

      if (code === 301) insideValue = true;
      if (code === 304) insideValue = false;

      switch (code) {
        case 171: type = Math.trunc(num(value, 1)); break;
        case 173: merged = num(value) !== 0; break;
        case 175: colSpan = Math.max(1, Math.trunc(num(value, 1))); break;
        case 176: rowSpan = Math.max(1, Math.trunc(num(value, 1))); break;
        case 140: if (num(value) > 0) textHeight = num(value); break;
        case 170: if (num(value) >= 1 && num(value) <= 9) align = Math.trunc(num(value)); break;
        case 302: if (value !== "") primary += value; break;
        case 1: if (insideValue || primary === "") secondary += value; break;
        default: break;
      }
    }

    return { text: type === 1 ? (primary !== "" ? primary : secondary) : "", type, merged, colSpan, rowSpan, textHeight, align };
  });

  return { rows, columns, rowHeights, columnWidths, direction, cells };
}
