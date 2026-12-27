/**
 * Greide: rampas entre os PIVs (pontos de interseção vertical) com curvas verticais parabólicas simétricas.
 * Estacas, cotas e comprimentos em metros.
 */

export type GradePoint = Readonly<{
  station: number;
  elevation: number;
  // Comprimento da curva vertical centrada no PIV (0 = canto vivo). Ignorado no primeiro e no último.
  curveLength: number;
}>;

export type VerticalCurve = Readonly<{
  pivIndex: number;
  startStation: number;
  endStation: number;
  length: number;
  // Rampas de entrada e saída (m/m).
  entryGrade: number;
  exitGrade: number;
  // Parâmetro K = L / |A| com A em %.
  k: number;
  // Ponto mais alto ou mais baixo dentro da curva, quando existe.
  extreme: Readonly<{ station: number; elevation: number }> | null;
}>;

/** Problema que impede usar o greide; null quando está tudo certo. */
export function validateGradeLine(points: ReadonlyArray<GradePoint>): string | null {
  if (points.length === 0) return null;
  if (points.length < 2) return "O greide precisa de pelo menos 2 pontos.";

  for (let index = 0; index < points.length; index++) {
    const point = points[index]!;

    if (!Number.isFinite(point.station) || !Number.isFinite(point.elevation) || !Number.isFinite(point.curveLength) || point.curveLength < 0) {
      return `PIV ${index + 1}: valores inválidos.`;
    }

    if (index > 0 && point.station <= points[index - 1]!.station) {
      return `PIV ${index + 1}: a estaca deve ser maior que a do anterior.`;
    }
  }

  for (let index = 0; index + 1 < points.length; index++) {
    const half = (i: number): number => (i === 0 || i === points.length - 1 ? 0 : points[i]!.curveLength / 2);

    if (half(index) + half(index + 1) > points[index + 1]!.station - points[index]!.station + 1e-9) {
      return `As curvas verticais dos PIVs ${index + 1} e ${index + 2} se sobrepõem.`;
    }
  }

  return null;
}

const gradeBetween = (a: GradePoint, b: GradePoint): number => (b.elevation - a.elevation) / (b.station - a.station);

/** Rampa (m/m) de cada trecho entre PIVs. */
export function gradeSlopes(points: ReadonlyArray<GradePoint>): number[] {
  return points.slice(1).map((point, index) => gradeBetween(points[index]!, point));
}

export function verticalCurves(points: ReadonlyArray<GradePoint>): VerticalCurve[] {
  const curves: VerticalCurve[] = [];

  for (let index = 1; index + 1 < points.length; index++) {
    const piv = points[index]!;
    const length = piv.curveLength;
    const entryGrade = gradeBetween(points[index - 1]!, piv);
    const exitGrade = gradeBetween(piv, points[index + 1]!);
    const change = exitGrade - entryGrade;

    if (length <= 0 || Math.abs(change) < 1e-12) continue;

    const startStation = piv.station - length / 2;
    const x = (-entryGrade * length) / change;
    const startElevation = piv.elevation - (entryGrade * length) / 2;

    curves.push({
      pivIndex: index,
      startStation,
      endStation: piv.station + length / 2,
      length,
      entryGrade,
      exitGrade,
      k: length / Math.abs(change * 100),
      extreme: x > 0 && x < length ? { station: startStation + x, elevation: startElevation + entryGrade * x + (change * x * x) / (2 * length) } : null
    });
  }

  return curves;
}

/** Cota do greide numa estaca; null fora do trecho definido. */
export function gradeElevationAt(points: ReadonlyArray<GradePoint>, station: number): number | null {
  if (points.length < 2) return null;

  const first = points[0]!;
  const last = points[points.length - 1]!;

  if (station < first.station - 1e-6 || station > last.station + 1e-6) return null;

  for (const curve of verticalCurves(points)) {
    if (station > curve.startStation && station < curve.endStation) {
      const x = station - curve.startStation;
      const startElevation = points[curve.pivIndex]!.elevation - (curve.entryGrade * curve.length) / 2;

      return startElevation + curve.entryGrade * x + ((curve.exitGrade - curve.entryGrade) * x * x) / (2 * curve.length);
    }
  }

  let index = 0;

  while (index + 2 < points.length && station > points[index + 1]!.station) index++;

  return points[index]!.elevation + gradeBetween(points[index]!, points[index + 1]!) * (station - points[index]!.station);
}
