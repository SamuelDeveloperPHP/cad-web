import { convertUnit, transformUtm, utmSimilarityAt, type DatumGrids, type DatumTransformMethod, type UtmCoordinate } from "@cad-web/cad-geometry";
import { planAnnotationRefresh, RefreshAnnotationsCommand } from "./annotations";
import { CompositeCommand, type CadCommand, type CadDocument, type GeoReference } from "./index";
import { documentBoundingBox } from "./spatial";
import { geoReferenceFrame, modelToUtm, sameGeoReferenceSystem, SetGeoreferenceCommand, systemOfGeoReference, type GeoReferenceSystem } from "./survey";

/**
 * Troca do datum e/ou do fuso da georreferência do desenho.
 *
 * O desenho não é reescrito: a conversão exata (que é ponto a ponto) é aproximada pela semelhança local (deslocamento,
 * giro e escala) calculada no centro da área desenhada, e essa semelhança vira a nova georreferência
 * (`originEasting/originNorthing`, `rotation` e `scale`). Assim as entidades, os desenhos derivados (perfis, seções, tabelas)
 * e os layouts ficam exatamente como estavam, e todas as leituras de E/N passam a sair no sistema novo.
 *
 * - Só o datum mudou (mesmo fuso): a semelhança é praticamente um deslocamento; se ele já acerta os cantos da área desenhada
 *   a 1 cm, guarda só a origem nova (`kind: "translation"`).
 * - O fuso mudou: o norte da quadrícula gira (diferença de convergência de meridianos) e a escala da projeção muda; os dois
 *   ficam guardados (`kind: "similarity"`).
 * O quanto a semelhança erra em relação à conversão ponto a ponto nos cantos e no centro da área desenhada vai no plano
 * (`maxDeviation`), para a pessoa decidir se serve ou se os pontos de levantamento devem ser reimportados já convertidos.
 */

export type GeoReferenceConversionOptions = Readonly<{
  /** Grades NTv2 por datum de origem. */
  grids?: DatumGrids;
  /** Erro (m) até o qual guardar só o deslocamento da origem basta. Padrão: 1 cm. */
  translationTolerance?: number;
}>;

export type GeoReferenceConversionPlan = Readonly<{
  from: GeoReference;
  to: GeoReference;
  /** O que a nova georreferência guarda a mais que a origem: nada ("translation") ou giro e escala ("similarity"). */
  kind: "translation" | "similarity";
  method: DatumTransformMethod;
  /** O centro do desenho estava fora da cobertura da grade NTv2 e valeram as translações. */
  gridMiss: boolean;
  /** Giro (rad) e fator de escala que a troca acrescentou à georreferência. */
  rotationChange: number;
  scaleChange: number;
  /** Maior distância (m) entre a conversão ponto a ponto e a guardada, nos cantos, meios das bordas e centro da área conferida. */
  maxDeviation: number;
  /** A mesma medida se só a origem mudasse (para mostrar o que o giro e a escala corrigem). */
  translationOnlyDeviation: number;
  /** Lado maior (m) da área desenhada; 0 para desenho vazio. */
  extent: number;
  /** Meio lado (m) da área em que `maxDeviation` foi medido: a desenhada ou 1 km, o que for maior. */
  checkedRadius: number;
  warnings: ReadonlyArray<string>;
}>;

const DEFAULT_TRANSLATION_TOLERANCE = 0.01;
/** Meio lado mínimo (m) da área em que a conversão é conferida. */
const MINIMUM_CHECKED_RADIUS_METERS = 1000;
const DEVIATION_WARNING_METERS = 0.05;

/** Valor com ruído numérico abaixo de 1e-12 vira o neutro (para o documento não ganhar `rotation: 1e-16`). */
function snap(value: number, neutral: number): number {
  return Math.abs(value - neutral) < 1e-12 ? neutral : value;
}

function candidateReference(from: GeoReference, target: GeoReferenceSystem, originEasting: number, originNorthing: number, rotation: number, scale: number): GeoReference {
  const turned = snap(rotation, 0);
  const grown = snap(scale, 1);

  return {
    datum: target.datum,
    zone: target.zone,
    hemisphere: target.hemisphere,
    originEasting,
    originNorthing,
    ...(turned !== 0 ? { rotation: turned } : {}),
    ...(grown !== 1 ? { scale: grown } : {})
  };
}

/**
 * Plano da troca para `target`; null quando o desenho não tem georreferência ou já está nesse sistema.
 * Só calcula (não altera o desenho): `createGeoReferenceConversionCommand` grava.
 */
export function planGeoReferenceConversion(document: CadDocument, target: GeoReferenceSystem, options: GeoReferenceConversionOptions = {}): GeoReferenceConversionPlan | null {
  const from = document.georeference;

  if (from === undefined || sameGeoReferenceSystem(systemOfGeoReference(from), target)) {
    return null;
  }

  const bounds = documentBoundingBox(document);
  const center = bounds === null ? { x: 0, y: 0 } : { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 };
  // Área em que a georreferência nova é conferida: a desenhada, ou um quadrado de 2 km de lado se ela for menor.
  // Sem esse piso, um desenho de um ponto só (ou vazio) "provaria" que o giro de uma troca de fuso não importa,
  // e o que fosse desenhado depois ficaria 2° fora da quadrícula nova.
  const minimumHalfSide = convertUnit(MINIMUM_CHECKED_RADIUS_METERS, "m", document.units);
  const halfWidth = Math.max(bounds === null ? 0 : (bounds.maxX - bounds.minX) / 2, minimumHalfSide);
  const halfHeight = Math.max(bounds === null ? 0 : (bounds.maxY - bounds.minY) / 2, minimumHalfSide);
  const box = { minX: center.x - halfWidth, maxX: center.x + halfWidth, minY: center.y - halfHeight, maxY: center.y + halfHeight };
  const samples = [
    center,
    { x: box.minX, y: box.minY }, { x: box.maxX, y: box.minY }, { x: box.maxX, y: box.maxY }, { x: box.minX, y: box.maxY },
    { x: center.x, y: box.minY }, { x: box.maxX, y: center.y }, { x: center.x, y: box.maxY }, { x: box.minX, y: center.y }
  ];
  const centerUtm = modelToUtm(document, center)!;
  const centerSource: UtmCoordinate = { zone: from.zone, hemisphere: from.hemisphere, easting: centerUtm.easting, northing: centerUtm.northing };
  const gridOptions = options.grids !== undefined ? { grids: options.grids } : {};
  const similarity = utmSimilarityAt(centerSource, from.datum, target.datum, { zone: target.zone, hemisphere: target.hemisphere, ...gridOptions });
  const moved = similarity.target;
  const before = geoReferenceFrame(from);
  // Só a origem: o ponto de referência cai onde a conversão exata o leva, e o resto do desenho acompanha rigidamente.
  const translationOnly = candidateReference(from, target, from.originEasting + (moved.easting - centerUtm.easting), from.originNorthing + (moved.northing - centerUtm.northing), before.rotation, before.scale);
  // Semelhança completa: o vetor da origem ao centro também gira e muda de escala com o desenho.
  const offsetEasting = from.originEasting - centerUtm.easting;
  const offsetNorthing = from.originNorthing - centerUtm.northing;
  const cos = Math.cos(similarity.rotation) * similarity.scale;
  const sin = Math.sin(similarity.rotation) * similarity.scale;
  const full = candidateReference(
    from,
    target,
    moved.easting + cos * offsetEasting - sin * offsetNorthing,
    moved.northing + sin * offsetEasting + cos * offsetNorthing,
    before.rotation + similarity.rotation,
    before.scale * similarity.scale
  );
  const exact = samples.map((point) => {
    const utm = modelToUtm(document, point)!;

    return transformUtm({ zone: from.zone, hemisphere: from.hemisphere, easting: utm.easting, northing: utm.northing }, from.datum, target.datum, { zone: target.zone, hemisphere: target.hemisphere, ...gridOptions });
  });
  const deviationOf = (candidate: GeoReference): number => {
    const converted: CadDocument = { ...document, georeference: candidate };

    return samples.reduce((worst, point, index) => {
      const utm = modelToUtm(converted, point)!;

      return Math.max(worst, Math.hypot(utm.easting - exact[index]!.easting, utm.northing - exact[index]!.northing));
    }, 0);
  };
  const translationOnlyDeviation = deviationOf(translationOnly);
  const useTranslation = translationOnlyDeviation <= (options.translationTolerance ?? DEFAULT_TRANSLATION_TOLERANCE);
  const to = useTranslation ? translationOnly : full;
  const maxDeviation = useTranslation ? translationOnlyDeviation : deviationOf(full);
  const gridMiss = exact.some((point) => point.gridMiss);
  const shifting = exact.filter((point) => point.method !== "identity");
  const method: DatumTransformMethod = shifting.length === 0 ? "identity" : shifting.every((point) => point.method === "grid") ? "grid" : "translations";
  const warnings: string[] = [];

  if (gridMiss) {
    warnings.push("Parte da área desenhada está fora da grade NTv2: ali valeram as três translações (precisão de ≈ 5 m).");
  }

  if (maxDeviation > DEVIATION_WARNING_METERS) {
    warnings.push(
      `Nos cantos do desenho a conversão guardada difere da ponto a ponto em até ${(maxDeviation * 100).toFixed(1).replace(".", ",")} cm. ` +
        "Para dados de levantamento, importe os pontos já convertendo do sistema do arquivo."
    );
  }

  return {
    from,
    to,
    kind: useTranslation ? "translation" : "similarity",
    method,
    gridMiss,
    rotationChange: similarity.rotation,
    scaleChange: similarity.scale,
    maxDeviation,
    translationOnlyDeviation,
    extent: bounds === null ? 0 : Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY) * convertUnit(1, document.units, "m"),
    checkedRadius: Math.max(halfWidth, halfHeight) * convertUnit(1, document.units, "m"),
    warnings
  };
}

/**
 * Comando da troca, com um único desfazer: grava a georreferência nova e relê as tabelas de coordenadas
 * (os números E/N delas mudam). As entidades não se movem.
 */
export function createGeoReferenceConversionCommand(document: CadDocument, plan: GeoReferenceConversionPlan): CadCommand {
  const converted = new SetGeoreferenceCommand(plan.to).execute(document);
  const entities = [...converted.entities, ...(converted.layouts ?? []).flatMap((layout) => layout.entities)];
  const refresh = planAnnotationRefresh(entities, converted);
  const commands: CadCommand[] = [new SetGeoreferenceCommand(plan.to)];

  if (refresh.entities.length + refresh.added.length + refresh.removed.length > 0) {
    commands.push(new RefreshAnnotationsCommand(refresh.entities, refresh.added, refresh.removed));
  }

  return commands.length === 1 ? commands[0]! : new CompositeCommand(commands, "Converts the drawing georeference to another datum or zone.");
}

/** Texto curto do sistema, por exemplo "SIRGAS 2000 · 23S". */
export function describeGeoReferenceSystem(system: GeoReferenceSystem, datumLabel: string): string {
  return `${datumLabel} · ${system.zone}${system.hemisphere}`;
}
