import type { SurfaceVolumeReport } from "@cad-web/cad-core";

/**
 * Relatório do volume entre duas superfícies em CSV para planilhas em português: separador ";", vírgula decimal
 * e marca de ordem de bytes para os acentos. Áreas em m² e volumes em m³.
 */

const BOM = "\uFEFF";

const value = (number: number, decimals = 2): string => {
  const text = number.toFixed(decimals);

  return (Number(text) === 0 ? (0).toFixed(decimals) : text).replace(".", ",");
};

const cell = (text: string): string => {
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;

  return /[";\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function serializeSurfaceVolumeToCsv(report: SurfaceVolumeReport): string {
  const { result } = report;
  const rows: string[][] = [
    ["Volume entre superfícies"],
    ["Superfície de referência", cell(report.baseName), `${report.basePoints} pontos`],
    ["Superfície comparada", cell(report.compareName), `${report.comparePoints} pontos`],
    ["Limite", report.region ? "área escolhida" : "área comum às duas superfícies"],
    [],
    ["Resultado", "Valor"],
    ["Área comparada (m²)", value(result.area)],
    ["Área em corte (m²)", value(result.cutArea)],
    ["Área em aterro (m²)", value(result.fillArea)],
    ["Corte — referência acima da comparada (m³)", value(result.cut)],
    ["Aterro — comparada acima da referência (m³)", value(result.fill)],
    ["Saldo aterro − corte (m³)", value(result.net)],
    ["Espessura máxima de corte (m)", value(result.maxCut)],
    ["Espessura máxima de aterro (m)", value(result.maxFill)],
    ["Pedaços planos integrados", String(result.pieces)]
  ];

  return `${BOM}${rows.map((row) => row.join(";")).join("\r\n")}\r\n`;
}
