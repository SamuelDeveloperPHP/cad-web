import {
  buildTin,
  convertUnit,
  generateContours,
  getRectangleCorners,
  pointInPolygon,
  simplifyContour,
  surfaceDifferenceVertices,
  surfaceVolume,
  tinTriangle,
  createSurfaceLocator,
  type Point2D,
  type SurfaceVolumeResult,
  type TinSurface
} from "@cad-web/cad-geometry";
import type { CadCommand, CadDocument, CadEntity, CadLayer, TextEntity } from "./index";
import { analyzeTerrain, breaklineEntityIds, collectTerrainSource, type TerrainFilters } from "./survey";

/**
 * Volume entre duas superfícies do levantamento (terreno × terreno, terreno × plataforma): cada superfície é o
 * conjunto de pontos com cota de algumas camadas (mais as linhas de quebra, se pedido). O cálculo é exato
 * (sobreposição das duas malhas, `surfaceVolume`); o resultado vira um quadro de texto, curvas de espessura
 * (aterro e corte) e o contorno da área, tudo num único desfazer.
 */

export type SurfaceSource = Readonly<{
  // Camadas cujos pontos com cota formam a superfície; vazio = todos os pontos do desenho.
  layerIds: ReadonlyArray<string>;
  // Usa também as linhas de quebra do desenho.
  breaklines: boolean;
}>;

export type SurfaceVolumeRequest = Readonly<{
  // Superfície de referência (a "de antes") e a comparada (a "de depois"). Corte = base acima da comparada.
  base: SurfaceSource;
  compare: SurfaceSource;
  baseName: string;
  compareName: string;
  filters?: TerrainFilters;
  // Polilinha fechada ou retângulo que limita a área; sem ele vale a área comum às duas superfícies.
  regionEntityId?: string;
  // Equidistância (m) das curvas de espessura; 0 = não desenha.
  isopachInterval: number;
  drawTable: boolean;
  // Canto superior esquerdo do quadro; por padrão, à direita da área calculada.
  origin?: Point2D;
  // Altura do texto (unidade do desenho); por padrão 25 cm de texto (2,5 mm de papel a 1:100).
  textHeight?: number;
  idPrefix: string;
}>;

export type SurfaceVolumeReport = Readonly<{
  baseName: string;
  compareName: string;
  basePoints: number;
  comparePoints: number;
  // Área e volumes em m² e m³ (já convertidos da unidade do desenho).
  result: SurfaceVolumeResult;
  region: boolean;
  isopachInterval: number;
}>;

export type SurfaceVolumePlan = Readonly<{
  report: SurfaceVolumeReport | null;
  entities: ReadonlyArray<CadEntity>;
  usedLayers: ReadonlyArray<string>;
  warnings: ReadonlyArray<string>;
}>;

export const SURFACE_TABLE_LAYER_ID = "layer_surface_volume_table";
export const SURFACE_CUT_LAYER_ID = "layer_surface_volume_cut";
export const SURFACE_FILL_LAYER_ID = "layer_surface_volume_fill";
export const SURFACE_ZERO_LAYER_ID = "layer_surface_volume_zero";
export const SURFACE_REGION_LAYER_ID = "layer_surface_volume_region";

type LayerSpec = Readonly<{ id: string; name: string; color: string; lineThickness?: number }>;

const SURFACE_LAYERS: Readonly<Record<string, LayerSpec>> = {
  [SURFACE_TABLE_LAYER_ID]: { id: SURFACE_TABLE_LAYER_ID, name: "VOLUME_SUPERFICIES", color: "#e2e8f0" },
  [SURFACE_CUT_LAYER_ID]: { id: SURFACE_CUT_LAYER_ID, name: "ESPESSURA_CORTE", color: "#f87171", lineThickness: 1 },
  [SURFACE_FILL_LAYER_ID]: { id: SURFACE_FILL_LAYER_ID, name: "ESPESSURA_ATERRO", color: "#4ade80", lineThickness: 1 },
  [SURFACE_ZERO_LAYER_ID]: { id: SURFACE_ZERO_LAYER_ID, name: "ESPESSURA_ZERO", color: "#fbbf24", lineThickness: 2 },
  [SURFACE_REGION_LAYER_ID]: { id: SURFACE_REGION_LAYER_ID, name: "VOLUME_AREA", color: "#94a3b8", lineThickness: 1 }
};

const GENERATED_LAYER_IDS = Object.keys(SURFACE_LAYERS);

/** Garante as camadas do volume entre superfícies (por id ou por nome) e devolve o id usado de cada uma. */
export function ensureSurfaceVolumeLayers(document: CadDocument, ids: ReadonlyArray<string>): Readonly<{ document: CadDocument; layerIds: Readonly<Record<string, string>> }> {
  const layers: CadLayer[] = [...document.layers];
  const layerIds: Record<string, string> = {};

  for (const id of ids) {
    const spec = SURFACE_LAYERS[id];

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

export type SurveyPointLayer = Readonly<{ id: string; name: string; count: number }>;

/** Camadas que têm pontos com cota (as candidatas a superfície), da mais para a menos populosa. */
export function surveyPointLayers(document: CadDocument): SurveyPointLayer[] {
  const counts = new Map<string, number>();

  for (const entity of document.entities) {
    if (entity.type === "point" && entity.elevation !== undefined) counts.set(entity.layerId, (counts.get(entity.layerId) ?? 0) + 1);
  }

  return [...counts.entries()]
    .map(([id, count]) => ({ id, name: document.layers.find((layer) => layer.id === id)?.name ?? id, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** Ids das entidades que formam a superfície descrita (pontos das camadas, mais as linhas de quebra). */
function sourceEntityIds(document: CadDocument, source: SurfaceSource): string[] | undefined {
  if (source.layerIds.length === 0 && !source.breaklines) return undefined;

  const layers = new Set(source.layerIds);
  const ids = document.entities.filter((entity) => entity.type === "point" && (layers.size === 0 || layers.has(entity.layerId))).map((entity) => entity.id);

  return source.breaklines ? [...ids, ...breaklineEntityIds(document)] : ids;
}

/** Polígono da região: polilinha com 3 ou mais pontos ou retângulo. */
export function regionPolygon(entity: CadEntity | undefined): Point2D[] | null {
  if (entity === undefined) return null;
  if (entity.type === "polyline" && entity.points.length >= 3) return [...entity.points];
  if (entity.type === "rectangle") return [...getRectangleCorners(entity)];

  return null;
}

const rounded = (value: number, decimals = 2): string => {
  const text = value.toFixed(decimals);

  return (Number(text) === 0 ? (0).toFixed(decimals) : text).replace(".", ",");
};

/** Calcula o volume entre as superfícies e monta as entidades (sem alterar o desenho). */
export function planSurfaceVolume(document: CadDocument, request: SurfaceVolumeRequest): SurfaceVolumePlan {
  const warnings: string[] = [];
  const filters = request.filters ?? {};
  const baseSource = collectTerrainSource(document, sourceEntityIds(document, request.base));
  const compareSource = collectTerrainSource(document, sourceEntityIds(document, request.compare));
  const empty: SurfaceVolumePlan = { report: null, entities: [], usedLayers: [], warnings };

  if (baseSource.vertices.length < 3) return { ...empty, warnings: ["A superfície de referência precisa de pelo menos 3 pontos com cota."] };
  if (compareSource.vertices.length < 3) return { ...empty, warnings: ["A superfície comparada precisa de pelo menos 3 pontos com cota."] };

  const base = analyzeTerrain(baseSource, filters);
  const compare = analyzeTerrain(compareSource, filters);

  warnings.push(...base.report.warnings.map((text) => `Referência: ${text}`), ...compare.report.warnings.map((text) => `Comparada: ${text}`));

  if (base.surface.triangleIds.length === 0) return { ...empty, warnings: [...warnings, "A superfície de referência não tem triângulos (revise os filtros)."] };
  if (compare.surface.triangleIds.length === 0) return { ...empty, warnings: [...warnings, "A superfície comparada não tem triângulos (revise os filtros)."] };

  const sameSet = baseSource.vertices.length === compareSource.vertices.length && baseSource.entityIds.every((id, index) => id === compareSource.entityIds[index]);

  if (sameSet) warnings.push("As duas superfícies usam os mesmos pontos: o volume é zero. Escolha camadas diferentes.");

  let region: Point2D[] | null = null;

  if (request.regionEntityId !== undefined) {
    region = regionPolygon(document.entities.find((entity) => entity.id === request.regionEntityId));

    if (region === null) return { ...empty, warnings: [...warnings, "A área precisa ser uma polilinha com 3 ou mais pontos ou um retângulo."] };
  }

  const perMeter = convertUnit(1, "m", document.units);
  const result = surfaceVolume(base.surface, compare.surface, { ...(region !== null ? { region } : {}), areaScale: 1 / (perMeter * perMeter) });

  if (result.area <= 0) warnings.push("As duas superfícies não se sobrepõem na área escolhida.");

  const report: SurfaceVolumeReport = { baseName: request.baseName, compareName: request.compareName, basePoints: baseSource.vertices.length, comparePoints: compareSource.vertices.length, result, region: region !== null, isopachInterval: request.isopachInterval };
  const entities: CadEntity[] = [];
  const used = new Set<string>();
  let counter = 0;
  const nextId = (kind: string): string => `${request.idPrefix}:${kind}${++counter}`;
  const textHeight = request.textHeight ?? convertUnit(25, "cm", document.units);

  if (region !== null) {
    entities.push({ id: nextId("a"), type: "polyline", layerId: SURFACE_REGION_LAYER_ID, points: region, closed: true });
    used.add(SURFACE_REGION_LAYER_ID);
  }

  if (request.isopachInterval > 0) {
    const isopachs = isopachLines(base.surface, compare.surface, region, request.isopachInterval);
    const tolerance = convertUnit(2, "cm", document.units);

    for (const line of isopachs) {
      const points = simplifyContour(line.points, line.closed, tolerance);

      if (points.length < 2) continue;

      const layer = line.elevation > 1e-9 ? SURFACE_FILL_LAYER_ID : line.elevation < -1e-9 ? SURFACE_CUT_LAYER_ID : SURFACE_ZERO_LAYER_ID;

      entities.push({ id: nextId("e"), type: "polyline", layerId: layer, points, closed: line.closed });
      used.add(layer);

      const middle = points[Math.floor(points.length / 2)]!;
      const label: TextEntity = {
        id: nextId("t"),
        type: "text",
        layerId: layer,
        position: middle,
        content: `${line.elevation > 0 ? "+" : ""}${rounded(line.elevation)}`,
        height: textHeight * 0.6,
        horizontalAlign: "center",
        verticalAlign: "middle"
      };

      entities.push(label);
    }
  }

  if (request.drawTable) {
    const bounds = planBounds(compare.surface, region);
    const origin = request.origin ?? { x: bounds.maxX + textHeight * 4, y: bounds.minY };
    const lines = [
      "VOLUME ENTRE SUPERFÍCIES",
      `Referência: ${request.baseName} (${report.basePoints} pontos)`,
      `Comparada: ${request.compareName} (${report.comparePoints} pontos)`,
      region !== null ? "Limitado à área escolhida" : "Área comum às duas superfícies",
      `Área: ${rounded(result.area)} m²  (corte ${rounded(result.cutArea)} m² · aterro ${rounded(result.fillArea)} m²)`,
      `CORTE (referência acima): ${rounded(result.cut)} m³   espessura máx. ${rounded(result.maxCut)} m`,
      `ATERRO (comparada acima): ${rounded(result.fill)} m³   espessura máx. ${rounded(result.maxFill)} m`,
      `SALDO (aterro − corte): ${rounded(result.net)} m³`
    ];

    entities.push({ id: nextId("q"), type: "text", layerId: SURFACE_TABLE_LAYER_ID, position: origin, content: lines.join("\n"), height: textHeight, horizontalAlign: "left", verticalAlign: "top" });
    used.add(SURFACE_TABLE_LAYER_ID);
  }

  return { report, entities, usedLayers: [...used], warnings };
}

function planBounds(surface: TinSurface, region: ReadonlyArray<Point2D> | null): Readonly<{ minX: number; maxX: number; minY: number; maxY: number }> {
  const points: Point2D[] = region !== null ? [...region] : [];

  if (region === null) {
    for (const id of surface.triangleIds) points.push(...tinTriangle(surface.tin, id));
  }

  return {
    minX: Math.min(...points.map((p) => p.x)),
    maxX: Math.max(...points.map((p) => p.x)),
    minY: Math.min(...points.map((p) => p.y)),
    maxY: Math.max(...points.map((p) => p.y))
  };
}

/** Curvas de nível da diferença (comparada − referência), onde as duas superfícies existem. */
function isopachLines(base: TinSurface, compare: TinSurface, region: ReadonlyArray<Point2D> | null, interval: number) {
  const vertices = surfaceDifferenceVertices(base, compare);

  if (vertices.length < 3) return [];

  const tin = buildTin(vertices, { duplicateTolerance: 1e-9 });
  const baseLocator = createSurfaceLocator(base);
  const compareLocator = createSurfaceLocator(compare);
  const triangleIds: number[] = [];
  const count = tin.triangles.length / 3;

  for (let t = 0; t < count; t++) {
    const [a, b, c] = tinTriangle(tin, t);
    const centroid = { x: (a.x + b.x + c.x) / 3, y: (a.y + b.y + c.y) / 3 };

    if (baseLocator.elevationAt(centroid) === null || compareLocator.elevationAt(centroid) === null) continue;
    if (region !== null && !pointInPolygon(centroid, region)) continue;

    triangleIds.push(t);
  }

  return generateContours({ tin, triangleIds: Uint32Array.from(triangleIds) }, { interval });
}

/**
 * Acrescenta o quadro, as curvas de espessura e o contorno ao desenho com um único desfazer. Com `replace`, antes
 * remove o que já existe nas camadas do volume entre superfícies (refazer com outros parâmetros).
 */
export class GenerateSurfaceVolumeCommand implements CadCommand {
  readonly type = "GenerateSurfaceVolumeCommand";
  readonly description = "Draws the volume between two surfaces.";
  private snapshot: Pick<CadDocument, "layers" | "entities"> | null = null;

  constructor(readonly plan: SurfaceVolumePlan, readonly replace: boolean) {}

  get id(): string {
    return `cmd_surface_volume_${this.plan.entities[0]?.id ?? "empty"}`;
  }

  execute(document: CadDocument): CadDocument {
    this.snapshot = { layers: document.layers, entities: document.entities };
    const { document: prepared, layerIds } = ensureSurfaceVolumeLayers(document, this.plan.usedLayers);
    let entities = prepared.entities;

    if (this.replace) {
      const generated = new Set(GENERATED_LAYER_IDS);

      for (const layer of prepared.layers) {
        for (const spec of GENERATED_LAYER_IDS) {
          if (layer.name.toLowerCase() === SURFACE_LAYERS[spec]!.name.toLowerCase()) generated.add(layer.id);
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
