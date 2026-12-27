/**
 * Projeção UTM (Transversa de Mercator) pela série de Krüger de 6ª ordem (erro < 1 mm na zona),
 * com os elipsoides dos data usados no Brasil. Não há transformação de datum (SAD69 → SIRGAS 2000 etc.):
 * cada datum usa só o seu elipsoide.
 */

export type GeodeticDatum = "SIRGAS2000" | "WGS84" | "SAD69";

export const GEODETIC_DATUMS: Readonly<Record<GeodeticDatum, Readonly<{ label: string; a: number; invF: number }>>> = {
  SIRGAS2000: { label: "SIRGAS 2000 (GRS80)", a: 6378137, invF: 298.257222101 },
  WGS84: { label: "WGS 84", a: 6378137, invF: 298.257223563 },
  SAD69: { label: "SAD 69 (GRS67)", a: 6378160, invF: 298.25 }
};

export type UtmCoordinate = Readonly<{
  zone: number;
  hemisphere: "N" | "S";
  easting: number;
  northing: number;
}>;

export type LatLon = Readonly<{
  latitude: number;
  longitude: number;
}>;

const K0 = 0.9996;
const FALSE_EASTING = 500000;
const FALSE_NORTHING_SOUTH = 10000000;

/** Fuso (1–60) de uma longitude em graus. */
export function utmZoneForLongitude(longitude: number): number {
  const normalized = ((((longitude + 180) % 360) + 360) % 360) - 180;

  return Math.min(60, Math.max(1, Math.floor((normalized + 180) / 6) + 1));
}

/** Meridiano central (graus) de um fuso. */
export function utmCentralMeridian(zone: number): number {
  return zone * 6 - 183;
}

function constants(datum: GeodeticDatum) {
  const { a, invF } = GEODETIC_DATUMS[datum];
  const f = 1 / invF;
  const n = f / (2 - f);
  const n2 = n * n;
  const n3 = n2 * n;
  const n4 = n3 * n;
  const n5 = n4 * n;
  const n6 = n5 * n;
  const aHat = (a / (1 + n)) * (1 + n2 / 4 + n4 / 64 + n6 / 256);
  const alpha = [
    n / 2 - (2 / 3) * n2 + (5 / 16) * n3 + (41 / 180) * n4 - (127 / 288) * n5 + (7891 / 37800) * n6,
    (13 / 48) * n2 - (3 / 5) * n3 + (557 / 1440) * n4 + (281 / 630) * n5 - (1983433 / 1935360) * n6,
    (61 / 240) * n3 - (103 / 140) * n4 + (15061 / 26880) * n5 + (167603 / 181440) * n6,
    (49561 / 161280) * n4 - (179 / 168) * n5 + (6601661 / 7257600) * n6,
    (34729 / 80640) * n5 - (3418889 / 1995840) * n6,
    (212378941 / 319334400) * n6
  ];
  const beta = [
    n / 2 - (2 / 3) * n2 + (37 / 96) * n3 - (1 / 360) * n4 - (81 / 512) * n5 + (96199 / 604800) * n6,
    (1 / 48) * n2 + (1 / 15) * n3 - (437 / 1440) * n4 + (46 / 105) * n5 - (1118711 / 3870720) * n6,
    (17 / 480) * n3 - (37 / 840) * n4 - (209 / 4480) * n5 + (5569 / 90720) * n6,
    (4397 / 161280) * n4 - (11 / 504) * n5 - (830251 / 7257600) * n6,
    (4583 / 161280) * n5 - (108847 / 3991680) * n6,
    (20648693 / 638668800) * n6
  ];
  const delta = [
    2 * n - (2 / 3) * n2 - 2 * n3 + (116 / 45) * n4 + (26 / 45) * n5 - (2854 / 675) * n6,
    (7 / 3) * n2 - (8 / 5) * n3 - (227 / 45) * n4 + (2704 / 315) * n5 + (2323 / 945) * n6,
    (56 / 15) * n3 - (136 / 35) * n4 - (1262 / 105) * n5 + (73814 / 2835) * n6,
    (4279 / 630) * n4 - (332 / 35) * n5 - (399572 / 14175) * n6,
    (4174 / 315) * n5 - (144838 / 6237) * n6,
    (601676 / 22275) * n6
  ];

  return { n, aHat, alpha, beta, delta };
}

const toRadians = (degrees: number): number => (degrees * Math.PI) / 180;
const toDegrees = (radians: number): number => (radians * 180) / Math.PI;

/** Latitude/longitude (graus) → UTM. `zone` força um fuso; por padrão usa o da longitude. */
export function latLonToUtm(point: LatLon, datum: GeodeticDatum = "SIRGAS2000", zone?: number): UtmCoordinate {
  const { n, aHat, alpha } = constants(datum);
  const usedZone = zone ?? utmZoneForLongitude(point.longitude);
  const phi = toRadians(point.latitude);
  const lambda = toRadians(point.longitude - utmCentralMeridian(usedZone));
  const t = Math.sinh(Math.atanh(Math.sin(phi)) - ((2 * Math.sqrt(n)) / (1 + n)) * Math.atanh(((2 * Math.sqrt(n)) / (1 + n)) * Math.sin(phi)));
  const xi = Math.atan2(t, Math.cos(lambda));
  const eta = Math.atanh(Math.sin(lambda) / Math.sqrt(1 + t * t));
  let sumXi = xi;
  let sumEta = eta;

  for (let j = 1; j <= 6; j++) {
    sumXi += alpha[j - 1]! * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
    sumEta += alpha[j - 1]! * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
  }

  const hemisphere = point.latitude >= 0 ? "N" : "S";

  return {
    zone: usedZone,
    hemisphere,
    easting: FALSE_EASTING + K0 * aHat * sumEta,
    northing: K0 * aHat * sumXi + (hemisphere === "S" ? FALSE_NORTHING_SOUTH : 0)
  };
}

/** UTM → latitude/longitude (graus). */
export function utmToLatLon(coordinate: UtmCoordinate, datum: GeodeticDatum = "SIRGAS2000"): LatLon {
  const { n, aHat, beta, delta } = constants(datum);
  const xi = (coordinate.northing - (coordinate.hemisphere === "S" ? FALSE_NORTHING_SOUTH : 0)) / (K0 * aHat);
  const eta = (coordinate.easting - FALSE_EASTING) / (K0 * aHat);
  let xiPrime = xi;
  let etaPrime = eta;

  for (let j = 1; j <= 6; j++) {
    xiPrime -= beta[j - 1]! * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
    etaPrime -= beta[j - 1]! * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
  }

  const chi = Math.asin(Math.sin(xiPrime) / Math.cosh(etaPrime));
  let phi = chi;

  for (let j = 1; j <= 6; j++) {
    phi += delta[j - 1]! * Math.sin(2 * j * chi);
  }

  const lambda = Math.atan2(Math.sinh(etaPrime), Math.cos(xiPrime));

  void n;

  return { latitude: toDegrees(phi), longitude: utmCentralMeridian(coordinate.zone) + toDegrees(lambda) };
}

/** Texto curto do fuso, por exemplo "23S". */
export function utmZoneLabel(zone: number, hemisphere: "N" | "S"): string {
  return `${zone}${hemisphere}`;
}
