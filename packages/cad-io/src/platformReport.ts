import type { PlatformReport } from "@cad-web/cad-core";

/**
 * Relatório da plataforma de terraplanagem em CSV para planilhas em português: separador ";", vírgula decimal e
 * marca de ordem de bytes para os acentos. Áreas em m², volumes em m³, cotas e alturas em metros.
 */

const BOM = "\uFEFF";

const value = (number: number, decimals = 2): string => {
  const text = number.toFixed(decimals);

  return (Number(text) === 0 ? (0).toFixed(decimals) : text).replace(".", ",");
};

// Nome que começaria como fórmula ganha apóstrofo, para a planilha não executá-lo.
const cell = (text: string): string => {
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;

  return /[";\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function serializePlatformToCsv(report: PlatformReport): string {
  const rows: string[][] = [
    ["Plataforma de terraplanagem", cell(report.name)],
    ["Pontos do terreno", String(report.terrainPoints)],
    ["Área da plataforma (m²)", value(report.area)],
    ["Perímetro (m)", value(report.perimeter)],
    ["Cota mínima de projeto (m)", value(report.minElevation)],
    ["Cota máxima de projeto (m)", value(report.maxElevation)],
    ["Talude de corte", cell(report.cutSlope)],
    ["Talude de aterro", cell(report.fillSlope)],
    ["Resolução da malha (m)", value(report.resolution)],
    [],
    ["Volumes", "Corte (m³)", "Aterro (m³)"],
    ["Plataforma", value(report.platform.cut), value(report.platform.fill)],
    ["Taludes", value(report.slopeCut), value(report.slopeFill)],
    ["Total da obra", value(report.total.cut), value(report.total.fill)],
    [],
    ["Saldo aterro − corte (m³)", value(report.total.net)],
    ["Fator de aterro", value(report.fillFactor)],
    ["Aterro corrigido (m³)", value(report.correctedFill)],
    [report.balance >= 0 ? "Sobra de material (m³)" : "Falta de material (m³)", value(Math.abs(report.balance))],
    ["Altura máxima de corte (m)", value(report.maxCutHeight)],
    ["Altura máxima de aterro (m)", value(report.maxFillHeight)],
    ["Comprimento das linhas de pé e crista (m)", value(report.daylightLength)],
    ["Talude fechado no terreno", report.open ? "NÃO — volume subestimado" : "sim"]
  ];

  return `${BOM}${rows.map((row) => row.join(";")).join("\r\n")}\r\n`;
}
