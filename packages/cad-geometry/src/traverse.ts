import { isValidOutline } from "./simplePolygon";

/**
 * Poligonal topográfica no plano UTM: leitura e escrita de ângulos (graus, minutos e segundos) e rumos, cálculo das
 * coordenadas por azimute (ou rumo) e distância ou por ângulos horizontais, fechamento angular e linear, ajuste
 * (regra da bússola ou do trânsito), área (Gauss) e perímetro.
 *
 * Convenções: Norte (N) para cima, Leste (E) para a direita, azimute em graus a partir do Norte no sentido horário,
 * distâncias horizontais em metros. Os ângulos de entrada e saída das funções de cálculo são graus decimais.
 */

const EPSILON = 1e-9;
const DEGREES_TO_RADIANS = Math.PI / 180;

// ------------------------------------------------------------------------------------------------
// Ângulos
// ------------------------------------------------------------------------------------------------

/** Azimute em [0, 360); o ruído numérico perto de 360 volta a 0. */
export function normalizeAzimuth(degrees: number): number {
  const normalized = ((degrees % 360) + 360) % 360;

  return normalized > 360 - EPSILON || normalized < EPSILON ? 0 : normalized;
}

/** Diferença de azimutes levada a (−180, 180]: serve para erros angulares. */
export function signedAzimuthDifference(degrees: number): number {
  const normalized = ((degrees % 360) + 360) % 360;
  const signed = normalized > 180 ? normalized - 360 : normalized;

  return Math.abs(signed) < EPSILON ? 0 : signed;
}

// Graus, minutos e segundos: 45°30'20.5" / 45 30 20.5 / 45-30-20.5 / 45:30:20.5 / 45d30m20.5s / 45.5056.
const ANGLE_PATTERN = /^\s*(\d+(?:[.,]\d+)?)\s*(?:[°ºo˚dD:\-\s]\s*(\d+(?:[.,]\d+)?)\s*(?:['’′mM:\-\s]\s*(\d+(?:[.,]\d+)?)\s*(?:["”″sS]|''|’’|′′)?)?)?\s*(?:['’′mM]|["”″sS]|°|º|˚|d|D)?\s*$/;

/**
 * Lê um ângulo digitado em graus decimais ou em graus, minutos e segundos. Devolve graus decimais não negativos;
 * null quando o texto não é um ângulo ou os minutos ou segundos passam de 59,99…
 */
export function parseAngle(text: string): number | null {
  const trimmed = text.trim();

  if (trimmed === "") {
    return null;
  }

  const match = ANGLE_PATTERN.exec(trimmed);

  if (match === null) {
    return null;
  }

  const number = (value: string | undefined): number | null => (value === undefined ? 0 : Number(value.replace(",", ".")));
  const degrees = number(match[1]);
  const minutes = number(match[2]);
  const seconds = number(match[3]);

  if (degrees === null || minutes === null || seconds === null || !Number.isFinite(degrees + minutes + seconds)) {
    return null;
  }

  if (minutes >= 60 || seconds >= 60) {
    return null;
  }

  return degrees + minutes / 60 + seconds / 3600;
}

/** Graus decimais → partes inteiras de graus, minutos e segundos, com o arredondamento das casas de segundos já propagado. */
export function splitDegrees(degrees: number, secondDecimals = 0): Readonly<{ degrees: number; minutes: number; seconds: number }> {
  const factor = 10 ** secondDecimals;
  const total = Math.round(Math.abs(degrees) * 3600 * factor);
  const wholeSeconds = total / factor;
  const d = Math.floor(wholeSeconds / 3600 + EPSILON);
  const m = Math.floor((wholeSeconds - d * 3600) / 60 + EPSILON);
  const s = Math.round((wholeSeconds - d * 3600 - m * 60) * factor) / factor;

  return { degrees: d, minutes: m, seconds: s };
}

/** 45,5056° → `45°30'20"` (com `secondDecimals` casas decimais nos segundos); sem sinal. */
export function formatDms(degrees: number, secondDecimals = 0, separator = ","): string {
  const { degrees: d, minutes, seconds } = splitDegrees(degrees, secondDecimals);
  const secondText = seconds.toFixed(secondDecimals).replace(".", separator);

  return `${d}°${String(minutes).padStart(2, "0")}'${seconds < 10 ? "0" : ""}${secondText}"`;
}

/** Ângulo com sinal: `+00°00'20"` / `-00°00'05"` (erros e correções angulares). */
export function formatSignedDms(degrees: number, secondDecimals = 0, separator = ","): string {
  const { degrees: d, minutes, seconds } = splitDegrees(degrees, secondDecimals);
  const secondText = seconds.toFixed(secondDecimals).replace(".", separator);
  const zero = d === 0 && minutes === 0 && seconds === 0;
  const sign = zero ? "" : degrees < 0 ? "-" : "+";

  return `${sign}${String(d).padStart(2, "0")}°${String(minutes).padStart(2, "0")}'${seconds < 10 ? "0" : ""}${secondText}"`;
}

export type BearingQuadrant = "NE" | "SE" | "SW" | "NW";

export type Bearing = Readonly<{
  quadrant: BearingQuadrant;
  // Ângulo agudo (0 a 90°) a partir do Norte ou do Sul.
  degrees: number;
}>;

/** Azimute → rumo (quadrante e ângulo agudo): 135° → SE 45°. Os eixos viram o rumo puro (0° → NE 0°, 90° → NE 90°, 180° → SE 0°, 270° → NW 90°). */
export function azimuthToBearing(azimuth: number): Bearing {
  const value = normalizeAzimuth(azimuth);

  if (value <= 90 + EPSILON) {
    return { quadrant: "NE", degrees: value };
  }

  if (value <= 180 + EPSILON) {
    return { quadrant: "SE", degrees: 180 - value };
  }

  if (value < 270 - EPSILON) {
    return { quadrant: "SW", degrees: value - 180 };
  }

  return { quadrant: "NW", degrees: 360 - value };
}

/** Rumo → azimute (0 a 360). */
export function bearingToAzimuth(bearing: Bearing): number {
  switch (bearing.quadrant) {
    case "NE":
      return normalizeAzimuth(bearing.degrees);
    case "SE":
      return normalizeAzimuth(180 - bearing.degrees);
    case "SW":
      return normalizeAzimuth(180 + bearing.degrees);
    case "NW":
      return normalizeAzimuth(360 - bearing.degrees);
  }
}

const QUADRANT_LETTERS: Readonly<Record<BearingQuadrant, readonly [string, string]>> = {
  NE: ["N", "E"],
  SE: ["S", "E"],
  SW: ["S", "W"],
  NW: ["N", "W"]
};

/** Texto do rumo em português: `N 45°30'20" E` (L = Leste, O = Oeste); `portuguese: false` usa E e W. */
export function formatBearing(azimuth: number, secondDecimals = 0, portuguese = true, separator = ","): string {
  const { quadrant, degrees } = azimuthToBearing(azimuth);
  const [first, second] = QUADRANT_LETTERS[quadrant];
  const side = portuguese ? (second === "E" ? "L" : "O") : second;

  return `${first} ${formatDms(degrees, secondDecimals, separator)} ${side}`;
}

/**
 * Lê um rumo: `N 45°30'20" E`, `S30W`, `N 30 O`, `45°30' NE`, `NE 45 30 20`, ou só o ponto cardeal (`N`, `L`, `S`, `O`).
 * Leste pode ser `E` ou `L`; Oeste, `W` ou `O`. Devolve o azimute (0 a 360); null quando não é um rumo válido (ângulo
 * acima de 90° ou quadrante sem ângulo).
 */
export function parseBearing(text: string): number | null {
  const trimmed = text.trim().toUpperCase().replace(/\s+/g, " ");

  if (trimmed === "") {
    return null;
  }

  const cardinal: Readonly<Record<string, number>> = { N: 0, E: 90, L: 90, S: 180, W: 270, O: 270 };

  if (trimmed in cardinal) {
    return cardinal[trimmed]!;
  }

  // Quadrante antes do ângulo (N 45 30 E) ou depois (45°30' NE / 45 30 N E).
  const before = /^([NS])\s*(.+?)\s*([ELWO])$/.exec(trimmed);
  const compactBefore = /^([NS])([ELWO])\s+(.+)$/.exec(trimmed);
  const after = /^(.+?)\s*([NS])\s*([ELWO])$/.exec(trimmed);
  let vertical: string;
  let horizontal: string;
  let angleText: string;

  if (before !== null) {
    [, vertical, angleText, horizontal] = before as unknown as [string, string, string, string];
  } else if (compactBefore !== null) {
    [, vertical, horizontal, angleText] = compactBefore as unknown as [string, string, string, string];
  } else if (after !== null) {
    [, angleText, vertical, horizontal] = after as unknown as [string, string, string, string];
  } else {
    return null;
  }

  const degrees = parseAngle(angleText);

  if (degrees === null || degrees > 90 + EPSILON) {
    return null;
  }

  const east = horizontal === "E" || horizontal === "L";
  const quadrant: BearingQuadrant = vertical === "N" ? (east ? "NE" : "NW") : east ? "SE" : "SW";

  return bearingToAzimuth({ quadrant, degrees: Math.min(degrees, 90) });
}

// ------------------------------------------------------------------------------------------------
// Cálculo da poligonal
// ------------------------------------------------------------------------------------------------

/** Como a poligonal termina: fechada (volta ao ponto inicial), ligada (chega a um ponto conhecido) ou aberta (sem controle). */
export type TraverseKind = "closed" | "connected" | "open";

/** Como as direções entram: azimute/rumo de cada lado, ou ângulos horizontais nos vértices e o azimute do primeiro lado. */
export type TraverseEntry = "direction" | "angle";

/**
 * Tipo do ângulo medido no vértice, entre a ré (vértice anterior) e a vante (próximo):
 * à direita (horário da ré para a vante), à esquerda (anti-horário), deflexão à direita ou à esquerda (da prolongação da ré).
 */
export type TraverseAngleType = "right" | "left" | "deflectionRight" | "deflectionLeft";

export type TraverseAdjustment = "none" | "bowditch" | "transit";

export type TraverseSolveInput = Readonly<{
  kind: TraverseKind;
  entry: TraverseEntry;
  angleType?: TraverseAngleType;
  // Coordenadas do primeiro vértice (metros).
  start: Readonly<{ northing: number; easting: number }>;
  // Azimute do primeiro lado (entrada por ângulos).
  startAzimuth?: number;
  // Ponto de chegada conhecido (poligonal ligada); `azimuth` é o do último lado, quando conhecido.
  end?: Readonly<{ northing: number; easting: number; azimuth?: number }>;
  // Número de vértices (fechada: n lados; aberta e ligada: n − 1 lados).
  stations: number;
  // Entrada por direção: azimute (graus) de cada lado.
  directions?: ReadonlyArray<number>;
  // Entrada por ângulo: ângulo (graus) em cada vértice; o do primeiro vértice só fecha a poligonal fechada.
  angles?: ReadonlyArray<number>;
  // Distância horizontal de cada lado (metros).
  distances: ReadonlyArray<number>;
  adjustment: TraverseAdjustment;
  // Tolerâncias opcionais para o aviso: angular em segundos por raiz de n, linear como o N de 1:N.
  angularToleranceSeconds?: number;
  linearToleranceRatio?: number;
}>;

export type TraverseLeg = Readonly<{
  from: number;
  to: number;
  // Medidos (azimute depois da correção angular, ainda sem o ajuste linear) e ajustados.
  measuredAzimuth: number;
  measuredDistance: number;
  azimuth: number;
  distance: number;
  // Projeções (metros): depois da correção angular e depois do ajuste linear.
  deltaNorthing: number;
  deltaEasting: number;
  adjustedDeltaNorthing: number;
  adjustedDeltaEasting: number;
  correctionNorthing: number;
  correctionEasting: number;
}>;

export type TraverseAngleResult = Readonly<{
  measured: number;
  corrected: number;
  correction: number;
}>;

export type TraverseSolution = Readonly<{
  kind: TraverseKind;
  // Coordenadas dos vértices (fechada: n; aberta e ligada: n), já ajustadas.
  vertices: ReadonlyArray<Readonly<{ northing: number; easting: number }>>;
  legs: ReadonlyArray<TraverseLeg>;
  // Entrada por ângulos: o ângulo de cada vértice antes e depois da correção (null nos que não entram no cálculo).
  angles: ReadonlyArray<TraverseAngleResult | null>;
  // Ângulo interno em cada vértice, do polígono ajustado (só fechada).
  interiorAngles: ReadonlyArray<number>;
  // Erro angular (graus, com sinal) e a correção em cada ângulo; null sem entrada por ângulos ou sem controle angular.
  angularError: number | null;
  angularCorrection: number | null;
  angularTolerance: number | null;
  angularWithinTolerance: boolean | null;
  // Erro linear: componentes (metros, no sentido calculado − esperado), total, perímetro medido e o N de 1:N.
  linearError: Readonly<{ northing: number; easting: number; total: number }> | null;
  precisionRatio: number | null;
  linearWithinTolerance: boolean | null;
  measuredPerimeter: number;
  // Fechada: perímetro do polígono ajustado e área em m².
  perimeter: number | null;
  area: number | null;
  // Sentido do caminhamento visto de cima (Norte para cima): horário ou anti-horário.
  orientation: "clockwise" | "counterclockwise" | null;
  warnings: ReadonlyArray<string>;
}>;

/** Quantidade de lados de uma poligonal com `stations` vértices. */
export function traverseLegCount(kind: TraverseKind, stations: number): number {
  return kind === "closed" ? stations : Math.max(0, stations - 1);
}

/** Azimute do lado seguinte a partir do azimute do lado que chega ao vértice e do ângulo medido nele. */
export function nextAzimuth(previousAzimuth: number, angle: number, type: TraverseAngleType): number {
  switch (type) {
    case "right":
      return normalizeAzimuth(previousAzimuth + 180 + angle);
    case "left":
      return normalizeAzimuth(previousAzimuth + 180 - angle);
    case "deflectionRight":
      return normalizeAzimuth(previousAzimuth + angle);
    case "deflectionLeft":
      return normalizeAzimuth(previousAzimuth - angle);
  }
}

// O que uma correção `c` no azimute do lado seguinte faz no ângulo medido (para reportar o ângulo corrigido).
const ANGLE_CORRECTION_SIGN: Readonly<Record<TraverseAngleType, number>> = { right: 1, left: -1, deflectionRight: 1, deflectionLeft: -1 };

function finiteList(values: ReadonlyArray<number> | undefined, count: number): values is ReadonlyArray<number> {
  return values !== undefined && values.length >= count && values.slice(0, count).every((value) => Number.isFinite(value));
}

function emptySolution(kind: TraverseKind, warnings: string[]): TraverseSolution {
  return {
    kind,
    vertices: [],
    legs: [],
    angles: [],
    interiorAngles: [],
    angularError: null,
    angularCorrection: null,
    angularTolerance: null,
    angularWithinTolerance: null,
    linearError: null,
    precisionRatio: null,
    linearWithinTolerance: null,
    measuredPerimeter: 0,
    perimeter: null,
    area: null,
    orientation: null,
    warnings
  };
}

/** Área de Gauss (m², com sinal: positiva no sentido anti-horário com o Norte para cima), com o primeiro vértice como origem. */
export function shoelaceArea(vertices: ReadonlyArray<Readonly<{ northing: number; easting: number }>>): number {
  if (vertices.length < 3) {
    return 0;
  }

  const origin = vertices[0]!;
  let sum = 0;

  for (let index = 0; index < vertices.length; index += 1) {
    const current = vertices[index]!;
    const next = vertices[(index + 1) % vertices.length]!;
    const e1 = current.easting - origin.easting;
    const n1 = current.northing - origin.northing;
    const e2 = next.easting - origin.easting;
    const n2 = next.northing - origin.northing;

    sum += e1 * n2 - e2 * n1;
  }

  return sum / 2;
}

/**
 * Calcula a poligonal: azimutes (corrigidos do erro angular quando há ângulos), projeções, erro de fechamento linear,
 * ajuste, coordenadas dos vértices, área e perímetro. Não altera a entrada. Os problemas (dados faltando, polígono que se
 * cruza, erros acima da tolerância) saem em `warnings`; sem dados suficientes devolve uma solução vazia com o motivo.
 */
export function solveTraverse(input: TraverseSolveInput): TraverseSolution {
  const { kind, stations } = input;
  const legCount = traverseLegCount(kind, stations);
  const warnings: string[] = [];

  if (!Number.isInteger(stations) || stations < (kind === "closed" ? 3 : 2)) {
    return emptySolution(kind, [kind === "closed" ? "A poligonal fechada precisa de ao menos 3 vértices." : "A poligonal precisa de ao menos 2 vértices."]);
  }

  if (!finiteList(input.distances, legCount) || input.distances.slice(0, legCount).some((distance) => distance <= 0)) {
    return emptySolution(kind, ["Informe a distância horizontal (maior que zero) de todos os lados."]);
  }

  if (!Number.isFinite(input.start.northing) || !Number.isFinite(input.start.easting)) {
    return emptySolution(kind, ["Informe as coordenadas do primeiro vértice."]);
  }

  if (kind === "connected" && (input.end === undefined || !Number.isFinite(input.end.northing) || !Number.isFinite(input.end.easting))) {
    return emptySolution(kind, ["A poligonal ligada precisa das coordenadas do ponto de chegada."]);
  }

  const angleType = input.angleType ?? "right";
  const angular = input.entry === "angle";
  const rawAzimuths: number[] = [];
  const measuredAngles: Array<number | null> = Array.from({ length: stations }, () => null);
  // Vértices cujo ângulo entra no cálculo dos azimutes (o do vértice 0 da fechada só fecha o giro).
  let correctedCount = 0;
  let angularError: number | null = null;

  if (angular) {
    if (input.startAzimuth === undefined || !Number.isFinite(input.startAzimuth)) {
      return emptySolution(kind, ["Informe o azimute do primeiro lado."]);
    }

    // Fechada: n ângulos (0 a n−1); aberta e ligada: só os dos vértices de passagem (1 a n−2).
    const needed = kind === "closed" ? stations : stations - 2;
    const firstIndex = kind === "closed" ? 0 : 1;

    if (needed > 0) {
      const values = input.angles ?? [];

      for (let index = firstIndex; index < firstIndex + needed; index += 1) {
        if (!Number.isFinite(values[index])) {
          return emptySolution(kind, ["Informe o ângulo medido em cada vértice."]);
        }
      }
    }

    for (let index = 0; index < stations; index += 1) {
      const used = kind === "closed" || (index >= 1 && index <= stations - 2);

      measuredAngles[index] = used && Number.isFinite(input.angles?.[index]) ? input.angles![index]! : null;
    }

    rawAzimuths.push(normalizeAzimuth(input.startAzimuth));

    for (let leg = 1; leg < legCount; leg += 1) {
      rawAzimuths.push(nextAzimuth(rawAzimuths[leg - 1]!, measuredAngles[leg]!, angleType));
    }

    if (kind === "closed") {
      // O giro completo: o ângulo do primeiro vértice leva o último lado de volta ao azimute do primeiro.
      const returned = nextAzimuth(rawAzimuths[legCount - 1]!, measuredAngles[0]!, angleType);

      angularError = signedAzimuthDifference(returned - rawAzimuths[0]!);
      correctedCount = stations;
    } else if (input.end?.azimuth !== undefined && Number.isFinite(input.end.azimuth) && legCount >= 2) {
      angularError = signedAzimuthDifference(rawAzimuths[legCount - 1]! - input.end.azimuth);
      correctedCount = stations - 2;
    }
  } else {
    if (!finiteList(input.directions, legCount)) {
      return emptySolution(kind, ["Informe o azimute ou o rumo de todos os lados."]);
    }

    for (let leg = 0; leg < legCount; leg += 1) {
      rawAzimuths.push(normalizeAzimuth(input.directions[leg]!));
    }
  }

  // Correção angular: o erro é repartido por igual entre os ângulos; o lado `i` acumula a correção dos `i` ângulos anteriores.
  const angularCorrection = angularError !== null && correctedCount > 0 ? -angularError / correctedCount : null;
  const azimuths = rawAzimuths.map((azimuth, leg) => normalizeAzimuth(azimuth + (angularCorrection === null ? 0 : angularCorrection * leg)));
  const distances = input.distances.slice(0, legCount);
  const deltaN = azimuths.map((azimuth, leg) => distances[leg]! * Math.cos(azimuth * DEGREES_TO_RADIANS));
  const deltaE = azimuths.map((azimuth, leg) => distances[leg]! * Math.sin(azimuth * DEGREES_TO_RADIANS));
  const measuredPerimeter = distances.reduce((sum, distance) => sum + distance, 0);

  // Erro linear: o que a soma das projeções deu a mais do que a poligonal pede.
  let linearError: { northing: number; easting: number; total: number } | null = null;

  if (kind === "closed") {
    const northing = deltaN.reduce((sum, value) => sum + value, 0);
    const easting = deltaE.reduce((sum, value) => sum + value, 0);

    linearError = { northing, easting, total: Math.hypot(northing, easting) };
  } else if (kind === "connected") {
    const northing = deltaN.reduce((sum, value) => sum + value, 0) - (input.end!.northing - input.start.northing);
    const easting = deltaE.reduce((sum, value) => sum + value, 0) - (input.end!.easting - input.start.easting);

    linearError = { northing, easting, total: Math.hypot(northing, easting) };
  }

  // Ajuste: regra da bússola (proporcional às distâncias) ou do trânsito (proporcional ao módulo de cada projeção).
  const adjustable = linearError !== null && input.adjustment !== "none";
  const sumAbsN = deltaN.reduce((sum, value) => sum + Math.abs(value), 0);
  const sumAbsE = deltaE.reduce((sum, value) => sum + Math.abs(value), 0);
  const correctionN = deltaN.map((value, leg) => {
    if (!adjustable) return 0;
    if (input.adjustment === "bowditch") return (-linearError!.northing * distances[leg]!) / measuredPerimeter;
    return sumAbsN < EPSILON ? 0 : (-linearError!.northing * Math.abs(value)) / sumAbsN;
  });
  const correctionE = deltaE.map((value, leg) => {
    if (!adjustable) return 0;
    if (input.adjustment === "bowditch") return (-linearError!.easting * distances[leg]!) / measuredPerimeter;
    return sumAbsE < EPSILON ? 0 : (-linearError!.easting * Math.abs(value)) / sumAbsE;
  });
  const adjustedN = deltaN.map((value, leg) => value + correctionN[leg]!);
  const adjustedE = deltaE.map((value, leg) => value + correctionE[leg]!);

  // Vértices: o primeiro é o ponto de partida; cada lado soma a sua projeção ajustada. Na fechada, o último lado volta ao
  // início (com ajuste) ou fica solto (sem ajuste, em que o fechamento aparece só como erro).
  const vertices: Array<{ northing: number; easting: number }> = [{ northing: input.start.northing, easting: input.start.easting }];
  const walked = kind === "closed" ? legCount - 1 : legCount;

  for (let leg = 0; leg < walked; leg += 1) {
    const previous = vertices[leg]!;

    vertices.push({ northing: previous.northing + adjustedN[leg]!, easting: previous.easting + adjustedE[leg]! });
  }

  // Na poligonal ligada o último vértice é o ponto de chegada conhecido quando há ajuste.
  if (kind === "connected" && adjustable) {
    vertices[vertices.length - 1] = { northing: input.end!.northing, easting: input.end!.easting };
  }

  const legs: TraverseLeg[] = azimuths.map((measuredAzimuth, leg) => {
    const from = vertices[leg]!;
    const to = vertices[(leg + 1) % vertices.length]!;
    const dN = to.northing - from.northing;
    const dE = to.easting - from.easting;
    const distance = Math.hypot(dN, dE);
    const adjustedAzimuth = distance < EPSILON ? measuredAzimuth : normalizeAzimuth((Math.atan2(dE, dN) * 180) / Math.PI);

    return {
      from: leg,
      to: (leg + 1) % vertices.length,
      measuredAzimuth,
      measuredDistance: distances[leg]!,
      azimuth: adjustedAzimuth,
      distance,
      deltaNorthing: deltaN[leg]!,
      deltaEasting: deltaE[leg]!,
      adjustedDeltaNorthing: dN,
      adjustedDeltaEasting: dE,
      correctionNorthing: correctionN[leg]!,
      correctionEasting: correctionE[leg]!
    };
  });

  const angles: Array<TraverseAngleResult | null> = measuredAngles.map((measured, index) => {
    if (measured === null) return null;

    // `correction` é a que vai ao azimute do lado seguinte; no ângulo medido ela tem o sinal do tipo do ângulo.
    const correction = angularCorrection === null || (kind !== "closed" && (index < 1 || index > stations - 2)) ? 0 : angularCorrection * ANGLE_CORRECTION_SIGN[angleType];

    return { measured, corrected: measured + correction, correction };
  });

  // Fechamento e tolerâncias.
  let precisionRatio: number | null = null;
  let linearWithinTolerance: boolean | null = null;

  if (linearError !== null) {
    precisionRatio = linearError.total < EPSILON ? Number.POSITIVE_INFINITY : measuredPerimeter / linearError.total;
    linearWithinTolerance = input.linearToleranceRatio !== undefined && input.linearToleranceRatio > 0 ? precisionRatio >= input.linearToleranceRatio : null;
  }

  const angularTolerance = input.angularToleranceSeconds !== undefined && input.angularToleranceSeconds > 0 && correctedCount > 0 ? (input.angularToleranceSeconds * Math.sqrt(correctedCount)) / 3600 : null;
  const angularWithinTolerance = angularTolerance !== null && angularError !== null ? Math.abs(angularError) <= angularTolerance + EPSILON : null;

  if (angularWithinTolerance === false) {
    warnings.push("O erro angular passa da tolerância informada: confira as leituras antes de aceitar o ajuste.");
  }

  if (linearWithinTolerance === false) {
    warnings.push("A precisão do fechamento linear é pior que a tolerância informada: confira as distâncias e os ângulos.");
  }

  if (kind === "closed" && input.adjustment === "none" && linearError !== null && linearError.total > 1e-6) {
    warnings.push("Sem ajuste, a poligonal não fecha: o último lado fica com o erro de fechamento. A área usa os vértices calculados.");
  }

  if (angular && kind === "connected" && angularError === null && stations > 2) {
    warnings.push("Sem o azimute do último lado não há controle angular: o erro angular não foi conferido.");
  }

  // Polígono: área, perímetro, ângulos internos e aviso de cruzamento.
  let perimeter: number | null = null;
  let area: number | null = null;
  let orientation: "clockwise" | "counterclockwise" | null = null;
  const interiorAngles: number[] = [];

  if (kind === "closed") {
    perimeter = legs.reduce((sum, leg) => sum + leg.distance, 0);

    const signed = shoelaceArea(vertices);

    area = Math.abs(signed);
    orientation = signed >= 0 ? "counterclockwise" : "clockwise";

    // Ângulo interno no vértice i: entre a ré (lado que chega) e a vante (lado que sai), do lado de dentro.
    for (let index = 0; index < vertices.length; index += 1) {
      const incoming = legs[(index - 1 + legs.length) % legs.length]!;
      const outgoing = legs[index]!;
      const turn = signedAzimuthDifference(outgoing.azimuth - incoming.azimuth);
      // Virar à direita (giro positivo) num polígono horário fecha o ângulo: interno = 180 − giro; no anti-horário, 180 + giro.
      const interior = orientation === "clockwise" ? 180 - turn : 180 + turn;

      interiorAngles.push(interior);
    }

    const flat = vertices.map((vertex) => ({ x: vertex.easting, y: vertex.northing }));

    if (area < EPSILON) {
      warnings.push("O polígono não tem área: os vértices estão alinhados ou os lados se cruzam e as áreas se anulam.");
    } else if (!isValidOutline(flat)) {
      warnings.push("Os lados da poligonal se cruzam: confira a ordem dos vértices e os azimutes. A área calculada não vale para um polígono que se cruza.");
    }
  }

  return {
    kind,
    vertices,
    legs,
    angles,
    interiorAngles,
    angularError,
    angularCorrection,
    angularTolerance,
    angularWithinTolerance,
    linearError,
    precisionRatio,
    linearWithinTolerance,
    measuredPerimeter,
    perimeter,
    area,
    orientation,
    warnings
  };
}
