import { sheetIndex, type CadDocument, type SheetNumbering } from "@cad-web/cad-core";
import { convertUnit } from "@cad-web/cad-geometry";

/**
 * Lista de folhas em CSV (lista de desenhos): número, folha, desenho nº, título, formato, escala, revisão e posição
 * na unidade de trabalho (Y para cima). Mesmo estilo da lista de atributos: separador ";", vírgula decimal e marca
 * de ordem de bytes. Os números são os da ordem de leitura (`numbering`), mesmo que a legenda ainda não os tenha.
 */
export function serializeSheetIndexToCsv(document: CadDocument, numbering: SheetNumbering = {}): string {
  const factor = convertUnit(1, document.units, document.displayUnit || document.units);
  const coordinate = (value: number) => (Object.is(value, -0) || Math.abs(value) < 1e-9 ? "0" : String(Number(value.toFixed(6))).replace(".", ","));
  const cell = (value: string) => {
    const safe = /^[=@]|^[+-](?![\d.,])/.test(value) ? `'${value}` : value;
    return /[";\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const header = ["Nº", "Folha", "Desenho nº", "Título", "Formato", "Orientação", "Escala", "Revisão", "Responsável técnico", "CREA/CAU", "ART/RRT", "X", "Y"];
  const lines = sheetIndex(document, numbering).map((row) => [
    String(row.number),
    cell(row.expectedLabel),
    cell(row.expectedDrawing ?? row.currentDrawing),
    cell(row.title),
    row.format,
    row.orientation === "landscape" ? "Paisagem" : "Retrato",
    cell(row.scale),
    cell(row.revision),
    cell(row.responsible),
    cell(row.registry),
    cell(row.art),
    row.bounds === null ? "" : coordinate(row.bounds.minX * factor),
    row.bounds === null ? "" : coordinate(-row.bounds.maxY * factor)
  ].join(";"));

  return `\uFEFF${[header.map(cell).join(";"), ...lines].join("\r\n")}\r\n`;
}
