import {
  alignmentJointDistances,
  alignmentLength,
  alignmentPointAt,
  DEFAULT_EARTHWORK,
  convertUnit,
  gradeElevationAt,
  gradeSlopes,
  sectionElevationAt,
  flattenAlignment,
  segmentLength,
  validateGradeLine,
  verticalCurves,
  type AlignmentSegment,
  type LevelReference,
  type Point2D,
  type SectionPoint,
  type TextHorizontalAlign,
  type TextVerticalAlign
} from "@cad-web/cad-geometry";
import type { CadCommand, CadDocument, CadEntity, CadLayer } from "./index";
import { NO_PROGRESS, type ProgressReporter } from "./progress";
import { entityBoundingBox } from "./spatial";
import { alignmentLengthMeters, analyzeAlignment, formatStation, type AlignmentAnalysis, type CadAlignment, type CrossSectionResult } from "./roadway";
import { collectTerrainSource } from "./survey";

/**
 * Desenhos de um alinhamento: eixo estaqueado em planta, perfil longitudinal com quadro, seções transversais e
 * quadro de volumes com o diagrama de massas.
 * São entidades comuns (editáveis, exportáveis), com ids `<alinhamento>:<grupo>:<n>` para serem refeitas.
 */

export type AlignmentDrawingGroup = "plan" | "profile" | "sections" | "volumes";
export const ALIGNMENT_DRAWING_GROUPS: ReadonlyArray<AlignmentDrawingGroup> = ["plan", "profile", "sections", "volumes"];

type RoadLayer = "axis" | "stations" | "ground" | "grade" | "frame" | "text" | "sectionGround" | "sectionDesign" | "sectionText" | "volumeFrame" | "volumeText" | "volumeMass" | "volumeHaul";

const LAYERS: Readonly<Record<RoadLayer, Readonly<{ id: string; name: string; color: string; lineThickness?: number }>>> = {
  axis: { id: "layer_road_axis", name: "ALINHAMENTO", color: "#f87171", lineThickness: 2 },
  stations: { id: "layer_road_stations", name: "ESTAQUEAMENTO", color: "#fca5a5" },
  ground: { id: "layer_profile_ground", name: "PERFIL_TERRENO", color: "#c08457", lineThickness: 2 },
  grade: { id: "layer_profile_grade", name: "PERFIL_GREIDE", color: "#ef4444", lineThickness: 2 },
  frame: { id: "layer_profile_frame", name: "PERFIL_QUADRO", color: "#64748b" },
  text: { id: "layer_profile_text", name: "PERFIL_TEXTOS", color: "#e2e8f0" },
  sectionGround: { id: "layer_section_ground", name: "SECAO_TERRENO", color: "#c08457", lineThickness: 2 },
  sectionDesign: { id: "layer_section_design", name: "SECAO_PROJETO", color: "#ef4444", lineThickness: 2 },
  sectionText: { id: "layer_section_text", name: "SECAO_TEXTOS", color: "#e2e8f0" },
  volumeFrame: { id: "layer_volume_frame", name: "VOLUME_QUADRO", color: "#64748b" },
  volumeText: { id: "layer_volume_text", name: "VOLUME_TEXTOS", color: "#e2e8f0" },
  volumeMass: { id: "layer_volume_mass", name: "VOLUME_MASSA", color: "#22d3ee", lineThickness: 2 },
  volumeHaul: { id: "layer_volume_haul", name: "VOLUME_TRANSPORTE", color: "#fbbf24" }
};

type TextOptions = Readonly<{ align?: TextHorizontalAlign; valign?: TextVerticalAlign; rotation?: number; size?: number }>;

/** Monta as entidades de um grupo com ids sequenciais. */
class Sheet {
  readonly entities: CadEntity[] = [];
  private counter = 0;

  constructor(private readonly prefix: string, private readonly layers: Readonly<Record<RoadLayer, string>>, readonly textHeight: number) {}

  private id(): string {
    return `${this.prefix}:${++this.counter}`;
  }

  line(layer: RoadLayer, start: Point2D, end: Point2D, anchor = false): void {
    this.entities.push({ id: anchor ? `${this.prefix}:anchor` : this.id(), type: "line", layerId: this.layers[layer], start, end });
  }

  polyline(layer: RoadLayer, points: ReadonlyArray<Point2D>, closed = false): void {
    if (points.length >= 2) this.entities.push({ id: this.id(), type: "polyline", layerId: this.layers[layer], points, closed });
  }

  add(layer: RoadLayer, entity: Readonly<Record<string, unknown>>): void {
    this.entities.push({ ...entity, id: this.id(), layerId: this.layers[layer] } as unknown as CadEntity);
  }

  text(layer: RoadLayer, position: Point2D, content: string, options: TextOptions = {}): void {
    this.entities.push({
      id: this.id(),
      type: "text",
      layerId: this.layers[layer],
      position,
      content,
      height: this.textHeight * (options.size ?? 1),
      horizontalAlign: options.align ?? "left",
      verticalAlign: options.valign ?? "middle",
      ...(options.rotation !== undefined && options.rotation !== 0 ? { rotation: options.rotation } : {})
    });
  }

  // Largura aproximada de um texto, para não sobrepor rótulos.
  width(content: string, size = 1): number {
    return content.length * this.textHeight * size * 0.6;
  }
}

const number = (value: number, decimals = 2): string => {
  const text = value.toFixed(decimals);

  return (Number(text) === 0 ? (0).toFixed(decimals) : text).replace(".", ",");
};

/** Altura do texto (2,5 mm de papel) na unidade do desenho. */
const textHeightFor = (document: CadDocument, scale: number): number => convertUnit(2.5 * scale, "mm", document.units);

// ------------------------------------------------------------------------------------------------
// Planta
// ------------------------------------------------------------------------------------------------

/** Nome do ponto notável na emenda entre dois trechos: TS/SC/CS/ST nas espirais, PC/PT nos arcos e PI nas retas. */
function jointName(before: AlignmentSegment["type"], after: AlignmentSegment["type"]): string {
  if (before === "line") return after === "spiral" ? "TS" : after === "arc" ? "PC" : "PI";
  if (before === "spiral") return after === "line" ? "ST" : after === "arc" ? "SC" : "SS";

  return after === "line" ? "PT" : after === "spiral" ? "CS" : "PCC";
}

function drawPlan(sheet: Sheet, document: CadDocument, alignment: CadAlignment, analysis: AlignmentAnalysis): void {
  const perMeter = convertUnit(1, "m", document.units);
  const h = sheet.textHeight;

  for (const segment of alignment.segments) {
    if (segment.type === "line") {
      sheet.line("axis", segment.start, segment.end);
    } else if (segment.type === "arc") {
      const { center, radius, startAngle, endAngle, clockwise } = segment;
      sheet.add("axis", { type: "arc", center, radius, startAngle, endAngle, clockwise });
    } else {
      // A espiral vira polilinha (flecha de 1 cm no terreno).
      sheet.polyline("axis", flattenAlignment([segment], 0.01 * convertUnit(1, "m", document.units)).points);
    }
  }

  // Texto perpendicular ao eixo, sempre legível.
  const label = (point: Point2D, direction: Point2D, content: string): void => {
    let rotation = Math.atan2(direction.y, direction.x);
    let align: TextHorizontalAlign = "left";

    if (Math.cos(rotation) < -1e-9) {
      rotation += rotation > 0 ? -Math.PI : Math.PI;
      align = "right";
    }

    sheet.text("stations", point, content, { rotation, align });
  };

  let previous = -Infinity;

  for (const row of analysis.rows) {
    const distance = (row.station - analysis.startStation) * perMeter;
    const { point, left } = alignmentPointAt(alignment.segments, distance);
    const at = (offset: number): Point2D => ({ x: point.x + left.x * offset, y: point.y + left.y * offset });
    sheet.line("stations", at(-h), at(h));

    if (distance - previous >= 1.3 * h) {
      label(at(1.5 * h), left, formatStation(row.station, alignment.stationFormat, alignment.stationInterval));
      previous = distance;
    }
  }

  // Pontos notáveis: PC e PT nas concordâncias, PI entre retas.
  alignmentJointDistances(alignment.segments).forEach((distance, index) => {
    const before = alignment.segments[index]!;
    const after = alignment.segments[index + 1]!;
    const name = jointName(before.type, after.type);
    const { point, left } = alignmentPointAt(alignment.segments, distance);
    const right = { x: -left.x, y: -left.y };
    sheet.line("stations", point, { x: point.x + right.x * 1.5 * h, y: point.y + right.y * 1.5 * h });
    label({ x: point.x + right.x * 2 * h, y: point.y + right.y * 2 * h }, right, `${name} ${formatStation(analysis.startStation + distance / perMeter, alignment.stationFormat, alignment.stationInterval)}`);
  });

  const start = alignmentPointAt(alignment.segments, 0);
  sheet.text("stations", { x: start.point.x - start.tangent.x * 2 * h, y: start.point.y - start.tangent.y * 2 * h }, alignment.name, {
    align: start.tangent.x >= 0 ? "right" : "left",
    size: 1.4
  });
}

// ------------------------------------------------------------------------------------------------
// Perfil longitudinal
// ------------------------------------------------------------------------------------------------

const PROFILE_ROWS = ["ESTACA", "COTA TERRENO", "COTA PROJETO", "CORTE (+) / ATERRO (−)", "RAMPA", "ALINHAMENTO"] as const;
// Linhas extras do quadro quando há superelevação ou superlargura (abaixo do alinhamento).
const PLATFORM_ROWS = ["SUPERELEV. ESQ. (%)", "SUPERELEV. DIR. (%)", "SUPERLARG. ESQ. (m)", "SUPERLARG. DIR. (m)"] as const;

/** Nomes das linhas do quadro do perfil deste alinhamento. */
const profileRowNames = (analysis: AlignmentAnalysis): ReadonlyArray<string> => (analysis.platform.length > 0 ? [...PROFILE_ROWS, ...PLATFORM_ROWS] : PROFILE_ROWS);
const PROFILE_ROW_HEIGHT = 6;

/** Menor passo "redondo" de cota que deixa as linhas afastadas o bastante. */
function elevationStep(minimum: number): number {
  return [0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500].find((step) => step >= minimum) ?? 1000;
}

function profileRange(alignment: CadAlignment, analysis: AlignmentAnalysis, step: number): { datum: number; top: number } {
  let min = Infinity;
  let max = -Infinity;
  const take = (z: number | null): void => {
    if (z === null) return;
    min = Math.min(min, z);
    max = Math.max(max, z);
  };

  analysis.profile.forEach((run) => run.forEach((sample) => take(sample.z)));
  analysis.rows.forEach((row) => take(row.design));
  if (analysis.rows.some((row) => row.design !== null)) alignment.grade.forEach((piv) => take(piv.elevation));

  if (min === Infinity) return { datum: 0, top: step * 2 };

  return { datum: Math.floor(min / step - 1) * step, top: Math.ceil(max / step + 1) * step };
}

/** Escala vertical e faixa de cotas do perfil. */
function profileFrame(document: CadDocument, alignment: CadAlignment, analysis: AlignmentAnalysis, textHeight: number) {
  const vertical = convertUnit(1, "m", document.units) * alignment.drawing.verticalExaggeration;
  const step = elevationStep((3 * textHeight) / vertical);

  return { vertical, step, ...profileRange(alignment, analysis, step) };
}

function drawProfile(sheet: Sheet, document: CadDocument, alignment: CadAlignment, analysis: AlignmentAnalysis, origin: Point2D): number {
  const perMeter = convertUnit(1, "m", document.units);
  const h = sheet.textHeight;
  const { vertical, step, datum, top } = profileFrame(document, alignment, analysis, h);
  const x = (station: number): number => origin.x + (station - analysis.startStation) * perMeter;
  const y = (z: number): number => origin.y - (z - datum) * vertical;
  const right = x(analysis.endStation);
  const rowHeight = PROFILE_ROW_HEIGHT * h;
  const rowNames = profileRowNames(analysis);
  const bottom = origin.y + rowHeight * rowNames.length;
  // Fim da linha do alinhamento (a última das linhas básicas).
  const alignmentBottom = origin.y + rowHeight * PROFILE_ROWS.length;
  const labelWidth = sheet.width("CORTE (+) / ATERRO (−)") + 2 * h;
  const left = origin.x - labelWidth;

  // Grade de cotas e quadro.
  sheet.line("frame", origin, { x: right, y: origin.y }, true);

  for (let k = 0; datum + k * step <= top + 1e-9; k++) {
    const z = datum + k * step;
    if (k > 0) sheet.line("frame", { x: origin.x, y: y(z) }, { x: right, y: y(z) });
    sheet.text("text", { x: origin.x - h, y: y(z) }, number(z, step < 1 ? 1 : 0), { align: "right" });
  }

  sheet.line("frame", { x: origin.x, y: y(top) }, { x: origin.x, y: bottom });
  sheet.line("frame", { x: right, y: y(top) }, { x: right, y: bottom });
  rowNames.forEach((name, index) => {
    const lineY = origin.y + rowHeight * (index + 1);
    sheet.line("frame", { x: left, y: lineY }, { x: right, y: lineY });
    sheet.text("text", { x: left + h, y: lineY - rowHeight / 2 }, name);
  });
  sheet.line("frame", { x: left, y: origin.y }, { x: origin.x, y: origin.y });
  sheet.line("frame", { x: left, y: origin.y }, { x: left, y: bottom });

  // Estacas: linha vertical e valores girados.
  const rowY = (index: number): number => origin.y + rowHeight * (index + 0.5);
  let previous = -Infinity;

  for (const row of analysis.rows) {
    const at = x(row.station);
    if (at - previous < 1.3 * h) continue;
    previous = at;
    sheet.line("frame", { x: at, y: origin.y }, { x: at, y: y(top) });
    const value = (index: number, content: string): void => sheet.text("text", { x: at, y: rowY(index) }, content, { align: "center", rotation: -Math.PI / 2 });
    value(0, formatStation(row.station, alignment.stationFormat, alignment.stationInterval));
    if (row.ground !== null) value(1, number(row.ground));
    if (row.design !== null) value(2, number(row.design));
    if (row.difference !== null) value(3, `${row.difference > 0 ? "+" : ""}${number(row.difference)}`);

    const platform = analysis.platform[analysis.rows.indexOf(row)];

    if (platform !== undefined) {
      value(6, number(platform.leftSlope));
      value(7, number(platform.rightSlope));
      value(8, number(platform.leftWidening));
      value(9, number(platform.rightWidening));
    }
  }

  // Terreno.
  for (const run of analysis.profile) {
    sheet.polyline("ground", run.map((sample) => ({ x: x(sample.distance), y: y(sample.z) })));
  }

  // Greide, curvas verticais e PIVs.
  const grade = alignment.grade;

  if (grade.length >= 2 && validateGradeLine(grade) === null) {
    const from = Math.max(analysis.startStation, grade[0]!.station);
    const to = Math.min(analysis.endStation, grade[grade.length - 1]!.station);
    const curves = verticalCurves(grade);
    const samples = [from, to, ...grade.map((piv) => piv.station)];

    for (const curve of curves) {
      for (let k = 0; k <= 40; k++) samples.push(curve.startStation + (curve.length * k) / 40);
    }

    const stations = [...new Set(samples)].filter((station) => station >= from && station <= to).sort((a, b) => a - b);
    sheet.polyline("grade", stations.map((station) => ({ x: x(station), y: y(gradeElevationAt(grade, station)!) })));

    for (const curve of curves) {
      for (const [name, station] of [["PCV", curve.startStation], ["PTV", curve.endStation]] as const) {
        if (station < from || station > to) continue;
        const z = gradeElevationAt(grade, station)!;
        sheet.line("grade", { x: x(station), y: y(z) - h }, { x: x(station), y: y(z) + h });
        sheet.text("text", { x: x(station), y: y(z) + 1.5 * h }, name, { align: "center", valign: "top", size: 0.8 });
      }
    }

    grade.forEach((piv, index) => {
      if (piv.station < from - 1e-6 || piv.station > to + 1e-6) return;
      const curve = curves.find((candidate) => candidate.pivIndex === index);
      const at = { x: x(piv.station), y: y(piv.elevation) };
      sheet.add("grade", { type: "circle", center: at, radius: h * 0.4 });
      const lines = [`PIV ${index + 1}  ${formatStation(piv.station, alignment.stationFormat, alignment.stationInterval)}`, `Cota ${number(piv.elevation)}`];
      if (curve !== undefined) lines.push(`L=${number(curve.length)}  K=${number(curve.k, 1)}`);
      sheet.text("text", { x: at.x, y: at.y - 2 * h }, lines.join("\n"), { align: "center", valign: "bottom", size: 0.8 });
    });

    // Rampas entre PIVs.
    gradeSlopes(grade).forEach((slope, index) => {
      const a = Math.max(from, grade[index]!.station);
      const b = Math.min(to, grade[index + 1]!.station);
      if (b <= a) return;
      sheet.line("frame", { x: x(a), y: origin.y + rowHeight * 4 }, { x: x(a), y: origin.y + rowHeight * 5 });
      const content = `${slope > 0 ? "+" : ""}${number(slope * 100)} %\n${number(grade[index + 1]!.station - grade[index]!.station)} m`;
      if (x(b) - x(a) >= sheet.width(content.split("\n")[0]!)) sheet.text("text", { x: (x(a) + x(b)) / 2, y: rowY(4) }, content, { align: "center" });
    });
  }

  // Retas e curvas do eixo.
  let distance = 0;

  for (const segment of alignment.segments) {
    const length = segmentLength(segment);
    const a = origin.x + distance;
    const b = a + length;
    distance += length;
    sheet.line("frame", { x: b, y: origin.y + rowHeight * 5 }, { x: b, y: alignmentBottom });
    const content =
      segment.type === "arc"
        ? `R=${number(segment.radius / perMeter)}\nD=${number(length / perMeter)}`
        : segment.type === "spiral"
          ? `Ls=${number(length / perMeter)}`
          : `T=${number(length / perMeter)}`;

    if (length >= sheet.width(content.split("\n")[0]!)) sheet.text("text", { x: (a + b) / 2, y: rowY(5) }, content, { align: "center" });
  }

  const exaggeration = alignment.drawing.verticalExaggeration;
  sheet.text(
    "text",
    { x: origin.x, y: y(top) - 5 * h },
    `PERFIL LONGITUDINAL — ${alignment.name}   Esc. H 1:${Math.round(alignment.drawing.profileScale)}  V 1:${Math.round(alignment.drawing.profileScale / exaggeration)}`,
    { size: 1.4, valign: "bottom" }
  );

  return datum;
}

// ------------------------------------------------------------------------------------------------
// Seções transversais
// ------------------------------------------------------------------------------------------------

type SectionView = Readonly<{ section: CrossSectionResult; terrain: ReadonlyArray<SectionPoint>; from: number; to: number; min: number; max: number }>;

/** Faixa mostrada de cada seção: os off-sets com 3 m de folga (ou o terreno levantado inteiro). */
function sectionView(section: CrossSectionResult): SectionView | null {
  const ground = section.terrain;

  if (ground.length < 2) return null;

  const design = section.design?.points;
  const from = design === undefined ? ground[0]!.offset : Math.max(ground[0]!.offset, design[0]!.offset - 3);
  const to = design === undefined ? ground[ground.length - 1]!.offset : Math.min(ground[ground.length - 1]!.offset, design[design.length - 1]!.offset + 3);

  if (to - from < 1e-6) return null;

  const terrain = [
    { offset: from, z: sectionElevationAt(ground, from)! },
    ...ground.filter((point) => point.offset > from && point.offset < to),
    { offset: to, z: sectionElevationAt(ground, to)! }
  ];
  const zs = [...terrain, ...(design ?? [])].map((point) => point.z);

  return { section, terrain, from, to, min: Math.min(...zs), max: Math.max(...zs) };
}

function drawSections(sheet: Sheet, document: CadDocument, alignment: CadAlignment, analysis: AlignmentAnalysis, origin: Point2D): void {
  const u = convertUnit(1, "m", document.units);
  const h = sheet.textHeight;
  const views = analysis.sections.flatMap((section) => sectionView(section) ?? []);

  sheet.line("frame", origin, { x: origin.x + 40 * h, y: origin.y }, true);
  sheet.text("sectionText", { x: origin.x, y: origin.y - h }, `SEÇÕES TRANSVERSAIS — ${alignment.name}   Esc. 1:${Math.round(alignment.drawing.sectionScale)}`, { size: 1.4, valign: "bottom" });

  if (views.length === 0) return;

  const columns = Math.max(1, Math.min(20, Math.round(alignment.drawing.sectionColumns)));
  const halfLeft = Math.max(...views.map((view) => Math.max(0, -view.from)));
  const halfRight = Math.max(...views.map((view) => Math.max(0, view.to)));
  const span = Math.max(...views.map((view) => view.max - view.min)) + 1;
  const cellWidth = Math.max((halfLeft + halfRight) * u + 12 * h, 45 * h);
  const cellHeight = span * u + 18 * h;

  views.forEach((view, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    const center = origin.x + column * cellWidth + (cellWidth - (halfLeft + halfRight) * u) / 2 + halfLeft * u;
    const base = origin.y + row * cellHeight + cellHeight - 8 * h;
    const datum = view.min - 0.5;
    const point = (p: SectionPoint): Point2D => ({ x: center + p.offset * u, y: base - (p.z - datum) * u });
    const { section } = view;

    sheet.line("frame", { x: center + view.from * u, y: base }, { x: center + view.to * u, y: base });
    sheet.add("frame", { type: "line", start: { x: center, y: base }, end: { x: center, y: base - (span + 0.5) * u }, lineType: "center" });
    sheet.polyline("sectionGround", view.terrain.map(point));

    if (section.design !== null) {
      sheet.polyline("sectionDesign", section.design.points.map(point));

      // Afastamento e cota nas bordas da plataforma e nos off-sets.
      const points = section.design.points;
      const marks = new Set<SectionPoint>([points[0]!, points[points.length - 1]!]);
      for (const offset of [-section.platform.leftWidth, 0, section.platform.rightWidth]) {
        const found = points.find((p) => Math.abs(p.offset - offset) < 1e-6);
        if (found !== undefined) marks.add(found);
      }

      let previous = -Infinity;

      for (const mark of [...marks].sort((a, b) => a.offset - b.offset)) {
        const at = center + mark.offset * u;
        sheet.line("frame", { x: at, y: base }, { x: at, y: base + h * 0.6 });
        if (at - previous < 1.2 * h) continue;
        previous = at;
        sheet.text("sectionText", { x: at, y: base + h }, `${number(mark.offset)} / ${number(mark.z)}`, { align: "right", rotation: -Math.PI / 2, size: 0.8 });
      }
    }

    const title = `EST. ${formatStation(section.station, alignment.stationFormat, alignment.stationInterval)}`;
    const cotas = [section.ground !== null ? `CT ${number(section.ground)}` : null, section.designElevation !== null ? `CP ${number(section.designElevation)}` : null]
      .filter((part) => part !== null)
      .join("   ");
    const top = base - (span + 0.5) * u - h;
    const lines = [title, cotas];
    if (section.design !== null) {
      const { platform } = section;
      const banked = Math.abs(platform.leftSlope - alignment.template.crossSlope) > 1e-6 || Math.abs(platform.rightSlope - alignment.template.crossSlope) > 1e-6;

      if (banked) lines.push(`Inclin. E ${number(platform.leftSlope)} %   D ${number(platform.rightSlope)} %`);
      if (platform.leftWidening > 1e-6 || platform.rightWidening > 1e-6) lines.push(`Superlargura E ${number(platform.leftWidening)}   D ${number(platform.rightWidening)} m`);
      lines.push(`Corte ${number(section.cutArea)} m²   Aterro ${number(section.fillArea)} m²`);
    }
    sheet.text("sectionText", { x: center, y: top }, lines.join("\n"), { align: "center", valign: "bottom" });
  });
}

// ------------------------------------------------------------------------------------------------
// Volumes: quadro e diagrama de massas
// ------------------------------------------------------------------------------------------------

// Larguras das colunas do quadro, em alturas de texto.
const VOLUME_COLUMNS: ReadonlyArray<readonly [string, number]> = [
  ["ESTACA", 14],
  ["ÁREA CORTE\n(m²)", 12],
  ["ÁREA ATERRO\n(m²)", 12],
  ["DIST.\n(m)", 10],
  ["VOL. CORTE\n(m³)", 13],
  ["VOL. ATERRO\n(m³)", 13],
  ["CORTE ACUM.\n(m³)", 14],
  ["ATERRO ACUM.\n(m³)", 14],
  ["ORD. MASSA\n(m³)", 14]
];
const VOLUME_TABLE_WIDTH = VOLUME_COLUMNS.reduce((total, [, width]) => total + width, 0);

/** O quadro e o diagrama crescem para baixo a partir de `origin` (canto superior esquerdo). */
function drawVolumes(sheet: Sheet, alignment: CadAlignment, analysis: AlignmentAnalysis, origin: Point2D): void {
  const h = sheet.textHeight;
  const settings = alignment.earthwork ?? DEFAULT_EARTHWORK;
  const earthwork = analysis.earthwork!;
  const right = origin.x + VOLUME_TABLE_WIDTH * h;
  const station = (value: number): string => formatStation(value, alignment.stationFormat, alignment.stationInterval);

  sheet.line("volumeFrame", origin, { x: right, y: origin.y }, true);
  sheet.text(
    "volumeText",
    { x: origin.x, y: origin.y - 3.5 * h },
    `VOLUMES DE CORTE E ATERRO — ${alignment.name}`,
    { size: 1.4, valign: "bottom" }
  );
  sheet.text(
    "volumeText",
    { x: origin.x, y: origin.y - h },
    `Método ${settings.method === "prismoidal" ? "prismoidal" : "da média das áreas"}   Homogeneização ${number(settings.homogenization)}   Empolamento ${number(settings.swell, 1)} %${settings.curvature === true ? "   Correção de curvatura (Pappus)" : ""}`,
    { valign: "bottom" }
  );

  const headerHeight = 4 * h;
  const rowHeight = 2 * h;
  let x = origin.x;

  for (const [name, width] of VOLUME_COLUMNS) {
    sheet.text("volumeText", { x: x + (width * h) / 2, y: origin.y + headerHeight / 2 }, name, { align: "center" });
    x += width * h;
  }

  let y = origin.y + headerHeight;
  sheet.line("volumeFrame", { x: origin.x, y }, { x: right, y });

  for (const row of earthwork.rows) {
    const values = [
      station(row.station),
      row.areas === null ? "—" : number(row.areas.cut),
      row.areas === null ? "—" : number(row.areas.fill),
      row.interval === null ? "—" : number(row.interval.length),
      row.interval === null ? "—" : number(row.interval.cut),
      row.interval === null ? "—" : number(row.interval.fill),
      number(row.cutTotal),
      number(row.fillTotal),
      number(row.mass)
    ];
    let left = origin.x;

    values.forEach((value, index) => {
      const width = VOLUME_COLUMNS[index]![1] * h;
      sheet.text("volumeText", { x: left + width - h, y: y + rowHeight / 2 }, value, { align: "right" });
      left += width;
    });
    y += rowHeight;
  }

  sheet.line("volumeFrame", { x: origin.x, y }, { x: right, y });
  let column = origin.x;

  for (const width of [0, ...VOLUME_COLUMNS.map(([, columnWidth]) => columnWidth)]) {
    column += width * h;
    sheet.line("volumeFrame", { x: column, y: origin.y }, { x: column, y });
  }

  const { totals } = earthwork;
  const haul = earthwork.haul;
  const summary = [
    `Corte ${number(totals.cut)} m³   Aterro ${number(totals.fill)} m³   Aterro homogeneizado ${number(totals.adjustedFill)} m³`,
    totals.balance >= 0 ? `Bota-fora ${number(totals.waste)} m³ (solto ${number(totals.looseWaste)} m³)` : `Empréstimo ${number(totals.borrow)} m³ (solto ${number(totals.looseBorrow)} m³)${totals.unusable > 0 ? `   Bota-fora do que não serve ${number(totals.unusable)} m³` : ""}`,
    `Corte solto (transporte) ${number(totals.looseCut)} m³`,
    ...(totals.materials.length > 0 ? totals.materials.map((material) => `${material.name}: ${number(material.cut)} m³${material.reusable ? "" : " (não reaproveitável)"}`) : []),
    ...(settings.curvature === true ? [`Correção de curvatura: corte ${number(totals.curvatureCut)} m³, aterro ${number(totals.curvatureFill)} m³`] : []),
    ...(haul !== null ? [`Transporte: compensação longitudinal ${number(haul.compensated)} m³ (DMT média ${number(haul.averageDmt, 1)} m), momento total ${number(haul.totalMoment, 0)} m³·m, além do transporte livre ${number(haul.overhaulMoment, 0)} m³·m`] : []),
    ...(earthwork.missingLength > 0.01 ? [`ATENÇÃO: ${number(earthwork.missingLength)} m do eixo sem volume.`] : [])
  ];
  sheet.text("volumeText", { x: origin.x, y: y + h }, summary.join("\n"), { valign: "top" });

  // Diagrama de massas: estaca na horizontal, ordenada (positiva = sobra de corte) na vertical.
  const top = y + Math.max(12, summary.length * 1.6 + 5.6) * h;
  const height = 30 * h;
  const masses = earthwork.rows.map((row) => row.mass);
  const max = Math.max(0, ...masses);
  const min = Math.min(0, ...masses);
  const scale = height / Math.max(max - min, 1e-9);
  const left = origin.x + 14 * h;
  const span = Math.max(analysis.endStation - analysis.startStation, 1e-9);
  const px = (value: number): number => left + ((value - analysis.startStation) / span) * (right - left);
  const py = (mass: number): number => top + (max - mass) * scale;

  sheet.text("volumeText", { x: origin.x, y: top - 2 * h }, "DIAGRAMA DE MASSAS (BRÜCKNER)", { size: 1.2, valign: "bottom" });
  sheet.line("volumeFrame", { x: left, y: top }, { x: left, y: top + height });
  sheet.line("volumeFrame", { x: left, y: py(0) }, { x: right, y: py(0) });
  sheet.polyline("volumeMass", earthwork.rows.map((row) => ({ x: px(row.station), y: py(row.mass) })));

  // Linhas de compensação: uma por lobe, com o volume e a distância média de transporte.
  for (const lobe of haul?.lobes ?? []) {
    if (!lobe.economic) continue;

    sheet.line("volumeHaul", { x: px(lobe.from), y: py(lobe.level) }, { x: px(lobe.to), y: py(lobe.level) });
    sheet.line("volumeHaul", { x: px(lobe.peakStation), y: py(lobe.level) }, { x: px(lobe.peakStation), y: py(lobe.level + (lobe.direction === "forward" ? lobe.volume : -lobe.volume)) });
    sheet.text("volumeText", { x: (px(lobe.from) + px(lobe.to)) / 2, y: py(lobe.level) + (lobe.direction === "forward" ? 1.2 * h : -1.2 * h) }, `${number(lobe.volume, 0)} m³ · DMT ${number(lobe.dmt, 0)} m`, { align: "center", valign: lobe.direction === "forward" ? "top" : "bottom", size: 0.8 });
  }

  for (const value of new Set([max, 0, min])) {
    sheet.text("volumeText", { x: left - h, y: py(value) }, number(value, 0), { align: "right" });
  }

  let previous = -Infinity;

  for (const row of earthwork.rows) {
    const at = px(row.station);
    sheet.line("volumeFrame", { x: at, y: py(0) - 0.4 * h }, { x: at, y: py(0) + 0.4 * h });
    if (at - previous < 1.3 * h) continue;
    previous = at;
    sheet.text("volumeText", { x: at, y: top + height + h }, station(row.station), { align: "right", rotation: -Math.PI / 2, size: 0.8 });
  }
}

// ------------------------------------------------------------------------------------------------
// Planejamento e comandos
// ------------------------------------------------------------------------------------------------

export type AlignmentDrawing = Readonly<{
  // O alinhamento com a posição dos desenhos atualizada.
  alignment: CadAlignment;
  groups: Readonly<Partial<Record<AlignmentDrawingGroup, ReadonlyArray<CadEntity>>>>;
  layers: ReadonlyArray<CadLayer>;
  analysis: AlignmentAnalysis;
}>;

const groupPrefix = (alignmentId: string, group: AlignmentDrawingGroup): string => `${alignmentId}:${group}`;

/** Canto onde o desenho está hoje (a âncora, se a pessoa moveu), ou o guardado no alinhamento. */
function anchorOrigin(document: CadDocument, alignmentId: string, group: AlignmentDrawingGroup, stored: Point2D | undefined): Point2D | undefined {
  const anchor = document.entities.find((entity) => entity.id === `${groupPrefix(alignmentId, group)}:anchor`);

  return anchor?.type === "line" ? anchor.start : stored;
}

/** Grupos que já têm desenho no documento. */
export function alignmentDrawnGroups(document: CadDocument, alignmentId: string): AlignmentDrawingGroup[] {
  return ALIGNMENT_DRAWING_GROUPS.filter((group) => document.entities.some((entity) => entity.id.startsWith(`${groupPrefix(alignmentId, group)}:`)));
}

/** Posição inicial: todo o perfil (que cresce para cima da origem) fica abaixo do levantamento e do eixo. */
function defaultOrigin(document: CadDocument, alignment: CadAlignment, analysis: AlignmentAnalysis, textHeight: number): Point2D {
  const points = [
    ...collectTerrainSource(document).vertices,
    ...Array.from({ length: 21 }, (_, k) => alignmentPointAt(alignment.segments, (alignmentLength(alignment.segments) * k) / 20).point)
  ];
  let minX = Infinity;
  let maxY = -Infinity;

  for (const point of points) {
    minX = Math.min(minX, point.x);
    maxY = Math.max(maxY, point.y);
  }

  const { vertical, datum, top } = profileFrame(document, alignment, analysis, textHeight);

  // 20 alturas de texto cobrem o título do perfil e a folga.
  return { x: minX + 30 * textHeight, y: maxY + (top - datum) * vertical + 20 * textHeight };
}

/** Calcula os desenhos pedidos sem alterar o documento. */
export function planAlignmentDrawing(
  document: CadDocument,
  alignment: CadAlignment,
  groups: ReadonlyArray<AlignmentDrawingGroup>,
  options: Readonly<{ progress?: ProgressReporter }> = {}
): AlignmentDrawing {
  const progress = options.progress ?? NO_PROGRESS;
  // A análise (perfil, seções e volumes) é o grosso do trabalho; o desenho dela vem depois e é rápido.
  const analysis = analyzeAlignment(document, alignment, {
    sections: groups.includes("sections") || groups.includes("volumes"),
    progress: (stage, fraction) => progress(stage, fraction === null ? null : fraction * 0.9)
  });

  progress("Montando os desenhos do alinhamento", 0.92);
  const layers = [...document.layers];
  const layerIds = {} as Record<RoadLayer, string>;

  for (const [key, spec] of Object.entries(LAYERS) as Array<[RoadLayer, (typeof LAYERS)[RoadLayer]]>) {
    const known = layers.find((layer) => layer.id === spec.id || layer.name.toLowerCase() === spec.name.toLowerCase());

    if (known !== undefined) {
      layerIds[key] = known.id;
    } else {
      layers.push({ id: spec.id, name: spec.name, color: spec.color, visible: true, locked: false, order: layers.length, ...(spec.lineThickness !== undefined ? { lineThickness: spec.lineThickness } : {}) });
      layerIds[key] = spec.id;
    }
  }

  const profileText = textHeightFor(document, alignment.drawing.profileScale);
  const sectionText = textHeightFor(document, alignment.drawing.sectionScale);
  let drawing = alignment.drawing;
  const result: Partial<Record<AlignmentDrawingGroup, CadEntity[]>> = {};
  const used = new Set<string>();
  const collect = (group: AlignmentDrawingGroup, sheet: Sheet): void => {
    result[group] = sheet.entities;
    sheet.entities.forEach((entity) => used.add(entity.layerId));
  };

  if (groups.includes("plan")) {
    const sheet = new Sheet(groupPrefix(alignment.id, "plan"), layerIds, profileText);
    drawPlan(sheet, document, alignment, analysis);
    collect("plan", sheet);
  }

  const profileOrigin = anchorOrigin(document, alignment.id, "profile", drawing.profileOrigin) ?? defaultOrigin(document, alignment, analysis, profileText);

  if (groups.includes("profile")) {
    const sheet = new Sheet(groupPrefix(alignment.id, "profile"), layerIds, profileText);
    const datum = drawProfile(sheet, document, alignment, analysis, profileOrigin);
    drawing = { ...drawing, profileOrigin, profileDatum: datum };
    collect("profile", sheet);
  }

  if (groups.includes("sections")) {
    const below = { x: profileOrigin.x, y: profileOrigin.y + (PROFILE_ROW_HEIGHT * profileRowNames(analysis).length + 12) * profileText };
    const origin = anchorOrigin(document, alignment.id, "sections", drawing.sectionsOrigin) ?? below;
    const sheet = new Sheet(groupPrefix(alignment.id, "sections"), layerIds, sectionText);
    drawSections(sheet, document, alignment, analysis, origin);
    drawing = { ...drawing, sectionsOrigin: origin };
    collect("sections", sheet);
  }

  if (groups.includes("volumes")) {
    // À esquerda do perfil e das seções, que só crescem para a direita da origem do perfil.
    const beside = { x: profileOrigin.x - (VOLUME_TABLE_WIDTH + 40) * profileText, y: profileOrigin.y };
    const origin = anchorOrigin(document, alignment.id, "volumes", drawing.volumesOrigin) ?? beside;
    const sheet = new Sheet(groupPrefix(alignment.id, "volumes"), layerIds, profileText);
    drawVolumes(sheet, alignment, analysis, origin);
    drawing = { ...drawing, volumesOrigin: origin };
    collect("volumes", sheet);
  }

  return {
    alignment: { ...alignment, drawing },
    groups: result,
    layers: layers.filter((layer) => document.layers.some((existing) => existing.id === layer.id) || used.has(layer.id)),
    analysis
  };
}

/** Correspondência entre o desenho do perfil e (estaca, cota); null sem perfil desenhado. */
export function profileViewMapping(document: CadDocument, alignment: CadAlignment): Readonly<{
  toView(station: number, elevation: number): Point2D;
  fromView(point: Point2D): Readonly<{ station: number; elevation: number }>;
}> | null {
  const origin = anchorOrigin(document, alignment.id, "profile", undefined);
  const datum = alignment.drawing.profileDatum;

  if (origin === undefined || datum === undefined) return null;

  const u = convertUnit(1, "m", document.units);
  const vertical = u * alignment.drawing.verticalExaggeration;

  return {
    toView: (station, elevation) => ({ x: origin.x + (station - alignment.startStation) * u, y: origin.y - (elevation - datum) * vertical }),
    fromView: (point) => ({ station: alignment.startStation + (point.x - origin.x) / u, elevation: datum + (origin.y - point.y) / vertical })
  };
}

export type ProfileView = Readonly<{ reference: LevelReference; verticalExaggeration: number }>;

/** A referência vertical e o exagero do perfil desenhado de um alinhamento; null sem perfil. */
export function profileView(document: CadDocument, alignmentId: string): ProfileView | null {
  const alignment = (document.alignments ?? []).find((candidate) => candidate.id === alignmentId);

  if (alignment === undefined) return null;

  const mapping = profileViewMapping(document, alignment);
  const datum = alignment.drawing.profileDatum;

  if (mapping === null || datum === undefined) return null;

  const exaggeration = alignment.drawing.verticalExaggeration;

  return {
    reference: { y: mapping.toView(alignment.startStation, datum).y, elevation: datum, metersPerUnit: 1 / (convertUnit(1, "m", document.units) * exaggeration) },
    verticalExaggeration: exaggeration
  };
}

/**
 * O perfil desenhado sob o ponto, se houver: a referência vertical (altura do datum) e o exagero, para as cotas
 * e declividades anotadas sobre ele lerem as cotas reais.
 */
export function profileViewAt(document: CadDocument, point: Point2D): (ProfileView & Readonly<{ alignmentId: string }>) | null {
  for (const alignment of document.alignments ?? []) {
    const view = profileView(document, alignment.id);

    if (view === null) continue;

    const prefix = `${groupPrefix(alignment.id, "profile")}:`;
    let inside: { minX: number; minY: number; maxX: number; maxY: number } | null = null;

    for (const entity of document.entities) {
      if (!entity.id.startsWith(prefix)) continue;

      const box = entityBoundingBox(entity);
      inside = inside === null
        ? { ...box }
        : { minX: Math.min(inside.minX, box.minX), minY: Math.min(inside.minY, box.minY), maxX: Math.max(inside.maxX, box.maxX), maxY: Math.max(inside.maxY, box.maxY) };
    }

    if (inside === null || point.x < inside.minX || point.x > inside.maxX || point.y < inside.minY || point.y > inside.maxY) continue;

    return { ...view, alignmentId: alignment.id };
  }

  return null;
}

/** Fim do alinhamento (estaca em metros). */
export function alignmentEndStation(document: CadDocument, alignment: CadAlignment): number {
  return alignment.startStation + alignmentLengthMeters(document, alignment);
}

const withoutAlignments = (document: CadDocument, alignments: ReadonlyArray<CadAlignment> | undefined): CadDocument => {
  const { alignments: _removed, ...rest } = document;

  return alignments === undefined || alignments.length === 0 ? rest : { ...rest, alignments };
};

const withoutGroups = (entities: ReadonlyArray<CadEntity>, alignmentId: string, groups: ReadonlyArray<AlignmentDrawingGroup>): ReadonlyArray<CadEntity> => {
  const prefixes = groups.map((group) => `${groupPrefix(alignmentId, group)}:`);

  return prefixes.length === 0 ? entities : entities.filter((entity) => !prefixes.some((prefix) => entity.id.startsWith(prefix)));
};

/**
 * Grava o alinhamento e, quando vierem, refaz os desenhos dele: um único desfazer. Grupos fora de `drawing`
 * ficam como estão; os de `remove` são apagados.
 */
export class SaveAlignmentCommand implements CadCommand {
  readonly type = "SaveAlignmentCommand";
  readonly description = "Saves a road alignment and its drawings.";
  private snapshot: Pick<CadDocument, "layers" | "entities" | "alignments"> | null = null;

  constructor(
    readonly alignment: CadAlignment,
    readonly drawing: AlignmentDrawing | null = null,
    readonly remove: ReadonlyArray<AlignmentDrawingGroup> = []
  ) {}

  get id(): string {
    return `cmd_save_alignment_${this.alignment.id}`;
  }

  execute(document: CadDocument): CadDocument {
    this.snapshot = { layers: document.layers, entities: document.entities, ...(document.alignments !== undefined ? { alignments: document.alignments } : {}) };

    const alignment = this.drawing?.alignment ?? this.alignment;
    const current = document.alignments ?? [];
    const alignments = current.some((item) => item.id === alignment.id) ? current.map((item) => (item.id === alignment.id ? alignment : item)) : [...current, alignment];
    const drawn = Object.keys(this.drawing?.groups ?? {}) as AlignmentDrawingGroup[];
    let entities = withoutGroups(document.entities, alignment.id, [...drawn, ...this.remove]);
    const added = drawn.flatMap((group) => this.drawing!.groups[group] ?? []);
    if (added.length > 0) entities = [...entities, ...added];

    const missing = (this.drawing?.layers ?? []).filter((layer) => !document.layers.some((existing) => existing.id === layer.id));
    const layers = missing.length === 0 ? document.layers : [...document.layers, ...missing];

    return withoutAlignments({ ...document, layers, entities }, alignments);
  }

  undo(document: CadDocument): CadDocument {
    if (this.snapshot === null) return document;

    return withoutAlignments({ ...document, layers: this.snapshot.layers, entities: this.snapshot.entities }, this.snapshot.alignments);
  }
}

/** Apaga o alinhamento e os desenhos gerados por ele. */
export class RemoveAlignmentCommand implements CadCommand {
  readonly type = "RemoveAlignmentCommand";
  readonly description = "Removes a road alignment and its drawings.";
  private snapshot: Pick<CadDocument, "entities" | "alignments"> | null = null;

  constructor(readonly alignmentId: string) {}

  get id(): string {
    return `cmd_remove_alignment_${this.alignmentId}`;
  }

  execute(document: CadDocument): CadDocument {
    this.snapshot = { entities: document.entities, ...(document.alignments !== undefined ? { alignments: document.alignments } : {}) };

    return withoutAlignments(
      { ...document, entities: withoutGroups(document.entities, this.alignmentId, ALIGNMENT_DRAWING_GROUPS) },
      (document.alignments ?? []).filter((item) => item.id !== this.alignmentId)
    );
  }

  undo(document: CadDocument): CadDocument {
    if (this.snapshot === null) return document;

    return withoutAlignments({ ...document, entities: this.snapshot.entities }, this.snapshot.alignments);
  }
}
