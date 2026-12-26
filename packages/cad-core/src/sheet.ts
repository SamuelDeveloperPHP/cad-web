import { convertUnit, type Point2D } from "@cad-web/cad-geometry";
import {
  createAttributeValues,
  type BlockDefinition,
  type BlockReferenceEntity,
  type CadCommand,
  type CadDocument,
  type CadEntity,
  type CadLayer
} from "./index";
import { millimetersToThickness } from "./lineTypes";

/**
 * Folha de desenho: moldura, margens, marcas de centro e legenda (selo) como um bloco com atributos. A folha é
 * desenhada em milímetros de papel e inserida na escala de plotagem do desenho (a folha A1 em 1:50 mede
 * 29 700 × 42 050 no desenho); os campos da legenda são atributos de bloco, editados como os de qualquer bloco
 * (duplo clique, EATTEDIT, ATTEXT). Tudo é função pura do kernel, e a inserção é um único comando com desfazer.
 *
 * Medidas: formatos A0–A4 (NBR 10068: margem esquerda 25 mm, demais 10 mm em A0/A1 e 7 mm nos outros, moldura
 * mais grossa nos formatos maiores) e legenda no canto inferior direito (NBR 10582: 178 mm de largura, 175 mm no A4).
 * As marcas de centro e a divisão interna dos campos seguem a prática corrente de escritório. Marcas de dobra
 * (NBR 13142) não são geradas.
 */

export type SheetFormat = "A0" | "A1" | "A2" | "A3" | "A4";
export type SheetOrientation = "landscape" | "portrait";

export type SheetFormatSpec = Readonly<{
  id: SheetFormat;
  // Lado maior e lado menor em mm.
  long: number;
  short: number;
  marginLeft: number;
  margin: number;
  // Espessura da linha da moldura em mm.
  frameWidthMm: number;
  legendWidth: number;
}>;

export const SHEET_FORMATS: ReadonlyArray<SheetFormatSpec> = Object.freeze([
  { id: "A0", long: 1189, short: 841, marginLeft: 25, margin: 10, frameWidthMm: 1.4, legendWidth: 178 },
  { id: "A1", long: 841, short: 594, marginLeft: 25, margin: 10, frameWidthMm: 1.0, legendWidth: 178 },
  { id: "A2", long: 594, short: 420, marginLeft: 25, margin: 7, frameWidthMm: 0.7, legendWidth: 178 },
  { id: "A3", long: 420, short: 297, marginLeft: 25, margin: 7, frameWidthMm: 0.7, legendWidth: 178 },
  { id: "A4", long: 297, short: 210, marginLeft: 25, margin: 7, frameWidthMm: 0.5, legendWidth: 175 }
] as const);

export function isSheetFormat(value: unknown): value is SheetFormat {
  return SHEET_FORMATS.some((format) => format.id === value);
}

export function sheetFormatSpec(format: SheetFormat): SheetFormatSpec {
  return SHEET_FORMATS.find((candidate) => candidate.id === format)!;
}

export const MAX_SHEET_REVISION_ROWS = 10;

export type SheetOptions = Readonly<{
  format: SheetFormat;
  orientation: SheetOrientation;
  // Linhas da tabela de revisões acima da legenda (0 = sem tabela).
  revisionRows?: number;
}>;

// Campos da legenda, na ordem em que o diálogo de atributos os pergunta.
export const SHEET_FIELDS = Object.freeze([
  { tag: "EMPRESA", label: "Empresa" },
  { tag: "DISCIPLINA", label: "Disciplina" },
  { tag: "PROJETO", label: "Projeto / obra" },
  { tag: "CLIENTE", label: "Cliente" },
  { tag: "TITULO", label: "Título do desenho" },
  { tag: "DESENHO", label: "Desenho nº" },
  { tag: "REVISAO", label: "Revisão" },
  { tag: "FOLHA", label: "Folha" },
  { tag: "ESCALA", label: "Escala" },
  { tag: "DATA", label: "Data" },
  { tag: "DESENHISTA", label: "Desenhista" },
  { tag: "PROJETISTA", label: "Projetista" },
  { tag: "RESPONSAVEL", label: "Responsável técnico" }
] as const);

export type SheetFieldTag = (typeof SHEET_FIELDS)[number]["tag"];
// Valores dos campos (e das linhas de revisão: REV_1, DATA_1, DESC_1, POR_1…) pelo identificador do atributo.
export type SheetFields = Readonly<Record<string, string>>;

// Camadas que a folha usa; entram no desenho se ainda não existirem.
export const SHEET_FRAME_LAYER_ID = "layer_moldura";
export const SHEET_TEXT_LAYER_ID = "layer_textos";

export function sheetLayers(): ReadonlyArray<CadLayer> {
  return [
    { id: SHEET_FRAME_LAYER_ID, name: "MOLDURA", color: "#ffffff", visible: true, locked: false, order: 0, lineThickness: millimetersToThickness(0.7) },
    { id: SHEET_TEXT_LAYER_ID, name: "TEXTOS", color: "#ffffff", visible: true, locked: false, order: 0, lineThickness: millimetersToThickness(0.25) }
  ];
}

function revisionRowCount(options: SheetOptions): number {
  return Math.max(0, Math.min(MAX_SHEET_REVISION_ROWS, Math.floor(options.revisionRows ?? 0)));
}

/** Nome da definição de bloco da folha (um por formato, orientação e tabela de revisões). */
export function sheetBlockName(options: SheetOptions): string {
  const rows = revisionRowCount(options);
  return `FOLHA_${options.format}_${options.orientation === "landscape" ? "H" : "V"}${rows > 0 ? `_R${rows}` : ""}`;
}

/** Tamanho da folha em mm de papel, na orientação pedida. */
export function sheetSize(options: SheetOptions): Readonly<{ width: number; height: number }> {
  const spec = sheetFormatSpec(options.format);
  return options.orientation === "landscape" ? { width: spec.long, height: spec.short } : { width: spec.short, height: spec.long };
}

/** Área útil dentro da moldura, em mm de papel, com a origem no canto inferior esquerdo da folha e Y para cima. */
export function sheetFrameArea(options: SheetOptions): Readonly<{ left: number; bottom: number; width: number; height: number }> {
  const spec = sheetFormatSpec(options.format);
  const { width, height } = sheetSize(options);

  return { left: spec.marginLeft, bottom: spec.margin, width: width - spec.marginLeft - spec.margin, height: height - 2 * spec.margin };
}

type LegendCell = Readonly<{ tag: SheetFieldTag; label: string; width: number; size: number; bold?: boolean }>;
type LegendRow = Readonly<{ height: number; cells: ReadonlyArray<LegendCell> }>;

// Grade da legenda em mm para 178 mm de largura (reduzida proporcionalmente no A4).
const LEGEND_ROWS: ReadonlyArray<LegendRow> = [
  { height: 12, cells: [{ tag: "EMPRESA", label: "EMPRESA", width: 110, size: 3.5 }, { tag: "DISCIPLINA", label: "DISCIPLINA", width: 68, size: 3.5 }] },
  { height: 12, cells: [{ tag: "PROJETO", label: "PROJETO / OBRA", width: 110, size: 3.5 }, { tag: "CLIENTE", label: "CLIENTE", width: 68, size: 3.5 }] },
  { height: 14, cells: [{ tag: "TITULO", label: "TÍTULO DO DESENHO", width: 178, size: 5, bold: true }] },
  {
    height: 12,
    cells: [
      { tag: "DESENHO", label: "DESENHO Nº", width: 50, size: 3.5 },
      { tag: "REVISAO", label: "REV.", width: 18, size: 3.5 },
      { tag: "FOLHA", label: "FOLHA", width: 22, size: 3.5 },
      { tag: "ESCALA", label: "ESCALA", width: 28, size: 3.5 },
      { tag: "DATA", label: "DATA", width: 60, size: 3.5 }
    ]
  },
  {
    height: 12,
    cells: [
      { tag: "DESENHISTA", label: "DESENHISTA", width: 59, size: 3.5 },
      { tag: "PROJETISTA", label: "PROJETISTA", width: 59, size: 3.5 },
      { tag: "RESPONSAVEL", label: "RESPONSÁVEL TÉCNICO", width: 60, size: 3.5 }
    ]
  }
];

const LEGEND_BASE_WIDTH = 178;
const REVISION_HEADER_HEIGHT = 5;
const REVISION_ROW_HEIGHT = 6;
const REVISION_COLUMNS = [
  { key: "REV", label: "REV.", width: 12 },
  { key: "DATA", label: "DATA", width: 24 },
  { key: "DESC", label: "DESCRIÇÃO", width: 104 },
  { key: "POR", label: "POR", width: 38 }
] as const;
const LABEL_HEIGHT = 1.8;
const CENTER_MARK = 10;

/** Altura da legenda em mm de papel. */
export const SHEET_LEGEND_HEIGHT = LEGEND_ROWS.reduce((total, row) => total + row.height, 0);

/**
 * A definição de bloco da folha. As coordenadas são em mm de papel, com Y para baixo como o resto do documento;
 * o ponto base é o canto inferior esquerdo da folha, então a inserção coloca esse canto no ponto escolhido.
 */
export function createSheetDefinition(options: SheetOptions, layerIds: Readonly<{ frame: string; text: string }> = { frame: SHEET_FRAME_LAYER_ID, text: SHEET_TEXT_LAYER_ID }): BlockDefinition {
  const spec = sheetFormatSpec(options.format);
  const { width, height } = sheetSize(options);
  const entities: CadEntity[] = [];
  let counter = 0;
  const nextId = () => `sheet_${(counter += 1)}`;
  const thick = (mm: number) => millimetersToThickness(mm);
  const line = (x1: number, y1: number, x2: number, y2: number, mm: number, layerId = layerIds.frame) => {
    entities.push({ id: nextId(), layerId, type: "line", start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, lineThickness: thick(mm) });
  };
  const rect = (x: number, y: number, w: number, h: number, mm: number) => {
    entities.push({ id: nextId(), layerId: layerIds.frame, type: "rectangle", x, y, width: w, height: h, lineThickness: thick(mm) });
  };
  const label = (text: string, x: number, y: number, size: number) => {
    entities.push({ id: nextId(), layerId: layerIds.text, type: "text", position: { x, y }, content: text, height: size, horizontalAlign: "left", verticalAlign: "top" });
  };
  const attribute = (tag: string, prompt: string, x: number, y: number, size: number, bold = false) => {
    entities.push({
      id: nextId(),
      layerId: layerIds.text,
      type: "text",
      position: { x, y },
      content: tag,
      height: size,
      horizontalAlign: "left",
      verticalAlign: "bottom",
      ...(bold ? { bold: true } : {}),
      attribute: { tag, prompt, defaultValue: "" }
    });
  };

  // Borda da folha (linha estreita) e moldura (espessura do formato).
  rect(0, 0, width, height, 0.25);
  rect(spec.marginLeft, spec.margin, width - spec.marginLeft - spec.margin, height - 2 * spec.margin, spec.frameWidthMm);

  // Marcas de centro: um traço no meio de cada lado da folha, atravessando a margem.
  const middleX = width / 2;
  const middleY = height / 2;
  line(middleX, 0, middleX, CENTER_MARK / 2 + spec.margin / 2, 0.5);
  line(middleX, height, middleX, height - CENTER_MARK / 2 - spec.margin / 2, 0.5);
  line(0, middleY, CENTER_MARK / 2 + spec.marginLeft / 2, middleY, 0.5);
  line(width, middleY, width - CENTER_MARK / 2 - spec.margin / 2, middleY, 0.5);

  // Legenda no canto inferior direito, dentro da moldura.
  const factor = spec.legendWidth / LEGEND_BASE_WIDTH;
  const legendRight = width - spec.margin;
  const legendBottom = height - spec.margin;
  const legendLeft = legendRight - spec.legendWidth;
  const legendTop = legendBottom - SHEET_LEGEND_HEIGHT;

  rect(legendLeft, legendTop, spec.legendWidth, SHEET_LEGEND_HEIGHT, 0.5);

  let rowTop = legendTop;

  LEGEND_ROWS.forEach((row, rowIndex) => {
    if (rowIndex > 0) {
      line(legendLeft, rowTop, legendRight, rowTop, 0.25);
    }

    let cellLeft = legendLeft;

    row.cells.forEach((cell, cellIndex) => {
      const cellWidth = cell.width * factor;

      if (cellIndex > 0) {
        line(cellLeft, rowTop, cellLeft, rowTop + row.height, 0.25);
      }

      label(cell.label, cellLeft + 1, rowTop + 0.8, LABEL_HEIGHT);
      attribute(cell.tag, SHEET_FIELDS.find((field) => field.tag === cell.tag)?.label ?? cell.tag, cellLeft + 1.5, rowTop + row.height - 1.2, cell.size, cell.bold === true);
      cellLeft += cellWidth;
    });

    rowTop += row.height;
  });

  // Tabela de revisões acima da legenda: cabeçalho e as linhas pedidas (REV_n, DATA_n, DESC_n, POR_n).
  const revisions = revisionRowCount(options);

  if (revisions > 0) {
    const tableHeight = REVISION_HEADER_HEIGHT + revisions * REVISION_ROW_HEIGHT;
    const tableTop = legendTop - tableHeight;

    rect(legendLeft, tableTop, spec.legendWidth, tableHeight, 0.5);
    line(legendLeft, tableTop + REVISION_HEADER_HEIGHT, legendRight, tableTop + REVISION_HEADER_HEIGHT, 0.25);

    for (let row = 1; row < revisions; row += 1) {
      const y = tableTop + REVISION_HEADER_HEIGHT + row * REVISION_ROW_HEIGHT;
      line(legendLeft, y, legendRight, y, 0.25);
    }

    let columnLeft = legendLeft;

    REVISION_COLUMNS.forEach((column, columnIndex) => {
      const columnWidth = column.width * factor;

      if (columnIndex > 0) {
        line(columnLeft, tableTop, columnLeft, legendTop, 0.25);
      }

      label(column.label, columnLeft + 1, tableTop + 1.5, LABEL_HEIGHT);

      for (let row = 1; row <= revisions; row += 1) {
        const rowBottom = tableTop + REVISION_HEADER_HEIGHT + row * REVISION_ROW_HEIGHT;
        attribute(`${column.key}_${row}`, `${column.label} ${row}`, columnLeft + 1, rowBottom - 1.3, 2.5);
      }

      columnLeft += columnWidth;
    });
  }

  return { name: sheetBlockName(options), basePoint: { x: 0, y: height }, entities };
}

/** A folha de um template: formato, orientação, tabela de revisões e os campos fixos da legenda (empresa, disciplina...). */
export type TemplateSheet = Readonly<{
  format: SheetFormat;
  orientation: SheetOrientation;
  revisionRows?: number;
  fields?: SheetFields;
}>;

/** Lê o nome de uma definição de folha (FOLHA_A1_H_R3); devolve null se o nome não for de folha. */
export function parseSheetBlockName(name: string): SheetOptions | null {
  const match = /^FOLHA_(A[0-4])_([HV])(?:_R(\d{1,2}))?$/.exec(name);

  if (match === null || !isSheetFormat(match[1])) {
    return null;
  }

  const rows = match[3] === undefined ? 0 : Number(match[3]);
  return { format: match[1], orientation: match[2] === "H" ? "landscape" : "portrait", ...(rows > 0 ? { revisionRows: rows } : {}) };
}

/** A primeira inserção de folha do desenho, com as opções da definição e os valores da legenda. */
export function findSheetReference(document: Pick<CadDocument, "entities" | "blocks">): Readonly<{ reference: BlockReferenceEntity; options: SheetOptions; fields: SheetFields }> | null {
  for (const entity of document.entities) {
    if (entity.type !== "block") continue;
    const options = parseSheetBlockName(entity.blockName);
    if (options === null) continue;
    const fields = Object.fromEntries(Object.entries(entity.attributes ?? {}).flatMap(([tag, stored]) => (stored.value !== undefined ? [[tag, stored.value]] : [])));
    return { reference: entity, options, fields };
  }

  return null;
}

export type AddSheetOptions = SheetOptions & Readonly<{
  // Id da inserção (o chamador garante a unicidade).
  id: string;
  // Denominador da escala de plotagem (50 = 1:50); a folha é inserida nessa escala.
  plotScale?: number;
  // Canto inferior esquerdo da folha no desenho; padrão: a origem.
  position?: Point2D;
  fields?: SheetFields;
}>;

export type AddSheetResult = Readonly<{ document: CadDocument; referenceId: string }>;

/**
 * Acrescenta a folha ao desenho: a definição (se ainda não houver), as camadas MOLDURA e TEXTOS (se faltarem) e uma
 * inserção na escala de plotagem, já com os campos da legenda preenchidos. A escala da folha leva em conta a
 * unidade do desenho (a folha é desenhada em mm).
 */
export function addSheetToDocument(document: CadDocument, options: AddSheetOptions): AddSheetResult {
  const blocks = document.blocks ?? [];
  const layers = [...document.layers];
  const idOf = (name: string, fallback: string): string => layers.find((layer) => layer.name.toLowerCase() === name.toLowerCase() || layer.id === fallback)?.id ?? fallback;

  for (const layer of sheetLayers()) {
    if (!layers.some((candidate) => candidate.id === layer.id || candidate.name.toLowerCase() === layer.name.toLowerCase())) {
      layers.push({ ...layer, order: layers.length });
    }
  }

  // As camadas da folha podem já existir no desenho com outro id (mesmo nome): a definição usa as do desenho.
  const frameLayerId = idOf("MOLDURA", SHEET_FRAME_LAYER_ID);
  const definition = createSheetDefinition(options, { frame: frameLayerId, text: idOf("TEXTOS", SHEET_TEXT_LAYER_ID) });
  const known = blocks.find((block) => block.name === definition.name);
  const usable = known ?? definition;

  const scale = (options.plotScale !== undefined && options.plotScale > 0 && Number.isFinite(options.plotScale) ? options.plotScale : 1) * convertUnit(1, "mm", document.units);
  const attributes = createAttributeValues(usable, options.fields ?? {});
  const reference: BlockReferenceEntity = {
    id: options.id,
    layerId: frameLayerId,
    type: "block",
    blockName: usable.name,
    position: options.position ?? { x: 0, y: 0 },
    scaleX: scale,
    scaleY: scale,
    ...(attributes !== undefined ? { attributes } : {})
  };

  return {
    document: {
      ...document,
      layers,
      blocks: known === undefined ? [...blocks, definition] : blocks,
      entities: [...document.entities, reference]
    },
    referenceId: options.id
  };
}

/** Insere a folha no desenho aberto num único comando; o desfazer remove a inserção, a definição e as camadas novas. */
export class InsertSheetCommand implements CadCommand {
  readonly type = "InsertSheetCommand";
  readonly description: string;
  private before: Pick<CadDocument, "layers" | "blocks" | "entities"> | null = null;

  constructor(readonly options: AddSheetOptions) {
    this.description = `Inserts the ${options.format} sheet.`;
  }

  get id(): string {
    return `cmd_insert_sheet_${this.options.id}`;
  }

  execute(document: CadDocument): CadDocument {
    this.before = { layers: document.layers, entities: document.entities, ...(document.blocks !== undefined ? { blocks: document.blocks } : {}) };
    return addSheetToDocument(document, this.options).document;
  }

  undo(document: CadDocument): CadDocument {
    if (this.before === null) {
      return document;
    }

    const { blocks: _blocks, ...rest } = document;
    const restored: CadDocument = { ...rest, layers: this.before.layers, entities: this.before.entities };

    return this.before.blocks !== undefined ? { ...restored, blocks: this.before.blocks } : restored;
  }
}
