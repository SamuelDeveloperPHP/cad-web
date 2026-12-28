/**
 * Volumes de terraplenagem a partir das áreas das seções transversais, pelos métodos da média das áreas e
 * prismoidal, com o diagrama de massas (Brückner). Estacas e comprimentos em metros, áreas em m² e volumes em m³.
 */

export type VolumeMethod = "average" | "prismoidal";

export type EarthworkSettings = Readonly<{
  method: VolumeMethod;
  // Volume de corte (no terreno natural) necessário para 1 m³ de aterro compactado; 1 = sem ajuste.
  homogenization: number;
  // Empolamento do material escavado, em %, para os volumes soltos (transporte).
  swell: number;
}>;

export const DEFAULT_EARTHWORK: EarthworkSettings = { method: "average", homogenization: 1, swell: 0 };

export function validateEarthworkSettings(settings: EarthworkSettings): string | null {
  if (settings.method !== "average" && settings.method !== "prismoidal") return "Método de volume desconhecido.";
  if (!(Number.isFinite(settings.homogenization) && settings.homogenization > 0)) return "O fator de homogeneização deve ser maior que zero.";
  if (!(Number.isFinite(settings.swell) && settings.swell >= 0)) return "O empolamento não pode ser negativo.";

  return null;
}

export type CutFill = Readonly<{ cut: number; fill: number }>;

export type EarthworkSection = Readonly<{
  station: number;
  // Áreas da seção; null quando ela não tem projeto (sem terreno ou sem greide).
  areas: CutFill | null;
  // Seção no meio do trecho que termina nesta estaca (método prismoidal).
  middle?: CutFill | null;
}>;

export type EarthworkRow = Readonly<{
  station: number;
  areas: CutFill | null;
  // Trecho que termina nesta estaca; null na primeira e onde falta uma das seções.
  interval: Readonly<{ length: number; cut: number; fill: number; method: VolumeMethod }> | null;
  // Acumulados até a estaca: corte, aterro (geométrico) e ordenada de massa (corte − aterro × homogeneização).
  cutTotal: number;
  fillTotal: number;
  mass: number;
}>;

export type EarthworkTotals = Readonly<{
  cut: number;
  fill: number;
  // Aterro já multiplicado pelo fator de homogeneização.
  adjustedFill: number;
  // Corte − aterro ajustado: positivo sobra material (bota-fora), negativo falta (empréstimo).
  balance: number;
  waste: number;
  borrow: number;
  // Volumes soltos, com o empolamento.
  looseCut: number;
  looseWaste: number;
  looseBorrow: number;
}>;

export type EarthworkResult = Readonly<{
  rows: ReadonlyArray<EarthworkRow>;
  totals: EarthworkTotals;
  // Comprimento (m) sem volume por falta de seção.
  missingLength: number;
  // Trechos calculados pela média das áreas por falta da seção do meio.
  fallbacks: number;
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
  const rows: EarthworkRow[] = [];
  let cutTotal = 0;
  let fillTotal = 0;
  let missingLength = 0;
  let fallbacks = 0;

  sections.forEach((section, index) => {
    const previous = sections[index - 1];
    let interval: EarthworkRow["interval"] = null;

    if (previous !== undefined) {
      const length = section.station - previous.station;

      if (previous.areas === null || section.areas === null) {
        missingLength += length;
      } else {
        const middle = settings.method === "prismoidal" ? (section.middle ?? null) : null;

        if (settings.method === "prismoidal" && middle === null) fallbacks++;

        interval =
          middle === null
            ? { length, cut: averageEndAreaVolume(previous.areas.cut, section.areas.cut, length), fill: averageEndAreaVolume(previous.areas.fill, section.areas.fill, length), method: "average" }
            : { length, cut: prismoidalVolume(previous.areas.cut, middle.cut, section.areas.cut, length), fill: prismoidalVolume(previous.areas.fill, middle.fill, section.areas.fill, length), method: "prismoidal" };
        cutTotal += interval.cut;
        fillTotal += interval.fill;
      }
    }

    rows.push({ station: section.station, areas: section.areas, interval, cutTotal, fillTotal, mass: cutTotal - fillTotal * settings.homogenization });
  });

  const adjustedFill = fillTotal * settings.homogenization;
  const balance = cutTotal - adjustedFill;
  const waste = Math.max(0, balance);
  const borrow = Math.max(0, -balance);
  const loose = 1 + settings.swell / 100;

  return {
    rows,
    totals: { cut: cutTotal, fill: fillTotal, adjustedFill, balance, waste, borrow, looseCut: cutTotal * loose, looseWaste: waste * loose, looseBorrow: borrow * loose },
    missingLength,
    fallbacks
  };
}
