import { formatStation, type AlignmentAnalysis, type CadAlignment, type CurveRow } from "@cad-web/cad-core";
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
  const materials = settings.materials ?? [];
  const curvature = settings.curvature === true;
  const header = ["Alinhamento", "Estaca", "Distância (m)", "Área de corte (m²)", "Área de aterro (m²)", "Comprimento do trecho (m)", "Método", "Volume de corte (m³)", "Volume de aterro (m³)", "Corte acumulado (m³)", "Aterro acumulado (m³)", "Ordenada de massa (m³)"];

  if (materials.length > 0) header.push(...materials.map((material) => `Corte ${material.name} (m³)`));
  if (curvature) header.push("Correção de curvatura no corte (m³)", "Correção de curvatura no aterro (m³)");

  header.push("Observação");

  const rows = [header];

  if (earthwork === null) return csv(rows);

  const reasonText = (reason: "survey" | "swath" | undefined): string | null => (reason === undefined ? null : reason === "survey" ? "levantamento termina antes do talude" : "faixa máxima insuficiente");

  earthwork.rows.forEach((row, index) => {
    const section = analysis.sections[index];
    const notes = [
      ...(row.areas === null ? ["sem projeto"] : []),
      ...[reasonText(section?.open?.left), reasonText(section?.open?.right)].flatMap((text, side) => (text === null ? [] : [`talude ${side === 0 ? "esquerdo" : "direito"}: ${text}`])),
      ...(section?.estimated === true ? ["terreno prolongado além do levantamento (estimado)"] : [])
    ];
    const line = [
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
      value(row.mass, 2)
    ];

    if (materials.length > 0) materials.forEach((_, m) => line.push(value(row.interval?.materials?.[m] ?? null, 2)));
    if (curvature) line.push(value(row.interval?.curvature?.cut ?? null, 2), value(row.interval?.curvature?.fill ?? null, 2));

    line.push(notes.join(", "));
    rows.push(line);
  });

  const { totals } = earthwork;
  const summary: ReadonlyArray<readonly [string, number]> = [
    ["Fator de homogeneização", settings.homogenization],
    ["Empolamento (%)", settings.swell],
    ["Volume de corte (m³)", totals.cut],
    ["Volume de aterro (m³)", totals.fill],
    ["Aterro homogeneizado (m³)", totals.adjustedFill],
    ["Saldo corte aproveitável - aterro (m³)", totals.balance],
    ["Bota-fora (m³)", totals.waste],
    ["Bota-fora solto (m³)", totals.looseWaste],
    ["Empréstimo (m³)", totals.borrow],
    ["Empréstimo solto (m³)", totals.looseBorrow],
    ["Corte solto (m³)", totals.looseCut],
    ["Comprimento sem volume (m)", earthwork.missingLength],
    ...(materials.length > 0 ? ([["Corte sem aproveitamento (m³)", totals.unusable]] as const) : []),
    ...(curvature ? ([["Correção de curvatura no corte (m³)", totals.curvatureCut], ["Correção de curvatura no aterro (m³)", totals.curvatureFill]] as const) : [])
  ];

  rows.push([], ["Resumo"]);
  for (const [name, number] of summary) rows.push([name, value(number, 2)]);

  if (totals.materials.length > 0) {
    rows.push([], ["Materiais", "Aproveitável", "Homogeneização", "Empolamento (%)", "Corte (m³)", "Corte solto (m³)"]);
    for (const material of totals.materials) rows.push([cell(material.name), material.reusable ? "sim" : "não", value(material.homogenization, 3), value(material.swell, 1), value(material.cut, 2), value(material.loose, 2)]);
  }

  const haul = earthwork.haul;

  if (haul !== null) {
    const haulSettings = settings.haul;

    rows.push([], ["Distribuição do transporte (diagrama de massas)"]);
    rows.push(["Estaca inicial", "Estaca final", "Ordenada da linha (m³)", "Sentido", "Volume (m³)", "DMT (m)", "Momento (m³·m)", "Além do transporte livre (m³·m)", "Compensado"]);

    for (const lobe of haul.lobes) {
      rows.push([
        formatStation(lobe.from, alignment.stationFormat, alignment.stationInterval),
        formatStation(lobe.to, alignment.stationFormat, alignment.stationInterval),
        value(lobe.level, 2),
        lobe.direction === "forward" ? "avante (corte → aterro)" : "ré (aterro ← corte)",
        value(lobe.volume, 2),
        value(lobe.dmt, 1),
        value(lobe.moment, 1),
        value(lobe.overhaul, 1),
        lobe.economic ? "sim" : "não (DMT acima do máximo)"
      ]);
    }

    const totalsRows: ReadonlyArray<readonly [string, number]> = [
      ["Transporte livre (m)", haulSettings?.freeHaul ?? 0],
      ["Distância ao bota-fora (m)", haulSettings?.wasteDistance ?? 0],
      ["Distância à jazida de empréstimo (m)", haulSettings?.borrowDistance ?? 0],
      ["DMT máxima para compensar (m, 0 = sem limite)", haulSettings?.maxHaul ?? 0],
      ["Volume compensado longitudinalmente (m³)", haul.compensated],
      ["DMT média da compensação (m)", haul.averageDmt],
      ["Momento da compensação (m³·m)", haul.compensatedMoment],
      ["Bota-fora a transportar (m³)", haul.wasteVolume],
      ["Momento do bota-fora (m³·m)", haul.wasteMoment],
      ["Empréstimo a transportar (m³)", haul.borrowVolume],
      ["Momento do empréstimo (m³·m)", haul.borrowMoment],
      ["Momento total de transporte (m³·m)", haul.totalMoment],
      ["Momento além do transporte livre (m³·m)", haul.overhaulMoment]
    ];

    rows.push([]);
    for (const [name, number] of totalsRows) rows.push([name, value(number, 2)]);
  }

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

const KIND_LABELS: Readonly<Record<CurveRow["kind"], string>> = { corner: "Vértice vivo", circular: "Circular", spiral: "Espiral–circular–espiral" };

/** Tabela de curvas horizontais: um registro por PI, com raio, espirais, tangentes e as estacas TS, SC, CS e ST. */
export function serializeCurveTableToCsv(alignment: CadAlignment, curves: ReadonlyArray<CurveRow>): string {
  const station = (stationValue: number): string => formatStation(stationValue, alignment.stationFormat, alignment.stationInterval);
  const rows = [
    [
      "Alinhamento", "PI", "Tipo", "Deflexão (°)", "Raio (m)", "Ls entrada (m)", "Ls saída (m)", "Arco (m)", "Tangente entrada (m)", "Tangente saída (m)",
      "TS/PC", "SC", "CS", "ST/PT", "Estaca TS/PC (m)", "Estaca ST/PT (m)"
    ]
  ];

  for (const curve of curves) {
    const hasCurve = curve.radius !== null;

    rows.push([
      cell(alignment.name),
      String(curve.index + 1),
      KIND_LABELS[curve.kind],
      value(curve.deflection, 4),
      value(curve.radius),
      hasCurve ? value(curve.lsIn) : "",
      hasCurve ? value(curve.lsOut) : "",
      hasCurve ? value(curve.arcLength) : "",
      hasCurve ? value(curve.tangentIn) : "",
      hasCurve ? value(curve.tangentOut) : "",
      station(curve.startStation),
      hasCurve && curve.lsIn > 0 ? station(curve.scStation) : "",
      hasCurve && curve.lsOut > 0 ? station(curve.csStation) : "",
      station(curve.endStation),
      value(curve.startStation),
      value(curve.endStation)
    ]);
  }

  return csv(rows);
}

/** Superelevação e superlargura por estaca: inclinações, larguras e cotas do eixo e das bordas da plataforma. */
export function serializeSuperelevationToCsv(alignment: CadAlignment, analysis: AlignmentAnalysis): string {
  const rows = [
    [
      "Alinhamento", "Estaca", "Distância (m)", "Inclinação esq. (%)", "Inclinação dir. (%)", "Superlargura esq. (m)", "Superlargura dir. (m)",
      "Largura esq. (m)", "Largura dir. (m)", "Cota eixo (m)", "Cota borda esq. (m)", "Cota borda dir. (m)"
    ]
  ];

  for (const row of analysis.platform) {
    rows.push([
      cell(alignment.name),
      formatStation(row.station, alignment.stationFormat, alignment.stationInterval),
      value(row.station),
      value(row.leftSlope, 2),
      value(row.rightSlope, 2),
      value(row.leftWidening),
      value(row.rightWidening),
      value(row.leftWidth),
      value(row.rightWidth),
      value(row.axis),
      value(row.leftEdge),
      value(row.rightEdge)
    ]);
  }

  return csv(rows);
}
