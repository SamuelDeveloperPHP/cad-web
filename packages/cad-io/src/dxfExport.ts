import {
  LINE_TYPES,
  lineTypeInfo,
  attributeDefinitions,
  attributeInDrawing,
  dimensionPrimitives,
  findBlockDefinition,
  hatchPatternFill,
  imageCorners,
  isAttributeDefinition,
  pointLabelTexts,
  resolveDimensionStyle,
  type AlignedDimensionDef,
  type AngularDimensionDef,
  type AttributeDefinitionEntity,
  type BlockDefinition,
  type BlockReferenceEntity,
  type CadDocument,
  type CadEntity,
  type DimensionEntity,
  type DimensionStyle,
  type EllipseEntity,
  type LinearDimensionDef,
  type RadiusDimensionDef,
  type PolylineEntity,
  type SplineEntity,
  type TextEntity
} from "@cad-web/cad-core";
import {
  buildAlignedDimensionGeometry,
  buildAngularDimensionGeometry,
  buildDiameterDimensionGeometry,
  buildLinearDimensionGeometry,
  buildRadiusDimensionGeometry,
  clipSegmentOutsideBox,
  convertUnit,
  estimateTextLineWidth,
  flattenHatchLoop,
  textLayout,
  type Point2D
} from "@cad-web/cad-geometry";
import { annotationsAsBlocks } from "./dxfAnnotations";
import { DXF_ANNOTATION_APP, embeddedAnnotationOf, encodeAnnotationChunks } from "./dxfAnnotationData";
import { aciToHex } from "./dxfColors";
import { DXF_DEFAULT_TEXT_STYLE, DXF_TEXT_CAP_RATIO, DXF_TEXT_STYLE_PREFIX } from "./dxfText";

// Exportacao para DXF ASCII R12 (AC1009), o formato mais compativel entre CADs.
//
// Convencoes (inversas do importador em dxf.ts):
// - O documento guarda Y para baixo; o DXF usa Y para cima. Todo ponto troca o sinal de Y.
// - Arco: o importador le {code 50, code 51} e cria {startAngle:-to, endAngle:-from, clockwise:true}.
//   O inverso (que faz ida e volta exata) e, em graus: clockwise ? (50=-end, 51=-start)
//   : (50=-start, 51=-end). O DXF sempre percorre o arco no sentido anti-horario de 50 a 51.
// - Curvas sem primitiva nativa no R12 (elipse, spline) sao achatadas em POLYLINE (geometria exata
//   dentro da tesselacao).
// - Blocos saem como BLOCK + INSERT nativos, com ATTDEF na definicao e ATTRIB em cada insercao. Dentro do
//   bloco, as entidades da camada base vao para a camada "0" (a que herda a camada da insercao no CAD).
//   O R12 nao tem atributo de varias linhas: o valor sai em uma linha.
// - Cotas viram DIMENSION nativa (editavel no CAD de destino) com um bloco anonimo *Dn que guarda o
//   desenho exato (linhas, terminadores e texto) calculado pelo mesmo kernel usado na tela. Os estilos
//   de cota usados vao na tabela DIMSTYLE, para uma atualizacao da cota manter a aparencia.

type SegmentCount = number;

const ELLIPSE_SEGMENTS: SegmentCount = 72;
const BEZIER_SEGMENTS: SegmentCount = 24;

// Formata um real sem notacao cientifica, removendo zeros a direita.
function fmt(value: number): string {
  if (!Number.isFinite(value)) {
    return "0";
  }
  if (Object.is(value, -0) || Math.abs(value) < 1e-12) {
    return "0";
  }
  const fixed = value.toFixed(8);
  return fixed.replace(/\.?0+$/, "");
}

// rad (mundo, Y para baixo) -> graus DXF (Y para cima) normalizados em [0, 360).
function toDxfDegrees(radians: number): number {
  let degrees = (radians * 180) / Math.PI % 360;
  if (degrees < 0) {
    degrees += 360;
  }
  return degrees;
}

type AciEntry = Readonly<{ aci: number; r: number; g: number; b: number }>;

let aciPalette: ReadonlyArray<AciEntry> | null = null;

function buildAciPalette(): ReadonlyArray<AciEntry> {
  if (aciPalette !== null) {
    return aciPalette;
  }
  const entries: AciEntry[] = [];
  for (let aci = 1; aci < 256; aci += 1) {
    const hex = aciToHex(aci);
    const rgb = hex === null ? null : hexToRgb(hex);
    if (rgb !== null) {
      entries.push({ aci, r: rgb.r, g: rgb.g, b: rgb.b });
    }
  }
  aciPalette = entries;
  return entries;
}

function hexToRgb(hex: string): Readonly<{ r: number; g: number; b: number }> | null {
  const match = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (match === null || match[1] === undefined) {
    return null;
  }
  const value = Number.parseInt(match[1], 16);
  return { r: (value >> 16) & 0xff, g: (value >> 8) & 0xff, b: value & 0xff };
}

// Indice ACI mais proximo de uma cor hex (distancia euclidiana em RGB). Default 7 quando desconhecida.
function nearestAci(hex: string | undefined): number {
  if (hex === undefined) {
    return 7;
  }
  const rgb = hexToRgb(hex);
  if (rgb === null) {
    return 7;
  }
  let best = 7;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const entry of buildAciPalette()) {
    const dr = entry.r - rgb.r;
    const dg = entry.g - rgb.g;
    const db = entry.b - rgb.b;
    const distance = dr * dr + dg * dg + db * db;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = entry.aci;
    }
  }
  return best;
}

// Nomes de simbolo do R12: sem espacos nem acentos. O acento sai e a letra fica.
function sanitizeLayerName(name: string): string {
  const cleaned = name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .replace(/\s+/g, "_")
    .replace(/[^A-Za-z0-9_$.\-]/g, "_");
  return cleaned === "" ? "0" : cleaned;
}

// Limita a 31 caracteres e numera os repetidos (o CAD nao diferencia maiusculas de minusculas).
function uniqueSymbolName(name: string, used: Set<string>): string {
  const base = sanitizeLayerName(name).slice(0, 31);
  let candidate = base;
  for (let index = 2; used.has(candidate.toUpperCase()); index += 1) {
    candidate = `${base.slice(0, 27)}_${index}`;
  }
  used.add(candidate.toUpperCase());
  return candidate;
}

// O que a escrita de entidades precisa: o documento e os nomes R12 de camadas e blocos.
type ExportContext = Readonly<{
  document: CadDocument;
  layerNameById: Map<string, string>;
  blockNames: ReadonlyMap<string, string>;
}>;

class DxfWriter {
  private readonly lines: string[] = [];

  tag(code: number, value: string | number): void {
    this.lines.push(String(code));
    this.lines.push(typeof value === "number" ? fmt(value) : value);
  }

  toString(): string {
    return this.lines.join("\n") + "\n";
  }
}

// Serializa o documento CAD em DXF ASCII R12.
export function serializeCadDocumentToDxf(source: CadDocument): string {
  const document = annotationsAsBlocks(source);
  const writer = new DxfWriter();
  const layerNameById = new Map<string, string>();
  const usedLayerNames = new Set<string>();
  for (const layer of document.layers) {
    layerNameById.set(layer.id, uniqueSymbolName(layer.name, usedLayerNames));
  }

  const dimensions = prepareDimensions(document);
  const usedBlockNames = new Set<string>();
  const context: ExportContext = {
    document,
    layerNameById,
    blockNames: new Map((document.blocks ?? []).map((block) => [block.name, uniqueSymbolName(block.name, usedBlockNames)]))
  };

  writeHeader(writer, document, dimensions);
  writeTables(writer, document, layerNameById, dimensions);
  writeBlocks(writer, context, dimensions);
  writeEntities(writer, context, dimensions);

  writer.tag(0, "EOF");
  return writer.toString();
}

function writeHeader(writer: DxfWriter, document: CadDocument, dimensions: DimensionExport): void {
  writer.tag(0, "SECTION");
  writer.tag(2, "HEADER");
  writer.tag(9, "$ACADVER");
  writer.tag(1, "AC1009");
  writer.tag(9, "$DWGCODEPAGE");
  writer.tag(3, "ANSI_1252");
  writer.tag(9, "$INSUNITS");
  writer.tag(70, 4); // 4 = milimetros (unidade base do documento)
  if (document.attributeDisplay !== undefined) {
    writer.tag(9, "$ATTMODE");
    writer.tag(70, { off: 0, normal: 1, on: 2 }[document.attributeDisplay]);
  }
  if (dimensions.styles.size > 0) {
    // O R12 nao tem casas decimais por estilo de cota: vale a maior, para uma cota regenerada nao perder casas.
    const precision = Math.max(...[...dimensions.styles.values()].map((style) => style.precision));
    writer.tag(9, "$LUPREC");
    writer.tag(70, precision);
    writer.tag(9, "$AUPREC");
    writer.tag(70, precision);
  }
  writer.tag(0, "ENDSEC");
}

function writeTables(
  writer: DxfWriter,
  document: CadDocument,
  layerNameById: Map<string, string>,
  dimensions: DimensionExport
): void {
  writer.tag(0, "SECTION");
  writer.tag(2, "TABLES");

  // Tipos de linha: todos ficam declarados (camadas e entidades podem usar qualquer um).
  writer.tag(0, "TABLE");
  writer.tag(2, "LTYPE");
  writer.tag(70, LINE_TYPES.length);

  for (const info of LINE_TYPES) {
    writer.tag(0, "LTYPE");
    writer.tag(2, info.dxfName.toUpperCase());
    writer.tag(70, 0);
    writer.tag(3, info.dxfDescription);
    writer.tag(72, 65);
    writer.tag(73, info.dxfPattern.length);
    writer.tag(40, info.dxfPattern.reduce((total, part) => total + Math.abs(part), 0));

    for (const part of info.dxfPattern) {
      writer.tag(49, part);
    }
  }

  writer.tag(0, "ENDTAB");

  writer.tag(0, "TABLE");
  writer.tag(2, "LAYER");

  const layerByName = new Map(document.layers.map((layer) => [layerNameById.get(layer.id) ?? "0", layer]));
  const names = new Set<string>(["0", ...layerByName.keys()]);
  writer.tag(70, names.size);

  for (const name of names) {
    const layer = layerByName.get(name);
    const color = nearestAci(layer?.color);
    writer.tag(0, "LAYER");
    writer.tag(2, name);
    writer.tag(70, layer?.locked === true ? 4 : 0);
    // Cor negativa = camada desligada.
    writer.tag(62, layer?.visible === false ? -color : color);
    writer.tag(6, lineTypeInfo(layer?.lineType).dxfName.toUpperCase());
  }

  writer.tag(0, "ENDTAB");
  writeTextStyleTable(writer, document, dimensions);
  writeDimensionStyleTable(writer, dimensions);

  // Chamadas e tabelas do CAD-WEB levam o objeto editável nos dados estendidos da inserção: o aplicativo é registrado.
  if ((document.blocks ?? []).some((block) => embeddedAnnotationOf(block) !== undefined)) {
    writer.tag(0, "TABLE");
    writer.tag(2, "APPID");
    writer.tag(70, 1);
    writer.tag(0, "APPID");
    writer.tag(2, DXF_ANNOTATION_APP);
    writer.tag(70, 0);
    writer.tag(0, "ENDTAB");
  }

  writer.tag(0, "ENDSEC");
}

function writeEntities(writer: DxfWriter, context: ExportContext, dimensions: DimensionExport): void {
  const { document, layerNameById } = context;
  writer.tag(0, "SECTION");
  writer.tag(2, "ENTITIES");

  let dimensionIndex = 0;
  for (const entity of document.entities) {
    if (entity.type === "dimension") {
      // As cotas preparadas seguem a ordem do documento.
      const prepared = dimensions.items[dimensionIndex];
      dimensionIndex += 1;
      if (prepared !== undefined) {
        writeDimension(writer, prepared, layerNameById);
      }
    } else {
      writeEntity(writer, entity, context);
    }
  }

  writer.tag(0, "ENDSEC");
}

// Cota (metros) → unidade do desenho, que é a unidade em que o R12 grava x e y.
function elevationInDocumentUnits(elevation: number | undefined, context: ExportContext): number {
  return elevation === undefined ? 0 : convertUnit(elevation, "m", context.document.units);
}

function layerName(entity: CadEntity, layerNameById: Map<string, string>): string {
  return layerNameById.get(entity.layerId) ?? "0";
}

// Escreve o cabecalho comum (tipo, camada e cor opcional) de uma entidade DXF.
function startEntity(writer: DxfWriter, type: string, entity: CadEntity, layerNameById: Map<string, string>): void {
  writer.tag(0, type);
  writer.tag(8, layerName(entity, layerNameById));
  if (entity.lineType !== undefined) {
    writer.tag(6, lineTypeInfo(entity.lineType).dxfName.toUpperCase());
  }
  if (entity.color !== undefined) {
    writer.tag(62, nearestAci(entity.color));
  }
}

function writeEntity(writer: DxfWriter, entity: CadEntity, context: ExportContext): void {
  const { layerNameById } = context;
  switch (entity.type) {
    case "line":
      startEntity(writer, "LINE", entity, layerNameById);
      writer.tag(10, entity.start.x);
      writer.tag(20, -entity.start.y);
      writer.tag(30, 0);
      writer.tag(11, entity.end.x);
      writer.tag(21, -entity.end.y);
      writer.tag(31, 0);
      break;
    case "circle":
      startEntity(writer, "CIRCLE", entity, layerNameById);
      writer.tag(10, entity.center.x);
      writer.tag(20, -entity.center.y);
      writer.tag(30, 0);
      writer.tag(40, entity.radius);
      break;
    case "arc": {
      startEntity(writer, "ARC", entity, layerNameById);
      writer.tag(10, entity.center.x);
      writer.tag(20, -entity.center.y);
      writer.tag(30, 0);
      writer.tag(40, entity.radius);
      const start = entity.clockwise ? -entity.endAngle : -entity.startAngle;
      const end = entity.clockwise ? -entity.startAngle : -entity.endAngle;
      writer.tag(50, toDxfDegrees(start));
      writer.tag(51, toDxfDegrees(end));
      break;
    }
    case "rectangle": {
      writePolyline(writer, entity, layerNameById, rectangleCorners(entity), true);
      break;
    }
    case "point": {
      startEntity(writer, "POINT", entity, layerNameById);
      writer.tag(10, entity.position.x);
      writer.tag(20, -entity.position.y);
      writer.tag(30, elevationInDocumentUnits(entity.elevation, context));

      // O rótulo (nome e cota) vai como TEXT ao lado do ponto.
      for (const label of pointLabelTexts(context.document, entity)) {
        writeEntity(writer, label, context);
      }

      break;
    }
    case "polyline":
      if (entity.filled === true) {
        // Polígono preenchido convexo (seta ou ponto de cota de um bloco): leque de SOLIDs.
        const [first, ...rest] = entity.points;
        for (let index = 0; first !== undefined && index + 1 < rest.length; index += 1) {
          writeSolid(writer, entity, layerNameById, first, rest[index]!, rest[index + 1]!);
        }
      } else {
        writePolyline(writer, entity, layerNameById, entity.points, (entity as PolylineEntity).closed, elevationInDocumentUnits(entity.elevation, context));
      }
      break;
    case "ellipse":
      writePolyline(writer, entity, layerNameById, sampleEllipse(entity), isClosedEllipse(entity));
      break;
    case "spline":
      writePolyline(writer, entity, layerNameById, sampleSpline(entity), (entity as SplineEntity).closed, elevationInDocumentUnits(entity.elevation, context));
      break;
    case "text":
      if (isAttributeDefinition(entity)) {
        writeAttributeDefinition(writer, entity, layerNameById);
      } else {
        writeText(writer, entity, layerNameById);
      }
      break;
    case "block":
      writeInsert(writer, entity, context);
      break;
    case "dimension":
      // No desenho as cotas tem escrita propria (writeDimension); dentro de um bloco vai o desenho delas,
      // como na tela.
      for (const part of dimensionPrimitives(entity, context.document)) {
        writeEntity(writer, part, context);
      }
      break;
    case "hatch": {
      // O R12 não tem HATCH: o contorno vai como polylines e o padrão como as linhas que a tela desenha.
      for (const loop of entity.loops) {
        writePolyline(writer, entity, layerNameById, flattenHatchLoop(loop), true);
      }

      if (entity.fill === "pattern") {
        for (const segment of hatchPatternFill(entity).segments) {
          writeEntity(writer, { id: entity.id, layerId: entity.layerId, type: "line", start: segment.start, end: segment.end, ...(entity.color !== undefined ? { color: entity.color } : {}) }, context);
        }
      }

      break;
    }
    case "image":
      // O R12 não tem IMAGE: o quadro vai como polyline fechada (a imagem se vê no desenho e no DXF R2000/R2018).
      writePolyline(writer, entity, layerNameById, imageCorners(entity), true);
      break;
    default:
      break;
  }
}

// Flags do codigo 70 de ATTDEF e ATTRIB.
function attributeFlags(definition: AttributeDefinitionEntity, invisible: boolean): number {
  const { constant, verify, preset } = definition.attribute;
  return (invisible ? 1 : 0) | (constant === true ? 2 : 0) | (verify === true ? 4 : 0) | (preset === true ? 8 : 0);
}

// Campos de texto comuns a ATTDEF e ATTRIB, posicionados na linha de base como os TEXT.
function writeAttributeText(writer: DxfWriter, text: TextEntity, value: string, tag: string, flags: number, prompt: string | null): void {
  const content = value.replace(/[\r\n]+/g, " ");
  // O layout usa o texto em uma linha so; um valor vazio ainda precisa da ancora.
  const line = textLayout({ ...text, content: content === "" ? tag : content }).lines[0]!;
  const rotation = toDxfDegrees(-(text.rotation ?? 0));
  const horizontal = { left: 0, center: 1, right: 2 }[text.horizontalAlign ?? "left"];

  writePoint(writer, 10, line.origin);
  writer.tag(40, text.height * DXF_TEXT_CAP_RATIO);
  writer.tag(1, encodeDxfText(content));
  if (prompt !== null) {
    writer.tag(3, encodeDxfText(prompt));
  }
  writer.tag(2, encodeDxfText(tag));
  writer.tag(70, flags);
  if (rotation !== 0) {
    writer.tag(50, rotation);
  }
  writer.tag(7, textStyleFor(text.fontFamily).name);
  if (horizontal !== 0) {
    writer.tag(72, horizontal);
    writePoint(writer, 11, line.origin);
  }
}

function writeAttributeDefinition(writer: DxfWriter, entity: AttributeDefinitionEntity, layerNameById: Map<string, string>): void {
  const { tag, prompt, defaultValue, invisible } = entity.attribute;
  startEntity(writer, "ATTDEF", entity, layerNameById);
  writeAttributeText(writer, entity, defaultValue, tag, attributeFlags(entity, invisible === true), prompt ?? "");
}

/**
 * INSERT com um ATTRIB por atributo nao constante (os constantes sao desenhados pela definicao). O INSERT
 * gira no sentido oposto ao do documento porque o Y e invertido; as escalas nao mudam.
 */
function writeInsert(writer: DxfWriter, entity: BlockReferenceEntity, context: ExportContext): void {
  const { document, layerNameById } = context;
  const definition = findBlockDefinition(document.blocks, entity.blockName);
  const name = context.blockNames.get(entity.blockName);

  if (definition === undefined || name === undefined) {
    return;
  }

  const attributes = attributeDefinitions(definition.entities).filter((attribute) => attribute.attribute.constant !== true);

  startEntity(writer, "INSERT", entity, layerNameById);
  if (attributes.length > 0) {
    writer.tag(66, 1);
  }
  writer.tag(2, name);
  writePoint(writer, 10, entity.position);
  writer.tag(41, entity.scaleX ?? 1);
  writer.tag(42, entity.scaleY ?? 1);
  writer.tag(43, 1);
  const rotation = toDxfDegrees(-(entity.rotation ?? 0));
  if (rotation !== 0) {
    writer.tag(50, rotation);
  }

  const embedded = embeddedAnnotationOf(definition);

  if (embedded !== undefined) {
    writer.tag(1001, DXF_ANNOTATION_APP);

    for (const chunk of encodeAnnotationChunks(embedded, 1)) {
      writer.tag(1000, chunk);
    }
  }

  if (attributes.length === 0) {
    return;
  }

  for (const attribute of attributes) {
    const stored = entity.attributes?.[attribute.attribute.tag];
    const text = attributeInDrawing(entity, definition, attribute);
    const invisible = stored?.invisible ?? attribute.attribute.invisible ?? false;

    startEntity(writer, "ATTRIB", text, layerNameById);
    writeAttributeText(writer, text, text.content, attribute.attribute.tag, attributeFlags(attribute, invisible), null);
  }

  writer.tag(0, "SEQEND");
  writer.tag(8, layerName(entity, layerNameById));
}

// POLYLINE R12 (POLYLINE + VERTEX + SEQEND), com Y invertido em cada vertice.
function writePolyline(
  writer: DxfWriter,
  entity: CadEntity,
  layerNameById: Map<string, string>,
  points: ReadonlyArray<Point2D>,
  closed: boolean,
  elevation = 0
): void {
  if (points.length < 2) {
    return;
  }
  const name = layerName(entity, layerNameById);
  const aci = entity.color !== undefined ? nearestAci(entity.color) : null;

  writer.tag(0, "POLYLINE");
  writer.tag(8, name);
  if (aci !== null) {
    writer.tag(62, aci);
  }
  writer.tag(66, 1);
  writer.tag(10, 0);
  writer.tag(20, 0);
  writer.tag(30, elevation);
  writer.tag(70, closed ? 1 : 0);

  for (const point of points) {
    writer.tag(0, "VERTEX");
    writer.tag(8, name);
    writer.tag(10, point.x);
    writer.tag(20, -point.y);
    writer.tag(30, elevation);
  }

  writer.tag(0, "SEQEND");
  writer.tag(8, name);
}

// Fontes da tela com o arquivo TrueType correspondente; as demais usam o nome da familia.
const FONT_FILES: Readonly<Record<string, string>> = {
  arial: "arial.ttf",
  "sans-serif": "arial.ttf",
  serif: "times.ttf",
  "times new roman": "times.ttf",
  monospace: "cour.ttf",
  "courier new": "cour.ttf",
  verdana: "verdana.ttf"
};

function textStyleFor(fontFamily: string | undefined): Readonly<{ name: string; font: string }> {
  const family = (fontFamily ?? "").trim();
  const font = family === "" ? "arial.ttf" : FONT_FILES[family.toLowerCase()] ?? `${family.replace(/[^A-Za-z0-9 _\-]/g, "")}.ttf`;
  if (font === "arial.ttf") {
    return { name: DXF_DEFAULT_TEXT_STYLE, font };
  }
  return { name: `${DXF_TEXT_STYLE_PREFIX}${sanitizeLayerName(family).toUpperCase()}`.slice(0, 31), font };
}

// Todo estilo citado pelo codigo 7 precisa existir na tabela STYLE (inclusive o dos textos dentro de blocos).
function writeTextStyleTable(writer: DxfWriter, document: CadDocument, dimensions: DimensionExport): void {
  const styles = new Map<string, string>();
  const add = (entity: CadEntity): void => {
    if (entity.type === "text") {
      const style = textStyleFor(entity.fontFamily);
      styles.set(style.name, style.font);
    }
  };
  document.entities.forEach(add);
  for (const block of document.blocks ?? []) {
    block.entities.forEach(add);
    // As cotas dentro de blocos saem como o desenho delas, com o texto no estilo padrao.
    if (block.entities.some((entity) => entity.type === "dimension")) {
      styles.set(DXF_DEFAULT_TEXT_STYLE, "arial.ttf");
    }
  }
  if (dimensions.items.length > 0) {
    styles.set(DXF_DEFAULT_TEXT_STYLE, "arial.ttf");
  }
  if (styles.size === 0) {
    return;
  }

  writer.tag(0, "TABLE");
  writer.tag(2, "STYLE");
  writer.tag(70, styles.size);
  for (const [name, font] of styles) {
    writer.tag(0, "STYLE");
    writer.tag(2, name);
    writer.tag(70, 0);
    writer.tag(40, 0); // altura livre
    writer.tag(41, 1); // fator de largura
    writer.tag(50, 0);
    writer.tag(71, 0);
    writer.tag(42, 12 * DXF_TEXT_CAP_RATIO);
    writer.tag(3, font);
    writer.tag(4, "");
  }
  writer.tag(0, "ENDTAB");
}

function writeText(writer: DxfWriter, entity: TextEntity, layerNameById: Map<string, string>): void {
  // O layout do kernel, o mesmo da tela, da o ponto da linha de base de cada linha (rotacao e alinhamento).
  const rotation = toDxfDegrees(-(entity.rotation ?? 0));
  const horizontal = { left: 0, center: 1, right: 2 }[entity.horizontalAlign ?? "left"];
  const style = textStyleFor(entity.fontFamily);

  for (const line of textLayout(entity).lines) {
    if (line.content === "") {
      continue;
    }
    startEntity(writer, "TEXT", entity, layerNameById);
    writePoint(writer, 10, line.origin);
    writer.tag(40, entity.height * DXF_TEXT_CAP_RATIO);
    writer.tag(1, encodeDxfText(`${entity.underline === true ? "%%u" : ""}${line.content}`));
    if (rotation !== 0) {
      writer.tag(50, rotation);
    }
    // O R12 também guarda o fator de largura (41) e a inclinação (51) no TEXT.
    if (entity.widthFactor !== undefined && entity.widthFactor > 0 && entity.widthFactor !== 1) {
      writer.tag(41, entity.widthFactor);
    }
    if (entity.oblique !== undefined && entity.oblique !== 0 && Math.abs(entity.oblique) < 90) {
      writer.tag(51, entity.oblique);
    }
    writer.tag(7, style.name);
    if (horizontal !== 0) {
      writer.tag(72, horizontal);
      writePoint(writer, 11, line.origin);
    }
  }
}

function rectangleCorners(entity: Extract<CadEntity, { type: "rectangle" }>): ReadonlyArray<Point2D> {
  const { x, y, width, height } = entity;
  const corners: Point2D[] = [
    { x, y },
    { x: x + width, y },
    { x: x + width, y: y + height },
    { x, y: y + height }
  ];
  const rotation = entity.rotation ?? 0;
  if (rotation === 0) {
    return corners;
  }
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  return corners.map((corner) => {
    const dx = corner.x - x;
    const dy = corner.y - y;
    return { x: x + dx * cos - dy * sin, y: y + dx * sin + dy * cos };
  });
}

function isClosedEllipse(entity: EllipseEntity): boolean {
  return entity.startAngle === undefined || entity.endAngle === undefined;
}

function sampleEllipse(entity: EllipseEntity): ReadonlyArray<Point2D> {
  const closed = isClosedEllipse(entity);
  const start = entity.startAngle ?? 0;
  const end = entity.endAngle ?? Math.PI * 2;
  const sweep = closed ? Math.PI * 2 : normalizeSweep(end - start);
  const cos = Math.cos(entity.rotation);
  const sin = Math.sin(entity.rotation);
  const points: Point2D[] = [];
  const count = Math.max(8, Math.ceil((Math.abs(sweep) / (Math.PI * 2)) * ELLIPSE_SEGMENTS));
  const steps = closed ? count : count;
  for (let i = 0; i <= steps; i += 1) {
    const t = start + sweep * (i / steps);
    const lx = entity.radiusX * Math.cos(t);
    const ly = entity.radiusY * Math.sin(t);
    points.push({ x: entity.center.x + lx * cos - ly * sin, y: entity.center.y + lx * sin + ly * cos });
  }
  if (closed) {
    points.pop(); // evita duplicar o primeiro ponto; o flag closed fecha a polyline
  }
  return points;
}

function normalizeSweep(sweep: number): number {
  let value = sweep;
  while (value <= 0) {
    value += Math.PI * 2;
  }
  return value;
}

function sampleSpline(entity: SplineEntity): ReadonlyArray<Point2D> {
  const cp = entity.controlPoints;
  if (cp.length < 4) {
    return cp;
  }
  const points: Point2D[] = [];
  for (let segment = 0; segment + 3 < cp.length; segment += 3) {
    const p0 = cp[segment];
    const c1 = cp[segment + 1];
    const c2 = cp[segment + 2];
    const p1 = cp[segment + 3];
    if (p0 === undefined || c1 === undefined || c2 === undefined || p1 === undefined) {
      continue;
    }
    const startI = segment === 0 ? 0 : 1;
    for (let i = startI; i <= BEZIER_SEGMENTS; i += 1) {
      points.push(cubicBezier(p0, c1, c2, p1, i / BEZIER_SEGMENTS));
    }
  }
  return points;
}

function cubicBezier(p0: Point2D, c1: Point2D, c2: Point2D, p1: Point2D, t: number): Point2D {
  const mt = 1 - t;
  const a = mt * mt * mt;
  const b = 3 * mt * mt * t;
  const c = 3 * mt * t * t;
  const d = t * t * t;
  return {
    x: a * p0.x + b * c1.x + c * c2.x + d * p1.x,
    y: a * p0.y + b * c1.y + c * c2.y + d * p1.y
  };
}

// ---------------------------------------------------------------------------------------------------
// Cotas
// ---------------------------------------------------------------------------------------------------

type PreparedStyle = Readonly<{
  name: string;
  textHeight: number;
  arrowSize: number;
  extensionOffset: number;
  extensionOvershoot: number;
  precision: number;
  unitSuffix: string;
  arrowType: DimensionStyle["arrowType"];
  // Fator de milimetros para a unidade exibida (DIMLFAC).
  linearFactor: number;
  // Cores do estilo, que na tela prevalecem sobre a cor da entidade e da camada.
  lineColor: string | undefined;
  textColor: string | undefined;
}>;

type PreparedDimension = Readonly<{
  entity: DimensionEntity;
  blockName: string;
  style: PreparedStyle;
  geometry: DimensionDrawing;
}>;

type DimensionExport = Readonly<{
  items: ReadonlyArray<PreparedDimension>;
  styles: ReadonlyMap<string, PreparedStyle>;
}>;

type Segment = Readonly<{ start: Point2D; end: Point2D }>;

// Desenho de uma cota em coordenadas do mundo, comum aos cinco tipos.
type DimensionDrawing = Readonly<{
  segments: ReadonlyArray<Segment>;
  arc?: Readonly<{ center: Point2D; radius: number; startAngle: number; endAngle: number }>;
  // Cada terminador tem a ponta e um ponto que indica de que lado vem o corpo da seta.
  terminators: ReadonlyArray<Readonly<{ tip: Point2D; toward: Point2D }>>;
  text: string;
  textPosition: Point2D;
  textRotation: number;
}>;

function prepareDimensions(document: CadDocument): DimensionExport {
  const styles = new Map<string, PreparedStyle>();
  const items: PreparedDimension[] = [];
  const linearFactor = convertUnit(1, document.units, document.displayUnit || document.units);

  for (const entity of document.entities) {
    if (entity.type !== "dimension") {
      continue;
    }
    const resolved = resolveDimensionStyle(document, entity);
    const base = {
      textHeight: resolved.textHeight ?? 12,
      arrowSize: resolved.arrowSize ?? 6,
      extensionOffset: resolved.extensionOffset ?? 2,
      extensionOvershoot: resolved.extensionOvershoot ?? 3,
      precision: resolved.precision ?? 2,
      unitSuffix: resolved.unitSuffix ?? " mm",
      arrowType: resolved.arrowType ?? "tick",
      linearFactor: linearFactor * (resolved.linearFactor ?? 1),
      lineColor: resolved.lineColor || resolved.color,
      textColor: resolved.textColor || resolved.lineColor || resolved.color
    };
    // Cotas com as mesmas medidas compartilham o estilo; uma sobrescrita local gera um estilo derivado.
    const key = JSON.stringify(base);
    let style = styles.get(key);
    if (style === undefined) {
      style = { ...base, name: uniqueStyleName(resolved.name, styles) };
      styles.set(key, style);
    }
    items.push({ entity, blockName: `*D${items.length + 1}`, style, geometry: buildDrawing(document, entity, style) });
  }

  return { items, styles };
}

// Nomes de simbolo do R12 tem no maximo 31 caracteres e nao podem repetir.
function uniqueStyleName(name: string, styles: ReadonlyMap<string, PreparedStyle>): string {
  const base = sanitizeLayerName(name || "STANDARD").slice(0, 27).toUpperCase();
  const used = new Set([...styles.values()].map((style) => style.name));
  let candidate = base;
  for (let index = 2; used.has(candidate); index += 1) {
    candidate = `${base}_${index}`;
  }
  return candidate;
}

function buildDrawing(document: CadDocument, entity: DimensionEntity, style: PreparedStyle): DimensionDrawing {
  const docUnit = document.units;
  const displayUnit = document.displayUnit || document.units;

  if (entity.dimensionType === "angular") {
    const geometry = buildAngularDimensionGeometry(entity.definition as AngularDimensionDef, style);
    const { arcStart, arcEnd, startAngle, endAngle } = geometry;
    return {
      segments: [geometry.extensionLine1, geometry.extensionLine2],
      arc: { center: geometry.arcCenter, radius: geometry.radius, startAngle, endAngle },
      // As setas seguem a tangente do arco, apontando para as linhas de extensao.
      terminators: [
        { tip: arcStart, toward: { x: arcStart.x - Math.sin(startAngle), y: arcStart.y + Math.cos(startAngle) } },
        { tip: arcEnd, toward: { x: arcEnd.x + Math.sin(endAngle), y: arcEnd.y - Math.cos(endAngle) } }
      ],
      text: entity.textOverride || geometry.formattedText,
      textPosition: geometry.textPosition,
      textRotation: geometry.textRotation
    };
  }

  const geometry =
    entity.dimensionType === "linear"
      ? buildLinearDimensionGeometry(entity.definition as LinearDimensionDef, style, docUnit, displayUnit)
      : entity.dimensionType === "aligned"
        ? buildAlignedDimensionGeometry(entity.definition as AlignedDimensionDef, style, docUnit, displayUnit)
        : entity.dimensionType === "radius"
          ? buildRadiusDimensionGeometry(entity.definition as RadiusDimensionDef, style, docUnit, displayUnit)
          : buildDiameterDimensionGeometry(entity.definition as RadiusDimensionDef, style, docUnit, displayUnit);
  const { start, end } = geometry.dimensionLine;

  return {
    segments: [geometry.extensionLine1, geometry.extensionLine2, geometry.dimensionLine, geometry.leaderLine].filter(
      (segment): segment is Segment => segment !== undefined
    ),
    terminators:
      entity.dimensionType === "radius"
        ? [{ tip: end, toward: start }]
        : [
            { tip: start, toward: end },
            { tip: end, toward: start }
          ],
    text: entity.textOverride || geometry.formattedText,
    textPosition: geometry.textPosition,
    textRotation: geometry.textRotation
  };
}

// Acentos do Latin-1 vao como estao (o arquivo e gravado em ANSI_1252, ver encodeDxfBytes); diametro, grau e
// mais-menos usam os codigos do AutoCAD e o que esta fora da pagina de codigo vira \\U+XXXX.
function encodeDxfText(text: string): string {
  return text
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\^/g, "^ ")
    .replace(/\u00d8/g, "%%c")
    .replace(/\u00b0/g, "%%d")
    .replace(/\u00b1/g, "%%p")
    .replace(/[^\x20-\x7e\xa0-\xff]/g, (char) => `\\U+${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`);
}

// Bytes do arquivo: um por caractere, como manda o $DWGCODEPAGE ANSI_1252 declarado no cabecalho.
export function encodeDxfBytes(dxf: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(dxf.length);
  for (let index = 0; index < dxf.length; index += 1) {
    const code = dxf.charCodeAt(index);
    bytes[index] = code <= 0xff ? code : 0x3f;
  }
  return bytes;
}

function writePoint(writer: DxfWriter, code: number, point: Point2D): void {
  writer.tag(code, point.x);
  writer.tag(code + 10, -point.y);
  writer.tag(code + 20, 0);
}

function writeDimensionStyleTable(writer: DxfWriter, dimensions: DimensionExport): void {
  if (dimensions.styles.size === 0) {
    return;
  }
  writer.tag(0, "TABLE");
  writer.tag(2, "DIMSTYLE");
  writer.tag(70, dimensions.styles.size);

  for (const style of dimensions.styles.values()) {
    writer.tag(0, "DIMSTYLE");
    writer.tag(2, style.name);
    writer.tag(70, 0);
    writer.tag(3, encodeDxfText(style.unitSuffix)); // DIMPOST
    writer.tag(40, 1); // DIMSCALE
    writer.tag(41, style.arrowType === "none" ? 0 : style.arrowSize); // DIMASZ
    writer.tag(42, style.extensionOffset); // DIMEXO
    writer.tag(44, style.extensionOvershoot); // DIMEXE
    writer.tag(140, style.textHeight * DXF_TEXT_CAP_RATIO); // DIMTXT: altura das maiusculas
    writer.tag(142, style.arrowType === "tick" ? style.arrowSize * 0.5 : 0); // DIMTSZ > 0 usa marcas
    writer.tag(144, style.linearFactor); // DIMLFAC
    writer.tag(147, style.textHeight * 0.1); // DIMGAP
    if (style.lineColor !== undefined) {
      writer.tag(176, nearestAci(style.lineColor)); // DIMCLRD
      writer.tag(177, nearestAci(style.lineColor)); // DIMCLRE
    }
    if (style.textColor !== undefined) {
      writer.tag(178, nearestAci(style.textColor)); // DIMCLRT
    }
    writer.tag(73, 0); // DIMTIH: texto alinhado a linha de cota
    writer.tag(74, 0); // DIMTOH
    writer.tag(77, 0); // DIMTAD: texto centrado na linha, como na tela
    writer.tag(78, 0); // DIMZIN: mantem os zeros a direita
  }

  writer.tag(0, "ENDTAB");
}

function writeBlocks(writer: DxfWriter, context: ExportContext, dimensions: DimensionExport): void {
  const { document, layerNameById } = context;
  const definitions = document.blocks ?? [];
  if (dimensions.items.length === 0 && definitions.length === 0) {
    return;
  }
  writer.tag(0, "SECTION");
  writer.tag(2, "BLOCKS");

  // Dentro do bloco, a camada base vira a "0", que no CAD herda a camada da insercao.
  const inside: ExportContext = { ...context, layerNameById: new Map(layerNameById).set("layer_0", "0").set("", "0") };

  for (const block of definitions) {
    writeBlockDefinition(writer, block, inside);
  }

  for (const item of dimensions.items) {
    writer.tag(0, "BLOCK");
    writer.tag(8, "0");
    writer.tag(2, item.blockName);
    writer.tag(70, 1); // bloco anonimo
    writePoint(writer, 10, { x: 0, y: 0 });
    writer.tag(3, item.blockName);
    writeDimensionDrawing(writer, item, layerNameById);
    writer.tag(0, "ENDBLK");
    writer.tag(8, "0");
  }

  writer.tag(0, "ENDSEC");
}

function writeBlockDefinition(writer: DxfWriter, block: BlockDefinition, context: ExportContext): void {
  const name = context.blockNames.get(block.name)!;
  const hasAttributes = attributeDefinitions(block.entities).some((entity) => entity.attribute.constant !== true);

  writer.tag(0, "BLOCK");
  writer.tag(8, "0");
  writer.tag(2, name);
  writer.tag(70, hasAttributes ? 2 : 0);
  writePoint(writer, 10, block.basePoint);
  writer.tag(3, name);
  for (const entity of block.entities) {
    writeEntity(writer, entity, context);
  }
  writer.tag(0, "ENDBLK");
  writer.tag(8, "0");
}

// A cota com a cor de linha do estilo, quando ha; sem ela vale a cor da entidade ou da camada.
function withColor(entity: DimensionEntity, color: string | undefined): DimensionEntity {
  return color === undefined ? entity : { ...entity, color };
}

function writeDimensionDrawing(writer: DxfWriter, item: PreparedDimension, layerNameById: Map<string, string>): void {
  const { style, geometry } = item;
  const entity = withColor(item.entity, style.lineColor);

  // Na tela o fundo do texto encobre as linhas; o DXF nao tem essa mascara, entao elas sao interrompidas.
  const padding = style.textHeight * 0.1;
  const textBox = {
    center: geometry.textPosition,
    width: estimateTextLineWidth(geometry.text, style.textHeight) + padding * 2,
    height: style.textHeight + padding * 2,
    rotation: geometry.textRotation
  };

  for (const segment of geometry.segments.flatMap((line) => clipSegmentOutsideBox(line, textBox))) {
    startEntity(writer, "LINE", entity, layerNameById);
    writePoint(writer, 10, segment.start);
    writePoint(writer, 11, segment.end);
  }

  if (geometry.arc !== undefined) {
    // O kernel percorre o arco com angulo crescente no mundo; com o Y invertido o DXF vai do fim ao inicio.
    startEntity(writer, "ARC", entity, layerNameById);
    writePoint(writer, 10, geometry.arc.center);
    writer.tag(40, geometry.arc.radius);
    writer.tag(50, toDxfDegrees(-geometry.arc.endAngle));
    writer.tag(51, toDxfDegrees(-geometry.arc.startAngle));
  }

  for (const terminator of geometry.terminators) {
    writeTerminator(writer, item, layerNameById, terminator.tip, terminator.toward);
  }

  startEntity(writer, "TEXT", withColor(entity, style.textColor), layerNameById);
  writePoint(writer, 10, geometry.textPosition);
  writer.tag(40, style.textHeight * DXF_TEXT_CAP_RATIO);
  writer.tag(7, DXF_DEFAULT_TEXT_STYLE);
  writer.tag(1, encodeDxfText(geometry.text));
  writer.tag(50, toDxfDegrees(-geometry.textRotation));
  writer.tag(72, 1); // centralizado na horizontal
  writePoint(writer, 11, geometry.textPosition);
  writer.tag(73, 2); // centralizado na vertical
}

// Mesmas medidas dos terminadores desenhados na tela (marca, seta cheia, seta aberta ou ponto).
function writeTerminator(
  writer: DxfWriter,
  item: PreparedDimension,
  layerNameById: Map<string, string>,
  tip: Point2D,
  toward: Point2D
): void {
  const { style } = item;
  const entity = withColor(item.entity, style.lineColor);
  const { arrowType, arrowSize } = style;
  const line = (start: Point2D, end: Point2D): void => {
    startEntity(writer, "LINE", entity, layerNameById);
    writePoint(writer, 10, start);
    writePoint(writer, 11, end);
  };

  if (arrowType === "none") {
    return;
  }
  if (arrowType === "tick") {
    const half = arrowSize * 0.5;
    line({ x: tip.x - half, y: tip.y + half }, { x: tip.x + half, y: tip.y - half });
    return;
  }
  if (arrowType === "dot") {
    writeDot(writer, entity, layerNameById, tip, arrowSize * 0.25);
    return;
  }

  const length = Math.hypot(toward.x - tip.x, toward.y - tip.y);
  if (length === 0) {
    return;
  }
  const nx = (toward.x - tip.x) / length;
  const ny = (toward.y - tip.y) / length;
  const halfWidth = arrowSize * 0.3;
  const left = { x: tip.x + nx * arrowSize - ny * halfWidth, y: tip.y + ny * arrowSize + nx * halfWidth };
  const right = { x: tip.x + nx * arrowSize + ny * halfWidth, y: tip.y + ny * arrowSize - nx * halfWidth };

  if (arrowType === "open") {
    line(left, tip);
    line(tip, right);
    return;
  }

  writeSolid(writer, entity, layerNameById, tip, left, right);
}

// SOLID triangular: o quarto canto repete o terceiro.
function writeSolid(writer: DxfWriter, entity: CadEntity, layerNameById: Map<string, string>, a: Point2D, b: Point2D, c: Point2D): void {
  startEntity(writer, "SOLID", entity, layerNameById);
  writePoint(writer, 10, a);
  writePoint(writer, 11, b);
  writePoint(writer, 12, c);
  writePoint(writer, 13, c);
}

// Ponto cheio como o "donut" do AutoCAD: polyline de dois arcos de 180 graus com largura igual ao raio.
function writeDot(
  writer: DxfWriter,
  entity: CadEntity,
  layerNameById: Map<string, string>,
  center: Point2D,
  radius: number
): void {
  startEntity(writer, "POLYLINE", entity, layerNameById);
  writer.tag(66, 1);
  writePoint(writer, 10, { x: 0, y: 0 });
  writer.tag(70, 1);
  writer.tag(40, radius);
  writer.tag(41, radius);
  for (const x of [center.x - radius / 2, center.x + radius / 2]) {
    writer.tag(0, "VERTEX");
    writer.tag(8, layerName(entity, layerNameById));
    writePoint(writer, 10, { x, y: center.y });
    writer.tag(42, 1); // bulge: meia circunferencia
  }
  writer.tag(0, "SEQEND");
  writer.tag(8, layerName(entity, layerNameById));
}

// A entidade DIMENSION: pontos de definicao por tipo e a referencia ao bloco anonimo com o desenho.
function writeDimension(writer: DxfWriter, item: PreparedDimension, layerNameById: Map<string, string>): void {
  const { entity, style, geometry, blockName } = item;
  // Tipo do codigo 70: 0 linear, 1 alinhada, 3 diametro, 4 raio, 5 angular por tres pontos.
  const typeCode = { linear: 0, aligned: 1, diameter: 3, radius: 4, angular: 5 }[entity.dimensionType];
  const userText = entity.dimensionType === "radius" || entity.dimensionType === "diameter" ? 128 : 0;
  const dimensionLine = geometry.segments[entity.dimensionType === "linear" || entity.dimensionType === "aligned" ? 2 : 0];

  startEntity(writer, "DIMENSION", withColor(entity, style.lineColor), layerNameById);
  writer.tag(2, blockName);

  if (entity.dimensionType === "angular") {
    const def = entity.definition as AngularDimensionDef;
    writePoint(writer, 10, def.arcPoint);
  } else if (entity.dimensionType === "radius") {
    writePoint(writer, 10, (entity.definition as RadiusDimensionDef).center);
  } else {
    // Linear/alinhada: ponto da linha de cota junto a segunda extensao. Diametro: extremo oposto ao codigo 15.
    writePoint(writer, 10, dimensionLine!.end);
  }

  writePoint(writer, 11, geometry.textPosition);
  writer.tag(70, typeCode + userText);
  // Sem sobrescrita, o codigo 1 fica ausente e o CAD de destino mostra a medida calculada.
  if (entity.textOverride) {
    writer.tag(1, encodeDxfText(entity.textOverride));
  }
  writer.tag(3, style.name);

  if (entity.dimensionType === "linear" || entity.dimensionType === "aligned") {
    const def = entity.definition as AlignedDimensionDef;
    writePoint(writer, 13, def.firstPoint);
    writePoint(writer, 14, def.secondPoint);
    if (entity.dimensionType === "linear") {
      // A orientacao (inclusive a automatica) sai da linha de cota calculada.
      const horizontal = dimensionLine!.start.y === dimensionLine!.end.y;
      writer.tag(50, horizontal ? 0 : 90);
    }
  } else if (entity.dimensionType === "angular") {
    const def = entity.definition as AngularDimensionDef;
    writePoint(writer, 13, def.firstPoint);
    writePoint(writer, 14, def.secondPoint);
    writePoint(writer, 15, def.vertex);
  } else {
    // Raio: ponto sobre o circulo, na direcao da guia. Diametro: primeiro extremo da corda.
    writePoint(writer, 15, entity.dimensionType === "radius" ? dimensionLine!.end : dimensionLine!.start);
    const def = entity.definition as RadiusDimensionDef;
    writer.tag(40, Math.max(0, Math.hypot(def.leaderEndPoint.x - def.center.x, def.leaderEndPoint.y - def.center.y) - def.radius));
  }
}
