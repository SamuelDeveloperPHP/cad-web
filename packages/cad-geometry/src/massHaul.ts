/**
 * Distribuição do diagrama de massas (Brückner): linhas de compensação horizontais, volumes compensados no
 * sentido longitudinal, distância média de transporte (DMT) e momentos de transporte. Estacas e distâncias em
 * metros, volumes em m³ e momentos em m³·m.
 */

export type MassPoint = Readonly<{ station: number; mass: number }>;

// Linha de compensação escolhida pelo projetista: vale da estaca `from` até a próxima linha (ou o fim).
export type HaulLevel = Readonly<{ from: number; ordinate: number }>;

export type HaulSettings = Readonly<{
  // Distância de transporte livre (m): a DMT até aqui não gera momento a pagar.
  freeHaul: number;
  // Distância média (m) do trecho até o bota-fora e até a jazida de empréstimo.
  wasteDistance: number;
  borrowDistance: number;
  // DMT máxima (m) para compensar no sentido longitudinal; acima disso o volume vai para bota-fora e
  // empréstimo. 0 = sem limite.
  maxHaul: number;
  // Linhas de compensação definidas à mão; vazio ou ausente = automáticas.
  levels?: ReadonlyArray<HaulLevel>;
}>;

export const DEFAULT_HAUL: HaulSettings = { freeHaul: 50, wasteDistance: 0, borrowDistance: 0, maxHaul: 0 };

export function validateHaulSettings(settings: HaulSettings): string | null {
  const values = [settings.freeHaul, settings.wasteDistance, settings.borrowDistance, settings.maxHaul];

  if (!values.every((value) => Number.isFinite(value) && value >= 0)) return "As distâncias de transporte não podem ser negativas.";

  for (const level of settings.levels ?? []) {
    if (!Number.isFinite(level.from) || !Number.isFinite(level.ordinate)) return "As linhas de compensação têm valores inválidos.";
  }

  return null;
}

export type HaulLobe = Readonly<{
  // Estacas onde a linha de compensação encontra a curva.
  from: number;
  to: number;
  // Ordenada da linha.
  level: number;
  // `forward`: corte antes do aterro no sentido das estacas (a curva fica acima da linha).
  direction: "forward" | "backward";
  // Volume compensado: maior distância entre a curva e a linha (m³ de corte equivalente).
  volume: number;
  peakStation: number;
  // Momento de transporte: área entre a curva e a linha (m³·m).
  moment: number;
  // Distância média de transporte = momento / volume.
  dmt: number;
  // Volume × (DMT − transporte livre), quando positivo.
  overhaul: number;
  // false quando a DMT passa do máximo e o volume vai para bota-fora e empréstimo.
  economic: boolean;
}>;

export type HaulResult = Readonly<{
  lobes: ReadonlyArray<HaulLobe>;
  // Volume compensado no sentido longitudinal (só os econômicos) e o momento correspondente.
  compensated: number;
  compensatedMoment: number;
  averageDmt: number;
  compensatedOverhaul: number;
  // O que sobra da compensação: bota-fora (inclui o material não aproveitável) e empréstimo.
  wasteVolume: number;
  borrowVolume: number;
  wasteMoment: number;
  borrowMoment: number;
  // Soma de todos os momentos e do que passa do transporte livre.
  totalMoment: number;
  overhaulMoment: number;
}>;

type RawLobe = { from: number; to: number; level: number; sign: 1 | -1; peak: number; peakStation: number; area: number };

const epsilonFor = (points: ReadonlyArray<MassPoint>): number => {
  let largest = 1;

  for (const point of points) largest = Math.max(largest, Math.abs(point.mass));

  return 1e-9 * largest;
};

function massAt(points: ReadonlyArray<MassPoint>, station: number): number {
  if (station <= points[0]!.station) return points[0]!.mass;

  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;

    if (station <= b.station) {
      const span = b.station - a.station;

      return span > 0 ? a.mass + ((b.mass - a.mass) * (station - a.station)) / span : b.mass;
    }
  }

  return points[points.length - 1]!.mass;
}

/** Excursões fechadas da curva em torno de `level`, dentro de [from, to]: da saída ao retorno à linha. */
function closedExcursions(points: ReadonlyArray<MassPoint>, level: number, from: number, to: number): RawLobe[] {
  if (!(to > from)) return [];

  const eps = epsilonFor(points);
  const vertices: Array<{ s: number; d: number }> = [{ s: from, d: massAt(points, from) - level }];

  for (const point of points) {
    if (point.station > from + 1e-9 && point.station < to - 1e-9) vertices.push({ s: point.station, d: point.mass - level });
  }

  vertices.push({ s: to, d: massAt(points, to) - level });

  // Cruzamentos entre vértices consecutivos viram vértices sobre a linha.
  const dense: Array<{ s: number; d: number }> = [];

  vertices.forEach((vertex, index) => {
    const previous = vertices[index - 1];

    if (previous !== undefined && Math.abs(previous.d) > eps && Math.abs(vertex.d) > eps && previous.d * vertex.d < 0) {
      dense.push({ s: previous.s + ((vertex.s - previous.s) * previous.d) / (previous.d - vertex.d), d: 0 });
    }

    dense.push({ s: vertex.s, d: Math.abs(vertex.d) <= eps ? 0 : vertex.d });
  });

  const lobes: RawLobe[] = [];
  let anchor = -1;

  dense.forEach((vertex, index) => {
    if (vertex.d !== 0) return;

    if (anchor >= 0 && index - anchor > 1) {
      let peak = 0;
      let peakStation = dense[anchor]!.s;
      let area = 0;

      for (let k = anchor; k < index; k++) {
        const a = dense[k]!;
        const b = dense[k + 1]!;

        area += ((Math.abs(a.d) + Math.abs(b.d)) / 2) * (b.s - a.s);

        if (Math.abs(b.d) > Math.abs(peak)) {
          peak = b.d;
          peakStation = b.s;
        }
      }

      lobes.push({ from: dense[anchor]!.s, to: vertex.s, level, sign: peak > 0 ? 1 : -1, peak: Math.abs(peak), peakStation, area });
    }

    anchor = index;
  });

  return lobes;
}

/** Linhas automáticas: degraus nos mínimos (ou máximos) locais que a curva não volta a cruzar. */
function automaticLobes(points: ReadonlyArray<MassPoint>): RawLobe[] {
  const eps = epsilonFor(points);
  const end = points[points.length - 1]!.station;
  const lobes: RawLobe[] = [];
  let level = points[0]!.mass;
  let from = points[0]!.station;

  for (let guard = 0; guard < points.length * 2 + 10; guard++) {
    const found = closedExcursions(points, level, from, end);
    lobes.push(...found);

    const closedUntil = found.reduce((latest, lobe) => Math.max(latest, lobe.to), from);
    const tail = points.filter((point) => point.station > closedUntil + 1e-9);

    if (tail.length === 0) break;

    // Do que resta, olha o lado para onde a curva termina: sobra (acima) ou falta (abaixo).
    const sign = points[points.length - 1]!.mass > level + eps ? 1 : points[points.length - 1]!.mass < level - eps ? -1 : 0;

    if (sign === 0) break;

    // Candidato: ponto da cauda que é o menor (maior) valor dali em diante, acima (abaixo) da linha atual e
    // precedido por um ponto mais alto (baixo): ali a curva "volta" a uma altura que ela não abandona mais.
    const values = tail.map((point) => sign * point.mass);
    const suffixMin = values.slice();

    for (let i = suffixMin.length - 2; i >= 0; i--) suffixMin[i] = Math.min(suffixMin[i]!, suffixMin[i + 1]!);

    let candidate = -1;
    let peakBefore = sign * massAt(points, closedUntil);

    for (let i = 0; i < tail.length; i++) {
      const value = values[i]!;

      if (value > sign * level + eps && value <= suffixMin[i]! + eps && peakBefore > value + eps) {
        candidate = i;
        break;
      }

      peakBefore = Math.max(peakBefore, value);
    }

    if (candidate < 0) break;

    level = tail[candidate]!.mass;
    from = closedUntil;
  }

  return lobes;
}

function manualLobes(points: ReadonlyArray<MassPoint>, levels: ReadonlyArray<HaulLevel>): RawLobe[] {
  const sorted = [...levels].sort((a, b) => a.from - b.from);
  const end = points[points.length - 1]!.station;

  return sorted.flatMap((level, index) => closedExcursions(points, level.ordinate, level.from, sorted[index + 1]?.from ?? end));
}

/** Distribui a curva de massas (ordenadas em m³ de corte equivalente, crescente em `station`). */
export function distributeMass(points: ReadonlyArray<MassPoint>, settings: HaulSettings, unusableWaste = 0): HaulResult {
  const empty: HaulResult = {
    lobes: [],
    compensated: 0,
    compensatedMoment: 0,
    averageDmt: 0,
    compensatedOverhaul: 0,
    wasteVolume: unusableWaste,
    borrowVolume: 0,
    wasteMoment: unusableWaste * settings.wasteDistance,
    borrowMoment: 0,
    totalMoment: unusableWaste * settings.wasteDistance,
    overhaulMoment: unusableWaste * Math.max(0, settings.wasteDistance - settings.freeHaul)
  };

  if (points.length < 2) return empty;

  const raw = settings.levels !== undefined && settings.levels.length > 0 ? manualLobes(points, settings.levels) : automaticLobes(points);
  const lobes: HaulLobe[] = raw
    .filter((lobe) => lobe.peak > epsilonFor(points) && lobe.to > lobe.from)
    .sort((a, b) => a.from - b.from)
    .map((lobe) => {
      const dmt = lobe.area / lobe.peak;

      return {
        from: lobe.from,
        to: lobe.to,
        level: lobe.level,
        direction: lobe.sign > 0 ? "forward" : "backward",
        volume: lobe.peak,
        peakStation: lobe.peakStation,
        moment: lobe.area,
        dmt,
        overhaul: lobe.peak * Math.max(0, dmt - settings.freeHaul),
        economic: settings.maxHaul <= 0 || dmt <= settings.maxHaul + 1e-9
      };
    });
  const economic = lobes.filter((lobe) => lobe.economic);

  // O que a compensação não cobre: variações da curva fora dos lobes econômicos (sobra = bota-fora, falta = empréstimo).
  let waste = 0;
  let borrow = 0;

  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const length = b.station - a.station;
    const delta = b.mass - a.mass;

    if (length <= 0 || delta === 0) continue;

    let covered = 0;

    for (const lobe of economic) covered += Math.max(0, Math.min(b.station, lobe.to) - Math.max(a.station, lobe.from));

    const outside = delta * (1 - Math.min(1, covered / length));

    if (outside > 0) waste += outside;
    else borrow -= outside;
  }

  const compensated = economic.reduce((sum, lobe) => sum + lobe.volume, 0);
  const compensatedMoment = economic.reduce((sum, lobe) => sum + lobe.moment, 0);
  const compensatedOverhaul = economic.reduce((sum, lobe) => sum + lobe.overhaul, 0);
  const wasteVolume = waste + unusableWaste;
  const wasteMoment = wasteVolume * settings.wasteDistance;
  const borrowMoment = borrow * settings.borrowDistance;

  return {
    lobes,
    compensated,
    compensatedMoment,
    averageDmt: compensated > 0 ? compensatedMoment / compensated : 0,
    compensatedOverhaul,
    wasteVolume,
    borrowVolume: borrow,
    wasteMoment,
    borrowMoment,
    totalMoment: compensatedMoment + wasteMoment + borrowMoment,
    overhaulMoment: compensatedOverhaul + wasteVolume * Math.max(0, settings.wasteDistance - settings.freeHaul) + borrow * Math.max(0, settings.borrowDistance - settings.freeHaul)
  };
}
