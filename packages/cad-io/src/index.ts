import { extractBlockAttributes, type CadDocument } from "@cad-web/cad-core";
import { convertUnit } from "@cad-web/cad-geometry";

export * from "./json";
export * from "./xrefFile";
export * from "./svg";
export * from "./dxf";
export * from "./dxfUnitNames";
export * from "./dxfExport";
export * from "./plot";
export { aciToHex, trueColorToHex } from "./dxfColors";
export * from "./dxfExportModern";
export * from "./dxfImagePackage";
export * from "./roadwayReport";
export * from "./surfaceVolumeReport";
export * from "./platformReport";
export * from "./traverseReport";
export * from "./traverseImport";
export * from "./coordinateReport";
export * from "./gridTableCsv";

/**
 * Lista de atributos em CSV para quantitativos: uma linha por inserção, com bloco, camada, coordenadas na
 * unidade de trabalho (Y para cima) e uma coluna por identificador. Separador ";" e vírgula decimal, como as
 * planilhas em português esperam, com marca de ordem de bytes para os acentos.
 */
export function serializeBlockAttributesToCsv(document: CadDocument): string {
  const { tags, rows } = extractBlockAttributes(document);
  const layerNames = new Map(document.layers.map((layer) => [layer.id, layer.name]));
  const factor = convertUnit(1, document.units, document.displayUnit || document.units);
  const coordinate = (value: number) => (Object.is(value, -0) || Math.abs(value) < 1e-9 ? "0" : String(Number(value.toFixed(6))).replace(".", ","));
  // Um valor que começa como fórmula ganha apóstrofo, para a planilha não executá-lo.
  const cell = (value: string) => {
    const safe = /^[=@]|^[+-](?![\d.,])/.test(value) ? `'${value}` : value;
    return /[";\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const header = ["Bloco", "Camada", "X", "Y", ...tags];
  const lines = rows.map((row) => [
    cell(row.blockName),
    cell(layerNames.get(row.layerId) ?? row.layerId),
    coordinate(row.position.x * factor),
    coordinate(-row.position.y * factor),
    ...tags.map((tag) => cell(row.values[tag] ?? ""))
  ].join(";"));

  return `\uFEFF${[header.map(cell).join(";"), ...lines].join("\r\n")}\r\n`;
}
export * from "./templateFile";
export * from "./sheetIndex";
export * from "./surveyPoints";
export * from "./liveWire";
