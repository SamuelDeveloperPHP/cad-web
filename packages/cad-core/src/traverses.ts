import {
  GEODETIC_DATUMS,
  convertUnit,
  formatBearing,
  formatDms,
  getRectangleCorners,
  isGeodeticDatum,
  normalizeAzimuth,
  solveTraverse,
  traverseLegCount,
  transformUtm,
  utmCentralMeridian,
  type GeodeticDatum,
  type Point2D,
  type TraverseAdjustment,
  type TraverseAngleType,
  type TraverseEntry,
  type TraverseKind,
  type TraverseSolution,
  type TraverseSolveInput
} from "@cad-web/cad-geometry";
import type { CoordinateTableEntity } from "./annotations";
import type { CadCommand, CadDocument, CadEntity, CadLayer, GeoReference, PointEntity, TextEntity } from "./index";
import { modelToUtm, sameGeoReferenceSystem, systemOfGeoReference, utmToModel, type GeoReferenceSystem } from "./survey";

/**
 * Poligonal topográfica guardada no desenho: o levantamento de campo (azimutes ou rumos e distâncias, ou ângulos
 * horizontais), as coordenadas do ponto de partida e o ajuste escolhido. `planTraverse` calcula (fechamento, ajuste,
 * área, perímetro) e monta o desenho e o memorial sem mexer no documento; `SaveTraverseCommand` grava a definição e
 * redesenha num único desfazer. A matemática é do cad-geometry (`solveTraverse`); aqui ficam o documento, o desenho e
 * o texto do memorial descritivo.
 *
 * As coordenadas da poligonal são UTM em metros, no sistema (datum e fuso) da própria poligonal; o desenho gerado é
 * convertido para o sistema da georreferência do desenho quando eles diferem.
 */

export type TraverseStation = Readonly<{
  // Nome do vértice (P1, M-01…), único dentro da poligonal.
  name: string;
  // Entrada por direção: azimute (graus decimais, do Norte no sentido horário) do lado que sai deste vértice.
  azimuth?: number;
  // Entrada por ângulos: ângulo horizontal medido neste vértice (graus decimais).
  angle?: number;
  // Distância horizontal (m) do lado que sai deste vértice. Na poligonal fechada o último lado volta ao primeiro vértice.
  distance?: number;
  // Confrontante do lado que sai deste vértice (para o memorial).
  neighbor?: string;
}>;

export type TraverseMemorialSettings = Readonly<{
  // Denominação do imóvel ("Lote 12 da Quadra B").
  property: string;
  owner: string;
  // Endereço, loteamento, bairro, município e UF.
  location: string;
  // Matrícula ou transcrição no registro de imóveis.
  registry: string;
  // Responsável técnico.
  author: string;
  // Conselho e número (CREA, CAU, CFT).
  council: string;
  // ART, RRT ou TRT.
  art: string;
  // Local e data da assinatura (a data em AAAA-MM-DD ou texto livre).
  place: string;
  date: string;
  // Texto livre antes da assinatura.
  notes: string;
  // Como as direções aparecem no texto.
  directions: "azimuth" | "bearing";
  // Casas decimais das coordenadas e das distâncias, e dos segundos dos ângulos.
  decimals: number;
  secondDecimals: number;
  areaUnit: "m2" | "ha" | "both";
}>;

export type TraverseDrawingSettings = Readonly<{
  polyline: boolean;
  vertices: boolean;
  labels: boolean;
  table: boolean;
  // Altura do texto em unidades do desenho; ausente = 25 cm.
  textHeight?: number;
  // Canto superior esquerdo do quadro; ausente = à direita da poligonal.
  tableOrigin?: Point2D;
}>;

export type CadTraverse = Readonly<{
  id: string;
  name: string;
  kind: TraverseKind;
  entry: TraverseEntry;
  angleType: TraverseAngleType;
  adjustment: TraverseAdjustment;
  // Sistema das coordenadas (datum, fuso e hemisfério).
  system: GeoReferenceSystem;
  // Coordenadas UTM (m) do primeiro vértice.
  start: Readonly<{ northing: number; easting: number }>;
  // Entrada por ângulos: azimute do primeiro lado.
  startAzimuth?: number;
  // Poligonal ligada: ponto de chegada conhecido e, quando se tem, o azimute do último lado (controle angular).
  end?: Readonly<{ northing: number; easting: number; azimuth?: number }>;
  stations: ReadonlyArray<TraverseStation>;
  // Tolerância angular (segundos por raiz de n) e linear (N de 1:N); ausentes = sem conferência.
  angularToleranceSeconds?: number;
  linearToleranceRatio?: number;
  memorial: TraverseMemorialSettings;
  drawing: TraverseDrawingSettings;
}>;

export const DEFAULT_TRAVERSE_MEMORIAL: TraverseMemorialSettings = {
  property: "",
  owner: "",
  location: "",
  registry: "",
  author: "",
  council: "",
  art: "",
  place: "",
  date: "",
  notes: "",
  directions: "azimuth",
  decimals: 2,
  secondDecimals: 0,
  areaUnit: "both"
};

export const DEFAULT_TRAVERSE_DRAWING: TraverseDrawingSettings = { polyline: true, vertices: true, labels: true, table: true };

export const TRAVERSE_KINDS: ReadonlyArray<TraverseKind> = ["closed", "connected", "open"];
export const TRAVERSE_ENTRIES: ReadonlyArray<TraverseEntry> = ["direction", "angle"];
export const TRAVERSE_ANGLE_TYPES: ReadonlyArray<TraverseAngleType> = ["right", "left", "deflectionRight", "deflectionLeft"];
export const TRAVERSE_ADJUSTMENTS: ReadonlyArray<TraverseAdjustment> = ["none", "bowditch", "transit"];

/** Nome padrão do vértice de índice `index`: P1, P2… */
export function defaultStationName(index: number): string {
  return `P${index + 1}`;
}

export function createTraverse(id: string, name: string, system: GeoReferenceSystem): CadTraverse {
  return {
    id,
    name,
    kind: "closed",
    entry: "direction",
    angleType: "right",
    adjustment: "bowditch",
    system,
    start: { northing: 0, easting: 0 },
    stations: [0, 1, 2].map((index) => ({ name: defaultStationName(index) })),
    memorial: DEFAULT_TRAVERSE_MEMORIAL,
    drawing: DEFAULT_TRAVERSE_DRAWING
  };
}

/** Quantidade de lados que a poligonal tem pelo número de vértices. */
export function traverseLegs(traverse: Pick<CadTraverse, "kind" | "stations">): number {
  return traverseLegCount(traverse.kind, traverse.stations.length);
}

// ------------------------------------------------------------------------------------------------
// Validação
// ------------------------------------------------------------------------------------------------

export type TraverseValidation = Readonly<{ errors: ReadonlyArray<string>; warnings: ReadonlyArray<string> }>;

const finite = (value: number | undefined): boolean => value === undefined || Number.isFinite(value);

/**
 * Confere a forma da definição (mensagens em português). Medidas que faltam não são erro: a poligonal pode ficar
 * guardada como rascunho; `planTraverse` diz o que falta para calcular.
 */
export function validateTraverse(traverse: CadTraverse): TraverseValidation {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (traverse.id.trim() === "") errors.push("A poligonal precisa de um identificador.");
  if (traverse.name.trim() === "") errors.push("Dê um nome à poligonal.");
  if (!TRAVERSE_KINDS.includes(traverse.kind)) errors.push("Tipo de poligonal desconhecido.");
  if (!TRAVERSE_ENTRIES.includes(traverse.entry)) errors.push("Forma de entrada desconhecida.");
  if (!TRAVERSE_ANGLE_TYPES.includes(traverse.angleType)) errors.push("Tipo de ângulo desconhecido.");
  if (!TRAVERSE_ADJUSTMENTS.includes(traverse.adjustment)) errors.push("Método de ajuste desconhecido.");
  if (!isGeodeticDatum(traverse.system.datum)) errors.push("Datum desconhecido.");
  if (!Number.isInteger(traverse.system.zone) || traverse.system.zone < 1 || traverse.system.zone > 60) errors.push("O fuso UTM vai de 1 a 60.");
  if (traverse.system.hemisphere !== "N" && traverse.system.hemisphere !== "S") errors.push("O hemisfério é N ou S.");
  if (!Number.isFinite(traverse.start.northing) || !Number.isFinite(traverse.start.easting)) errors.push("As coordenadas do primeiro vértice precisam ser números.");
  if (!finite(traverse.startAzimuth)) errors.push("O azimute inicial precisa ser um número.");

  if (traverse.end !== undefined && (!Number.isFinite(traverse.end.northing) || !Number.isFinite(traverse.end.easting) || !finite(traverse.end.azimuth))) {
    errors.push("As coordenadas do ponto de chegada precisam ser números.");
  }

  const minimum = traverse.kind === "closed" ? 3 : 2;

  if (traverse.stations.length < minimum) errors.push(traverse.kind === "closed" ? "A poligonal fechada precisa de ao menos 3 vértices." : "A poligonal precisa de ao menos 2 vértices.");

  const seen = new Set<string>();

  for (const station of traverse.stations) {
    const name = station.name.trim();

    if (name === "") {
      errors.push("Todo vértice precisa de um nome.");
    } else if (seen.has(name.toLowerCase())) {
      errors.push(`O nome de vértice "${name}" está repetido.`);
    }

    seen.add(name.toLowerCase());

    if (!finite(station.azimuth) || !finite(station.angle) || !finite(station.distance)) errors.push(`O vértice ${name} tem medida que não é número.`);
    if (station.distance !== undefined && Number.isFinite(station.distance) && station.distance <= 0) errors.push(`A distância do vértice ${name} precisa ser maior que zero.`);
  }

  if (traverse.angularToleranceSeconds !== undefined && !(traverse.angularToleranceSeconds > 0)) errors.push("A tolerância angular precisa ser maior que zero.");
  if (traverse.linearToleranceRatio !== undefined && !(traverse.linearToleranceRatio > 0)) errors.push("A tolerância linear (1:N) precisa ser maior que zero.");
  if (!Number.isInteger(traverse.memorial.decimals) || traverse.memorial.decimals < 0 || traverse.memorial.decimals > 6) errors.push("As casas decimais do memorial vão de 0 a 6.");
  if (!Number.isInteger(traverse.memorial.secondDecimals) || traverse.memorial.secondDecimals < 0 || traverse.memorial.secondDecimals > 3) errors.push("As casas decimais dos segundos vão de 0 a 3.");
  if (traverse.drawing.textHeight !== undefined && !(traverse.drawing.textHeight > 0)) errors.push("A altura do texto precisa ser maior que zero.");
  if (traverse.kind === "connected" && traverse.end === undefined) warnings.push("A poligonal ligada precisa do ponto de chegada.");

  return { errors, warnings };
}

// ------------------------------------------------------------------------------------------------
// Cálculo
// ------------------------------------------------------------------------------------------------

/** Entrada do cálculo do cad-geometry; o que falta vira NaN e o cálculo recusa com o motivo. */
export function traverseSolveInput(traverse: CadTraverse): TraverseSolveInput {
  const legs = traverseLegs(traverse);
  const number = (value: number | undefined): number => (value === undefined ? Number.NaN : value);
  const stations = traverse.stations;

  return {
    kind: traverse.kind,
    entry: traverse.entry,
    angleType: traverse.angleType,
    start: traverse.start,
    ...(traverse.startAzimuth !== undefined ? { startAzimuth: traverse.startAzimuth } : {}),
    ...(traverse.end !== undefined ? { end: traverse.end } : {}),
    stations: stations.length,
    directions: stations.slice(0, legs).map((station) => number(station.azimuth)),
    angles: stations.map((station) => number(station.angle)),
    distances: stations.slice(0, legs).map((station) => number(station.distance)),
    adjustment: traverse.adjustment,
    ...(traverse.angularToleranceSeconds !== undefined ? { angularToleranceSeconds: traverse.angularToleranceSeconds } : {}),
    ...(traverse.linearToleranceRatio !== undefined ? { linearToleranceRatio: traverse.linearToleranceRatio } : {})
  };
}

export function solveCadTraverse(traverse: CadTraverse): TraverseSolution {
  return solveTraverse(traverseSolveInput(traverse));
}

export type TraverseRow = Readonly<{
  name: string;
  northing: number;
  easting: number;
  // Lado que sai do vértice (ausente no último vértice das poligonais abertas e ligadas).
  toName?: string;
  azimuth?: number;
  distance?: number;
  neighbor?: string;
  // Ângulo interno (poligonal fechada).
  interiorAngle?: number;
}>;

/** Tabela de vértices (coordenadas ajustadas) e lados (azimute e distância saem das coordenadas ajustadas). */
export function traverseRows(traverse: CadTraverse, solution: TraverseSolution): ReadonlyArray<TraverseRow> {
  if (solution.vertices.length === 0) return [];

  return solution.vertices.map((vertex, index) => {
    const station = traverse.stations[index];
    const leg = solution.legs[index];

    return {
      name: station?.name ?? defaultStationName(index),
      northing: vertex.northing,
      easting: vertex.easting,
      ...(leg !== undefined ? { toName: traverse.stations[leg.to]?.name ?? defaultStationName(leg.to), azimuth: leg.azimuth, distance: leg.distance } : {}),
      ...(station?.neighbor !== undefined && station.neighbor.trim() !== "" && leg !== undefined ? { neighbor: station.neighbor.trim() } : {}),
      ...(solution.interiorAngles[index] !== undefined ? { interiorAngle: solution.interiorAngles[index]! } : {})
    };
  });
}

// ------------------------------------------------------------------------------------------------
// Texto
// ------------------------------------------------------------------------------------------------

/** 1234567.891 → "1.234.567,89" (separador de milhar e vírgula decimal). */
export function formatBrNumber(value: number, decimals: number): string {
  const places = Math.min(8, Math.max(0, Math.trunc(decimals)));
  const fixed = Math.abs(value).toFixed(places);
  const [integer = "0", fraction] = fixed.split(".");
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const text = fraction === undefined ? grouped : `${grouped},${fraction}`;
  const negative = value < 0 && Number(fixed) !== 0;

  return negative ? `-${text}` : text;
}

const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

/** "2026-12-29" → "29 de dezembro de 2026"; texto que não é data fica como está. */
export function formatLongDate(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());

  if (match === null) return date.trim();

  const month = Number(match[2]);
  const day = Number(match[3]);

  return month >= 1 && month <= 12 && day >= 1 && day <= 31 ? `${day} de ${MONTHS[month - 1]} de ${match[1]}` : date.trim();
}

/** Nome do datum nos textos ("SIRGAS 2000"). */
export function datumDisplayName(datum: GeodeticDatum): string {
  const label = GEODETIC_DATUMS[datum].label;

  return label.replace(/\s*\(.*\)\s*$/, "");
}

/** Meridiano central do fuso em texto: 45°00' W Gr. */
export function centralMeridianText(zone: number): string {
  const longitude = utmCentralMeridian(zone);

  return `${formatDms(Math.abs(longitude), 0)} ${longitude < 0 ? "W Gr" : "E Gr"}`;
}

function directionText(azimuth: number, settings: TraverseMemorialSettings): string {
  return settings.directions === "bearing" ? `rumo de ${formatBearing(azimuth, settings.secondDecimals)}` : `azimute de ${formatDms(azimuth, settings.secondDecimals)}`;
}

function areaText(area: number, unit: TraverseMemorialSettings["areaUnit"]): string {
  const squareMeters = `${formatBrNumber(area, 2)} m²`;
  const hectares = `${formatBrNumber(area / 10_000, 4)} ha`;

  return unit === "m2" ? squareMeters : unit === "ha" ? hectares : `${squareMeters} (${hectares})`;
}

/**
 * Memorial descritivo em texto: identificação do imóvel, área e perímetro, a descrição do perímetro lado a lado
 * (coordenadas, confrontantes, azimute ou rumo e distância), o sistema de coordenadas e o responsável técnico.
 * Segue o modelo corrente dos memoriais de lote no Brasil; cada prefeitura e cartório pede o seu: o texto deve ser
 * revisado pelo responsável técnico. Devolve "" quando a poligonal não foi calculada.
 */
export function generateTraverseMemorial(traverse: CadTraverse, solution: TraverseSolution): string {
  const rows = traverseRows(traverse, solution);

  if (rows.length === 0) return "";

  const settings = traverse.memorial;
  const decimals = settings.decimals;
  const closed = traverse.kind === "closed";
  const blocks: string[] = [];
  const identification: string[] = [];
  const add = (label: string, value: string): void => {
    if (value.trim() !== "") identification.push(`${label}: ${value.trim()}`);
  };

  blocks.push(closed ? "MEMORIAL DESCRITIVO" : "MEMORIAL DESCRITIVO DE LINHA");
  add(closed ? "Imóvel" : "Objeto", settings.property || traverse.name);
  add("Proprietário", settings.owner);
  add("Localização", settings.location);
  add("Matrícula/Transcrição", settings.registry);

  if (closed && solution.area !== null) {
    identification.push(`Área: ${areaText(solution.area, settings.areaUnit)}`);
    identification.push(`Perímetro: ${formatBrNumber(solution.perimeter ?? solution.measuredPerimeter, decimals)} m`);
  } else {
    identification.push(`Extensão: ${formatBrNumber(solution.legs.reduce((sum, leg) => sum + leg.distance, 0), decimals)} m`);
  }

  blocks.push(identification.join("\n"));

  const coordinates = (row: TraverseRow): string => `N ${formatBrNumber(row.northing, decimals)} m e E ${formatBrNumber(row.easting, decimals)} m`;
  const first = rows[0]!;
  const sentences: string[] = [];

  sentences.push(`Inicia-se a descrição ${closed ? "deste perímetro" : "desta linha"} no vértice ${first.name}, de coordenadas ${coordinates(first)}`);

  rows.forEach((row) => {
    if (row.toName === undefined || row.azimuth === undefined || row.distance === undefined) return;

    const target = rows.find((candidate) => candidate.name === row.toName)!;
    const confronting = row.neighbor === undefined ? "segue" : `segue confrontando com ${row.neighbor}`;

    sentences.push(`deste, ${confronting}, com ${directionText(row.azimuth, settings)} e distância de ${formatBrNumber(row.distance, decimals)} m, até o vértice ${target.name}, de coordenadas ${coordinates(target)}`);
  });

  const ending = closed ? "ponto inicial da descrição deste perímetro" : "fim da descrição desta linha";

  sentences[sentences.length - 1] = `${sentences[sentences.length - 1]!}, ${ending}`;
  blocks.push(`${closed ? "DESCRIÇÃO DO PERÍMETRO" : "DESCRIÇÃO DA LINHA"}\n\n${sentences.join("; ")}.`);

  const system = traverse.system;
  const datum = datumDisplayName(system.datum);

  blocks.push(
    `Todas as coordenadas aqui descritas estão referidas ao datum ${datum} e representadas no sistema de projeção UTM, fuso ${system.zone}${system.hemisphere}, com meridiano central ${centralMeridianText(system.zone)}. ` +
      "Os azimutes são de quadrícula (referidos ao Norte da projeção UTM) e as distâncias, calculadas a partir das coordenadas, estão no plano da projeção."
  );

  if (settings.notes.trim() !== "") blocks.push(settings.notes.trim());

  const place = [settings.place.trim(), formatLongDate(settings.date)].filter((part) => part !== "").join(", ");

  if (place !== "") blocks.push(`${place}.`);

  const signature = [settings.author.trim(), [settings.council.trim(), settings.art.trim()].filter((part) => part !== "").join(" — ")].filter((part) => part !== "");

  if (signature.length > 0) blocks.push(`Responsável técnico:\n${signature.join("\n")}`);

  return blocks.join("\n\n");
}

// ------------------------------------------------------------------------------------------------
// Camadas e plano de desenho
// ------------------------------------------------------------------------------------------------

export const TRAVERSE_LAYER_ID = "layer_traverse";
export const TRAVERSE_VERTICES_LAYER_ID = "layer_traverse_vertices";
export const TRAVERSE_TEXT_LAYER_ID = "layer_traverse_text";
export const TRAVERSE_TABLE_LAYER_ID = "layer_traverse_table";

type LayerSpec = Readonly<{ id: string; name: string; color: string; lineThickness?: number }>;

export const TRAVERSE_LAYERS: Readonly<Record<string, LayerSpec>> = {
  [TRAVERSE_LAYER_ID]: { id: TRAVERSE_LAYER_ID, name: "POLIGONAL", color: "#f59e0b", lineThickness: 2 },
  [TRAVERSE_VERTICES_LAYER_ID]: { id: TRAVERSE_VERTICES_LAYER_ID, name: "POLIGONAL_VERTICES", color: "#fbbf24" },
  [TRAVERSE_TEXT_LAYER_ID]: { id: TRAVERSE_TEXT_LAYER_ID, name: "POLIGONAL_TEXTO", color: "#e2e8f0" },
  [TRAVERSE_TABLE_LAYER_ID]: { id: TRAVERSE_TABLE_LAYER_ID, name: "POLIGONAL_QUADRO", color: "#e2e8f0" }
};

/** Garante as camadas da poligonal (por id ou por nome) e devolve o id usado de cada uma. */
export function ensureTraverseLayers(document: CadDocument, ids: ReadonlyArray<string>): Readonly<{ document: CadDocument; layerIds: Readonly<Record<string, string>> }> {
  const layers: CadLayer[] = [...document.layers];
  const layerIds: Record<string, string> = {};

  for (const id of ids) {
    const spec = TRAVERSE_LAYERS[id];

    if (spec === undefined) continue;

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

export type TraversePlan = Readonly<{
  solution: TraverseSolution;
  rows: ReadonlyArray<TraverseRow>;
  memorial: string;
  // Entidades do desenho (vazio quando não dá para posicionar ou o cálculo falhou).
  entities: ReadonlyArray<CadEntity>;
  usedLayers: ReadonlyArray<string>;
  // Georreferência a criar junto, quando o desenho não tem e foi pedido (primeiro vértice na origem).
  createdGeoReference: GeoReference | null;
  warnings: ReadonlyArray<string>;
}>;

export type TraversePlanOptions = Readonly<{
  idPrefix?: string;
  // Sem georreferência no desenho: cria uma com o primeiro vértice na origem (padrão: sim).
  createGeoReference?: boolean;
}>;

/** Coordenada UTM da poligonal levada ao sistema da georreferência do desenho. */
function toDocumentUtm(system: GeoReferenceSystem, reference: GeoReference, northing: number, easting: number): Readonly<{ easting: number; northing: number }> {
  if (sameGeoReferenceSystem(system, systemOfGeoReference(reference))) return { easting, northing };

  const moved = transformUtm({ zone: system.zone, hemisphere: system.hemisphere, easting, northing }, system.datum, reference.datum, { zone: reference.zone, hemisphere: reference.hemisphere });

  return { easting: moved.easting, northing: moved.northing };
}

const fixedText = (value: number, decimals: number): string => formatBrNumber(value, decimals);

/** Calcula a poligonal e monta o desenho e o memorial, sem alterar o documento. */
export function planTraverse(document: CadDocument, traverse: CadTraverse, options: TraversePlanOptions = {}): TraversePlan {
  const validation = validateTraverse(traverse);
  const empty: TraversePlan = { solution: solveTraverse({ ...traverseSolveInput(traverse), stations: 0 }), rows: [], memorial: "", entities: [], usedLayers: [], createdGeoReference: null, warnings: [] };

  if (validation.errors.length > 0) return { ...empty, warnings: [...validation.errors] };

  const solution = solveCadTraverse(traverse);
  const warnings: string[] = [...validation.warnings, ...solution.warnings];

  if (solution.vertices.length === 0) return { ...empty, solution, warnings };

  const rows = traverseRows(traverse, solution);
  const memorial = generateTraverseMemorial(traverse, solution);
  const wantsDrawing = traverse.drawing.polyline || traverse.drawing.vertices || traverse.drawing.labels || traverse.drawing.table;

  if (!wantsDrawing) return { solution, rows, memorial, entities: [], usedLayers: [], createdGeoReference: null, warnings };

  let reference = document.georeference;
  let createdGeoReference: GeoReference | null = null;

  if (reference === undefined) {
    if (options.createGeoReference === false) {
      return { solution, rows, memorial, entities: [], usedLayers: [], createdGeoReference: null, warnings: [...warnings, "O desenho não está georreferenciado: não há como posicionar a poligonal. Georreferencie o desenho ou deixe o sistema criar a georreferência."] };
    }

    createdGeoReference = { ...traverse.system, originEasting: traverse.start.easting, originNorthing: traverse.start.northing };
    reference = createdGeoReference;
    warnings.push("O desenho não tinha georreferência: o primeiro vértice ficará na origem (0,0) do desenho, com as coordenadas UTM da poligonal.");
  }

  const positioned: CadDocument = { ...document, georeference: reference };
  const points: Point2D[] = [];

  for (const vertex of solution.vertices) {
    const utm = toDocumentUtm(traverse.system, reference, vertex.northing, vertex.easting);
    const point = utmToModel(positioned, utm.easting, utm.northing);

    if (point === null) return { solution, rows, memorial, entities: [], usedLayers: [], createdGeoReference: null, warnings };

    points.push(point);
  }

  if (!sameGeoReferenceSystem(traverse.system, systemOfGeoReference(reference))) {
    warnings.push(`A poligonal está em ${datumDisplayName(traverse.system.datum)} fuso ${traverse.system.zone}${traverse.system.hemisphere}; o desenho foi posicionado no sistema da georreferência (${datumDisplayName(reference.datum)} fuso ${reference.zone}${reference.hemisphere}).`);
  }

  const prefix = options.idPrefix ?? traverse.id;
  const entities: CadEntity[] = [];
  const used = new Set<string>();
  let counter = 0;
  const nextId = (kind: string): string => `${prefix}:${kind}${++counter}`;
  const closed = traverse.kind === "closed";
  const textHeight = traverse.drawing.textHeight ?? convertUnit(25, "cm", document.units);
  const decimals = traverse.memorial.decimals;

  if (traverse.drawing.polyline && points.length >= 2) {
    entities.push({ id: nextId("l"), type: "polyline", layerId: TRAVERSE_LAYER_ID, points, closed });
    used.add(TRAVERSE_LAYER_ID);
  }

  if (traverse.drawing.vertices) {
    points.forEach((position, index) => {
      const point: PointEntity = { id: nextId("v"), type: "point", layerId: TRAVERSE_VERTICES_LAYER_ID, position, name: rows[index]!.name, marker: "cross", label: "name", labelHeight: textHeight };

      entities.push(point);
      used.add(TRAVERSE_VERTICES_LAYER_ID);
    });
  }

  if (traverse.drawing.labels) {
    const centroid = { x: points.reduce((sum, point) => sum + point.x, 0) / points.length, y: points.reduce((sum, point) => sum + point.y, 0) / points.length };

    solution.legs.forEach((leg) => {
      const from = points[leg.from]!;
      const to = points[leg.to]!;
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const length = Math.hypot(dx, dy);

      if (length < 1e-9) return;

      const middle = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
      // Normal para fora do polígono (para o lado oposto ao centro); nas linhas abertas, a da esquerda do caminhamento.
      let normal = { x: -dy / length, y: dx / length };

      if (closed && normal.x * (middle.x - centroid.x) + normal.y * (middle.y - centroid.y) < 0) normal = { x: -normal.x, y: -normal.y };

      let angle = Math.atan2(dy, dx);

      // O texto fica sempre legível, da esquerda para a direita.
      if (angle > Math.PI / 2 + 1e-9) angle -= Math.PI;
      else if (angle < -Math.PI / 2 + 1e-9) angle += Math.PI;

      const offset = textHeight * 0.9;
      const direction = traverse.memorial.directions === "bearing" ? formatBearing(leg.azimuth, traverse.memorial.secondDecimals, true, ",") : formatDms(leg.azimuth, traverse.memorial.secondDecimals);
      const label: TextEntity = {
        id: nextId("t"),
        type: "text",
        layerId: TRAVERSE_TEXT_LAYER_ID,
        position: { x: middle.x + normal.x * offset, y: middle.y + normal.y * offset },
        content: `${direction}\n${fixedText(leg.distance, decimals)} m`,
        height: textHeight * 0.7,
        rotation: angle,
        horizontalAlign: "center",
        verticalAlign: "middle"
      };

      entities.push(label);
      used.add(TRAVERSE_TEXT_LAYER_ID);
    });
  }

  if (traverse.drawing.table) {
    const xs = points.map((point) => point.x);
    const ys = points.map((point) => point.y);
    const origin = traverse.drawing.tableOrigin ?? { x: Math.max(...xs) + textHeight * 8, y: Math.min(...ys) };
    const table: CoordinateTableEntity = {
      id: nextId("q"),
      type: "annotation",
      kind: "table",
      layerId: TRAVERSE_TABLE_LAYER_ID,
      position: origin,
      textHeight,
      title: `Quadro de coordenadas — ${traverse.name}`,
      columns: ["point", "easting", "northing", "distance", "azimuth"],
      rows: rows.map((row) => ({ label: row.name, easting: row.easting, northing: row.northing })),
      georeferenced: true,
      decimals,
      closed
    };

    entities.push(table);
    used.add(TRAVERSE_TABLE_LAYER_ID);
  }

  return { solution, rows, memorial, entities, usedLayers: [...used], createdGeoReference, warnings };
}

// ------------------------------------------------------------------------------------------------
// A partir do desenho
// ------------------------------------------------------------------------------------------------

/**
 * Poligonal a partir dos vértices de um contorno do desenho (polilinha ou retângulo): coordenadas UTM, azimute e distância
 * de cada lado. Devolve null sem georreferência ou com menos de 2 vértices (3 na fechada).
 */
export function traverseFromOutline(document: CadDocument, outline: ReadonlyArray<Point2D>, closed: boolean, id: string, name: string): CadTraverse | null {
  const reference = document.georeference;
  // Vértice repetido no fim (contorno que já volta ao início) não vale: o último lado é o fechamento.
  const points = [...outline];

  if (closed && points.length > 1 && Math.hypot(points[0]!.x - points[points.length - 1]!.x, points[0]!.y - points[points.length - 1]!.y) < 1e-9) points.pop();
  if (reference === undefined || points.length < (closed ? 3 : 2)) return null;

  const utm = points.map((point) => modelToUtm(document, point));

  if (utm.some((coordinate) => coordinate === null)) return null;

  const coordinates = utm as Array<{ easting: number; northing: number }>;
  const legs = closed ? coordinates.length : coordinates.length - 1;
  const stations: TraverseStation[] = coordinates.map((coordinate, index) => {
    if (index >= legs) return { name: defaultStationName(index) };

    const next = coordinates[(index + 1) % coordinates.length]!;
    const east = next.easting - coordinate.easting;
    const north = next.northing - coordinate.northing;

    return { name: defaultStationName(index), azimuth: normalizeAzimuth((Math.atan2(east, north) * 180) / Math.PI), distance: Math.hypot(east, north) };
  });

  if (stations.some((station, index) => index < legs && !(station.distance !== undefined && station.distance > 0))) return null;

  return {
    ...createTraverse(id, name, systemOfGeoReference(reference)),
    kind: closed ? "closed" : "open",
    adjustment: "none",
    start: { northing: coordinates[0]!.northing, easting: coordinates[0]!.easting },
    stations
  };
}

/** Vértices (plano do desenho) da polilinha ou do retângulo, e se fecham. */
export function traverseOutlineOf(entity: CadEntity): Readonly<{ points: ReadonlyArray<Point2D>; closed: boolean }> | null {
  if (entity.type === "polyline" && entity.points.length >= 2) return { points: entity.points, closed: entity.closed };

  if (entity.type === "rectangle") return { points: getRectangleCorners(entity), closed: true };

  return null;
}

// ------------------------------------------------------------------------------------------------
// Comandos
// ------------------------------------------------------------------------------------------------

const withTraverses = (document: CadDocument, traverses: ReadonlyArray<CadTraverse> | undefined): CadDocument => {
  const { traverses: _traverses, ...rest } = document;

  return traverses === undefined || traverses.length === 0 ? rest : { ...rest, traverses };
};

const withoutOwned = (entities: ReadonlyArray<CadEntity>, traverseId: string): ReadonlyArray<CadEntity> => {
  const prefix = `${traverseId}:`;

  return entities.filter((entity) => !entity.id.startsWith(prefix));
};

type TraverseSnapshot = Pick<CadDocument, "layers" | "entities" | "traverses" | "georeference">;

const snapshotOf = (document: CadDocument): TraverseSnapshot => ({
  layers: document.layers,
  entities: document.entities,
  ...(document.traverses !== undefined ? { traverses: document.traverses } : {}),
  ...(document.georeference !== undefined ? { georeference: document.georeference } : {})
});

function restoreSnapshot(document: CadDocument, snapshot: TraverseSnapshot): CadDocument {
  const { georeference: _georeference, ...rest } = document;

  return withTraverses({ ...rest, layers: snapshot.layers, entities: snapshot.entities, ...(snapshot.georeference !== undefined ? { georeference: snapshot.georeference } : {}) }, snapshot.traverses);
}

/**
 * Grava a definição da poligonal e, quando vier o plano, redesenha (polilinha, vértices, rótulos dos lados e quadro de
 * coordenadas) e cria a georreferência se o plano a pede: um único desfazer. Sem plano, só a definição muda.
 */
export class SaveTraverseCommand implements CadCommand {
  readonly type = "SaveTraverseCommand";
  readonly description = "Saves a survey traverse and its drawings.";
  private snapshot: TraverseSnapshot | null = null;

  constructor(readonly traverse: CadTraverse, readonly plan: TraversePlan | null = null) {}

  get id(): string {
    return `cmd_save_traverse_${this.traverse.id}`;
  }

  execute(document: CadDocument): CadDocument {
    this.snapshot = snapshotOf(document);

    const current = document.traverses ?? [];
    const traverses = current.some((item) => item.id === this.traverse.id) ? current.map((item) => (item.id === this.traverse.id ? this.traverse : item)) : [...current, this.traverse];

    if (this.plan === null) return withTraverses(document, traverses);

    const { document: prepared, layerIds } = ensureTraverseLayers(document, this.plan.usedLayers);
    const added = this.plan.entities.map((entity) => ({ ...entity, layerId: layerIds[entity.layerId] ?? entity.layerId }));
    const georeferenced = this.plan.createdGeoReference !== null && prepared.georeference === undefined ? { ...prepared, georeference: this.plan.createdGeoReference } : prepared;

    return withTraverses({ ...georeferenced, entities: [...withoutOwned(georeferenced.entities, this.traverse.id), ...added] }, traverses);
  }

  undo(document: CadDocument): CadDocument {
    return this.snapshot === null ? document : restoreSnapshot(document, this.snapshot);
  }
}

/** Apaga a poligonal e o que foi desenhado por ela (a georreferência criada junto fica). */
export class RemoveTraverseCommand implements CadCommand {
  readonly type = "RemoveTraverseCommand";
  readonly description = "Removes a survey traverse and its drawings.";
  private snapshot: TraverseSnapshot | null = null;

  constructor(readonly traverseId: string) {}

  get id(): string {
    return `cmd_remove_traverse_${this.traverseId}`;
  }

  execute(document: CadDocument): CadDocument {
    this.snapshot = snapshotOf(document);

    return withTraverses({ ...document, entities: withoutOwned(document.entities, this.traverseId) }, (document.traverses ?? []).filter((item) => item.id !== this.traverseId));
  }

  undo(document: CadDocument): CadDocument {
    return this.snapshot === null ? document : restoreSnapshot(document, this.snapshot);
  }
}

/** Contorno reconhecido pelos vértices: a poligonal cujo desenho tem o mesmo prefixo de id que a entidade. */
export function findTraverseByEntityId(traverses: ReadonlyArray<CadTraverse>, entityId: string): CadTraverse | undefined {
  return traverses.find((traverse) => entityId.startsWith(`${traverse.id}:`));
}

