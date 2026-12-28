import {
  alignmentCurvatureAt,
  alignmentCurves,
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
  materialBoundariesAt,
  profileElevationAt,
  sectionAreaDetails,
  sectionElevationAt,
  sectionMaterialCuts,
  setAlignmentCurve,
  stationSection,
  mergeSuperelevationRamps,
  mergeWidening,
  superelevationRamp,
  wideningRamp,
  validateSuperelevation,
  validateWidening,
  validateGradeLine,
  validateEarthworkSettings,
  validateSectionTemplate,
  type AlignmentSegment,
  type AreaMoment,
  type AlignmentCurve,
  type CurveSpec,
  type DesignSection,
  type StationSection,
  type SuperelevationPivot,
  type SuperelevationSettings,
  type WideningPoint,
  type SideKind,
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
import { NO_PROGRESS, type ProgressReporter } from "./progress";
import { analyzeTerrain, collectTerrainSource, type TerrainLayers, type TerrainReport } from "./survey";

/**
 * Alinhamentos (eixos de projeto): estaqueamento, perfil longitudinal e seções transversais sobre a
 * superfície do levantamento. O alinhamento fica salvo no desenho; o perfil e as seções são calculados a
 * partir dele sempre que pedidos. Estacas, cotas, larguras e áreas em metros; a geometria do eixo e dos
 * desenhos segue a unidade do desenho.
 */

export type StationFormat = "stake" | "km";

export type AlignmentSurfaceSettings = TerrainLayers & Readonly<{
  // Unidades do desenho; ângulo em graus.
  maxEdgeLength?: number;
  minAngleDegrees?: number;
  boundary?: ReadonlyArray<Point2D>;
  // `layerIds`: camadas dos pontos do levantamento que formam o terreno (ausente = todas, como nos alinhamentos
  // antigos). `breaklineLayerIds`: camadas cujas linhas valem como linhas de quebra (ausente = LINHAS_QUEBRA).
}>;

export type AlignmentSectionSettings = Readonly<{
  // Faixa levantada para cada lado do eixo (m).
  leftSwath: number;
  rightSwath: number;
  // Seções também nas emendas entre retas e curvas.
  atJoints: boolean;
  extraStations: ReadonlyArray<number>;
  // Faixa máxima (m, de cada lado) a que a seção é alargada sozinha quando o talude não alcança o terreno;
  // ausente = 200 m.
  maxSwath?: number;
  // Onde o levantamento termina antes do talude: `flat` prolonga o terreno na horizontal, na cota da última
  // amostra, até a faixa máxima (valor estimado, avisado); `none` deixa a seção aberta.
  terrainExtension?: "none" | "flat";
}>;

export const DEFAULT_MAX_SWATH = 200;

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
  // Superelevação e superlargura por estaca; ausentes = a seção-tipo vale em todo o eixo (alinhamentos antigos).
  superelevation?: SuperelevationSettings;
  widening?: ReadonlyArray<WideningPoint>;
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

  // Onde a superelevação e a superlargura mudam de taxa também merecem seção.
  if (alignment.sections.atJoints) {
    for (const point of [...(alignment.superelevation?.points ?? []), ...(alignment.widening ?? [])]) {
      if (point.station > start && point.station < end) stations.push(point.station);
    }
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

// Por que um lado da seção ficou sem alcançar o terreno: o levantamento termina antes (`survey`) ou a faixa
// máxima acabou (`swath`).
export type OpenReason = "survey" | "swath";

export type CrossSectionResult = Readonly<{
  station: number;
  terrain: ReadonlyArray<SectionPoint>;
  ground: number | null;
  designElevation: number | null;
  design: DesignSection | null;
  cutArea: number;
  fillArea: number;
  // Primeiros momentos das áreas (m³, em relação ao eixo), para o centroide e a correção de curvatura.
  cutMoment: number;
  fillMoment: number;
  // Corte de cada categoria de material (quando há categorias).
  materials?: ReadonlyArray<AreaMoment>;
  // Forma da plataforma na estaca (larguras com a superlargura, inclinações e cota do eixo em relação ao greide).
  platform: StationSection;
  // Faixa efetivamente levantada de cada lado (m), depois do alargamento automático.
  leftSwath: number;
  rightSwath: number;
  // Lados em que o talude não alcança o terreno.
  open?: Readonly<{ left?: OpenReason; right?: OpenReason }>;
  // Terreno prolongado além do levantamento (valor estimado).
  estimated?: boolean;
}>;

// Superelevação e superlargura numa estaca do quadro: inclinações, larguras e cotas do eixo e das bordas.
export type PlatformRow = Readonly<{
  station: number;
  leftSlope: number;
  rightSlope: number;
  leftWidening: number;
  rightWidening: number;
  leftWidth: number;
  rightWidth: number;
  axis: number | null;
  leftEdge: number | null;
  rightEdge: number | null;
}>;

export type AlignmentAnalysis = Readonly<{
  length: number;
  startStation: number;
  endStation: number;
  // Terreno ao longo do eixo, com `distance` = estaca em metros.
  profile: ProfileRuns;
  rows: ReadonlyArray<StationRow>;
  // Vazio quando o alinhamento não tem superelevação nem superlargura.
  platform: ReadonlyArray<PlatformRow>;
  sections: ReadonlyArray<CrossSectionResult>;
  // Volumes entre as seções; null quando as seções não foram calculadas.
  earthwork: EarthworkResult | null;
  terrain: TerrainReport;
  warnings: ReadonlyArray<string>;
}>;

export type AnalysisOptions = Readonly<{ sections?: boolean; progress?: ProgressReporter }>;

export function analyzeAlignment(document: CadDocument, alignment: CadAlignment, options: AnalysisOptions = {}): AlignmentAnalysis {
  const perMeter = unitsPerMeter(document);
  const length = alignmentLength(alignment.segments) / perMeter;
  const start = alignment.startStation;
  const end = start + length;
  const warnings: string[] = [];
  const progress = options.progress ?? NO_PROGRESS;

  progress("Lendo os pontos do terreno", 0.02);
  const source = collectTerrainSource(document, undefined, alignment.surface);
  progress("Triangulando o terreno", 0.08);
  const { surface, report } = analyzeTerrain(source, alignment.surface);
  const sampler = createProfileSampler(surface);
  progress("Levantando o perfil do eixo", 0.3);

  if (surface.triangleIds.length === 0) warnings.push("Não há superfície: importe pontos com cota (ou revise os filtros).");
  warnings.push(...report.warnings);

  const flat = flattenAlignment(alignment.segments, 0.01 * perMeter);
  const profile = sampler.along(flat.points, flat.distances).map((run) => run.map((sample) => ({ distance: start + sample.distance / perMeter, z: sample.z })));

  const gradeError = validateGradeLine(alignment.grade);
  const grade = gradeError === null ? alignment.grade : [];
  if (gradeError !== null) warnings.push(gradeError);

  const templateError = validateSectionTemplate(alignment.template);
  if (templateError !== null) warnings.push(templateError);

  // Tabelas com defeito não valem: o cálculo segue com a seção-tipo e o motivo é avisado.
  const superelevationError = alignment.superelevation === undefined ? null : validateSuperelevation(alignment.superelevation);
  const wideningError = alignment.widening === undefined ? null : validateWidening(alignment.widening);
  if (superelevationError !== null) warnings.push(superelevationError);
  if (wideningError !== null) warnings.push(wideningError);
  const superelevation = superelevationError === null ? alignment.superelevation : undefined;
  const widening = wideningError === null ? alignment.widening : undefined;

  const stations = alignmentStations(document, alignment);
  const rows: StationRow[] = stations.map((station) => {
    const ground = profileElevationAt(profile, station);
    const design = gradeElevationAt(grade, station);

    return { station, ground, design, difference: ground !== null && design !== null ? ground - design : null };
  });

  const platformRows: PlatformRow[] =
    superelevation !== undefined || (widening?.length ?? 0) > 0
      ? rows.map((row) => {
          const platform = stationSection(alignment.template, superelevation, widening, row.station);
          const axis = row.design === null ? null : row.design + platform.lift;

          return {
            station: row.station,
            leftSlope: platform.leftSlope,
            rightSlope: platform.rightSlope,
            leftWidening: platform.leftWidening,
            rightWidening: platform.rightWidening,
            leftWidth: platform.leftWidth,
            rightWidth: platform.rightWidth,
            axis,
            leftEdge: axis === null ? null : axis - platform.leftFall * platform.leftWidth,
            rightEdge: axis === null ? null : axis - platform.rightFall * platform.rightWidth
          };
        })
      : [];

  if (profile.length === 0 && surface.triangleIds.length > 0) warnings.push("O eixo não passa sobre a superfície.");
  else if (rows.some((row) => row.ground === null)) warnings.push("Há estacas fora da superfície levantada (sem cota de terreno).");

  if (grade.length >= 2 && (grade[0]!.station > start + 0.01 || grade[grade.length - 1]!.station < end - 0.01)) {
    warnings.push("O greide não cobre o eixo inteiro.");
  }

  const { leftSwath, rightSwath } = alignment.sections;
  const maxSwath = Math.max(alignment.sections.maxSwath ?? DEFAULT_MAX_SWATH, leftSwath, rightSwath);
  const extendFlat = alignment.sections.terrainExtension === "flat";
  const chosen = alignment.earthwork ?? DEFAULT_EARTHWORK;
  const settingsError = validateEarthworkSettings(chosen);
  const settings = settingsError === null ? chosen : DEFAULT_EARTHWORK;
  const categories = settings.materials !== undefined && settings.materials.length > 0 ? settings.materials : null;

  const sectionAt = (station: number, ground: number | null, gradeElevation: number | null): CrossSectionResult => {
    // A cota do greide é a do eixo de giro; a do eixo sobe ou desce conforme a superelevação.
    const platform = stationSection(alignment.template, superelevation, widening, station);
    const designElevation = gradeElevation === null ? null : gradeElevation + platform.lift;
    const position = alignmentPointAt(alignment.segments, (station - start) * perMeter);
    const at = (offset: number): Point2D => ({ x: position.point.x - position.left.x * offset * perMeter, y: position.point.y - position.left.y * offset * perMeter });
    const sample = (left: number, right: number): SectionPoint[] => {
      const runs = sampler.along([at(-left), at(right)], [0, left + right]);
      // Trecho que contém o eixo; sem ele, o mais comprido.
      const run =
        runs.find((candidate) => candidate[0]!.distance <= left + 1e-6 && candidate[candidate.length - 1]!.distance >= left - 1e-6) ??
        [...runs].sort((a, b) => b[b.length - 1]!.distance - b[0]!.distance - (a[a.length - 1]!.distance - a[0]!.distance))[0] ??
        [];

      return run.map((point) => ({ offset: point.distance - left, z: point.z }));
    };
    const designOf = (terrain: ReadonlyArray<SectionPoint>): DesignSection | null =>
      designElevation !== null && templateError === null && sectionElevationAt(terrain, 0) !== null ? designCrossSection(terrain, designElevation, alignment.template, platform) : null;

    let left = leftSwath;
    let right = rightSwath;
    let terrain = sample(left, right);
    let design = designOf(terrain);

    // Talude que não alcança o terreno: alarga a faixa (até o máximo) enquanto o levantamento chega à borda.
    for (let pass = 0; design !== null && pass < 12; pass++) {
      const reachedLeft = terrain.length > 0 && terrain[0]!.offset <= -left + 1e-6;
      const reachedRight = terrain.length > 0 && terrain[terrain.length - 1]!.offset >= right - 1e-6;
      const widenLeft = design.leftKind === "open" && reachedLeft && left < maxSwath - 1e-6;
      const widenRight = design.rightKind === "open" && reachedRight && right < maxSwath - 1e-6;

      if (!widenLeft && !widenRight) break;

      if (widenLeft) left = Math.min(maxSwath, left * 2);
      if (widenRight) right = Math.min(maxSwath, right * 2);

      terrain = sample(left, right);
      design = designOf(terrain);
    }

    // Lado aberto: se o terreno chega à borda da faixa, faltou faixa; senão o levantamento acabou antes.
    const reasonOf = (kind: SideKind | undefined, edge: number, swath: number): OpenReason | undefined => (kind !== "open" ? undefined : Math.abs(edge) >= swath - 1e-6 ? "swath" : "survey");
    let estimated = false;

    // O levantamento termina antes do talude: prolonga o terreno na horizontal, se o projetista pediu.
    if (extendFlat && design !== null && terrain.length > 0) {
      const first = terrain[0]!;
      const last = terrain[terrain.length - 1]!;
      const extra: SectionPoint[] = [];

      if (design.leftKind === "open" && first.offset > -maxSwath + 1e-6) extra.push({ offset: -maxSwath, z: first.z });
      if (design.rightKind === "open" && last.offset < maxSwath - 1e-6) extra.push({ offset: maxSwath, z: last.z });

      if (extra.length > 0) {
        terrain = [...extra.filter((point) => point.offset < 0), ...terrain, ...extra.filter((point) => point.offset > 0)];
        design = designOf(terrain);
        estimated = true;
      }
    }

    const details = design === null ? { cut: 0, fill: 0, cutMoment: 0, fillMoment: 0 } : sectionAreaDetails(terrain, design.points);
    const materials = design !== null && categories !== null ? sectionMaterialCuts(terrain, design.points, materialBoundariesAt(categories, station)) : undefined;
    const leftEdge = terrain.length > 0 ? terrain[0]!.offset : 0;
    const rightEdge = terrain.length > 0 ? terrain[terrain.length - 1]!.offset : 0;
    const leftReason = design === null ? undefined : reasonOf(design.leftKind, leftEdge, left);
    const rightReason = design === null ? undefined : reasonOf(design.rightKind, rightEdge, right);

    return {
      station,
      terrain,
      ground,
      designElevation,
      design,
      cutArea: details.cut,
      fillArea: details.fill,
      cutMoment: details.cutMoment,
      fillMoment: details.fillMoment,
      ...(materials !== undefined ? { materials } : {}),
      platform,
      leftSwath: left,
      rightSwath: right,
      ...(leftReason !== undefined || rightReason !== undefined ? { open: { ...(leftReason !== undefined ? { left: leftReason } : {}), ...(rightReason !== undefined ? { right: rightReason } : {}) } } : {}),
      ...(estimated ? { estimated } : {})
    };
  };

  const sections: CrossSectionResult[] = [];
  let earthwork: EarthworkResult | null = null;

  if (options.sections !== false) {
    if (settingsError !== null) warnings.push(settingsError);

    for (const [rowIndex, row] of rows.entries()) {
      // O andamento sai de poucas em poucas seções, para o relato não pesar mais que o trabalho.
      if (rowIndex % 8 === 0) progress(`Seções transversais (${rowIndex + 1} de ${rows.length})`, 0.35 + (0.55 * rowIndex) / Math.max(1, rows.length));

      sections.push(sectionAt(row.station, row.ground, row.design));
    }

    progress("Calculando os volumes", 0.92);

    const count = (predicate: (section: CrossSectionResult) => boolean): number => sections.filter(predicate).length;
    const byReason = (reason: OpenReason) => (section: CrossSectionResult): boolean => section.open?.left === reason || section.open?.right === reason;
    const widened = count((section) => section.leftSwath > leftSwath + 1e-6 || section.rightSwath > rightSwath + 1e-6);
    const openSurvey = count(byReason("survey"));
    const openSwath = count(byReason("swath"));
    const estimated = count((section) => section.estimated === true);
    const fmt = (value: number): string => String(Math.round(value * 10) / 10).replace(".", ",");

    if (widened > 0) warnings.push(`Em ${widened} seção(ões) a faixa foi alargada sozinha (até ${fmt(maxSwath)} m) para o talude alcançar o terreno.`);
    if (openSwath > 0) warnings.push(`Em ${openSwath} seção(ões) o talude não alcança o terreno nem com a faixa máxima de ${fmt(maxSwath)} m: o volume está subestimado (aumente a faixa máxima).`);
    if (openSurvey > 0) warnings.push(`Em ${openSurvey} seção(ões) o levantamento termina antes de o talude alcançar o terreno: o volume está subestimado (amplie o levantamento ou estenda o terreno).`);
    if (estimated > 0) warnings.push(`Em ${estimated} seção(ões) o terreno foi prolongado na horizontal além do levantamento: o volume ali é estimado.`);

    const areasOf = (section: CrossSectionResult): EarthworkSection["areas"] =>
      section.design === null
        ? null
        : { cut: section.cutArea, fill: section.fillArea, cutMoment: section.cutMoment, fillMoment: section.fillMoment, ...(section.materials !== undefined ? { materials: section.materials } : {}) };
    // Curvatura do eixo no meio do trecho que termina na seção; em metros.
    const curveAt = (previousStation: number, station: number): Readonly<{ radius: number; centerSide: -1 | 1 }> | null => {
      const found = alignmentCurvatureAt(alignment.segments, (((previousStation + station) / 2) - start) * perMeter);

      return found === null ? null : { radius: found.radius / perMeter, centerSide: found.centerSide };
    };

    earthwork = earthworkVolumes(
      sections.map((section, index) => {
        const previous = sections[index - 1];
        const curve = previous === undefined ? null : curveAt(previous.station, section.station);
        const base = { station: section.station, areas: areasOf(section), ...(curve !== null ? { curve } : {}) };

        if (settings.method !== "prismoidal" || previous === undefined || previous.design === null || section.design === null) return base;

        const station = (previous.station + section.station) / 2;
        const middle = sectionAt(station, profileElevationAt(profile, station), gradeElevationAt(grade, station));

        return { ...base, middle: areasOf(middle) };
      }),
      settings
    );

    // Sem nenhuma seção com projeto não há volume a explicar: o greide ou o terreno já foram avisados.
    if (earthwork.missingLength > 0.01 && sections.some((section) => section.design !== null)) {
      warnings.push(`${earthwork.missingLength.toFixed(2).replace(".", ",")} m do eixo ficaram sem volume (seções sem terreno ou sem greide).`);
    }
    if (earthwork.fallbacks > 0) warnings.push(`Em ${earthwork.fallbacks} trecho(s) não há seção do meio: o volume saiu pela média das áreas.`);
    if (earthwork.curvatureSkipped > 0) warnings.push(`Em ${earthwork.curvatureSkipped} trecho(s) em curva não foi possível aplicar a correção de curvatura.`);
    if (settings.curvature === true && sections.some((section) => section.design !== null) && !alignment.segments.some((segment) => segment.type !== "line")) {
      warnings.push("A correção de curvatura está ligada, mas o eixo não tem trechos em arco ou espiral (splines e polilinhas valem como retas).");
    }
  }

  return { length, startStation: start, endStation: end, profile, rows, platform: platformRows, sections, earthwork, terrain: report, warnings: [...new Set(warnings)] };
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
