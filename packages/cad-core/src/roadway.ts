import {
  alignmentJointDistances,
  alignmentLength,
  alignmentPointAt,
  arcSweepAngle,
  cachedFlattenBezierChain,
  chainAlignmentPieces,
  convertUnit,
  createProfileSampler,
  DEFAULT_EARTHWORK,
  designCrossSection,
  earthworkVolumes,
  flattenAlignment,
  gradeElevationAt,
  profileElevationAt,
  sectionAreas,
  sectionElevationAt,
  validateGradeLine,
  validateEarthworkSettings,
  validateSectionTemplate,
  type AlignmentSegment,
  type DesignSection,
  type EarthworkResult,
  type EarthworkSection,
  type EarthworkSettings,
  type GradePoint,
  type Point2D,
  type ProfileRuns,
  type SectionPoint,
  type SectionTemplate
} from "@cad-web/cad-geometry";
import type { CadDocument, CadEntity } from "./index";
import { analyzeTerrain, collectTerrainSource, type TerrainReport } from "./survey";

/**
 * Alinhamentos (eixos de projeto): estaqueamento, perfil longitudinal e seções transversais sobre a
 * superfície do levantamento. O alinhamento fica salvo no desenho; o perfil e as seções são calculados a
 * partir dele sempre que pedidos. Estacas, cotas, larguras e áreas em metros; a geometria do eixo e dos
 * desenhos segue a unidade do desenho.
 */

export type StationFormat = "stake" | "km";

export type AlignmentSurfaceSettings = Readonly<{
  // Unidades do desenho; ângulo em graus.
  maxEdgeLength?: number;
  minAngleDegrees?: number;
  boundary?: ReadonlyArray<Point2D>;
}>;

export type AlignmentSectionSettings = Readonly<{
  // Faixa levantada para cada lado do eixo (m).
  leftSwath: number;
  rightSwath: number;
  // Seções também nas emendas entre retas e curvas.
  atJoints: boolean;
  extraStations: ReadonlyArray<number>;
}>;

export type AlignmentDrawingSettings = Readonly<{
  // Escala horizontal do perfil (denominador) e exagero vertical.
  profileScale: number;
  verticalExaggeration: number;
  sectionScale: number;
  sectionColumns: number;
  // Canto inferior esquerdo do perfil e das seções no desenho (definidos na primeira geração).
  profileOrigin?: Point2D;
  profileDatum?: number;
  sectionsOrigin?: Point2D;
  // Canto superior esquerdo do quadro de volumes e do diagrama de massas.
  volumesOrigin?: Point2D;
}>;

export type CadAlignment = Readonly<{
  id: string;
  name: string;
  segments: ReadonlyArray<AlignmentSegment>;
  // Entidades que deram origem ao eixo, para atualizar o traçado depois.
  sourceEntityIds: ReadonlyArray<string>;
  startStation: number;
  stationInterval: number;
  stationFormat: StationFormat;
  surface: AlignmentSurfaceSettings;
  grade: ReadonlyArray<GradePoint>;
  template: SectionTemplate;
  sections: AlignmentSectionSettings;
  drawing: AlignmentDrawingSettings;
  // Método e fatores dos volumes; ausente nos alinhamentos antigos (vale DEFAULT_EARTHWORK).
  earthwork?: EarthworkSettings;
}>;

export const DEFAULT_SECTION_TEMPLATE: SectionTemplate = { leftWidth: 5, rightWidth: 5, crossSlope: 2, cutSlope: 1, fillSlope: 1.5, benchHeight: 0, benchWidth: 0 };

export function createAlignment(id: string, name: string, segments: ReadonlyArray<AlignmentSegment>, sourceEntityIds: ReadonlyArray<string>): CadAlignment {
  return {
    id,
    name,
    segments,
    sourceEntityIds,
    startStation: 0,
    stationInterval: 20,
    stationFormat: "stake",
    surface: {},
    grade: [],
    template: DEFAULT_SECTION_TEMPLATE,
    sections: { leftSwath: 30, rightSwath: 30, atJoints: true, extraStations: [] },
    drawing: { profileScale: 1000, verticalExaggeration: 10, sectionScale: 200, sectionColumns: 3 }
  };
}

const unitsPerMeter = (document: CadDocument): number => convertUnit(1, "m", document.units);

// ------------------------------------------------------------------------------------------------
// Traçado a partir das entidades
// ------------------------------------------------------------------------------------------------

/** Trechos de uma entidade, na ordem em que ela é percorrida; null quando ela não serve de eixo. */
export function alignmentPieceFromEntity(entity: CadEntity): AlignmentSegment[] | null {
  const lines = (points: ReadonlyArray<Point2D>): AlignmentSegment[] =>
    points.slice(1).flatMap((end, index) => {
      const start = points[index]!;

      return Math.hypot(end.x - start.x, end.y - start.y) > 1e-9 ? [{ type: "line" as const, start, end }] : [];
    });

  switch (entity.type) {
    case "line":
      return lines([entity.start, entity.end]);
    case "polyline":
      return lines(entity.closed && entity.points.length > 2 ? [...entity.points, entity.points[0]!] : entity.points);
    case "spline":
      return lines(cachedFlattenBezierChain(entity.controlPoints));
    case "arc":
      return arcSweepAngle(entity.startAngle, entity.endAngle, entity.clockwise) > 1e-9
        ? [{ type: "arc", center: entity.center, radius: entity.radius, startAngle: entity.startAngle, endAngle: entity.endAngle, clockwise: entity.clockwise }]
        : null;
    default:
      return null;
  }
}

export type AlignmentPath = Readonly<{ segments: AlignmentSegment[]; sourceEntityIds: string[] }> | Readonly<{ error: string }>;

/** Monta o eixo com as entidades escolhidas (a primeira define o sentido). */
export function alignmentPathFromEntities(document: CadDocument, ids: ReadonlyArray<string>): AlignmentPath {
  const byId = new Map(document.entities.map((entity) => [entity.id, entity]));
  const pieces: AlignmentSegment[][] = [];
  const used: string[] = [];

  for (const id of ids) {
    const entity = byId.get(id);

    if (entity === undefined) continue;

    const piece = alignmentPieceFromEntity(entity);

    if (piece === null || piece.length === 0) {
      return { error: "O eixo aceita apenas linhas, arcos, polilinhas e splines." };
    }

    pieces.push(piece);
    used.push(id);
  }

  if (pieces.length === 0) return { error: "Selecione as linhas, arcos ou polilinhas do eixo." };

  // Tolerância de 1 mm para emendar os trechos.
  const segments = chainAlignmentPieces(pieces, convertUnit(1, "mm", document.units));

  return segments === null ? { error: "Os trechos selecionados não formam um eixo contínuo." } : { segments, sourceEntityIds: used };
}

// ------------------------------------------------------------------------------------------------
// Estacas
// ------------------------------------------------------------------------------------------------

/** Comprimento do eixo em metros. */
export function alignmentLengthMeters(document: CadDocument, alignment: CadAlignment): number {
  return alignmentLength(alignment.segments) / unitsPerMeter(document);
}

/** "12+7,50" (estacas do intervalo dado) ou "1+247,50" (quilômetro + metros). */
export function formatStation(station: number, format: StationFormat, interval: number): string {
  const base = format === "stake" ? interval : 1000;
  const sign = station < 0 ? "-" : "";
  const total = Math.round(Math.abs(station) * 100) / 100;
  let whole = Math.floor(total / base + 1e-9);
  let rest = total - whole * base;

  if (rest < 0.005) rest = 0;
  if (base - rest < 0.005) {
    whole++;
    rest = 0;
  }

  const [integer, decimals] = rest.toFixed(2).split(".") as [string, string];
  const width = format === "km" ? 3 : 1;

  return `${sign}${whole}+${integer.padStart(width, "0")},${decimals}`;
}

/** Estacas das seções e do quadro: início, múltiplos do intervalo, emendas, extras e fim. */
export function alignmentStations(document: CadDocument, alignment: CadAlignment): number[] {
  const start = alignment.startStation;
  const end = start + alignmentLengthMeters(document, alignment);
  const interval = alignment.stationInterval;
  const stations = [start, end];

  if (interval > 0 && (end - start) / interval <= 5000) {
    for (let n = Math.ceil(start / interval - 1e-9); n * interval < end; n++) stations.push(n * interval);
  }

  if (alignment.sections.atJoints) {
    const perMeter = unitsPerMeter(document);
    for (const distance of alignmentJointDistances(alignment.segments)) stations.push(start + distance / perMeter);
  }

  for (const extra of alignment.sections.extraStations) {
    if (extra >= start && extra <= end) stations.push(extra);
  }

  return stations.sort((a, b) => a - b).filter((station, index, all) => index === 0 || station - all[index - 1]! > 0.01);
}

// ------------------------------------------------------------------------------------------------
// Análise: perfil, estacas e seções
// ------------------------------------------------------------------------------------------------

export type StationRow = Readonly<{
  station: number;
  ground: number | null;
  design: number | null;
  // Terreno − projeto: positivo = corte, negativo = aterro.
  difference: number | null;
}>;

export type CrossSectionResult = Readonly<{
  station: number;
  terrain: ReadonlyArray<SectionPoint>;
  ground: number | null;
  designElevation: number | null;
  design: DesignSection | null;
  cutArea: number;
  fillArea: number;
}>;

export type AlignmentAnalysis = Readonly<{
  length: number;
  startStation: number;
  endStation: number;
  // Terreno ao longo do eixo, com `distance` = estaca em metros.
  profile: ProfileRuns;
  rows: ReadonlyArray<StationRow>;
  sections: ReadonlyArray<CrossSectionResult>;
  // Volumes entre as seções; null quando as seções não foram calculadas.
  earthwork: EarthworkResult | null;
  terrain: TerrainReport;
  warnings: ReadonlyArray<string>;
}>;

export type AnalysisOptions = Readonly<{ sections?: boolean }>;

export function analyzeAlignment(document: CadDocument, alignment: CadAlignment, options: AnalysisOptions = {}): AlignmentAnalysis {
  const perMeter = unitsPerMeter(document);
  const length = alignmentLength(alignment.segments) / perMeter;
  const start = alignment.startStation;
  const end = start + length;
  const warnings: string[] = [];
  const source = collectTerrainSource(document);
  const { surface, report } = analyzeTerrain(source, alignment.surface);
  const sampler = createProfileSampler(surface);

  if (surface.triangleIds.length === 0) warnings.push("Não há superfície: importe pontos com cota (ou revise os filtros).");
  warnings.push(...report.warnings);

  const flat = flattenAlignment(alignment.segments, 0.01 * perMeter);
  const profile = sampler.along(flat.points, flat.distances).map((run) => run.map((sample) => ({ distance: start + sample.distance / perMeter, z: sample.z })));

  const gradeError = validateGradeLine(alignment.grade);
  const grade = gradeError === null ? alignment.grade : [];
  if (gradeError !== null) warnings.push(gradeError);

  const templateError = validateSectionTemplate(alignment.template);
  if (templateError !== null) warnings.push(templateError);

  const stations = alignmentStations(document, alignment);
  const rows: StationRow[] = stations.map((station) => {
    const ground = profileElevationAt(profile, station);
    const design = gradeElevationAt(grade, station);

    return { station, ground, design, difference: ground !== null && design !== null ? ground - design : null };
  });

  if (profile.length === 0 && surface.triangleIds.length > 0) warnings.push("O eixo não passa sobre a superfície.");
  else if (rows.some((row) => row.ground === null)) warnings.push("Há estacas fora da superfície levantada (sem cota de terreno).");

  if (grade.length >= 2 && (grade[0]!.station > start + 0.01 || grade[grade.length - 1]!.station < end - 0.01)) {
    warnings.push("O greide não cobre o eixo inteiro.");
  }

  const { leftSwath, rightSwath } = alignment.sections;
  const width = leftSwath + rightSwath;

  const sectionAt = (station: number, ground: number | null, designElevation: number | null): CrossSectionResult => {
    const position = alignmentPointAt(alignment.segments, (station - start) * perMeter);
    const at = (offset: number): Point2D => ({ x: position.point.x - position.left.x * offset * perMeter, y: position.point.y - position.left.y * offset * perMeter });
    const runs = sampler.along([at(-leftSwath), at(rightSwath)], [0, width]);
    // Trecho que contém o eixo; sem ele, o mais comprido.
    const run =
      runs.find((candidate) => candidate[0]!.distance <= leftSwath + 1e-6 && candidate[candidate.length - 1]!.distance >= leftSwath - 1e-6) ??
      [...runs].sort((a, b) => b[b.length - 1]!.distance - b[0]!.distance - (a[a.length - 1]!.distance - a[0]!.distance))[0] ??
      [];
    const terrain = run.map((sample) => ({ offset: sample.distance - leftSwath, z: sample.z }));
    const design =
      designElevation !== null && templateError === null && sectionElevationAt(terrain, 0) !== null
        ? designCrossSection(terrain, designElevation, alignment.template)
        : null;
    const areas = design === null ? { cut: 0, fill: 0 } : sectionAreas(terrain, design.points);

    return { station, terrain, ground, designElevation, design, cutArea: areas.cut, fillArea: areas.fill };
  };

  const sections: CrossSectionResult[] = [];
  let earthwork: EarthworkResult | null = null;

  if (options.sections !== false) {
    const isOpen = (section: CrossSectionResult): boolean => section.design !== null && (section.design.leftKind === "open" || section.design.rightKind === "open");

    for (const row of rows) sections.push(sectionAt(row.station, row.ground, row.design));

    const open = sections.filter(isOpen).length;
    if (open > 0) warnings.push(`Em ${open} seção(ões) o talude não alcança o terreno: aumente a faixa levantada.`);

    const chosen = alignment.earthwork ?? DEFAULT_EARTHWORK;
    const settingsError = validateEarthworkSettings(chosen);
    if (settingsError !== null) warnings.push(settingsError);
    const settings = settingsError === null ? chosen : DEFAULT_EARTHWORK;
    const areasOf = (section: CrossSectionResult): EarthworkSection["areas"] => (section.design === null ? null : { cut: section.cutArea, fill: section.fillArea });

    earthwork = earthworkVolumes(
      sections.map((section, index) => {
        const previous = sections[index - 1];

        if (settings.method !== "prismoidal" || previous === undefined || previous.design === null || section.design === null) {
          return { station: section.station, areas: areasOf(section) };
        }

        const station = (previous.station + section.station) / 2;
        const middle = sectionAt(station, profileElevationAt(profile, station), gradeElevationAt(grade, station));

        return { station: section.station, areas: areasOf(section), middle: areasOf(middle) };
      }),
      settings
    );

    // Sem nenhuma seção com projeto não há volume a explicar: o greide ou o terreno já foram avisados.
    if (earthwork.missingLength > 0.01 && sections.some((section) => section.design !== null)) {
      warnings.push(`${earthwork.missingLength.toFixed(2).replace(".", ",")} m do eixo ficaram sem volume (seções sem terreno ou sem greide).`);
    }
    if (earthwork.fallbacks > 0) warnings.push(`Em ${earthwork.fallbacks} trecho(s) não há seção do meio: o volume saiu pela média das áreas.`);
  }

  return { length, startStation: start, endStation: end, profile, rows, sections, earthwork, terrain: report, warnings: [...new Set(warnings)] };
}

/** Greide que acompanha o terreno, com um PIV a cada `spacing` metros (ponto de partida para editar). */
export function suggestGradeLine(analysis: AlignmentAnalysis, spacing: number, curveLength: number): GradePoint[] {
  const stations: number[] = [];
  const step = spacing > 0 ? spacing : analysis.length;

  for (let station = analysis.startStation; station < analysis.endStation - step / 2; station += step) stations.push(station);
  stations.push(analysis.endStation);

  const round = (value: number): number => Math.round(value * 100) / 100;
  const points: GradePoint[] = [];

  for (const station of stations) {
    const ground = profileElevationAt(analysis.profile, station);

    if (ground !== null) points.push({ station, elevation: round(ground), curveLength: 0 });
  }

  return points.map((point, index) => {
    if (index === 0 || index === points.length - 1) return point;

    const room = Math.min(point.station - points[index - 1]!.station, points[index + 1]!.station - point.station);

    return { ...point, curveLength: round(Math.max(0, Math.min(curveLength, room))) };
  });
}
