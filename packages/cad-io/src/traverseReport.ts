import { formatBearing, formatDms, formatSignedDms, type TraverseSolution } from "@cad-web/cad-geometry";
import { datumDisplayName, traverseRows, type CadTraverse } from "@cad-web/cad-core";

/**
 * Planilha da poligonal em CSV para planilhas em português: separador ";", vírgula decimal e marca de ordem de bytes
 * para os acentos. Traz o resumo do fechamento, a tabela de vértices e lados (coordenadas ajustadas), a planilha de
 * cálculo (projeções medidas, correções e projeções ajustadas) e, na entrada por ângulos, a correção angular.
 */

const BOM = "\uFEFF";

const value = (number: number, decimals = 2): string => {
  const text = number.toFixed(decimals);

  return (Number(text) === 0 ? (0).toFixed(decimals) : text).replace(".", ",");
};

// Texto que começaria como fórmula ganha apóstrofo, para a planilha não executá-lo.
const cell = (text: string): string => {
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;

  return /[";\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

const KIND_TEXT = { closed: "Fechada", connected: "Ligada", open: "Aberta" } as const;
const ADJUSTMENT_TEXT = { none: "Sem ajuste", bowditch: "Regra da bússola (Bowditch)", transit: "Regra do trânsito" } as const;

export function serializeTraverseToCsv(traverse: CadTraverse, solution: TraverseSolution): string {
  const decimals = traverse.memorial.decimals;
  const seconds = traverse.memorial.secondDecimals;
  const direction = (azimuth: number): string => (traverse.memorial.directions === "bearing" ? formatBearing(azimuth, seconds) : formatDms(azimuth, seconds));
  const rows: string[][] = [
    ["Poligonal", cell(traverse.name)],
    ["Tipo", KIND_TEXT[traverse.kind]],
    ["Sistema", `${datumDisplayName(traverse.system.datum)} - fuso ${traverse.system.zone}${traverse.system.hemisphere}`],
    ["Ajuste", ADJUSTMENT_TEXT[traverse.adjustment]]
  ];

  if (solution.angularError !== null) {
    rows.push(["Erro angular", formatSignedDms(solution.angularError, seconds)]);
    if (solution.angularTolerance !== null) rows.push(["Tolerância angular", formatDms(solution.angularTolerance, seconds)]);
  }

  if (solution.linearError !== null) {
    rows.push(["Erro linear em N (m)", value(solution.linearError.northing, 4)]);
    rows.push(["Erro linear em E (m)", value(solution.linearError.easting, 4)]);
    rows.push(["Erro linear total (m)", value(solution.linearError.total, 4)]);
    rows.push(["Precisão", solution.precisionRatio === null || !Number.isFinite(solution.precisionRatio) ? "fecha exatamente" : `1:${Math.round(solution.precisionRatio)}`]);
  }

  rows.push(["Soma das distâncias medidas (m)", value(solution.measuredPerimeter, decimals)]);

  if (solution.area !== null) {
    rows.push(["Perímetro (m)", value(solution.perimeter ?? 0, decimals)]);
    rows.push(["Área (m²)", value(solution.area, 2)]);
    rows.push(["Área (ha)", value(solution.area / 10_000, 4)]);
  }

  for (const warning of solution.warnings) rows.push(["Aviso", cell(warning)]);

  const table = traverseRows(traverse, solution);

  rows.push([], ["Vértices e lados", "", "", "", "", "", "", ""]);
  rows.push(["Vértice", "N (m)", "E (m)", "Lado até", traverse.memorial.directions === "bearing" ? "Rumo" : "Azimute", "Distância (m)", "Ângulo interno", "Confrontante"]);

  for (const row of table) {
    rows.push([
      cell(row.name),
      value(row.northing, decimals),
      value(row.easting, decimals),
      row.toName === undefined ? "" : cell(row.toName),
      row.azimuth === undefined ? "" : direction(row.azimuth),
      row.distance === undefined ? "" : value(row.distance, decimals),
      row.interiorAngle === undefined ? "" : formatDms(row.interiorAngle, seconds),
      row.neighbor === undefined ? "" : cell(row.neighbor)
    ]);
  }

  rows.push([], ["Planilha de cálculo", "", "", "", "", "", "", "", "", ""]);
  rows.push(["Lado", "Azimute", "Distância medida (m)", "ΔN (m)", "ΔE (m)", "Correção N (m)", "Correção E (m)", "ΔN ajustado (m)", "ΔE ajustado (m)", "Distância ajustada (m)"]);

  for (const leg of solution.legs) {
    const from = table[leg.from]!.name;
    const to = table[leg.to]!.name;

    rows.push([
      cell(`${from}-${to}`),
      formatDms(leg.measuredAzimuth, seconds),
      value(leg.measuredDistance, decimals),
      value(leg.deltaNorthing, 4),
      value(leg.deltaEasting, 4),
      value(leg.correctionNorthing, 4),
      value(leg.correctionEasting, 4),
      value(leg.adjustedDeltaNorthing, 4),
      value(leg.adjustedDeltaEasting, 4),
      value(leg.distance, decimals)
    ]);
  }

  if (traverse.entry === "angle") {
    rows.push([], ["Ângulos", "", "", ""]);
    rows.push(["Vértice", "Ângulo medido", "Correção", "Ângulo corrigido"]);

    solution.angles.forEach((angle, index) => {
      if (angle === null) return;

      rows.push([cell(table[index]?.name ?? `P${index + 1}`), formatDms(angle.measured, seconds), formatSignedDms(angle.correction, seconds), formatDms(angle.corrected, seconds)]);
    });
  }

  return `${BOM}${rows.map((row) => row.join(";")).join("\r\n")}\r\n`;
}
