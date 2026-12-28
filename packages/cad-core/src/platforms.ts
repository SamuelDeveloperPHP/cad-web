import {
  convertUnit,
  createSurfaceLocator,
  generateContours,
  gradePlatform,
  isSimplePolygon,
  normalizeOutline,
  outlineLength,
  planeFromPoints,
  platformSlopeTicks,
  polygonSignedArea,
  simplifyContour,
  surfaceVolume,
  tinSurfaceBounds,
  visualDegreesToWorldRadians,
  type PlatformGrading,
  type PlatformLine,
  type PlatformPlane,
  type PlatformSlope,
  type Point2D,
  type SurfaceVolumeResult
} from "@cad-web/cad-geometry";
import type { CadCommand, CadDocument, CadEntity, CadLayer, TextEntity } from "./index";
import { NO_PROGRESS, type ProgressReporter } from "./progress";
import { analyzeTerrain, collectTerrainSource, type TerrainLayers } from "./survey";

/**
 * Plataforma de terraplanagem (loteamento, pátio, edifício): contorno fechado, cota de projeto (horizontal,
 * inclinada ou por três pontos), taludes de corte e aterro com bermas opcionais e o terreno escolhido por camadas
 * do levantamento. `planPlatform` calcula tudo sem mexer no desenho (superfície final, linhas de pé e crista,
 * volumes contra o terreno); `SavePlatformCommand` grava a definição e redesenha os resultados num único desfazer.
 * A matemática é do cad-geometry (`gradePlatform`); aqui ficam as unidades, o terreno, o desenho e os comandos.
 */

export type PlatformElevation =
  // Cota única (m).
  | Readonly<{ mode: "flat"; elevation: number }>
  // Cota (m) no primeiro vértice do contorno e declividade (%) subindo na direção `direction` (graus, 0° = Leste, anti-horário na tela).
  | Readonly<{ mode: "tilt"; elevation: number; percent: number; direction: number }>
  // Cotas (m) em três vértices do contorno (índices), que definem um plano.
  | Readonly<{ mode: "points"; points: ReadonlyArray<Readonly<{ vertex: number; elevation: number }>> }>;

export type PlatformSlopeSettings = Readonly<{
  // Horizontal por 1 vertical.
  ratio: number;
  // Altura (m) entre bermas e largura (m) da berma; ausentes = talude contínuo.
  benchEvery?: number;
  benchWidth?: number;
}>;

export type PlatformDrawingSettings = Readonly<{
  // Equidistância (m) das curvas de nível do projeto; 0 = não desenha.
  contourInterval: number;
  ticks: boolean;
  // Espaço (m) entre os traços de talude.
  tickSpacing: number;
  benches: boolean;
  table: boolean;
  // Altura do texto, em unidades do desenho; ausente = 25 cm.
  textHeight?: number;
  // Canto superior esquerdo do quadro; ausente = à direita da plataforma.
  tableOrigin?: Point2D;
}>;

export type CadPlatform = Readonly<{
  id: string;
  name: string;
  // Contorno fechado, em unidades do desenho.
  outline: ReadonlyArray<Point2D>;
  elevation: PlatformElevation;
  cut: PlatformSlopeSettings;
  fill: PlatformSlopeSettings;
  // Distância horizontal máxima (m) dos taludes ao contorno.
  maxReach: number;
  // Lado da malha de cálculo (m).
  resolution: number;
  // Camadas do levantamento que formam o terreno (ausente = todas) e das linhas de quebra.
  surface: TerrainLayers;
  // m³ de corte necessários por m³ de aterro compactado (≥ 1 costuma ser o caso); ausente = 1.
  fillFactor?: number;
  drawing: PlatformDrawingSettings;
}>;

export const DEFAULT_PLATFORM_DRAWING: PlatformDrawingSettings = { contourInterval: 0, ticks: true, tickSpacing: 5, benches: true, table: true };

export function createPlatform(id: string, name: string, outline: ReadonlyArray<Point2D>): CadPlatform {
  return {
    id,
    name,
    outline: normalizeOutline(outline),
    elevation: { mode: "flat", elevation: 0 },
    cut: { ratio: 1.5 },
    fill: { ratio: 2 },
    maxReach: 100,
    resolution: 0.5,
    surface: {},
    drawing: DEFAULT_PLATFORM_DRAWING
  };
}

/** Plataforma cujo contorno é este polígono (mesmos vértices, em qualquer ponto de partida e sentido), ou undefined. */
export function findPlatformByOutline(platforms: ReadonlyArray<CadPlatform>, polygon: ReadonlyArray<Point2D>): CadPlatform | undefined {
  const target = normalizeOutline(polygon);
  const same = (a: Point2D, b: Point2D): boolean => Math.abs(a.x - b.x) <= 1e-6 && Math.abs(a.y - b.y) <= 1e-6;

  return platforms.find((platform) => {
    const outline = normalizeOutline(platform.outline);

    if (outline.length !== target.length || outline.length < 3) return false;

    for (const direction of [1, -1]) {
      for (let shift = 0; shift < outline.length; shift++) {
        if (outline.every((point, index) => same(point, target[(shift + direction * index + outline.length * 2) % outline.length]!))) return true;
      }
    }

    return false;
  });
}

export type PlatformValidation = Readonly<{ errors: ReadonlyArray<string>; warnings: ReadonlyArray<string> }>;

const positive = (value: number): boolean => Number.isFinite(value) && value > 0;

function slopeErrors(label: string, slope: PlatformSlopeSettings): string[] {
  const errors: string[] = [];

  if (!positive(slope.ratio)) errors.push(`${label}: a razão H:V precisa ser maior que zero.`);

  if ((slope.benchEvery === undefined) !== (slope.benchWidth === undefined)) errors.push(`${label}: informe a altura entre bermas e a largura da berma, ou nenhuma das duas.`);
  else if (slope.benchEvery !== undefined && (!positive(slope.benchEvery) || !Number.isFinite(slope.benchWidth!) || slope.benchWidth! < 0)) errors.push(`${label}: altura entre bermas maior que zero e largura da berma de zero ou mais.`);

  return errors;
}

/** Confere os dados da plataforma; com erros, o cálculo não roda. */
export function validatePlatform(platform: CadPlatform): PlatformValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const outline = normalizeOutline(platform.outline);

  if (outline.length < 3) errors.push("O contorno precisa de 3 ou mais vértices.");
  else if (!isSimplePolygon(outline)) errors.push("O contorno tem arestas que se cruzam: use um polígono simples.");

  if (platform.name.trim() === "") errors.push("Dê um nome à plataforma.");

  errors.push(...slopeErrors("Talude de corte", platform.cut), ...slopeErrors("Talude de aterro", platform.fill));

  if (!positive(platform.resolution)) errors.push("A resolução da malha precisa ser maior que zero.");
  else if (platform.resolution > 5) warnings.push("Resolução acima de 5 m: o volume e as linhas de pé ficam grosseiros.");

  if (!Number.isFinite(platform.maxReach) || platform.maxReach <= 0) errors.push("O alcance máximo dos taludes precisa ser maior que zero.");

  if (platform.fillFactor !== undefined && !positive(platform.fillFactor)) errors.push("O fator de aterro precisa ser maior que zero.");

  const elevation = platform.elevation;

  if (elevation.mode === "points") {
    const vertices = elevation.points.map((point) => point.vertex);

    if (elevation.points.length !== 3 || new Set(vertices).size !== 3 || vertices.some((vertex) => !Number.isInteger(vertex) || vertex < 0 || vertex >= outline.length)) {
      errors.push("A cota por três pontos precisa de três vértices diferentes do contorno.");
    } else if (elevation.points.some((point) => !Number.isFinite(point.elevation))) {
      errors.push("Informe a cota dos três vértices.");
    }
  } else {
    if (!Number.isFinite(elevation.elevation)) errors.push("Informe a cota de projeto.");

    if (elevation.mode === "tilt" && (!Number.isFinite(elevation.percent) || !Number.isFinite(elevation.direction))) errors.push("Informe a declividade e a direção da plataforma inclinada.");
  }

  return { errors, warnings };
}

/** Plano de projeto da plataforma (null se os três pontos estão alinhados). */
export function platformPlane(platform: CadPlatform, unitsPerMeter: number): PlatformPlane | null {
  const outline = normalizeOutline(platform.outline);
  const elevation = platform.elevation;
  const reference = outline[0] ?? { x: 0, y: 0 };

  if (elevation.mode === "flat") return { reference, elevation: elevation.elevation, gradientX: 0, gradientY: 0 };

  if (elevation.mode === "tilt") {
    const slope = elevation.percent / 100;
    const angle = visualDegreesToWorldRadians(elevation.direction);

    // `visualDegreesToWorldRadians` já considera o Y do mundo para baixo.
    return { reference, elevation: elevation.elevation, gradientX: slope * Math.cos(angle), gradientY: slope * Math.sin(angle) };
  }

  const [a, b, c] = elevation.points.map((point) => ({ ...(outline[point.vertex] ?? reference), z: point.elevation }));

  return a === undefined || b === undefined || c === undefined ? null : planeFromPoints(a, b, c, unitsPerMeter);
}

const toSlope = (settings: PlatformSlopeSettings): PlatformSlope => ({
  ratio: settings.ratio,
  ...(settings.benchEvery !== undefined && settings.benchWidth !== undefined ? { bench: { every: settings.benchEvery, width: settings.benchWidth } } : {})
});

export type PlatformReport = Readonly<{
  name: string;
  // Pontos do terreno usados e triângulos.
  terrainPoints: number;
  // m² e m.
  area: number;
  perimeter: number;
  minElevation: number;
  maxElevation: number;
  // Volumes (m³) de toda a obra e só da plataforma; taludes = total − plataforma.
  total: SurfaceVolumeResult;
  platform: SurfaceVolumeResult;
  slopeCut: number;
  slopeFill: number;
  fillFactor: number;
  // Aterro vezes o fator e o saldo de material (corte − aterro corrigido): positivo = sobra, negativo = falta.
  correctedFill: number;
  balance: number;
  maxCutHeight: number;
  maxFillHeight: number;
  // Comprimento (m) das linhas de pé e de crista.
  daylightLength: number;
  resolution: number;
  cutSlope: string;
  fillSlope: string;
  open: boolean;
}>;

export type PlatformPlan = Readonly<{
  report: PlatformReport | null;
  entities: ReadonlyArray<CadEntity>;
  // Chaves das camadas usadas por `entities` (veja `PLATFORM_LAYERS`).
  usedLayers: ReadonlyArray<string>;
  warnings: ReadonlyArray<string>;
}>;

export const PLATFORM_FILL_LAYER_ID = "layer_platform_fill_toe";
export const PLATFORM_CUT_LAYER_ID = "layer_platform_cut_crest";
export const PLATFORM_BENCH_LAYER_ID = "layer_platform_benches";
export const PLATFORM_TICK_LAYER_ID = "layer_platform_ticks";
export const PLATFORM_CONTOUR_LAYER_ID = "layer_platform_contours";
export const PLATFORM_TABLE_LAYER_ID = "layer_platform_table";

type LayerSpec = Readonly<{ id: string; name: string; color: string; lineThickness?: number }>;

export const PLATFORM_LAYERS: Readonly<Record<string, LayerSpec>> = {
  [PLATFORM_FILL_LAYER_ID]: { id: PLATFORM_FILL_LAYER_ID, name: "PLATAFORMA_PE_ATERRO", color: "#4ade80", lineThickness: 2 },
  [PLATFORM_CUT_LAYER_ID]: { id: PLATFORM_CUT_LAYER_ID, name: "PLATAFORMA_CRISTA_CORTE", color: "#f87171", lineThickness: 2 },
  [PLATFORM_BENCH_LAYER_ID]: { id: PLATFORM_BENCH_LAYER_ID, name: "PLATAFORMA_BERMAS", color: "#fbbf24", lineThickness: 1 },
  [PLATFORM_TICK_LAYER_ID]: { id: PLATFORM_TICK_LAYER_ID, name: "PLATAFORMA_TRACOS", color: "#94a3b8", lineThickness: 1 },
  [PLATFORM_CONTOUR_LAYER_ID]: { id: PLATFORM_CONTOUR_LAYER_ID, name: "PLATAFORMA_CURVAS", color: "#38bdf8", lineThickness: 1 },
  [PLATFORM_TABLE_LAYER_ID]: { id: PLATFORM_TABLE_LAYER_ID, name: "PLATAFORMA_QUADRO", color: "#e2e8f0" }
};

/** Garante as camadas das plataformas (por id ou por nome) e devolve o id usado de cada uma. */
export function ensurePlatformLayers(document: CadDocument, ids: ReadonlyArray<string>): Readonly<{ document: CadDocument; layerIds: Readonly<Record<string, string>> }> {
  const layers: CadLayer[] = [...document.layers];
  const layerIds: Record<string, string> = {};

  for (const id of ids) {
    const spec = PLATFORM_LAYERS[id];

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

const fixed = (value: number, decimals = 2): string => {
  const text = value.toFixed(decimals);

  return (Number(text) === 0 ? (0).toFixed(decimals) : text).replace(".", ",");
};

const slopeText = (slope: PlatformSlopeSettings): string => {
  const base = `${fixed(slope.ratio, slope.ratio % 1 === 0 ? 0 : 2)}H:1V`;

  return slope.benchEvery !== undefined && slope.benchWidth !== undefined && slope.benchWidth > 0 ? `${base} com berma de ${fixed(slope.benchWidth, 1)} m a cada ${fixed(slope.benchEvery, 1)} m` : base;
};

const lineLength = (line: PlatformLine): number => {
  const points = line.closed ? [...line.points, line.points[0]!] : line.points;
  let sum = 0;

  for (let i = 0; i + 1 < points.length; i++) sum += Math.hypot(points[i + 1]!.x - points[i]!.x, points[i + 1]!.y - points[i]!.y);

  return sum;
};

/** Calcula a plataforma contra o terreno e monta as entidades do desenho, sem alterar o documento. */
export function planPlatform(document: CadDocument, platform: CadPlatform, options: { idPrefix?: string; progress?: ProgressReporter } = {}): PlatformPlan {
  const progress = options.progress ?? NO_PROGRESS;
  const empty: PlatformPlan = { report: null, entities: [], usedLayers: [], warnings: [] };
  const validation = validatePlatform(platform);

  if (validation.errors.length > 0) return { ...empty, warnings: [...validation.errors] };

  const warnings: string[] = [...validation.warnings];
  const upm = convertUnit(1, "m", document.units);
  const outline = normalizeOutline(platform.outline);
  const plane = platformPlane(platform, upm);

  if (plane === null) return { ...empty, warnings: [...warnings, "Os três vértices da cota estão alinhados: não definem um plano."] };

  progress("Lendo os pontos do terreno", 0.02);
  const source = collectTerrainSource(document, undefined, platform.surface);

  if (source.vertices.length < 3) return { ...empty, warnings: [...warnings, "O terreno precisa de pelo menos 3 pontos com cota (revise as camadas escolhidas)."] };

  progress("Triangulando o terreno", 0.08);
  const terrain = analyzeTerrain(source, {});

  warnings.push(...terrain.report.warnings);

  if (terrain.surface.triangleIds.length === 0) return { ...empty, warnings: [...warnings, "O terreno não tem triângulos."] };

  progress("Calculando a plataforma e os taludes", 0.3);
  const locator = createSurfaceLocator(terrain.surface);
  const grading: PlatformGrading = gradePlatform({
    outline,
    plane,
    cut: toSlope(platform.cut),
    fill: toSlope(platform.fill),
    terrain: (point) => locator.elevationAt(point),
    unitsPerMeter: upm,
    resolution: platform.resolution,
    maxReach: platform.maxReach,
    terrainBounds: tinSurfaceBounds(terrain.surface)
  });
  const { stats } = grading;

  if (stats.resolution > platform.resolution * 1.001) warnings.push(`A malha passaria do limite de nós: a resolução subiu de ${fixed(platform.resolution)} m para ${fixed(stats.resolution)} m.`);
  if (stats.openByReach) warnings.push(`Há talude que passa do alcance máximo de ${fixed(platform.maxReach, 0)} m sem encontrar o terreno: o volume está subestimado.`);
  if (stats.openByBorder) warnings.push("O talude chega à borda da malha de cálculo sem encontrar o terreno.");
  if (stats.openByTerrain) warnings.push("O talude passa da área levantada: falta terreno para fechá-lo e o volume está subestimado.");
  if (stats.platformWithoutTerrain > 0) warnings.push(`${stats.platformWithoutTerrain} ponto(s) da malha na plataforma ficam fora do levantamento: o volume ali não foi calculado.`);

  progress("Somando os volumes de corte e aterro", 0.75);
  const areaScale = 1 / (upm * upm);
  const total = surfaceVolume(terrain.surface, grading.surface, { areaScale });
  const platformOnly = surfaceVolume(terrain.surface, grading.surface, { region: outline, areaScale });
  const fillFactor = platform.fillFactor ?? 1;
  const elevations = outline.map((_, index) => plane.elevation + (plane.gradientX * (outline[index]!.x - plane.reference.x) + plane.gradientY * (outline[index]!.y - plane.reference.y)) / upm);
  const daylightLength = grading.daylight.reduce((sum, line) => sum + lineLength(line), 0) / upm;
  const report: PlatformReport = {
    name: platform.name,
    terrainPoints: source.vertices.length,
    area: Math.abs(polygonSignedArea(outline)) / (upm * upm),
    perimeter: outlineLength(outline) / upm,
    minElevation: Math.min(...elevations),
    maxElevation: Math.max(...elevations),
    total,
    platform: platformOnly,
    slopeCut: Math.max(0, total.cut - platformOnly.cut),
    slopeFill: Math.max(0, total.fill - platformOnly.fill),
    fillFactor,
    correctedFill: total.fill * fillFactor,
    balance: total.cut - total.fill * fillFactor,
    maxCutHeight: stats.maxCutHeight,
    maxFillHeight: stats.maxFillHeight,
    daylightLength,
    resolution: stats.resolution,
    cutSlope: slopeText(platform.cut),
    fillSlope: slopeText(platform.fill),
    open: stats.openByReach || stats.openByBorder || stats.openByTerrain
  };

  progress("Montando o desenho da plataforma", 0.9);
  const prefix = options.idPrefix ?? platform.id;
  const entities: CadEntity[] = [];
  const used = new Set<string>();
  let counter = 0;
  const nextId = (kind: string): string => `${prefix}:${kind}${++counter}`;
  const tolerance = Math.max(upm * 0.02, 1e-9);
  const textHeight = platform.drawing.textHeight ?? convertUnit(25, "cm", document.units);

  for (const line of grading.daylight) {
    const points = simplifyContour(line.points, line.closed, tolerance);

    if (points.length < 2) continue;

    const layer = line.kind === "fill" ? PLATFORM_FILL_LAYER_ID : PLATFORM_CUT_LAYER_ID;

    entities.push({ id: nextId("l"), type: "polyline", layerId: layer, points, closed: line.closed });
    used.add(layer);
  }

  if (platform.drawing.benches) {
    for (const line of grading.benches) {
      const points = simplifyContour(line.points, line.closed, tolerance);

      if (points.length < 2) continue;

      entities.push({ id: nextId("b"), type: "polyline", layerId: PLATFORM_BENCH_LAYER_ID, points, closed: line.closed });
      used.add(PLATFORM_BENCH_LAYER_ID);
    }
  }

  if (platform.drawing.ticks) {
    for (const tick of platformSlopeTicks(grading.daylight, outline, platform.drawing.tickSpacing * upm)) {
      entities.push({ id: nextId("t"), type: "line", layerId: PLATFORM_TICK_LAYER_ID, start: tick.from, end: tick.to });
      used.add(PLATFORM_TICK_LAYER_ID);
    }
  }

  if (platform.drawing.contourInterval > 0) {
    const interval = platform.drawing.contourInterval;

    for (const line of generateContours(grading.design, { interval })) {
      const points = simplifyContour(line.points, line.closed, tolerance);

      if (points.length < 2) continue;

      entities.push({ id: nextId("c"), type: "polyline", layerId: PLATFORM_CONTOUR_LAYER_ID, points, closed: line.closed, elevation: line.elevation });
      used.add(PLATFORM_CONTOUR_LAYER_ID);

      // Rótulo nas curvas mestras (a cada 5 equidistâncias).
      if (Math.abs(line.elevation / (interval * 5) - Math.round(line.elevation / (interval * 5))) < 1e-6) {
        const middle = points[Math.floor(points.length / 2)]!;
        const label: TextEntity = { id: nextId("x"), type: "text", layerId: PLATFORM_CONTOUR_LAYER_ID, position: middle, content: fixed(line.elevation), height: textHeight * 0.6, horizontalAlign: "center", verticalAlign: "middle" };

        entities.push(label);
      }
    }
  }

  if (platform.drawing.table) {
    const bounds = tinSurfaceBounds(grading.design) ?? tinSurfaceBounds(grading.surface);
    const origin = platform.drawing.tableOrigin ?? { x: (bounds?.maxX ?? Math.max(...outline.map((point) => point.x))) + textHeight * 4, y: bounds?.minY ?? Math.min(...outline.map((point) => point.y)) };
    const levels = report.minElevation === report.maxElevation ? `${fixed(report.minElevation)} m` : `${fixed(report.minElevation)} a ${fixed(report.maxElevation)} m (inclinada)`;
    const lines = [
      `PLATAFORMA ${platform.name.toUpperCase()}`,
      `Cota de projeto: ${levels}`,
      `Área: ${fixed(report.area)} m²  ·  perímetro: ${fixed(report.perimeter)} m`,
      `Talude de corte ${report.cutSlope}  ·  aterro ${report.fillSlope}`,
      `CORTE: ${fixed(total.cut)} m³  (plataforma ${fixed(platformOnly.cut)} · taludes ${fixed(report.slopeCut)})`,
      `ATERRO: ${fixed(total.fill)} m³  (plataforma ${fixed(platformOnly.fill)} · taludes ${fixed(report.slopeFill)})`,
      `SALDO (aterro − corte): ${fixed(total.net)} m³`,
      ...(fillFactor !== 1 ? [`Aterro corrigido (fator ${fixed(fillFactor)}): ${fixed(report.correctedFill)} m³  ·  ${report.balance >= 0 ? "sobra" : "falta"} de ${fixed(Math.abs(report.balance))} m³`] : []),
      `Altura máxima: corte ${fixed(report.maxCutHeight)} m  ·  aterro ${fixed(report.maxFillHeight)} m`,
      ...(report.open ? ["ATENÇÃO: há talude que não encontra o terreno (volume subestimado)."] : [])
    ];

    entities.push({ id: nextId("q"), type: "text", layerId: PLATFORM_TABLE_LAYER_ID, position: origin, content: lines.join("\n"), height: textHeight, horizontalAlign: "left", verticalAlign: "top" });
    used.add(PLATFORM_TABLE_LAYER_ID);
  }

  return { report, entities, usedLayers: [...used], warnings };
}

const withPlatforms = (document: CadDocument, platforms: ReadonlyArray<CadPlatform> | undefined): CadDocument => {
  const { platforms: _platforms, ...rest } = document;

  return platforms === undefined || platforms.length === 0 ? rest : { ...rest, platforms };
};

const ownedBy = (entities: ReadonlyArray<CadEntity>, platformId: string): ReadonlyArray<CadEntity> => {
  const prefix = `${platformId}:`;

  return entities.filter((entity) => !entity.id.startsWith(prefix));
};

/**
 * Grava a definição da plataforma e, quando vier o plano, redesenha os resultados dela (linhas de pé e crista,
 * bermas, traços, curvas e quadro): um único desfazer. Sem plano, só a definição muda.
 */
export class SavePlatformCommand implements CadCommand {
  readonly type = "SavePlatformCommand";
  readonly description = "Saves a grading platform and its drawings.";
  private snapshot: Pick<CadDocument, "layers" | "entities" | "platforms"> | null = null;

  constructor(readonly platform: CadPlatform, readonly plan: PlatformPlan | null = null) {}

  get id(): string {
    return `cmd_save_platform_${this.platform.id}`;
  }

  execute(document: CadDocument): CadDocument {
    this.snapshot = { layers: document.layers, entities: document.entities, ...(document.platforms !== undefined ? { platforms: document.platforms } : {}) };

    const current = document.platforms ?? [];
    const platforms = current.some((item) => item.id === this.platform.id) ? current.map((item) => (item.id === this.platform.id ? this.platform : item)) : [...current, this.platform];

    if (this.plan === null) return withPlatforms(document, platforms);

    const { document: prepared, layerIds } = ensurePlatformLayers(document, this.plan.usedLayers);
    const added = this.plan.entities.map((entity) => ({ ...entity, layerId: layerIds[entity.layerId] ?? entity.layerId }));

    return withPlatforms({ ...prepared, entities: [...ownedBy(prepared.entities, this.platform.id), ...added] }, platforms);
  }

  undo(document: CadDocument): CadDocument {
    if (this.snapshot === null) return document;

    return withPlatforms({ ...document, layers: this.snapshot.layers, entities: this.snapshot.entities }, this.snapshot.platforms);
  }
}

/** Apaga a plataforma e o que foi desenhado por ela. */
export class RemovePlatformCommand implements CadCommand {
  readonly type = "RemovePlatformCommand";
  readonly description = "Removes a grading platform and its drawings.";
  private snapshot: Pick<CadDocument, "entities" | "platforms"> | null = null;

  constructor(readonly platformId: string) {}

  get id(): string {
    return `cmd_remove_platform_${this.platformId}`;
  }

  execute(document: CadDocument): CadDocument {
    this.snapshot = { entities: document.entities, ...(document.platforms !== undefined ? { platforms: document.platforms } : {}) };

    return withPlatforms({ ...document, entities: ownedBy(document.entities, this.platformId) }, (document.platforms ?? []).filter((item) => item.id !== this.platformId));
  }

  undo(document: CadDocument): CadDocument {
    if (this.snapshot === null) return document;

    return withPlatforms({ ...document, entities: this.snapshot.entities }, this.snapshot.platforms);
  }
}
