/**
 * Volumes de terraplenagem a partir das áreas das seções transversais, pelos métodos da média das áreas e
 * prismoidal, com o diagrama de massas (Brückner). Estacas e comprimentos em metros, áreas em m² e volumes em m³.
 */

import type { AlignmentCurvature } from "./alignment";
import type { AreaMoment, LayerBoundary } from "./crossSection";
import { distributeMass, validateHaulSettings, type HaulResult, type HaulSettings } from "./massHaul";

export type VolumeMethod = "average" | "prismoidal";

// Camada de material: a primeira (de cima) começa no terreno; as seguintes começam no `boundary`.
export type MaterialBoundary = Readonly<{
  // `elevation`: cota do topo da camada; `depth`: profundidade do topo abaixo do terreno. Valores em metros.
  kind: "elevation" | "depth";
  // Valores por estaca (interpolados; fora do intervalo vale o valor da ponta).
  points: ReadonlyArray<Readonly<{ station: number; value: number }>>;
}>;

export type MaterialCategory = Readonly<{
  id: string;
  name: string;
  boundary?: MaterialBoundary;
  // Pode compor aterro (rocha, por exemplo, pode não poder).
  reusable: boolean;
  // Próprios da camada; ausentes valem os gerais.
  homogenization?: number;
  swell?: number;
}>;

export type EarthworkSettings = Readonly<{
  method: VolumeMethod;
  // Volume de corte (no terreno natural) necessário para 1 m³ de aterro compactado; 1 = sem ajuste.
  homogenization: number;
  // Empolamento do material escavado, em %, para os volumes soltos (transporte).
  swell: number;
  // Correção de curvatura (teorema de Pappus) nos trechos em curva.
  curvature?: boolean;
  // Categorias de material de cima para baixo; vazio ou ausente = material único.
  materials?: ReadonlyArray<MaterialCategory>;
  // Distribuição do diagrama de massas e transporte; ausente = não calcula.
  haul?: HaulSettings;
}>;

export const DEFAULT_EARTHWORK: EarthworkSettings = { method: "average", homogenization: 1, swell: 0 };

export function validateEarthworkSettings(settings: EarthworkSettings): string | null {
  if (settings.method !== "average" && settings.method !== "prismoidal") return "Método de volume desconhecido.";
  if (!(Number.isFinite(settings.homogenization) && settings.homogenization > 0)) return "O fator de homogeneização deve ser maior que zero.";
  if (!(Number.isFinite(settings.swell) && settings.swell >= 0)) return "O empolamento não pode ser negativo.";

  const materials = settings.materials ?? [];
  const names = new Set<string>();

  for (const [index, material] of materials.entries()) {
    if (material.name.trim() === "") return "Toda categoria de material precisa de um nome.";
    if (names.has(material.id)) return "Há categorias de material repetidas.";
    names.add(material.id);
    if (material.homogenization !== undefined && !(Number.isFinite(material.homogenization) && material.homogenization > 0)) return `A homogeneização de "${material.name}" deve ser maior que zero.`;
    if (material.swell !== undefined && !(Number.isFinite(material.swell) && material.swell >= 0)) return `O empolamento de "${material.name}" não pode ser negativo.`;

    if (index === 0) continue;

    const boundary = material.boundary;

    if (boundary === undefined || boundary.points.length === 0) return `Informe onde começa a camada "${material.name}" (cota ou profundidade por estaca).`;
    if (boundary.kind !== "elevation" && boundary.kind !== "depth") return `O limite de "${material.name}" é inválido.`;
    if (!boundary.points.every((point) => Number.isFinite(point.station) && Number.isFinite(point.value) && (boundary.kind === "elevation" || point.value >= 0))) return `O limite de "${material.name}" tem valores inválidos (a profundidade não pode ser negativa).`;
  }

  return settings.haul === undefined ? null : validateHaulSettings(settings.haul);
}

/** Valor do limite de uma camada na estaca (interpolado; fora dos pontos vale o da ponta). */
export function materialBoundaryValueAt(boundary: MaterialBoundary, station: number): number {
  const points = [...boundary.points].sort((a, b) => a.station - b.station);

  if (station <= points[0]!.station) return points[0]!.value;

  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;

    if (station <= b.station) return b.station > a.station ? a.value + ((b.value - a.value) * (station - a.station)) / (b.station - a.station) : b.value;
  }

  return points[points.length - 1]!.value;
}

/** Limites das camadas (da segunda em diante) na estaca, no formato da seção transversal. */
export function materialBoundariesAt(materials: ReadonlyArray<MaterialCategory>, station: number): LayerBoundary[] {
  return materials.slice(1).map((material) => (material.boundary === undefined ? { kind: "depth" as const, value: 0 } : { kind: material.boundary.kind, value: materialBoundaryValueAt(material.boundary, station) }));
}

export type CutFill = Readonly<{
  cut: number;
  fill: number;
  // Primeiros momentos (m³, em relação ao eixo) para o centroide de cada área; sem eles não há correção de curvatura.
  cutMoment?: number;
  fillMoment?: number;
  // Corte de cada camada de material (mesma ordem de `settings.materials`).
  materials?: ReadonlyArray<AreaMoment>;
}>;

export type EarthworkSection = Readonly<{
  station: number;
  // Áreas da seção; null quando ela não tem projeto (sem terreno ou sem greide).
  areas: CutFill | null;
  // Seção no meio do trecho que termina nesta estaca (método prismoidal).
  middle?: CutFill | null;
  // Curvatura do eixo no trecho que termina nesta estaca (no meio dele); null/ausente = reta.
  curve?: AlignmentCurvature | null;
}>;

export type EarthworkRow = Readonly<{
  station: number;
  areas: CutFill | null;
  // Trecho que termina nesta estaca; null na primeira e onde falta uma das seções.
  interval: Readonly<{
    length: number;
    cut: number;
    fill: number;
    method: VolumeMethod;
    // Corte de cada camada de material (com a correção de curvatura, se houver).
    materials?: ReadonlyArray<number>;
    // Quanto a correção de curvatura mudou o volume do trecho (m³; negativo = diminuiu).
    curvature?: Readonly<{ cut: number; fill: number }>;
  }> | null;
  // Acumulados até a estaca: corte, aterro (geométrico) e ordenada de massa
  // (corte aproveitável equivalente − aterro × homogeneização).
  cutTotal: number;
  fillTotal: number;
  mass: number;
}>;

export type MaterialTotals = Readonly<{
  id: string;
  name: string;
  reusable: boolean;
  homogenization: number;
  swell: number;
  // m³ no terreno natural e soltos (com o empolamento da camada).
  cut: number;
  loose: number;
}>;

export type EarthworkTotals = Readonly<{
  cut: number;
  fill: number;
  // Aterro já multiplicado pelo fator de homogeneização.
  adjustedFill: number;
  // Corte aproveitável (equivalente) − aterro ajustado: positivo sobra material, negativo falta.
  balance: number;
  // Bota-fora: sobra do saldo mais o corte que não pode virar aterro.
  waste: number;
  borrow: number;
  // Volumes soltos, com o empolamento.
  looseCut: number;
  looseWaste: number;
  looseBorrow: number;
  // Corte sem aproveitamento (camadas não reutilizáveis), natural e solto.
  unusable: number;
  looseUnusable: number;
  // Por categoria de material (vazio quando o material é único).
  materials: ReadonlyArray<MaterialTotals>;
  // Efeito da correção de curvatura no total (m³; negativo = diminuiu).
  curvatureCut: number;
  curvatureFill: number;
}>;

export type EarthworkResult = Readonly<{
  rows: ReadonlyArray<EarthworkRow>;
  totals: EarthworkTotals;
  // Comprimento (m) sem volume por falta de seção.
  missingLength: number;
  // Trechos calculados pela média das áreas por falta da seção do meio.
  fallbacks: number;
  // Trechos em curva que ficaram sem correção por falta dos momentos ou raio fora da faixa.
  curvatureSkipped: number;
  // Distribuição do diagrama de massas; null quando não pedida.
  haul: HaulResult | null;
}>;

/** Média das áreas: V = L (A1 + A2) / 2. */
export function averageEndAreaVolume(first: number, last: number, length: number): number {
  return (length * (first + last)) / 2;
}

/** Prismoidal: V = L (A1 + 4 Am + A2) / 6, com Am medida na seção do meio. */
export function prismoidalVolume(first: number, middle: number, last: number, length: number): number {
  return (length * (first + 4 * middle + last)) / 6;
}

export function earthworkVolumes(sections: ReadonlyArray<EarthworkSection>, settings: EarthworkSettings): EarthworkResult {
  const categories = settings.materials !== undefined && settings.materials.length > 0 ? settings.materials : null;
  const homogenizationOf = (index: number): number => categories?.[index]?.homogenization ?? settings.homogenization;
  const swellOf = (index: number): number => categories?.[index]?.swell ?? settings.swell;
  const rows: EarthworkRow[] = [];
  const materialTotals = (categories ?? []).map(() => 0);
  let cutTotal = 0;
  let fillTotal = 0;
  let curvatureCut = 0;
  let curvatureFill = 0;
  let missingLength = 0;
  let fallbacks = 0;
  let curvatureSkipped = 0;

  // Camadas de uma seção; sem informação por camada, todo o corte vai para a primeira.
  const layersOf = (areas: CutFill): ReadonlyArray<AreaMoment> =>
    categories === null
      ? []
      : categories.map((_, index) => areas.materials?.[index] ?? (index === 0 && areas.materials === undefined ? { area: areas.cut, moment: areas.cutMoment ?? 0 } : { area: 0, moment: 0 }));

  // Área efetiva pelo teorema de Pappus: o volume é a área vezes o caminho do seu centroide, que fica a
  // (R − e)/R do caminho do eixo (e positivo do lado do centro da curva).
  const effective = (area: number, moment: number | undefined, curve: AlignmentCurvature | null | undefined): { value: number; skipped: boolean } => {
    if (settings.curvature !== true || curve === null || curve === undefined || area <= 1e-12) return { value: area, skipped: false };
    if (moment === undefined || !(curve.radius > 0)) return { value: area, skipped: true };

    const factor = 1 - ((moment / area) * curve.centerSide) / curve.radius;

    return { value: area * Math.min(2, Math.max(0, factor)), skipped: false };
  };

  sections.forEach((section, index) => {
    const previous = sections[index - 1];
    let interval: EarthworkRow["interval"] = null;

    if (previous !== undefined) {
      const length = section.station - previous.station;

      if (previous.areas === null || section.areas === null) {
        missingLength += length;
      } else {
        const middle = settings.method === "prismoidal" ? (section.middle ?? null) : null;
        const curve = section.curve;
        let skipped = false;

        if (settings.method === "prismoidal" && middle === null) fallbacks++;

        // Volume do trecho para um conjunto (corte, aterro ou uma camada) nas três seções.
        const volume = (first: [number, number | undefined], center: [number, number | undefined] | null, last: [number, number | undefined]): { value: number; raw: number } => {
          const a1 = effective(first[0], first[1], curve);
          const a2 = effective(last[0], last[1], curve);
          const am = center === null ? null : effective(center[0], center[1], curve);

          skipped = skipped || a1.skipped || a2.skipped || (am?.skipped ?? false);

          return am === null
            ? { value: averageEndAreaVolume(a1.value, a2.value, length), raw: averageEndAreaVolume(first[0], last[0], length) }
            : { value: prismoidalVolume(a1.value, am.value, a2.value, length), raw: prismoidalVolume(first[0], center![0], last[0], length) };
        };

        const cut = volume([previous.areas.cut, previous.areas.cutMoment], middle === null ? null : [middle.cut, middle.cutMoment], [section.areas.cut, section.areas.cutMoment]);
        const fill = volume([previous.areas.fill, previous.areas.fillMoment], middle === null ? null : [middle.fill, middle.fillMoment], [section.areas.fill, section.areas.fillMoment]);
        let materials: number[] | undefined;

        if (categories !== null) {
          const first = layersOf(previous.areas);
          const last = layersOf(section.areas);
          const center = middle === null ? null : layersOf(middle);

          materials = categories.map((_, m) => volume([first[m]!.area, first[m]!.moment], center === null ? null : [center[m]!.area, center[m]!.moment], [last[m]!.area, last[m]!.moment]).value);
        }

        if (skipped) curvatureSkipped++;

        const correction = settings.curvature === true && curve !== null && curve !== undefined && !skipped ? { cut: cut.value - cut.raw, fill: fill.value - fill.raw } : undefined;

        interval = {
          length,
          cut: cut.value,
          fill: fill.value,
          method: middle === null ? "average" : "prismoidal",
          ...(materials !== undefined ? { materials } : {}),
          ...(correction !== undefined ? { curvature: correction } : {})
        };
        cutTotal += interval.cut;
        fillTotal += interval.fill;
        curvatureCut += correction?.cut ?? 0;
        curvatureFill += correction?.fill ?? 0;
        materials?.forEach((value, m) => {
          materialTotals[m]! += value;
        });
      }
    }

    // Corte aproveitável convertido para o equivalente em terreno natural do fator geral.
    const usable =
      categories === null ? cutTotal : categories.reduce((sum, material, m) => sum + (material.reusable ? materialTotals[m]! * (settings.homogenization / homogenizationOf(m)) : 0), 0);

    rows.push({ station: section.station, areas: section.areas, interval, cutTotal, fillTotal, mass: usable - fillTotal * settings.homogenization });
  });

  const adjustedFill = fillTotal * settings.homogenization;
  const materialSummary: MaterialTotals[] = (categories ?? []).map((material, m) => ({
    id: material.id,
    name: material.name,
    reusable: material.reusable,
    homogenization: homogenizationOf(m),
    swell: swellOf(m),
    cut: materialTotals[m]!,
    loose: materialTotals[m]! * (1 + swellOf(m) / 100)
  }));
  const usableCut = categories === null ? cutTotal : materialSummary.reduce((sum, material) => sum + (material.reusable ? material.cut * (settings.homogenization / material.homogenization) : 0), 0);
  const unusable = materialSummary.reduce((sum, material) => sum + (material.reusable ? 0 : material.cut), 0);
  const looseUnusable = materialSummary.reduce((sum, material) => sum + (material.reusable ? 0 : material.loose), 0);
  const looseCut = categories === null ? cutTotal * (1 + settings.swell / 100) : materialSummary.reduce((sum, material) => sum + material.loose, 0);
  const balance = usableCut - adjustedFill;
  const surplus = Math.max(0, balance);
  const borrow = Math.max(0, -balance);
  // Sobra do saldo solta com o empolamento médio do corte aproveitável.
  const looseFactor = cutTotal - unusable > 1e-12 ? (looseCut - looseUnusable) / (cutTotal - unusable) : 1 + settings.swell / 100;

  return {
    rows,
    totals: {
      cut: cutTotal,
      fill: fillTotal,
      adjustedFill,
      balance,
      waste: surplus + unusable,
      borrow,
      looseCut,
      looseWaste: surplus * looseFactor + looseUnusable,
      looseBorrow: borrow * (1 + settings.swell / 100),
      unusable,
      looseUnusable,
      materials: materialSummary,
      curvatureCut,
      curvatureFill
    },
    missingLength,
    fallbacks,
    curvatureSkipped,
    haul: settings.haul === undefined ? null : distributeMass(rows.map((row) => ({ station: row.station, mass: row.mass })), settings.haul, unusable)
  };
}
