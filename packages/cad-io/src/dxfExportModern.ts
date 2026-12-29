import {
  LINE_TYPES,
  lineTypeInfo,
  type LineType,
  attributeDefinitions,
  attributeInDrawing,
  collectImageEntities,
  entityBoundingBox,
  findBlockDefinition,
  imageDefinitionOf,
  hatchFamilies,
  hatchFillLoopIndexes,
  hatchSeedPoint,
  isAttributeDefinition,
  isClippedViewport,
  isUsableClip,
  resolveDimensionStyle,
  viewportBoundingBox,
  viewportOutline,
  viewportPaperPerUnit,
  viewportPaperToModel,
  type AttributeDefinitionEntity,
  type BlockDefinition,
  type BlockReferenceEntity,
  type CadDocument,
  type CadEntity,
  type CadImageDefinition,
  type CadLayer,
  type CadLayout,
  type CadXrefDefinition,
  type ImageEntity,
  type DimensionEntity,
  type DimensionStyle,
  type HatchEntity,
  type TextEntity,
  type ViewportEntity
} from "@cad-web/cad-core";
import { xrefFileName } from "./dxfXref";
import { pointLabelTexts } from "@cad-web/cad-core";
import {
  arcVisualAngles,
  hatchLoopBulge,
  worldRadiansToVisualDegrees,
  TEXT_LINE_SPACING_RATIO,
  type Point2D,
  convertUnit
} from "@cad-web/cad-geometry";
import { annotationsAsBlocks } from "./dxfAnnotations";
import { DXF_ANNOTATION_APP, embeddedAnnotationOf, encodeAnnotationChunks } from "./dxfAnnotationData";
import { aciToHex } from "./dxfColors";
import { encodeCaret, DXF_MTEXT_LINE_RATIO, DXF_TEXT_CAP_RATIO } from "./dxfText";
import { thicknessToLineweight } from "./dxfLineweight";
import { buildDimensionExport as buildDimensionExportUnsafe, type DimensionExport, type DimensionPrimitive } from "./dxfDimension";

// Uma cota com definição malformada (campos ausentes) vira null em vez de derrubar a exportação inteira.
function buildDimensionExport(document: CadDocument, entity: DimensionEntity): DimensionExport | null {
  try {
    return buildDimensionExportUnsafe(document, entity);
  } catch {
    return null;
  }
}

/**
 * Exportação para DXF ASCII (R2000 ou R2018), o par da importação de dxf.ts.
 *
 * Convenções (o inverso exato da importação):
 * - O documento tem Y para baixo e geometria em mm; o DXF tem Y para cima, então todo Y troca de sinal, os ângulos
 *   viram graus anti-horários (worldRadiansToVisualDegrees) e as medidas são divididas pela unidade de saída
 *   ($INSUNITS). Por padrão a unidade de saída é a unidade de trabalho do documento (displayUnit).
 * - Camadas (cor ACI + cor verdadeira, desligada, bloqueada), blocos (BLOCK/INSERT com escala, rotação e espelhamento),
 *   LINE, CIRCLE, ARC, ELLIPSE (inclusive arcos), LWPOLYLINE (polylines e retângulos), SPLINE (B-spline cúbica exata a
 *   partir da cadeia de Béziers), TEXT/MTEXT com estilos de fonte e DIMENSION nativa com bloco anônimo (*D) e DIMSTYLE
 *   são gravados com handles, proprietários e tabelas completas, como o AutoCAD espera.
 * - O arquivo sai em pedaços de texto (gerador), então um desenho de dezenas de milhares de objetos não exige uma
 *   única string gigante nem trava a interface.
 */

export type DxfExportVersion = "R2000" | "R2018";
export type DxfExportUnit = "auto" | "um" | "mm" | "cm" | "m" | "km" | "in";
// "native": DIMENSION do DXF (editável no AutoCAD) com bloco anônimo; "exploded": linhas, setas e texto soltos.
export type DxfExportDimensionMode = "native" | "exploded";

export type DxfExportOptions = Readonly<{
  version?: DxfExportVersion;
  unit?: DxfExportUnit;
  dimensions?: DxfExportDimensionMode;
  // Caminho que cada IMAGEDEF grava para o arquivo de imagem. Sem ele: o nome do arquivo (a imagem fica ao lado do DXF)
  // e, para uma imagem sem arquivo, o caminho original que o desenho guardava.
  imagePath?: (definition: CadImageDefinition) => string;
  // Caminho que o bloco de cada referência externa (XREF) grava. Sem ele: o caminho original do arquivo ou o nome dele
  // (a referência fica ao lado do DXF); uma referência da nuvem vira "<nome>.dxf".
  xrefPath?: (xref: CadXrefDefinition) => string;
}>;

export type DxfExportReport = Readonly<{
  version: DxfExportVersion;
  unit: string;
  // Milímetros por unidade de saída (a geometria é dividida por este fator).
  scaleFromMillimeters: number;
  // Entidades do desenho gravadas no espaço modelo (referências de bloco e cotas incluídas).
  entities: number;
  blocks: number;
  layers: number;
  // Layouts de papel gravados e, neles, as janelas (VIEWPORT) e as entidades do espaço papel.
  layouts: number;
  viewports: number;
  paperEntities: number;
  byType: Readonly<Record<string, number>>;
  // Entidades não gravadas (geometria inválida, bloco inexistente ou recursivo), com a contagem.
  skipped: Readonly<Record<string, number>>;
  warnings: ReadonlyArray<string>;
}>;

export type DxfExport = Readonly<{
  // Pedaços de texto do arquivo, na ordem; o relatório só fica completo depois de consumir todos.
  chunks: Iterable<string>;
  report: () => DxfExportReport;
}>;

const UNITS: Readonly<Record<Exclude<DxfExportUnit, "auto">, Readonly<{ code: number; factor: number; label: string }>>> = {
  um: { code: 13, factor: 0.001, label: "micrometers" },
  mm: { code: 4, factor: 1, label: "millimeters" },
  cm: { code: 5, factor: 10, label: "centimeters" },
  m: { code: 6, factor: 1000, label: "meters" },
  km: { code: 7, factor: 1_000_000, label: "kilometers" },
  in: { code: 1, factor: 25.4, label: "inches" }
};

const NEW_LINE = "\r\n";
const FLUSH_SIZE = 1 << 16;
const TWO_PI = Math.PI * 2;
const EPSILON = 1e-9;
const FALLBACK_FONT = "Arial";

// Handles fixos das tabelas e objetos estruturais; os demais (camadas, estilos, blocos, entidades) vêm de 0x100.
const H = {
  layerTable: "1",
  ltypeTable: "2",
  appidTable: "3",
  dimstyleTable: "4",
  styleTable: "5",
  ucsTable: "6",
  viewTable: "7",
  vportTable: "8",
  blockRecordTable: "9",
  rootDictionary: "A",
  groupDictionary: "B",
  layoutDictionary: "C",
  vport: "10",
  appidAcad: "11",
  ltypeByBlock: "12",
  ltypeByLayer: "13",
  ltypeContinuous: "14",
  ltypeDashed: "15",
  ltypeDot: "16",
  styleStandard: "17",
  dimstyleStandard: "18",
  modelRecord: "19",
  paperRecord: "1A",
  modelBlock: "1B",
  modelEndBlock: "1C",
  paperBlock: "1D",
  paperEndBlock: "1E",
  modelLayout: "1F",
  paperLayout: "20"
} as const;
const FIRST_DYNAMIC_HANDLE = 0x100;

// Cor de um elemento: hex do documento, "ByBlock" (cota dentro do bloco anônimo) ou ByLayer (indefinido).
type Look = Readonly<{ color?: string | "byblock"; lineType?: LineType; lineweight?: number }>;

type TextStyleKey = string;

// Um layout (espaço de papel) no arquivo: nome, bloco `*Paper_Space[N]` com handles próprios e as entidades em mm de papel.
// O primeiro usa os handles fixos (e as entidades vão na seção ENTITIES); os demais, os blocos `*Paper_SpaceN`.
type LayoutPlan = Readonly<{
  layout: CadLayout | null;
  name: string;
  blockName: string;
  record: string;
  block: string;
  endBlock: string;
  handle: string;
  width: number;
  height: number;
  entities: ReadonlyArray<CadEntity>;
}>;

type Prepared = {
  scale: number;
  // Layouts de papel (sempre ao menos um, vazio quando o desenho não tem layouts) e a camada "Defpoints" das janelas
  // sem moldura (null = nenhuma janela precisa dela; `create` = ainda não existe e é gravada junto das camadas).
  layouts: LayoutPlan[];
  defpoints: Readonly<{ name: string; create: boolean }> | null;
  unitCode: number;
  unitLabel: string;
  layerNames: Map<string, string>;
  layers: CadLayer[];
  blockNames: Map<string, string>;
  blockRecords: Map<string, string>;
  // Blocos que alcançam a si mesmos: as referências recursivas são descartadas.
  reachable: Map<string, Set<string>>;
  textStyles: Map<TextStyleKey, Readonly<{ name: string; family: string; bold: boolean; italic: boolean }>>;
  dimStyleNames: Map<string, string>;
  dimBlocks: Map<DimensionEntity, Readonly<{ name: string; record: string }>>;
  extents: Readonly<{ minX: number; minY: number; maxX: number; maxY: number }> | null;
  // Primeiro handle livre depois dos que a preparação reservou (registros de bloco).
  firstFreeHandle: number;
  handleSeedBound: number;
};

export function createDxfExport(document: CadDocument, options: DxfExportOptions = {}): DxfExport {
  // Sem validação estrita: entidades inválidas são puladas e contadas no relatório, em vez de bloquear a exportação.
  const exporter = new DxfExporter(annotationsAsBlocks(document), options);
  return { chunks: exporter.chunks(), report: () => exporter.buildReport() };
}

export function* createDxfExportChunks(document: CadDocument, options: DxfExportOptions = {}): Iterable<string> {
  yield* createDxfExport(document, options).chunks;
}

export function serializeCadDocumentToDxfModern(document: CadDocument, options: DxfExportOptions = {}): string {
  return Array.from(createDxfExport(document, options).chunks).join("");
}

// ------------------------------------------------------------------------------------------------
// Formatação
// ------------------------------------------------------------------------------------------------

function fmt(value: number): string {
  if (!Number.isFinite(value)) {
    return "0.0";
  }

  const rounded = Math.round(value * 1e9) / 1e9;

  if (Math.abs(rounded) < 1e-9) {
    return "0.0";
  }

  let text = String(rounded);

  if (text.includes("e")) {
    text = rounded.toFixed(9).replace(/0+$/, "");
  }

  return text.includes(".") ? (text.endsWith(".") ? `${text}0` : text) : `${text}.0`;
}

const INVALID_NAME_CHARS = /[<>/\\":;?*|=`\u0000-\u001f\u007f]/g;

function sanitizeName(raw: string, fallback: string): string {
  const cleaned = raw.replace(INVALID_NAME_CHARS, "_").trim().slice(0, 255);
  return cleaned === "" ? fallback : cleaned;
}

function uniqueName(base: string, used: Set<string>): string {
  let name = base;
  let suffix = 2;

  while (used.has(name.toLowerCase())) {
    name = `${base.slice(0, 250)}_${suffix}`;
    suffix += 1;
  }

  used.add(name.toLowerCase());
  return name;
}

function hexToRgb(hex: string): [number, number, number] | null {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());

  if (match === null) {
    return null;
  }

  const digits = match[1]!.length === 3 ? match[1]!.split("").map((char) => char + char).join("") : match[1]!;
  return [parseInt(digits.slice(0, 2), 16), parseInt(digits.slice(2, 4), 16), parseInt(digits.slice(4, 6), 16)];
}

type AciPalette = Readonly<{ rgb: ReadonlyArray<readonly [number, number, number]>; exact: ReadonlyMap<number, number> }>;
let cachedPalette: AciPalette | null = null;

function aciPalette(): AciPalette {
  if (cachedPalette !== null) {
    return cachedPalette;
  }

  const rgb: Array<readonly [number, number, number]> = [];
  const exact = new Map<number, number>();

  for (let index = 1; index <= 255; index += 1) {
    const hex = aciToHex(index);
    const parsed = hex === null ? null : hexToRgb(hex);

    if (parsed !== null) {
      rgb.push(parsed);
      const key = (parsed[0] << 16) | (parsed[1] << 8) | parsed[2];

      if (!exact.has(key)) {
        exact.set(key, index);
      }
    } else {
      rgb.push([0, 0, 0]);
    }
  }

  cachedPalette = { rgb, exact };
  return cachedPalette;
}

// Índice ACI mais próximo de uma cor e a cor verdadeira (24 bits) quando não for exata.
function resolveAci(hex: string): Readonly<{ aci: number; trueColor: number | null }> | null {
  const parsed = hexToRgb(hex);

  if (parsed === null) {
    return null;
  }

  const key = (parsed[0] << 16) | (parsed[1] << 8) | parsed[2];
  const palette = aciPalette();
  const exact = palette.exact.get(key);

  if (exact !== undefined) {
    return { aci: exact, trueColor: null };
  }

  let best = 7;
  let bestDistance = Infinity;

  for (let index = 0; index < palette.rgb.length; index += 1) {
    const [red, green, blue] = palette.rgb[index]!;
    const distance = (red - parsed[0]) ** 2 + (green - parsed[1]) ** 2 + (blue - parsed[2]) ** 2;

    if (distance < bestDistance) {
      bestDistance = distance;
      best = index + 1;
    }
  }

  return { aci: best, trueColor: key };
}

function finitePoint(point: Point2D | undefined): point is Point2D {
  return point !== undefined && Number.isFinite(point.x) && Number.isFinite(point.y);
}

// Polígono em pixels que é um retângulo alinhado aos eixos (quatro vértices em dois valores de x e dois de y).
function axisRectangle(points: ReadonlyArray<Point2D>): Readonly<{ minX: number; minY: number; maxX: number; maxY: number }> | null {
  if (points.length !== 4) {
    return null;
  }

  const xs = [...new Set(points.map((point) => Math.round(point.x * 1e6) / 1e6))];
  const ys = [...new Set(points.map((point) => Math.round(point.y * 1e6) / 1e6))];

  return xs.length === 2 && ys.length === 2 ? { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) } : null;
}

function normalizeRadians(value: number): number {
  const normalized = ((value % TWO_PI) + TWO_PI) % TWO_PI;
  return normalized;
}

// Flags do grupo 70 de ATTDEF e ATTRIB: 1 invisível, 2 constante, 4 verificar, 8 predefinido.
function attributeFlags(definition: AttributeDefinitionEntity, invisible: boolean): number {
  const { constant, verify, preset } = definition.attribute;
  return (invisible ? 1 : 0) | (constant === true ? 2 : 0) | (verify === true ? 4 : 0) | (preset === true ? 8 : 0);
}

function fontFamilyOf(entity: TextEntity): string {
  const first = (entity.fontFamily ?? "").split(",")[0]?.replace(/["']/g, "").trim() ?? "";

  if (first === "") {
    return FALLBACK_FONT;
  }

  const generic: Readonly<Record<string, string>> = { "sans-serif": "Arial", serif: "Times New Roman", monospace: "Courier New", "system-ui": "Arial" };
  return generic[first.toLowerCase()] ?? first;
}

// ------------------------------------------------------------------------------------------------
// Exportador
// ------------------------------------------------------------------------------------------------

// Alguma inserção (no desenho, nos layouts ou dentro de blocos) tem recorte ligado?
function hasBlockClips(document: CadDocument): boolean {
  const clipped = (entities: ReadonlyArray<CadEntity>) => entities.some((entity) => entity.type === "block" && entity.clipOff !== true && isUsableClip(entity.clip));

  return clipped(document.entities) || (document.layouts ?? []).some((layout) => clipped(layout.entities)) || (document.blocks ?? []).some((block) => clipped(block.entities));
}

class DxfExporter {
  private readonly modern: boolean;
  private readonly p: Prepared;
  private readonly nativeDimensions: boolean;
  private out = "";
  private nextHandle = FIRST_DYNAMIC_HANDLE;
  private readonly byType = new Map<string, number>();
  private readonly skipped = new Map<string, number>();
  private readonly warnings: string[] = [];
  private exportedEntities = 0;
  private exportedViewports = 0;
  private exportedPaperEntities = 0;
  private warnedColor = false;
  // Arquivos de imagem gravados: o IMAGEDEF de cada definição (handle sob demanda, antes do OBJECTS) e os reatores.
  private readonly imageFiles = new Map<string, Readonly<{ handle: string; definition: CadImageDefinition; entityHandles: string[]; reactors: string[]; width: number; height: number }>>();
  private readonly imagePathOf: (definition: CadImageDefinition) => string;
  private readonly xrefPathOf: (xref: CadXrefDefinition) => string;
  private readonly hasImages: boolean;
  // Há inserções recortadas (XCLIP): o SPATIAL_FILTER precisa da classe e dos dicionários de cada uma.
  private readonly hasClips: boolean;
  // Há chamadas e tabelas que viajam como bloco com o objeto nos dados estendidos: o aplicativo precisa estar registrado.
  private readonly hasEmbedded: boolean;
  private readonly clipFilters: Array<Readonly<{ insert: string; extension: string; filterDictionary: string; filter: string; points: ReadonlyArray<Point2D>; inverse: ReadonlyArray<number>; forward: ReadonlyArray<number> }>> = [];
  private readonly frameVisible: boolean;

  constructor(private readonly document: CadDocument, options: DxfExportOptions) {
    this.modern = (options.version ?? "R2018") === "R2018";
    this.nativeDimensions = (options.dimensions ?? "native") === "native";
    this.p = this.prepare(options);
    this.us = this.p.scale;
    this.nextHandle = this.p.firstFreeHandle;
    this.version = options.version ?? "R2018";
    const images = collectImageEntities(document);
    this.hasImages = images.length > 0;
    // O quadro das imagens é uma variável do desenho (RASTERVARIABLES): oculto só quando nenhuma imagem o mostra.
    this.frameVisible = images.some((image) => image.showFrame !== false);
    this.xrefPathOf = options.xrefPath ?? ((xref) => (xref.source.kind === "file" ? xref.source.path ?? xref.source.fileName : `${xrefFileName(xref.source.name).replace(/\.[^.]*$/, "") || xref.name}.dxf`));
    this.hasClips = hasBlockClips(document);
    this.hasEmbedded = (document.blocks ?? []).some((block) => embeddedAnnotationOf(block) !== undefined);
    this.imagePathOf = options.imagePath ?? ((definition) => (definition.hash === undefined ? definition.path ?? definition.name : definition.name));
  }

  private readonly version: DxfExportVersion;

  // Espaço de gravação: no modelo, mm do desenho na unidade de saída e Y invertido; no papel, mm de papel (escala 1) e o
  // Y medido da base da folha (o papel do documento tem a origem no canto superior esquerdo e o do DXF, no inferior).
  private us = 1;
  private yOffset = 0;
  private inPaper = false;
  private readonly layerHandles = new Map<string, string>();

  buildReport(): DxfExportReport {
    return {
      version: this.version,
      unit: this.p.unitLabel,
      scaleFromMillimeters: this.p.scale,
      entities: this.exportedEntities,
      blocks: this.document.blocks?.length ?? 0,
      layers: this.p.layers.length,
      layouts: this.document.layouts?.length ?? 0,
      viewports: this.exportedViewports,
      paperEntities: this.exportedPaperEntities,
      byType: Object.fromEntries(this.byType),
      skipped: Object.fromEntries(this.skipped),
      warnings: this.warnings
    };
  }

  // ---- preparação (uma passada barata antes de gravar, para tabelas, handles e extensão) ----

  // Nome válido para o DXF; no R2000 também sem acentos (ver nm), antes de checar a unicidade.
  private cleanName(raw: string, fallback: string): string {
    const folded = this.modern ? raw : raw.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\u0020-\u007e]/g, "_");
    return sanitizeName(folded, fallback);
  }

  private prepare(options: DxfExportOptions): Prepared {
    const document = this.document;
    const requested = options.unit ?? "auto";
    const unitKey: Exclude<DxfExportUnit, "auto"> =
      requested !== "auto" ? requested : ((document.displayUnit ?? (document.units === "in" ? "in" : document.units)) as Exclude<DxfExportUnit, "auto">);
    const unit = UNITS[unitKey] ?? UNITS.mm;

    // Camadas: o nome vira único e válido; "0" é obrigatório (a camada layer_0 do documento assume esse nome).
    const usedLayerNames = new Set<string>(["0"]);
    const layerNames = new Map<string, string>();
    const layers = [...document.layers].sort((a, b) => a.order - b.order);
    const hasLayerZero = layers.some((layer) => layer.name.trim() === "0");
    let zeroAssigned = false;

    for (const layer of layers) {
      if (!zeroAssigned && (layer.name.trim() === "0" || (layer.id === "layer_0" && !hasLayerZero))) {
        zeroAssigned = true;
        layerNames.set(layer.id, "0");
        continue;
      }

      layerNames.set(layer.id, uniqueName(this.cleanName(layer.name, "Layer"), usedLayerNames));
    }

    // Blocos: nomes únicos, sem o prefixo "*" (reservado), e fecho transitivo para barrar referências recursivas.
    const blocks = document.blocks ?? [];
    const usedBlockNames = new Set<string>();
    const blockNames = new Map<string, string>();
    const blockRecords = new Map<string, string>();
    let handleCounter = FIRST_DYNAMIC_HANDLE;
    const reserve = (): string => (handleCounter++).toString(16).toUpperCase();

    for (const block of blocks) {
      const safe = this.cleanName(block.name.replace(/^\*+/, ""), "Block");
      blockNames.set(block.name, uniqueName(safe, usedBlockNames));
      blockRecords.set(block.name, reserve());
    }

    // Referências externas: um bloco sem entidades por referência (flag 4 e o caminho do arquivo).
    for (const xref of document.xrefs ?? []) {
      blockNames.set(xref.name, uniqueName(this.cleanName(xref.name, "Xref"), usedBlockNames));
      blockRecords.set(xref.name, reserve());
    }

    // Layouts: nomes únicos e válidos ("Model" é o espaço modelo) e um bloco `*Paper_Space` por layout.
    const usedLayoutNames = new Set<string>(["model"]);
    const layoutSources: ReadonlyArray<CadLayout | null> = (document.layouts ?? []).length > 0 ? document.layouts! : [null];
    const layouts: LayoutPlan[] = layoutSources.map((layout, index) => {
      const first = index === 0;
      return {
        layout,
        name: uniqueName(this.cleanName(layout?.name ?? "Layout1", "Layout"), usedLayoutNames),
        blockName: first ? "*Paper_Space" : `*Paper_Space${index - 1}`,
        record: first ? H.paperRecord : reserve(),
        block: first ? H.paperBlock : reserve(),
        endBlock: first ? H.paperEndBlock : reserve(),
        handle: first ? H.paperLayout : reserve(),
        width: layout?.paper.widthMm ?? 420,
        height: layout?.paper.heightMm ?? 297,
        entities: layout?.entities ?? []
      };
    });
    const frameless = layouts.some((plan) => plan.entities.some((entity) => entity.type === "viewport" && entity.showFrame === false));
    const existingDefpoints = [...layerNames.values()].find((name) => name.toLowerCase() === "defpoints");
    const defpoints = !frameless ? null : { name: existingDefpoints ?? "Defpoints", create: existingDefpoints === undefined };

    const reachable = new Map<string, Set<string>>();
    const directRefs = new Map<string, Set<string>>();

    for (const block of blocks) {
      directRefs.set(block.name, new Set(block.entities.filter((entity) => entity.type === "block").map((entity) => (entity as { blockName: string }).blockName)));
    }

    for (const block of blocks) {
      const seen = new Set<string>();
      const stack = [...(directRefs.get(block.name) ?? [])];

      while (stack.length > 0) {
        const name = stack.pop()!;

        if (!seen.has(name)) {
          seen.add(name);
          stack.push(...(directRefs.get(name) ?? []));
        }
      }

      reachable.set(block.name, seen);
    }

    // Estilos de texto (fonte, negrito, itálico) e de cota usados.
    const textStyles = new Map<TextStyleKey, { name: string; family: string; bold: boolean; italic: boolean }>();
    const usedStyleNames = new Set<string>(["standard"]);
    const dimBlocks = new Map<DimensionEntity, { name: string; record: string }>();
    let dimensionCount = 0;
    let entityTotal = 0;
    // Handles além de um por entidade: o desenho solto de uma cota e os ATTRIB (e o SEQEND) de uma inserção.
    let extraHandles = 0;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    const visit = (entity: CadEntity, topLevel: boolean, paper = false): void => {
      entityTotal += 1;

      // Janela de layout: a própria janela e o polígono de recorte (duas entidades no arquivo).
      if (entity.type === "viewport") {
        extraHandles += 2;
      }

      if (entity.type === "text") {
        const family = fontFamilyOf(entity);
        const bold = entity.bold === true;
        const italic = entity.italic === true;
        const key = `${family.toLowerCase()}|${bold}|${italic}`;

        if (!textStyles.has(key)) {
          const isDefault = family === FALLBACK_FONT && !bold && !italic;
          textStyles.set(key, { name: isDefault ? "Standard" : uniqueName(this.cleanName(`${family}${bold ? "_B" : ""}${italic ? "_I" : ""}`, "Font"), usedStyleNames), family, bold, italic });
        }
      }

      if (entity.type === "dimension") {
        extraHandles += 24;
      }

      if (entity.type === "block") {
        const definition = findBlockDefinition(blocks, entity.blockName);
        extraHandles += definition === undefined ? 0 : attributeDefinitions(definition.entities).length + 1;
      }

      // As cotas do papel saem sempre explodidas (o bloco anônimo da cota nativa mora no espaço modelo).
      if (entity.type === "dimension" && this.nativeDimensions && !paper) {
        dimensionCount += 1;
        dimBlocks.set(entity, { name: `*D${dimensionCount}`, record: reserve() });
      }

      if (topLevel) {
        // Uma entidade malformada não derruba a exportação: ela só fica fora dos limites e é descartada ao gravar.
        let box: ReturnType<typeof entityBoundingBox>;

        try {
          box = entityBoundingBox(entity, blocks);
        } catch {
          return;
        }

        if (Number.isFinite(box.minX) && Number.isFinite(box.minY) && Number.isFinite(box.maxX) && Number.isFinite(box.maxY)) {
          minX = Math.min(minX, box.minX);
          minY = Math.min(minY, box.minY);
          maxX = Math.max(maxX, box.maxX);
          maxY = Math.max(maxY, box.maxY);
        }
      }
    };

    for (const entity of document.entities) {
      visit(entity, true);
    }

    for (const block of blocks) {
      for (const entity of block.entities) {
        visit(entity, false);
      }
    }

    for (const plan of layouts) {
      // Janela principal do layout (id 1) e uma reserva para o que a conversão ainda criar.
      extraHandles += 4;

      for (const entity of plan.entities) {
        visit(entity, false, true);
      }
    }

    const dimStyleNames = new Map<string, string>();
    const usedDimNames = new Set<string>(["standard"]);

    for (const style of document.dimensionStyles) {
      const name = style.name.trim().toLowerCase() === "standard" && !dimStyleNames.has("__standard") ? "Standard" : uniqueName(this.cleanName(style.name, "Dim"), usedDimNames);

      if (name === "Standard") {
        dimStyleNames.set("__standard", style.id);
      }

      dimStyleNames.set(style.id, name);
    }

    const structuralHandles = layers.length + textStyles.size + document.dimensionStyles.length + blocks.length * 3 + dimensionCount * 24;

    return {
      scale: unit.factor,
      layouts,
      defpoints,
      unitCode: unit.code,
      unitLabel: unit.label,
      layerNames,
      layers,
      blockNames,
      blockRecords,
      reachable,
      textStyles,
      dimStyleNames,
      dimBlocks,
      extents: Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null,
      firstFreeHandle: handleCounter,
      // Limite superior dos handles que serão gravados; o $HANDSEED vai no início do arquivo, antes de contá-los.
      handleSeedBound: handleCounter + structuralHandles + entityTotal + extraHandles + 256
    };
  }

  // ---- primitivas de saída ----

  private g(code: number, value: string | number): void {
    this.out += `${code}${NEW_LINE}${value}${NEW_LINE}`;
  }

  private gn(code: number, value: number): void {
    this.out += `${code}${NEW_LINE}${fmt(value)}${NEW_LINE}`;
  }

  // Texto de um grupo: em R2000 (página de código ANSI) o que não é ASCII vira \U+XXXX; quebras viram espaço.
  private s(code: number, value: string): void {
    this.g(code, this.encode(encodeCaret(value.replace(/[\r\n\t]+/g, " "))));
  }

  // Identificadores (camada, bloco, estilo): no R2000 ficam em ASCII (sem acento), pois nomes não aceitam \U+ em todos os leitores.
  private nm(code: number, value: string): void {
    if (this.modern) {
      this.g(code, this.encode(value.replace(/[\r\n\t]+/g, " ")));
      return;
    }

    // eslint-disable-next-line no-control-regex
    const ascii = value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\u0020-\u007e]/g, "_");
    this.g(code, ascii);
  }

  private encode(value: string): string {
    // eslint-disable-next-line no-control-regex
    const clean = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");

    if (this.modern) {
      return clean;
    }

    let result = "";

    for (let index = 0; index < clean.length; index += 1) {
      const code = clean.charCodeAt(index);
      result += code > 0x7e ? `\\U+${code.toString(16).toUpperCase().padStart(4, "0")}` : clean[index];
    }

    return result;
  }

  // Handle da última entidade iniciada: o ATTRIB e o SEQEND de uma inserção têm a inserção como proprietária.
  private lastHandle = "0";

  private handle(): string {
    const text = this.nextHandle.toString(16).toUpperCase();
    this.nextHandle += 1;
    return text;
  }

  private x(value: number): number {
    return value / this.us;
  }

  private y(value: number): number {
    return (this.yOffset - value) / this.us;
  }

  // Ponto (grupos base, base+10, base+20) já convertido para o espaço do DXF.
  private point(code: number, point: Point2D): void {
    this.gn(code, this.x(point.x));
    this.gn(code + 10, this.y(point.y));
    this.gn(code + 20, 0);
  }

  // Igual a `point`, com a cota Z (já na unidade de saída).
  private pointAt(code: number, point: Point2D, z: number): void {
    this.gn(code, this.x(point.x));
    this.gn(code + 10, this.y(point.y));
    this.gn(code + 20, z);
  }

  private layerName(layerId: string): string {
    return this.p.layerNames.get(layerId) ?? "0";
  }

  private skip(reason: string, count = 1): void {
    this.skipped.set(reason, (this.skipped.get(reason) ?? 0) + count);
  }

  private warn(message: string): void {
    if (this.warnings.length < 50 && !this.warnings.includes(message)) {
      this.warnings.push(message);
    }
  }

  private colorGroups(color: string | "byblock" | undefined): void {
    if (color === undefined) {
      return;
    }

    if (color === "byblock") {
      this.g(62, 0);
      return;
    }

    const resolved = resolveAci(color);

    if (resolved === null) {
      if (!this.warnedColor) {
        this.warnedColor = true;
        this.warn(`Color "${color}" is not a #rrggbb value; the entity uses its layer color.`);
      }

      return;
    }

    this.g(62, resolved.aci);

    if (resolved.trueColor !== null) {
      this.g(420, resolved.trueColor);
    }
  }

  // Cabeçalho comum das entidades: tipo, handle, proprietário, camada, tipo de linha e cor.
  private begin(type: string, owner: string, layer: string, look: Look | undefined, extension?: string): void {
    this.g(0, type);
    this.lastHandle = this.handle();
    this.g(5, this.lastHandle);

    // Dicionário de extensão da entidade (onde fica o filtro espacial do recorte).
    if (extension !== undefined) {
      this.g(102, "{ACAD_XDICTIONARY");
      this.g(360, extension);
      this.g(102, "}");
    }

    this.g(330, owner);
    this.g(100, "AcDbEntity");

    // 67 = 1: a entidade pertence ao espaço papel.
    if (this.inPaper) {
      this.g(67, 1);
    }

    this.nm(8, layer);

    if (look?.lineType !== undefined) {
      this.g(6, lineTypeInfo(look.lineType).dxfName);
    }

    this.colorGroups(look?.color);

    if (look?.lineweight !== undefined) {
      this.g(370, look.lineweight);
    }
  }

  private lookOf(entity: CadEntity): Look {
    return {
      ...(entity.color !== undefined ? { color: entity.color } : {}),
      ...(entity.lineType !== undefined ? { lineType: entity.lineType } : {}),
      ...(entity.lineThickness !== undefined && entity.lineThickness > 0 && Number.isFinite(entity.lineThickness) ? { lineweight: thicknessToLineweight(entity.lineThickness) } : {})
    };
  }

  // ---- arquivo ----

  *chunks(): Generator<string> {
    this.writeHeader();
    this.writeClasses();
    yield* this.flushAll();
    this.writeTables();
    yield* this.flushAll();
    yield* this.writeBlocks();
    yield* this.writeEntitiesSection();
    this.writeObjects();
    this.g(0, "EOF");
    yield* this.flushAll();
  }

  private *flushAll(): Generator<string> {
    if (this.out !== "") {
      const text = this.out;
      this.out = "";
      yield text;
    }
  }

  private *maybeFlush(): Generator<string> {
    if (this.out.length >= FLUSH_SIZE) {
      yield* this.flushAll();
    }
  }

  private section(name: string): void {
    this.g(0, "SECTION");
    this.g(2, name);
  }

  private endSection(): void {
    this.g(0, "ENDSEC");
  }

  private writeHeader(): void {
    const extents = this.p.extents;
    const minX = extents !== null ? this.x(extents.minX) : 0;
    const minY = extents !== null ? this.y(extents.maxY) : 0;
    const maxX = extents !== null ? this.x(extents.maxX) : 0;
    const maxY = extents !== null ? this.y(extents.minY) : 0;
    const standardDim = this.standardDimensionStyle();

    this.section("HEADER");
    this.g(9, "$ACADVER");
    this.g(1, this.modern ? "AC1032" : "AC1015");
    this.g(9, "$DWGCODEPAGE");
    this.g(3, "ANSI_1252");
    this.g(9, "$INSBASE");
    this.gn(10, 0); this.gn(20, 0); this.gn(30, 0);
    this.g(9, "$EXTMIN");
    this.gn(10, minX); this.gn(20, minY); this.gn(30, 0);
    this.g(9, "$EXTMAX");
    this.gn(10, maxX); this.gn(20, maxY); this.gn(30, 0);
    this.g(9, "$LIMMIN");
    this.gn(10, minX); this.gn(20, minY);
    this.g(9, "$LIMMAX");
    this.gn(10, maxX); this.gn(20, maxY);
    this.g(9, "$LTSCALE");
    this.gn(40, 1);
    this.g(9, "$TEXTSTYLE");
    this.g(7, "Standard");

    if (this.document.attributeDisplay !== undefined) {
      this.g(9, "$ATTMODE");
      this.g(70, { off: 0, normal: 1, on: 2 }[this.document.attributeDisplay]);
    }

    this.g(9, "$CLAYER");
    this.nm(8, this.layerName(this.document.activeLayerId));
    this.g(9, "$CELTYPE");
    this.g(6, "ByLayer");
    this.g(9, "$CECOLOR");
    this.g(62, 256);
    this.g(9, "$DIMSTYLE");
    this.nm(2, this.p.dimStyleNames.get(this.document.activeDimensionStyleId) ?? "Standard");
    this.g(9, "$DIMSCALE");
    this.gn(40, 1);
    this.g(9, "$DIMTXT");
    this.gn(40, this.capHeight(standardDim.textHeight));
    this.g(9, "$DIMASZ");
    this.gn(40, this.x(standardDim.arrowSize));
    this.g(9, "$DIMEXO");
    this.gn(40, this.x(standardDim.extensionOffset));
    this.g(9, "$DIMEXE");
    this.gn(40, this.x(standardDim.extensionOvershoot));
    this.g(9, "$DIMDEC");
    this.g(70, standardDim.precision);
    this.g(9, "$HANDSEED");
    this.g(5, Math.ceil(this.p.handleSeedBound).toString(16).toUpperCase());
    this.g(9, "$MEASUREMENT");
    this.g(70, this.p.unitCode === 1 ? 0 : 1);
    this.g(9, "$INSUNITS");
    this.g(70, this.p.unitCode);
    this.g(9, "$LUNITS");
    this.g(70, 2);
    this.g(9, "$LUPREC");
    this.g(70, 4);
    this.g(9, "$AUNITS");
    this.g(70, 0);
    this.g(9, "$AUPREC");
    this.g(70, 2);
    this.endSection();
  }

  private standardDimensionStyle(): DimensionStyle {
    const styles = this.document.dimensionStyles;
    return styles.find((style) => style.id === this.document.activeDimensionStyleId) ?? styles.find((style) => style.isDefault === true) ?? styles[0] ?? {
      id: "dimstyle_standard", name: "Standard", textHeight: 12, arrowSize: 6, extensionOffset: 2, extensionOvershoot: 3, precision: 2, unitSuffix: " mm", arrowType: "tick"
    };
  }

  private writeClasses(): void {
    this.section("CLASSES");

    const classes: Array<readonly [string, string, number, number]> = [["ACDBDICTIONARYWDFLT", "AcDbDictionaryWithDefault", 0, 0], ["ACDBPLACEHOLDER", "AcDbPlaceHolder", 0, 0], ["LAYOUT", "AcDbLayout", 0, 0]];

    if (this.hasImages) {
      // 90 = indicadores de proxy do AutoCAD; 281 = 1 quando a classe é de entidade.
      classes.push(["IMAGE", "AcDbRasterImage", 2175, 1], ["IMAGEDEF", "AcDbRasterImageDef", 0, 0], ["IMAGEDEF_REACTOR", "AcDbRasterImageDefReactor", 1, 0], ["RASTERVARIABLES", "AcDbRasterVariables", 0, 0]);
    }

    if (this.hasClips) {
      classes.push(["SPATIAL_FILTER", "AcDbSpatialFilter", 0, 0]);
    }

    for (const [name, className, flags, isEntity] of classes) {
      this.g(0, "CLASS");
      this.g(1, name);
      this.g(2, className);
      this.g(3, name === "ACDBDICTIONARYWDFLT" || name === "ACDBPLACEHOLDER" || name === "LAYOUT" || name === "SPATIAL_FILTER" ? "ObjectDBX Classes" : "ISM");
      this.g(90, flags);
      this.g(91, 0);
      this.g(280, 0);
      this.g(281, isEntity);
    }

    this.endSection();
  }

  // ---- tabelas ----

  private tableStart(name: string, handle: string, count: number, extra?: () => void): void {
    this.g(0, "TABLE");
    this.g(2, name);
    this.g(5, handle);
    this.g(330, "0");
    this.g(100, "AcDbSymbolTable");
    this.g(70, count);
    extra?.();
  }

  private tableRecord(type: string, handle: string, table: string, marker: string): void {
    this.g(0, type);
    this.g(5, handle);
    this.g(330, table);
    this.g(100, "AcDbSymbolTableRecord");
    this.g(100, marker);
  }

  private writeTables(): void {
    this.section("TABLES");

    // VPORT: a janela inicial abre enquadrada na extensão do desenho.
    this.tableStart("VPORT", H.vportTable, 1);
    this.tableRecord("VPORT", H.vport, H.vportTable, "AcDbViewportTableRecord");
    this.g(2, "*Active");
    this.g(70, 0);
    this.gn(10, 0); this.gn(20, 0);
    this.gn(11, 1); this.gn(21, 1);
    const extents = this.p.extents;
    const width = extents !== null ? (extents.maxX - extents.minX) / this.us : 100;
    const height = extents !== null ? (extents.maxY - extents.minY) / this.us : 100;
    const centerX = extents !== null ? this.x((extents.minX + extents.maxX) / 2) : 0;
    const centerY = extents !== null ? this.y((extents.minY + extents.maxY) / 2) : 0;
    const aspect = 1.5;
    const viewHeight = Math.max(height, width / aspect, 1e-6) * 1.1;
    this.gn(12, centerX); this.gn(22, centerY);
    this.gn(13, 0); this.gn(23, 0);
    this.gn(14, 0.5); this.gn(24, 0.5);
    this.gn(15, 0.5); this.gn(25, 0.5);
    this.gn(16, 0); this.gn(26, 0); this.gn(36, 1);
    this.gn(17, 0); this.gn(27, 0); this.gn(37, 0);
    this.gn(40, viewHeight);
    this.gn(41, aspect);
    this.gn(42, 50);
    this.g(71, 0);
    this.g(72, 1000);
    this.g(73, 1);
    this.g(74, 3);
    this.g(0, "ENDTAB");

    this.tableStart("LTYPE", H.ltypeTable, 3 + LINE_TYPES.length - 1);
    this.linetype(H.ltypeByBlock, "ByBlock", "", []);
    this.linetype(H.ltypeByLayer, "ByLayer", "", []);
    this.linetype(H.ltypeContinuous, "Continuous", "Solid line", []);

    // Padrões em milímetros (ver LINE_TYPES), convertidos para a unidade de saída.
    for (const info of LINE_TYPES) {
      if (info.id !== "solid") {
        const handle = info.id === "dashed" ? H.ltypeDashed : info.id === "dotted" ? H.ltypeDot : this.handle();
        this.linetype(handle, info.dxfName, info.dxfDescription, info.dxfPattern.map((part) => part / this.us));
      }
    }

    this.g(0, "ENDTAB");

    this.tableStart("LAYER", H.layerTable, this.p.layers.length + 1 + (this.p.defpoints?.create === true ? 1 : 0));
    // A camada 0 sempre existe; a do documento "layer_0" (ou a de nome "0") assume o seu lugar.
    const zeroLayer = this.p.layers.find((layer) => this.layerName(layer.id) === "0") ?? null;
    this.layerRecord("0", zeroLayer);

    for (const layer of this.p.layers) {
      if (layer !== zeroLayer) {
        this.layerRecord(this.layerName(layer.id), layer);
      }
    }

    // Janelas sem moldura vão para a camada "Defpoints", que o AutoCAD não plota.
    if (this.p.defpoints?.create === true) {
      this.layerRecord(this.p.defpoints.name, null, false);
    }

    this.g(0, "ENDTAB");

    this.tableStart("STYLE", H.styleTable, this.p.textStyles.size + 1);
    this.styleRecord(H.styleStandard, "Standard", FALLBACK_FONT, false, false);

    for (const style of this.p.textStyles.values()) {
      if (style.name !== "Standard") {
        this.styleRecord(this.handle(), style.name, style.family, style.bold, style.italic);
      }
    }

    this.g(0, "ENDTAB");

    this.tableStart("VIEW", H.viewTable, 0);
    this.g(0, "ENDTAB");
    this.tableStart("UCS", H.ucsTable, 0);
    this.g(0, "ENDTAB");

    this.tableStart("APPID", H.appidTable, this.hasEmbedded ? 2 : 1);
    this.tableRecord("APPID", H.appidAcad, H.appidTable, "AcDbRegAppTableRecord");
    this.g(2, "ACAD");
    this.g(70, 0);

    if (this.hasEmbedded) {
      this.tableRecord("APPID", this.handle(), H.appidTable, "AcDbRegAppTableRecord");
      this.g(2, DXF_ANNOTATION_APP);
      this.g(70, 0);
    }

    this.g(0, "ENDTAB");

    this.writeDimensionStyles();

    // BLOCK_RECORD: espaço modelo e papel, os blocos do usuário e os blocos anônimos das cotas.
    const records: Array<readonly [string, string]> = [];

    for (const [name, record] of this.p.blockRecords) {
      records.push([this.p.blockNames.get(name)!, record]);
    }

    for (const info of this.p.dimBlocks.values()) {
      records.push([info.name, info.record]);
    }

    this.tableStart("BLOCK_RECORD", H.blockRecordTable, records.length + 1 + this.p.layouts.length);
    this.blockRecord(H.modelRecord, "*Model_Space", H.modelLayout);

    for (const plan of this.p.layouts) {
      this.blockRecord(plan.record, plan.blockName, plan.handle);
    }

    for (const [name, record] of records) {
      this.blockRecord(record, name, "0");
    }

    this.g(0, "ENDTAB");
    this.endSection();
  }

  private linetype(handle: string, name: string, description: string, pattern: ReadonlyArray<number>): void {
    this.tableRecord("LTYPE", handle, H.ltypeTable, "AcDbLinetypeTableRecord");
    this.g(2, name);
    this.g(70, 0);
    this.g(3, description);
    this.g(72, 65);
    this.g(73, pattern.length);
    this.gn(40, pattern.reduce((total, part) => total + Math.abs(part), 0));

    for (const part of pattern) {
      this.gn(49, part);
      this.g(74, 0);
    }
  }

  private layerRecord(name: string, layer: CadLayer | null, plot = true): void {
    const handle = this.handle();
    this.layerHandles.set(name.toLowerCase(), handle);
    this.tableRecord("LAYER", handle, H.layerTable, "AcDbLayerTableRecord");
    this.nm(2, name);
    this.g(70, layer?.locked === true ? 4 : 0);

    const resolved = resolveAci(layer?.color ?? "#ffffff") ?? { aci: 7, trueColor: null };
    // Cor negativa = camada desligada.
    this.g(62, layer?.visible === false ? -resolved.aci : resolved.aci);

    if (resolved.trueColor !== null) {
      this.g(420, resolved.trueColor);
    }

    this.g(6, lineTypeInfo(layer?.lineType).dxfName);

    if (!plot) {
      this.g(290, 0);
    }

    this.g(370, layer?.lineThickness !== undefined && layer.lineThickness > 0 && Number.isFinite(layer.lineThickness) ? thicknessToLineweight(layer.lineThickness) : -3);
  }

  private styleRecord(handle: string, name: string, family: string, bold: boolean, italic: boolean): void {
    this.tableRecord("STYLE", handle, H.styleTable, "AcDbTextStyleTableRecord");
    this.nm(2, name);
    this.g(70, 0);
    this.gn(40, 0);
    this.gn(41, 1);
    this.gn(50, 0);
    this.g(71, 0);
    this.gn(42, 2.5);
    this.nm(3, `${family.replace(/\s+/g, "").toLowerCase()}.ttf`);
    this.g(4, "");
    // Dados estendidos do AutoCAD: família TrueType e bits de negrito/itálico.
    this.g(1001, "ACAD");
    this.s(1000, family);
    this.g(1071, 34 + (bold ? 0x2000000 : 0) + (italic ? 0x1000000 : 0));
  }

  private writeDimensionStyles(): void {
    const styles = this.document.dimensionStyles;
    const names = styles.map((style) => this.p.dimStyleNames.get(style.id) ?? "Standard");
    const hasStandard = names.includes("Standard");
    this.tableStart("DIMSTYLE", H.dimstyleTable, names.length + (hasStandard ? 0 : 1), () => this.g(100, "AcDbDimStyleTable"));

    if (!hasStandard) {
      this.dimStyleRecord(H.dimstyleStandard, "Standard", this.standardDimensionStyle());
    }

    for (const style of styles) {
      const name = this.p.dimStyleNames.get(style.id) ?? "Standard";
      this.dimStyleRecord(name === "Standard" ? H.dimstyleStandard : this.handle(), name, style);
    }

    this.g(0, "ENDTAB");
  }

  private dimStyleRecord(handle: string, name: string, style: DimensionStyle): void {
    this.g(0, "DIMSTYLE");
    this.g(105, handle);
    this.g(330, H.dimstyleTable);
    this.g(100, "AcDbSymbolTableRecord");
    this.g(100, "AcDbDimStyleTableRecord");
    this.nm(2, name);
    this.g(70, 0);
    this.s(3, style.unitSuffix);
    this.gn(40, 1);
    this.gn(41, this.x(style.arrowSize));
    this.gn(42, this.x(style.extensionOffset));
    this.gn(44, this.x(style.extensionOvershoot));
    this.gn(140, this.capHeight(style.textHeight));
    // DIMTSZ > 0 troca as setas por marcas arquitetônicas, como o tipo "tick" do CAD-WEB.
    this.gn(142, style.arrowType === "tick" ? this.x(style.arrowSize) : 0);
    // DIMLFAC: do comprimento gravado no arquivo ao valor exibido (unidade de exibição e fator do estilo).
    const linearFactor = this.p.scale * convertUnit(1, this.document.units, this.document.displayUnit || this.document.units) * (style.linearFactor ?? 1);

    if (Math.abs(linearFactor - 1) > 1e-9) {
      this.gn(144, linearFactor);
    }

    this.g(271, Math.max(0, Math.min(8, Math.round(style.precision))));
    this.g(172, 0);

    const line = resolveAci(style.lineColor ?? style.color ?? "");
    const text = resolveAci(style.textColor ?? style.lineColor ?? style.color ?? "");

    if (line !== null) {
      this.g(176, line.aci);
      this.g(177, line.aci);
    }

    if (text !== null) {
      this.g(178, text.aci);
    }
  }

  private blockRecord(handle: string, name: string, layout: string): void {
    this.tableRecord("BLOCK_RECORD", handle, H.blockRecordTable, "AcDbBlockTableRecord");
    this.nm(2, name);
    this.g(340, layout);
    this.g(70, 0);
    this.g(280, 1);
    this.g(281, 0);
  }

  // ---- blocos ----

  private blockHeader(name: string, record: string, flags: number, base: Point2D, path = ""): void {
    this.g(0, "BLOCK");
    this.g(5, this.handle());
    this.g(330, record);
    this.g(100, "AcDbEntity");
    this.g(8, "0");
    this.g(100, "AcDbBlockBegin");
    this.nm(2, name);
    this.g(70, flags);
    this.point(10, base);
    this.nm(3, name);
    this.s(1, path);
  }

  private blockFooter(record: string): void {
    this.g(0, "ENDBLK");
    this.g(5, this.handle());
    this.g(330, record);
    this.g(100, "AcDbEntity");
    this.g(8, "0");
    this.g(100, "AcDbBlockEnd");
  }

  private *writeBlocks(): Generator<string> {
    this.section("BLOCKS");

    // Espaços modelo e papel (handles fixos, para casar com BLOCK_RECORD e LAYOUT).
    this.g(0, "BLOCK");
    this.g(5, H.modelBlock);
    this.g(330, H.modelRecord);
    this.g(100, "AcDbEntity");
    this.g(8, "0");
    this.g(100, "AcDbBlockBegin");
    this.g(2, "*Model_Space");
    this.g(70, 0);
    this.gn(10, 0); this.gn(20, 0); this.gn(30, 0);
    this.g(3, "*Model_Space");
    this.g(1, "");
    this.g(0, "ENDBLK");
    this.g(5, H.modelEndBlock);
    this.g(330, H.modelRecord);
    this.g(100, "AcDbEntity");
    this.g(8, "0");
    this.g(100, "AcDbBlockEnd");
    // Um bloco `*Paper_Space[N]` por layout; as entidades do primeiro vão na seção ENTITIES (como o AutoCAD grava) e as
    // dos demais dentro do próprio bloco.
    for (const [index, plan] of this.p.layouts.entries()) {
      this.g(0, "BLOCK");
      this.g(5, plan.block);
      this.g(330, plan.record);
      this.g(100, "AcDbEntity");
      this.g(8, "0");
      this.g(100, "AcDbBlockBegin");
      this.g(2, plan.blockName);
      this.g(70, 0);
      this.gn(10, 0); this.gn(20, 0); this.gn(30, 0);
      this.g(3, plan.blockName);
      this.g(1, "");

      if (index > 0) {
        yield* this.writeLayoutEntities(plan);
      }

      this.g(0, "ENDBLK");
      this.g(5, plan.endBlock);
      this.g(330, plan.record);
      this.g(100, "AcDbEntity");
      this.g(8, "0");
      this.g(100, "AcDbBlockEnd");
    }

    for (const block of this.document.blocks ?? []) {
      const record = this.p.blockRecords.get(block.name)!;
      // Bit 2: o bloco tem definições de atributo variáveis.
      const hasAttributes = attributeDefinitions(block.entities).some((definition) => definition.attribute.constant !== true);
      this.blockHeader(this.p.blockNames.get(block.name)!, record, hasAttributes ? 2 : 0, block.basePoint);

      for (const entity of block.entities) {
        this.writeEntity(entity, record, block);
        yield* this.maybeFlush();
      }

      this.blockFooter(record);
    }

    // Referências externas: o bloco só leva o caminho; o AutoCAD carrega o arquivo ao abrir.
    for (const xref of this.document.xrefs ?? []) {
      const record = this.p.blockRecords.get(xref.name)!;

      this.blockHeader(this.p.blockNames.get(xref.name)!, record, xref.overlay === true ? 12 : 4, { x: 0, y: 0 }, this.xrefPathOf(xref));
      this.blockFooter(record);
    }

    // Blocos anônimos das cotas nativas.
    for (const [entity, info] of this.p.dimBlocks) {
      const exported = buildDimensionExport(this.document, entity);

      this.blockHeader(info.name, info.record, 1, { x: 0, y: 0 });

      if (exported !== null) {
        this.dimensionContent(exported, info.record, "0", { color: "byblock" });
      }

      this.blockFooter(info.record);
      yield* this.maybeFlush();
    }

    this.endSection();
  }

  // ---- entidades ----

  private *writeEntitiesSection(): Generator<string> {
    this.section("ENTITIES");

    for (const entity of this.document.entities) {
      if (this.writeEntity(entity, H.modelRecord, null)) {
        this.exportedEntities += 1;
        this.byType.set(entity.type, (this.byType.get(entity.type) ?? 0) + 1);
      }

      yield* this.maybeFlush();
    }

    // Espaço papel do primeiro layout (67 = 1); os dos outros layouts já foram gravados nos blocos `*Paper_SpaceN`.
    const firstLayout = this.p.layouts[0];

    if (firstLayout !== undefined) {
      yield* this.writeLayoutEntities(firstLayout);
    }

    this.endSection();
  }

  /**
   * Entidades de um layout em mm de papel (Y medido da base da folha). A janela principal (id 1, a área mostrada do
   * layout) vem primeiro; depois as entidades na ordem do desenho, cada janela do layout virando um VIEWPORT.
   */
  private *writeLayoutEntities(plan: LayoutPlan): Generator<string> {
    this.us = 1;
    this.yOffset = plan.height;
    this.inPaper = true;

    try {
      this.mainViewport(plan);
      let order = 0;

      for (const entity of plan.entities) {
        if (entity.type === "viewport") {
          if (this.viewport(entity, plan, order)) {
            order += 1;
            this.exportedViewports += 1;
            this.exportedPaperEntities += 1;
            this.byType.set("viewport", (this.byType.get("viewport") ?? 0) + 1);
          }
        } else if (this.writeEntity(entity, plan.record, null)) {
          this.exportedPaperEntities += 1;
          this.byType.set(entity.type, (this.byType.get(entity.type) ?? 0) + 1);
        }

        yield* this.maybeFlush();
      }
    } finally {
      this.us = this.p.scale;
      this.yOffset = 0;
      this.inPaper = false;
    }
  }

  // Janela principal do layout (id 1): define a área do papel que a aba mostra; o AutoCAD a espera em todo layout.
  private mainViewport(plan: LayoutPlan): void {
    this.begin("VIEWPORT", plan.record, "0", undefined);
    this.g(100, "AcDbViewport");
    this.gn(10, plan.width / 2); this.gn(20, plan.height / 2); this.gn(30, 0);
    this.gn(40, plan.width);
    this.gn(41, plan.height);
    this.g(68, 1);
    this.g(69, 1);
    this.gn(12, plan.width / 2); this.gn(22, plan.height / 2);
    this.gn(13, 0); this.gn(23, 0);
    this.gn(14, 10); this.gn(24, 10);
    this.gn(15, 10); this.gn(25, 10);
    this.gn(16, 0); this.gn(26, 0); this.gn(36, 1);
    this.gn(17, 0); this.gn(27, 0); this.gn(37, 0);
    this.gn(42, 50);
    this.gn(43, 0);
    this.gn(44, 0);
    this.gn(45, plan.height);
    this.gn(50, 0);
    this.gn(51, 0);
    this.g(72, 100);
    this.g(90, 557088);
    this.g(1, "");
    this.g(281, 0);
    this.g(71, 1);
    this.g(74, 0);
    this.gn(110, 0); this.gn(120, 0); this.gn(130, 0);
    this.gn(111, 1); this.gn(121, 0); this.gn(131, 0);
    this.gn(112, 0); this.gn(122, 1); this.gn(132, 0);
    this.g(79, 0);
    this.gn(146, 0);
  }

  /**
   * Janela do layout como VIEWPORT: centro e tamanho no papel (a caixa do contorno), a vista no modelo (centro e altura
   * em unidades do arquivo, com a escala papel:modelo da janela), o giro da vista (positivo anti-horário no DXF, ao
   * contrário do documento, que tem o Y para baixo), a trava e as camadas congeladas. Janela poligonal leva uma
   * polilinha fechada como contorno (`340`); sem moldura, tudo vai para a camada "Defpoints", que não é plotada.
   */
  private viewport(entity: ViewportEntity, plan: LayoutPlan, order: number): boolean {
    const outline = viewportOutline(entity);

    if (!outline.every(finitePoint) || !(entity.scale > 0) || !Number.isFinite(entity.scale) || !finitePoint(entity.center)) {
      this.skip("viewport (invalid geometry)");
      return false;
    }

    const box = viewportBoundingBox(entity);
    const width = box.maxX - box.minX;
    const height = box.maxY - box.minY;
    const paperCenter = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
    // O ponto do modelo que aparece no centro da caixa (a âncora pode ser outra quando o contorno foi editado).
    const modelCenter = viewportPaperToModel(entity, this.document.units, paperCenter);
    const perFileUnit = viewportPaperPerUnit(entity, this.document.units) * this.p.scale;
    const twist = entity.twist ?? 0;
    const twistDegrees = (((-twist * 180) / Math.PI) % 360 + 360) % 360;
    const twisted = Math.abs(twist) > 1e-9 && Math.abs(twist - Math.PI * 2) > 1e-9;
    const layer = entity.showFrame === false && this.p.defpoints !== null ? this.p.defpoints.name : this.layerName(entity.layerId);
    const look = this.lookOf(entity);
    let clipHandle: string | null = null;

    if (isClippedViewport(entity)) {
      this.begin("LWPOLYLINE", plan.record, layer, look);
      clipHandle = this.lastHandle;
      this.g(100, "AcDbPolyline");
      this.g(90, outline.length);
      this.g(70, 1);

      for (const point of outline) {
        this.gn(10, this.x(point.x));
        this.gn(20, this.y(point.y));
      }
    }

    this.begin("VIEWPORT", plan.record, layer, look);
    this.g(100, "AcDbViewport");
    this.gn(10, this.x(paperCenter.x)); this.gn(20, this.y(paperCenter.y)); this.gn(30, 0);
    this.gn(40, width);
    this.gn(41, height);
    this.g(68, order + 2);
    this.g(69, order + 2);
    // Sem giro, o centro da vista é o ponto do modelo (alvo na origem); com giro, o alvo é o ponto e o centro é zero, para
    // não depender de em qual sistema (WCS ou DCS) o leitor interpreta o centro.
    const target = twisted ? modelCenter : { x: 0, y: 0 };
    const viewCenter = twisted ? { x: 0, y: 0 } : modelCenter;
    this.gn(12, viewCenter.x / this.p.scale); this.gn(22, -viewCenter.y / this.p.scale);
    this.gn(13, 0); this.gn(23, 0);
    this.gn(14, 10); this.gn(24, 10);
    this.gn(15, 10); this.gn(25, 10);
    this.gn(16, 0); this.gn(26, 0); this.gn(36, 1);
    this.gn(17, target.x / this.p.scale); this.gn(27, -target.y / this.p.scale); this.gn(37, 0);
    this.gn(42, 50);
    this.gn(43, 0);
    this.gn(44, 0);
    this.gn(45, height / perFileUnit);
    this.gn(50, 0);
    this.gn(51, twistDegrees);
    this.g(72, 100);

    // Camadas congeladas só nesta janela (331) vêm antes dos sinalizadores, como o AutoCAD grava.
    for (const frozenId of entity.frozenLayerIds ?? []) {
      const handle = this.layerHandles.get(this.layerName(frozenId).toLowerCase());

      if (handle !== undefined) {
        this.g(331, handle);
      }
    }

    this.g(90, 32768 + (entity.locked === true ? 16384 : 0) + (clipHandle !== null ? 65536 : 0));

    if (clipHandle !== null) {
      this.g(340, clipHandle);
    }

    this.g(1, "");
    this.g(281, 0);
    this.g(71, 1);
    this.g(74, 0);
    this.gn(110, 0); this.gn(120, 0); this.gn(130, 0);
    this.gn(111, 1); this.gn(121, 0); this.gn(131, 0);
    this.gn(112, 0); this.gn(122, 1); this.gn(132, 0);
    this.g(79, 0);
    this.gn(146, 0);
    return true;
  }

  // Grava a entidade; devolve false quando ela é descartada (geometria inválida ou bloco inexistente).
  private writeEntity(entity: CadEntity, owner: string, inBlock: BlockDefinition | null): boolean {
    const layer = this.layerName(entity.layerId);
    const look = this.lookOf(entity);
    const reject = (reason: string): false => {
      this.skip(`${entity.type} (${reason})`);
      return false;
    };

    switch (entity.type) {
      case "line": {
        if (!finitePoint(entity.start) || !finitePoint(entity.end)) {
          return reject("invalid geometry");
        }

        this.begin("LINE", owner, layer, look);
        this.g(100, "AcDbLine");
        this.point(10, entity.start);
        this.point(11, entity.end);
        return true;
      }
      case "circle": {
        if (!finitePoint(entity.center) || !(entity.radius > 0)) {
          return reject("invalid geometry");
        }

        this.circle(owner, layer, look, entity.center, entity.radius);
        return true;
      }
      case "arc": {
        if (!finitePoint(entity.center) || !(entity.radius > 0) || !Number.isFinite(entity.startAngle) || !Number.isFinite(entity.endAngle)) {
          return reject("invalid geometry");
        }

        const visual = arcVisualAngles(entity);

        if (visual.sweep >= 360 - 1e-7) {
          this.circle(owner, layer, look, entity.center, entity.radius);
          return true;
        }

        this.arc(owner, layer, look, entity.center, entity.radius, visual.start, visual.end);
        return true;
      }
      case "ellipse":
        return this.ellipse(entity, owner, layer, look) || reject("invalid geometry");
      case "polyline": {
        if (entity.points.length < 2 || !entity.points.every(finitePoint)) {
          return reject("invalid geometry");
        }

        if (entity.filled === true && entity.points.length >= 3) {
          // Polígono preenchido convexo (seta de declividade, símbolo de nível): leque de SOLIDs, como no R12.
          const [first, ...rest] = entity.points;

          for (let index = 0; index + 1 < rest.length; index += 1) {
            this.dimensionPrimitive({ kind: "solid", points: [first!, rest[index]!, rest[index + 1]!] }, owner, layer, look);
          }

          return true;
        }

        this.lwpolyline(owner, layer, look, entity.points, entity.closed && entity.points.length >= 3, entity.elevation);
        return true;
      }
      case "point": {
        if (!finitePoint(entity.position)) {
          return reject("invalid geometry");
        }

        this.begin("POINT", owner, layer, look);
        this.g(100, "AcDbPoint");
        this.gn(10, this.x(entity.position.x));
        this.gn(20, this.y(entity.position.y));
        this.gn(30, entity.elevation === undefined ? 0 : (entity.elevation * 1000) / this.us);

        // O rótulo (nome e cota) vai como TEXT ao lado do ponto.
        for (const label of pointLabelTexts(this.document, entity)) {
          this.writeEntity(label, owner, inBlock);
        }

        return true;
      }
      case "rectangle": {
        if (![entity.x, entity.y, entity.width, entity.height].every(Number.isFinite)) {
          return reject("invalid geometry");
        }

        const rotation = entity.rotation ?? 0;
        const cos = Math.cos(rotation);
        const sin = Math.sin(rotation);
        const corners = [[0, 0], [entity.width, 0], [entity.width, entity.height], [0, entity.height]].map(([dx, dy]) => ({
          x: entity.x + dx! * cos - dy! * sin,
          y: entity.y + dx! * sin + dy! * cos
        }));

        this.lwpolyline(owner, layer, look, corners, true);
        return true;
      }
      case "spline":
        return this.spline(entity, owner, layer, look) || reject("invalid geometry");
      case "text":
        return this.text(entity, owner, layer, look) || reject("empty or invalid text");
      case "block": {
        const name = this.p.blockNames.get(entity.blockName);

        if (name === undefined || !finitePoint(entity.position)) {
          return reject("block not defined");
        }

        // Referência recursiva: o bloco de destino alcança o bloco que contém a referência.
        if (inBlock !== null && (entity.blockName === inBlock.name || this.p.reachable.get(entity.blockName)?.has(inBlock.name) === true)) {
          this.warn(`Recursive block reference in "${inBlock.name}" to "${entity.blockName}" was skipped.`);
          return reject("recursive block");
        }

        const definition = findBlockDefinition(this.document.blocks, entity.blockName);
        // Os atributos constantes são desenhados pela própria definição; os demais ganham um ATTRIB por inserção.
        const attributes = definition === undefined ? [] : attributeDefinitions(definition.entities).filter((item) => item.attribute.constant !== true);

        // A definição está na unidade de saída; no espaço papel (mm) a inserção a devolve ao tamanho em mm.
        const unitFactor = this.inPaper ? this.p.scale : 1;
        const clip = definition === undefined ? null : this.clipFilterOf(entity, definition, unitFactor);
        const extension = clip === null ? undefined : this.handle();

        this.begin("INSERT", owner, layer, look, extension);
        const insertHandle = this.lastHandle;

        if (clip !== null && extension !== undefined) {
          this.clipFilters.push({ insert: insertHandle, extension, filterDictionary: this.handle(), filter: this.handle(), ...clip });
        }

        this.g(100, "AcDbBlockReference");

        if (attributes.length > 0) {
          this.g(66, 1);
        }

        this.nm(2, name);
        this.point(10, entity.position);
        this.gn(41, (entity.scaleX ?? 1) * unitFactor);
        this.gn(42, (entity.scaleY ?? 1) * unitFactor);
        this.gn(43, unitFactor);
        this.gn(50, worldRadiansToVisualDegrees(entity.rotation ?? 0));

        // Chamada ou tabela do CAD-WEB: o objeto editável segue nos dados estendidos da inserção.
        const embedded = embeddedAnnotationOf(definition);

        if (embedded !== undefined) {
          this.g(1001, DXF_ANNOTATION_APP);

          for (const chunk of encodeAnnotationChunks(embedded, this.p.scale)) {
            this.g(1000, chunk);
          }
        }

        if (definition !== undefined && attributes.length > 0) {
          this.attributes(entity, definition, attributes, insertHandle, layer);
        }

        return true;
      }
      case "dimension":
        return this.dimension(entity, owner, layer, look) || reject("invalid geometry");
      case "hatch":
        return this.hatch(entity, owner, layer, look) || reject("invalid geometry");
      case "image":
        return this.image(entity, owner, layer, look) || reject("invalid geometry");
      default:
        return reject("unsupported type");
    }
  }

  /**
   * Filtro espacial (XCLIP) de uma inserção: os pontos do recorte na definição do bloco (espaço do DXF) e as matrizes de
   * 4 × 3 (em colunas, translação por último) que ligam o desenho ao bloco — a inversa da transformação da inserção e a
   * própria transformação. null quando a inserção não tem recorte ligado ou a transformação não tem inversa.
   */
  private clipFilterOf(entity: BlockReferenceEntity, definition: BlockDefinition, unitFactor: number): Readonly<{ points: ReadonlyArray<Point2D>; inverse: ReadonlyArray<number>; forward: ReadonlyArray<number> }> | null {
    const clip = entity.clip;

    if (!isUsableClip(clip) || entity.clipOff === true) {
      return null;
    }

    // A definição está sempre na unidade e na orientação do espaço modelo.
    const scale = this.p.scale;
    const toDefinition = (point: Point2D): Point2D => ({ x: point.x / scale, y: -point.y / scale });
    const base = toDefinition(definition.basePoint);
    const sx = (entity.scaleX ?? 1) * unitFactor;
    const sy = (entity.scaleY ?? 1) * unitFactor;
    const angle = (worldRadiansToVisualDegrees(entity.rotation ?? 0) * Math.PI) / 180;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const l00 = cos * sx;
    const l01 = -sin * sy;
    const l10 = sin * sx;
    const l11 = cos * sy;
    const determinant = l00 * l11 - l01 * l10;

    if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12 || !clip.every(finitePoint)) {
      return null;
    }

    const tx = this.x(entity.position.x) - (l00 * base.x + l01 * base.y);
    const ty = this.y(entity.position.y) - (l10 * base.x + l11 * base.y);
    const i00 = l11 / determinant;
    const i01 = -l01 / determinant;
    const i10 = -l10 / determinant;
    const i11 = l00 / determinant;
    const points = clip.map(toDefinition);
    const xs = points.map((point) => point.x);
    const ys = points.map((point) => point.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const rectangular = points.length === 4 && points.every((point) => (Math.abs(point.x - minX) < 1e-9 || Math.abs(point.x - maxX) < 1e-9) && (Math.abs(point.y - minY) < 1e-9 || Math.abs(point.y - maxY) < 1e-9));

    return {
      // O retângulo vai como o AutoCAD o grava: dois cantos opostos.
      points: rectangular ? [{ x: minX, y: minY }, { x: maxX, y: maxY }] : points,
      inverse: [i00, i10, 0, i01, i11, 0, 0, 0, 1 / unitFactor, -(i00 * tx + i01 * ty), -(i10 * tx + i11 * ty), 0],
      forward: [l00, l10, 0, l01, l11, 0, 0, 0, unitFactor, tx, ty, 0]
    };
  }

  /**
   * IMAGE: o quadro (canto inferior esquerdo, vetor de um pixel ao longo da largura e da altura, Y para cima), o recorte em
   * pixels (da esquerda e de cima, o centro do primeiro pixel é (0, 0)), os ajustes e a ligação com o IMAGEDEF, cujo
   * arquivo fica à parte. O AutoCAD exige o IMAGEDEF_REACTOR de cada imagem e o dicionário ACAD_IMAGE_DICT.
   */
  private image(entity: ImageEntity, owner: string, layer: string, look: Look | undefined): boolean {
    const definition = imageDefinitionOf(this.document, entity.imageId);
    const vectors = [entity.origin, entity.u, entity.v];

    if (definition === undefined || !vectors.every(finitePoint) || !(entity.width >= 1) || !(entity.height >= 1)) {
      return false;
    }

    let file = this.imageFiles.get(definition.id);

    if (file === undefined) {
      file = { handle: this.handle(), definition, entityHandles: [], reactors: [], width: definition.width ?? entity.width, height: definition.height ?? entity.height };
      this.imageFiles.set(definition.id, file);
    }

    // V do DXF aponta para cima (de baixo para o alto da imagem): é o oposto do v da entidade, com o Y invertido.
    const vx = -entity.v.x / this.us;
    const vy = entity.v.y / this.us;
    const topLeft = { x: this.x(entity.origin.x), y: this.y(entity.origin.y) };

    this.begin("IMAGE", owner, layer, look);
    const imageHandle = this.lastHandle;
    const reactor = this.handle();
    file.entityHandles.push(imageHandle);
    file.reactors.push(reactor);
    this.g(100, "AcDbRasterImage");
    this.g(90, 0);
    this.gn(10, topLeft.x - entity.height * vx);
    this.gn(20, topLeft.y - entity.height * vy);
    this.gn(30, 0);
    this.gn(11, entity.u.x / this.us);
    this.gn(21, -entity.u.y / this.us);
    this.gn(31, 0);
    this.gn(12, vx);
    this.gn(22, vy);
    this.gn(32, 0);
    this.gn(13, entity.width);
    this.gn(23, entity.height);
    this.g(340, file.handle);

    const clip = entity.clip !== undefined && entity.clip.length >= 3 ? entity.clip : null;
    const rectangle = clip !== null ? axisRectangle(clip) : null;

    this.g(70, clip !== null ? 7 : 3);
    this.g(280, clip !== null ? 1 : 0);
    this.g(281, Math.round(entity.brightness ?? 50));
    this.g(282, Math.round(entity.contrast ?? 50));
    this.g(283, Math.round(entity.fade ?? 0));
    this.g(360, reactor);

    // Sem recorte: o retângulo padrão do quadro inteiro. Recorte retangular: dois cantos opostos. Poligonal: fechado.
    const vertices = clip === null
      ? [{ x: 0, y: 0 }, { x: entity.width, y: entity.height }]
      : rectangle !== null ? [{ x: rectangle.minX, y: rectangle.minY }, { x: rectangle.maxX, y: rectangle.maxY }] : [...clip, clip[0]!];

    this.g(71, vertices.length === 2 ? 1 : 2);
    this.g(91, vertices.length);

    for (const vertex of vertices) {
      this.gn(14, vertex.x - 0.5);
      this.gn(24, vertex.y - 0.5);
    }

    return true;
  }

  /**
   * HATCH com laços de polyline (arcos como bulge, o sinal invertido pelo Y do DXF), estilo das ilhas e o padrão com as
   * linhas já multiplicadas por escala e ângulo, como o AutoCAD grava. Padrões da biblioteca levam o nome e a escala
   * (em unidades do arquivo) para o AutoCAD poder regenerá-los; as linhas próprias vão como padrão personalizado.
   */
  private hatch(entity: HatchEntity, owner: string, layer: string, look: Look | undefined): boolean {
    const valid = entity.loops.length > 0
      && entity.loops.every((loop) => loop.points.length >= 2 && loop.points.every(finitePoint) && (loop.bulges === undefined || loop.bulges.every(Number.isFinite)));

    if (!valid) {
      return false;
    }

    const solid = entity.fill === "solid" || entity.pattern === undefined;
    const families = solid ? [] : hatchFamilies(entity);
    const pattern = entity.pattern;
    const filled = new Set(hatchFillLoopIndexes(entity));

    this.begin("HATCH", owner, layer, look);
    this.g(100, "AcDbHatch");
    this.gn(10, 0); this.gn(20, 0); this.gn(30, 0);
    this.gn(210, 0); this.gn(220, 0); this.gn(230, 1);
    this.nm(2, solid || pattern === undefined ? "SOLID" : this.cleanName(pattern.name, "CUSTOM").toUpperCase());
    this.g(70, solid ? 1 : 0);
    this.g(71, 0);
    this.g(91, entity.loops.length);

    entity.loops.forEach((loop, index) => {
      // Laços de profundidade par são "externos" para o AutoCAD; os das ilhas, não.
      this.g(92, filled.has(index) ? 3 : 2);
      this.g(72, loop.bulges !== undefined && loop.bulges.some((bulge) => bulge !== 0) ? 1 : 0);
      this.g(73, 1);
      this.g(93, loop.points.length);

      loop.points.forEach((point, vertex) => {
        const bulge = hatchLoopBulge(loop, vertex);
        this.gn(10, this.x(point.x));
        this.gn(20, this.y(point.y));

        if (bulge !== 0) {
          // Y para cima: o sentido do arco inverte.
          this.gn(42, -bulge);
        }
      });

      this.g(97, 0);
    });

    this.g(75, entity.islands === "outer" ? 1 : entity.islands === "ignore" ? 2 : 0);

    if (solid || pattern === undefined) {
      this.g(76, 1);
    } else {
      const own = pattern.families !== undefined;
      const scale = own ? 1 : pattern.scale;
      const angle = own ? 0 : pattern.angle;
      this.g(76, own ? 2 : 1);
      this.gn(52, angle);
      this.gn(41, own ? 1 : pattern.scale / this.us);
      this.g(77, 0);
      this.g(78, families.length);

      for (const family of families) {
        const lineAngle = family.angle + angle;
        const radians = (lineAngle * Math.PI) / 180;
        const baseRadians = (angle * Math.PI) / 180;
        const origin = { x: family.origin.x * scale, y: family.origin.y * scale };
        // O deslocamento fica no quadro do desenho, girado pelo ângulo da linha.
        const offset = { x: family.offset.x * scale, y: family.offset.y * scale };

        this.gn(53, lineAngle);
        this.gn(43, (origin.x * Math.cos(baseRadians) - origin.y * Math.sin(baseRadians)) / this.us);
        this.gn(44, (origin.x * Math.sin(baseRadians) + origin.y * Math.cos(baseRadians)) / this.us);
        this.gn(45, (offset.x * Math.cos(radians) - offset.y * Math.sin(radians)) / this.us);
        this.gn(46, (offset.x * Math.sin(radians) + offset.y * Math.cos(radians)) / this.us);
        this.g(79, family.dashes.length);

        for (const dash of family.dashes) {
          this.gn(49, (dash * scale) / this.us);
        }
      }
    }

    this.gn(47, 1);
    const seed = hatchSeedPoint(entity);
    this.g(98, seed === null ? 0 : 1);

    if (seed !== null) {
      this.gn(10, this.x(seed.x));
      this.gn(20, this.y(seed.y));
    }

    return true;
  }

  private circle(owner: string, layer: string, look: Look | undefined, center: Point2D, radius: number): void {
    this.begin("CIRCLE", owner, layer, look);
    this.g(100, "AcDbCircle");
    this.point(10, center);
    this.gn(40, radius / this.us);
  }

  private arc(owner: string, layer: string, look: Look | undefined, center: Point2D, radius: number, startDegrees: number, endDegrees: number): void {
    this.begin("ARC", owner, layer, look);
    this.g(100, "AcDbCircle");
    this.point(10, center);
    this.gn(40, radius / this.us);
    this.g(100, "AcDbArc");
    this.gn(50, startDegrees);
    this.gn(51, endDegrees);
  }

  private lwpolyline(owner: string, layer: string, look: Look | undefined, points: ReadonlyArray<Point2D>, closed: boolean, elevation?: number): void {
    this.begin("LWPOLYLINE", owner, layer, look);
    this.g(100, "AcDbPolyline");
    this.g(90, points.length);
    this.g(70, closed ? 1 : 0);

    if (elevation !== undefined && elevation !== 0) {
      this.gn(38, (elevation * 1000) / this.us);
    }

    for (const point of points) {
      this.gn(10, this.x(point.x));
      this.gn(20, this.y(point.y));
    }
  }

  private ellipse(entity: Extract<CadEntity, { type: "ellipse" }>, owner: string, layer: string, look: Look): boolean {
    const { radiusX, radiusY } = entity;

    if (!finitePoint(entity.center) || !(radiusX > 0) || !(radiusY > 0) || !Number.isFinite(entity.rotation)) {
      return false;
    }

    // O eixo maior vai em 11/21; quando o eixo local Y é o maior, o eixo gira 90° e o parâmetro desloca −90°.
    const swapped = radiusY > radiusX;
    const major = swapped ? radiusY : radiusX;
    const minor = swapped ? radiusX : radiusY;
    const axisRotation = entity.rotation + (swapped ? Math.PI / 2 : 0);
    const shift = swapped ? Math.PI / 2 : 0;
    let startParam = 0;
    let endParam = TWO_PI;

    if (entity.startAngle !== undefined && entity.endAngle !== undefined && Number.isFinite(entity.startAngle) && Number.isFinite(entity.endAngle)) {
      const raw = entity.endAngle - entity.startAngle;

      if (Math.abs(raw) < TWO_PI - EPSILON) {
        const sweep = normalizeRadians(raw);
        // Os parâmetros do DXF crescem no sentido anti-horário visual: no documento (Y para baixo) trocam de sinal.
        startParam = normalizeRadians(-(entity.startAngle + sweep - shift));
        endParam = normalizeRadians(-(entity.startAngle - shift));

        if (endParam <= startParam + EPSILON) {
          endParam += TWO_PI;
        }
      }
    }

    this.begin("ELLIPSE", owner, layer, look);
    this.g(100, "AcDbEllipse");
    this.point(10, entity.center);
    this.gn(11, (major * Math.cos(axisRotation)) / this.us);
    this.gn(21, (-major * Math.sin(axisRotation)) / this.us);
    this.gn(31, 0);
    this.gn(210, 0); this.gn(220, 0); this.gn(230, 1);
    this.gn(40, minor / major);
    this.gn(41, startParam);
    this.gn(42, endParam);
    return true;
  }

  private spline(entity: Extract<CadEntity, { type: "spline" }>, owner: string, layer: string, look: Look): boolean {
    const control = entity.controlPoints;

    // Cadeia de Béziers cúbicas: 3n + 1 pontos, n >= 1.
    if (control.length < 4 || (control.length - 1) % 3 !== 0 || !control.every(finitePoint)) {
      return false;
    }

    const segments = (control.length - 1) / 3;
    // B-spline cúbica fixada nas pontas com multiplicidade 3 nos nós internos: reproduz as Béziers exatamente.
    const knots: number[] = [0, 0, 0, 0];

    for (let index = 1; index < segments; index += 1) {
      knots.push(index, index, index);
    }

    knots.push(segments, segments, segments, segments);

    const fit = entity.fitPoints !== undefined && entity.fitPoints.length >= 2 && entity.fitPoints.every(finitePoint) ? entity.fitPoints : [];

    this.begin("SPLINE", owner, layer, look);
    this.g(100, "AcDbSpline");
    this.gn(210, 0); this.gn(220, 0); this.gn(230, 1);
    this.g(70, 8 + (entity.closed ? 1 : 0));
    this.g(71, 3);
    this.g(72, knots.length);
    this.g(73, control.length);
    this.g(74, fit.length);
    this.gn(42, 1e-7);
    this.gn(43, 1e-7);
    this.gn(44, 1e-10);

    for (const knot of knots) {
      this.gn(40, knot);
    }

    const z = entity.elevation === undefined ? 0 : (entity.elevation * 1000) / this.us;

    for (const point of control) {
      this.pointAt(10, point, z);
    }

    for (const point of fit) {
      this.pointAt(11, point, z);
    }

    return true;
  }

  private text(entity: TextEntity, owner: string, layer: string, look: Look): boolean {
    if (!finitePoint(entity.position) || !(entity.height > 0) || entity.content.trim() === "") {
      return false;
    }

    if (isAttributeDefinition(entity)) {
      const { tag, defaultValue, prompt, invisible } = entity.attribute;

      this.attributeText("ATTDEF", entity, defaultValue, tag, attributeFlags(entity, invisible === true), prompt ?? "", owner, layer, look);
      return true;
    }

    const family = fontFamilyOf(entity);
    const style = this.p.textStyles.get(`${family.toLowerCase()}|${entity.bold === true}|${entity.italic === true}`)?.name ?? "Standard";
    const horizontal = entity.horizontalAlign ?? "left";
    const vertical = entity.verticalAlign ?? "baseline";
    const degrees = worldRadiansToVisualDegrees(entity.rotation ?? 0);
    const lines = entity.content.split(/\r?\n/);

    if (lines.length === 1) {
      const h = horizontal === "center" ? 1 : horizontal === "right" ? 2 : 0;
      const v = vertical === "bottom" ? 1 : vertical === "middle" ? 2 : vertical === "top" ? 3 : 0;
      // %% inicia códigos especiais no TEXT (%%d, %%p, %%c): o % literal vira %%%.
      // %%u liga o sublinhado até o fim do texto.
      const content = this.encode(`${entity.underline === true ? "%%u" : ""}${encodeCaret(lines[0]!.replace(/[\r\n\t]+/g, " ")).replace(/%/g, "%%%")}`);

      this.begin("TEXT", owner, layer, look);
      this.g(100, "AcDbText");
      this.point(10, entity.position);
      this.gn(40, this.capHeight(entity.height));
      this.g(1, content);
      this.gn(50, degrees);
      this.textShape(entity);
      this.nm(7, style);
      this.g(72, h);

      if (h !== 0 || v !== 0) {
        this.point(11, entity.position);
      }

      this.g(100, "AcDbText");
      this.g(73, v);
      return true;
    }

    const column = horizontal === "center" ? 1 : horizontal === "right" ? 2 : 0;
    // O texto de várias linhas ancora a primeira linha em cima ou o bloco no meio/embaixo (linha de base = embaixo).
    const row = vertical === "top" ? 0 : vertical === "middle" ? 1 : 2;
    const escaped = lines.map((line) => encodeCaret(line).replace(/\\/g, "\\\\").replace(/\{/g, "\\{").replace(/\}/g, "\\}")).join("\\P");
    // Largura (\W), inclinação (\Q) e sublinhado (\L ... \l) valem para o texto todo, num grupo de chaves.
    const formats = `${entity.widthFactor !== undefined && entity.widthFactor > 0 && entity.widthFactor !== 1 ? `\\W${fmt(entity.widthFactor)};` : ""}${entity.oblique !== undefined && entity.oblique !== 0 && Math.abs(entity.oblique) < 90 ? `\\Q${fmt(entity.oblique)};` : ""}`;
    const raw = formats === "" && entity.underline !== true ? escaped : `{${formats}${entity.underline === true ? "\\L" : ""}${escaped}${entity.underline === true ? "\\l" : ""}}`;
    const encoded = this.encode(raw);
    const radians = (degrees * Math.PI) / 180;

    this.begin("MTEXT", owner, layer, look);
    this.g(100, "AcDbMText");
    this.point(10, entity.position);
    this.gn(40, this.capHeight(entity.height));
    this.gn(41, 0);
    this.g(71, row * 3 + column + 1);
    this.g(72, 1);

    // O conteúdo vai em pedaços de até 250 caracteres (grupo 3) com o último no grupo 1.
    let rest = encoded;

    while (rest.length > 250) {
      // Não corta no meio de um escape \U+XXXX nem de um par de barras.
      let cut = 250;
      const slash = rest.lastIndexOf("\\", cut - 1);

      if (slash >= cut - 6 && slash !== -1) {
        cut = slash;
      }

      this.g(3, rest.slice(0, cut));
      rest = rest.slice(cut);
    }

    this.g(1, rest);
    this.nm(7, style);
    this.gn(11, Math.cos(radians));
    this.gn(21, Math.sin(radians));
    this.gn(31, 0);
    this.g(73, 1);
    // Fator de espaçamento, dentro dos limites do AutoCAD.
    this.gn(44, Math.max(0.25, Math.min(4, (entity.lineSpacing ?? TEXT_LINE_SPACING_RATIO) / (DXF_MTEXT_LINE_RATIO * DXF_TEXT_CAP_RATIO))));
    return true;
  }

  // Altura do texto no arquivo: a das maiúsculas, na unidade de saída.
  private capHeight(height: number): number {
    return (height * DXF_TEXT_CAP_RATIO) / this.us;
  }

  // Campos de texto comuns a ATTDEF e ATTRIB, no mesmo alinhamento dos TEXT (vertical no grupo 74).
  // Fator de largura (41) e inclinação (51) do TEXT, ATTDEF e ATTRIB; omitidos quando são o padrão.
  private textShape(text: TextEntity): void {
    if (text.widthFactor !== undefined && text.widthFactor > 0 && Number.isFinite(text.widthFactor) && text.widthFactor !== 1) {
      this.gn(41, text.widthFactor);
    }

    if (text.oblique !== undefined && Number.isFinite(text.oblique) && text.oblique !== 0 && Math.abs(text.oblique) < 90) {
      this.gn(51, text.oblique);
    }
  }

  private attributeText(
    type: "ATTDEF" | "ATTRIB",
    text: TextEntity,
    value: string,
    tag: string,
    flags: number,
    prompt: string | null,
    owner: string,
    layer: string,
    look: Look
  ): void {
    const horizontal = text.horizontalAlign ?? "left";
    const vertical = text.verticalAlign ?? "baseline";
    const h = horizontal === "center" ? 1 : horizontal === "right" ? 2 : 0;
    const v = vertical === "bottom" ? 1 : vertical === "middle" ? 2 : vertical === "top" ? 3 : 0;
    const family = fontFamilyOf(text);
    const style = this.p.textStyles.get(`${family.toLowerCase()}|${text.bold === true}|${text.italic === true}`)?.name ?? "Standard";

    this.begin(type, owner, layer, look);
    this.g(100, "AcDbText");
    this.point(10, text.position);
    this.gn(40, this.capHeight(text.height));
    this.g(1, this.encode(encodeCaret(value.replace(/[\r\n\t]+/g, " ")).replace(/%/g, "%%%")));
    this.gn(50, worldRadiansToVisualDegrees(text.rotation ?? 0));
    this.textShape(text);
    this.nm(7, style);
    this.g(72, h);

    if (h !== 0 || v !== 0) {
      this.point(11, text.position);
    }

    this.g(100, type === "ATTDEF" ? "AcDbAttributeDefinition" : "AcDbAttribute");
    this.g(280, 0);

    if (prompt !== null) {
      this.g(3, this.encode(encodeCaret(prompt)));
    }

    this.g(2, this.encode(encodeCaret(tag)));
    this.g(70, flags);
    this.g(74, v);
  }

  // Um ATTRIB por atributo não constante, em coordenadas do desenho, e o SEQEND que fecha a inserção.
  private attributes(
    reference: BlockReferenceEntity,
    definition: BlockDefinition,
    attributes: ReadonlyArray<AttributeDefinitionEntity>,
    insertHandle: string,
    insertLayer: string
  ): void {
    for (const attribute of attributes) {
      const text = attributeInDrawing(reference, definition, attribute);
      const invisible = reference.attributes?.[attribute.attribute.tag]?.invisible ?? attribute.attribute.invisible ?? false;

      this.attributeText("ATTRIB", text, text.content, attribute.attribute.tag, attributeFlags(attribute, invisible), null, insertHandle, this.layerName(text.layerId), this.lookOf(text));
    }

    this.g(0, "SEQEND");
    this.g(5, this.handle());
    this.g(330, insertHandle);
    this.g(100, "AcDbEntity");
    this.nm(8, insertLayer);
  }

  // ---- cotas ----

  private dimension(entity: DimensionEntity, owner: string, layer: string, look: Look): boolean {
    const exported = buildDimensionExport(this.document, entity);

    if (exported === null) {
      return false;
    }

    const info = this.p.dimBlocks.get(entity);

    if (info === undefined) {
      // Modo "exploded": linhas, setas e texto soltos, na camada e na cor da cota.
      this.dimensionContent(exported, owner, layer, { ...look, ...(look.color === undefined && exported.lineColor !== undefined ? { color: exported.lineColor } : {}) });
      return true;
    }

    const resolved = resolveDimensionStyle(this.document, entity);
    const styleName = this.p.dimStyleNames.get(entity.dimensionStyleId ?? resolved.id) ?? this.p.dimStyleNames.get(this.document.activeDimensionStyleId) ?? "Standard";
    const definition = exported.definition;

    this.begin("DIMENSION", owner, layer, look);
    this.g(100, "AcDbDimension");
    this.g(280, 0);
    this.nm(2, info.name);
    this.nm(3, styleName);

    switch (definition.type) {
      case "linear":
      case "aligned":
        this.point(10, definition.lineStart);
        break;
      case "radius":
        this.point(10, definition.center);
        break;
      case "diameter":
        this.point(10, definition.near);
        break;
      case "angular":
        this.point(10, definition.arcPoint);
        break;
    }

    this.point(11, exported.textPosition);
    const typeCode = definition.type === "linear" ? 0 : definition.type === "aligned" ? 1 : definition.type === "radius" ? 4 : definition.type === "diameter" ? 3 : 5;
    // 32 = o bloco anônimo pertence só a esta cota; o texto exibido vira o texto fixo da cota.
    this.g(70, typeCode + 32);
    this.g(71, 5);
    this.s(1, exported.text.content);

    switch (definition.type) {
      case "linear":
        this.g(100, "AcDbAlignedDimension");
        this.point(13, definition.first);
        this.point(14, definition.second);
        this.gn(50, definition.angle);
        this.g(100, "AcDbRotatedDimension");
        break;
      case "aligned":
        this.g(100, "AcDbAlignedDimension");
        this.point(13, definition.first);
        this.point(14, definition.second);
        break;
      case "radius":
        this.g(100, "AcDbRadialDimension");
        this.point(15, definition.onCircle);
        this.gn(40, 0);
        break;
      case "diameter":
        this.g(100, "AcDbDiametricDimension");
        this.point(15, definition.far);
        this.gn(40, 0);
        break;
      case "angular":
        this.g(100, "AcDb3PointAngularDimension");
        this.point(13, definition.first);
        this.point(14, definition.second);
        this.point(15, definition.vertex);
        this.point(16, definition.arcPoint);
        break;
    }

    return true;
  }

  // Linhas, arcos, setas e texto da cota, dentro do bloco anônimo (cor ByBlock) ou soltos (modo exploded).
  private dimensionContent(exported: DimensionExport, owner: string, layer: string, look: Look): void {
    const lineLook: Look = exported.lineColor !== undefined ? { ...look, color: exported.lineColor } : look;
    const textLook: Look = exported.textColor !== undefined ? { ...look, color: exported.textColor } : look;

    for (const primitive of exported.primitives) {
      this.dimensionPrimitive(primitive, owner, layer, lineLook);
    }

    const text = exported.text;
    const degrees = worldRadiansToVisualDegrees(text.rotation);

    // Texto centralizado em seu ponto (anexo "meio-centro"); uma só linha, sem fundo.
    this.begin("TEXT", owner, layer, textLook);
    this.g(100, "AcDbText");
    this.point(10, text.position);
    this.gn(40, this.capHeight(text.height));
    this.g(1, this.encode(encodeCaret(text.content.replace(/[\r\n\t]+/g, " ")).replace(/%/g, "%%%")));
    this.gn(50, degrees);
    this.g(7, "Standard");
    this.g(72, 1);
    this.point(11, text.position);
    this.g(100, "AcDbText");
    this.g(73, 2);
  }

  private dimensionPrimitive(primitive: DimensionPrimitive, owner: string, layer: string, look: Look): void {
    switch (primitive.kind) {
      case "line":
        this.begin("LINE", owner, layer, look);
        this.g(100, "AcDbLine");
        this.point(10, primitive.a);
        this.point(11, primitive.b);
        break;
      case "arc":
        this.arc(owner, layer, look, primitive.center, primitive.radius, primitive.startDegrees, primitive.endDegrees);
        break;
      case "polyline":
        this.lwpolyline(owner, layer, look, primitive.points, false);
        break;
      case "solid": {
        const [first, second, third] = primitive.points;
        // O SOLID liga os vértices na ordem 1, 2, 4, 3: o triângulo repete o terceiro como quarto.
        this.begin("SOLID", owner, layer, look);
        this.g(100, "AcDbTrace");
        this.point(10, first);
        this.point(11, second);
        this.point(12, third);
        this.point(13, third);
        break;
      }
      case "dot": {
        // Ponto cheio = "donut": polyline de dois vértices com bulge 1 e largura igual ao raio.
        const half = primitive.radius / 2;
        this.begin("LWPOLYLINE", owner, layer, look);
        this.g(100, "AcDbPolyline");
        this.g(90, 2);
        this.g(70, 1);
        this.gn(43, primitive.radius / this.us);
        this.gn(10, this.x(primitive.center.x - half));
        this.gn(20, this.y(primitive.center.y));
        this.gn(42, 1);
        this.gn(10, this.x(primitive.center.x + half));
        this.gn(20, this.y(primitive.center.y));
        this.gn(42, 1);
        break;
      }
    }
  }

  // ---- objetos ----

  private writeObjects(): void {
    this.section("OBJECTS");
    const dictionary = (handle: string, owner: string, entries: ReadonlyArray<readonly [string, string]>): void => {
      this.g(0, "DICTIONARY");
      this.g(5, handle);
      this.g(330, owner);
      this.g(100, "AcDbDictionary");
      this.g(281, 1);

      for (const [name, target] of entries) {
        this.g(3, name);
        this.g(350, target);
      }
    };

    // Imagens: o dicionário dos IMAGEDEF (pelo nome do arquivo, sem repetição) e as variáveis de exibição.
    const imageDictionary = this.imageFiles.size > 0 ? this.handle() : null;
    const rasterVariables = this.imageFiles.size > 0 ? this.handle() : null;
    const imageEntries: Array<readonly [string, string]> = [];
    const usedImageNames = new Set<string>();

    for (const file of this.imageFiles.values()) {
      const stem = file.definition.name.replace(/\.[^.]*$/, "");
      const base = this.cleanName(stem, "IMAGEM");
      let name = base;
      let counter = 1;

      while (usedImageNames.has(name.toUpperCase())) {
        counter += 1;
        name = `${base}_${counter}`;
      }

      usedImageNames.add(name.toUpperCase());
      imageEntries.push([name, file.handle]);
    }

    dictionary(H.rootDictionary, "0", [
      ["ACAD_GROUP", H.groupDictionary],
      ["ACAD_LAYOUT", H.layoutDictionary],
      ...(imageDictionary !== null && rasterVariables !== null ? [["ACAD_IMAGE_DICT", imageDictionary] as const, ["ACAD_IMAGE_VARS", rasterVariables] as const] : [])
    ]);
    dictionary(H.groupDictionary, H.rootDictionary, []);
    dictionary(H.layoutDictionary, H.rootDictionary, [["Model", H.modelLayout], ...this.p.layouts.map((plan) => [plan.name, plan.handle] as const)]);

    // Cada layout: configurações de plotagem (papel em mm, sem margens nem rotação) e a página do espaço papel.
    const layouts = [
      { handle: H.modelLayout, name: "Model", record: H.modelRecord, tab: 0, isModel: true, width: 420, height: 297 },
      ...this.p.layouts.map((plan, index) => ({ handle: plan.handle, name: plan.name, record: plan.record, tab: index + 1, isModel: false, width: plan.width, height: plan.height }))
    ];

    if (imageDictionary !== null && rasterVariables !== null) {
      dictionary(imageDictionary, H.rootDictionary, imageEntries);

      this.g(0, "RASTERVARIABLES");
      this.g(5, rasterVariables);
      this.g(102, "{ACAD_REACTORS");
      this.g(330, H.rootDictionary);
      this.g(102, "}");
      this.g(330, H.rootDictionary);
      this.g(100, "AcDbRasterVariables");
      this.g(90, 0);
      this.g(70, this.frameVisible ? 1 : 0);
      this.g(71, 1);
      this.g(72, 3);

      for (const file of this.imageFiles.values()) {
        this.g(0, "IMAGEDEF");
        this.g(5, file.handle);
        this.g(102, "{ACAD_REACTORS");
        this.g(330, imageDictionary);

        for (const reactor of file.reactors) {
          this.g(330, reactor);
        }

        this.g(102, "}");
        this.g(330, imageDictionary);
        this.g(100, "AcDbRasterImageDef");
        this.g(90, 0);
        this.s(1, this.imagePathOf(file.definition));
        this.gn(10, file.width);
        this.gn(20, file.height);
        this.gn(11, 0.01);
        this.gn(21, 0.01);
        this.g(280, 1);
        this.g(281, 0);

        file.reactors.forEach((reactor, index) => {
          this.g(0, "IMAGEDEF_REACTOR");
          this.g(5, reactor);
          this.g(330, file.entityHandles[index]!);
          this.g(100, "AcDbRasterImageDefReactor");
          this.g(90, 2);
          this.g(330, file.entityHandles[index]!);
        });
      }
    }

    // Recortes (XCLIP): por inserção, o dicionário de extensão (ACAD_FILTER), o dicionário do filtro (SPATIAL) e o filtro.
    for (const clip of this.clipFilters) {
      this.g(0, "DICTIONARY");
      this.g(5, clip.extension);
      this.g(102, "{ACAD_REACTORS");
      this.g(330, clip.insert);
      this.g(102, "}");
      this.g(330, clip.insert);
      this.g(100, "AcDbDictionary");
      this.g(281, 1);
      this.g(3, "ACAD_FILTER");
      this.g(360, clip.filterDictionary);

      this.g(0, "DICTIONARY");
      this.g(5, clip.filterDictionary);
      this.g(102, "{ACAD_REACTORS");
      this.g(330, clip.extension);
      this.g(102, "}");
      this.g(330, clip.extension);
      this.g(100, "AcDbDictionary");
      this.g(281, 1);
      this.g(3, "SPATIAL");
      this.g(360, clip.filter);

      this.g(0, "SPATIAL_FILTER");
      this.g(5, clip.filter);
      this.g(102, "{ACAD_REACTORS");
      this.g(330, clip.filterDictionary);
      this.g(102, "}");
      this.g(330, clip.filterDictionary);
      this.g(100, "AcDbFilter");
      this.g(100, "AcDbSpatialFilter");
      this.g(70, clip.points.length);

      for (const point of clip.points) {
        this.gn(10, point.x);
        this.gn(20, point.y);
      }

      this.gn(210, 0); this.gn(220, 0); this.gn(230, 1);
      this.gn(11, 0); this.gn(21, 0); this.gn(31, 0);
      this.g(71, 1);
      this.g(72, 0);
      this.g(73, 0);

      for (const value of clip.inverse) {
        this.gn(40, value);
      }

      for (const value of clip.forward) {
        this.gn(40, value);
      }
    }

    for (const { handle, name, record, tab, isModel, width, height } of layouts) {
      this.g(0, "LAYOUT");
      this.g(5, handle);
      this.g(330, H.layoutDictionary);
      this.g(100, "AcDbPlotSettings");
      this.g(1, "");
      this.g(4, isModel ? "A3" : "");
      this.g(6, "");
      this.gn(40, 0); this.gn(41, 0); this.gn(42, 0); this.gn(43, 0);
      this.gn(44, width); this.gn(45, height);
      this.gn(46, 0); this.gn(47, 0); this.gn(48, 0); this.gn(49, 0);
      this.gn(140, 0); this.gn(141, 0); this.gn(142, 1); this.gn(143, 1);
      this.g(70, isModel ? 1024 : 0);
      this.g(72, 1);
      this.g(73, 0);
      this.g(74, 5);
      this.g(7, "");
      this.g(75, 16);
      this.g(76, 0);
      this.g(77, 2);
      this.g(78, 300);
      this.gn(147, 1); this.gn(148, 0); this.gn(149, 0);
      this.g(100, "AcDbLayout");
      this.g(1, name);
      this.g(70, 1);
      this.g(71, tab);
      this.gn(10, 0); this.gn(20, 0);
      this.gn(11, width); this.gn(21, height);
      this.gn(12, 0); this.gn(22, 0); this.gn(32, 0);
      this.gn(14, isModel ? 1e20 : 0); this.gn(24, isModel ? 1e20 : 0); this.gn(34, isModel ? 1e20 : 0);
      this.gn(15, isModel ? -1e20 : width); this.gn(25, isModel ? -1e20 : height); this.gn(35, isModel ? -1e20 : 0);
      this.gn(146, 0);
      this.gn(13, 0); this.gn(23, 0); this.gn(33, 0);
      this.gn(16, 1); this.gn(26, 0); this.gn(36, 0);
      this.gn(17, 0); this.gn(27, 1); this.gn(37, 0);
      this.g(76, 1);
      this.g(330, record);
    }

    this.endSection();
  }
}
