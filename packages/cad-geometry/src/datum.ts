import { ntv2Shift, ntv2ShiftInverse, type Ntv2Grid } from "./ntv2";
import { GEODETIC_DATUMS, latLonToUtm, utmToLatLon, type GeodeticDatum, type LatLon, type UtmCoordinate } from "./utm";

/**
 * Transformação entre data geodésicos (SAD 69, Córrego Alegre, SIRGAS 2000, WGS 84) e entre fusos UTM.
 *
 * Todo datum passa pelo SIRGAS 2000, que é o pivô:
 * - SAD 69, SAD 69 (1996) e Córrego Alegre: três translações geocêntricas (as mesmas operações do registro EPSG que o PROJ 9 usa
 *   quando a grade do IBGE não está disponível: "SAD69 to SIRGAS 2000 (1)", "SAD69(96) to SIRGAS 2000 (2)" e "Corrego Alegre
 *   1970-72 to SIRGAS 2000 (2)"), com precisão nominal de 5 m; ou, se a pessoa carregou a grade NTv2 do IBGE para aquele
 *   datum, a grade (melhor que as translações, mas só dentro da área que ela cobre);
 * - WGS 84: igual ao SIRGAS 2000 (a diferença é de poucos centímetros e o PROJ também trata como o mesmo sistema).
 * A altura elipsoidal não entra (o desenho é plano): as conversões usam altura zero, o que muda o resultado em
 * ≈ 1 cm por quilômetro de altitude.
 */

type Ellipsoid = Readonly<{ a: number; invF: number }>;
type Translations = readonly [number, number, number];

/** Translações (m) que levam um datum para o SIRGAS 2000: X, Y, Z do SIRGAS = X, Y, Z da origem + translação. */
export const DATUM_TRANSLATIONS_TO_SIRGAS2000: Readonly<Partial<Record<GeodeticDatum, Translations>>> = {
  SAD69: [-67.35, 3.88, -38.22],
  SAD69_96: [-67.35, 3.88, -38.22],
  CORREGO_ALEGRE: [-206.05, 168.28, -3.82]
};

/** Precisão nominal (m) das três translações para o Brasil, segundo o registro EPSG. */
export const TRANSLATION_ACCURACY_METERS = 5;

/** Grades NTv2 por datum de origem: cada uma leva o datum para o SIRGAS 2000. */
export type DatumGrids = Readonly<Partial<Record<GeodeticDatum, Ntv2Grid>>>;

export type DatumTransformMethod = "identity" | "translations" | "grid";

export type DatumTransformResult = Readonly<{
  latitude: number;
  longitude: number;
  /** Como a posição foi obtida: "grid" só quando todos os passos com deslocamento usaram grade. */
  method: DatumTransformMethod;
  /** Verdadeiro quando havia grade para o datum, mas o ponto caiu fora dela e valeram as translações. */
  gridMiss: boolean;
}>;

const toRadians = (degrees: number): number => (degrees * Math.PI) / 180;
const toDegrees = (radians: number): number => (radians * 180) / Math.PI;

function ellipsoidOf(datum: GeodeticDatum): Ellipsoid {
  return GEODETIC_DATUMS[datum];
}

function eccentricitySquared(ellipsoid: Ellipsoid): number {
  const f = 1 / ellipsoid.invF;

  return f * (2 - f);
}

/** Latitude/longitude (graus, altura zero) → coordenadas geocêntricas X, Y, Z (m). */
export function geodeticToGeocentric(point: LatLon, ellipsoid: Ellipsoid): readonly [number, number, number] {
  const e2 = eccentricitySquared(ellipsoid);
  const phi = toRadians(point.latitude);
  const lambda = toRadians(point.longitude);
  const sinPhi = Math.sin(phi);
  const n = ellipsoid.a / Math.sqrt(1 - e2 * sinPhi * sinPhi);

  return [n * Math.cos(phi) * Math.cos(lambda), n * Math.cos(phi) * Math.sin(lambda), n * (1 - e2) * sinPhi];
}

/** Coordenadas geocêntricas (m) → latitude/longitude (graus); a altura é descartada. */
export function geocentricToGeodetic(x: number, y: number, z: number, ellipsoid: Ellipsoid): LatLon {
  const e2 = eccentricitySquared(ellipsoid);
  const p = Math.hypot(x, y);
  let phi = Math.atan2(z, p * (1 - e2));

  // Iteração clássica de Bowring: converge em 3–4 passos a menos de 1e-14 rad, inclusive perto dos polos.
  for (let iteration = 0; iteration < 20; iteration++) {
    const sinPhi = Math.sin(phi);
    const n = ellipsoid.a / Math.sqrt(1 - e2 * sinPhi * sinPhi);
    const next = Math.atan2(z + e2 * n * sinPhi, p);

    if (Math.abs(next - phi) < 1e-15) {
      phi = next;
      break;
    }

    phi = next;
  }

  return { latitude: toDegrees(phi), longitude: toDegrees(Math.atan2(y, x)) };
}

function applyTranslations(point: LatLon, from: Ellipsoid, to: Ellipsoid, translations: Translations, direction: 1 | -1): LatLon {
  const [x, y, z] = geodeticToGeocentric(point, from);

  return geocentricToGeodetic(x + direction * translations[0], y + direction * translations[1], z + direction * translations[2], to);
}

type StepResult = Readonly<{ point: LatLon; method: DatumTransformMethod; gridMiss: boolean }>;

/** Datum → SIRGAS 2000. */
function stepToSirgas(point: LatLon, datum: GeodeticDatum, grids: DatumGrids | undefined): StepResult {
  const translations = DATUM_TRANSLATIONS_TO_SIRGAS2000[datum];

  if (translations === undefined) {
    return { point, method: "identity", gridMiss: false };
  }

  const grid = grids?.[datum];

  if (grid !== undefined) {
    const shift = ntv2Shift(grid, point.latitude, point.longitude);

    if (shift !== null) {
      return { point: { latitude: point.latitude + shift.latitude, longitude: point.longitude + shift.longitude }, method: "grid", gridMiss: false };
    }
  }

  return {
    point: applyTranslations(point, ellipsoidOf(datum), ellipsoidOf("SIRGAS2000"), translations, 1),
    method: "translations",
    gridMiss: grid !== undefined
  };
}

/** SIRGAS 2000 → datum. */
function stepFromSirgas(point: LatLon, datum: GeodeticDatum, grids: DatumGrids | undefined): StepResult {
  const translations = DATUM_TRANSLATIONS_TO_SIRGAS2000[datum];

  if (translations === undefined) {
    return { point, method: "identity", gridMiss: false };
  }

  const grid = grids?.[datum];

  if (grid !== undefined) {
    const shift = ntv2ShiftInverse(grid, point.latitude, point.longitude);

    if (shift !== null) {
      return { point: { latitude: point.latitude + shift.latitude, longitude: point.longitude + shift.longitude }, method: "grid", gridMiss: false };
    }
  }

  return {
    point: applyTranslations(point, ellipsoidOf("SIRGAS2000"), ellipsoidOf(datum), translations, -1),
    method: "translations",
    gridMiss: grid !== undefined
  };
}

/** Os dois datum são o mesmo sistema para o desenho (inclui SIRGAS 2000 ≡ WGS 84). */
export function isSameDatumSystem(left: GeodeticDatum, right: GeodeticDatum): boolean {
  return left === right || (DATUM_TRANSLATIONS_TO_SIRGAS2000[left] === undefined && DATUM_TRANSLATIONS_TO_SIRGAS2000[right] === undefined);
}

/** Latitude/longitude (graus) de um datum para outro. Com `grids`, usa a grade NTv2 do datum dentro da área que ela cobre. */
export function transformGeodetic(point: LatLon, from: GeodeticDatum, to: GeodeticDatum, grids?: DatumGrids): DatumTransformResult {
  if (from === to || isSameDatumSystem(from, to)) {
    return { latitude: point.latitude, longitude: point.longitude, method: "identity", gridMiss: false };
  }

  const first = stepToSirgas(point, from, grids);
  const second = stepFromSirgas(first.point, to, grids);
  const shifting = [first, second].filter((step) => step.method !== "identity");
  const method: DatumTransformMethod = shifting.length === 0 ? "identity" : shifting.every((step) => step.method === "grid") ? "grid" : "translations";

  return { latitude: second.point.latitude, longitude: second.point.longitude, method, gridMiss: first.gridMiss || second.gridMiss };
}

export type UtmTransformOptions = Readonly<{
  /** Fuso de destino; por padrão o mesmo da origem. */
  zone?: number;
  /** Hemisfério de destino; por padrão o do ponto convertido. */
  hemisphere?: "N" | "S";
  grids?: DatumGrids;
}>;

export type UtmTransformResult = UtmCoordinate & Readonly<{ method: DatumTransformMethod; gridMiss: boolean }>;

/** Coordenada UTM de um datum/fuso para outro datum/fuso (passa por latitude e longitude). */
export function transformUtm(source: UtmCoordinate, from: GeodeticDatum, to: GeodeticDatum, options: UtmTransformOptions = {}): UtmTransformResult {
  const geodetic = utmToLatLon(source, from);
  const moved = transformGeodetic(geodetic, from, to, options.grids);
  const utm = latLonToUtm({ latitude: moved.latitude, longitude: moved.longitude }, to, options.zone ?? source.zone, options.hemisphere);

  return { ...utm, method: moved.method, gridMiss: moved.gridMiss };
}

/**
 * Semelhança (rotação + escala + translação) que melhor representa a troca de datum/fuso na vizinhança de um ponto:
 * a derivada da transformação, medida com diferenças centrais. A troca de fuso gira o norte da quadrícula pela diferença de
 * convergência de meridianos e muda a escala da projeção; a troca de datum só desloca (a rotação e a escala ficam em 1e-5).
 */
export type UtmSimilarity = Readonly<{
  /** Onde o ponto de referência cai no sistema de destino. */
  target: UtmTransformResult;
  /** Giro (rad, anti-horário com o norte para cima) a aplicar às direções do sistema de origem. */
  rotation: number;
  /** Fator de escala da quadrícula de destino em relação à de origem (1 = sem mudança). */
  scale: number;
  /** Diferença entre as duas colunas da derivada (0 = conforme; a transformação UTM entre fusos é conforme). */
  shear: number;
}>;

const JACOBIAN_STEP_METERS = 100;

export function utmSimilarityAt(source: UtmCoordinate, from: GeodeticDatum, to: GeodeticDatum, options: UtmTransformOptions = {}): UtmSimilarity {
  // Todos os pontos de apoio saem no mesmo fuso e hemisfério do ponto de referência.
  const target = transformUtm(source, from, to, options);
  const fixed: UtmTransformOptions = { ...options, zone: target.zone, hemisphere: target.hemisphere };
  const at = (de: number, dn: number): UtmTransformResult =>
    transformUtm({ ...source, easting: source.easting + de, northing: source.northing + dn }, from, to, fixed);
  const eastPlus = at(JACOBIAN_STEP_METERS, 0);
  const eastMinus = at(-JACOBIAN_STEP_METERS, 0);
  const northPlus = at(0, JACOBIAN_STEP_METERS);
  const northMinus = at(0, -JACOBIAN_STEP_METERS);
  const span = 2 * JACOBIAN_STEP_METERS;
  const j11 = (eastPlus.easting - eastMinus.easting) / span;
  const j21 = (eastPlus.northing - eastMinus.northing) / span;
  const j12 = (northPlus.easting - northMinus.easting) / span;
  const j22 = (northPlus.northing - northMinus.northing) / span;
  const a = (j11 + j22) / 2;
  const b = (j21 - j12) / 2;

  return {
    target,
    rotation: Math.atan2(b, a),
    scale: Math.hypot(a, b),
    shear: Math.hypot(j11 - j22, j21 + j12) / 2
  };
}

/** Descrição dos passos que levam um datum a outro, para mostrar na tela o que será feito. */
export type DatumTransformDescription = Readonly<{
  identity: boolean;
  steps: ReadonlyArray<Readonly<{ from: GeodeticDatum; to: GeodeticDatum; translations: Translations | null; accuracyMeters: number | null }>>;
}>;

export function describeDatumTransform(from: GeodeticDatum, to: GeodeticDatum): DatumTransformDescription {
  if (isSameDatumSystem(from, to)) {
    return { identity: true, steps: [] };
  }

  const steps: Array<DatumTransformDescription["steps"][number]> = [];

  if (DATUM_TRANSLATIONS_TO_SIRGAS2000[from] !== undefined) {
    steps.push({ from, to: "SIRGAS2000", translations: DATUM_TRANSLATIONS_TO_SIRGAS2000[from]!, accuracyMeters: TRANSLATION_ACCURACY_METERS });
  }

  if (DATUM_TRANSLATIONS_TO_SIRGAS2000[to] !== undefined) {
    const translations = DATUM_TRANSLATIONS_TO_SIRGAS2000[to]!;

    steps.push({ from: "SIRGAS2000", to, translations: [-translations[0], -translations[1], -translations[2]], accuracyMeters: TRANSLATION_ACCURACY_METERS });
  }

  return { identity: false, steps };
}
