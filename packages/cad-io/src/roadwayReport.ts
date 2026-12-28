import { formatStation, type AlignmentAnalysis, type CadAlignment } from "@cad-web/cad-core";
import { DEFAULT_EARTHWORK } from "@cad-web/cad-geometry";

/**
 * Relatórios do alinhamento em CSV para planilhas em português: separador ";", vírgula decimal e marca de
 * ordem de bytes para os acentos. Estacas, cotas e afastamentos em metros; áreas em m² e volumes em m³.
 */

const BOM = "\uFEFF";

const value = (number: number | null, decimals = 3): string => {
  if (number === null) return "";

  const text = number.toFixed(decimals);

  return (Number(text) === 0 ? (0).toFixed(decimals) : text).replace(".", ",");
};

// Nome que começaria como fórmula ganha apóstrofo, para a planilha não executá-lo.
const cell = (text: string): string => {
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;

  return /[";\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

const csv = (rows: ReadonlyArray<ReadonlyArray<string>>): string => `${BOM}${rows.map((row) => row.join(";")).join("\r\n")}\r\n`;

/** Perfil longitudinal: uma linha por estaca. */
export function serializeProfileToCsv(alignment: CadAlignment, analysis: AlignmentAnalysis): string {
  const rows = [["Alinhamento", "Estaca", "Distância (m)", "Cota terreno (m)", "Cota projeto (m)", "Corte(+)/Aterro(-) (m)"]];

  for (const row of analysis.rows) {
    rows.push([
      cell(alignment.name),
      formatStation(row.station, alignment.stationFormat, alignment.stationInterval),
      value(row.station),
      value(row.ground),
      value(row.design),
      value(row.difference)
    ]);
  }

  return csv(rows);
}

/** Resumo das seções: áreas de corte e aterro e os off-sets (onde o talude encontra o terreno). */
export function serializeSectionAreasToCsv(alignment: CadAlignment, analysis: AlignmentAnalysis): string {
  const rows = [
    ["Alinhamento", "Estaca", "Distância (m)", "Cota terreno (m)", "Cota projeto (m)", "Área de corte (m²)", "Área de aterro (m²)", "Off-set esq. (m)", "Cota off-set esq. (m)", "Off-set dir. (m)", "Cota off-set dir. (m)"]
  ];

  for (const section of analysis.sections) {
    const left = section.design?.points[0] ?? null;
    const right = section.design === null ? null : section.design.points[section.design.points.length - 1]!;

    rows.push([
      cell(alignment.name),
      formatStation(section.station, alignment.stationFormat, alignment.stationInterval),
      value(section.station),
      value(section.ground),
      value(section.designElevation),
      section.design === null ? "" : value(section.cutArea, 2),
      section.design === null ? "" : value(section.fillArea, 2),
      value(left?.offset ?? null),
      value(left?.z ?? null),
      value(right?.offset ?? null),
      value(right?.z ?? null)
    ]);
  }

  return csv(rows);
}

/** Planilha de volumes: uma linha por estaca (o trecho que termina nela) e o resumo do movimento de terra. */
export function serializeEarthworkToCsv(alignment: CadAlignment, analysis: AlignmentAnalysis): string {
  const settings = alignment.earthwork ?? DEFAULT_EARTHWORK;
  const earthwork = analysis.earthwork;
  const rows = [
    ["Alinhamento", "Estaca", "Distância (m)", "Área de corte (m²)", "Área de aterro (m²)", "Comprimento do trecho (m)", "Método", "Volume de corte (m³)", "Volume de aterro (m³)", "Corte acumulado (m³)", "Aterro acumulado (m³)", "Ordenada de massa (m³)", "Observação"]
  ];

  if (earthwork === null) return csv(rows);

  earthwork.rows.forEach((row, index) => {
    const section = analysis.sections[index];
    const notes = [
      ...(row.areas === null ? ["sem projeto"] : []),
      ...(section?.design != null && (section.design.leftKind === "open" || section.design.rightKind === "open") ? ["talude não alcança o terreno"] : [])
    ];

    rows.push([
      cell(alignment.name),
      formatStation(row.station, alignment.stationFormat, alignment.stationInterval),
      value(row.station),
      value(row.areas?.cut ?? null, 2),
      value(row.areas?.fill ?? null, 2),
      value(row.interval?.length ?? null),
      row.interval === null ? "" : row.interval.method === "prismoidal" ? "prismoidal" : "média das áreas",
      value(row.interval?.cut ?? null, 2),
      value(row.interval?.fill ?? null, 2),
      value(row.cutTotal, 2),
      value(row.fillTotal, 2),
      value(row.mass, 2),
      notes.join(", ")
    ]);
  });

  const { totals } = earthwork;
  const summary: ReadonlyArray<readonly [string, number]> = [
    ["Fator de homogeneização", settings.homogenization],
    ["Empolamento (%)", settings.swell],
    ["Volume de corte (m³)", totals.cut],
    ["Volume de aterro (m³)", totals.fill],
    ["Aterro homogeneizado (m³)", totals.adjustedFill],
    ["Saldo corte - aterro (m³)", totals.balance],
    ["Bota-fora (m³)", totals.waste],
    ["Bota-fora solto (m³)", totals.looseWaste],
    ["Empréstimo (m³)", totals.borrow],
    ["Empréstimo solto (m³)", totals.looseBorrow],
    ["Corte solto (m³)", totals.looseCut],
    ["Comprimento sem volume (m)", earthwork.missingLength]
  ];

  rows.push([], ["Resumo"]);
  for (const [name, number] of summary) rows.push([name, value(number, 2)]);

  return csv(rows);
}

/** Todos os pontos das seções (caderneta): terreno e projeto, afastamento negativo à esquerda. */
export function serializeSectionPointsToCsv(alignment: CadAlignment, analysis: AlignmentAnalysis): string {
  const rows = [["Alinhamento", "Estaca", "Linha", "Afastamento (m)", "Cota (m)"]];

  for (const section of analysis.sections) {
    const station = formatStation(section.station, alignment.stationFormat, alignment.stationInterval);

    for (const [name, points] of [["terreno", section.terrain], ["projeto", section.design?.points ?? []]] as const) {
      for (const point of points) rows.push([cell(alignment.name), station, name, value(point.offset), value(point.z)]);
    }
  }

  return csv(rows);
}
