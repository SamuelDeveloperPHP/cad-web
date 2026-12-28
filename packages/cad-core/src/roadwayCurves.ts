import {
  alignmentCurves,
  convertUnit,
  mergeSuperelevationRamps,
  mergeWidening,
  setAlignmentCurve,
  superelevationRamp,
  validateSuperelevation,
  validateWidening,
  wideningRamp,
  type SuperelevationPivot,
  type SuperelevationPoint,
  type SuperelevationRamp,
  type WideningPoint
} from "@cad-web/cad-geometry";
import type { CadDocument } from "./index";
import type { CadAlignment } from "./roadway";

/**
 * Curvas horizontais do alinhamento (espirais de transição) e geração das tabelas de superelevação e superlargura a
 * partir delas. Estacas e medidas em metros; as retas, arcos e espirais do eixo seguem a unidade do desenho.
 */

export type CurveRow = Readonly<{
  index: number;
  // Deflexão em graus; positiva = vira à direita.
  deflection: number;
  // Raio e espirais em metros; null = vértice vivo (sem curva).
  radius: number | null;
  lsIn: number;
  lsOut: number;
  arcLength: number;
  tangentIn: number;
  tangentOut: number;
  // Estacas: início da curva (TS ou PC), fim da espiral de entrada (SC), início da espiral de saída (CS) e fim (ST ou PT).
  startStation: number;
  scStation: number;
  csStation: number;
  endStation: number;
  // Soma máxima das duas espirais que ainda deixa trecho circular (m).
  maxSpiralTotal: number;
  editable: boolean;
  // Espirais nas duas pontas, só numa ou em nenhuma.
  kind: "corner" | "circular" | "spiral";
}>;

const unitsPerMeter = (document: CadDocument): number => convertUnit(1, "m", document.units);

/** Tabela de curvas do eixo, um registro por PI. */
export function alignmentCurveTable(document: CadDocument, alignment: CadAlignment): CurveRow[] {
  const perMeter = unitsPerMeter(document);
  const station = (distance: number): number => alignment.startStation + distance / perMeter;

  return alignmentCurves(alignment.segments).map((curve) => {
    const lsIn = curve.lsIn / perMeter;
    const lsOut = curve.lsOut / perMeter;
    const start = station(curve.startDistance);
    const end = station(curve.endDistance);

    return {
      index: curve.index,
      deflection: (curve.deflection * 180) / Math.PI,
      radius: curve.radius === null ? null : curve.radius / perMeter,
      lsIn,
      lsOut,
      arcLength: curve.arcLength / perMeter,
      tangentIn: curve.tangentIn / perMeter,
      tangentOut: curve.tangentOut / perMeter,
      startStation: start,
      scStation: start + lsIn,
      csStation: end - lsOut,
      endStation: end,
      maxSpiralTotal: curve.maxSpiralTotal / perMeter,
      editable: curve.editable,
      kind: curve.radius === null ? "corner" : curve.lsIn > 0 || curve.lsOut > 0 ? "spiral" : "circular"
    };
  });
}

/** Refaz a curva do PI `index` (raio e espirais em metros); `null` desfaz a curva. Devolve o alinhamento novo ou o motivo. */
export function editAlignmentCurve(
  document: CadDocument,
  alignment: CadAlignment,
  index: number,
  spec: Readonly<{ radius: number; lsIn: number; lsOut: number }> | null
): Readonly<{ alignment: CadAlignment }> | Readonly<{ error: string }> {
  const perMeter = unitsPerMeter(document);
  const curve = alignmentCurves(alignment.segments)[index];

  // Confere a soma das espirais em metros antes do kernel (a mensagem dele fala em unidades do desenho).
  if (curve !== undefined && spec !== null && spec.radius > 0) {
    const limit = 2 * spec.radius * Math.abs(curve.deflection);

    if (spec.lsIn + spec.lsOut > limit + 1e-9) {
      return { error: `As espirais somam ${spec.lsIn + spec.lsOut} m, mais que os ${Math.floor(limit * 100) / 100} m que a deflexão deste PI comporta com raio de ${spec.radius} m.`.replace(/\./g, ",") };
    }
  }

  const result = setAlignmentCurve(alignment.segments, index, spec === null ? null : { radius: spec.radius * perMeter, lsIn: spec.lsIn * perMeter, lsOut: spec.lsOut * perMeter });

  if ("error" in result) return result;

  return { alignment: { ...alignment, segments: result.segments } };
}

// ------------------------------------------------------------------------------------------------
// Superelevação e superlargura a partir das curvas
// ------------------------------------------------------------------------------------------------

export type CurveDesign = Readonly<{
  // Índice do PI na tabela de curvas.
  index: number;
  // Superelevação plena (%); 0 = curva sem superelevação.
  superelevation: number;
  // Superlargura (m) em cada lado afetado; 0 = sem superlargura.
  widening: number;
}>;

export type SuperelevationPlan = Readonly<{
  pivot: SuperelevationPivot;
  curves: ReadonlyArray<CurveDesign>;
  // Curvas sem espiral: comprimento da rampa (m) e fração dela que fica antes do PC (e depois do PT).
  runoff: number;
  tangentShare: number;
  wideningSides: "inner" | "both";
}>;

export type SuperelevationSuggestion = Readonly<{
  superelevation: Readonly<{ pivot: SuperelevationPivot; points: ReadonlyArray<SuperelevationPoint> }> | undefined;
  widening: ReadonlyArray<WideningPoint> | undefined;
  warnings: ReadonlyArray<string>;
}>;

/**
 * Tabelas de superelevação e superlargura para as curvas escolhidas. Em curva com espiral a superelevação plena é
 * atingida no SC (e deixada no CS) e a rampa é a própria espiral; sem espiral, a rampa tem o comprimento dado e uma
 * fração dela fica na reta. O resultado é só um ponto de partida: pode ser editado ponto a ponto.
 */
export function suggestSuperelevation(document: CadDocument, alignment: CadAlignment, plan: SuperelevationPlan): SuperelevationSuggestion {
  const rows = alignmentCurveTable(document, alignment);
  const crown = alignment.template.crossSlope;
  const warnings: string[] = [];
  const ramps: SuperelevationRamp[] = [];
  const widenings: ReadonlyArray<WideningPoint>[] = [];
  const fmt = (value: number): string => String(Math.round(value * 100) / 100).replace(".", ",");
  const share = Math.min(1, Math.max(0, plan.tangentShare));

  for (const design of [...plan.curves].sort((a, b) => (rows[a.index]?.startStation ?? 0) - (rows[b.index]?.startStation ?? 0))) {
    const row = rows[design.index];

    if (row === undefined || row.radius === null || !row.editable) {
      warnings.push(`O PI ${design.index + 1} não tem curva: nada a fazer ali.`);
      continue;
    }

    const name = `curva do PI ${design.index + 1}`;
    const spiralIn = row.lsIn > 1e-9;
    const spiralOut = row.lsOut > 1e-9;
    const runoffIn = spiralIn ? row.lsIn : plan.runoff;
    const runoffOut = spiralOut ? row.lsOut : plan.runoff;
    // Com espiral, a superelevação plena começa no SC e acaba no CS; sem ela, uma fração da rampa fica na reta.
    const fullStart = spiralIn ? row.scStation : row.startStation + (1 - share) * runoffIn;
    const fullEnd = spiralOut ? row.csStation : row.endStation - (1 - share) * runoffOut;

    if (design.superelevation > 0) {
      const ramp = superelevationRamp({ fullStart, fullEnd, runoffIn, runoffOut, e: design.superelevation, side: row.deflection > 0 ? 1 : -1 }, crown);

      if ("error" in ramp) warnings.push(`${name}: ${ramp.error}`);
      else {
        ramps.push(ramp);
        if (ramp.entry[0]!.station < alignment.startStation - 1e-6) warnings.push(`${name}: a rampa de entrada começa ${fmt(alignment.startStation - ramp.entry[0]!.station)} m antes do início do eixo.`);
      }
    }

    if (design.widening > 0) {
      const table = wideningRamp({
        start: fullStart - runoffIn,
        fullStart,
        fullEnd,
        end: fullEnd + runoffOut,
        value: design.widening,
        sides: plan.wideningSides,
        side: row.deflection > 0 ? 1 : -1
      });

      if ("error" in table) warnings.push(`${name}: ${table.error}`);
      else widenings.push(table);
    }
  }

  const merged = mergeSuperelevationRamps(ramps);
  const widening = mergeWidening(widenings);

  if (merged.overlaps > 0) warnings.push(`Em ${merged.overlaps} par(es) de curvas as rampas se sobrepõem: entre elas a pista gira direto de uma superelevação plena à outra.`);
  if (widening.overlaps > 0) warnings.push(`Em ${widening.overlaps} par(es) de curvas as rampas de superlargura se sobrepõem: vale o maior acréscimo.`);

  const superelevation = merged.points.length > 0 ? { pivot: plan.pivot, points: merged.points } : undefined;
  const table = widening.points.length > 0 ? widening.points : undefined;

  if (superelevation !== undefined) {
    const error = validateSuperelevation(superelevation);
    if (error !== null) warnings.push(error);
  }

  if (table !== undefined) {
    const error = validateWidening(table);
    if (error !== null) warnings.push(error);
  }

  return { superelevation, widening: table, warnings };
}
