import {
  COORDINATE_COLUMNS, viewportOutlineIsValid, IMAGE_FORMATS, isValidXrefSource, xrefNameError, type CadXrefDefinition, type CadImageDefinition, type CadAlignment, type CadPlatform, type CadTraverse, isLineType, isValidGeoReference, type BlockDefinition, type CadDocument, type CadEntity, type CadLayout, type DimensionStyle, type GeoReference } from "@cad-web/cad-core";

export const CAD_IO_APPLICATION = "CAD-WEB";
export const CAD_IO_SCHEMA_VERSION = "1.0.0";

export type CadJsonLayer = Readonly<{
  id: string;
  name: string;
  color: string;
  visible: boolean;
  locked: boolean;
  opacity?: number;
  order: number;
}>;

export type CadJsonDocument = Readonly<{
  schemaVersion: string;
  application: typeof CAD_IO_APPLICATION;
  id: string;
  unit: CadDocument["units"];
  displayUnit?: string;
  precision: number;
  metadata: Readonly<Record<string, unknown>>;
  layers: ReadonlyArray<CadJsonLayer>;
  activeLayerId: string;
  dimensionStyles?: ReadonlyArray<DimensionStyle>;
  activeDimensionStyleId?: string;
  // Definições de bloco (opcional: documentos sem blocos não trazem o campo).
  blocks?: ReadonlyArray<BlockDefinition>;
  // Exibição dos atributos (ATTDISP); ausente = "normal".
  attributeDisplay?: CadDocument["attributeDisplay"];
  // Layouts (espaço de papel); documentos sem layouts não trazem o campo.
  layouts?: ReadonlyArray<CadLayout>;
  // Georreferência UTM do (0,0) do desenho; ausente = desenho local.
  georeference?: GeoReference;
  // Alinhamentos (eixos de projeto); documentos sem nenhum não trazem o campo.
  alignments?: ReadonlyArray<CadAlignment>;
  // Plataformas de terraplanagem; documentos sem nenhuma não trazem o campo.
  platforms?: ReadonlyArray<CadPlatform>;
  // Poligonais topográficas; documentos sem nenhuma não trazem o campo.
  traverses?: ReadonlyArray<CadTraverse>;
  // Arquivos de imagem usados pelas imagens do desenho (só a referência; os pixels ficam no repositório de arquivos).
  images?: ReadonlyArray<CadImageDefinition>;
  // Referências externas (só a ligação com o desenho de origem; a geometria vem da origem e nunca é gravada aqui).
  xrefs?: ReadonlyArray<CadXrefDefinition>;
  entities: ReadonlyArray<CadEntity>;
}>;

export type CadJsonExportOptions = Readonly<{
  precision?: number;
  pretty?: boolean;
}>;

export class CadIoValidationError extends Error {
  constructor(
    message: string,
    readonly path: string
  ) {
    super(`${message} at ${path}`);
    this.name = "CadIoValidationError";
  }
}

export function toCadJsonDocument(document: CadDocument, options: CadJsonExportOptions = {}): CadJsonDocument {
  validateCadDocument(document);

  return {
    schemaVersion: CAD_IO_SCHEMA_VERSION,
    application: CAD_IO_APPLICATION,
    id: document.id,
    unit: document.units,
    ...(document.displayUnit ? { displayUnit: document.displayUnit } : {}),
    precision: options.precision ?? 3,
    metadata: {},
    layers: document.layers,
    activeLayerId: document.activeLayerId,
    dimensionStyles: document.dimensionStyles,
    activeDimensionStyleId: document.activeDimensionStyleId,
    ...(document.blocks !== undefined && document.blocks.length > 0 ? { blocks: document.blocks } : {}),
    ...(document.attributeDisplay !== undefined ? { attributeDisplay: document.attributeDisplay } : {}),
    ...(document.layouts !== undefined && document.layouts.length > 0 ? { layouts: document.layouts } : {}),
    ...(document.georeference !== undefined ? { georeference: document.georeference } : {}),
    ...(document.alignments !== undefined && document.alignments.length > 0 ? { alignments: document.alignments } : {}),
    ...(document.platforms !== undefined && document.platforms.length > 0 ? { platforms: document.platforms } : {}),
    ...(document.traverses !== undefined && document.traverses.length > 0 ? { traverses: document.traverses } : {}),
    ...(document.images !== undefined && document.images.length > 0 ? { images: document.images } : {}),
    ...(document.xrefs !== undefined && document.xrefs.length > 0 ? { xrefs: document.xrefs } : {}),
    entities: document.entities
  };
}

export function serializeCadDocument(document: CadDocument, options: CadJsonExportOptions = {}): string {
  return Array.from(createCadJsonChunks(document, options)).join("");
}

export function* createCadJsonChunks(
  document: CadDocument,
  options: CadJsonExportOptions = {}
): Iterable<string> {
  const nativeDocument = toCadJsonDocument(document, options);
  const indent = options.pretty === false ? "" : "  ";
  const newline = options.pretty === false ? "" : "\n";
  const separator = options.pretty === false ? "," : ",\n";
  const entityPrefix = options.pretty === false ? "" : "  ";

  yield `{${newline}`;
  yield `${indent}"schemaVersion": ${JSON.stringify(nativeDocument.schemaVersion)}${separator}`;
  yield `${indent}"application": ${JSON.stringify(nativeDocument.application)}${separator}`;
  yield `${indent}"id": ${JSON.stringify(nativeDocument.id)}${separator}`;
  yield `${indent}"unit": ${JSON.stringify(nativeDocument.unit)}${separator}`;
  yield `${indent}"precision": ${JSON.stringify(nativeDocument.precision)}${separator}`;
  yield `${indent}"metadata": ${JSON.stringify(nativeDocument.metadata)}${separator}`;
  yield `${indent}"layers": ${JSON.stringify(nativeDocument.layers)}${separator}`;
  yield `${indent}"activeLayerId": ${JSON.stringify(nativeDocument.activeLayerId)}${separator}`;
  if (nativeDocument.dimensionStyles) {
    yield `${indent}"dimensionStyles": ${JSON.stringify(nativeDocument.dimensionStyles)}${separator}`;
  }
  if (nativeDocument.activeDimensionStyleId) {
    yield `${indent}"activeDimensionStyleId": ${JSON.stringify(nativeDocument.activeDimensionStyleId)}${separator}`;
  }
  if (nativeDocument.blocks) {
    yield `${indent}"blocks": ${JSON.stringify(nativeDocument.blocks)}${separator}`;
  }
  if (nativeDocument.attributeDisplay) {
    yield `${indent}"attributeDisplay": ${JSON.stringify(nativeDocument.attributeDisplay)}${separator}`;
  }
  if (nativeDocument.layouts) {
    yield `${indent}"layouts": ${JSON.stringify(nativeDocument.layouts)}${separator}`;
  }
  if (nativeDocument.georeference) {
    yield `${indent}"georeference": ${JSON.stringify(nativeDocument.georeference)}${separator}`;
  }
  if (nativeDocument.alignments) {
    yield `${indent}"alignments": ${JSON.stringify(nativeDocument.alignments)}${separator}`;
  }
  if (nativeDocument.platforms) {
    yield `${indent}"platforms": ${JSON.stringify(nativeDocument.platforms)}${separator}`;
  }
  if (nativeDocument.traverses) {
    yield `${indent}"traverses": ${JSON.stringify(nativeDocument.traverses)}${separator}`;
  }
  if (nativeDocument.images) {
    yield `${indent}"images": ${JSON.stringify(nativeDocument.images)}${separator}`;
  }
  if (nativeDocument.xrefs) {
    yield `${indent}"xrefs": ${JSON.stringify(nativeDocument.xrefs)}${separator}`;
  }
  yield `${indent}"entities": [${newline}`;

  for (let index = 0; index < nativeDocument.entities.length; index += 1) {
    const entity = nativeDocument.entities[index];

    if (entity === undefined) {
      continue;
    }

    yield `${entityPrefix}${indent}${JSON.stringify(entity)}`;
    yield index === nativeDocument.entities.length - 1 ? newline : separator;
  }

  yield `${indent}]${newline}`;
  yield "}";
}

export function parseCadDocument(source: string): CadDocument {
  return fromCadJsonDocument(JSON.parse(source) as unknown);
}

export function fromCadJsonDocument(source: unknown): CadDocument {
  if (!isRecord(source)) {
    throw new CadIoValidationError("CAD document must be an object", "$");
  }

  if (source.application === CAD_IO_APPLICATION || "unit" in source) {
    return fromNativeCadJsonDocument(source);
  }

  return fromLegacyCadDocument(source);
}

export function validateCadDocument(document: CadDocument): void {
  if (!isRecord(document)) {
    throw new CadIoValidationError("CAD document must be an object", "$");
  }

  assertString(document.schemaVersion, "$.schemaVersion");
  assertString(document.id, "$.id");
  assertUnit(document.units, "$.units");

  if (document.displayUnit !== undefined && typeof document.displayUnit !== "string") {
    throw new CadIoValidationError("Document displayUnit must be a string", "$.displayUnit");
  }

  if (!Array.isArray(document.entities)) {
    throw new CadIoValidationError("CAD document entities must be an array", "$.entities");
  }

  for (let index = 0; index < document.entities.length; index += 1) {
    validateCadEntity(document.entities[index], `$.entities[${index}]`);
  }

  validateLayerLineStyles(document.layers);
  validateBlockDefinitions(document.blocks);
  validateLayouts(document.layouts);
  validateGeoReference(document.georeference);
  validateAlignments(document.alignments);
  validatePlatforms(document.platforms);
  validateTraverses(document.traverses);
  validateImageDefinitions(document.images);
  validateXrefDefinitions(document.xrefs);
  assertOneOf(document.attributeDisplay, ["normal", "on", "off"], "$.attributeDisplay");
}

// Georreferência opcional: datum conhecido, fuso 1–60, hemisfério e origem UTM finita.
function validateGeoReference(reference: unknown): void {
  if (reference === undefined) {
    return;
  }

  if (!isRecord(reference) || !isValidGeoReference(reference as unknown as GeoReference)) {
    throw new CadIoValidationError("CAD document georeference is invalid", "$.georeference");
  }
}

// Alinhamentos são opcionais; se existem, o traçado e todas as medidas precisam ser números válidos.
function validateAlignments(alignments: unknown): void {
  if (alignments === undefined) {
    return;
  }

  if (!Array.isArray(alignments)) {
    throw new CadIoValidationError("CAD document alignments must be an array", "$.alignments");
  }

  const ids = new Set<string>();

  alignments.forEach((alignment: unknown, index: number) => {
    const path = `$.alignments[${index}]`;
    const fail = (field: string): never => {
      throw new CadIoValidationError("Alignment is invalid", `${path}.${field}`);
    };
    const finite = (value: unknown, field: string): number => (typeof value === "number" && Number.isFinite(value) ? value : fail(field));
    const record = (value: unknown, field: string): Record<string, unknown> => (isRecord(value) ? value : fail(field));
    const list = (value: unknown, field: string): unknown[] => (Array.isArray(value) ? value : fail(field));
    const point = (value: unknown, field: string): void => {
      finite(record(value, field).x, `${field}.x`);
      finite(record(value, field).y, `${field}.y`);
    };

    if (!isRecord(alignment)) {
      throw new CadIoValidationError("Alignment must be an object", path);
    }

    assertString(alignment.id, `${path}.id`);
    assertString(alignment.name, `${path}.name`);
    if (ids.has(alignment.id)) fail("id");
    ids.add(alignment.id);

    const segments = list(alignment.segments, "segments");
    if (segments.length === 0 || segments.length > 100000) fail("segments");

    segments.forEach((value, segmentIndex) => {
      const field = `segments[${segmentIndex}]`;
      const segment = record(value, field);

      if (segment.type === "line") {
        point(segment.start, `${field}.start`);
        point(segment.end, `${field}.end`);
      } else if (segment.type === "arc") {
        point(segment.center, `${field}.center`);
        if (finite(segment.radius, `${field}.radius`) <= 0) fail(`${field}.radius`);
        finite(segment.startAngle, `${field}.startAngle`);
        finite(segment.endAngle, `${field}.endAngle`);
        if (typeof segment.clockwise !== "boolean") fail(`${field}.clockwise`);
      } else if (segment.type === "spiral") {
        point(segment.start, `${field}.start`);
        finite(segment.heading, `${field}.heading`);
        if (finite(segment.length, `${field}.length`) <= 0) fail(`${field}.length`);
        finite(segment.startCurvature, `${field}.startCurvature`);
        finite(segment.endCurvature, `${field}.endCurvature`);
      } else {
        fail(`${field}.type`);
      }
    });

    list(alignment.sourceEntityIds, "sourceEntityIds").forEach((id) => typeof id === "string" || fail("sourceEntityIds"));
    finite(alignment.startStation, "startStation");
    if (finite(alignment.stationInterval, "stationInterval") <= 0) fail("stationInterval");
    if (alignment.stationFormat !== "stake" && alignment.stationFormat !== "km") fail("stationFormat");

    const surface = record(alignment.surface, "surface");
    if (surface.maxEdgeLength !== undefined) finite(surface.maxEdgeLength, "surface.maxEdgeLength");
    if (surface.minAngleDegrees !== undefined) finite(surface.minAngleDegrees, "surface.minAngleDegrees");
    if (surface.boundary !== undefined) list(surface.boundary, "surface.boundary").forEach((value) => point(value, "surface.boundary"));
    // Camadas do terreno: ausentes nos alinhamentos antigos (valem todas as camadas).
    for (const field of ["layerIds", "breaklineLayerIds"] as const) {
      if (surface[field] !== undefined) list(surface[field], `surface.${field}`).forEach((id) => typeof id === "string" || fail(`surface.${field}`));
    }

    list(alignment.grade, "grade").forEach((value) => {
      const piv = record(value, "grade");
      finite(piv.station, "grade.station");
      finite(piv.elevation, "grade.elevation");
      finite(piv.curveLength, "grade.curveLength");
    });

    const template = record(alignment.template, "template");
    for (const field of ["leftWidth", "rightWidth", "crossSlope", "cutSlope", "fillSlope", "benchHeight", "benchWidth"]) {
      finite(template[field], `template.${field}`);
    }

    const sections = record(alignment.sections, "sections");
    finite(sections.leftSwath, "sections.leftSwath");
    finite(sections.rightSwath, "sections.rightSwath");
    if (typeof sections.atJoints !== "boolean") fail("sections.atJoints");
    list(sections.extraStations, "sections.extraStations").forEach((value) => finite(value, "sections.extraStations"));
    if (sections.maxSwath !== undefined && finite(sections.maxSwath, "sections.maxSwath") <= 0) fail("sections.maxSwath");
    if (sections.terrainExtension !== undefined && sections.terrainExtension !== "none" && sections.terrainExtension !== "flat") fail("sections.terrainExtension");

    // Superelevação e superlargura são opcionais (alinhamentos antigos não têm).
    if (alignment.superelevation !== undefined) {
      const superelevation = record(alignment.superelevation, "superelevation");
      if (superelevation.pivot !== "axis" && superelevation.pivot !== "left" && superelevation.pivot !== "right") fail("superelevation.pivot");
      list(superelevation.points, "superelevation.points").forEach((value, pointIndex) => {
        const entry = record(value, `superelevation.points[${pointIndex}]`);
        for (const key of ["station", "left", "right"]) finite(entry[key], `superelevation.points[${pointIndex}].${key}`);
      });
    }

    if (alignment.widening !== undefined) {
      list(alignment.widening, "widening").forEach((value, pointIndex) => {
        const entry = record(value, `widening[${pointIndex}]`);
        for (const key of ["station", "left", "right"]) finite(entry[key], `widening[${pointIndex}].${key}`);
      });
    }

    const drawing = record(alignment.drawing, "drawing");
    for (const field of ["profileScale", "verticalExaggeration", "sectionScale", "sectionColumns"]) {
      if (finite(drawing[field], `drawing.${field}`) <= 0) fail(`drawing.${field}`);
    }
    if (drawing.profileOrigin !== undefined) point(drawing.profileOrigin, "drawing.profileOrigin");
    if (drawing.sectionsOrigin !== undefined) point(drawing.sectionsOrigin, "drawing.sectionsOrigin");
    if (drawing.volumesOrigin !== undefined) point(drawing.volumesOrigin, "drawing.volumesOrigin");
    if (drawing.profileDatum !== undefined) finite(drawing.profileDatum, "drawing.profileDatum");

    if (alignment.earthwork !== undefined) {
      const earthwork = record(alignment.earthwork, "earthwork");
      if (earthwork.method !== "average" && earthwork.method !== "prismoidal") fail("earthwork.method");
      if (finite(earthwork.homogenization, "earthwork.homogenization") <= 0) fail("earthwork.homogenization");
      if (finite(earthwork.swell, "earthwork.swell") < 0) fail("earthwork.swell");
      if (earthwork.curvature !== undefined && typeof earthwork.curvature !== "boolean") fail("earthwork.curvature");

      if (earthwork.materials !== undefined) {
        list(earthwork.materials, "earthwork.materials").forEach((raw, index) => {
          const material = record(raw, `earthwork.materials[${index}]`);
          const where = `earthwork.materials[${index}]`;
          if (typeof material.id !== "string" || material.id === "") fail(`${where}.id`);
          if (typeof material.name !== "string" || material.name.trim() === "") fail(`${where}.name`);
          if (typeof material.reusable !== "boolean") fail(`${where}.reusable`);
          if (material.homogenization !== undefined && finite(material.homogenization, `${where}.homogenization`) <= 0) fail(`${where}.homogenization`);
          if (material.swell !== undefined && finite(material.swell, `${where}.swell`) < 0) fail(`${where}.swell`);

          if (material.boundary !== undefined) {
            const boundary = record(material.boundary, `${where}.boundary`);
            if (boundary.kind !== "elevation" && boundary.kind !== "depth") fail(`${where}.boundary.kind`);
            list(boundary.points, `${where}.boundary.points`).forEach((raw, pointIndex) => {
              const entry = record(raw, `${where}.boundary.points[${pointIndex}]`);
              finite(entry.station, `${where}.boundary.points.station`);
              if (finite(entry.value, `${where}.boundary.points.value`) < 0 && boundary.kind === "depth") fail(`${where}.boundary.points.value`);
            });
          }
        });
      }

      if (earthwork.haul !== undefined) {
        const haul = record(earthwork.haul, "earthwork.haul");
        for (const field of ["freeHaul", "wasteDistance", "borrowDistance", "maxHaul"]) {
          if (finite(haul[field], `earthwork.haul.${field}`) < 0) fail(`earthwork.haul.${field}`);
        }
        if (haul.levels !== undefined) {
          list(haul.levels, "earthwork.haul.levels").forEach((raw) => {
            const level = record(raw, "earthwork.haul.levels");
            finite(level.from, "earthwork.haul.levels.from");
            finite(level.ordinate, "earthwork.haul.levels.ordinate");
          });
        }
      }
    }
  });
}

// Layouts são opcionais; se existem, têm id e nome, papel com tamanho positivo e entidades válidas.
function validateLayouts(layouts: unknown): void {
  if (layouts === undefined) {
    return;
  }

  if (!Array.isArray(layouts)) {
    throw new CadIoValidationError("CAD document layouts must be an array", "$.layouts");
  }

  const ids = new Set<string>();

  layouts.forEach((layout: unknown, index: number) => {
    const path = `$.layouts[${index}]`;

    if (!isRecord(layout)) {
      throw new CadIoValidationError("Layout must be an object", path);
    }

    assertString(layout.id, `${path}.id`);
    assertString(layout.name, `${path}.name`);

    if (ids.has(layout.id)) {
      throw new CadIoValidationError("Layout ids must be unique", `${path}.id`);
    }

    ids.add(layout.id);

    if (!isRecord(layout.paper)) {
      throw new CadIoValidationError("Layout paper must be an object", `${path}.paper`);
    }

    assertPositiveNumber(layout.paper.widthMm, `${path}.paper.widthMm`);
    assertPositiveNumber(layout.paper.heightMm, `${path}.paper.heightMm`);

    if (!Array.isArray(layout.entities)) {
      throw new CadIoValidationError("Layout entities must be an array", `${path}.entities`);
    }

    layout.entities.forEach((entity: CadEntity, entityIndex: number) => validateCadEntity(entity, `${path}.entities[${entityIndex}]`));
  });
}

// Tipo e espessura de linha da camada são opcionais (documentos antigos não os têm), mas, se existem, precisam valer.
function validateLayerLineStyles(layers: unknown): void {
  if (!Array.isArray(layers)) {
    return;
  }

  layers.forEach((layer: unknown, index: number) => {
    if (!isRecord(layer)) {
      return;
    }

    if (layer.lineType !== undefined && !isLineType(layer.lineType)) {
      throw new CadIoValidationError("Layer line type is not supported", `$.layers[${index}].lineType`);
    }

    if (layer.lineThickness !== undefined && (typeof layer.lineThickness !== "number" || !Number.isFinite(layer.lineThickness) || layer.lineThickness <= 0)) {
      throw new CadIoValidationError("Layer line thickness must be a positive number", `$.layers[${index}].lineThickness`);
    }
  });
}

function validateBlockDefinitions(blocks: unknown): void {
  if (blocks === undefined) {
    return;
  }

  if (!Array.isArray(blocks)) {
    throw new CadIoValidationError("CAD document blocks must be an array", "$.blocks");
  }

  const names = new Set<string>();

  blocks.forEach((block: unknown, index: number) => {
    const path = `$.blocks[${index}]`;

    if (!isRecord(block)) {
      throw new CadIoValidationError("Block definition must be an object", path);
    }

    assertString(block.name, `${path}.name`);

    if (block.name.trim().length === 0 || names.has(block.name)) {
      throw new CadIoValidationError("Block names must be non-empty and unique", `${path}.name`);
    }

    names.add(block.name);
    validatePoint(block.basePoint, `${path}.basePoint`);

    if (!Array.isArray(block.entities)) {
      throw new CadIoValidationError("Block entities must be an array", `${path}.entities`);
    }

    block.entities.forEach((entity: CadEntity, entityIndex: number) => validateCadEntity(entity, `${path}.entities[${entityIndex}]`));
  });
}

function fromNativeCadJsonDocument(source: Record<string, unknown>): CadDocument {
  assertString(source.schemaVersion, "$.schemaVersion");

  if (source.application !== CAD_IO_APPLICATION) {
    throw new CadIoValidationError("CAD document application must be CAD-WEB", "$.application");
  }

  assertString(source.id, "$.id");
  assertUnit(source.unit, "$.unit");

  if (!Array.isArray(source.entities)) {
    throw new CadIoValidationError("CAD document entities must be an array", "$.entities");
  }

  const document: CadDocument = {
    schemaVersion: source.schemaVersion,
    id: source.id,
    units: source.unit,
    ...(source.displayUnit ? { displayUnit: source.displayUnit as any } : {}),
    layers: (source.layers as ReadonlyArray<CadJsonLayer>) ?? createFallbackLayers(source.entities as ReadonlyArray<CadEntity>),
    activeLayerId: (source.activeLayerId as string) ?? "layer_0",
    dimensionStyles: (source.dimensionStyles as ReadonlyArray<DimensionStyle>) ?? [createFallbackDimensionStyle()],
    activeDimensionStyleId: (source.activeDimensionStyleId as string) ?? "dimstyle_standard",
    ...(source.blocks !== undefined ? { blocks: source.blocks as ReadonlyArray<BlockDefinition> } : {}),
    ...(source.attributeDisplay !== undefined ? { attributeDisplay: source.attributeDisplay as NonNullable<CadDocument["attributeDisplay"]> } : {}),
    ...(source.layouts !== undefined ? { layouts: source.layouts as ReadonlyArray<CadLayout> } : {}),
    ...(source.georeference !== undefined ? { georeference: source.georeference as GeoReference } : {}),
    ...(source.alignments !== undefined ? { alignments: source.alignments as ReadonlyArray<CadAlignment> } : {}),
    ...(source.platforms !== undefined ? { platforms: source.platforms as ReadonlyArray<CadPlatform> } : {}),
    ...(source.traverses !== undefined ? { traverses: source.traverses as ReadonlyArray<CadTraverse> } : {}),
    ...(source.images !== undefined ? { images: source.images as ReadonlyArray<CadImageDefinition> } : {}),
    ...(source.xrefs !== undefined ? { xrefs: source.xrefs as ReadonlyArray<CadXrefDefinition> } : {}),
    entities: source.entities as ReadonlyArray<CadEntity>
  };

  validateCadDocument(document);

  return document;
}

function fromLegacyCadDocument(source: Record<string, unknown>): CadDocument {
  assertString(source.schemaVersion, "$.schemaVersion");
  assertString(source.id, "$.id");
  assertUnit(source.units, "$.units");

  if (!Array.isArray(source.entities)) {
    throw new CadIoValidationError("CAD document entities must be an array", "$.entities");
  }

  const entities = source.entities as ReadonlyArray<CadEntity>;
  const document: CadDocument = {
    schemaVersion: source.schemaVersion,
    id: source.id,
    units: source.units,
    layers: createFallbackLayers(entities),
    activeLayerId: "layer_0",
    dimensionStyles: [createFallbackDimensionStyle()],
    activeDimensionStyleId: "dimstyle_standard",
    entities: entities.map((e) => {
      let migrated = { ...e, layerId: e.layerId || "layer_0" };
      if (migrated.type === "dimension") {
        const dim = migrated as any;
        migrated = { 
          ...dim, 
          dimensionStyleId: "dimstyle_standard",
          styleOverride: dim.style || undefined
        };
        delete (migrated as any).style;
      }
      return migrated as CadEntity;
    })
  };

  validateCadDocument(document);

  return document;
}

function createFallbackLayers(entities: ReadonlyArray<CadEntity>): ReadonlyArray<CadJsonLayer> {
  const layerIds = new Set(entities.map((entity) => entity.layerId || "layer_0"));
  layerIds.add("layer_0");

  const normalizedLayerIds = [...layerIds].sort();

  return normalizedLayerIds.map((id, index) => ({
    id,
    name: id === "layer_0" ? "Layer 0" : id,
    color: "#ffffff",
    visible: true,
    locked: false,
    order: index
  }));
}

function createFallbackDimensionStyle(): DimensionStyle {
  return {
    id: "dimstyle_standard",
    name: "Standard",
    textHeight: 12,
    arrowSize: 6,
    extensionOffset: 2,
    extensionOvershoot: 3,
    precision: 2,
    unitSuffix: " mm",
    arrowType: "tick",
    isDefault: true
  };
}

/** Confere uma entidade avulsa com as mesmas regras do documento inteiro (para quem recebe itens soltos). */
export function validateCadEntityItem(entity: unknown, path = "$"): void {
  validateCadEntity(entity as CadEntity | undefined, path);
}

/** Confere uma definição de bloco avulsa (nome, ponto base e entidades). */
export function validateBlockDefinitionItem(block: unknown): void {
  validateBlockDefinitions([block]);
}

/** Confere um layout avulso (papel e entidades; as entidades podem faltar quando vão em sub-delta). */
export function validateLayoutItem(layout: unknown): void {
  validateLayouts([isRecord(layout) && layout.entities === undefined ? { ...layout, entities: [] } : layout]);
}

/** Confere um alinhamento avulso. */
export function validateAlignmentItem(alignment: unknown): void {
  validateAlignments([alignment]);
}

/** Confere uma plataforma avulsa (usada pelo canal ao vivo e pela importação de SVG). */
export function validatePlatformItem(platform: unknown): void {
  validatePlatforms([platform]);
}

/** Confere uma poligonal avulsa (usada pelo canal ao vivo e pela importação de SVG). */
export function validateTraverseItem(traverse: unknown): void {
  validateTraverses([traverse]);
}

/** Confere uma definição de imagem avulsa (usada pelo canal ao vivo). */
export function validateImageDefinitionItem(definition: unknown): void {
  validateImageDefinitions([definition]);
}

/** Confere uma referência externa avulsa (usada pelo canal ao vivo). */
export function validateXrefDefinitionItem(definition: unknown): void {
  validateXrefDefinitions([definition]);
}

// Referências externas são opcionais; cada uma traz id, nome (único e sem os caracteres proibidos), origem e, se houver,
// as mudanças por camada.
function validateXrefDefinitions(xrefs: unknown): void {
  if (xrefs === undefined) {
    return;
  }

  if (!Array.isArray(xrefs)) {
    throw new CadIoValidationError("CAD document xrefs must be an array", "$.xrefs");
  }

  const ids = new Set<string>();
  const names = new Set<string>();

  xrefs.forEach((definition: unknown, index: number) => {
    const path = `$.xrefs[${index}]`;

    if (!isRecord(definition)) {
      throw new CadIoValidationError("External reference must be an object", path);
    }

    assertString(definition.id, `${path}.id`);
    assertString(definition.name, `${path}.name`);

    if (ids.has(definition.id)) {
      throw new CadIoValidationError("External reference ids must be unique", `${path}.id`);
    }

    ids.add(definition.id);

    if (xrefNameError({ blocks: [], xrefs: [] } as unknown as CadDocument, definition.name) !== null) {
      throw new CadIoValidationError("External reference name is invalid", `${path}.name`);
    }

    const key = definition.name.toLowerCase();

    if (names.has(key)) {
      throw new CadIoValidationError("External reference names must be unique", `${path}.name`);
    }

    names.add(key);

    if (!isValidXrefSource(definition.source)) {
      throw new CadIoValidationError("External reference source is invalid", `${path}.source`);
    }

    for (const flag of ["overlay", "unloaded"] as const) {
      if (definition[flag] !== undefined && typeof definition[flag] !== "boolean") {
        throw new CadIoValidationError(`External reference ${flag} must be a boolean`, `${path}.${flag}`);
      }
    }

    if (definition.layerOverrides !== undefined) {
      if (!isRecord(definition.layerOverrides) || Array.isArray(definition.layerOverrides)) {
        throw new CadIoValidationError("External reference layerOverrides must be an object", `${path}.layerOverrides`);
      }

      for (const [layerId, override] of Object.entries(definition.layerOverrides)) {
        const overridePath = `${path}.layerOverrides[${JSON.stringify(layerId)}]`;

        if (!isRecord(override)) {
          throw new CadIoValidationError("Layer override must be an object", overridePath);
        }

        if (override.visible !== undefined && typeof override.visible !== "boolean") {
          throw new CadIoValidationError("Layer override visible must be a boolean", `${overridePath}.visible`);
        }

        if (override.color !== undefined) {
          assertString(override.color, `${overridePath}.color`);
        }

        if (override.lineType !== undefined && !(typeof override.lineType === "string" && isLineType(override.lineType))) {
          throw new CadIoValidationError("Layer override lineType is invalid", `${overridePath}.lineType`);
        }

        if (override.lineThickness !== undefined) {
          assertPositiveNumber(override.lineThickness, `${overridePath}.lineThickness`);
        }
      }
    }
  });
}

// Arquivos de imagem são opcionais; cada um traz id e nome, e o hash (SHA-256 em hex) só quando o arquivo existe no repositório.
function validateImageDefinitions(images: unknown): void {
  if (images === undefined) {
    return;
  }

  if (!Array.isArray(images)) {
    throw new CadIoValidationError("CAD document images must be an array", "$.images");
  }

  const ids = new Set<string>();

  images.forEach((definition: unknown, index: number) => {
    const path = `$.images[${index}]`;

    if (!isRecord(definition)) {
      throw new CadIoValidationError("Image file must be an object", path);
    }

    assertString(definition.id, `${path}.id`);
    assertString(definition.name, `${path}.name`);

    if (ids.has(definition.id)) {
      throw new CadIoValidationError("Image file ids must be unique", `${path}.id`);
    }

    ids.add(definition.id);

    if (definition.path !== undefined && typeof definition.path !== "string") {
      throw new CadIoValidationError("Image path must be a string", `${path}.path`);
    }

    if (definition.hash !== undefined && (typeof definition.hash !== "string" || !/^[0-9a-f]{64}$/.test(definition.hash))) {
      throw new CadIoValidationError("Image hash must be a SHA-256 in lowercase hex", `${path}.hash`);
    }

    if (definition.hash !== undefined && definition.format === undefined) {
      throw new CadIoValidationError("Image format is required when the file is present", `${path}.format`);
    }

    assertOneOf(definition.format, IMAGE_FORMATS, `${path}.format`);

    for (const field of ["bytes", "width", "height"] as const) {
      if (definition[field] !== undefined) {
        assertPositiveNumber(definition[field], `${path}.${field}`);
      }
    }
  });
}

// Plataformas de terraplanagem são opcionais; se existem, contorno, cota, taludes e camadas precisam ser válidos.
function validatePlatforms(platforms: unknown): void {
  if (platforms === undefined) {
    return;
  }

  if (!Array.isArray(platforms)) {
    throw new CadIoValidationError("CAD document platforms must be an array", "$.platforms");
  }

  const ids = new Set<string>();

  platforms.forEach((platform: unknown, index: number) => {
    const path = `$.platforms[${index}]`;
    const fail = (field: string): never => {
      throw new CadIoValidationError("Platform is invalid", `${path}.${field}`);
    };
    const finite = (value: unknown, field: string): number => (typeof value === "number" && Number.isFinite(value) ? value : fail(field));
    const record = (value: unknown, field: string): Record<string, unknown> => (isRecord(value) ? value : fail(field));
    const list = (value: unknown, field: string): unknown[] => (Array.isArray(value) ? value : fail(field));
    const point = (value: unknown, field: string): void => {
      finite(record(value, field).x, `${field}.x`);
      finite(record(value, field).y, `${field}.y`);
    };
    const slope = (value: unknown, field: string): void => {
      const item = record(value, field);

      if (finite(item.ratio, `${field}.ratio`) <= 0) fail(`${field}.ratio`);
      if ((item.benchEvery === undefined) !== (item.benchWidth === undefined)) fail(`${field}.benchEvery`);
      if (item.benchEvery !== undefined && finite(item.benchEvery, `${field}.benchEvery`) <= 0) fail(`${field}.benchEvery`);
      if (item.benchWidth !== undefined && finite(item.benchWidth, `${field}.benchWidth`) < 0) fail(`${field}.benchWidth`);
    };

    if (!isRecord(platform)) {
      throw new CadIoValidationError("Platform must be an object", path);
    }

    assertString(platform.id, `${path}.id`);
    assertString(platform.name, `${path}.name`);
    if (ids.has(platform.id)) fail("id");
    ids.add(platform.id);

    const outline = list(platform.outline, "outline");
    if (outline.length < 3 || outline.length > 100000) fail("outline");
    outline.forEach((value, pointIndex) => point(value, `outline[${pointIndex}]`));

    const elevation = record(platform.elevation, "elevation");

    if (elevation.mode === "flat") {
      finite(elevation.elevation, "elevation.elevation");
    } else if (elevation.mode === "tilt") {
      finite(elevation.elevation, "elevation.elevation");
      finite(elevation.percent, "elevation.percent");
      finite(elevation.direction, "elevation.direction");
    } else if (elevation.mode === "points") {
      const points = list(elevation.points, "elevation.points");
      if (points.length !== 3) fail("elevation.points");
      points.forEach((raw) => {
        const entry = record(raw, "elevation.points");
        const vertex = finite(entry.vertex, "elevation.points.vertex");
        if (!Number.isInteger(vertex) || vertex < 0 || vertex >= outline.length) fail("elevation.points.vertex");
        finite(entry.elevation, "elevation.points.elevation");
      });
    } else {
      fail("elevation.mode");
    }

    slope(platform.cut, "cut");
    slope(platform.fill, "fill");
    if (finite(platform.maxReach, "maxReach") <= 0) fail("maxReach");
    if (finite(platform.resolution, "resolution") <= 0) fail("resolution");
    if (platform.fillFactor !== undefined && finite(platform.fillFactor, "fillFactor") <= 0) fail("fillFactor");

    const surface = record(platform.surface, "surface");
    for (const field of ["layerIds", "breaklineLayerIds"] as const) {
      if (surface[field] !== undefined) list(surface[field], `surface.${field}`).forEach((id) => typeof id === "string" || fail(`surface.${field}`));
    }

    const drawing = record(platform.drawing, "drawing");
    if (finite(drawing.contourInterval, "drawing.contourInterval") < 0) fail("drawing.contourInterval");
    if (finite(drawing.tickSpacing, "drawing.tickSpacing") <= 0) fail("drawing.tickSpacing");
    for (const field of ["ticks", "benches", "table"]) {
      if (typeof drawing[field] !== "boolean") fail(`drawing.${field}`);
    }
    if (drawing.textHeight !== undefined && finite(drawing.textHeight, "drawing.textHeight") <= 0) fail("drawing.textHeight");
    if (drawing.tableOrigin !== undefined) point(drawing.tableOrigin, "drawing.tableOrigin");
  });
}

// Poligonais topográficas são opcionais; se existem, o tipo, o sistema, as medidas, o memorial e o desenho precisam ser válidos.
// Medida que falta é permitida (rascunho); medida que existe precisa ser número.
function validateTraverses(traverses: unknown): void {
  if (traverses === undefined) {
    return;
  }

  if (!Array.isArray(traverses)) {
    throw new CadIoValidationError("CAD document traverses must be an array", "$.traverses");
  }

  const ids = new Set<string>();

  traverses.forEach((traverse: unknown, index: number) => {
    const path = `$.traverses[${index}]`;
    const fail = (field: string): never => {
      throw new CadIoValidationError("Traverse is invalid", `${path}.${field}`);
    };
    const finite = (value: unknown, field: string): number => (typeof value === "number" && Number.isFinite(value) ? value : fail(field));
    const optionalFinite = (value: unknown, field: string): void => {
      if (value !== undefined) finite(value, field);
    };
    const record = (value: unknown, field: string): Record<string, unknown> => (isRecord(value) ? value : fail(field));
    const list = (value: unknown, field: string): unknown[] => (Array.isArray(value) ? value : fail(field));
    const text = (value: unknown, field: string): string => (typeof value === "string" ? value : fail(field));
    const oneOf = (value: unknown, allowed: ReadonlyArray<string>, field: string): void => {
      if (typeof value !== "string" || !allowed.includes(value)) fail(field);
    };
    const coordinates = (value: unknown, field: string): Record<string, unknown> => {
      const item = record(value, field);

      finite(item.northing, `${field}.northing`);
      finite(item.easting, `${field}.easting`);

      return item;
    };

    if (!isRecord(traverse)) {
      throw new CadIoValidationError("Traverse must be an object", path);
    }

    assertString(traverse.id, `${path}.id`);
    assertString(traverse.name, `${path}.name`);
    if (ids.has(traverse.id)) fail("id");
    ids.add(traverse.id);

    oneOf(traverse.kind, ["closed", "connected", "open"], "kind");
    oneOf(traverse.entry, ["direction", "angle"], "entry");
    oneOf(traverse.angleType, ["right", "left", "deflectionRight", "deflectionLeft"], "angleType");
    oneOf(traverse.adjustment, ["none", "bowditch", "transit"], "adjustment");

    const system = record(traverse.system, "system");

    if (!isValidGeoReference({ datum: system.datum as GeoReference["datum"], zone: system.zone as number, hemisphere: system.hemisphere as "N" | "S", originEasting: 0, originNorthing: 0 })) fail("system");

    coordinates(traverse.start, "start");
    optionalFinite(traverse.startAzimuth, "startAzimuth");

    if (traverse.end !== undefined) {
      const end = coordinates(traverse.end, "end");

      optionalFinite(end.azimuth, "end.azimuth");
    }

    const stations = list(traverse.stations, "stations");

    if (stations.length > 20000) fail("stations");

    stations.forEach((raw, stationIndex) => {
      const station = record(raw, `stations[${stationIndex}]`);

      text(station.name, `stations[${stationIndex}].name`);
      optionalFinite(station.azimuth, `stations[${stationIndex}].azimuth`);
      optionalFinite(station.angle, `stations[${stationIndex}].angle`);
      optionalFinite(station.distance, `stations[${stationIndex}].distance`);
      if (station.neighbor !== undefined) text(station.neighbor, `stations[${stationIndex}].neighbor`);
    });

    for (const field of ["angularToleranceSeconds", "linearToleranceRatio"] as const) {
      if (traverse[field] !== undefined && finite(traverse[field], field) <= 0) fail(field);
    }

    const memorial = record(traverse.memorial, "memorial");

    for (const field of ["property", "owner", "location", "registry", "author", "council", "art", "place", "date", "notes"]) {
      text(memorial[field], `memorial.${field}`);
    }

    oneOf(memorial.directions, ["azimuth", "bearing"], "memorial.directions");
    oneOf(memorial.areaUnit, ["m2", "ha", "both"], "memorial.areaUnit");

    const decimals = finite(memorial.decimals, "memorial.decimals");
    const secondDecimals = finite(memorial.secondDecimals, "memorial.secondDecimals");

    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 6) fail("memorial.decimals");
    if (!Number.isInteger(secondDecimals) || secondDecimals < 0 || secondDecimals > 3) fail("memorial.secondDecimals");

    const drawing = record(traverse.drawing, "drawing");

    for (const field of ["polyline", "vertices", "labels", "table"]) {
      if (typeof drawing[field] !== "boolean") fail(`drawing.${field}`);
    }

    if (drawing.textHeight !== undefined && finite(drawing.textHeight, "drawing.textHeight") <= 0) fail("drawing.textHeight");

    if (drawing.tableOrigin !== undefined) {
      const origin = record(drawing.tableOrigin, "drawing.tableOrigin");

      finite(origin.x, "drawing.tableOrigin.x");
      finite(origin.y, "drawing.tableOrigin.y");
    }
  });
}

/** Confere o estilo de linha de uma camada avulsa. */
export function validateLayerItem(layer: unknown): void {
  validateLayerLineStyles([layer]);
}

function validateCadEntity(entity: CadEntity | undefined, path: string): void {
  if (!isRecord(entity)) {
    throw new CadIoValidationError("CAD entity must be an object", path);
  }

  assertString(entity.id, `${path}.id`);
  assertString(entity.layerId, `${path}.layerId`);

  // Cota (m) opcional das curvas de nível.
  if ((entity.type === "polyline" || entity.type === "spline") && entity.elevation !== undefined) {
    assertFiniteNumber(entity.elevation, `${path}.elevation`);
  }

  if (entity.type === "line") {
    validatePoint(entity.start, `${path}.start`);
    validatePoint(entity.end, `${path}.end`);
    return;
  }

  if (entity.type === "rectangle") {
    assertFiniteNumber(entity.x, `${path}.x`);
    assertFiniteNumber(entity.y, `${path}.y`);
    assertFiniteNumber(entity.width, `${path}.width`);
    assertFiniteNumber(entity.height, `${path}.height`);

    if (entity.rotation !== undefined) {
      assertFiniteNumber(entity.rotation, `${path}.rotation`);
    }

    return;
  }

  if (entity.type === "circle") {
    validatePoint(entity.center, `${path}.center`);
    assertPositiveNumber(entity.radius, `${path}.radius`);
    return;
  }

  if (entity.type === "arc") {
    validatePoint(entity.center, `${path}.center`);
    assertPositiveNumber(entity.radius, `${path}.radius`);
    assertFiniteNumber(entity.startAngle, `${path}.startAngle`);
    assertFiniteNumber(entity.endAngle, `${path}.endAngle`);

    if (typeof entity.clockwise !== "boolean") {
      throw new CadIoValidationError("Arc clockwise must be a boolean", `${path}.clockwise`);
    }

    return;
  }

  if (entity.type === "ellipse") {
    validatePoint(entity.center, `${path}.center`);
    assertPositiveNumber(entity.radiusX, `${path}.radiusX`);
    assertPositiveNumber(entity.radiusY, `${path}.radiusY`);
    assertFiniteNumber(entity.rotation, `${path}.rotation`);

    // startAngle e endAngle são opcionais (recorte de arco); quando presentes, ambos devem existir e ser finitos.
    if (entity.startAngle !== undefined || entity.endAngle !== undefined) {
      assertFiniteNumber(entity.startAngle, `${path}.startAngle`);
      assertFiniteNumber(entity.endAngle, `${path}.endAngle`);
    }

    return;
  }

  if (entity.type === "polyline") {
    // O JSON valida o array de points e o flag closed; vertices precisam ser pontos finitos.
    if (!Array.isArray((entity as any).points)) {
      throw new CadIoValidationError("Polyline points must be an array", `${path}.points`);
    }

    const polylinePoints = (entity as any).points as ReadonlyArray<unknown>;

    if (typeof (entity as any).closed !== "boolean") {
      throw new CadIoValidationError("Polyline closed must be a boolean", `${path}.closed`);
    }

    const minVertices = (entity as any).closed ? 3 : 2;

    if (polylinePoints.length < minVertices) {
      throw new CadIoValidationError(
        `Polyline must have at least ${minVertices} points`,
        `${path}.points`
      );
    }

    polylinePoints.forEach((point, index) => {
      validatePoint(point, `${path}.points[${index}]`);
    });

    return;
  }

  if (entity.type === "dimension") {
    const dimType = (entity as any).dimensionType;
    assertString(dimType, `${path}.dimensionType`);
    if (!isRecord((entity as any).definition)) {
      throw new CadIoValidationError("CAD dimension definition must be an object", `${path}.definition`);
    }
    const def = (entity as any).definition;
    if (dimType === "radius" || dimType === "diameter") {
      validatePoint(def.center, `${path}.definition.center`);
      assertPositiveNumber(def.radius, `${path}.definition.radius`);
      validatePoint(def.leaderEndPoint, `${path}.definition.leaderEndPoint`);
      if (def.targetEntityId !== undefined) {
        assertString(def.targetEntityId, `${path}.definition.targetEntityId`);
      }
    } else if (dimType === "angular") {
      validatePoint(def.vertex, `${path}.definition.vertex`);
      validatePoint(def.firstPoint, `${path}.definition.firstPoint`);
      validatePoint(def.secondPoint, `${path}.definition.secondPoint`);
      validatePoint(def.arcPoint, `${path}.definition.arcPoint`);
      if (def.firstLineId !== undefined) {
        assertString(def.firstLineId, `${path}.definition.firstLineId`);
      }
      if (def.secondLineId !== undefined) {
        assertString(def.secondLineId, `${path}.definition.secondLineId`);
      }
    } else {
      validatePoint(def.firstPoint, `${path}.definition.firstPoint`);
      validatePoint(def.secondPoint, `${path}.definition.secondPoint`);
      validatePoint(def.dimensionLinePoint, `${path}.definition.dimensionLinePoint`);
    }
    return;
  }

  if (entity.type === "spline") {
    // Cadeia de Béziers cúbicas: 3n + 1 pontos de controle (n ≥ 1); pontos de ajuste opcionais.
    const controlPoints = (entity as any).controlPoints;

    if (!Array.isArray(controlPoints) || controlPoints.length < 4 || (controlPoints.length - 1) % 3 !== 0) {
      throw new CadIoValidationError("Spline controlPoints must have 3n + 1 points (n ≥ 1)", `${path}.controlPoints`);
    }

    controlPoints.forEach((point: unknown, index: number) => validatePoint(point, `${path}.controlPoints[${index}]`));

    if (typeof (entity as any).closed !== "boolean") {
      throw new CadIoValidationError("Spline closed must be a boolean", `${path}.closed`);
    }

    const fitPoints = (entity as any).fitPoints;
    if (fitPoints !== undefined) {
      if (!Array.isArray(fitPoints) || fitPoints.length < 2) {
        throw new CadIoValidationError("Spline fitPoints must have at least 2 points", `${path}.fitPoints`);
      }
      fitPoints.forEach((point: unknown, index: number) => validatePoint(point, `${path}.fitPoints[${index}]`));
    }

    return;
  }

  if (entity.type === "hatch") {
    validateHatch(entity as unknown as Record<string, unknown>, path);
    return;
  }

  if (entity.type === "point") {
    validatePoint(entity.position, `${path}.position`);

    if (entity.elevation !== undefined) {
      assertFiniteNumber(entity.elevation, `${path}.elevation`);
    }

    for (const field of ["name", "code"] as const) {
      if (entity[field] !== undefined && typeof entity[field] !== "string") {
        throw new CadIoValidationError(`Point ${field} must be a string`, `${path}.${field}`);
      }
    }

    assertOneOf(entity.marker, ["cross", "plus", "dot", "circle"], `${path}.marker`);
    assertOneOf(entity.label, ["none", "name", "elevation", "both"], `${path}.label`);

    if (entity.labelHeight !== undefined) {
      assertPositiveNumber(entity.labelHeight, `${path}.labelHeight`);
    }

    return;
  }

  if (entity.type === "annotation") {
    validateAnnotation(entity as unknown as Record<string, unknown>, path);
    return;
  }

  if (entity.type === "viewport") {
    assertFiniteNumber(entity.x, `${path}.x`);
    assertFiniteNumber(entity.y, `${path}.y`);
    assertPositiveNumber(entity.width, `${path}.width`);
    assertPositiveNumber(entity.height, `${path}.height`);
    validatePoint(entity.center, `${path}.center`);
    assertPositiveNumber(entity.scale, `${path}.scale`);

    if (entity.locked !== undefined && typeof entity.locked !== "boolean") {
      throw new CadIoValidationError("Viewport locked must be a boolean", `${path}.locked`);
    }

    if (entity.showFrame !== undefined && typeof entity.showFrame !== "boolean") {
      throw new CadIoValidationError("Viewport showFrame must be a boolean", `${path}.showFrame`);
    }

    if (entity.frozenLayerIds !== undefined && (!Array.isArray(entity.frozenLayerIds) || entity.frozenLayerIds.some((layerId: unknown) => typeof layerId !== "string"))) {
      throw new CadIoValidationError("Viewport frozenLayerIds must be an array of strings", `${path}.frozenLayerIds`);
    }

    if (entity.twist !== undefined) {
      assertFiniteNumber(entity.twist, `${path}.twist`);
    }

    if (entity.anchor !== undefined) {
      validatePoint(entity.anchor, `${path}.anchor`);
    }

    if (entity.clip !== undefined) {
      if (!Array.isArray(entity.clip) || entity.clip.length < 3) {
        throw new CadIoValidationError("Viewport clip must have at least 3 points", `${path}.clip`);
      }

      entity.clip.forEach((point: unknown, index: number) => validatePoint(point, `${path}.clip[${index}]`));

      if (!viewportOutlineIsValid(entity.clip as ReadonlyArray<{ x: number; y: number }>)) {
        throw new CadIoValidationError("Viewport clip must be a simple polygon", `${path}.clip`);
      }
    }

    return;
  }

  if (entity.type === "image") {
    const image = entity as unknown as Record<string, unknown>;

    assertString(image.imageId, `${path}.imageId`);
    validatePoint(image.origin, `${path}.origin`);
    validatePoint(image.u, `${path}.u`);
    validatePoint(image.v, `${path}.v`);
    assertPositiveNumber(image.width, `${path}.width`);
    assertPositiveNumber(image.height, `${path}.height`);

    const u = image.u as { x: number; y: number };
    const v = image.v as { x: number; y: number };

    if (Math.abs(u.x * v.y - u.y * v.x) < 1e-18) {
      throw new CadIoValidationError("Image frame must not be degenerate", `${path}.u`);
    }

    if (image.clip !== undefined) {
      if (!Array.isArray(image.clip) || image.clip.length < 3) {
        throw new CadIoValidationError("Image clip must have at least 3 points", `${path}.clip`);
      }

      image.clip.forEach((point: unknown, index: number) => validatePoint(point, `${path}.clip[${index}]`));
    }

    for (const field of ["brightness", "contrast", "fade"] as const) {
      if (image[field] !== undefined) {
        assertFiniteNumber(image[field], `${path}.${field}`);

        if ((image[field] as number) < 0 || (image[field] as number) > 100) {
          throw new CadIoValidationError(`Image ${field} must be between 0 and 100`, `${path}.${field}`);
        }
      }
    }

    if (image.showFrame !== undefined && typeof image.showFrame !== "boolean") {
      throw new CadIoValidationError("Image showFrame must be a boolean", `${path}.showFrame`);
    }

    return;
  }

  if (entity.type === "block") {
    assertString(entity.blockName, `${path}.blockName`);
    validatePoint(entity.position, `${path}.position`);

    for (const field of ["rotation", "scaleX", "scaleY"] as const) {
      if (entity[field] !== undefined) {
        assertFiniteNumber(entity[field], `${path}.${field}`);
      }
    }

    // Escala zero degeneraria a geometria (e a matriz da referência).
    for (const field of ["scaleX", "scaleY"] as const) {
      if (entity[field] === 0) {
        throw new CadIoValidationError("Block scale must not be zero", `${path}.${field}`);
      }
    }

    validateAttributeValues((entity as { attributes?: unknown }).attributes, `${path}.attributes`);

    // Recorte da inserção (XCLIP): polígono nas coordenadas da definição.
    const clip = (entity as { clip?: unknown }).clip;

    if (clip !== undefined) {
      if (!Array.isArray(clip) || clip.length < 3) {
        throw new CadIoValidationError("Block clip needs at least three points", `${path}.clip`);
      }

      clip.forEach((point: unknown, pointIndex: number) => validatePoint(point, `${path}.clip[${pointIndex}]`));
    }

    if ((entity as { clipOff?: unknown }).clipOff !== undefined && typeof (entity as { clipOff?: unknown }).clipOff !== "boolean") {
      throw new CadIoValidationError("Block clipOff must be a boolean", `${path}.clipOff`);
    }

    return;
  }

  if (entity.type === "text") {
    validatePoint(entity.position, `${path}.position`);
    assertString(entity.content, `${path}.content`);
    assertPositiveNumber(entity.height, `${path}.height`);

    if (entity.rotation !== undefined) {
      assertFiniteNumber(entity.rotation, `${path}.rotation`);
    }

    assertOneOf(entity.horizontalAlign, ["left", "center", "right"], `${path}.horizontalAlign`);
    assertOneOf(entity.verticalAlign, ["baseline", "bottom", "middle", "top"], `${path}.verticalAlign`);

    if (entity.fontFamily !== undefined) {
      assertString(entity.fontFamily, `${path}.fontFamily`);
    }

    for (const flag of ["bold", "italic", "underline"] as const) {
      if (entity[flag] !== undefined && typeof entity[flag] !== "boolean") {
        throw new CadIoValidationError(`Text ${flag} must be a boolean`, `${path}.${flag}`);
      }
    }

    if (entity.widthFactor !== undefined) {
      assertFiniteNumber(entity.widthFactor, `${path}.widthFactor`);

      if (!(entity.widthFactor > 0)) {
        throw new CadIoValidationError("Text widthFactor must be greater than zero", `${path}.widthFactor`);
      }
    }

    if (entity.oblique !== undefined) {
      assertFiniteNumber(entity.oblique, `${path}.oblique`);

      if (Math.abs(entity.oblique) >= 90) {
        throw new CadIoValidationError("Text oblique must be between -90 and 90 degrees", `${path}.oblique`);
      }
    }

    if (entity.lineSpacing !== undefined) {
      assertFiniteNumber(entity.lineSpacing, `${path}.lineSpacing`);

      if (!(entity.lineSpacing > 0)) {
        throw new CadIoValidationError("Text lineSpacing must be greater than zero", `${path}.lineSpacing`);
      }
    }

    validateAttributeDefinition((entity as { attribute?: unknown }).attribute, `${path}.attribute`);
    return;
  }

  throw new CadIoValidationError(`CAD entity type '${(entity as any).type}' is not supported by this schema`, `${path}.type`);
}

// Definição de atributo: identificador sem espaços, valor padrão (pode ser vazio) e os modos.
function validateAttributeDefinition(value: unknown, path: string): void {
  if (value === undefined) {
    return;
  }

  if (!isRecord(value)) {
    throw new CadIoValidationError("Attribute definition must be an object", path);
  }

  assertString(value.tag, `${path}.tag`);

  if (/\s/.test(value.tag)) {
    throw new CadIoValidationError("Attribute tag must not contain spaces", `${path}.tag`);
  }

  if (typeof value.defaultValue !== "string") {
    throw new CadIoValidationError("Attribute default value must be a string", `${path}.defaultValue`);
  }

  if (value.prompt !== undefined && typeof value.prompt !== "string") {
    throw new CadIoValidationError("Attribute prompt must be a string", `${path}.prompt`);
  }

  for (const flag of ["invisible", "constant", "verify", "preset", "multiline"]) {
    if (value[flag] !== undefined && typeof value[flag] !== "boolean") {
      throw new CadIoValidationError("Attribute mode must be a boolean", `${path}.${flag}`);
    }
  }
}

// Valores e ajustes dos atributos de uma inserção, pelo identificador.
function validateAttributeValues(value: unknown, path: string): void {
  if (value === undefined) {
    return;
  }

  if (!isRecord(value) || Array.isArray(value)) {
    throw new CadIoValidationError("Block attributes must be an object", path);
  }

  for (const [tag, entry] of Object.entries(value)) {
    const entryPath = `${path}.${tag}`;

    if (!isRecord(entry)) {
      throw new CadIoValidationError("Attribute value must be an object", entryPath);
    }

    for (const field of ["value", "color", "layerId"]) {
      if (entry[field] !== undefined && typeof entry[field] !== "string") {
        throw new CadIoValidationError("Value must be a string", `${entryPath}.${field}`);
      }
    }

    if (entry.position !== undefined) {
      validatePoint(entry.position, `${entryPath}.position`);
    }

    if (entry.height !== undefined) {
      assertPositiveNumber(entry.height, `${entryPath}.height`);
    }

    if (entry.rotation !== undefined) {
      assertFiniteNumber(entry.rotation, `${entryPath}.rotation`);
    }

    assertOneOf(entry.horizontalAlign, ["left", "center", "right"], `${entryPath}.horizontalAlign`);

    if (entry.invisible !== undefined && typeof entry.invisible !== "boolean") {
      throw new CadIoValidationError("Attribute visibility must be a boolean", `${entryPath}.invisible`);
    }
  }
}

function validatePoint(value: unknown, path: string): void {
  if (!isRecord(value)) {
    throw new CadIoValidationError("Point must be an object", path);
  }

  assertFiniteNumber(value.x, `${path}.x`);
  assertFiniteNumber(value.y, `${path}.y`);
}

function assertString(value: unknown, path: string): asserts value is string {
  if (typeof value !== "string" || value.length === 0) {
    throw new CadIoValidationError("Value must be a non-empty string", path);
  }
}

// Campo opcional de enumeração: ausente é válido; presente precisa ser um dos valores permitidos.
function assertOneOf(value: unknown, allowed: ReadonlyArray<string>, path: string): void {
  if (value !== undefined && (typeof value !== "string" || !allowed.includes(value))) {
    throw new CadIoValidationError(`Value must be one of: ${allowed.join(", ")}`, path);
  }
}

function assertUnit(value: unknown, path: string): asserts value is CadDocument["units"] {
  if (value !== "mm" && value !== "cm" && value !== "m" && value !== "in") {
    throw new CadIoValidationError("CAD unit is not supported", path);
  }
}

function assertFiniteNumber(value: unknown, path: string): asserts value is number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new CadIoValidationError("Value must be a finite number", path);
  }
}

function assertPositiveNumber(value: unknown, path: string): asserts value is number {
  assertFiniteNumber(value, path);

  if (value <= 0) {
    throw new CadIoValidationError("Value must be greater than zero", path);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// Anotações de nível, inclinação e coordenadas: só os pontos e valores são gravados; o desenho é derivado.
const TABLE_ALIGN_VALUES = ["topLeft", "topCenter", "topRight", "middleLeft", "middleCenter", "middleRight", "bottomLeft", "bottomCenter", "bottomRight"];
const MAX_TABLE_CELLS = 250_000;
const MAX_MULTILEADER_ROOTS = 64;
const MAX_MULTILEADER_POINTS = 4096;

function assertOptionalPositiveNumber(value: unknown, path: string): void {
  if (value !== undefined) {
    assertPositiveNumber(value, path);
  }
}

function assertOptionalFiniteNumber(value: unknown, path: string): void {
  if (value !== undefined) {
    assertFiniteNumber(value, path);
  }
}

function assertAttachment(value: unknown, path: string): void {
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 8) {
    throw new CadIoValidationError("Attachment must be an integer between 0 and 8", path);
  }
}

// Chamada múltipla: raízes (junção, linhas e apoio), conteúdo (texto, bloco ou nada) e estilo da linha e da seta.
function validateMultiLeader(entity: Record<string, unknown>, path: string): void {
  const roots = entity.roots;

  if (!Array.isArray(roots) || roots.length === 0 || roots.length > MAX_MULTILEADER_ROOTS) {
    throw new CadIoValidationError("Multileader roots must be a non-empty array", `${path}.roots`);
  }

  let points = 0;

  roots.forEach((rootValue: unknown, rootIndex: number) => {
    const rootPath = `${path}.roots[${rootIndex}]`;
    const root = assertRecord(rootValue, rootPath);

    validatePoint(root.joint, `${rootPath}.joint`);

    if (root.dogleg !== undefined) {
      validatePoint(root.dogleg, `${rootPath}.dogleg`);
    }

    if (!Array.isArray(root.lines) || root.lines.length === 0) {
      throw new CadIoValidationError("Multileader root lines must be a non-empty array", `${rootPath}.lines`);
    }

    root.lines.forEach((line: unknown, lineIndex: number) => {
      if (!Array.isArray(line) || line.length === 0) {
        throw new CadIoValidationError("Multileader line must be a non-empty array of points", `${rootPath}.lines[${lineIndex}]`);
      }

      points += line.length;

      if (points > MAX_MULTILEADER_POINTS) {
        throw new CadIoValidationError("Multileader has too many points", `${rootPath}.lines`);
      }

      line.forEach((point: unknown, pointIndex: number) => validatePoint(point, `${rootPath}.lines[${lineIndex}][${pointIndex}]`));
    });
  });

  const content = assertRecord(entity.content, `${path}.content`);

  assertRequiredOneOf(content.kind, ["text", "block", "none"], `${path}.content.kind`);

  if (content.kind === "text") {
    assertString(content.text, `${path}.content.text`);
    validatePoint(content.position, `${path}.content.position`);
    assertPositiveNumber(content.height, `${path}.content.height`);
    assertOptionalFiniteNumber(content.rotation, `${path}.content.rotation`);
    assertRequiredOneOf(content.align, ["left", "center", "right"], `${path}.content.align`);
    assertOptionalPositiveNumber(content.lineSpacing, `${path}.content.lineSpacing`);
    assertOneOf(content.frame, ["rectangle", "circle"], `${path}.content.frame`);
    assertOptionalBoolean(content.bold, `${path}.content.bold`);
    assertOptionalString(content.color, `${path}.content.color`);
  } else if (content.kind === "block") {
    assertString(content.name, `${path}.content.name`);
    validatePoint(content.position, `${path}.content.position`);
    assertPositiveNumber(content.scale, `${path}.content.scale`);
    assertOptionalFiniteNumber(content.rotation, `${path}.content.rotation`);

    if (content.attributes !== undefined) {
      const attributes = assertRecord(content.attributes, `${path}.content.attributes`);

      for (const [tag, value] of Object.entries(attributes)) {
        if (typeof value !== "string") {
          throw new CadIoValidationError("Multileader block attribute must be a string", `${path}.content.attributes.${tag}`);
        }
      }
    }
  }

  assertRequiredOneOf(entity.leaderType, ["straight", "spline", "none"], `${path}.leaderType`);
  assertRequiredOneOf(entity.arrowType, ["arrow", "tick", "open", "dot", "none"], `${path}.arrowType`);
  assertFiniteNumber(entity.arrowSize, `${path}.arrowSize`);

  if ((entity.arrowSize as number) < 0) {
    throw new CadIoValidationError("Value must not be negative", `${path}.arrowSize`);
  }

  assertFiniteNumber(entity.gap, `${path}.gap`);
  assertAttachment(entity.leftAttachment, `${path}.leftAttachment`);
  assertAttachment(entity.rightAttachment, `${path}.rightAttachment`);
}

function validateTableRoleStyle(value: unknown, path: string): void {
  const style = assertRecord(value, path);

  assertPositiveNumber(style.textHeight, `${path}.textHeight`);
  assertRequiredOneOf(style.align, TABLE_ALIGN_VALUES, `${path}.align`);
  assertOptionalBoolean(style.bold, `${path}.bold`);
  assertOptionalString(style.color, `${path}.color`);
  assertOptionalString(style.fill, `${path}.fill`);
}

// Tabela em grade: medidas das colunas e linhas, células completas (linhas × colunas), mesclagens e estilos.
function validateGridTable(entity: Record<string, unknown>, path: string): void {
  validatePoint(entity.position, `${path}.position`);
  assertOptionalFiniteNumber(entity.rotation, `${path}.rotation`);

  const widths = entity.columnWidths;
  const heights = entity.rowHeights;

  if (!Array.isArray(widths) || widths.length === 0) {
    throw new CadIoValidationError("Table columnWidths must be a non-empty array", `${path}.columnWidths`);
  }

  if (!Array.isArray(heights) || heights.length === 0) {
    throw new CadIoValidationError("Table rowHeights must be a non-empty array", `${path}.rowHeights`);
  }

  if (widths.length * heights.length > MAX_TABLE_CELLS) {
    throw new CadIoValidationError("Table is too large", `${path}.cells`);
  }

  widths.forEach((value: unknown, index: number) => assertPositiveNumber(value, `${path}.columnWidths[${index}]`));
  heights.forEach((value: unknown, index: number) => assertPositiveNumber(value, `${path}.rowHeights[${index}]`));

  if (!Array.isArray(entity.cells) || entity.cells.length !== heights.length) {
    throw new CadIoValidationError("Table cells must have one row per row height", `${path}.cells`);
  }

  entity.cells.forEach((row: unknown, rowIndex: number) => {
    const rowPath = `${path}.cells[${rowIndex}]`;

    if (!Array.isArray(row) || row.length !== widths.length) {
      throw new CadIoValidationError("Table row must have one cell per column", rowPath);
    }

    row.forEach((cellValue: unknown, colIndex: number) => {
      const cellPath = `${rowPath}[${colIndex}]`;
      const cell = assertRecord(cellValue, cellPath);

      if (typeof cell.text !== "string") {
        throw new CadIoValidationError("Table cell text must be a string", `${cellPath}.text`);
      }

      assertOneOf(cell.align, TABLE_ALIGN_VALUES, `${cellPath}.align`);
      assertOptionalPositiveNumber(cell.textHeight, `${cellPath}.textHeight`);
      assertOptionalBoolean(cell.bold, `${cellPath}.bold`);
      assertOptionalString(cell.color, `${cellPath}.color`);
      assertOptionalString(cell.fill, `${cellPath}.fill`);
    });
  });

  if (!Array.isArray(entity.merges)) {
    throw new CadIoValidationError("Table merges must be an array", `${path}.merges`);
  }

  entity.merges.forEach((mergeValue: unknown, index: number) => {
    const mergePath = `${path}.merges[${index}]`;
    const merge = assertRecord(mergeValue, mergePath);

    for (const key of ["row", "col", "rowSpan", "colSpan"]) {
      if (!Number.isInteger(merge[key]) || (merge[key] as number) < 0) {
        throw new CadIoValidationError("Merge values must be non-negative integers", `${mergePath}.${key}`);
      }
    }

    if ((merge.rowSpan as number) < 1 || (merge.colSpan as number) < 1
      || (merge.row as number) + (merge.rowSpan as number) > heights.length
      || (merge.col as number) + (merge.colSpan as number) > widths.length) {
      throw new CadIoValidationError("Merge must be inside the table", mergePath);
    }
  });

  for (const key of ["marginX", "marginY"]) {
    assertFiniteNumber(entity[key], `${path}.${key}`);

    if ((entity[key] as number) < 0) {
      throw new CadIoValidationError("Value must not be negative", `${path}.${key}`);
    }
  }

  for (const key of ["titleRow", "headerRow", "outerBorder", "innerBorder"]) {
    if (typeof entity[key] !== "boolean") {
      throw new CadIoValidationError("Value must be a boolean", `${path}.${key}`);
    }
  }

  validateTableRoleStyle(entity.title, `${path}.title`);
  validateTableRoleStyle(entity.header, `${path}.header`);
  validateTableRoleStyle(entity.data, `${path}.data`);
}

function validateAnnotation(entity: Record<string, unknown>, path: string): void {
  assertRequiredOneOf(entity.kind, ["level", "slope", "table", "multileader", "gridTable"], `${path}.kind`);

  if (entity.kind === "multileader") {
    validateMultiLeader(entity, path);
    return;
  }

  if (entity.kind === "gridTable") {
    validateGridTable(entity, path);
    return;
  }

  assertPositiveNumber(entity.textHeight, `${path}.textHeight`);
  assertDecimals(entity.decimals, `${path}.decimals`);
  assertOptionalString(entity.prefix, `${path}.prefix`);
  assertOptionalString(entity.label, `${path}.label`);

  if (entity.kind === "level") {
    validatePoint(entity.position, `${path}.position`);
    validatePoint(entity.textPoint, `${path}.textPoint`);
    assertRequiredOneOf(entity.symbol, ["plan", "section"], `${path}.symbol`);
    const value = assertRecord(entity.value, `${path}.value`);
    assertRequiredOneOf(value.source, ["manual", "terrain", "reference"], `${path}.value.source`);

    if (value.source === "reference") {
      const reference = assertRecord(value.reference, `${path}.value.reference`);
      assertFiniteNumber(reference.y, `${path}.value.reference.y`);
      assertFiniteNumber(reference.elevation, `${path}.value.reference.elevation`);
      assertPositiveNumber(reference.metersPerUnit, `${path}.value.reference.metersPerUnit`);
      assertOptionalString(value.alignmentId, `${path}.value.alignmentId`);
    } else {
      assertFiniteNumber(value.elevation, `${path}.value.elevation`);
      assertOptionalStringArray(value.layerIds, `${path}.value.layerIds`);
    }

    return;
  }

  if (entity.kind === "slope") {
    validatePoint(entity.start, `${path}.start`);
    validatePoint(entity.end, `${path}.end`);

    if (entity.labelPoint !== undefined) {
      validatePoint(entity.labelPoint, `${path}.labelPoint`);
    }

    assertPositiveNumber(entity.metersPerUnit, `${path}.metersPerUnit`);
    assertRequiredOneOf(entity.format, ["percent", "ratio", "degrees"], `${path}.format`);
    assertRequiredOneOf(entity.arrow, ["downhill", "forward"], `${path}.arrow`);
    assertOptionalBoolean(entity.showElevations, `${path}.showElevations`);
    const value = assertRecord(entity.value, `${path}.value`);
    assertRequiredOneOf(value.source, ["points", "terrain", "view", "manual"], `${path}.value.source`);

    if (value.source === "view") {
      assertPositiveNumber(value.verticalExaggeration, `${path}.value.verticalExaggeration`);
      assertOptionalString(value.alignmentId, `${path}.value.alignmentId`);
    } else if (value.source === "manual") {
      assertFiniteNumber(value.rise, `${path}.value.rise`);
    } else {
      assertFiniteNumber(value.startElevation, `${path}.value.startElevation`);
      assertFiniteNumber(value.endElevation, `${path}.value.endElevation`);
      assertOptionalStringArray(value.layerIds, `${path}.value.layerIds`);
    }

    return;
  }

  validatePoint(entity.position, `${path}.position`);
  assertOptionalString(entity.title, `${path}.title`);
  assertOptionalBoolean(entity.closed, `${path}.closed`);

  if (typeof entity.georeferenced !== "boolean") {
    throw new CadIoValidationError("Table georeferenced must be a boolean", `${path}.georeferenced`);
  }

  if (typeof entity.title !== "string") {
    throw new CadIoValidationError("Table title must be a string", `${path}.title`);
  }

  if (entity.rowsPerBlock !== undefined && !(Number.isInteger(entity.rowsPerBlock) && (entity.rowsPerBlock as number) > 0)) {
    throw new CadIoValidationError("Table rowsPerBlock must be a positive integer", `${path}.rowsPerBlock`);
  }

  if (!Array.isArray(entity.columns) || entity.columns.length === 0) {
    throw new CadIoValidationError("Table columns must be a non-empty array", `${path}.columns`);
  }

  entity.columns.forEach((column: unknown, index: number) => assertRequiredOneOf(column, COORDINATE_COLUMNS, `${path}.columns[${index}]`));

  if (!Array.isArray(entity.rows)) {
    throw new CadIoValidationError("Table rows must be an array", `${path}.rows`);
  }

  entity.rows.forEach((item: unknown, index: number) => {
    const rowPath = `${path}.rows[${index}]`;
    const row = assertRecord(item, rowPath);

    if (typeof row.label !== "string") {
      throw new CadIoValidationError("Table row label must be a string", `${rowPath}.label`);
    }

    assertFiniteNumber(row.easting, `${rowPath}.easting`);
    assertFiniteNumber(row.northing, `${rowPath}.northing`);
    assertOptionalString(row.code, `${rowPath}.code`);

    if (row.elevation !== undefined) {
      assertFiniteNumber(row.elevation, `${rowPath}.elevation`);
    }
  });

  if (entity.source !== undefined) {
    const source = assertRecord(entity.source, `${path}.source`);
    assertRequiredOneOf(source.type, ["points", "vertices"], `${path}.source.type`);

    if (source.type === "vertices") {
      assertString(source.entityId, `${path}.source.entityId`);
      assertOptionalString(source.labelPrefix, `${path}.source.labelPrefix`);
      assertOptionalBoolean(source.terrainElevation, `${path}.source.terrainElevation`);
      assertOptionalStringArray(source.terrainLayerIds, `${path}.source.terrainLayerIds`);

      if (source.labels !== undefined) {
        if (!Array.isArray(source.labels)) {
          throw new CadIoValidationError("Table source labels must be an array", `${path}.source.labels`);
        }

        source.labels.forEach((item: unknown, index: number) => {
          const link = assertRecord(item, `${path}.source.labels[${index}]`);

          if (typeof link.id !== "string") {
            throw new CadIoValidationError("Table label id must be a string", `${path}.source.labels[${index}].id`);
          }

          validatePoint(link.at, `${path}.source.labels[${index}].at`);
        });
      }
    } else {
      if (source.entityIds !== undefined && (!Array.isArray(source.entityIds) || source.entityIds.some((id: unknown) => typeof id !== "string"))) {
        throw new CadIoValidationError("Table source entityIds must be an array of strings", `${path}.source.entityIds`);
      }

      assertOptionalStringArray(source.layerIds, `${path}.source.layerIds`);
    }
  }
}

function assertRecord(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new CadIoValidationError("Value must be an object", path);
  }

  return value;
}

function assertRequiredOneOf(value: unknown, allowed: ReadonlyArray<string>, path: string): void {
  if (value === undefined) {
    throw new CadIoValidationError(`Value must be one of: ${allowed.join(", ")}`, path);
  }

  assertOneOf(value, allowed, path);
}

function assertOptionalString(value: unknown, path: string): void {
  if (value !== undefined && typeof value !== "string") {
    throw new CadIoValidationError("Value must be a string", path);
  }
}

function assertOptionalStringArray(value: unknown, path: string): void {
  if (value !== undefined && (!Array.isArray(value) || value.some((item: unknown) => typeof item !== "string"))) {
    throw new CadIoValidationError("Value must be an array of strings", path);
  }
}

function assertOptionalBoolean(value: unknown, path: string): void {
  if (value !== undefined && typeof value !== "boolean") {
    throw new CadIoValidationError("Value must be a boolean", path);
  }
}

// Casas decimais aceitas na escrita de cotas, declividades e coordenadas.
function assertDecimals(value: unknown, path: string): void {
  if (!(Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 10)) {
    throw new CadIoValidationError("Value must be an integer between 0 and 10", path);
  }
}

// Hachura: laços fechados (≥ 3 vértices, bulges opcionais) e preenchimento sólido ou por padrão de linhas.
function validateHatch(entity: Record<string, unknown>, path: string): void {
  const loops = entity.loops;

  if (!Array.isArray(loops) || loops.length === 0) {
    throw new CadIoValidationError("Hatch loops must be a non-empty array", `${path}.loops`);
  }

  loops.forEach((loop: unknown, index: number) => {
    const loopPath = `${path}.loops[${index}]`;

    if (!isRecord(loop) || !Array.isArray((loop as { points?: unknown }).points)) {
      throw new CadIoValidationError("Hatch loop must have a points array", loopPath);
    }

    const points = (loop as { points: unknown[] }).points;

    const bulgeValues = (loop as { bulges?: unknown }).bulges;
    // Um círculo inteiro é um laço de 2 vértices com bulge 1 em cada trecho.
    const hasArc = Array.isArray(bulgeValues) && bulgeValues.some((value) => typeof value === "number" && value !== 0);

    if (points.length < 3 && !(points.length === 2 && hasArc)) {
      throw new CadIoValidationError("Hatch loop must have at least 3 points (or 2 with arcs)", `${loopPath}.points`);
    }

    points.forEach((point, pointIndex) => validatePoint(point, `${loopPath}.points[${pointIndex}]`));

    const bulges = (loop as { bulges?: unknown }).bulges;

    if (bulges !== undefined) {
      if (!Array.isArray(bulges) || bulges.length !== points.length) {
        throw new CadIoValidationError("Hatch bulges must have one value per point", `${loopPath}.bulges`);
      }

      bulges.forEach((bulge, bulgeIndex) => assertFiniteNumber(bulge, `${loopPath}.bulges[${bulgeIndex}]`));
    }
  });

  if (entity.fill !== "solid" && entity.fill !== "pattern") {
    throw new CadIoValidationError("Hatch fill must be 'solid' or 'pattern'", `${path}.fill`);
  }

  assertOneOf(entity.islands, ["normal", "outer", "ignore"], `${path}.islands`);

  if (entity.fill === "pattern") {
    const pattern = entity.pattern;

    if (!isRecord(pattern)) {
      throw new CadIoValidationError("Hatch pattern must be an object", `${path}.pattern`);
    }

    assertString((pattern as { name?: unknown }).name, `${path}.pattern.name`);
    assertPositiveNumber((pattern as { scale?: unknown }).scale, `${path}.pattern.scale`);
    assertFiniteNumber((pattern as { angle?: unknown }).angle, `${path}.pattern.angle`);

    const families = (pattern as { families?: unknown }).families;

    if (families !== undefined) {
      if (!Array.isArray(families)) {
        throw new CadIoValidationError("Hatch pattern families must be an array", `${path}.pattern.families`);
      }

      families.forEach((item: unknown, index: number) => {
        const itemPath = `${path}.pattern.families[${index}]`;

        if (!isRecord(item)) {
          throw new CadIoValidationError("Hatch family must be an object", itemPath);
        }

        assertFiniteNumber((item as { angle?: unknown }).angle, `${itemPath}.angle`);
        validatePoint((item as { origin?: unknown }).origin, `${itemPath}.origin`);
        validatePoint((item as { offset?: unknown }).offset, `${itemPath}.offset`);
        const dashes = (item as { dashes?: unknown }).dashes;

        if (!Array.isArray(dashes)) {
          throw new CadIoValidationError("Hatch family dashes must be an array", `${itemPath}.dashes`);
        }

        dashes.forEach((dash, dashIndex) => assertFiniteNumber(dash, `${itemPath}.dashes[${dashIndex}]`));
      });
    }
  }
}
