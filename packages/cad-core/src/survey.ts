import {
  buildConstrainedTin,
  cachedFlattenBezierChain,
  arcPointAtAngle,
  arcSweepAngle,
  contourToBezier,
  convertUnit,
  filterTin,
  generateContours,
  isGeodeticDatum,
  latLonToUtm,
  multiplyMatrices,
  planContourLabels,
  polylineLength,
  rotationMatrix,
  scaleMatrix,
  simplifyContour,
  surfaceElevationRange,
  transformGeodetic,
  transformUtm,
  translateAlignmentSegment,
  tinSurfaceEdges,
  translationMatrix,
  utmToLatLon,
  type ContourLine,
  type DatumGrids,
  type DatumTransformMethod,
  type GeodeticDatum,
  type LatLon,
  type Point2D,
  type SurveyVertex,
  type TinSurface,
  type UtmCoordinate
} from "@cad-web/cad-geometry";
import { NO_PROGRESS, type ProgressReporter } from "./progress";
import { dimensionPrimitives, transformEntityByMatrix } from "./blocks";
import { moveEntity, rotateEntity, scaleEntity, type CadCommand, type CadDocument, type CadEntity, type CadLayer, type GeoReference, type PointEntity, type PolylineEntity, type SplineEntity, type TextEntity } from "./index";

/**
 * Topografia: georreferência (UTM), pontos topográficos e geração de curvas de nível sobre a TIN.
 * As cotas (Z) são sempre em metros; x e y seguem a unidade do desenho.
 */

// ------------------------------------------------------------------------------------------------
// Georreferência
// ------------------------------------------------------------------------------------------------

const unitToMeters = (document: CadDocument): number => convertUnit(1, document.units, "m");

/** Datum, fuso e hemisfério de um sistema de coordenadas UTM (o que um arquivo de pontos ou o desenho declaram). */
export type GeoReferenceSystem = Readonly<{ datum: GeodeticDatum; zone: number; hemisphere: "N" | "S" }>;

export function systemOfGeoReference(reference: GeoReference): GeoReferenceSystem {
  return { datum: reference.datum, zone: reference.zone, hemisphere: reference.hemisphere };
}

export function sameGeoReferenceSystem(left: GeoReferenceSystem, right: GeoReferenceSystem): boolean {
  return left.datum === right.datum && left.zone === right.zone && left.hemisphere === right.hemisphere;
}

/** Giro e escala efetivos da georreferência (ausentes valem 0 e 1). */
export function geoReferenceFrame(reference: GeoReference): Readonly<{ rotation: number; scale: number }> {
  return { rotation: reference.rotation ?? 0, scale: reference.scale ?? 1 };
}

/**
 * Coordenada UTM (metros) de um ponto do desenho; null quando o desenho não está georreferenciado.
 * O vetor da origem até o ponto (x·k, −y·k, com o Norte para cima) gira `rotation` e cresce `scale` vezes.
 */
export function modelToUtm(document: CadDocument, point: Point2D): Readonly<{ easting: number; northing: number }> | null {
  const reference = document.georeference;

  if (reference === undefined) {
    return null;
  }

  const k = unitToMeters(document);
  const { rotation, scale } = geoReferenceFrame(reference);
  const east = point.x * k;
  const north = -point.y * k;

  if (rotation === 0 && scale === 1) {
    return { easting: reference.originEasting + east, northing: reference.originNorthing + north };
  }

  const cos = Math.cos(rotation) * scale;
  const sin = Math.sin(rotation) * scale;

  return { easting: reference.originEasting + cos * east - sin * north, northing: reference.originNorthing + sin * east + cos * north };
}

/** Ponto do desenho que corresponde a uma coordenada UTM (metros); null sem georreferência. */
export function utmToModel(document: CadDocument, easting: number, northing: number): Point2D | null {
  const reference = document.georeference;

  if (reference === undefined) {
    return null;
  }

  const k = unitToMeters(document);
  const { rotation, scale } = geoReferenceFrame(reference);
  const dE = easting - reference.originEasting;
  const dN = northing - reference.originNorthing;
  let east = dE;
  let north = dN;

  if (rotation !== 0 || scale !== 1) {
    const cos = Math.cos(rotation) / scale;
    const sin = Math.sin(rotation) / scale;

    east = cos * dE + sin * dN;
    north = -sin * dE + cos * dN;
  }

  const y = -north / k;

  // O zero positivo evita -0 (que não sobrevive à ida e volta por JSON).
  return { x: east / k, y: y === 0 ? 0 : y };
}

/** Latitude/longitude de um ponto do desenho, no datum da georreferência ou em `target` (com as grades NTv2, se houver). */
export function modelToLatLon(document: CadDocument, point: Point2D, target?: Readonly<{ datum: GeodeticDatum; grids?: DatumGrids }>): LatLon | null {
  const reference = document.georeference;
  const utm = modelToUtm(document, point);

  if (reference === undefined || utm === null) {
    return null;
  }

  const own = utmToLatLon({ zone: reference.zone, hemisphere: reference.hemisphere, easting: utm.easting, northing: utm.northing }, reference.datum);

  if (target === undefined || target.datum === reference.datum) {
    return own;
  }

  const moved = transformGeodetic(own, reference.datum, target.datum, target.grids);

  return { latitude: moved.latitude, longitude: moved.longitude };
}

/** Georreferência cujo (0,0) do desenho cai na latitude/longitude dada. */
export function georeferenceFromLatLon(latLon: LatLon, datum: GeodeticDatum, zone?: number): GeoReference {
  const utm: UtmCoordinate = latLonToUtm(latLon, datum, zone);

  return { datum, zone: utm.zone, hemisphere: utm.hemisphere, originEasting: utm.easting, originNorthing: utm.northing };
}

export function isValidGeoReference(reference: GeoReference): boolean {
  return (
    Number.isInteger(reference.zone) && reference.zone >= 1 && reference.zone <= 60 &&
    (reference.hemisphere === "N" || reference.hemisphere === "S") &&
    Number.isFinite(reference.originEasting) && Number.isFinite(reference.originNorthing) &&
    isGeodeticDatum(reference.datum) &&
    (reference.rotation === undefined || (Number.isFinite(reference.rotation) && Math.abs(reference.rotation) <= 2 * Math.PI)) &&
    (reference.scale === undefined || (Number.isFinite(reference.scale) && reference.scale > 0.5 && reference.scale < 2))
  );
}

/** Define (ou remove, com null) a georreferência. As entidades não se movem: só muda o que o (0,0) representa. */
export class SetGeoreferenceCommand implements CadCommand {
  readonly type = "SetGeoreferenceCommand";
  readonly description = "Sets the drawing georeference.";
  private previous: GeoReference | undefined;

  constructor(readonly georeference: GeoReference | null) {}

  get id(): string {
    return "cmd_set_georeference";
  }

  execute(document: CadDocument): CadDocument {
    this.previous = document.georeference;
    const { georeference: _removed, ...rest } = document;

    return this.georeference === null ? rest : { ...rest, georeference: this.georeference };
  }

  undo(document: CadDocument): CadDocument {
    const { georeference: _removed, ...rest } = document;

    return this.previous === undefined ? rest : { ...rest, georeference: this.previous };
  }
}

/**
 * Cópia do desenho com todas as entidades deslocadas para as coordenadas UTM reais (Y para baixo = −Northing),
 * para exportar em DXF georreferenciado. Blocos ficam como estão (são locais); centros de janela dos layouts
 * acompanham o deslocamento. Sem georreferência devolve o próprio desenho. Com giro ou escala na georreferência
 * (troca de fuso, norte do projeto), as entidades giram e crescem junto, para que as coordenadas do arquivo sejam as UTM.
 */
export function translateDocumentToUtm(document: CadDocument): CadDocument {
  const reference = document.georeference;

  if (reference === undefined) {
    return document;
  }

  const { rotation, scale } = geoReferenceFrame(reference);

  if (rotation !== 0 || scale !== 1) {
    return placeDocumentInUtm(document, reference, rotation, scale);
  }

  const k = unitToMeters(document);
  const dx = reference.originEasting / k;
  const dy = -reference.originNorthing / k;
  const shift = (point: Point2D): Point2D => ({ x: point.x + dx, y: point.y + dy });

  const displacement = { x: dx, y: dy };

  return {
    ...document,
    entities: document.entities.map((entity) => {
      const moved = moveEntity(entity, displacement);

      // A referência vertical das cotas de corte anda junto, para o valor não mudar.
      return moved.type === "annotation" && moved.kind === "level" && moved.value.source === "reference"
        ? { ...moved, value: { source: "reference" as const, reference: { ...moved.value.reference, y: moved.value.reference.y + dy } } }
        : moved;
    }),
    ...(document.alignments !== undefined
      ? {
          alignments: document.alignments.map((alignment) => ({
            ...alignment,
            segments: alignment.segments.map((segment) => translateAlignmentSegment(segment, dx, dy)),
            surface: alignment.surface.boundary === undefined ? alignment.surface : { ...alignment.surface, boundary: alignment.surface.boundary.map(shift) },
            drawing: {
              ...alignment.drawing,
              ...(alignment.drawing.profileOrigin !== undefined ? { profileOrigin: shift(alignment.drawing.profileOrigin) } : {}),
              ...(alignment.drawing.sectionsOrigin !== undefined ? { sectionsOrigin: shift(alignment.drawing.sectionsOrigin) } : {}),
              ...(alignment.drawing.volumesOrigin !== undefined ? { volumesOrigin: shift(alignment.drawing.volumesOrigin) } : {})
            }
          }))
        }
      : {}),
    ...(document.platforms !== undefined
      ? {
          platforms: document.platforms.map((platform) => ({
            ...platform,
            outline: platform.outline.map(shift),
            drawing: platform.drawing.tableOrigin === undefined ? platform.drawing : { ...platform.drawing, tableOrigin: shift(platform.drawing.tableOrigin) }
          }))
        }
      : {}),
    ...(document.layouts !== undefined
      ? {
          layouts: document.layouts.map((layout) => ({
            ...layout,
            entities: layout.entities.map((entity) => (entity.type === "viewport" ? { ...entity, center: shift(entity.center) } : entity))
          }))
        }
      : {})
  };
}


/**
 * Entidades e janelas de layout levadas às coordenadas UTM quando a georreferência gira ou muda de escala. O alinhamento e as
 * plataformas ficam como estão: não vão para o DXF (que só grava entidades e layouts).
 */
function placeDocumentInUtm(document: CadDocument, reference: GeoReference, rotation: number, scale: number): CadDocument {
  const k = unitToMeters(document);
  // O desenho tem Y para baixo: o giro anti-horário do mapa (Norte para cima) é horário no mundo, ou seja, o ângulo troca de sinal.
  const worldRotation = -rotation;
  const displacement = { x: reference.originEasting / k, y: -reference.originNorthing / k };
  const matrix = multiplyMatrices(translationMatrix(displacement.x, displacement.y), multiplyMatrices(scaleMatrix(scale), rotationMatrix(worldRotation)));
  const origin = { x: 0, y: 0 };
  const place = (entity: CadEntity): CadEntity[] => {
    if (entity.type === "viewport") {
      return [entity];
    }

    // Girar ou mudar a escala não cabe numa cota (a medida horizontal/vertical e o valor mudam): ela vai desenhada em linhas,
    // setas e texto na mesma geometria da tela, como acontece com as cotas dentro de um bloco girado.
    if (entity.type === "dimension") {
      return dimensionPrimitives(entity, document).flatMap((part, index) => {
        const placed = transformEntityByMatrix(part, matrix);

        return placed === null ? [] : [{ ...placed, id: `${entity.id}~${index + 1}` }];
      });
    }

    const exact = transformEntityByMatrix(entity, matrix);

    if (exact !== null) {
      return [exact];
    }

    const turned = rotation === 0 ? entity : rotateEntity(entity, origin, worldRotation);
    const grown = scale === 1 ? turned : scaleEntity(turned, origin, scale);

    return [moveEntity(grown, displacement)];
  };
  const cos = Math.cos(worldRotation) * scale;
  const sin = Math.sin(worldRotation) * scale;
  const shift = (point: Point2D): Point2D => ({ x: displacement.x + cos * point.x - sin * point.y, y: displacement.y + sin * point.x + cos * point.y });

  return {
    ...document,
    entities: document.entities.flatMap(place),
    ...(document.layouts !== undefined
      ? {
          layouts: document.layouts.map((layout) => ({
            ...layout,
            entities: layout.entities.map((entity) =>
              // A folha continua igual: o giro do modelo é desfeito na vista e a escala da janela compensa o crescimento.
              entity.type === "viewport" ? { ...entity, center: shift(entity.center), twist: (entity.twist ?? 0) - worldRotation, scale: entity.scale / scale } : entity
            )
          }))
        }
      : {})
  };
}

// ------------------------------------------------------------------------------------------------
// Pontos topográficos
// ------------------------------------------------------------------------------------------------

export const SURVEY_POINTS_LAYER_ID = "layer_survey_points";
export const CONTOUR_MAJOR_LAYER_ID = "layer_contour_major";
export const CONTOUR_MINOR_LAYER_ID = "layer_contour_minor";
export const CONTOUR_TEXT_LAYER_ID = "layer_contour_text";
export const TIN_LAYER_ID = "layer_tin";
export const BREAKLINE_LAYER_ID = "layer_breaklines";

type LayerSpec = Readonly<{ id: string; name: string; color: string; lineThickness?: number; lineType?: CadLayer["lineType"] }>;

const SURVEY_LAYERS: Readonly<Record<string, LayerSpec>> = {
  [SURVEY_POINTS_LAYER_ID]: { id: SURVEY_POINTS_LAYER_ID, name: "PONTOS_TOPO", color: "#38bdf8" },
  [CONTOUR_MAJOR_LAYER_ID]: { id: CONTOUR_MAJOR_LAYER_ID, name: "CURVAS_MESTRAS", color: "#e0a46c", lineThickness: 2 },
  [CONTOUR_MINOR_LAYER_ID]: { id: CONTOUR_MINOR_LAYER_ID, name: "CURVAS_INTERMEDIARIAS", color: "#b8865b", lineThickness: 1 },
  [CONTOUR_TEXT_LAYER_ID]: { id: CONTOUR_TEXT_LAYER_ID, name: "CURVAS_COTAS", color: "#f2d4a8" },
  [TIN_LAYER_ID]: { id: TIN_LAYER_ID, name: "TIN", color: "#64748b", lineThickness: 1 },
  [BREAKLINE_LAYER_ID]: { id: BREAKLINE_LAYER_ID, name: "LINHAS_QUEBRA", color: "#22d3ee", lineThickness: 1 }
};

const SET_SEPARATOR = "~";

/**
 * Camada de saída de um conjunto de curvas: a fixa (CURVAS_MESTRAS…) ou, com nome de conjunto, a do conjunto
 * (CURVAS_MESTRAS_ANTES…). O id carrega o nome limpo do conjunto, então cada levantamento tem as suas curvas.
 */
export function surveyOutputLayerId(baseId: string, setName?: string): string {
  const set = normalizeSurveyLayerName(setName);

  return set === "" ? baseId : `${baseId}${SET_SEPARATOR}${layerSlug(set)}`;
}

function surveyLayerSpec(id: string, setName?: string): LayerSpec | undefined {
  const fixed = SURVEY_LAYERS[id];

  if (fixed !== undefined) {
    return fixed;
  }

  const separator = id.indexOf(SET_SEPARATOR);
  const base = separator < 0 ? undefined : SURVEY_LAYERS[id.slice(0, separator)];
  const set = normalizeSurveyLayerName(setName);

  return base === undefined || set === "" || surveyOutputLayerId(id.slice(0, separator), set) !== id ? undefined : { ...base, id, name: `${base.name}_${set}` };
}

/** Garante as camadas pedidas (por id ou, na falta, por nome) e devolve o desenho e o id usado de cada uma. */
export function ensureSurveyLayers(document: CadDocument, ids: ReadonlyArray<string>, setName?: string): Readonly<{ document: CadDocument; layerIds: Readonly<Record<string, string>> }> {
  const layers = [...document.layers];
  const layerIds: Record<string, string> = {};

  for (const id of ids) {
    const spec = surveyLayerSpec(id, setName);

    if (spec === undefined) {
      continue;
    }

    const known = layers.find((layer) => layer.id === spec.id || layer.name.toLowerCase() === spec.name.toLowerCase());

    if (known !== undefined) {
      layerIds[id] = known.id;
      continue;
    }

    layers.push({ id: spec.id, name: spec.name, color: spec.color, visible: true, locked: false, order: layers.length, ...(spec.lineThickness !== undefined ? { lineThickness: spec.lineThickness } : {}) });
    layerIds[id] = spec.id;
  }

  return { document: layers.length === document.layers.length ? document : { ...document, layers }, layerIds };
}

export type SurveyPointInput = Readonly<{
  name?: string;
  easting: number;
  northing: number;
  // Cota em metros.
  elevation: number;
  code?: string;
}>;

export type SurveyImportOptions = Readonly<{
  // Prefixo dos ids das entidades criadas.
  idPrefix: string;
  // Camada que recebe os pontos (uma por levantamento); criada se não existir. Vazio = PONTOS_TOPO.
  layerName?: string;
  // Georreferência a gravar quando o desenho ainda não tem uma. Sem ela e sem o desenho ter, cria-se UTM
  // genérico (SIRGAS 2000, fuso 23 Sul) com a origem no canto sudoeste dos dados, arredondado a 100 m.
  georeference?: GeoReference;
  // Sistema (datum, fuso e hemisfério) em que as coordenadas do arquivo estão. Quando o desenho já é georreferenciado e o
  // sistema do arquivo é outro, cada ponto é convertido para o do desenho; sem ele, o arquivo é tomado como do desenho.
  source?: GeoReferenceSystem;
  // Grades NTv2 (por datum de origem) a usar nas conversões; sem elas valem as translações.
  grids?: DatumGrids;
  label?: PointEntity["label"];
  marker?: PointEntity["marker"];
  // Altura do texto do rótulo em unidades do desenho.
  labelHeight?: number;
}>;

/** O que a conversão de sistema fez com um conjunto de pontos (importação ou exportação). */
export type SurveyConversionReport = Readonly<{
  from: GeoReferenceSystem;
  to: GeoReferenceSystem;
  /** Como o datum foi trocado: "identity" (mesmo sistema), "translations" (três parâmetros) ou "grid" (NTv2). */
  method: DatumTransformMethod;
  points: number;
  /** Pontos que estavam fora da cobertura da grade NTv2 e usaram as translações. */
  gridMisses: number;
  /** Maior deslocamento horizontal (m) entre a coordenada de entrada e a convertida. */
  maxShiftMeters: number;
}>;

/** Camada que recebe os pontos de uma importação: a que já existe no desenho ou a que será criada. */
export type SurveyLayerTarget = Readonly<{ id: string; name: string; color: string; existing: boolean }>;

export type SurveyImportPlan = Readonly<{
  entities: ReadonlyArray<PointEntity>;
  layer: SurveyLayerTarget;
  // Georreferência que o desenho passa a ter (a nova, ou a que ele já tinha).
  georeference: GeoReference;
  // true quando o desenho não tinha georreferência e a importação criou uma.
  createdGeoreference: boolean;
  // Presente quando as coordenadas do arquivo foram convertidas para o sistema do desenho.
  conversion?: SurveyConversionReport;
  bounds: Readonly<{ minEasting: number; maxEasting: number; minNorthing: number; maxNorthing: number; minElevation: number; maxElevation: number }> | null;
}>;

export const DEFAULT_SURVEY_LAYER_NAME = "PONTOS_TOPO";
const MAX_SURVEY_LAYER_NAME = 64;

// Cores das camadas de levantamento novas, uma por levantamento (a primeira é a de PONTOS_TOPO).
const SURVEY_LAYER_COLORS: ReadonlyArray<string> = ["#38bdf8", "#f59e0b", "#22c55e", "#e879f9", "#f87171", "#a3e635", "#2dd4bf", "#fb923c"];

/** Nome de camada limpo: sem espaços nas pontas, em uma linha e com no máximo 64 caracteres. */
export function normalizeSurveyLayerName(name: string | undefined): string {
  return (name ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_SURVEY_LAYER_NAME).trim();
}

const layerSlug = (name: string): string => {
  const slug = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

  return slug === "" ? "levantamento" : slug;
};

/**
 * Camada que recebe os pontos de um levantamento: a de mesmo nome (sem diferenciar caixa), a PONTOS_TOPO quando
 * não há nome, ou uma nova com cor própria. Não altera o desenho.
 */
export function resolveSurveyLayer(document: CadDocument, requestedName?: string): SurveyLayerTarget {
  const name = normalizeSurveyLayerName(requestedName);
  const defaultSpec = SURVEY_LAYERS[SURVEY_POINTS_LAYER_ID]!;

  if (name === "" || name.toLowerCase() === DEFAULT_SURVEY_LAYER_NAME.toLowerCase()) {
    const known = document.layers.find((layer) => layer.id === SURVEY_POINTS_LAYER_ID || layer.name.toLowerCase() === DEFAULT_SURVEY_LAYER_NAME.toLowerCase());

    return known !== undefined
      ? { id: known.id, name: known.name, color: known.color, existing: true }
      : { id: SURVEY_POINTS_LAYER_ID, name: defaultSpec.name, color: defaultSpec.color, existing: false };
  }

  const known = document.layers.find((layer) => layer.name.toLowerCase() === name.toLowerCase());

  if (known !== undefined) {
    return { id: known.id, name: known.name, color: known.color, existing: true };
  }

  const used = new Set(document.layers.map((layer) => layer.id));
  const base = `layer_survey_${layerSlug(name)}`;
  let id = base;

  for (let attempt = 2; used.has(id); attempt += 1) {
    id = `${base}_${attempt}`;
  }

  return { id, name, color: SURVEY_LAYER_COLORS[terrainLayers(document).length % SURVEY_LAYER_COLORS.length]!, existing: false };
}

/**
 * Converte pontos UTM (metros) de um datum/fuso para outro, um a um (a conversão exata, não a semelhança do desenho). A cota não
 * muda: o desenho é plano e as alturas são ortométricas.
 */
export function convertSurveyPoints(
  points: ReadonlyArray<SurveyPointInput>,
  from: GeoReferenceSystem,
  to: GeoReferenceSystem,
  grids?: DatumGrids
): Readonly<{ points: SurveyPointInput[]; report: SurveyConversionReport }> {
  let gridMisses = 0;
  let maxShift = 0;
  let shifting = 0;
  let viaGrid = 0;
  const converted = points.map((point) => {
    const result = transformUtm({ zone: from.zone, hemisphere: from.hemisphere, easting: point.easting, northing: point.northing }, from.datum, to.datum, {
      zone: to.zone,
      hemisphere: to.hemisphere,
      ...(grids !== undefined ? { grids } : {})
    });

    if (result.gridMiss) gridMisses += 1;
    if (result.method !== "identity") shifting += 1;
    if (result.method === "grid") viaGrid += 1;
    // Só mede o deslocamento quando o fuso é o mesmo (entre fusos os números nem se comparam).
    if (from.zone === to.zone) maxShift = Math.max(maxShift, Math.hypot(result.easting - point.easting, result.northing - point.northing));

    return { ...point, easting: result.easting, northing: result.northing };
  });
  const method: DatumTransformMethod = shifting === 0 ? "identity" : viaGrid === shifting ? "grid" : "translations";

  return { points: converted, report: { from, to, method, points: points.length, gridMisses, maxShiftMeters: maxShift } };
}

/**
 * Prévia barata da conversão de um levantamento: converte só uma amostra (os pontos de maior e menor E/N e outros espaçados)
 * para dizer, antes de importar, o deslocamento esperado e se parte dos pontos cai fora da grade NTv2.
 * `gridMisses` e `points` do relatório valem para a amostra, não para o levantamento todo.
 */
export function previewSurveyConversion(
  points: ReadonlyArray<SurveyPointInput>,
  from: GeoReferenceSystem,
  to: GeoReferenceSystem,
  grids?: DatumGrids,
  sampleSize = 256
): SurveyConversionReport {
  const step = Math.max(1, Math.floor(points.length / sampleSize));
  const sample: SurveyPointInput[] = [];
  let extremes: Array<SurveyPointInput | undefined> = [undefined, undefined, undefined, undefined];

  points.forEach((point, index) => {
    if (index % step === 0) {
      sample.push(point);
    }

    extremes = [
      extremes[0] === undefined || point.easting < extremes[0].easting ? point : extremes[0],
      extremes[1] === undefined || point.easting > extremes[1].easting ? point : extremes[1],
      extremes[2] === undefined || point.northing < extremes[2].northing ? point : extremes[2],
      extremes[3] === undefined || point.northing > extremes[3].northing ? point : extremes[3]
    ];
  });

  for (const extreme of extremes) {
    if (extreme !== undefined) {
      sample.push(extreme);
    }
  }

  return convertSurveyPoints(sample, from, to, grids).report;
}

/** Pontos UTM (metros) → entidades `point` do desenho, convertidas pela georreferência. */
export function planSurveyImport(document: CadDocument, points: ReadonlyArray<SurveyPointInput>, options: SurveyImportOptions): SurveyImportPlan {
  let minE = Infinity;
  let maxE = -Infinity;
  let minN = Infinity;
  let maxN = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const point of points) {
    minE = Math.min(minE, point.easting);
    maxE = Math.max(maxE, point.easting);
    minN = Math.min(minN, point.northing);
    maxN = Math.max(maxN, point.northing);
    minZ = Math.min(minZ, point.elevation);
    maxZ = Math.max(maxZ, point.elevation);
  }

  const existing = document.georeference;
  const fallback: GeoReference = options.georeference ?? { datum: "SIRGAS2000", zone: 23, hemisphere: "S", originEasting: 0, originNorthing: 0 };
  const georeference: GeoReference = existing ?? (points.length === 0 ? fallback : { ...fallback, originEasting: Math.floor(minE / 100) * 100, originNorthing: Math.floor(minN / 100) * 100 });
  const working: CadDocument = { ...document, georeference };
  const entities: PointEntity[] = [];
  const layer = resolveSurveyLayer(document, options.layerName);
  // Arquivo em outro datum ou fuso: cada ponto passa pelo sistema do desenho antes de virar posição.
  const conversion =
    existing !== undefined && options.source !== undefined && !sameGeoReferenceSystem(options.source, systemOfGeoReference(existing))
      ? convertSurveyPoints(points, options.source, systemOfGeoReference(existing), options.grids)
      : null;
  const placed = conversion?.points ?? points;

  placed.forEach((point, index) => {
    const position = utmToModel(working, point.easting, point.northing)!;

    entities.push({
      id: `${options.idPrefix}${index + 1}`,
      type: "point",
      layerId: layer.id,
      position,
      elevation: point.elevation,
      ...(point.name !== undefined && point.name !== "" ? { name: point.name } : {}),
      ...(point.code !== undefined && point.code !== "" ? { code: point.code } : {}),
      ...(options.marker !== undefined ? { marker: options.marker } : {}),
      ...(options.label !== undefined && options.label !== "none" ? { label: options.label } : {}),
      ...(options.labelHeight !== undefined ? { labelHeight: options.labelHeight } : {})
    });
  });

  return {
    entities,
    layer,
    georeference,
    createdGeoreference: existing === undefined,
    ...(conversion !== null ? { conversion: conversion.report } : {}),
    bounds: points.length === 0 ? null : { minEasting: minE, maxEasting: maxE, minNorthing: minN, maxNorthing: maxN, minElevation: minZ, maxElevation: maxZ }
  };
}

/** Acrescenta os pontos do levantamento (e a camada e a georreferência, se faltarem) com um único desfazer. */
export class ImportSurveyPointsCommand implements CadCommand {
  readonly type = "ImportSurveyPointsCommand";
  readonly description = "Imports survey points.";
  private before: Pick<CadDocument, "layers" | "georeference"> | null = null;

  constructor(readonly plan: SurveyImportPlan) {}

  get id(): string {
    return `cmd_import_survey_${this.plan.entities[0]?.id ?? "empty"}`;
  }

  execute(document: CadDocument): CadDocument {
    this.before = { layers: document.layers, ...(document.georeference !== undefined ? { georeference: document.georeference } : {}) };
    const { layer } = this.plan;
    // A camada some no desfazer se foi criada aqui; se já existia (mesmo id), fica como estava.
    const prepared: CadDocument = document.layers.some((candidate) => candidate.id === layer.id)
      ? document
      : { ...document, layers: [...document.layers, { id: layer.id, name: layer.name, color: layer.color, visible: true, locked: false, order: document.layers.length }] };
    const entities = this.plan.entities.map((entity) => ({ ...entity, layerId: layer.id }));

    return { ...prepared, georeference: this.plan.georeference, entities: [...prepared.entities, ...entities] };
  }

  undo(document: CadDocument): CadDocument {
    const ids = new Set(this.plan.entities.map((entity) => entity.id));
    const { georeference: _current, ...rest } = document;
    const restored = { ...rest, layers: this.before?.layers ?? document.layers, entities: document.entities.filter((entity) => !ids.has(entity.id)) };

    return this.before?.georeference === undefined ? restored : { ...restored, georeference: this.before.georeference };
  }
}

/** Pontos do desenho como entradas UTM (para exportar CSV). Só os que têm cota. */
export function surveyPointsOfDocument(document: CadDocument, entityIds?: ReadonlyArray<string>, layerIds?: ReadonlyArray<string>): SurveyPointInput[] {
  return surveyPointsInSystem(document, entityIds, layerIds).points;
}

/**
 * Pontos do desenho como entradas UTM, no sistema pedido (datum, fuso e hemisfério) em vez do do desenho. Sem `target`, ou com o
 * mesmo sistema, saem como estão. O relatório traz o que a conversão fez.
 */
export function surveyPointsInSystem(
  document: CadDocument,
  entityIds?: ReadonlyArray<string>,
  layerIds?: ReadonlyArray<string>,
  target?: GeoReferenceSystem,
  grids?: DatumGrids
): Readonly<{ points: SurveyPointInput[]; report: SurveyConversionReport | null }> {
  const wanted = entityIds === undefined ? null : new Set(entityIds);
  const layers = layerIds !== undefined && layerIds.length > 0 ? new Set(layerIds) : null;
  const result: SurveyPointInput[] = [];

  for (const entity of document.entities) {
    if (entity.type !== "point" || (wanted !== null && !wanted.has(entity.id)) || (layers !== null && !layers.has(entity.layerId))) {
      continue;
    }

    const utm = modelToUtm(document, entity.position);
    const k = unitToMeters(document);

    result.push({
      ...(entity.name !== undefined ? { name: entity.name } : {}),
      easting: utm === null ? entity.position.x * k : utm.easting,
      northing: utm === null ? -entity.position.y * k : utm.northing,
      elevation: entity.elevation ?? 0,
      ...(entity.code !== undefined ? { code: entity.code } : {})
    });
  }

  const reference = document.georeference;

  if (reference === undefined || target === undefined || sameGeoReferenceSystem(target, systemOfGeoReference(reference))) {
    return { points: result, report: null };
  }

  const converted = convertSurveyPoints(result, systemOfGeoReference(reference), target, grids);

  return { points: converted.points, report: converted.report };
}

/** Altura padrão do rótulo de um ponto: 1,5 m reais (a unidade do desenho define o número). */
export function pointLabelHeight(document: CadDocument, point: PointEntity): number {
  return point.labelHeight ?? convertUnit(1.5, "m", document.units);
}

/** Formata uma cota (metros) como texto, com vírgula decimal. */
export function formatElevation(value: number, decimals = 2, separator = ","): string {
  const text = value.toFixed(decimals);

  return separator === "." ? text : text.replace(".", separator);
}

/**
 * Textos derivados do rótulo de um ponto (nome em cima à direita, cota embaixo à direita). São geometria
 * derivada, como a expansão de blocos: não vivem no documento.
 */
export function pointLabelTexts(document: CadDocument, point: PointEntity): TextEntity[] {
  const mode = point.label ?? "none";

  if (mode === "none") {
    return [];
  }

  const height = pointLabelHeight(document, point);
  const offset = height * 0.5;
  const texts: TextEntity[] = [];
  const wantsName = (mode === "name" || mode === "both") && point.name !== undefined && point.name !== "";
  const wantsElevation = (mode === "elevation" || mode === "both") && point.elevation !== undefined;

  if (wantsName) {
    texts.push({
      id: `${point.id}~nome`,
      type: "text",
      layerId: point.layerId,
      ...(point.color !== undefined ? { color: point.color } : {}),
      position: { x: point.position.x + offset, y: point.position.y - offset },
      content: point.name!,
      height,
      horizontalAlign: "left",
      verticalAlign: "bottom"
    });
  }

  if (wantsElevation) {
    texts.push({
      id: `${point.id}~cota`,
      type: "text",
      layerId: point.layerId,
      ...(point.color !== undefined ? { color: point.color } : {}),
      position: { x: point.position.x + offset, y: point.position.y + offset },
      content: formatElevation(point.elevation!),
      height,
      horizontalAlign: "left",
      verticalAlign: "top"
    });
  }

  return texts;
}

// ------------------------------------------------------------------------------------------------
// Superfície e curvas de nível
// ------------------------------------------------------------------------------------------------

export type TerrainSource = Readonly<{
  vertices: ReadonlyArray<SurveyVertex>;
  // Ids das entidades de cada vértice (mesma ordem).
  entityIds: ReadonlyArray<string>;
  // Linhas de quebra já com cota em cada vértice.
  breaklines?: ReadonlyArray<ReadonlyArray<SurveyVertex>>;
  // Linhas da camada de quebra que ficaram de fora (no todo ou em parte) por falta de cota.
  incompleteBreaklines?: number;
  // Quantos pontos vieram de cada camada (só os usados), da mais para a menos populosa.
  layers?: ReadonlyArray<Readonly<{ id: string; name: string; count: number }>>;
  // Avisos da coleta: camadas escolhidas que não existem mais e terreno que mistura camadas sem filtro.
  notes?: ReadonlyArray<string>;
}>;

/**
 * Camadas que formam um terreno. Sem `layerIds` (ou vazio) valem os pontos de todas as camadas, como nos
 * desenhos antigos. `breaklineLayerIds` diz em que camadas as linhas valem como linhas de quebra; ausente = só
 * a camada LINHAS_QUEBRA, vazio = nenhuma.
 */
export type TerrainLayers = Readonly<{
  layerIds?: ReadonlyArray<string>;
  breaklineLayerIds?: ReadonlyArray<string>;
}>;

export type TerrainLayerInfo = Readonly<{
  id: string;
  name: string;
  // Pontos com cota e polilinhas/splines com elevação (curvas de nível) da camada.
  points: number;
  lines: number;
  visible: boolean;
  locked: boolean;
}>;

const hasElevation = (value: number | undefined): value is number => value !== undefined && Number.isFinite(value);

/** Camadas que têm cotas (pontos ou linhas com elevação): as candidatas a levantamento, da mais para a menos populosa. */
export function terrainLayers(document: CadDocument): TerrainLayerInfo[] {
  const counts = new Map<string, { points: number; lines: number }>();

  for (const entity of document.entities) {
    const isPoint = entity.type === "point" && hasElevation(entity.elevation);
    const isLine = (entity.type === "polyline" || entity.type === "spline") && hasElevation(entity.elevation);

    if (!isPoint && !isLine) continue;

    const entry = counts.get(entity.layerId) ?? { points: 0, lines: 0 };

    if (isPoint) entry.points += 1;
    else entry.lines += 1;

    counts.set(entity.layerId, entry);
  }

  return [...counts.entries()]
    .map(([id, count]) => {
      const layer = document.layers.find((candidate) => candidate.id === id);

      return { id, name: layer?.name ?? id, points: count.points, lines: count.lines, visible: layer?.visible ?? true, locked: layer?.locked ?? false };
    })
    .sort((a, b) => b.points + b.lines - (a.points + a.lines) || a.name.localeCompare(b.name));
}

/** Camadas que têm pontos com cota (as candidatas a superfície), da mais para a menos populosa. */
export type SurveyPointLayer = Readonly<{ id: string; name: string; count: number }>;

export function surveyPointLayers(document: CadDocument): SurveyPointLayer[] {
  return terrainLayers(document)
    .filter((layer) => layer.points > 0)
    .map((layer) => ({ id: layer.id, name: layer.name, count: layer.points }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** Texto curto "A (120) e B (98)" para avisos. */
function describeLayerCounts(layers: ReadonlyArray<Readonly<{ name: string; count: number }>>): string {
  return layers.map((layer) => `${layer.name} (${layer.count})`).join(", ");
}

/**
 * Pontos com cota do desenho (todos, ou só os de `entityIds`), como vértices x, y (unidades do desenho) e z (m).
 * `layers` limita os pontos às camadas escolhidas e diz quais camadas dão linhas de quebra.
 */
export function collectTerrainSource(document: CadDocument, entityIds?: ReadonlyArray<string>, layers?: TerrainLayers): TerrainSource {
  const wanted = entityIds === undefined ? null : new Set(entityIds);
  const filter = layers?.layerIds !== undefined && layers.layerIds.length > 0 ? new Set(layers.layerIds) : null;
  const vertices: SurveyVertex[] = [];
  const ids: string[] = [];
  const perLayer = new Map<string, number>();
  // Os pontos das camadas escolhidas dão cota às linhas de quebra, mesmo fora da seleção.
  const allPoints: SurveyVertex[] = [];

  for (const entity of document.entities) {
    if (entity.type !== "point" || entity.elevation === undefined || !Number.isFinite(entity.elevation)) {
      continue;
    }

    if (filter !== null && !filter.has(entity.layerId)) {
      continue;
    }

    const vertex = { x: entity.position.x, y: entity.position.y, z: entity.elevation };
    allPoints.push(vertex);

    if (wanted !== null && !wanted.has(entity.id)) {
      continue;
    }

    vertices.push(vertex);
    ids.push(entity.id);
    perLayer.set(entity.layerId, (perLayer.get(entity.layerId) ?? 0) + 1);
  }

  // Com seleção, valem só as linhas de quebra selecionadas.
  const { breaklines, incomplete } = collectBreaklines(document, allPoints, wanted, layers?.breaklineLayerIds);
  const used = [...perLayer.entries()]
    .map(([id, count]) => ({ id, name: document.layers.find((layer) => layer.id === id)?.name ?? id, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const notes: string[] = [];

  if (filter !== null) {
    const known = new Set(document.layers.map((layer) => layer.id));
    const gone = [...filter].filter((id) => !known.has(id));

    if (gone.length > 0) {
      notes.push(`${gone.length === 1 ? "A camada escolhida para o terreno não existe mais" : `${gone.length} camadas escolhidas para o terreno não existem mais`}: refaça a escolha das camadas.`);
    }
  } else if (wanted === null && used.length > 1) {
    notes.push(`O terreno mistura pontos de ${used.length} camadas (${describeLayerCounts(used)}). Escolha a camada do levantamento para não somar superfícies diferentes.`);
  }

  return { vertices, entityIds: ids, breaklines, incompleteBreaklines: incomplete, layers: used, notes };
}

/** Ids das entidades que estão na camada de linhas de quebra (todas as que podem servir de quebra). */
export function breaklineEntityIds(document: CadDocument): string[] {
  const layers = breaklineLayerIds(document);

  return document.entities.filter((entity) => layers.has(entity.layerId)).map((entity) => entity.id);
}

export type BreaklineLayerInfo = Readonly<{ id: string; name: string; count: number; isDefault: boolean }>;

/** Camadas que podem dar linhas de quebra (têm linhas, polilinhas, arcos ou splines), a LINHAS_QUEBRA primeiro. */
export function breaklineCandidateLayers(document: CadDocument): BreaklineLayerInfo[] {
  const defaults = breaklineLayerIds(document);
  const counts = new Map<string, number>();

  for (const entity of document.entities) {
    if (BREAKLINE_TYPES.has(entity.type)) counts.set(entity.layerId, (counts.get(entity.layerId) ?? 0) + 1);
  }

  const candidates = new Set<string>([...counts.keys(), ...defaults]);

  return [...candidates]
    .flatMap((id) => {
      const layer = document.layers.find((candidate) => candidate.id === id);

      return layer === undefined ? [] : [{ id, name: layer.name, count: counts.get(id) ?? 0, isDefault: defaults.has(id) }];
    })
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || b.count - a.count || a.name.localeCompare(b.name));
}

/** Camadas de linha de quebra que valem quando o terreno não escolhe outras (a LINHAS_QUEBRA do desenho). */
export function defaultBreaklineLayerIds(document: CadDocument): string[] {
  return [...breaklineLayerIds(document)];
}

/** Id das camadas de linha de quebra do desenho (pela camada fixa ou pelo nome). */
function breaklineLayerIds(document: CadDocument): Set<string> {
  const name = SURVEY_LAYERS[BREAKLINE_LAYER_ID]!.name.toLowerCase();

  return new Set(document.layers.filter((layer) => layer.id === BREAKLINE_LAYER_ID || layer.name.toLowerCase() === name).map((layer) => layer.id));
}

/** Vértices em planta de uma entidade que pode ser linha de quebra; null para as demais. */
function breaklinePath(entity: CadEntity, tolerance: number): ReadonlyArray<Point2D> | null {
  switch (entity.type) {
    case "line":
      return [entity.start, entity.end];
    case "polyline":
      return entity.closed && entity.points.length > 2 ? [...entity.points, entity.points[0]!] : entity.points;
    case "spline":
      return cachedFlattenBezierChain(entity.controlPoints);
    case "arc": {
      const sweep = arcSweepAngle(entity.startAngle, entity.endAngle, entity.clockwise);
      const step = 2 * Math.acos(Math.max(-1, 1 - tolerance / entity.radius));
      const pieces = Math.min(512, Math.max(1, Math.ceil(sweep / Math.max(step, 1e-3))));
      const direction = entity.clockwise ? 1 : -1;

      return Array.from({ length: pieces + 1 }, (_, k) => arcPointAtAngle(entity.center, entity.radius, entity.startAngle + (direction * sweep * k) / pieces));
    }
    default:
      return null;
  }
}

/**
 * Linhas da camada LINHAS_QUEBRA com a cota de cada vértice: a do ponto do levantamento no mesmo lugar, senão a
 * elevação da própria linha, senão interpolada pelo comprimento entre vértices com cota. Pontas sem cota ficam
 * de fora (não se inventa cota por extrapolação).
 */
export function collectBreaklines(
  document: CadDocument,
  points: ReadonlyArray<SurveyVertex>,
  wanted: ReadonlySet<string> | null = null,
  breaklineLayers?: ReadonlyArray<string>
): Readonly<{ breaklines: SurveyVertex[][]; incomplete: number }> {
  const layers = breaklineLayers !== undefined ? new Set(breaklineLayers) : breaklineLayerIds(document);
  const breaklines: SurveyVertex[][] = [];
  let incomplete = 0;

  if (layers.size === 0) {
    return { breaklines, incomplete };
  }

  // Vértice sobre um ponto do levantamento: 1 mm de folga.
  const tolerance = convertUnit(1, "mm", document.units);
  const cell = tolerance * 4;
  const grid = new Map<string, SurveyVertex>();

  for (const point of points) {
    grid.set(`${Math.floor(point.x / cell)},${Math.floor(point.y / cell)}`, point);
  }

  const pointAt = (p: Point2D): SurveyVertex | null => {
    for (let gx = Math.floor(p.x / cell) - 1; gx <= Math.floor(p.x / cell) + 1; gx++) {
      for (let gy = Math.floor(p.y / cell) - 1; gy <= Math.floor(p.y / cell) + 1; gy++) {
        const found = grid.get(`${gx},${gy}`);

        if (found !== undefined && Math.abs(found.x - p.x) <= tolerance && Math.abs(found.y - p.y) <= tolerance) return found;
      }
    }

    return null;
  };

  for (const entity of document.entities) {
    if (!layers.has(entity.layerId) || (wanted !== null && !wanted.has(entity.id))) continue;

    const path = breaklinePath(entity, convertUnit(5, "cm", document.units));

    if (path === null || path.length < 2) continue;

    const own = entity.type === "polyline" || entity.type === "spline" ? entity.elevation : undefined;
    const known = path.map((p) => pointAt(p)?.z ?? own ?? null);
    const first = known.findIndex((z) => z !== null);
    let last = known.length - 1;
    while (last >= 0 && known[last] === null) last--;

    if (first < 0 || last - first < 1) {
      incomplete++;
      continue;
    }

    if (first > 0 || last < known.length - 1) incomplete++;

    const distances = [0];
    for (let i = 1; i < path.length; i++) distances.push(distances[i - 1]! + Math.hypot(path[i]!.x - path[i - 1]!.x, path[i]!.y - path[i - 1]!.y));

    const line: SurveyVertex[] = [];
    let previous = first;

    for (let i = first; i <= last; i++) {
      let z = known[i];

      if (z === null || z === undefined) {
        let next = i + 1;
        while (known[next] === null) next++;
        const ratio = (distances[i]! - distances[previous]!) / Math.max(distances[next]! - distances[previous]!, 1e-12);
        z = known[previous]! + (known[next]! - known[previous]!) * ratio;
      } else {
        previous = i;
      }

      line.push({ x: path[i]!.x, y: path[i]!.y, z });
    }

    breaklines.push(line);
  }

  return { breaklines, incomplete };
}

/** O que aconteceu ao triangular (para avisos e resumos). */
export type TerrainReport = Readonly<{
  points: number;
  duplicatePoints: number;
  breaklines: number;
  breaklineSegments: number;
  triangles: number;
  warnings: ReadonlyArray<string>;
}>;

export type TerrainFilters = Readonly<{ maxEdgeLength?: number; minAngleDegrees?: number; boundary?: ReadonlyArray<Point2D> }>;

/** Superfície TIN (com linhas de quebra e filtros) e o relatório da triangulação. */
export function analyzeTerrain(source: TerrainSource, options: TerrainFilters): Readonly<{ surface: TinSurface; report: TerrainReport }> {
  const breaklines = source.breaklines ?? [];
  const built = buildConstrainedTin(source.vertices, breaklines, { duplicateTolerance: 1e-6 });
  const surface = filterTin(built.tin, {
    ...(options.maxEdgeLength !== undefined ? { maxEdgeLength: options.maxEdgeLength } : {}),
    ...(options.minAngleDegrees !== undefined ? { minAngleDegrees: options.minAngleDegrees } : {}),
    ...(options.boundary !== undefined ? { boundary: options.boundary } : {})
  });
  const warnings: string[] = [...(source.notes ?? [])];

  if ((source.incompleteBreaklines ?? 0) > 0) warnings.push(`${source.incompleteBreaklines} linha(s) de quebra sem cota em alguma ponta (ou inteira): desenhe sobre os pontos (snap Node) ou informe a elevação.`);
  if (built.intersections > 0) warnings.push(`${built.intersections} cruzamento(s) entre linhas de quebra.`);
  if (built.elevationConflicts > 0) warnings.push(`${built.elevationConflicts} lugar(es) com duas cotas diferentes nas linhas de quebra.`);
  if (built.failedSegments > 0) warnings.push(`${built.failedSegments} trecho(s) de linha de quebra não puderam entrar na superfície.`);

  return {
    surface,
    report: {
      points: source.vertices.length,
      duplicatePoints: built.duplicatePoints,
      breaklines: breaklines.length,
      breaklineSegments: built.constrainedEdges.length,
      triangles: surface.triangleIds.length,
      warnings
    }
  };
}

export type ContourLabelSettings = Readonly<{
  enabled: boolean;
  // Altura do texto em unidades do desenho.
  textHeight: number;
  // Distância entre rótulos de uma curva, em unidades do desenho.
  spacing: number;
  decimals: number;
  // Rotular só as curvas mestras (padrão) ou todas.
  onlyMajor: boolean;
}>;

export type ContourPlanOptions = Readonly<{
  // Equidistância das curvas, em metros de cota.
  interval: number;
  // Uma curva mestra a cada N curvas (0 = sem mestras).
  majorEvery: number;
  baseElevation?: number;
  minElevation?: number;
  maxElevation?: number;
  // "spline" ajusta uma spline cúbica pelos pontos de cada curva; "polyline" mantém os segmentos.
  smoothing: "polyline" | "spline";
  // Tolerância de simplificação (unidades do desenho); 0 = nenhuma.
  simplifyTolerance: number;
  // Filtros da malha (unidades do desenho; ângulo em graus).
  maxEdgeLength?: number;
  minAngleDegrees?: number;
  boundary?: ReadonlyArray<Point2D>;
  labels: ContourLabelSettings;
  // Desenha as arestas da TIN numa camada à parte.
  drawTin: boolean;
  idPrefix: string;
  // Nome do conjunto: as curvas, os rótulos e a TIN vão para camadas próprias (CURVAS_MESTRAS_<nome>…), de modo
  // que gerar o conjunto de outro levantamento não apague este. Vazio = camadas fixas.
  outputName?: string;
  // Acompanha o andamento (etapa e fração); opcional e sem efeito sobre o resultado.
  progress?: ProgressReporter;
}>;

export type ContourPlan = Readonly<{
  entities: ReadonlyArray<CadEntity>;
  stats: Readonly<{
    sourcePoints: number;
    duplicatePoints: number;
    triangles: number;
    contours: number;
    majorContours: number;
    labels: number;
    minElevation: number | null;
    maxElevation: number | null;
    tinEdges: number;
  }>;
  // Camadas que recebem as entidades (as de curvas e rótulos entram sempre; a da TIN só quando desenhada).
  usedLayers: ReadonlyArray<string>;
  // Nome do conjunto de camadas de saída ("" = as fixas).
  outputName?: string;
  warnings: ReadonlyArray<string>;
}>;

const EMPTY_STATS: ContourPlan["stats"] = { sourcePoints: 0, duplicatePoints: 0, triangles: 0, contours: 0, majorContours: 0, labels: 0, minElevation: null, maxElevation: null, tinEdges: 0 };

/** Superfície TIN (já filtrada) a partir dos pontos do desenho. */
const CONTOUR_INTERVALS = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 50, 100];

/** Equidistância "redonda" (m) que dá cerca de 10 a 30 curvas entre as cotas mínima e máxima. */
export function suggestContourInterval(minElevation: number, maxElevation: number): number {
  const range = maxElevation - minElevation;

  if (!Number.isFinite(range) || range <= 0) {
    return 1;
  }

  return CONTOUR_INTERVALS.find((candidate) => range / candidate <= 30) ?? CONTOUR_INTERVALS[CONTOUR_INTERVALS.length - 1]!;
}

export function buildTerrainSurface(source: TerrainSource, options: TerrainFilters): TinSurface {
  return analyzeTerrain(source, options).surface;
}

/** Gera as entidades das curvas (e rótulos, e TIN) sem alterar o desenho. */
export function planContours(document: CadDocument, source: TerrainSource, options: ContourPlanOptions): ContourPlan {
  const warnings: string[] = [];
  const progress = options.progress ?? NO_PROGRESS;

  const breaklineVertices = (source.breaklines ?? []).reduce((total, line) => total + line.length, 0);

  if (source.vertices.length + breaklineVertices < 3) {
    return { entities: [], stats: { ...EMPTY_STATS, sourcePoints: source.vertices.length }, usedLayers: [], warnings: ["São necessários pelo menos 3 pontos com cota."] };
  }

  if (!(options.interval > 0)) {
    return { entities: [], stats: { ...EMPTY_STATS, sourcePoints: source.vertices.length }, usedLayers: [], warnings: ["A equidistância deve ser maior que zero."] };
  }

  progress("Triangulando o terreno", 0.05);
  const { surface, report } = analyzeTerrain(source, options);
  warnings.push(...report.warnings);
  const triangles = surface.triangleIds.length;
  const base = options.baseElevation ?? 0;
  const range = surfaceElevationRange(surface);

  if (triangles === 0 || range === null) {
    return { entities: [], stats: { ...EMPTY_STATS, sourcePoints: source.vertices.length, duplicatePoints: report.duplicatePoints }, usedLayers: [], warnings: ["Os pontos formam uma linha ou os filtros removeram todos os triângulos."] };
  }

  progress("Traçando as curvas de nível", 0.5);
  const lines = generateContours(surface, {
    interval: options.interval,
    base,
    ...(options.minElevation !== undefined ? { minElevation: options.minElevation } : {}),
    ...(options.maxElevation !== undefined ? { maxElevation: options.maxElevation } : {})
  });

  if (lines.length === 0) {
    warnings.push("Nenhuma curva cruza a superfície com essa equidistância.");
  }

  const entities: CadEntity[] = [];
  const usedLayers = new Set<string>();
  const outputName = normalizeSurveyLayerName(options.outputName);
  const outputLayer = (baseId: string): string => surveyOutputLayerId(baseId, outputName);
  let counter = 0;
  let majorCount = 0;
  let labelCount = 0;
  const nextId = (kind: string): string => `${options.idPrefix}${kind}${++counter}`;
  const isMajor = (elevation: number): boolean => options.majorEvery > 0 && Math.round((elevation - base) / options.interval) % options.majorEvery === 0;

  for (const [lineIndex, line] of lines.entries()) {
    // O andamento sai de poucas em poucas curvas, para o relato não pesar mais que o trabalho.
    if (lineIndex % 64 === 0) progress("Montando as curvas e os rótulos", 0.7 + (0.25 * lineIndex) / lines.length);

    const major = isMajor(line.elevation);
    const layerId = outputLayer(major ? CONTOUR_MAJOR_LAYER_ID : CONTOUR_MINOR_LAYER_ID);
    const points = options.simplifyTolerance > 0 ? simplifyContour(line.points, line.closed, options.simplifyTolerance) : line.points;
    const shaped: ContourLine = { elevation: line.elevation, points, closed: line.closed };
    const wantsLabel = options.labels.enabled && (!options.labels.onlyMajor || major);
    const plan = wantsLabel
      ? planContourLabels(shaped, { spacing: options.labels.spacing, gap: options.labels.textHeight * (options.labels.decimals + 3) * 0.6 })
      : { pieces: [{ points, closed: line.closed }], labels: [] };

    if (major) {
      majorCount++;
    }

    usedLayers.add(layerId);

    for (const piece of plan.pieces) {
      if (options.smoothing === "spline" && piece.points.length >= 3) {
        const chain = contourToBezier(piece.points, piece.closed);

        if (chain.length >= 4) {
          const spline: SplineEntity = { id: nextId("c"), type: "spline", layerId, controlPoints: chain, closed: piece.closed, fitPoints: piece.points, elevation: line.elevation };
          entities.push(spline);
          continue;
        }
      }

      const polyline: PolylineEntity = { id: nextId("c"), type: "polyline", layerId, points: piece.points, closed: piece.closed, elevation: line.elevation };
      entities.push(polyline);
    }

    for (const label of plan.labels) {
      const text: TextEntity = {
        id: nextId("t"),
        type: "text",
        layerId: outputLayer(CONTOUR_TEXT_LAYER_ID),
        position: label.position,
        content: formatElevation(line.elevation, options.labels.decimals),
        height: options.labels.textHeight,
        rotation: label.angle,
        horizontalAlign: "center",
        verticalAlign: "middle"
      };

      entities.push(text);
      usedLayers.add(outputLayer(CONTOUR_TEXT_LAYER_ID));
      labelCount++;
    }
  }

  let tinEdges = 0;

  if (options.drawTin) {
    progress("Desenhando a TIN", 0.95);
    const edges = tinSurfaceEdges(surface);

    for (const [a, b] of edges) {
      const va = surface.tin.vertices[a]!;
      const vb = surface.tin.vertices[b]!;

      entities.push({ id: nextId("m"), type: "line", layerId: outputLayer(TIN_LAYER_ID), start: { x: va.x, y: va.y }, end: { x: vb.x, y: vb.y } });
    }

    tinEdges = edges.length;
    usedLayers.add(outputLayer(TIN_LAYER_ID));
  }

  if (report.duplicatePoints > 0) {
    warnings.push(`${report.duplicatePoints} ponto(s) repetido(s) em planta foram ignorados (vale o primeiro).`);
  }

  return {
    entities,
    stats: {
      sourcePoints: source.vertices.length,
      duplicatePoints: report.duplicatePoints,
      triangles,
      contours: lines.length,
      majorContours: majorCount,
      labels: labelCount,
      minElevation: range.min,
      maxElevation: range.max,
      tinEdges
    },
    usedLayers: [...usedLayers],
    ...(outputName !== "" ? { outputName } : {}),
    warnings
  };
}

/** Comprimento total das curvas geradas (para o resumo), na unidade do desenho. */
export function contourPlanLength(plan: ContourPlan): number {
  let total = 0;

  for (const entity of plan.entities) {
    if (entity.type === "polyline") {
      total += polylineLength(entity.points, entity.closed);
    } else if (entity.type === "spline" && entity.fitPoints !== undefined) {
      total += polylineLength(entity.fitPoints, entity.closed);
    }
  }

  return total;
}

const GENERATED_LAYER_IDS: ReadonlyArray<string> = [CONTOUR_MAJOR_LAYER_ID, CONTOUR_MINOR_LAYER_ID, CONTOUR_TEXT_LAYER_ID, TIN_LAYER_ID];

/**
 * Acrescenta as curvas ao desenho com um único desfazer. Com `replace`, antes remove o que já existe nas camadas
 * de curvas, rótulos e TIN (regerar com outros parâmetros); o desfazer devolve tudo como estava.
 */
export class GenerateContoursCommand implements CadCommand {
  readonly type = "GenerateContoursCommand";
  readonly description = "Generates contour lines from survey points.";
  private snapshot: Pick<CadDocument, "layers" | "entities"> | null = null;

  constructor(readonly plan: ContourPlan, readonly replace: boolean) {}

  get id(): string {
    return `cmd_generate_contours_${this.plan.entities[0]?.id ?? "empty"}`;
  }

  execute(document: CadDocument): CadDocument {
    this.snapshot = { layers: document.layers, entities: document.entities };
    const { document: prepared, layerIds } = ensureSurveyLayers(document, this.plan.usedLayers, this.plan.outputName);
    let entities = prepared.entities;

    if (this.replace) {
      // Só as camadas do mesmo conjunto: o das curvas fixas, ou o do nome escolhido.
      const set = this.plan.outputName;
      const generated = new Set<string>();

      for (const base of GENERATED_LAYER_IDS) {
        const id = surveyOutputLayerId(base, set);
        const spec = surveyLayerSpec(id, set);

        generated.add(layerIds[id] ?? id);

        for (const layer of prepared.layers) {
          if (spec !== undefined && layer.name.toLowerCase() === spec.name.toLowerCase()) {
            generated.add(layer.id);
          }
        }
      }

      entities = entities.filter((entity) => !generated.has(entity.layerId));
    }

    const added = this.plan.entities.map((entity) => ({ ...entity, layerId: layerIds[entity.layerId] ?? entity.layerId }));

    return { ...prepared, entities: [...entities, ...added] };
  }

  undo(document: CadDocument): CadDocument {
    return { ...document, layers: this.snapshot?.layers ?? document.layers, entities: this.snapshot?.entities ?? document.entities };
  }
}

const BREAKLINE_TYPES: ReadonlySet<CadEntity["type"]> = new Set(["line", "polyline", "arc", "spline"]);

/** Passa as linhas, polilinhas, arcos e splines escolhidos para a camada de linhas de quebra (um desfazer). */
export class MarkBreaklinesCommand implements CadCommand {
  readonly type = "MarkBreaklinesCommand";
  readonly description = "Moves entities to the breakline layer.";
  private snapshot: Pick<CadDocument, "layers" | "entities"> | null = null;

  constructor(readonly entityIds: ReadonlyArray<string>) {}

  get id(): string {
    return `cmd_mark_breaklines_${this.entityIds[0] ?? "empty"}`;
  }

  static accepts(entity: CadEntity): boolean {
    return BREAKLINE_TYPES.has(entity.type);
  }

  execute(document: CadDocument): CadDocument {
    this.snapshot = { layers: document.layers, entities: document.entities };
    const { document: prepared, layerIds } = ensureSurveyLayers(document, [BREAKLINE_LAYER_ID]);
    const layerId = layerIds[BREAKLINE_LAYER_ID]!;
    const wanted = new Set(this.entityIds);

    return { ...prepared, entities: prepared.entities.map((entity) => (wanted.has(entity.id) && BREAKLINE_TYPES.has(entity.type) ? { ...entity, layerId } : entity)) };
  }

  undo(document: CadDocument): CadDocument {
    return { ...document, layers: this.snapshot?.layers ?? document.layers, entities: this.snapshot?.entities ?? document.entities };
  }
}
