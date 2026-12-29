import {
  annotationAnchors,
  attributeDefinitions,
  defaultGridTableStyles,
  transformAnnotation,
  type LineType,
  attributeInDrawing,
  blockReferenceMatrix,
  createEmptyDocument,
  decomposeBlockLinear,
  entityBoundingBox,
  expandBlockReference,
  findBlockDefinition,
  imageFileName,
  isAttributeDefinition,
  moveEntity,
  normalizeAttributeTag,
  pointInBlockDefinition,
  scaleEntity,
  type AttributeDefinitionEntity,
  type AttributeValue,
  type BlockDefinition,
  type BlockReferenceEntity,
  type CadDisplayUnit,
  type CadDocument,
  type CadEntity,
  type CadImageDefinition,
  type CadLayer,
  type CadLayout,
  type CadXrefDefinition,
  type DimensionEntity,
  type DimensionStyle,
  type MultiLeaderContent,
  type TextEntity
} from "@cad-web/cad-core";
import { type DimensionArrowType, type MultiLeaderAttachment, TABLE_ALIGNS, fitPointsToBezierChain, flattenHatchLoop, hatchLoopsFromPaths, hatchOuterLoops, textLayout, visualDegreesToWorldRadians, type HatchBoundaryPath, type HatchLoop, type Point2D } from "@cad-web/cad-geometry";
import { decodeMleaderColor, readMleader } from "./dxfMleader";
import { readAcadTable } from "./dxfTable";
import { DXF_ANNOTATION_BLOCK_PREFIX, decodeAnnotationXdata, type EmbeddedAnnotation } from "./dxfAnnotationData";
import { imageFromDxf, readImage, readImageDefinition, type RawImageDefinition } from "./dxfImage";
import { dimStyleId, readDimStyle, readDimensionDefinition, readDimensionOverrides } from "./dxfDimensionImport";
import { buildDimensionExport } from "./dxfDimension";
import { lineweightToThickness } from "./dxfLineweight";
import { importHatchPattern, parseDxfHatch, type DxfHatchLoop } from "./dxfHatch";
import { aciToHex, trueColorToHex } from "./dxfColors";
import { decodeProxyGraphic, readProxyGraphicData, type ProxyPrimitive } from "./dxfProxy";
import { evaluateNurbs, isValidNurbs, sampleNurbs, type NurbsCurve } from "./dxfNurbs";
import { decodeDxfName, decodeDxfText, parseMtext, DXF_TEXT_CAP_RATIO, DXF_MTEXT_LINE_RATIO } from "./dxfText";
import { describeDxfUnit } from "./dxfUnitNames";
import { clipInBlockSpace, clipRaw, readDictionaries, readSpatialFilters, spatialFilterOf, xrefFileName, XREF_BLOCK_FLAG, XREF_DEPENDENT_LAYER_FLAG, XREF_OVERLAY_FLAG, type DxfDictionaries, type DxfSpatialFilter } from "./dxfXref";
import { clipBoundaryPoints, readPaperLayouts, recordStrings, viewportFromDxf, type PaperLayoutInfo } from "./dxfLayouts";
import { buildMline, parseMline, readMlineStyle, type MlineElementStyle, type MlineStyle } from "./dxfMline";
import { wrapText } from "./textWrap";
import { pdfFontName } from "./plot/pdfFonts";
import { validateCadDocument } from "./json";

/**
 * Importação de DXF ASCII (R12 e 2000+).
 *
 * Convenções:
 * - O DXF tem Y para cima; o documento guarda Y para baixo, então todo Y troca de sinal e os ângulos (graus
 *   anti-horários) viram radianos do mundo (visualDegreesToWorldRadians).
 * - Todas as coordenadas e comprimentos vão para mm pelo $INSUNITS (sem unidade definida = mm).
 * - Camadas (nome, cor ACI/true color, congelada/desligada, bloqueada, tipo de linha), blocos (BLOCK/INSERT com
 *   escala, rotação, matriz de linhas × colunas e extrusão (0,0,−1)) e as entidades LINE, LWPOLYLINE, POLYLINE
 *   (2D, com bulge → arcos), CIRCLE, ARC, ELLIPSE, SPLINE, TEXT, MTEXT, SOLID/TRACE, LEADER, HATCH (laços, sólido e padrões, com ilhas) e
 *   DIMENSION (a geometria do bloco anônimo) são importados; o restante é contado no relatório.
 * - MLINE vira linhas e polilinhas, com cores, tipos de linha, terminações e preenchimento do MLINESTYLE.
 * - MTEXT com largura de caixa é quebrado em linhas na importação.
 * - Atributos: ATTDEF vira definição de atributo, os ATTRIB viram os valores (e ajustes) de cada inserção e
 *   $ATTMODE vira a exibição dos atributos.
 * - Espaço papel: cada layout (LAYOUT, com os blocos `*Paper_Space[N]` e as entidades com grupo 67) vira um layout do
 *   documento, em mm de papel, com as janelas (VIEWPORT: escala, centro, giro da vista, recorte poligonal, trava e
 *   camadas congeladas). Entidades invisíveis são ignoradas.
 */

export class DxfImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DxfImportError";
  }
}

export type DxfImportReport = Readonly<{
  // Entidades do desenho importadas (referências de bloco incluídas).
  entities: number;
  blocks: number;
  layers: number;
  // Layouts de papel importados e, neles, as janelas (VIEWPORT).
  layouts?: number;
  viewports?: number;
  // Arquivos de imagem referenciados (o DXF/DWG guarda só o caminho; os pixels vêm dos arquivos fornecidos depois).
  images?: number;
  // Referências externas (XREF) do arquivo: o DXF/DWG guarda só o caminho; o desenho de origem é pedido depois.
  xrefs?: number;
  // Inserções recortadas (XCLIP) e as que ficaram sem o recorte por ele não servir para o bloco.
  clippedInserts?: number;
  // Tipos não suportados ou ignorados, com a contagem.
  skipped: Readonly<Record<string, number>>;
  warnings: ReadonlyArray<string>;
  // Unidade do arquivo e o fator aplicado para chegar a milímetros.
  sourceUnit: string;
  scaleToMillimeters: number;
  // false quando o arquivo não declara $INSUNITS: vale a unidade de `unitlessUnit`, ou milímetros.
  unitDeclared: boolean;
  // Nome da unidade que o arquivo declara, mesmo quando outra foi imposta; null sem declaração.
  declaredUnit: string | null;
}>;

export type DxfImportResult = Readonly<{ document: CadDocument; report: DxfImportReport }>;

// Unidades que o usuário pode indicar para um arquivo que não declara a sua (o R12 não tem como declarar).
export type DxfUnitlessUnit = "mm" | "cm" | "dm" | "m" | "in" | "ft";

const UNITLESS_CODES: Readonly<Record<DxfUnitlessUnit, number>> = { mm: 4, cm: 5, dm: 14, m: 6, in: 1, ft: 2 };

export type DxfImportOptions = Readonly<{
  documentId?: string;
  // Unidade dos arquivos que não declaram a sua.
  unitlessUnit?: DxfUnitlessUnit | undefined;
  // Unidade imposta, mesmo que o arquivo declare outra (desenho feito em milímetros que se diz em polegadas).
  forcedUnit?: DxfUnitlessUnit | undefined;
}>;

// ------------------------------------------------------------------------------------------------
// Leitura dos grupos
// ------------------------------------------------------------------------------------------------

type Groups = Readonly<{ codes: Int32Array; values: ReadonlyArray<string> }>;

function readGroups(text: string): Groups {
  const codes: number[] = [];
  const values: string[] = [];
  let position = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let line = 0;

  const nextLine = (): string | null => {
    if (position >= text.length) {
      return null;
    }

    let end = text.indexOf("\n", position);
    end = end === -1 ? text.length : end;
    const raw = text.slice(position, end);
    position = end + 1;
    line += 1;
    return raw.endsWith("\r") ? raw.slice(0, -1) : raw;
  };

  for (;;) {
    const codeText = nextLine();

    if (codeText === null) {
      break;
    }

    if (codeText.trim() === "" && position >= text.length) {
      break;
    }

    const code = Number(codeText.trim());

    if (!Number.isInteger(code)) {
      throw new DxfImportError(`DXF inválido: esperado um código de grupo na linha ${line} ("${codeText.slice(0, 20)}").`);
    }

    const value = nextLine();

    if (value === null) {
      break;
    }

    codes.push(code);
    values.push(value);
  }

  return { codes: Int32Array.from(codes), values };
}

// Registro DXF: um grupo 0 (tipo) e os grupos seguintes até o próximo 0.
class DxfRecord {
  constructor(
    readonly type: string,
    readonly codes: ReadonlyArray<number>,
    readonly values: ReadonlyArray<string>
  ) {}

  str(code: number): string | undefined {
    const index = this.codes.indexOf(code);
    return index === -1 ? undefined : this.values[index]!;
  }

  num(code: number, fallback: number): number {
    const text = this.str(code);

    if (text === undefined) {
      return fallback;
    }

    const value = Number(text.trim());
    return Number.isFinite(value) ? value : fallback;
  }

  all(code: number): number[] {
    const result: number[] = [];

    for (let index = 0; index < this.codes.length; index += 1) {
      if (this.codes[index] === code) {
        const value = Number(this.values[index]!.trim());

        if (Number.isFinite(value)) {
          result.push(value);
        }
      }
    }

    return result;
  }
}

function splitRecords(groups: Groups, start: number, end: number): DxfRecord[] {
  const records: DxfRecord[] = [];
  let index = start;

  while (index < end) {
    if (groups.codes[index] !== 0) {
      index += 1;
      continue;
    }

    const type = groups.values[index]!.trim();
    let next = index + 1;

    while (next < end && groups.codes[next] !== 0) {
      next += 1;
    }

    records.push(new DxfRecord(type, Array.from(groups.codes.subarray(index + 1, next)), groups.values.slice(index + 1, next)));
    index = next;
  }

  return records;
}

type SectionRanges = Map<string, Readonly<{ start: number; end: number }>>;

function findSections(groups: Groups): SectionRanges {
  const sections: SectionRanges = new Map();

  for (let index = 0; index < groups.codes.length; index += 1) {
    if (groups.codes[index] === 0 && groups.values[index]!.trim() === "SECTION" && groups.codes[index + 1] === 2) {
      const name = groups.values[index + 1]!.trim().toUpperCase();
      let end = index + 2;

      while (end < groups.codes.length && !(groups.codes[end] === 0 && groups.values[end]!.trim() === "ENDSEC")) {
        end += 1;
      }

      sections.set(name, { start: index + 2, end });
      index = end;
    }
  }

  return sections;
}

// ------------------------------------------------------------------------------------------------
// Unidades
// ------------------------------------------------------------------------------------------------

// $INSUNITS → milímetros por unidade.
const UNIT_TO_MM: Readonly<Record<number, Readonly<{ name: string; factor: number; display?: CadDisplayUnit }>>> = {
  1: { name: "inches", factor: 25.4 },
  2: { name: "feet", factor: 304.8 },
  3: { name: "miles", factor: 1_609_344 },
  4: { name: "millimeters", factor: 1, display: "mm" },
  5: { name: "centimeters", factor: 10, display: "cm" },
  6: { name: "meters", factor: 1000, display: "m" },
  7: { name: "kilometers", factor: 1_000_000, display: "km" },
  8: { name: "microinches", factor: 0.0000254 },
  9: { name: "mils", factor: 0.0254 },
  10: { name: "yards", factor: 914.4 },
  13: { name: "microns", factor: 0.001, display: "um" },
  14: { name: "decimeters", factor: 100 },
  15: { name: "decameters", factor: 10_000 },
  16: { name: "hectometers", factor: 100_000 },
  21: { name: "US survey feet", factor: 304.8006 }
};

// Valor inteiro de uma variável do cabeçalho; undefined quando ausente.
function readHeaderInteger(groups: Groups, section: Readonly<{ start: number; end: number }> | undefined, variable: string): number | undefined {
  if (section === undefined) {
    return undefined;
  }

  for (let index = section.start; index < section.end; index += 1) {
    if (groups.codes[index] === 9 && groups.values[index]!.trim() === variable) {
      return Number(groups.values[index + 1]?.trim() ?? 0) || 0;
    }
  }

  return undefined;
}

// Variáveis do cabeçalho: nome → primeiro valor.
function readHeaderVariables(groups: Groups, section: Readonly<{ start: number; end: number }> | undefined): ReadonlyMap<string, string> {
  const variables = new Map<string, string>();

  if (section === undefined) {
    return variables;
  }

  for (let index = section.start; index + 1 < section.end; index += 1) {
    if (groups.codes[index] === 9) {
      variables.set(groups.values[index]!.trim(), groups.values[index + 1]!.trim());
    }
  }

  return variables;
}

// ------------------------------------------------------------------------------------------------
// Conversão
// ------------------------------------------------------------------------------------------------

type DxfVertex = { x: number; y: number; bulge: number };

const EPSILON = 1e-9;
const TWO_PI = Math.PI * 2;
const MAX_ARRAY_INSERTS = 10_000;

// Tipos de linha do AutoCAD → os tipos do CAD-WEB (contínua, tracejada, pontilhada, traço-ponto, centro, oculta).
function mapLineType(name: string | undefined): LineType | null {
  if (name === undefined) {
    return null;
  }

  const upper = name.trim().toUpperCase();

  if (upper === "" || upper === "BYLAYER" || upper === "BYBLOCK") {
    return null;
  }

  if (upper === "CONTINUOUS") {
    return "solid";
  }

  if (/DASHDOT|PHANTOM|DIVIDE|BORDER/.test(upper)) {
    return "dashdot";
  }

  if (/CENTER/.test(upper)) {
    return "center";
  }

  if (/HIDDEN/.test(upper)) {
    return "hidden";
  }

  if (/DOT$|^DOT|DOTTED/.test(upper) && !/DASH/.test(upper)) {
    return "dotted";
  }

  return /DASH|ACAD_ISO/.test(upper) ? "dashed" : "solid";
}

type ImportedAttribute = Readonly<{ tag: string; flags: number; text: TextEntity }>;

// anchor é a inserção à qual os ATTRIB se referem (a primeira de uma matriz de inserções).
type PendingAttributes = Readonly<{ anchor: BlockReferenceEntity; attributes: ReadonlyArray<ImportedAttribute> }>;

// Milímetros por unidade de exibição, para o fator de escala das cotas.
const DISPLAY_UNIT_MM: Readonly<Record<CadDisplayUnit, number>> = { um: 0.001, mm: 1, cm: 10, m: 1000, km: 1_000_000 };

class DxfConverter {
  readonly layers: CadLayer[] = [];
  private readonly layerIds = new Map<string, string>();
  private readonly layerLineTypes = new Map<string, LineType>();
  // Estilos de cota (tabela DIMSTYLE) e o id de cada nome em maiúsculas.
  readonly dimensionStyles: DimensionStyle[] = [];
  private readonly dimStyleByName = new Map<string, string>();
  // Estilos de texto (tabela STYLE) pelo nome em maiúsculas: fonte, negrito, itálico, largura e inclinação.
  private readonly textStyles = new Map<string, TextStyleInfo>();
  private readonly mlineStyles = new Map<string, MlineStyle>();
  // Espessura de linha da camada (grupo 370 do LAYER), herdada pelas entidades sem espessura própria.
  private readonly layerThickness = new Map<string, number>();
  private readonly skipped = new Map<string, number>();
  private readonly warnings: string[] = [];
  private counter = 0;
  // ATTRIB de cada referência, resolvidos depois que todas as definições foram lidas.
  readonly pendingAttributes = new WeakMap<BlockReferenceEntity, PendingAttributes>();
  // Nomes da tabela de camadas na ordem do arquivo: os objetos proxy se referem à camada pela posição.
  private readonly layerTable: string[] = [];
  // Camadas pelo handle (tabela LAYER): as janelas de layout citam as camadas congeladas por handle (grupo 331).
  private readonly layerNameByHandle = new Map<string, string>();
  // O formato das polilinhas dos objetos proxy muda a partir do DXF 2010 (AC1024).
  atLeast2010 = false;
  // Camadas dependentes de referências externas que o arquivo guarda desligadas/congeladas: nome da referência (em
  // maiúsculas) → ids (os que a importação daria à camada de mesmo nome na origem).
  readonly xrefHiddenLayers = new Map<string, Set<string>>();
  // Recorte (XCLIP) das inserções: a alternativa de leitura (pontos já nas coordenadas da definição), pelo id da inserção.
  readonly clipAlternatives = new Map<string, ReadonlyArray<Point2D>>();
  private dictionaries: DxfDictionaries = new Map();
  private spatialFilters: ReadonlyMap<string, DxfSpatialFilter> = new Map();

  // valueFactor: ver linearFactorOf em dxfDimensionImport.
  constructor(
    private readonly scale: number,
    private readonly valueFactor: number = 1
  ) {}

  warn(message: string): void {
    if (this.warnings.length < 50 && !this.warnings.includes(message)) {
      this.warnings.push(message);
    }
  }

  skip(type: string, count = 1): void {
    this.skipped.set(type, (this.skipped.get(type) ?? 0) + count);
  }

  get skippedReport(): Readonly<Record<string, number>> {
    return Object.fromEntries(this.skipped);
  }

  get warningList(): ReadonlyArray<string> {
    return this.warnings;
  }

  // ---- camadas ----

  readDimStyleTable(records: ReadonlyArray<DxfRecord>): void {
    for (const record of records) {
      if (record.type !== "DIMSTYLE") {
        continue;
      }

      const style = readDimStyle(record, this.scale, this.valueFactor);
      const key = (style?.name ?? "").toUpperCase();

      if (style === undefined || style === null || this.dimStyleByName.has(key)) {
        continue;
      }

      const id = dimStyleId(style.name);
      this.dimStyleByName.set(key, id);
      this.dimensionStyles.push({ id, ...style });
    }
  }

  /**
   * Arquivo sem estilos de cota na tabela (comum no R12, cujas cotas seguem as variáveis DIM* do cabeçalho): o
   * cabeçalho vira o estilo Standard. Sem DIMTXT não há o que aproveitar.
   */
  readHeaderDimStyle(header: ReadonlyMap<string, string>): void {
    if (this.dimensionStyles.length > 0 || !header.has("$DIMTXT")) {
      return;
    }

    const variables: ReadonlyArray<readonly [number, string]> = [
      [3, "$DIMPOST"],
      [40, "$DIMSCALE"],
      [41, "$DIMASZ"],
      [42, "$DIMEXO"],
      [44, "$DIMEXE"],
      [140, "$DIMTXT"],
      [142, "$DIMTSZ"],
      [144, "$DIMLFAC"],
      [176, "$DIMCLRD"],
      [178, "$DIMCLRT"],
      // O R12 não tem DIMDEC: as cotas usam a precisão das unidades (LUPREC).
      [271, header.has("$DIMDEC") ? "$DIMDEC" : "$LUPREC"]
    ];
    const codes = [2];
    const values = ["Standard"];

    for (const [code, variable] of variables) {
      const value = header.get(variable);

      if (value !== undefined) {
        codes.push(code);
        values.push(value);
      }
    }

    const style = readDimStyle(new DxfRecord("DIMSTYLE", codes, values), this.scale, this.valueFactor);

    if (style !== null) {
      const id = dimStyleId(style.name);
      this.dimStyleByName.set(style.name.toUpperCase(), id);
      this.dimensionStyles.push({ id, ...style });
    }
  }

  readStyleTable(records: ReadonlyArray<DxfRecord>): void {
    for (const record of records) {
      if (record.type !== "STYLE") {
        continue;
      }

      const name = decodeDxfName(record.str(2) ?? "").trim().toUpperCase();

      if (name !== "" && !this.textStyles.has(name)) {
        this.textStyles.set(name, readTextStyle(record));
      }
    }
  }

  // Fonte, negrito, itálico, largura e inclinação do texto: o que o estilo (grupo 7) define, a largura (41) e a
  // inclinação (51) da própria entidade, o sublinhado (%%u) e a formatação em linha do MTEXT (`inline`, que prevalece).
  private textLook(record: DxfRecord, inline: Partial<TextEntity> = {}): Partial<TextEntity> {
    const style = this.textStyles.get((record.str(7) ?? "").trim().toUpperCase());
    // No TEXT o 41 é o fator de largura da entidade; no MTEXT é a largura da caixa de texto (não é fator).
    const ownWidth = record.type === "MTEXT" ? Number.NaN : record.num(41, Number.NaN);
    const widthFactor = ownWidth > 0 ? ownWidth : style?.widthFactor;
    const ownOblique = record.type === "MTEXT" ? Number.NaN : record.num(51, Number.NaN);
    const oblique = Number.isFinite(ownOblique) ? ownOblique : style?.oblique;
    const underline = /%%u/i.test(record.str(1) ?? "");

    return {
      ...(style?.fontFamily !== undefined ? { fontFamily: style.fontFamily } : {}),
      ...(style?.bold === true ? { bold: true } : {}),
      ...(style?.italic === true ? { italic: true } : {}),
      ...(widthFactor !== undefined && widthFactor > 0 && widthFactor !== 1 ? { widthFactor } : {}),
      ...(oblique !== undefined && oblique !== 0 && Math.abs(oblique) < 90 ? { oblique } : {}),
      ...(underline ? { underline: true } : {}),
      ...inline
    };
  }

  // Registros de bloco pelo handle: o MULTILEADER cita o bloco do conteúdo e o da seta por handle.
  private readonly blockRecordNames = new Map<string, string>();

  readBlockRecordNames(records: ReadonlyArray<DxfRecord>): void {
    for (const record of records) {
      const handle = record.str(5)?.trim().toUpperCase();
      const name = decodeDxfName(record.str(2) ?? "").trim();

      if (record.type === "BLOCK_RECORD" && handle !== undefined && handle !== "" && name !== "") {
        this.blockRecordNames.set(handle, name);
      }
    }
  }

  readLayerTable(records: ReadonlyArray<DxfRecord>): void {
    for (const record of records) {
      if (record.type !== "LAYER") {
        continue;
      }

      const name = decodeDxfName(record.str(2) ?? "").trim();
      this.layerTable.push(record.str(2) ?? "0");
      const layerHandle = record.str(5)?.trim().toUpperCase();

      if (layerHandle !== undefined && layerHandle !== "" && name !== "") {
        this.layerNameByHandle.set(layerHandle, name);
      }

      if (name === "" || this.layerIds.has(name)) {
        continue;
      }

      const flags = record.num(70, 0);

      // Camada dependente de uma referência externa ("NOME|camada"): pertence à origem. Só o estado desligado/congelado
      // fica, como mudança da camada na referência.
      if ((flags & XREF_DEPENDENT_LAYER_FLAG) !== 0 || (name.includes("|") && (flags & 32) !== 0)) {
        const separator = name.indexOf("|");
        const colorOff = record.num(62, 7) < 0;

        if (separator > 0 && separator === name.lastIndexOf("|") && (colorOff || (flags & 1) !== 0)) {
          const owner = name.slice(0, separator).trim().toUpperCase();
          const hidden = this.xrefHiddenLayers.get(owner) ?? new Set<string>();
          hidden.add(this.layerIdForSourceName(name.slice(separator + 1).trim()));
          this.xrefHiddenLayers.set(owner, hidden);
        }

        continue;
      }

      const colorIndex = record.num(62, 7);
      const trueColor = record.str(420) !== undefined ? trueColorToHex(record.num(420, -1)) : null;
      const color = trueColor ?? aciToHex(Math.abs(colorIndex)) ?? "#ffffff";
      const id = this.registerLayer(name);
      const lineType = mapLineType(record.str(6));

      if (lineType !== null && lineType !== undefined) {
        this.layerLineTypes.set(id, lineType);
      }

      const thickness = lineweightToThickness(record.num(370, -3));

      if (thickness !== null) {
        this.layerThickness.set(id, thickness);
      }

      // Desligada (cor negativa) e congelada (bit 1) ficam invisíveis; bit 4 = bloqueada. Tipo e espessura de linha
      // ficam na camada: as entidades sem valor próprio herdam ("por camada").
      this.layers.push({
        id,
        name,
        color,
        visible: colorIndex >= 0 && (flags & 1) === 0,
        locked: (flags & 4) !== 0,
        order: this.layers.length,
        ...(lineType !== null && lineType !== "solid" ? { lineType } : {}),
        ...(thickness !== null ? { lineThickness: thickness } : {})
      });
    }
  }

  // Id que a importação dá a uma camada de nome `name` (o mesmo que a origem terá quando for lida pelo importador).
  private layerIdForSourceName(name: string): string {
    return name === "0" ? "layer_0" : `layer_${name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "x"}`;
  }

  readClipObjects(records: ReadonlyArray<DxfRecord>): void {
    this.dictionaries = readDictionaries(records);
    this.spatialFilters = readSpatialFilters(records);
  }

  // Recorte da inserção: os pontos nas coordenadas da definição (documento: Y para baixo, em mm).
  clipOf(record: DxfRecord): Readonly<{ clip: Point2D[]; alternative: Point2D[] }> | null {
    if (this.spatialFilters.size === 0) {
      return null;
    }

    const filter = spatialFilterOf(record, this.dictionaries, this.spatialFilters);

    if (filter === undefined) {
      return null;
    }

    const toDocument = (points: ReadonlyArray<Point2D>) => points.map((point) => this.point(point.x, point.y));
    const clip = toDocument(clipInBlockSpace(filter));

    return clip.length >= 3 ? { clip, alternative: toDocument(clipRaw(filter)) } : null;
  }

  // Camada corrente do arquivo, se existir e aceitar desenho (visível e destravada); senão, a camada 0.
  currentLayerId(name: string | undefined): string {
    const id = name === undefined ? undefined : this.layerIds.get(decodeDxfName(name).trim());
    const layer = this.layers.find((candidate) => candidate.id === id);
    return layer !== undefined && layer.visible && !layer.locked ? layer.id : "layer_0";
  }

  currentDimStyleId(name: string | undefined): string | undefined {
    return name === undefined ? undefined : this.dimStyleByName.get(decodeDxfName(name).trim().toUpperCase());
  }

  private registerLayer(name: string): string {
    const existing = this.layerIds.get(name);

    if (existing !== undefined) {
      return existing;
    }

    let id = name === "0" ? "layer_0" : `layer_${name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "x"}`;
    const used = new Set(this.layerIds.values());
    let suffix = 2;

    while (used.has(id)) {
      id = `${id.replace(/_\d+$/, "")}_${suffix}`;
      suffix += 1;
    }

    this.layerIds.set(name, id);
    return id;
  }

  // Camada da entidade; nomes ausentes na tabela entram com a cor padrão.
  layerOf(record: DxfRecord): string {
    const name = decodeDxfName(record.str(8) ?? "0").trim() || "0";
    const known = this.layerIds.has(name);
    const id = this.registerLayer(name);

    if (!known) {
      this.layers.push({ id, name, color: "#ffffff", visible: true, locked: false, order: this.layers.length });
    }

    return id;
  }

  // Id da camada pelo nome (registrando-a, como a camada de uma entidade, se a tabela não a trouxe).
  layerIdOfName(name: string): string {
    const known = this.layerIds.has(name);
    const id = this.registerLayer(name);

    if (!known) {
      this.layers.push({ id, name, color: "#ffffff", visible: true, locked: false, order: this.layers.length });
    }

    return id;
  }

  // Camada da janela de layout. A "Defpoints" (que o AutoCAD não plota) é a das janelas sem moldura e não vira camada.
  viewportLayer(record: DxfRecord): Readonly<{ layerId: string; showFrame: boolean }> {
    const name = decodeDxfName(record.str(8) ?? "0").trim() || "0";

    if (name.toLowerCase() === "defpoints") {
      return { layerId: this.layerIdOfName("0"), showFrame: false };
    }

    return { layerId: this.layerOf(record), showFrame: true };
  }

  // Camadas congeladas na janela (grupos 331, por handle); handles desconhecidos são ignorados.
  frozenLayerIds(record: DxfRecord): string[] {
    const ids = recordStrings(record, 331)
      .map((handle) => this.layerNameByHandle.get(handle.toUpperCase()))
      .filter((name): name is string => name !== undefined)
      .map((name) => this.layerIdOfName(name));
    return [...new Set(ids)];
  }

  viewportId(record: DxfRecord): string {
    return this.nextId("viewport", record);
  }

  ensureDefaultLayer(): void {
    if (!this.layers.some((layer) => layer.id === "layer_0")) {
      this.registerLayer("0");
      this.layers.unshift({ id: "layer_0", name: "0", color: "#ffffff", visible: true, locked: false, order: 0 });
    }

    this.layers.forEach((layer, index) => {
      if (layer.order !== index) {
        this.layers[index] = { ...layer, order: index };
      }
    });
  }

  // ---- utilitários de geometria (DXF: Y para cima, em unidades do arquivo) ----

  private point(x: number, y: number, flip = false): Point2D {
    const worldY = -y * this.scale;
    return { x: (flip ? -x : x) * this.scale, y: worldY === 0 ? 0 : worldY };
  }

  private length(value: number): number {
    return value * this.scale;
  }

  private nextId(prefix: string, record: DxfRecord): string {
    this.counter += 1;
    const handle = record.str(5)?.trim();
    return `dxf_${prefix}_${handle !== undefined && handle !== "" ? handle : this.counter}_${this.counter}`;
  }

  private base(record: DxfRecord, prefix: string): Readonly<{ id: string; layerId: string; color?: string; lineThickness?: number; lineType?: LineType }> {
    const layerId = this.layerOf(record);
    const trueColor = record.str(420) !== undefined ? trueColorToHex(record.num(420, -1)) : null;
    const index = record.num(62, 256);
    const color = trueColor ?? (index > 0 && index < 256 ? aciToHex(index) : null);
    // Só o valor próprio vai para a entidade (e apenas se diferir do da camada); o resto é herdado da camada.
    const ownLineType = mapLineType(record.str(6));
    const lineType = ownLineType !== null && ownLineType !== (this.layerLineTypes.get(layerId) ?? "solid") ? ownLineType : null;
    // 370: -1 = da camada, -2 = do bloco, -3 = padrão (0,25 mm); só o valor próprio vale, e só se diferir do da camada.
    const ownWeight = record.num(370, -1);
    const layerThickness = this.layerThickness.get(layerId) ?? 1;
    const ownThickness = ownWeight >= 0 ? lineweightToThickness(ownWeight) ?? 1 : ownWeight === -3 ? 1 : null;
    const thickness = ownThickness !== null && ownThickness !== layerThickness ? ownThickness : null;

    return {
      id: this.nextId(prefix, record),
      layerId,
      ...(thickness !== null ? { lineThickness: thickness } : {}),
      ...(color !== null ? { color } : {}),
      ...(lineType !== null ? { lineType } : {})
    };
  }

  // Arco anti-horário (ângulos DXF em radianos, Y para cima) → arco do documento (Y para baixo).
  private arc(record: DxfRecord, center: Point2D, radius: number, startRad: number, endRad: number, flip: boolean): CadEntity | null {
    if (!(radius > EPSILON)) {
      return null;
    }

    // O espelhamento do OCS (0,0,−1) reflete os ângulos em torno do eixo Y e inverte o sentido.
    const from = flip ? Math.PI - endRad : startRad;
    const to = flip ? Math.PI - startRad : endRad;

    return {
      ...this.base(record, "arc"),
      type: "arc",
      center: this.point(center.x, center.y, flip),
      radius: this.length(radius),
      startAngle: -to,
      endAngle: -from,
      clockwise: true
    };
  }

  // ---- entidades ----

  convert(record: DxfRecord, children: ReadonlyArray<DxfRecord> = [], paper = false): CadEntity[] {
    if (!paper && record.num(67, 0) === 1) {
      this.skip("objetos das folhas (espaço papel)");
      return [];
    }

    if (record.num(60, 0) === 1) {
      this.skip("objetos invisíveis");
      return [];
    }

    const flip = record.num(230, 1) < 0;

    switch (record.type) {
      case "LINE":
        return this.line(record);
      case "LWPOLYLINE":
        return this.lwpolyline(record, flip);
      case "POLYLINE":
        return this.polyline(record, children, flip);
      case "CIRCLE":
        return this.circle(record, flip);
      case "ARC":
        return this.arcEntity(record, flip);
      case "ELLIPSE":
        return this.ellipse(record);
      case "SPLINE":
        return this.spline(record);
      case "TEXT":
        return this.text(record, flip);
      case "MTEXT":
        return this.mtext(record, flip);
      case "INSERT":
        return this.insert(record, flip, children);
      case "ATTDEF":
        return this.attributeDefinition(record, flip);
      case "DIMENSION":
        return this.dimension(record);
      case "SOLID":
      case "TRACE":
        return this.solid(record);
      case "LEADER":
        return this.leader(record);
      case "HATCH":
        return this.hatch(record);
      case "POINT":
        return this.surveyPoint(record);
      case "MLINE":
        return this.mline(record);
      case "MULTILEADER":
        return this.multileader(record);
      case "ACAD_TABLE":
        return this.acadTable(record, children);
      case "IMAGE":
        return this.image(record);
      case "ACAD_PROXY_ENTITY":
        return this.proxy(record);
      default:
        this.skip(record.type);
        return [];
    }
  }

  // Estilos de multilinha (seção OBJECTS), pelo handle e pelo nome.
  readMlineStyles(records: ReadonlyArray<DxfRecord>): void {
    for (const record of records) {
      const parsed = record.type === "MLINESTYLE" ? readMlineStyle(record.codes, record.values) : null;

      if (parsed !== null) {
        if (parsed.handle !== "") this.mlineStyles.set(parsed.handle, parsed.style);
        if (parsed.name !== "") this.mlineStyles.set(parsed.name.toUpperCase(), parsed.style);
      }
    }
  }

  // Arquivos de imagem (objetos IMAGEDEF da seção OBJECTS), pelo handle; só os usados entram no documento.
  private readonly imageFiles = new Map<string, RawImageDefinition>();
  private readonly imageIdByPath = new Map<string, string>();
  readonly images: CadImageDefinition[] = [];

  // IMAGEFRAME (objeto RASTERVARIABLES, grupo 70): 0 = os quadros das imagens ficam ocultos.
  private imageFrameVisible = true;

  readImageDefinitions(records: ReadonlyArray<DxfRecord>): void {
    for (const record of records) {
      if (record.type === "RASTERVARIABLES") {
        this.imageFrameVisible = record.num(70, 1) !== 0;
      }

      const parsed = record.type === "IMAGEDEF" ? readImageDefinition(record.codes, record.values) : null;

      if (parsed !== null) {
        this.imageFiles.set(parsed.handle, parsed);
      }
    }
  }

  private image(record: DxfRecord): CadEntity[] {
    const raw = readImage(record.codes, record.values);

    if (raw === null) {
      this.skip("IMAGE (sem tamanho)");
      return [];
    }

    const file = this.imageFiles.get(raw.definitionHandle);

    if (file === undefined) {
      this.skip("IMAGE (sem o arquivo de imagem)");
      return [];
    }

    const key = file.path.toLowerCase();
    let imageId = this.imageIdByPath.get(key);

    if (imageId === undefined) {
      imageId = `dxf_img_${this.images.length + 1}`;
      this.imageIdByPath.set(key, imageId);
      this.images.push({
        id: imageId,
        name: imageFileName(file.path),
        path: file.path,
        ...(file.width !== null && file.height !== null ? { width: file.width, height: file.height } : {})
      });
    }

    const entity = imageFromDxf(
      raw,
      this.base(record, "image"),
      imageId,
      (x, y) => this.point(x, y),
      (x, y) => {
        const vector = this.point(x, y);
        return { x: vector.x, y: vector.y };
      }
    );

    if (entity === null) {
      this.skip("IMAGE (quadro inválido)");
      return [];
    }

    return [this.imageFrameVisible ? entity : { ...entity, showFrame: false }];
  }

  private mline(record: DxfRecord): CadEntity[] {
    const data = parseMline(record.codes, record.values);

    if (data === null) {
      this.skip("MLINE (sem vértices)");
      return [];
    }

    const style = this.mlineStyles.get(data.styleHandle) ?? this.mlineStyles.get(data.styleName.toUpperCase());
    const geometry = buildMline(data, style);
    const base = this.base(record, "mline");
    let part = 0;
    const lookOf = (element: MlineElementStyle | undefined) => {
      const { id, lineType: ownLineType, color: ownColor, ...rest } = base;
      const color = element?.trueColor !== undefined ? trueColorToHex(element.trueColor) : element !== undefined && element.colorIndex > 0 && element.colorIndex < 256 ? aciToHex(element.colorIndex) : null;
      const named = mapLineType(element?.lineType);
      const lineType = named === null ? ownLineType : named !== (this.layerLineTypes.get(base.layerId) ?? "solid") ? named : undefined;
      part += 1;

      return {
        ...rest,
        id: `${id}_${part}`,
        ...(color !== null ? { color } : ownColor !== undefined ? { color: ownColor } : {}),
        ...(lineType !== undefined ? { lineType } : {})
      };
    };
    const entities: CadEntity[] = [];

    if (style !== undefined && geometry.fill.length > 0) {
      const fill: MlineElementStyle = { colorIndex: style.fillColorIndex, lineType: "BYLAYER", ...(style.fillTrueColor !== undefined ? { trueColor: style.fillTrueColor } : {}) };
      // O Y invertido espelha o sentido do arco: o bulge troca de sinal.
      const loops: HatchLoop[] = geometry.fill.map((loop) => ({
        points: loop.points.map((point) => this.point(point.x, point.y)),
        ...(loop.bulges !== undefined ? { bulges: loop.bulges.map((bulge) => (bulge === 0 ? 0 : -bulge)) } : {})
      }));
      entities.push({ ...lookOf(fill), type: "hatch", loops, fill: "solid" });
    }

    for (const path of geometry.paths) {
      const points = dedupe(path.points.map((point) => this.point(point.x, point.y)));
      const look = lookOf(style?.elements[path.element]);

      if (points.length === 2) {
        entities.push({ ...look, type: "line", start: points[0]!, end: points[1]! });
      } else if (points.length > 2) {
        entities.push({ ...look, type: "polyline", points, closed: path.closed });
      }
    }

    for (const arc of geometry.arcs) {
      const entity = this.arc(record, arc.center, arc.radius, arc.startRad, arc.endRad, false);

      if (entity !== null) {
        const { color: _color, lineType: _lineType, ...shape } = entity;
        entities.push({ ...shape, ...lookOf(style?.elements[arc.element]) });
      }
    }

    return entities;
  }

  private line(record: DxfRecord): CadEntity[] {
    return [{
      ...this.base(record, "line"),
      type: "line",
      start: this.point(record.num(10, 0), record.num(20, 0)),
      end: this.point(record.num(11, 0), record.num(21, 0))
    }];
  }

  /**
   * Objeto de outro programa (parede, porta ou janela do AutoCAD Architecture, por exemplo): entra pelo desenho pronto
   * que o arquivo traz junto, como linhas, arcos, textos e preenchimentos comuns.
   */
  private proxy(record: DxfRecord): CadEntity[] {
    const data = readProxyGraphicData(record.codes, record.values);
    const graphic = data === null ? null : decodeProxyGraphic(data, this.atLeast2010);

    if (graphic === null || graphic.primitives.length === 0) {
      this.skip("ACAD_PROXY_ENTITY (sem desenho no arquivo)");
      return [];
    }

    if (graphic.unsupported > 0) {
      this.warn("Algumas partes de objetos proxy não puderam ser lidas.");
    }

    this.warn("Objetos de outros programas (objetos proxy, como paredes e portas do AutoCAD Architecture) entraram como linhas e arcos.");

    return graphic.primitives.flatMap((primitive) => this.proxyPrimitive(record, primitive));
  }

  // Cada traço vira um registro comum do DXF (camada e cor do traço) e segue pelo caminho das demais entidades.
  private proxyPrimitive(owner: DxfRecord, primitive: ProxyPrimitive): CadEntity[] {
    const listed = primitive.layer === null ? undefined : this.layerTable[primitive.layer];
    const layer = listed === undefined || listed === "0" ? owner.str(8) ?? "0" : listed;
    const codes = [5, 8];
    const values = [owner.str(5) ?? "", layer];
    const addColor = (code: number, value: string | undefined) => {
      if (value !== undefined) {
        codes.push(code);
        values.push(value);
      }
    };

    if (typeof primitive.color === "string") {
      addColor(420, String(Number.parseInt(primitive.color.slice(1), 16)));
    } else if (primitive.color === 0) {
      addColor(62, owner.str(62));
      addColor(420, owner.str(420));
    } else if (primitive.color < 256) {
      addColor(62, String(primitive.color));
    }

    const make = (type: string, groups: ReadonlyArray<readonly [number, number | string]> = []) =>
      new DxfRecord(type, [...codes, ...groups.map(([code]) => code)], [...values, ...groups.map(([, value]) => String(value))]);
    const degrees = (radians: number) => (radians * 180) / Math.PI;

    switch (primitive.kind) {
      case "circle":
        return this.circle(make("CIRCLE", [[10, primitive.center.x], [20, primitive.center.y], [40, primitive.radius]]), false);
      case "arc": {
        const entity = this.arc(make("ARC"), primitive.center, primitive.radius, primitive.start, primitive.start + primitive.sweep, false);
        return entity === null ? [] : [entity];
      }
      case "text":
        return this.text(make("TEXT", [
          [10, primitive.position.x],
          [20, primitive.position.y],
          [40, primitive.height],
          [50, degrees(primitive.rotation)],
          [41, primitive.widthFactor],
          [51, primitive.oblique],
          [1, primitive.content]
        ]), false);
      case "path": {
        const vertices = primitive.points.map((point, index) => ({ x: point.x, y: point.y, bulge: primitive.bulges?.[index] ?? 0 }));

        if (primitive.filled && vertices.length >= 3) {
          const loops = this.hatchLoops({ kind: "polyline", vertices, closed: true });
          return loops.length === 0 ? [] : [{ ...this.base(make("HATCH"), "hatch"), type: "hatch", loops, fill: "solid" }];
        }

        const [first, second] = primitive.points;

        if (vertices.length === 2 && primitive.bulges === undefined) {
          return this.line(make("LINE", [[10, first!.x], [20, first!.y], [11, second!.x], [21, second!.y]]));
        }

        return this.polylineEntities(make("LWPOLYLINE"), vertices, primitive.closed, false);
      }
    }
  }

  // POINT: vira um ponto topográfico; a cota Z (grupo 30), quando não nula, entra em metros.
  private surveyPoint(record: DxfRecord): CadEntity[] {
    const elevation = this.elevationMeters(record.num(30, 0));

    return [{
      ...this.base(record, "point"),
      type: "point",
      position: this.point(record.num(10, 0), record.num(20, 0)),
      ...(elevation !== null ? { elevation } : {})
    }];
  }

  // Z em unidades do DXF → metros (null quando zero: desenho plano, sem cota).
  private elevationMeters(z: number): number | null {
    return Number.isFinite(z) && Math.abs(z) > 1e-12 ? (z * this.scale) / 1000 : null;
  }

  private circle(record: DxfRecord, flip: boolean): CadEntity[] {
    const radius = record.num(40, 0);

    return radius > EPSILON
      ? [{ ...this.base(record, "circle"), type: "circle", center: this.point(record.num(10, 0), record.num(20, 0), flip), radius: this.length(radius) }]
      : [];
  }

  private arcEntity(record: DxfRecord, flip: boolean): CadEntity[] {
    const start = (record.num(50, 0) * Math.PI) / 180;
    let end = (record.num(51, 360) * Math.PI) / 180;

    // Início = fim (módulo 2π) seria um arco de varredura nula; o DXF o trata como circunferência.
    if (Math.abs(((end - start) % TWO_PI)) < EPSILON) {
      end = start + TWO_PI;
    }

    const entity = this.arc(record, { x: record.num(10, 0), y: record.num(20, 0) }, record.num(40, 0), start, end, flip);
    return entity === null ? [] : [entity];
  }

  private ellipse(record: DxfRecord): CadEntity[] {
    const majorX = record.num(11, 0);
    const majorY = record.num(21, 0);
    const radiusX = Math.hypot(majorX, majorY);
    const ratio = record.num(40, 1);

    if (!(radiusX > EPSILON) || !(ratio > EPSILON) || ratio > 1 + 1e-9) {
      return [];
    }

    const start = record.num(41, 0);
    const end = record.num(42, TWO_PI);
    const full = Math.abs(((end - start) % TWO_PI)) < 1e-9 || Math.abs(end - start - TWO_PI) < 1e-9;
    const rotation = Math.atan2(-majorY, majorX);

    return [{
      ...this.base(record, "ellipse"),
      type: "ellipse",
      center: this.point(record.num(10, 0), record.num(20, 0)),
      radiusX: this.length(radiusX),
      radiusY: this.length(radiusX * Math.min(1, ratio)),
      rotation: Math.abs(rotation) < 1e-12 ? 0 : rotation,
      // Os parâmetros do DXF crescem no sentido anti-horário (Y para cima): no documento invertem de sinal.
      ...(full ? {} : { startAngle: -end, endAngle: -start })
    }];
  }

  private lwpolyline(record: DxfRecord, flip: boolean): CadEntity[] {
    const vertices: DxfVertex[] = [];

    for (let index = 0; index < record.codes.length; index += 1) {
      const code = record.codes[index]!;
      const value = Number(record.values[index]!.trim());

      if (code === 10) {
        vertices.push({ x: value, y: 0, bulge: 0 });
      } else if (code === 20 && vertices.length > 0) {
        vertices[vertices.length - 1]!.y = value;
      } else if (code === 42 && vertices.length > 0) {
        vertices[vertices.length - 1]!.bulge = Number.isFinite(value) ? value : 0;
      }
    }

    return this.polylineEntities(record, vertices, (record.num(70, 0) & 1) !== 0, flip);
  }

  private polyline(record: DxfRecord, children: ReadonlyArray<DxfRecord>, flip: boolean): CadEntity[] {
    const flags = record.num(70, 0);

    // Malhas (16: polygon mesh, 64: polyface) e polylines 3D (8) não têm representação 2D simples.
    if ((flags & 16) !== 0 || (flags & 64) !== 0) {
      this.skip("POLYLINE (malha)");
      return [];
    }

    if ((flags & 4) !== 0) {
      this.warn("POLYLINE com ajuste de curva importada pelos vértices (a curva ajustada não é recalculada).");
    }

    const vertices: DxfVertex[] = children
      .filter((child) => child.type === "VERTEX" && (child.num(70, 0) & 16) === 0)
      .map((child) => ({ x: child.num(10, 0), y: child.num(20, 0), bulge: child.num(42, 0) }));

    return this.polylineEntities(record, vertices, (flags & 1) !== 0, flip);
  }

  /**
   * Vértices (com bulge) → entidades: trechos retos viram polylines e segmentos com bulge viram arcos exatos
   * (a polyline do CAD-WEB ainda não tem arcos). Sem bulge, uma única polyline.
   */
  private polylineEntities(record: DxfRecord, vertices: ReadonlyArray<DxfVertex>, closed: boolean, flip: boolean): CadEntity[] {
    if (vertices.length < 2) {
      return [];
    }

    // Elevação da polilinha (38 na LWPOLYLINE, 30 no cabeçalho da POLYLINE): curva de nível.
    const elevation = this.elevationMeters(record.num(record.type === "LWPOLYLINE" ? 38 : 30, 0));
    const withElevation = elevation !== null ? { elevation } : {};

    if (vertices.every((vertex) => Math.abs(vertex.bulge) < EPSILON)) {
      return [{
        ...this.base(record, "polyline"),
        type: "polyline",
        points: vertices.map((vertex) => this.point(vertex.x, vertex.y, flip)),
        closed: closed && vertices.length >= 3,
        ...withElevation
      }];
    }

    const entities: CadEntity[] = [];
    let run: Point2D[] = [];
    const flush = () => {
      if (run.length >= 2) {
        entities.push({ ...this.base(record, "polyline"), type: "polyline", points: run, closed: false, ...withElevation });
      }

      run = [];
    };
    const segmentCount = closed ? vertices.length : vertices.length - 1;

    for (let index = 0; index < segmentCount; index += 1) {
      const from = vertices[index]!;
      const to = vertices[(index + 1) % vertices.length]!;
      const fromPoint = this.point(from.x, from.y, flip);

      if (run.length === 0) {
        run.push(fromPoint);
      }

      if (Math.abs(from.bulge) < EPSILON) {
        run.push(this.point(to.x, to.y, flip));
        continue;
      }

      flush();
      const chord = Math.hypot(to.x - from.x, to.y - from.y);

      if (chord < EPSILON) {
        continue;
      }

      const included = 4 * Math.atan(from.bulge);
      const radius = chord / (2 * Math.sin(Math.abs(included) / 2));
      const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
      const offset = chord / 2 / Math.tan(included / 2);
      const center = { x: mid.x - ((to.y - from.y) / chord) * offset, y: mid.y + ((to.x - from.x) / chord) * offset };
      const angleFrom = Math.atan2(from.y - center.y, from.x - center.x);
      const angleTo = Math.atan2(to.y - center.y, to.x - center.x);
      // Bulge positivo percorre o arco no sentido anti-horário (de from para to); negativo, no horário.
      const arc = from.bulge > 0 ? this.arc(record, center, radius, angleFrom, angleTo, flip) : this.arc(record, center, radius, angleTo, angleFrom, flip);

      if (arc !== null) {
        entities.push(arc);
      }

      run = [this.point(to.x, to.y, flip)];
    }

    flush();
    return entities;
  }

  private spline(record: DxfRecord): CadEntity[] {
    const degree = Math.round(record.num(71, 3));
    const flags = record.num(70, 0);
    const closed = (flags & 1) !== 0 || (flags & 2) !== 0;
    const control = pairPoints(record.all(10), record.all(20));
    const fit = pairPoints(record.all(11), record.all(21));
    const weights = record.all(41);
    const curve: NurbsCurve = {
      degree,
      knots: record.all(40),
      controlPoints: control,
      weights: weights.length === control.length ? weights : control.map(() => 1)
    };
    const base = this.base(record, "spline");

    if (control.length > 0 && isValidNurbs(curve)) {
      // Grau 1 é uma polyline.
      if (degree === 1) {
        return [{ ...base, type: "polyline", points: control.map((point) => this.point(point.x, point.y)), closed: closed && control.length >= 3 }];
      }

      let samples = sampleNurbs(curve).map((point) => this.point(point.x, point.y));
      samples = dedupe(samples);

      if (closed && samples.length > 2 && distance(samples[0]!, samples[samples.length - 1]!) < 1e-9 * Math.max(1, this.scale)) {
        samples = samples.slice(0, -1);
      }

      if (samples.length >= (closed ? 3 : 2)) {
        return [{ ...base, type: "spline", closed, controlPoints: fitPointsToBezierChain(samples, closed) }];
      }
    }

    if (fit.length >= (closed ? 3 : 2)) {
      const fitPoints = dedupe(fit.map((point) => this.point(point.x, point.y)));

      if (fitPoints.length >= (closed ? 3 : 2)) {
        return [{ ...base, type: "spline", closed, fitPoints, controlPoints: fitPointsToBezierChain(fitPoints, closed) }];
      }
    }

    // Último recurso: polyline pelos pontos de controle.
    if (control.length >= 2) {
      this.warn("SPLINE com nós inválidos: importada como polilinha pelos pontos de controle.");
      return [{ ...base, type: "polyline", points: control.map((point) => this.point(point.x, point.y)), closed: false }];
    }

    this.skip("SPLINE (inválida)");
    return [];
  }

  private text(record: DxfRecord, flip: boolean): CadEntity[] {
    const content = decodeDxfText(record.str(1) ?? "");

    if (content.trim() === "" || !(record.num(40, 0) > EPSILON)) {
      return [];
    }

    return [{ ...this.base(record, "text"), type: "text", content, ...this.textPlacement(record, flip, 73), ...this.textLook(record) }];
  }

  // Posição, altura, rotação e alinhamentos de TEXT (vertical no grupo 73) e de ATTDEF/ATTRIB (grupo 74).
  private textPlacement(record: DxfRecord, flip: boolean, verticalCode: 73 | 74): Pick<TextEntity, "position" | "height" | "rotation" | "horizontalAlign" | "verticalAlign"> {
    const height = record.num(40, 0);
    const horizontal = record.num(72, 0);
    const vertical = record.num(verticalCode, 0);
    // Com alinhamento diferente do padrão, o ponto de inserção é o segundo (11,21); 3 (aligned) e 5 (fit) ficam à esquerda.
    const useAlignmentPoint = (horizontal !== 0 || vertical !== 0) && horizontal !== 3 && horizontal !== 5 && record.str(11) !== undefined;
    const anchor = useAlignmentPoint ? { x: record.num(11, 0), y: record.num(21, 0) } : { x: record.num(10, 0), y: record.num(20, 0) };
    const rotation = visualDegreesToWorldRadians(flip ? 180 - record.num(50, 0) : record.num(50, 0));

    return {
      position: this.point(anchor.x, anchor.y, flip),
      // A altura do arquivo é a das maiúsculas: o corpo da fonte é maior.
      height: this.length(height / DXF_TEXT_CAP_RATIO),
      ...(rotation !== 0 ? { rotation } : {}),
      horizontalAlign: horizontal === 1 || horizontal === 4 ? "center" : horizontal === 2 ? "right" : "left",
      verticalAlign: horizontal === 4 ? "middle" : vertical === 1 ? "bottom" : vertical === 2 ? "middle" : vertical === 3 ? "top" : "baseline"
    };
  }

  // ATTDEF: o texto exibido é o identificador; valor padrão (1), pergunta (3) e modos (70).
  private attributeDefinition(record: DxfRecord, flip: boolean): CadEntity[] {
    const tag = normalizeAttributeTag(decodeDxfText(record.str(2) ?? ""));

    if (tag === "" || !(record.num(40, 0) > EPSILON)) {
      this.skip("ATTDEF (sem identificador ou altura)");
      return [];
    }

    const flags = record.num(70, 0);
    const prompt = decodeDxfText(record.str(3) ?? "");

    return [{
      ...this.base(record, "attdef"),
      type: "text",
      content: tag,
      ...this.textPlacement(record, flip, 74),
      ...this.textLook(record),
      attribute: {
        tag,
        defaultValue: decodeDxfText(record.str(1) ?? ""),
        ...(prompt !== "" ? { prompt } : {}),
        ...((flags & 1) !== 0 ? { invisible: true } : {}),
        ...((flags & 2) !== 0 ? { constant: true } : {}),
        ...((flags & 4) !== 0 ? { verify: true } : {}),
        ...((flags & 8) !== 0 ? { preset: true } : {})
      }
    }];
  }

  private attribute(record: DxfRecord): ImportedAttribute | null {
    const tag = normalizeAttributeTag(decodeDxfText(record.str(2) ?? ""));

    if (tag === "" || !(record.num(40, 0) > EPSILON)) {
      return null;
    }

    const flip = record.num(230, 1) < 0;
    const { id, layerId, color } = this.base(record, "attrib");

    return {
      tag,
      flags: record.num(70, 0),
      text: { id, layerId, ...(color !== undefined ? { color } : {}), type: "text", content: decodeDxfText(record.str(1) ?? ""), ...this.textPlacement(record, flip, 74), ...this.textLook(record) }
    };
  }

  private mtext(record: DxfRecord, flip: boolean): CadEntity[] {
    // O conteúdo vem em pedaços de 250 caracteres (grupo 3) seguidos do último (grupo 1).
    let raw = "";

    for (let index = 0; index < record.codes.length; index += 1) {
      if (record.codes[index] === 3) {
        raw += record.values[index]!;
      }
    }

    raw += record.str(1) ?? "";
    const parsed = parseMtext(raw, { keepHardSpaces: true });
    const content = parsed.content.replace(/\n+$/g, "");

    if (parsed.mixed && content.trim() !== "") {
      this.warn("MTEXT com formatação misturada fica só com a predominante (o texto tem um estilo único).");
    }

    const height = record.num(40, 0);

    if (content.trim() === "" || !(height > EPSILON)) {
      return [];
    }

    const attachment = Math.round(record.num(71, 1));
    const column = (attachment - 1) % 3;
    const row = Math.floor((attachment - 1) / 3);
    // Direção explícita (11,21) tem prioridade sobre o ângulo (50).
    const degrees = record.str(11) !== undefined ? (Math.atan2(record.num(21, 0), record.num(11, 1)) * 180) / Math.PI : record.num(50, 0);
    const rotation = visualDegreesToWorldRadians(flip ? 180 - degrees : degrees);

    const look = this.textLook(record, parsed.format);
    const wrapped = wrapMtext(content, record.num(41, 0), height, look).replace(/\u00a0/g, " ");
    // Espaçamento entre linhas do AutoCAD (fator do grupo 44), convertido para múltiplos do corpo da fonte.
    const factor = record.num(44, 1);
    const lineSpacing = (factor > 0 ? factor : 1) * DXF_MTEXT_LINE_RATIO * DXF_TEXT_CAP_RATIO;

    return [{
      ...this.base(record, "mtext"),
      type: "text",
      position: this.point(record.num(10, 0), record.num(20, 0), flip),
      content: wrapped,
      height: this.length(height / DXF_TEXT_CAP_RATIO),
      ...(wrapped.includes("\n") ? { lineSpacing } : {}),
      ...(rotation !== 0 ? { rotation } : {}),
      horizontalAlign: column === 1 ? "center" : column === 2 ? "right" : "left",
      verticalAlign: row === 0 ? "top" : row === 1 ? "middle" : "bottom",
      ...look
    }];
  }

  /**
   * MULTILEADER (chamada múltipla): linhas de chamada com seta, apoio e conteúdo de texto ou de bloco. As medidas do
   * contexto já vêm multiplicadas pela escala. A ponta é o primeiro vértice de cada linha; a junção, o último ponto da
   * chamada; o ponto de ligação do conteúdo fica na junção mais o apoio. Texto com formatação mista fica só com a
   * predominante, como no MTEXT, e os valores dos atributos do bloco não são lidos.
   */
  private multileader(record: DxfRecord): CadEntity[] {
    const data = readMleader(record.codes, record.values);

    if (data === null) {
      this.skip("MULTILEADER (sem dados)");
      return [];
    }

    const doglegAllowed = data.hasDogleg && data.leaderType !== 2;
    const roots = data.leaders.flatMap((leader) => {
      const lines = leader.lines
        .map((line) => line.vertices.map((vertex) => this.point(vertex.x, vertex.y)))
        .filter((line) => line.length > 0);

      if (lines.length === 0) {
        return [];
      }

      const length = this.length(leader.doglegLength);
      const magnitude = Math.hypot(leader.doglegVector.x, leader.doglegVector.y);
      const dogleg = doglegAllowed && length > EPSILON && magnitude > EPSILON
        ? { x: (leader.doglegVector.x / magnitude) * length, y: -(leader.doglegVector.y / magnitude) * length + 0 }
        : undefined;

      return [{ joint: this.point(leader.lastPoint.x, leader.lastPoint.y), lines, ...(dogleg !== undefined ? { dogleg } : {}) }];
    });

    if (roots.length === 0) {
      this.skip("MULTILEADER (sem linhas)");
      return [];
    }

    let content: MultiLeaderContent = { kind: "none" };

    if (data.text !== null) {
      const text = data.text;
      const codes: number[] = [1, 10, 20, 40, 41, 71, 44];
      const values: string[] = [text.content, String(text.location.x), String(text.location.y), String(data.charHeight), String(text.width), String(text.alignment), String(text.lineSpacingFactor)];

      if (text.direction !== null && (text.direction.x !== 0 || text.direction.y !== 0)) {
        codes.push(11, 21);
        values.push(String(text.direction.x), String(text.direction.y));
      } else {
        codes.push(50);
        values.push(String((text.rotation * 180) / Math.PI));
      }

      const [converted] = this.mtext(new DxfRecord("MTEXT", codes, values), false);

      if (converted !== undefined && converted.type === "text") {
        const color = decodeMleaderColor(data.textColor);
        const textColor = color === null ? undefined : color.kind === "aci" ? aciToHex(color.index) : `#${color.rgb.toString(16).padStart(6, "0")}`;

        content = {
          kind: "text",
          text: converted.content,
          position: converted.position,
          height: converted.height,
          ...(converted.rotation !== undefined ? { rotation: converted.rotation } : {}),
          align: converted.horizontalAlign ?? "left",
          ...(converted.lineSpacing !== undefined ? { lineSpacing: converted.lineSpacing } : {}),
          ...(data.hasFrame ? { frame: "rectangle" as const } : {}),
          ...(converted.bold === true ? { bold: true } : {}),
          ...(textColor !== undefined && textColor !== null ? { color: textColor } : {})
        };
      }
    } else if (data.block !== null) {
      const name = this.blockRecordNames.get(data.block.recordHandle);

      if (name === undefined) {
        this.warn("Chamada com bloco no conteúdo: o bloco do arquivo não foi encontrado e a chamada ficou sem conteúdo.");
      } else {
        const scale = (Math.abs(data.block.scaleX) + Math.abs(data.block.scaleY)) / 2;

        content = {
          kind: "block",
          name,
          position: this.point(data.block.position.x, data.block.position.y),
          scale: scale > EPSILON ? scale : 1,
          ...(data.block.rotation !== 0 ? { rotation: -data.block.rotation } : {})
        };
      }
    }

    const arrowName = data.arrowHandle === undefined ? "" : (this.blockRecordNames.get(data.arrowHandle) ?? "").toUpperCase();
    const arrowType: DimensionArrowType = arrowName === "" ? "arrow" : arrowName === "_NONE" ? "none" : arrowName.startsWith("_DOT") ? "dot" : arrowName.startsWith("_OPEN") ? "open" : arrowName === "_ARCHTICK" || arrowName === "_OBLIQUE" ? "tick" : "arrow";
    const lineColor = decodeMleaderColor(data.lineColor);
    const base = this.base(record, "mleader");
    const color = base.color ?? (lineColor === null ? undefined : lineColor.kind === "aci" ? aciToHex(lineColor.index) ?? undefined : `#${lineColor.rgb.toString(16).padStart(6, "0")}`);
    const clamp = (value: number): MultiLeaderAttachment => (Number.isInteger(value) && value >= 0 && value <= 8 ? value : 1) as MultiLeaderAttachment;

    return [{
      ...base,
      ...(color !== undefined ? { color } : {}),
      type: "annotation",
      kind: "multileader",
      roots,
      content,
      leaderType: data.leaderType === 0 ? "none" : data.leaderType === 2 ? "spline" : "straight",
      arrowType,
      arrowSize: data.arrowSize > EPSILON ? this.length(data.arrowSize) : this.length(data.charHeight) || 2.5,
      gap: this.length(data.landingGap),
      leftAttachment: clamp(data.leftAttachment),
      rightAttachment: clamp(data.rightAttachment)
    }];
  }

  /**
   * ACAD_TABLE (tabela do AutoCAD): vira a tabela editável com as larguras, as alturas, os textos, o alinhamento e as
   * mesclagens das células. A formatação (fontes, bordas e cores de estilo) é simplificada; quando os dados da tabela
   * não fecham, a tabela segue como bloco anônimo (*T) com o desenho do arquivo.
   */
  private acadTable(record: DxfRecord, children: ReadonlyArray<DxfRecord>): CadEntity[] {
    const data = readAcadTable(record.codes, record.values);
    const fallback = (): CadEntity[] => {
      this.warn("Tabela do AutoCAD com dados que não foram reconhecidos: ficou como bloco (desenho do arquivo), sem edição de células.");

      return this.insert(record, false, children);
    };

    if (data === null) return fallback();

    const merges: Array<{ row: number; col: number; rowSpan: number; colSpan: number }> = [];

    data.cells.forEach((cell, order) => {
      const row = Math.floor(order / data.columns);
      const col = order % data.columns;

      if (cell.merged && (cell.rowSpan > 1 || cell.colSpan > 1)) {
        merges.push({ row, col, rowSpan: Math.min(cell.rowSpan, data.rows - row), colSpan: Math.min(cell.colSpan, data.columns - col) });
      }
    });

    const heights = data.cells.map((cell) => cell.textHeight).filter((value): value is number => value !== null);
    const nominal = heights.length > 0 ? Math.min(...heights) : Math.min(...data.rowHeights) / 2.4;
    const textHeight = Math.max(this.length(nominal / DXF_TEXT_CAP_RATIO), EPSILON);
    const base = defaultGridTableStyles(textHeight);
    const aligns = TABLE_ALIGNS;
    const cells = Array.from({ length: data.rows }, (_row, r) =>
      Array.from({ length: data.columns }, (_column, c) => {
        const source = data.cells[r * data.columns + c]!;
        const parsed = source.text === "" ? "" : parseMtext(source.text).content.replace(/\n+$/g, "");
        const ownHeight = source.textHeight === null ? undefined : this.length(source.textHeight / DXF_TEXT_CAP_RATIO);
        const align = source.align === null ? undefined : aligns[source.align - 1];

        return {
          text: parsed,
          ...(align !== undefined && align !== base.data.align ? { align } : {}),
          ...(ownHeight !== undefined && Math.abs(ownHeight - textHeight) > 1e-6 * textHeight ? { textHeight: ownHeight } : {})
        };
      })
    );
    const degrees = (Math.atan2(data.direction.y, data.direction.x) * 180) / Math.PI;
    const rotation = visualDegreesToWorldRadians(degrees);
    const entity = {
      ...this.base(record, "table"),
      type: "annotation" as const,
      kind: "gridTable" as const,
      position: this.point(record.num(10, 0), record.num(20, 0)),
      ...(Math.abs(rotation) > 1e-12 ? { rotation } : {}),
      columnWidths: data.columnWidths.map((width) => this.length(width)),
      rowHeights: data.rowHeights.map((height) => this.length(height)),
      cells,
      merges,
      marginX: base.marginX,
      marginY: base.marginY,
      titleRow: false,
      headerRow: false,
      title: base.title,
      header: base.header,
      data: base.data,
      outerBorder: true,
      innerBorder: true
    };

    return [entity];
  }

  /**
   * A entidade guardada nos dados estendidos da inserção, levada à posição, ao giro e à escala que a inserção tem
   * agora (o bloco foi gravado com a inserção no ponto de âncora, sem giro nem escala). null quando a escala não é
   * uniforme: a inserção segue como bloco, com o desenho gravado.
   */
  private restoreEmbedded(record: DxfRecord, embedded: EmbeddedAnnotation, linear: Readonly<{ rotation: number; scaleX: number; scaleY: number }>): CadEntity | null {
    const anchor = annotationAnchors(embedded.entity)[0];

    if (anchor === undefined || Math.abs(Math.abs(linear.scaleX) - Math.abs(linear.scaleY)) > 1e-6 * Math.max(1, Math.abs(linear.scaleX))) {
      return null;
    }

    // O bloco gravado tinha o desenho em unidades do arquivo (mm / divisor); a leitura as devolve a mm pela escala atual.
    const ratio = this.scale / embedded.unitDivisor;
    const position = this.point(record.num(10, 0), record.num(20, 0));
    const cos = Math.cos(linear.rotation);
    const sin = Math.sin(linear.rotation);
    const map = (point: Point2D): Point2D => {
      const dx = (point.x - anchor.x) * ratio * linear.scaleX;
      const dy = (point.y - anchor.y) * ratio * linear.scaleY;

      return { x: position.x + cos * dx - sin * dy, y: position.y + sin * dx + cos * dy };
    };
    const moved = transformAnnotation(embedded.entity, map, { scale: Math.abs(linear.scaleX) * ratio });

    return { ...moved, ...this.base(record, "insert") } as CadEntity;
  }

  private insert(record: DxfRecord, flip: boolean, children: ReadonlyArray<DxfRecord>): CadEntity[] {
    const name = decodeDxfName(record.str(2) ?? "").trim();

    if (name === "") {
      return [];
    }

    const scaleX = record.num(41, 1) || 1;
    const scaleY = record.num(42, 1) || 1;
    const angle = (record.num(50, 0) * Math.PI) / 180;
    const columns = Math.max(1, Math.round(record.num(70, 1)));
    const rows = Math.max(1, Math.round(record.num(71, 1)));
    const columnSpacing = record.num(44, 0);
    const rowSpacing = record.num(45, 0);

    if (columns * rows > MAX_ARRAY_INSERTS) {
      this.warn(`A matriz de INSERT de ${columns}×${rows} passa de ${MAX_ARRAY_INSERTS} itens e ficou de fora.`);
      this.skip("INSERT (matriz grande demais)");
      return [];
    }

    // Parte linear no espaço DXF: F·R(θ)·S (F = reflexão em X do OCS (0,0,−1)); no documento (Y para baixo) vira Y·L·Y.
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const fx = flip ? -1 : 1;
    const dxf = { a: fx * cos * scaleX, b: sin * scaleX, c: -fx * sin * scaleY, d: cos * scaleY };
    const decomposed = decomposeBlockLinear({ a: dxf.a, b: -dxf.b, c: -dxf.c, d: dxf.d });

    if (decomposed === null) {
      this.skip("INSERT (transformação sem suporte)");
      return [];
    }

    // Chamada ou tabela do CAD-WEB gravada num DXF: volta como o objeto editável, levando o que foi feito à inserção.
    if (!flip && columns * rows === 1) {
      const embedded = decodeAnnotationXdata(record.codes, record.values);
      const restored = embedded === null ? null : this.restoreEmbedded(record, embedded, decomposed);

      if (restored !== null) {
        return [restored];
      }
    }

    const results: CadEntity[] = [];
    const baseProps = this.base(record, "insert");
    // Espelhada (extrusão −Z) não leva o recorte: o sistema dele não é o do bloco.
    const imported = flip ? null : this.clipOf(record);

    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        // Deslocamento da matriz no referencial girado do INSERT (espaço DXF).
        const dx = column * columnSpacing;
        const dy = row * rowSpacing;
        const position = {
          x: record.num(10, 0) + cos * dx - sin * dy,
          y: record.num(20, 0) + sin * dx + cos * dy
        };
        const reference: BlockReferenceEntity = {
          ...baseProps,
          id: rows * columns === 1 ? baseProps.id : `${baseProps.id}_${row}_${column}`,
          type: "block",
          blockName: name,
          position: this.point(position.x, position.y, flip),
          ...(Math.abs(decomposed.rotation) > 1e-12 ? { rotation: decomposed.rotation } : {}),
          ...(Math.abs(decomposed.scaleX - 1) > 1e-12 ? { scaleX: decomposed.scaleX } : {}),
          ...(Math.abs(decomposed.scaleY - 1) > 1e-12 ? { scaleY: decomposed.scaleY } : {}),
          ...(imported !== null ? { clip: imported.clip } : {})
        };

        if (imported !== null) {
          this.clipAlternatives.set(reference.id, imported.alternative);
        }

        results.push(reference);
      }
    }

    const attributes = children.flatMap((child) => this.attribute(child) ?? []);
    const anchor = results[0] as BlockReferenceEntity | undefined;

    if (anchor !== undefined) {
      // Guardados mesmo sem ATTRIB: uma inserção sem eles não mostra atributos, como no AutoCAD.
      for (const reference of results) {
        this.pendingAttributes.set(reference as BlockReferenceEntity, { anchor, attributes });
      }
    }

    return results;
  }

  // A cota vira uma referência ao bloco anônimo (*D1...) que o AutoCAD grava com a geometria já posicionada.
  private dimension(record: DxfRecord): CadEntity[] {
    // Cota nativa: pontos de definição + estilo, editável no CAD-WEB. O que ele não representa fica com o desenho do
    // bloco anônimo (*D1...) que o AutoCAD grava com a geometria já posicionada.
    const native = readDimensionDefinition(record, (x, y) => this.point(x, y));

    if (native !== null) {
      const styleId = this.dimStyleByName.get(decodeDxfName(record.str(3) ?? "").trim().toUpperCase());
      const overrides = readDimensionOverrides(record, this.scale, this.valueFactor);
      const text = stripDimensionText(record.str(1) ?? "");

      return [{
        ...this.base(record, "dimension"),
        type: "dimension",
        dimensionType: native.dimensionType,
        ...(styleId !== undefined && styleId !== "dimstyle_standard" ? { dimensionStyleId: styleId } : {}),
        definition: native.definition,
        ...(Object.keys(overrides).length > 0 ? { styleOverride: overrides } : {}),
        // Provisório: o texto fixo só vale se for diferente do valor medido (comparado ao fim da importação).
        ...(text !== "" && text !== "<>" ? { textOverride: text } : {})
      } as CadEntity];
    }

    const name = decodeDxfName(record.str(2) ?? "").trim();

    if (name === "") {
      this.skip("DIMENSION (sem bloco de desenho)");
      return [];
    }

    this.skip("DIMENSION (entrou como desenho, não editável)");

    return [{ ...this.base(record, "dimension"), type: "block", blockName: name, position: { x: 0, y: 0 } }];
  }

  // Preenchimentos sólidos viram o contorno (a polyline do CAD-WEB não tem preenchimento).
  private solid(record: DxfRecord): CadEntity[] {
    const corners = [0, 1, 3, 2].map((offset) => ({ x: record.num(10 + offset, Number.NaN), y: record.num(20 + offset, Number.NaN) }));
    const points = dedupe(corners.filter((corner) => Number.isFinite(corner.x) && Number.isFinite(corner.y)).map((corner) => this.point(corner.x, corner.y)));

    return points.length >= 3 ? [{ ...this.base(record, "solid"), type: "polyline", points, closed: true }] : [];
  }

  private leader(record: DxfRecord): CadEntity[] {
    const points = dedupe(pairPoints(record.all(10), record.all(20)).map((point) => this.point(point.x, point.y)));
    return points.length >= 2 ? [{ ...this.base(record, "leader"), type: "polyline", points, closed: false }] : [];
  }

  /**
   * HATCH: vira uma hachura do documento com os laços (arcos como bulge exato), o preenchimento sólido ou padrão
   * (da biblioteca, com escala e ângulo reais, ou as linhas próprias do arquivo) e o estilo das ilhas. Arestas de
   * elipse e spline entram amostradas. Se o padrão não puder ser reconstruído, só os contornos são importados.
   */
  private hatch(record: DxfRecord): CadEntity[] {
    const data = parseDxfHatch(record.codes, record.values);

    if (data === null || data.loops.length === 0) {
      this.skip("HATCH (sem contorno)");
      return [];
    }

    if (data.unsupported > 0) {
      this.skip("HATCH (aresta de contorno ilegível)");
    }

    const loops = data.loops.flatMap((loop) => this.hatchLoops(loop));

    if (loops.length === 0) {
      this.skip("HATCH (sem contorno)");
      return [];
    }

    const base = this.base(record, "hatch");
    const islands = data.style === 1 ? "outer" : data.style === 2 ? "ignore" : undefined;
    const pattern = data.solid ? null : importHatchPattern(data, this.scale);

    if (!data.solid && pattern === null) {
      this.warn("Padrão de HATCH indisponível: só o contorno foi importado.");
      return loops.map((loop, index) => ({
        ...base,
        id: `${base.id}_${index}`,
        type: "polyline" as const,
        points: flattenHatchLoop(loop),
        closed: true
      }));
    }

    return [{
      ...base,
      type: "hatch",
      loops,
      fill: data.solid ? "solid" : "pattern",
      ...(pattern !== null ? { pattern } : {}),
      ...(islands !== undefined ? { islands } : {})
    }];
  }

  private hatchLoops(loop: DxfHatchLoop): HatchLoop[] {
    if (loop.kind === "polyline") {
      const points = loop.vertices.map((vertex) => this.point(vertex.x, vertex.y));
      // O Y invertido espelha o sentido do arco: o bulge troca de sinal.
      const bulges = loop.vertices.map((vertex) => (vertex.bulge === 0 ? 0 : -vertex.bulge));
      const hasArc = bulges.some((bulge) => bulge !== 0);

      if (points.length < 3 && !(points.length === 2 && hasArc)) {
        return [];
      }

      return [{ points, ...(hasArc ? { bulges } : {}) }];
    }

    const paths: HatchBoundaryPath[] = loop.edges.map((edge) => {
      if (edge.kind === "line") {
        return { points: [this.point(edge.from.x, edge.from.y), this.point(edge.to.x, edge.to.y)], closed: false, line: true };
      }

      const points = edge.points.map((point) => this.point(point.x, point.y));

      if (edge.kind === "arc") {
        const closed = points.length > 2 && distance(points[0]!, points[points.length - 1]!) < 1e-9 * Math.max(1, this.scale);
        return {
          points: closed ? points.slice(0, -1) : points,
          closed,
          arc: { center: this.point(edge.center.x, edge.center.y), radius: this.length(edge.radius) }
        };
      }

      const closed = points.length > 3 && distance(points[0]!, points[points.length - 1]!) < 1e-9 * Math.max(1, this.scale);
      return { points: closed ? points.slice(0, -1) : points, closed };
    });

    const chained = hatchLoopsFromPaths(paths);

    // Arestas que não se encontram pelas pontas (retas que passam dos cantos): o contorno sai dos cruzamentos.
    return chained.loops.length > 0 && chained.open === 0 ? [...chained.loops] : [...hatchOuterLoops(paths)];
  }
}

type TextStyleInfo = Readonly<{ fontFamily?: string; bold?: boolean; italic?: boolean; widthFactor?: number; oblique?: number }>;

// Fontes de arquivo comuns → família; o que não está aqui usa o nome do arquivo com a primeira letra maiúscula.
const FONT_FILE_FAMILIES: Readonly<Record<string, string>> = {
  arial: "Arial", arialbd: "Arial", ariali: "Arial", arialbi: "Arial",
  times: "Times New Roman", timesbd: "Times New Roman", timesi: "Times New Roman", timesbi: "Times New Roman",
  cour: "Courier New", courbd: "Courier New", couri: "Courier New",
  calibri: "Calibri", verdana: "Verdana", tahoma: "Tahoma", segoeui: "Segoe UI", georgia: "Georgia", consola: "Consolas"
};

const BOLD_FONT_FILES: ReadonlySet<string> = new Set(["arialbd", "arialbi", "timesbd", "timesbi", "courbd"]);
const ITALIC_FONT_FILES: ReadonlySet<string> = new Set(["ariali", "arialbi", "timesi", "timesbi", "couri"]);

// Fonte, negrito e itálico do STYLE: os dados estendidos do AutoCAD (família TrueType e bits de estilo) ou o arquivo da fonte.
function readTextStyle(record: DxfRecord): TextStyleInfo {
  const flags = record.num(1071, 0);
  const xdataFamily = (record.str(1000) ?? "").trim();
  const file = (record.str(3) ?? "").trim().toLowerCase();
  const stem = file.replace(/\.[a-z0-9]+$/, "").replace(/^.*[\\/]/, "");
  const isTrueType = file.endsWith(".ttf") || file.endsWith(".ttc") || file.endsWith(".otf");
  const family = xdataFamily !== "" ? xdataFamily : isTrueType ? FONT_FILE_FAMILIES[stem] ?? (stem === "" ? "" : stem.charAt(0).toUpperCase() + stem.slice(1)) : "";
  const bold = (flags & 0x2000000) !== 0 || (xdataFamily === "" && BOLD_FONT_FILES.has(stem));
  const italic = (flags & 0x1000000) !== 0 || (xdataFamily === "" && ITALIC_FONT_FILES.has(stem));
  const width = record.num(41, 1);
  const oblique = record.num(50, 0);

  return {
    // A fonte padrão do app não é gravada: o texto segue o padrão.
    ...(family !== "" && family !== "Arial" ? { fontFamily: family } : {}),
    ...(bold ? { bold: true } : {}),
    ...(italic ? { italic: true } : {}),
    ...(width > 0 && width !== 1 ? { widthFactor: width } : {}),
    ...(oblique !== 0 && Math.abs(oblique) < 90 ? { oblique } : {})
  };
}

// Folga para a diferença entre a fonte do arquivo e as larguras usadas na medida.
const WRAP_TOLERANCE = 1.02;

/**
 * Quebra o MTEXT pela largura da caixa (grupo 41; zero = sem quebra). No DXF a altura é a das maiúsculas, então o
 * corpo da fonte com que o AutoCAD mede a linha é maior que ela.
 */
function wrapMtext(content: string, boxWidth: number, height: number, look: Partial<TextEntity>): string {
  if (!(boxWidth > 0)) {
    return content;
  }

  const body = (height / DXF_TEXT_CAP_RATIO) * (look.widthFactor ?? 1);
  return wrapText(content, (boxWidth * WRAP_TOLERANCE) / body, pdfFontName(look.fontFamily, look.bold === true, look.italic === true));
}

// Texto da cota: códigos %% e formatação em linha reduzidos a texto simples; "<>" é o valor medido.
function stripDimensionText(raw: string): string {
  return (raw.includes("\\") ? parseMtext(raw).content : decodeDxfText(raw)).trim();
}

// O estilo "Standard" do arquivo atualiza o padrão do documento; os demais entram como estilos novos.
function mergeDimensionStyles(defaults: ReadonlyArray<DimensionStyle>, imported: ReadonlyArray<DimensionStyle>): DimensionStyle[] {
  const result = [...defaults];

  for (const style of imported) {
    const index = result.findIndex((candidate) => candidate.id === style.id);

    if (index === -1) {
      result.push(style);
    } else {
      const { id, name, isDefault, ...values } = style as DimensionStyle & { isDefault?: boolean };
      void id; void name; void isDefault;
      result[index] = { ...result[index]!, ...values };
    }
  }

  return result;
}

// Texto fixo da cota: "<>" e o texto igual ao medido voltam a ser o valor calculado; "<>" no meio é substituído.
function normalizeDimensionText(document: CadDocument, entity: DimensionEntity): DimensionEntity {
  if (entity.textOverride === undefined) {
    return entity;
  }

  const { textOverride, ...rest } = entity;
  let measured: string | null = null;

  try {
    measured = buildDimensionExport(document, rest as DimensionEntity)?.text.content ?? null;
  } catch {
    measured = null;
  }

  if (measured === null) {
    return entity;
  }

  const text = textOverride.replace(/<>/g, measured).trim();
  return text === "" || text === measured.trim() ? (rest as DimensionEntity) : { ...rest, textOverride: text } as DimensionEntity;
}

// Os blocos anônimos de cota (*D1...) deixam de ser necessários quando a cota virou entidade editável.
function dropUnusedAnonymousBlocks(blocks: ReadonlyArray<BlockDefinition>, entities: ReadonlyArray<CadEntity>): BlockDefinition[] {
  const used = new Set<string>();
  const visit = (list: ReadonlyArray<CadEntity>): void => {
    for (const entity of list) {
      if (entity.type === "block") {
        used.add(entity.blockName);
      }
    }
  };

  visit(entities);
  blocks.forEach((block) => visit(block.entities));

  // Os blocos gerados para chamadas e tabelas do CAD-WEB também: o objeto voltou a ser editável.
  return blocks.filter((block) => (!/^\*d\d*$/i.test(block.name) && !block.name.startsWith(DXF_ANNOTATION_BLOCK_PREFIX)) || used.has(block.name));
}

function pairPoints(xs: ReadonlyArray<number>, ys: ReadonlyArray<number>): Point2D[] {
  const count = Math.min(xs.length, ys.length);
  return Array.from({ length: count }, (_unused, index) => ({ x: xs[index]!, y: ys[index]! }));
}

function distance(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function dedupe(points: ReadonlyArray<Point2D>): Point2D[] {
  const result: Point2D[] = [];

  for (const point of points) {
    const last = result[result.length - 1];

    if (last === undefined || distance(last, point) > 1e-12) {
      result.push(point);
    }
  }

  return result;
}

// Percorre as entidades de uma seção agrupando POLYLINE/VERTEX/SEQEND e INSERT/ATTRIB/SEQEND.
function entityStream(records: ReadonlyArray<DxfRecord>): Array<Readonly<{ record: DxfRecord; children: ReadonlyArray<DxfRecord> }>> {
  const result: Array<{ record: DxfRecord; children: ReadonlyArray<DxfRecord> }> = [];

  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]!;

    if (record.type === "POLYLINE") {
      const children: DxfRecord[] = [];

      while (index + 1 < records.length && records[index + 1]!.type === "VERTEX") {
        index += 1;
        children.push(records[index]!);
      }

      if (records[index + 1]?.type === "SEQEND") {
        index += 1;
      }

      result.push({ record, children });
      continue;
    }

    if (record.type === "INSERT" && record.num(66, 0) === 1) {
      const children: DxfRecord[] = [];

      while (index + 1 < records.length && records[index + 1]!.type === "ATTRIB") {
        index += 1;
        children.push(records[index]!);
      }

      result.push({ record, children });

      if (records[index + 1]?.type === "SEQEND") {
        index += 1;
      }

      continue;
    }

    result.push({ record, children: [] });
  }

  return result;
}

function isValidEntity(entity: CadEntity): boolean {
  try {
    validateCadDocument({ ...createEmptyDocument("entity_check"), entities: [entity] });
    return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------------------------------------
// Atributos
// ------------------------------------------------------------------------------------------------

type PreparedAttributes = Readonly<{
  blocks: ReadonlyArray<BlockDefinition>;
  // Identificador como veio no arquivo, por definição de atributo (antes de desfazer repetições).
  sourceTags: ReadonlyMap<AttributeDefinitionEntity, string>;
}>;

// Identificadores repetidos num bloco ganham sufixo (TAG_2), porque os valores são guardados por identificador.
function prepareAttributeDefinitions(blocks: ReadonlyArray<BlockDefinition>): PreparedAttributes {
  const sourceTags = new Map<AttributeDefinitionEntity, string>();
  const prepared = blocks.map((block) => {
    const used = new Set<string>();

    if (!block.entities.some(isAttributeDefinition)) {
      return block;
    }

    const entities = block.entities.map((entity) => {
      if (!isAttributeDefinition(entity)) {
        return entity;
      }

      const source = entity.attribute.tag;
      let tag = source;

      for (let suffix = 2; used.has(tag); suffix += 1) {
        tag = `${source}_${suffix}`;
      }

      used.add(tag);
      const next = tag === source ? entity : { ...entity, content: tag, attribute: { ...entity.attribute, tag } };
      sourceTags.set(next, source);
      return next;
    });

    return { ...block, entities };
  });

  return { blocks: prepared, sourceTags };
}

/**
 * Dá à referência os valores dos seus ATTRIB. Um ATTRIB sem definição correspondente no bloco continua
 * visível como texto solto.
 */
function resolveAttributes(entity: CadEntity, prepared: PreparedAttributes, pending: WeakMap<BlockReferenceEntity, PendingAttributes>): CadEntity[] {
  const source = entity.type === "block" ? pending.get(entity) : undefined;

  if (entity.type !== "block" || source === undefined) {
    return [entity];
  }

  const definition = findBlockDefinition(prepared.blocks, entity.blockName);

  // Referência externa: não há definição para receber os atributos (a origem os traz).
  if (definition === undefined) {
    return [entity];
  }

  const remaining = [...source.attributes];
  const values: Record<string, AttributeValue> = {};

  for (const attribute of attributeDefinitions(definition.entities)) {
    const sourceTag = prepared.sourceTags.get(attribute) ?? attribute.attribute.tag;
    const index = remaining.findIndex((candidate) => candidate.tag === sourceTag);
    const found = index === -1 ? undefined : remaining.splice(index, 1)[0];

    if (attribute.attribute.constant !== true) {
      values[attribute.attribute.tag] = found === undefined ? { value: "" } : attributeValue(source.anchor, definition, attribute, found);
    }
  }

  // Os ATTRIB que sobraram pertencem só à primeira inserção de uma matriz.
  const loose = entity === source.anchor
    ? remaining.filter(({ flags, text }) => (flags & 1) === 0 && text.content.trim() !== "").map(({ text }) => text)
    : [];

  return [Object.keys(values).length === 0 ? entity : { ...entity, attributes: values }, ...loose];
}

// O ATTRIB está em coordenadas do desenho: o que difere do lugar previsto pela definição vira ajuste.
function attributeValue(reference: BlockReferenceEntity, definition: BlockDefinition, attribute: AttributeDefinitionEntity, imported: ImportedAttribute): AttributeValue {
  const { text, flags } = imported;
  const tag = attribute.attribute.tag;
  const tolerance = 1e-5;
  const place = (stored: AttributeValue) => attributeInDrawing({ ...reference, attributes: { [tag]: stored } }, definition, attribute);
  let value: AttributeValue = { value: text.content };
  const expected = place(value);
  const { a, b, c, d } = blockReferenceMatrix(reference, definition);
  const mirrored = a * d - b * c < 0;

  if (Math.abs(text.height - expected.height) > tolerance * Math.max(1, expected.height)) {
    value = { ...value, height: (attribute.height * text.height) / expected.height };
  }

  const turn = Math.atan2(Math.sin((text.rotation ?? 0) - (expected.rotation ?? 0)), Math.cos((text.rotation ?? 0) - (expected.rotation ?? 0)));

  if (Math.abs(turn) > tolerance) {
    value = { ...value, rotation: (attribute.rotation ?? 0) + (mirrored ? -turn : turn) };
  }

  const align = text.horizontalAlign ?? "left";

  if (align !== (expected.horizontalAlign ?? "left")) {
    const flipped = (expected.horizontalAlign ?? "left") !== (attribute.horizontalAlign ?? "left");
    value = { ...value, horizontalAlign: flipped && align !== "center" ? (align === "left" ? "right" : "left") : align };
  }

  // Compara as origens da linha de base, que não dependem do alinhamento vertical usado em cada lado.
  const placed = place(value);
  const wanted = textLayout(text).lines[0]!.origin;
  const current = textLayout({ ...placed, content: text.content }).lines[0]!.origin;

  if (distance(wanted, current) > tolerance * Math.max(1, placed.height)) {
    const anchor = { x: placed.position.x + wanted.x - current.x, y: placed.position.y + wanted.y - current.y };
    value = { ...value, position: pointInBlockDefinition(reference, definition, anchor) };
  }

  if (text.color !== undefined && text.color !== expected.color) {
    value = { ...value, color: text.color };
  }

  // Na camada "0" o ATTRIB herda a camada da inserção, como o que foi previsto.
  if ((text.layerId === "layer_0" ? reference.layerId : text.layerId) !== expected.layerId) {
    value = { ...value, layerId: text.layerId };
  }

  const invisible = (flags & 1) !== 0;

  return invisible === (attribute.attribute.invisible === true) ? value : { ...value, invisible };
}

// ------------------------------------------------------------------------------------------------
// API
// ------------------------------------------------------------------------------------------------

const IGNORED_BLOCK_PREFIXES = ["*model_space", "*paper_space"];

export function parseDxfDocumentWithReport(source: string | Uint8Array, options: DxfImportOptions = {}): DxfImportResult {
  const text = typeof source === "string" ? source : decodeDxfBytes(source);

  if (text.startsWith("AutoCAD Binary DXF")) {
    throw new DxfImportError("DXF binário não é aceito. Salve o arquivo como DXF ASCII e tente de novo.");
  }

  const groups = readGroups(text);
  const sections = findSections(groups);

  if (sections.size === 0) {
    throw new DxfImportError("DXF inválido: nenhuma seção (SECTION) encontrada. O arquivo é mesmo um DXF ASCII?");
  }

  const unitCode = readHeaderInteger(groups, sections.get("HEADER"), "$INSUNITS") ?? 0;
  const declared = UNIT_TO_MM[unitCode];
  const unitOf = (name: DxfUnitlessUnit | undefined) => (name === undefined ? undefined : UNIT_TO_MM[UNITLESS_CODES[name]]);
  const forced = unitOf(options.forcedUnit);
  const unit = forced ?? declared ?? unitOf(options.unitlessUnit);
  const scale = unit?.factor ?? 1;
  const converter = new DxfConverter(scale, DISPLAY_UNIT_MM[unit?.display ?? "mm"] / scale);

  if (declared === undefined) {
    const reason = unitCode === 0 ? "O arquivo não declara a unidade ($INSUNITS)" : `Unidade desconhecida no arquivo ($INSUNITS = ${unitCode})`;
    const chosen = forced !== undefined || options.unitlessUnit !== undefined ? "escolhida" : "assumida";
    converter.warn(`${reason}; unidade ${chosen}: ${describeDxfUnit(unit?.name ?? "millimeters")}.`);
  } else if (forced !== undefined && forced.factor !== declared.factor) {
    converter.warn(`O arquivo declara ${describeDxfUnit(declared.name)}; unidade escolhida: ${describeDxfUnit(forced.name)}.`);
  }

  const objects = sections.get("OBJECTS");
  const objectRecords = objects !== undefined ? splitRecords(groups, objects.start, objects.end) : [];

  if (objects !== undefined) {
    converter.readMlineStyles(objectRecords);
    converter.readImageDefinitions(objectRecords);
    converter.readClipObjects(objectRecords);
  }

  const tables = sections.get("TABLES");
  const tableRecords = tables !== undefined ? splitRecords(groups, tables.start, tables.end) : [];

  if (tables !== undefined) {
    converter.readStyleTable(tableRecords);
    converter.readDimStyleTable(tableRecords);
    converter.readLayerTable(tableRecords);
    converter.readBlockRecordNames(tableRecords);
  }

  // Espaço papel: os layouts (objetos LAYOUT) e o registro de bloco de cada `*Paper_Space[N]`; as entidades do papel
  // vêm da seção ENTITIES (grupo 67 = 1) e dos blocos `*Paper_Space`, agrupadas pelo layout dono.
  const paperLayouts = readPaperLayouts(objectRecords);
  const layoutByRecord = new Map(paperLayouts.map((layout) => [layout.record, layout] as const));
  const layoutByName = new Map(paperLayouts.map((layout) => [layout.name.toLowerCase(), layout] as const));
  const recordHandleByName = new Map<string, string>();

  for (const record of tableRecords) {
    if (record.type === "BLOCK_RECORD") {
      recordHandleByName.set(decodeDxfName(record.str(2) ?? "").trim().toLowerCase(), (record.str(5) ?? "").trim().toUpperCase());
    }
  }

  type PaperItem = Readonly<{ record: DxfRecord; children: ReadonlyArray<DxfRecord> }>;
  // Chave: handle do registro de bloco do layout; "" = papel sem objeto LAYOUT (arquivo R12).
  const paperItems = new Map<string, PaperItem[]>();
  const addPaperItem = (item: PaperItem, ownerHandle: string): void => {
    const own = ownerHandle !== "" ? ownerHandle : (item.record.str(330) ?? "").trim().toUpperCase();
    const named = layoutByName.get(decodeDxfName(item.record.str(410) ?? "").trim().toLowerCase());
    const layout = layoutByRecord.get(own) ?? named ?? paperLayouts[0];
    const key = layout?.record ?? "";
    const list = paperItems.get(key) ?? [];
    list.push(item);
    paperItems.set(key, list);
  };

  const header = readHeaderVariables(groups, sections.get("HEADER"));
  converter.readHeaderDimStyle(header);
  converter.atLeast2010 = (header.get("$ACADVER")?.trim() ?? "") >= "AC1024";

  // Blocos
  const blocks: BlockDefinition[] = [];
  const xrefs: CadXrefDefinition[] = [];
  const blockNames = new Set<string>();
  const blocksSection = sections.get("BLOCKS");

  if (blocksSection !== undefined) {
    const records = splitRecords(groups, blocksSection.start, blocksSection.end);
    let index = 0;

    while (index < records.length) {
      const record = records[index]!;

      if (record.type !== "BLOCK") {
        index += 1;
        continue;
      }

      let end = index + 1;

      while (end < records.length && records[end]!.type !== "ENDBLK") {
        end += 1;
      }

      const name = decodeDxfName(record.str(2) ?? record.str(3) ?? "").trim();
      const lower = name.toLowerCase();

      if (lower.startsWith("*paper_space")) {
        const ownerHandle = (record.str(330) ?? recordHandleByName.get(lower) ?? "").trim().toUpperCase();

        for (const item of entityStream(records.slice(index + 1, end))) {
          addPaperItem(item, ownerHandle);
        }
      }

      const blockFlags = record.num(70, 0);

      // Referência externa (XREF/sobreposição): o bloco só carrega o caminho; o desenho vem do arquivo.
      if (name !== "" && (blockFlags & (XREF_BLOCK_FLAG | XREF_OVERLAY_FLAG)) !== 0) {
        const path = decodeDxfName(record.str(1) ?? "").trim();
        let unique = name;
        let suffix = 2;

        while (blockNames.has(unique.toLowerCase())) {
          unique = `${name}_${suffix}`;
          suffix += 1;
        }

        blockNames.add(unique.toLowerCase());
        const hidden = converter.xrefHiddenLayers.get(name.toUpperCase());
        const overlay = (blockFlags & XREF_OVERLAY_FLAG) !== 0;
        xrefs.push({
          id: `xref_${xrefs.length + 1}`,
          name: unique,
          source: { kind: "file", fileName: xrefFileName(path === "" ? name : path), ...(path !== "" ? { path } : {}) },
          ...(overlay ? { overlay: true } : {}),
          ...(hidden !== undefined && hidden.size > 0 ? { layerOverrides: Object.fromEntries([...hidden].map((id) => [id, { visible: false }])) } : {})
        });
        index = end + 1;
        continue;
      }

      if (name !== "" && !IGNORED_BLOCK_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
        const basePoint = { x: record.num(10, 0) * scale, y: -record.num(20, 0) * scale };
        const entities: CadEntity[] = [];

        for (const { record: entityRecord, children } of entityStream(records.slice(index + 1, end))) {
          entities.push(...converter.convert(entityRecord, children).filter(isValidEntity));
        }

        let unique = name;
        let suffix = 2;

        while (blockNames.has(unique.toLowerCase())) {
          unique = `${name}_${suffix}`;
          suffix += 1;
        }

        blockNames.add(unique.toLowerCase());
        blocks.push({ name: unique, basePoint: { x: basePoint.x, y: basePoint.y === 0 ? 0 : basePoint.y }, entities });
      }

      index = end + 1;
    }
  }

  // Desenho (espaço modelo)
  const entitiesSection = sections.get("ENTITIES");
  const entities: CadEntity[] = [];

  if (entitiesSection !== undefined) {
    for (const { record, children } of entityStream(splitRecords(groups, entitiesSection.start, entitiesSection.end))) {
      if (record.num(67, 0) === 1) {
        addPaperItem({ record, children }, "");
        continue;
      }

      entities.push(...converter.convert(record, children).filter(isValidEntity));
    }
  }

  converter.ensureDefaultLayer();

  // Referências a blocos inexistentes (ou ignorados) são descartadas, no desenho e dentro dos blocos.
  const known = new Set([...blocks.map((block) => block.name), ...xrefs.map((xref) => xref.name)]);
  let missingReferences = 0;
  const keepReference = (entity: CadEntity): boolean => {
    if (entity.type !== "block" || known.has(entity.blockName)) {
      return true;
    }

    missingReferences += 1;
    return false;
  };
  const attributes = prepareAttributeDefinitions(blocks);
  const resolve = (list: ReadonlyArray<CadEntity>) => list.filter(keepReference).flatMap((entity) => resolveAttributes(entity, attributes, converter.pendingAttributes));
  const cleanedEntities = resolve(entities);
  const cleanedBlocks = attributes.blocks.map((block) => ({ ...block, entities: resolve(block.entities) }));
  const attributeMode = readHeaderInteger(groups, sections.get("HEADER"), "$ATTMODE");

  if (missingReferences > 0) {
    converter.skip("INSERT (bloco não definido)", missingReferences);
  }

  const base = createEmptyDocument(options.documentId ?? "dxf_import");
  const dimensionStyles = mergeDimensionStyles(base.dimensionStyles, converter.dimensionStyles);
  const styled: CadDocument = {
    ...base,
    ...(unit?.display !== undefined ? { displayUnit: unit.display } : {}),
    dimensionStyles
  };
  // O texto fixo de cada cota só fica se diferir do valor medido; senão a cota continua recalculando.
  const finalDimensions = (list: ReadonlyArray<CadEntity>) => list.map((entity) => (entity.type === "dimension" ? normalizeDimensionText(styled, entity) : entity));
  const finalEntities = finalDimensions(cleanedEntities);

  // Layouts de papel: as entidades (converidas como as do modelo) vão para mm de papel — escala da unidade do papel
  // sobre a do modelo, Y medido da base da folha e margem não imprimível — e cada VIEWPORT vira uma janela de layout.
  const layouts: CadLayout[] = [];
  const usedLayoutNames = new Set<string>();
  let importedViewports = 0;

  const buildLayout = (info: PaperLayoutInfo | null, items: ReadonlyArray<PaperItem>): CadLayout | null => {
    const clipHandles = new Set<string>();

    for (const { record } of items) {
      const handle = record.type === "VIEWPORT" ? (record.str(340) ?? "").trim().toUpperCase() : "";

      if (handle !== "" && handle !== "0") {
        clipHandles.add(handle);
      }
    }

    const clipPoints = new Map<string, Point2D[]>();
    type Piece = Readonly<{ entities: CadEntity[] } | { viewport: DxfRecord }>;
    const pieces: Piece[] = [];

    for (const { record, children } of items) {
      if (record.type === "VIEWPORT") {
        pieces.push({ viewport: record });
        continue;
      }

      // A entidade de recorte de uma janela é a própria janela; não entra como desenho do papel.
      const handle = (record.str(5) ?? "").trim().toUpperCase();
      const points = handle !== "" && clipHandles.has(handle) ? clipBoundaryPoints(record, children) : null;

      if (points !== null) {
        clipPoints.set(handle, points);
        continue;
      }

      pieces.push({ entities: resolve(converter.convert(record, children, true).filter(isValidEntity)) });
    }

    let paper = info;

    if (paper === null) {
      // Sem objeto LAYOUT (R12): a folha é a caixa das entidades, e o papel usa a unidade do desenho.
      let maxX = 0;
      let minY = 0;

      for (const piece of pieces) {
        for (const entity of "entities" in piece ? piece.entities : []) {
          try {
            const box = entityBoundingBox(entity, cleanedBlocks);
            maxX = Math.max(maxX, box.maxX);
            minY = Math.min(minY, box.minY);
          } catch {
            // Entidade sem caixa calculável: não conta para o tamanho da folha.
          }
        }
      }

      paper = { handle: "", name: "Layout1", tab: 1, record: "", widthMm: Math.max(100, Math.ceil(maxX)), heightMm: Math.max(100, Math.ceil(-minY)), unitMm: scale, offsetX: 0, offsetBottom: 0 };
    }

    const factor = paper.unitMm / scale;
    const displacement = { x: paper.offsetX, y: paper.heightMm - paper.offsetBottom };
    const placed = (entity: CadEntity): CadEntity => moveEntity(Math.abs(factor - 1) > 1e-12 ? scaleEntity(entity, { x: 0, y: 0 }, factor) : entity, displacement);
    const layoutEntities: CadEntity[] = [];
    let viewportCount = 0;

    for (const piece of pieces) {
      if ("entities" in piece) {
        layoutEntities.push(...finalDimensions(piece.entities.map(placed)));
        continue;
      }

      const { layerId, showFrame } = converter.viewportLayer(piece.viewport);
      const handle = (piece.viewport.str(340) ?? "").trim().toUpperCase();
      const result = viewportFromDxf(piece.viewport, {
        id: converter.viewportId(piece.viewport),
        layerId,
        showFrame,
        frozenLayerIds: converter.frozenLayerIds(piece.viewport),
        paper,
        modelScale: scale,
        clip: clipPoints.get(handle) ?? null
      });

      if (result.kind === "skip") {
        converter.skip(result.reason);
      } else if (result.kind === "viewport") {
        layoutEntities.push(result.viewport);
        viewportCount += 1;

        if (result.clipRejected) {
          converter.warn(`O recorte de uma janela do layout "${paper.name}" se cruza ou é inválido; a janela foi importada como retângulo.`);
        } else if (handle !== "" && handle !== "0" && !clipPoints.has(handle)) {
          converter.warn(`Uma janela do layout "${paper.name}" tem recorte que não é uma polilinha ou um círculo; ela foi importada como retângulo.`);
        }
      }
    }

    // Layout só com a janela principal (o vazio que o AutoCAD cria em todo desenho) não vira layout.
    if (layoutEntities.length === 0) {
      return null;
    }

    importedViewports += viewportCount;
    const base = paper.name.trim() === "" ? "Layout" : paper.name.trim();
    let name = base;
    let suffix = 2;

    while (usedLayoutNames.has(name.toLowerCase())) {
      name = `${base} (${suffix})`;
      suffix += 1;
    }

    usedLayoutNames.add(name.toLowerCase());
    return {
      id: `dxf_layout_${layouts.length + 1}`,
      name,
      paper: { widthMm: paper.widthMm, heightMm: paper.heightMm, format: "custom", orientation: paper.widthMm >= paper.heightMm ? "landscape" : "portrait" },
      entities: layoutEntities
    };
  };

  for (const info of paperLayouts) {
    const layout = buildLayout(info, paperItems.get(info.record) ?? []);

    if (layout !== null) {
      layouts.push(layout);
    }
  }

  if (paperItems.has("")) {
    const layout = buildLayout(null, paperItems.get("")!);

    if (layout !== null) {
      layouts.push(layout);
    }
  }

  const finalBlocks = dropUnusedAnonymousBlocks(
    cleanedBlocks.map((block) => ({ ...block, entities: finalDimensions(block.entities) })),
    [...finalEntities, ...layouts.flatMap((layout) => layout.entities)]
  );

  // Só os arquivos que alguma imagem usa (um IMAGEDEF solto no arquivo não vira definição).
  const usedImageIds = new Set<string>();
  const collectImages = (entities: ReadonlyArray<CadEntity>): void => {
    for (const entity of entities) {
      if (entity.type === "image") usedImageIds.add(entity.imageId);
    }
  };
  collectImages(finalEntities);
  layouts.forEach((layout) => collectImages(layout.entities));
  finalBlocks.forEach((block) => collectImages(block.entities));
  const usedImages = converter.images.filter((definition) => usedImageIds.has(definition.id));

  // Recorte (XCLIP) que esvazia a inserção inteira: o sistema de coordenadas lido provavelmente não é o certo. Tenta a
  // leitura alternativa (pontos já nas coordenadas da definição); se também esvaziar, a inserção fica sem o recorte.
  let clippedInserts = 0;
  let unclippedInserts = 0;
  const checkClips = (list: ReadonlyArray<CadEntity>, definitions: ReadonlyArray<BlockDefinition>): CadEntity[] => list.map((entity) => {
    if (entity.type !== "block" || entity.clip === undefined) {
      return entity;
    }

    const emptied = (candidate: BlockReferenceEntity) => expandBlockReference(definitions, candidate).length === 0 && expandBlockReference(definitions, { ...candidate, clip: undefined } as unknown as BlockReferenceEntity).length > 0;

    if (!emptied(entity)) {
      clippedInserts += 1;
      return entity;
    }

    const alternative = converter.clipAlternatives.get(entity.id);

    if (alternative !== undefined && alternative.length >= 3 && !emptied({ ...entity, clip: alternative })) {
      clippedInserts += 1;
      return { ...entity, clip: alternative };
    }

    unclippedInserts += 1;
    const { clip: _clip, ...rest } = entity;
    return rest;
  });
  const checkedEntities = checkClips(finalEntities, finalBlocks);
  const checkedBlocks = finalBlocks.map((block) => ({ ...block, entities: checkClips(block.entities, finalBlocks) }));

  if (unclippedInserts > 0) {
    converter.warn(`${unclippedInserts === 1 ? "O recorte de uma inserção de bloco não pôde" : `O recorte de ${unclippedInserts} inserções de bloco não pôde`} ser aplicado (deixaria o bloco vazio) e foi ignorado.`);
  }

  if (xrefs.length > 0) {
    converter.warn(`${xrefs.length === 1 ? "O arquivo tem uma referência externa" : `O arquivo tem ${xrefs.length} referências externas`}: o DXF/DWG guarda só o caminho; forneça o arquivo de cada uma no Gerenciador de referências para vê-las.`);
  }

  const document: CadDocument = {
    ...styled,
    ...(attributeMode === 0 ? { attributeDisplay: "off" as const } : attributeMode === 2 ? { attributeDisplay: "on" as const } : {}),
    layers: converter.layers,
    // Camada e estilo de cota correntes do arquivo ($CLAYER e $DIMSTYLE): sem eles, uma cota nova nasce no estilo
    // Standard, muitas vezes pequeno demais para ser visto no desenho.
    activeLayerId: converter.currentLayerId(header.get("$CLAYER")),
    activeDimensionStyleId: converter.currentDimStyleId(header.get("$DIMSTYLE")) ?? styled.activeDimensionStyleId,
    ...(checkedBlocks.length > 0 ? { blocks: checkedBlocks } : {}),
    ...(layouts.length > 0 ? { layouts } : {}),
    ...(usedImages.length > 0 ? { images: usedImages } : {}),
    ...(xrefs.length > 0 ? { xrefs } : {}),
    entities: checkedEntities
  };

  validateCadDocument(document);

  return {
    document,
    report: {
      entities: checkedEntities.length,
      blocks: checkedBlocks.length,
      layers: converter.layers.length,
      ...(layouts.length > 0 ? { layouts: layouts.length, viewports: importedViewports } : {}),
      ...(usedImages.length > 0 ? { images: usedImages.length } : {}),
      ...(xrefs.length > 0 ? { xrefs: xrefs.length } : {}),
      ...(clippedInserts > 0 ? { clippedInserts } : {}),
      skipped: converter.skippedReport,
      warnings: converter.warningList,
      sourceUnit: unit?.name ?? "unspecified",
      scaleToMillimeters: scale,
      unitDeclared: declared !== undefined,
      declaredUnit: declared?.name ?? null
    }
  };
}

export function parseDxfDocument(source: string | Uint8Array, options: DxfImportOptions = {}): CadDocument {
  return parseDxfDocumentWithReport(source, options).document;
}

const CODE_PAGE_LABELS: Readonly<Record<string, string>> = {
  ansi_1250: "windows-1250",
  ansi_1251: "windows-1251",
  ansi_1252: "windows-1252",
  ansi_1253: "windows-1253",
  ansi_1254: "windows-1254",
  ansi_1257: "windows-1257",
  dos850: "ibm850",
  dos437: "ibm437"
};

/**
 * Decodifica os bytes do arquivo: DXF a partir do R2007 é UTF-8; os anteriores usam a página de código declarada
 * em $DWGCODEPAGE (ANSI_1252 por padrão). Arquivos DWG e DXF binário são recusados com uma mensagem clara.
 */
export function decodeDxfBytes(bytes: Uint8Array): string {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 24));

  if (/^AC10\d\d/.test(head)) {
    throw new DxfImportError("Arquivos DWG não são lidos por este importador. Converta para DXF (por exemplo, com o ODA File Converter) e importe o DXF.");
  }

  if (head.startsWith("AutoCAD Binary DXF")) {
    throw new DxfImportError("DXF binário não é aceito. Salve o arquivo como DXF ASCII e tente de novo.");
  }

  const sample = new TextDecoder("latin1").decode(bytes.subarray(0, Math.min(bytes.length, 65_536)));
  const version = /\$ACADVER\s+1\s+(AC\d+)/.exec(sample)?.[1];
  const codePage = /\$DWGCODEPAGE\s+3\s+([A-Za-z0-9_]+)/.exec(sample)?.[1]?.toLowerCase();
  const modern = version !== undefined && Number(version.slice(2)) >= 1021;

  if (!modern && codePage !== undefined) {
    const label = CODE_PAGE_LABELS[codePage];

    if (label !== undefined) {
      return new TextDecoder(label).decode(bytes);
    }
  }

  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

// Reexportada para testes: avaliação de B-splines.
export { evaluateNurbs };
