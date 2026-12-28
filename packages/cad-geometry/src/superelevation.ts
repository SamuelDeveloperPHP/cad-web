/**
 * Superelevação e superlargura de um eixo. As duas são tabelas por estaca (m) com valores nos dois lados e variação
 * linear entre estacas; fora do intervalo da tabela vale a seção-tipo (abaulamento normal e largura básica).
 * Inclinações em % (positiva = a pista desce do eixo para a borda, como o abaulamento) e larguras em metros.
 */

export type SuperelevationPivot = "axis" | "left" | "right";

export type SuperelevationPoint = Readonly<{ station: number; left: number; right: number }>;

export type SuperelevationSettings = Readonly<{
  // Linha de projeto que o greide representa: o eixo ou uma das bordas da plataforma.
  pivot: SuperelevationPivot;
  points: ReadonlyArray<SuperelevationPoint>;
}>;

// Largura acrescentada em cada lado (m) naquela estaca.
export type WideningPoint = Readonly<{ station: number; left: number; right: number }>;

export const MAX_SUPERELEVATION_PERCENT = 100;

function validateTable(points: ReadonlyArray<SuperelevationPoint | WideningPoint>, name: string): string | null {
  for (let index = 0; index < points.length; index++) {
    const point = points[index]!;

    if (![point.station, point.left, point.right].every((value) => Number.isFinite(value))) return `${name}: há valores inválidos.`;
    if (index > 0 && point.station <= points[index - 1]!.station + 1e-9) return `${name}: as estacas devem crescer sem repetir.`;
  }

  return null;
}

export function validateSuperelevation(settings: SuperelevationSettings): string | null {
  if (settings.pivot !== "axis" && settings.pivot !== "left" && settings.pivot !== "right") return "Superelevação: eixo de giro inválido.";

  const error = validateTable(settings.points, "Superelevação");

  if (error !== null) return error;

  return settings.points.some((point) => Math.abs(point.left) > MAX_SUPERELEVATION_PERCENT || Math.abs(point.right) > MAX_SUPERELEVATION_PERCENT)
    ? `Superelevação: as inclinações devem ficar entre −${MAX_SUPERELEVATION_PERCENT} % e ${MAX_SUPERELEVATION_PERCENT} %.`
    : null;
}

export function validateWidening(points: ReadonlyArray<WideningPoint>): string | null {
  const error = validateTable(points, "Superlargura");

  if (error !== null) return error;

  return points.some((point) => point.left < 0 || point.right < 0) ? "Superlargura: os acréscimos não podem ser negativos." : null;
}

/** Interpola a tabela na estaca; fora do intervalo devolve `outside`. */
function interpolate<T extends Readonly<{ station: number; left: number; right: number }>>(points: ReadonlyArray<T>, station: number, outside: Readonly<{ left: number; right: number }>): Readonly<{ left: number; right: number }> {
  const first = points[0];
  const last = points[points.length - 1];

  if (first === undefined || last === undefined || station < first.station - 1e-9 || station > last.station + 1e-9) return outside;

  let low = 0;
  let high = points.length - 1;

  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (points[middle]!.station <= station) low = middle;
    else high = middle;
  }

  const a = points[low]!;
  const b = points[high]!;
  const ratio = b.station > a.station ? Math.min(1, Math.max(0, (station - a.station) / (b.station - a.station))) : 0;

  return { left: a.left + (b.left - a.left) * ratio, right: a.right + (b.right - a.right) * ratio };
}

/** Inclinações (%) dos dois lados na estaca; sem tabela ou fora dela valem as do abaulamento normal. */
export function superelevationAt(settings: SuperelevationSettings | undefined, station: number, crownSlope: number): Readonly<{ left: number; right: number }> {
  return interpolate(settings?.points ?? [], station, { left: crownSlope, right: crownSlope });
}

/** Acréscimos (m) de largura nos dois lados na estaca. */
export function wideningAt(points: ReadonlyArray<WideningPoint> | undefined, station: number): Readonly<{ left: number; right: number }> {
  return interpolate(points ?? [], station, { left: 0, right: 0 });
}

export type SectionGeometry = Readonly<{
  // Larguras da plataforma em cada lado do eixo, já com a superlargura (m).
  leftWidth: number;
  rightWidth: number;
  // Inclinações em decimal (m/m); positiva = desce do eixo para a borda.
  leftFall: number;
  rightFall: number;
}>;

export type StationSection = Readonly<
  SectionGeometry & {
    // Diferença de cota do eixo em relação ao greide (m): zero quando o eixo é o eixo de giro.
    lift: number;
    leftSlope: number;
    rightSlope: number;
    leftWidening: number;
    rightWidening: number;
  }
>;

/** Forma da plataforma na estaca: larguras, inclinações e quanto o eixo fica acima/abaixo do greide. */
export function stationSection(
  base: Readonly<{ leftWidth: number; rightWidth: number; crossSlope: number }>,
  superelevation: SuperelevationSettings | undefined,
  widening: ReadonlyArray<WideningPoint> | undefined,
  station: number
): StationSection {
  const slopes = superelevationAt(superelevation, station, base.crossSlope);
  const extra = wideningAt(widening, station);
  const leftWidth = base.leftWidth + extra.left;
  const rightWidth = base.rightWidth + extra.right;
  const leftFall = slopes.left / 100;
  const rightFall = slopes.right / 100;
  const pivot = superelevation?.pivot ?? "axis";
  // Com o greide na borda, o eixo fica acima dela pela queda daquele lado.
  const lift = pivot === "left" ? leftFall * leftWidth : pivot === "right" ? rightFall * rightWidth : 0;

  return { leftWidth, rightWidth, leftFall, rightFall, lift, leftSlope: slopes.left, rightSlope: slopes.right, leftWidening: extra.left, rightWidening: extra.right };
}

// ------------------------------------------------------------------------------------------------
// Rampas de superelevação
// ------------------------------------------------------------------------------------------------

export type RampInput = Readonly<{
  // Estacas (m) em que a superelevação plena começa e termina.
  fullStart: number;
  fullEnd: number;
  // Comprimento da rampa de entrada e de saída (m): do ponto em que o lado externo fica plano até a superelevação plena.
  runoffIn: number;
  runoffOut: number;
  // Superelevação plena (%).
  e: number;
  // Lado do centro da curva: −1 = esquerda, +1 = direita (esse é o lado interno).
  side: -1 | 1;
}>;

export type SuperelevationRamp = Readonly<{ entry: ReadonlyArray<SuperelevationPoint>; exit: ReadonlyArray<SuperelevationPoint> }>;

/**
 * Pontos da tabela de uma curva: o lado externo sobe do abaulamento a zero (trecho em tangente = rampa × q / e) e
 * continua até ficar com a inclinação contrária ao do interno; daí a pista gira como um plano até a superelevação plena.
 * Os dois lados variam com a mesma taxa (e / rampa) e a saída é a imagem da entrada.
 */
export function superelevationRamp(input: RampInput, crownSlope: number): SuperelevationRamp | { error: string } {
  const { e, runoffIn, runoffOut, fullStart, fullEnd, side } = input;
  const q = crownSlope;

  if (![e, runoffIn, runoffOut, fullStart, fullEnd, q].every((value) => Number.isFinite(value))) return { error: "A rampa tem valores inválidos." };
  if (e < q - 1e-9) return { error: `A superelevação (${e}%) é menor que o abaulamento (${q}%): a curva fica com o abaulamento normal.` };
  if (e <= 0) return { error: "A superelevação deve ser maior que zero." };
  if (runoffIn <= 0 || runoffOut <= 0) return { error: "A rampa de superelevação deve ter comprimento maior que zero." };
  if (fullEnd < fullStart) return { error: "A curva é curta demais para a superelevação plena entre as rampas." };

  const pair = (outer: number, inner: number): { left: number; right: number } => (side > 0 ? { left: outer, right: inner } : { left: inner, right: outer });
  const tangentIn = (runoffIn * q) / e;
  const tangentOut = (runoffOut * q) / e;
  const point = (station: number, outer: number, inner: number): SuperelevationPoint => ({ station, ...pair(outer, inner) });

  return {
    entry: [point(fullStart - runoffIn - tangentIn, q, q), point(fullStart - runoffIn + tangentIn, -q, q), point(fullStart, -e, e)],
    exit: [point(fullEnd, -e, e), point(fullEnd + runoffOut - tangentOut, -q, q), point(fullEnd + runoffOut + tangentOut, q, q)]
  };
}

/** Junta as rampas (em ordem de estaca) numa tabela; rampas que se sobrepõem mantêm só as estacas de superelevação plena. */
export function mergeSuperelevationRamps(ramps: ReadonlyArray<SuperelevationRamp>): Readonly<{ points: SuperelevationPoint[]; overlaps: number }> {
  const points: SuperelevationPoint[] = [];
  let overlaps = 0;

  ramps.forEach((ramp, index) => {
    const previous = ramps[index - 1];
    const overlapping = previous !== undefined && previous.exit[2]!.station > ramp.entry[0]!.station + 1e-6;
    const entry = overlapping ? [ramp.entry[2]!] : ramp.entry;

    if (overlapping) {
      overlaps++;
      // Tira da saída anterior as estacas que ficaram dentro da entrada seguinte.
      while (points.length > 0 && points[points.length - 1]!.station > previous!.exit[0]!.station + 1e-9) points.pop();
    }

    for (const next of entry) {
      const last = points[points.length - 1];

      // Curvas tão próximas que as rampas se cruzam por inteiro: a estaca que volta atrás não entra.
      if (last !== undefined && next.station < last.station - 1e-6) {
        overlaps++;
        continue;
      }

      // Estacas que coincidem (fim de uma curva = início da outra, ambas no abaulamento) viram uma só.
      if (last !== undefined && Math.abs(last.station - next.station) < 1e-6) {
        if (Math.abs(last.left - next.left) < 1e-9 && Math.abs(last.right - next.right) < 1e-9) continue;
        points[points.length - 1] = next;
        continue;
      }

      points.push(next);
    }

    if (ramp.exit.length > 0) points.push(...ramp.exit);
  });

  return { points, overlaps };
}

export type WideningRampInput = Readonly<{
  // Estacas: começo do acréscimo, acréscimo pleno (início e fim) e fim do acréscimo.
  start: number;
  fullStart: number;
  fullEnd: number;
  end: number;
  // Acréscimo (m) em cada lado afetado.
  value: number;
  sides: "inner" | "both";
  side: -1 | 1;
}>;

/** Pontos da tabela de superlargura de uma curva (0 → valor → valor → 0). */
export function wideningRamp(input: WideningRampInput): ReadonlyArray<WideningPoint> | { error: string } {
  const { start, fullStart, fullEnd, end, value, sides, side } = input;

  if (![start, fullStart, fullEnd, end, value].every((entry) => Number.isFinite(entry))) return { error: "A superlargura tem valores inválidos." };
  if (value < 0) return { error: "A superlargura não pode ser negativa." };
  if (!(start < fullStart && fullStart <= fullEnd && fullEnd < end)) return { error: "As estacas da superlargura estão fora de ordem." };

  const at = (station: number, amount: number): WideningPoint => ({
    station,
    left: sides === "both" || side < 0 ? amount : 0,
    right: sides === "both" || side > 0 ? amount : 0
  });
  const points = [at(start, 0), at(fullStart, value)];

  if (fullEnd > fullStart + 1e-9) points.push(at(fullEnd, value));

  points.push(at(end, 0));

  return points;
}

/** Junta as tabelas de superlargura de várias curvas, mantendo a ordem e unindo as estacas que coincidem. */
export function mergeWidening(tables: ReadonlyArray<ReadonlyArray<WideningPoint>>): Readonly<{ points: WideningPoint[]; overlaps: number }> {
  const points: WideningPoint[] = [];
  let overlaps = 0;

  for (const table of tables) {
    for (const point of table) {
      const last = points[points.length - 1];

      if (last === undefined || point.station > last.station + 1e-6) {
        points.push(point);
      } else if (Math.abs(point.station - last.station) <= 1e-6) {
        points[points.length - 1] = { station: last.station, left: Math.max(last.left, point.left), right: Math.max(last.right, point.right) };
      } else {
        // A curva seguinte começa antes de a anterior acabar: fica o maior acréscimo em cada lado.
        overlaps++;
        points[points.length - 1] = { station: last.station, left: Math.max(last.left, point.left), right: Math.max(last.right, point.right) };
      }
    }
  }

  return { points, overlaps };
}

/**
 * Superlargura pela fórmula de Voshell (a mais usada em projeto geométrico): `n (R − √(R² − L²)) + V / (10 √R)`.
 * R em metros, L = distância entre eixos do veículo de projeto (m), V em km/h, n = faixas por pista. É um ponto de partida
 * (os valores de norma variam com a classe da via).
 */
export function voshellWidening(radius: number, lanes: number, wheelbase: number, speedKmh: number): number {
  if (!(radius > wheelbase) || !(radius > 0) || !(lanes > 0)) return 0;

  return lanes * (radius - Math.sqrt(radius * radius - wheelbase * wheelbase)) + speedKmh / (10 * Math.sqrt(radius));
}
