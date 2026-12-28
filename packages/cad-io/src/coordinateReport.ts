import { coordinateTableContents, type CoordinateTableEntity } from "@cad-web/cad-core";
import { formatDecimal } from "@cad-web/cad-geometry";

// Texto que começaria como fórmula ganha apóstrofo (número negativo continua número).
const cell = (text: string): string => {
  const safe = /^[=@]|^[+-](?![\d.,])/.test(text) ? `'${text}` : text;

  return /[";\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/**
 * Tabela de coordenadas em CSV para planilhas em português: as mesmas células do desenho, separador ";",
 * vírgula decimal e marca de ordem de bytes para os acentos. Nos polígonos fechados seguem área e perímetro.
 */
export function serializeCoordinateTableToCsv(
  table: Pick<CoordinateTableEntity, "columns" | "rows" | "georeferenced" | "decimals" | "closed">
): string {
  const contents = coordinateTableContents(table);
  const lines = [contents.headers.map((column) => column.header), ...contents.rows];

  if (contents.area !== null && contents.perimeter !== null) {
    lines.push(["Área (m²)", formatDecimal(contents.area, table.decimals)]);
    lines.push(["Perímetro (m)", formatDecimal(contents.perimeter, table.decimals)]);
  }

  return `\uFEFF${lines.map((line) => line.map(cell).join(";")).join("\r\n")}\r\n`;
}
