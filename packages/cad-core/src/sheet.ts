import { convertUnit, type BoundingBox, type Point2D } from "@cad-web/cad-geometry";
import {
  attributeDefinitions,
  createAttributeValues,
  entityBoundingBox,
  findBlockDefinition,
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
 * A legenda identifica o desenho (empresa, projeto, local, título, número, escala, unidade) e o responsável técnico
 * (nome, registro no CREA ou CAU e ART ou RRT), e pode levar o símbolo do método de projeção (NBR 10067).
 * Folhas criadas antes desses campos continuam válidas e são convertidas por `UpgradeSheetsCommand`.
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
  // A0–A3 são dobradas até o A4; o A4 já é o formato final e não tem marcas de dobra.
  foldable: boolean;
}>;

export const SHEET_FORMATS: ReadonlyArray<SheetFormatSpec> = Object.freeze([
  { id: "A0", long: 1189, short: 841, marginLeft: 25, margin: 10, frameWidthMm: 1.4, legendWidth: 178, foldable: true },
  { id: "A1", long: 841, short: 594, marginLeft: 25, margin: 10, frameWidthMm: 1.0, legendWidth: 178, foldable: true },
  { id: "A2", long: 594, short: 420, marginLeft: 25, margin: 7, frameWidthMm: 0.7, legendWidth: 178, foldable: true },
  { id: "A3", long: 420, short: 297, marginLeft: 25, margin: 7, frameWidthMm: 0.7, legendWidth: 178, foldable: true },
  { id: "A4", long: 297, short: 210, marginLeft: 25, margin: 7, frameWidthMm: 0.5, legendWidth: 175, foldable: false }
] as const);

export function isSheetFormat(value: unknown): value is SheetFormat {
  return SHEET_FORMATS.some((format) => format.id === value);
}

export function sheetFormatSpec(format: SheetFormat): SheetFormatSpec {
  return SHEET_FORMATS.find((candidate) => candidate.id === format)!;
}

export const MAX_SHEET_REVISION_ROWS = 10;

/**
 * Marcas de dobra (cópia dobrada até o A4, como no dobramento da NBR 13142): dobras verticais de `vertical` mm a
 * partir do lado direito (o da legenda), horizontais de `horizontal` mm a partir de baixo e, em A0/A1/A2, o canto
 * superior esquerdo dobrado para trás (perfuração para arquivo), com `corner` mm de cateto (0 = sem). Medidas em
 * mm inteiros; os padrões abaixo seguem a regra geral (185 × 297) e devem ser conferidos com a norma do escritório.
 */
export type SheetFold = Readonly<{ vertical: number; horizontal: number; corner: number }>;

export const SHEET_FOLD_LIMITS = Object.freeze({ min: 50, max: 400, cornerMax: 100 });
const FOLD_TICK = 5;
const FOLD_MIN_PIECE = 10;

/** Medidas de dobra padrão do formato. */
export function defaultSheetFold(format: SheetFormat): SheetFold {
  return { vertical: 185, horizontal: 297, corner: format === "A0" || format === "A1" || format === "A2" ? 25 : 0 };
}

/** Dobra com valores inteiros dentro dos limites; `undefined` quando o formato não se dobra (A4). */
export function normalizeSheetFold(format: SheetFormat, fold: SheetFold | undefined): SheetFold | undefined {
  if (fold === undefined || !sheetFormatSpec(format).foldable) {
    return undefined;
  }

  const clamp = (value: number, min: number, max: number, fallback: number) => (Number.isFinite(value) ? Math.max(min, Math.min(max, Math.round(value))) : fallback);
  const base = defaultSheetFold(format);

  return {
    vertical: clamp(fold.vertical, SHEET_FOLD_LIMITS.min, SHEET_FOLD_LIMITS.max, base.vertical),
    horizontal: clamp(fold.horizontal, SHEET_FOLD_LIMITS.min, SHEET_FOLD_LIMITS.max, base.horizontal),
    corner: clamp(fold.corner, 0, SHEET_FOLD_LIMITS.cornerMax, base.corner)
  };
}

export type SheetFoldMarks = Readonly<{
  // Distância de cada dobra vertical ao lado direito da folha, em mm.
  verticalFromRight: ReadonlyArray<number>;
  // Distância de cada dobra horizontal à borda de baixo, em mm.
  horizontalFromBottom: ReadonlyArray<number>;
  corner: number;
}>;

/** Posições das dobras (da legenda para fora); o que sobra depois da última dobra é a parte que fica atrás. */
export function sheetFoldMarks(options: SheetOptions): SheetFoldMarks | null {
  const fold = normalizeSheetFold(options.format, options.fold);

  if (fold === undefined) {
    return null;
  }

  const { width, height } = sheetSize(options);
  const along = (total: number, step: number): number[] => {
    const positions: number[] = [];

    for (let distance = step; total - distance > FOLD_MIN_PIECE; distance += step) {
      positions.push(distance);
    }

    return positions;
  };

  return { verticalFromRight: along(width, fold.vertical), horizontalFromBottom: along(height, fold.horizontal), corner: fold.corner };
}

export type SheetOptions = Readonly<{
  format: SheetFormat;
  orientation: SheetOrientation;
  // Marcas de dobra; sem ele a folha não leva marcas.
  fold?: SheetFold;
  // Linhas da tabela de revisões acima da legenda (0 = sem tabela).
  revisionRows?: number;
  // Símbolo do método de projeção na legenda (1º ou 3º diedro); sem ele a legenda não o mostra.
  projection?: SheetProjection;
}>;

export type SheetProjection = "first" | "third";

// Campos da legenda, na ordem em que o diálogo de atributos os pergunta.
export const SHEET_FIELDS = Object.freeze([
  { tag: "EMPRESA", label: "Empresa" },
  { tag: "DISCIPLINA", label: "Disciplina" },
  { tag: "PROJETO", label: "Projeto / obra" },
  { tag: "CLIENTE", label: "Cliente" },
  { tag: "LOCAL", label: "Local da obra" },
  { tag: "TITULO", label: "Título do desenho" },
  { tag: "DESENHO", label: "Desenho nº" },
  { tag: "REVISAO", label: "Revisão" },
  { tag: "FOLHA", label: "Folha" },
  { tag: "ESCALA", label: "Escala" },
  { tag: "UNIDADE", label: "Unidade" },
  { tag: "DATA", label: "Data" },
  { tag: "DESENHISTA", label: "Desenhista" },
  { tag: "PROJETISTA", label: "Projetista" },
  { tag: "RESPONSAVEL", label: "Responsável técnico" },
  { tag: "REGISTRO", label: "Registro CREA / CAU" },
  { tag: "ART", label: "ART / RRT" }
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

// Versão da legenda no nome da definição: as folhas sem o sufixo são as da legenda antiga.
const LEGEND_SUFFIX = "_L2";

function revisionRowCount(options: SheetOptions): number {
  return Math.max(0, Math.min(MAX_SHEET_REVISION_ROWS, Math.floor(options.revisionRows ?? 0)));
}

/** Nome da definição de bloco da folha (um por formato, orientação, tabela de revisões, dobras e projeção). */
export function sheetBlockName(options: SheetOptions): string {
  const rows = revisionRowCount(options);
  const fold = normalizeSheetFold(options.format, options.fold);
  const projection = options.projection === undefined ? "" : options.projection === "first" ? "_P1" : "_P3";
  return `FOLHA_${options.format}_${options.orientation === "landscape" ? "H" : "V"}${rows > 0 ? `_R${rows}` : ""}${fold !== undefined ? `_D${fold.vertical}X${fold.horizontal}C${fold.corner}` : ""}${projection}${LEGEND_SUFFIX}`;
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

type LegendCell = Readonly<{ tag?: SheetFieldTag; label: string; width: number; size: number; bold?: boolean }>;
type LegendRow = Readonly<{ height: number; cells: ReadonlyArray<LegendCell> }>;

// Grade da legenda em mm para 178 mm de largura (reduzida proporcionalmente no A4). Uma célula sem `tag` não tem
// atributo (é a do símbolo de projeção).
const LEGEND_ROWS: ReadonlyArray<LegendRow> = [
  { height: 11, cells: [{ tag: "EMPRESA", label: "EMPRESA", width: 110, size: 3.5 }, { tag: "DISCIPLINA", label: "DISCIPLINA", width: 68, size: 3.5 }] },
  { height: 11, cells: [{ tag: "PROJETO", label: "PROJETO / OBRA", width: 110, size: 3.5 }, { tag: "CLIENTE", label: "CLIENTE", width: 68, size: 3.5 }] },
  { height: 10, cells: [{ tag: "LOCAL", label: "LOCAL DA OBRA", width: 178, size: 3.5 }] },
  { height: 14, cells: [{ tag: "TITULO", label: "TÍTULO DO DESENHO", width: 178, size: 5, bold: true }] },
  {
    height: 11,
    cells: [
      { tag: "DESENHO", label: "DESENHO Nº", width: 46, size: 3.5 },
      { tag: "REVISAO", label: "REV.", width: 16, size: 3.5 },
      { tag: "FOLHA", label: "FOLHA", width: 22, size: 3.5 },
      { tag: "ESCALA", label: "ESCALA", width: 28, size: 3.5 },
      { tag: "UNIDADE", label: "UNIDADE", width: 22, size: 3.5 },
      { tag: "DATA", label: "DATA", width: 44, size: 3.5 }
    ]
  },
  {
    height: 11,
    cells: [
      { tag: "DESENHISTA", label: "DESENHISTA", width: 89, size: 3.5 },
      { tag: "PROJETISTA", label: "PROJETISTA", width: 89, size: 3.5 }
    ]
  },
  // Responsável técnico: a linha é mais alta para sobrar espaço de assinatura acima do nome.
  {
    height: 14,
    cells: [
      { tag: "RESPONSAVEL", label: "RESPONSÁVEL TÉCNICO", width: 90, size: 3.5 },
      { tag: "REGISTRO", label: "CREA / CAU", width: 44, size: 3.5 },
      { tag: "ART", label: "ART / RRT", width: 44, size: 3.5 }
    ]
  }
];

// Com o símbolo de projeção, a linha de desenhista e projetista abre uma terceira célula.
const PROJECTION_CELLS: ReadonlyArray<LegendCell> = [
  { tag: "DESENHISTA", label: "DESENHISTA", width: 67, size: 3.5 },
  { tag: "PROJETISTA", label: "PROJETISTA", width: 67, size: 3.5 },
  { label: "PROJEÇÃO", width: 44, size: 3.5 }
];

function legendRows(projection: SheetProjection | undefined): ReadonlyArray<LegendRow> {
  return projection === undefined
    ? LEGEND_ROWS
    : LEGEND_ROWS.map((row) => (row.cells[0]?.tag === "DESENHISTA" ? { height: row.height, cells: PROJECTION_CELLS } : row));
}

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

  // Marcas de dobra: traços curtos nas bordas (cima/baixo para as dobras verticais, esquerda/direita para as horizontais)
  // e a diagonal tracejada do canto superior esquerdo dobrado para trás.
  const marks = sheetFoldMarks(options);

  if (marks !== null) {
    for (const distance of marks.verticalFromRight) {
      const x = width - distance;
      line(x, 0, x, FOLD_TICK, 0.35);
      line(x, height, x, height - FOLD_TICK, 0.35);
    }

    for (const distance of marks.horizontalFromBottom) {
      const y = height - distance;
      line(0, y, FOLD_TICK, y, 0.35);
      line(width, y, width - FOLD_TICK, y, 0.35);
    }

    if (marks.corner > 0) {
      entities.push({ id: nextId(), layerId: layerIds.frame, type: "line", start: { x: marks.corner, y: 0 }, end: { x: 0, y: marks.corner }, lineType: "dashed", lineThickness: thick(0.25) });
    }
  }

  // Legenda no canto inferior direito, dentro da moldura.
  const factor = spec.legendWidth / LEGEND_BASE_WIDTH;
  const legendRight = width - spec.margin;
  const legendBottom = height - spec.margin;
  const legendLeft = legendRight - spec.legendWidth;
  const legendTop = legendBottom - SHEET_LEGEND_HEIGHT;

  rect(legendLeft, legendTop, spec.legendWidth, SHEET_LEGEND_HEIGHT, 0.5);

  let rowTop = legendTop;
  const circle = (x: number, y: number, radius: number) => {
    entities.push({ id: nextId(), layerId: layerIds.frame, type: "circle", center: { x, y }, radius, lineThickness: thick(0.25) });
  };
  // Símbolo do método de projeção: um tronco de cone (ponta menor à esquerda) e a sua vista de lado. No 1º diedro a
  // vista fica à direita do cone; no 3º, à esquerda.
  const projectionSymbol = (x: number, y: number, projection: SheetProjection) => {
    const length = 7;
    const radius = 2.75;
    const gap = 3;
    const coneLeft = projection === "first" ? x : x + 2 * radius + gap;
    const center = projection === "first" ? x + length + gap + radius : x + radius;
    const right = coneLeft + length;

    line(coneLeft, y - radius / 2, right, y - radius, 0.35);
    line(right, y - radius, right, y + radius, 0.35);
    line(right, y + radius, coneLeft, y + radius / 2, 0.35);
    line(coneLeft, y + radius / 2, coneLeft, y - radius / 2, 0.35);
    circle(center, y, radius);
    circle(center, y, radius / 2);
    // Linhas de centro.
    for (const [from, to] of [[coneLeft - 1, right + 1], [center - radius - 1, center + radius + 1]] as const) {
      entities.push({ id: nextId(), layerId: layerIds.frame, type: "line", start: { x: from, y }, end: { x: to, y }, lineType: "center", lineThickness: thick(0.13) });
    }
    entities.push({ id: nextId(), layerId: layerIds.frame, type: "line", start: { x: center, y: y - radius - 1 }, end: { x: center, y: y + radius + 1 }, lineType: "center", lineThickness: thick(0.13) });
  };

  legendRows(options.projection).forEach((row, rowIndex) => {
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

      if (cell.tag === undefined) {
        label(options.projection === "first" ? "1º DIEDRO" : "3º DIEDRO", cellLeft + 1.5, rowTop + row.height - 4, 2.5);
        projectionSymbol(cellLeft + cellWidth - 21, rowTop + row.height / 2 + 0.5, options.projection ?? "first");
      } else {
        attribute(cell.tag, SHEET_FIELDS.find((field) => field.tag === cell.tag)?.label ?? cell.tag, cellLeft + 1.5, rowTop + row.height - 1.2, cell.size, cell.bold === true);
      }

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
  fold?: SheetFold;
  projection?: SheetProjection;
  fields?: SheetFields;
}>;

/** Lê o nome de uma definição de folha (FOLHA_A1_H_R3); devolve null se o nome não for de folha. */
export function parseSheetBlockName(name: string): SheetOptions | null {
  const match = /^FOLHA_(A[0-4])_([HV])(?:_R(\d{1,2}))?(?:_D(\d{2,3})X(\d{2,3})C(\d{1,3}))?(?:_P([13]))?(?:_L2)?$/.exec(name);

  if (match === null || !isSheetFormat(match[1])) {
    return null;
  }

  const rows = match[3] === undefined ? 0 : Number(match[3]);
  const fold = match[4] === undefined ? undefined : normalizeSheetFold(match[1], { vertical: Number(match[4]), horizontal: Number(match[5]), corner: Number(match[6]) });
  const projection: SheetProjection | undefined = match[7] === "1" ? "first" : match[7] === "3" ? "third" : undefined;
  return {
    format: match[1],
    orientation: match[2] === "H" ? "landscape" : "portrait",
    ...(rows > 0 ? { revisionRows: rows } : {}),
    ...(fold !== undefined ? { fold } : {}),
    ...(projection !== undefined ? { projection } : {})
  };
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
  // Numeração das folhas do desenho depois da inserção (padrão: numera; false mantém o campo FOLHA como informado).
  numbering?: SheetNumbering | false;
}>;

export type AddSheetResult = Readonly<{ document: CadDocument; referenceId: string }>;

// As camadas da folha, criando as que faltam. Podem já existir no desenho com outro id (mesmo nome): a definição
// usa as do desenho.
function ensureSheetLayers(document: CadDocument): Readonly<{ layers: ReadonlyArray<CadLayer>; frame: string; text: string }> {
  const layers = [...document.layers];
  const idOf = (name: string, fallback: string): string => layers.find((layer) => layer.name.toLowerCase() === name.toLowerCase() || layer.id === fallback)?.id ?? fallback;

  for (const layer of sheetLayers()) {
    if (!layers.some((candidate) => candidate.id === layer.id || candidate.name.toLowerCase() === layer.name.toLowerCase())) {
      layers.push({ ...layer, order: layers.length });
    }
  }

  return { layers, frame: idOf("MOLDURA", SHEET_FRAME_LAYER_ID), text: idOf("TEXTOS", SHEET_TEXT_LAYER_ID) };
}

// Unidade que a legenda mostra: a de trabalho do desenho.
export function sheetUnitLabel(document: Pick<CadDocument, "units" | "displayUnit">): string {
  return document.displayUnit || document.units;
}

/**
 * Acrescenta a folha ao desenho: a definição (se ainda não houver), as camadas MOLDURA e TEXTOS (se faltarem) e uma
 * inserção na escala de plotagem, já com os campos da legenda preenchidos (a unidade, se não vier, é a do desenho).
 * A escala da folha leva em conta a unidade do desenho (a folha é desenhada em mm).
 */
export function addSheetToDocument(document: CadDocument, options: AddSheetOptions): AddSheetResult {
  const blocks = document.blocks ?? [];
  const { layers, frame: frameLayerId, text: textLayerId } = ensureSheetLayers(document);
  const definition = createSheetDefinition(options, { frame: frameLayerId, text: textLayerId });
  const known = blocks.find((block) => block.name === definition.name);
  const usable = known ?? definition;

  const scale = (options.plotScale !== undefined && options.plotScale > 0 && Number.isFinite(options.plotScale) ? options.plotScale : 1) * convertUnit(1, "mm", document.units);
  const attributes = createAttributeValues(usable, { ...options.fields, UNIDADE: options.fields?.UNIDADE || sheetUnitLabel(document) });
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

  const inserted: CadDocument = {
    ...document,
    layers,
    blocks: known === undefined ? [...blocks, definition] : blocks,
    entities: [...document.entities, reference]
  };

  return { document: options.numbering === false ? inserted : numberSheets(inserted, options.numbering ?? {}).document, referenceId: options.id };
}

// ---------------------------------------------------------------------------------------------------------------
// Numeração das folhas
// ---------------------------------------------------------------------------------------------------------------

export type SheetNumbering = Readonly<{
  // Ordem de leitura pela posição no desenho (linhas de cima para baixo, da esquerda para a direita) ou a ordem das entidades.
  order?: "position" | "document";
  // Número da primeira folha (padrão 1; útil para continuar um conjunto de desenhos).
  start?: number;
  // "n/N" (padrão) ou só "n".
  format?: "n/N" | "n";
  // Se informado, o campo "Desenho nº" vira prefixo + número com dois dígitos (ex.: "ARQ-" → ARQ-01).
  drawingPrefix?: string;
}>;

export type SheetEntry = Readonly<{
  id: string;
  options: SheetOptions;
  fields: SheetFields;
  bounds: BoundingBox | null;
}>;

/** As folhas do desenho (inserções de blocos de folha) na ordem pedida. */
export function listSheets(document: CadDocument, order: "position" | "document" = "position"): ReadonlyArray<SheetEntry> {
  const entries: SheetEntry[] = [];

  for (const entity of document.entities) {
    if (entity.type !== "block") continue;
    const options = parseSheetBlockName(entity.blockName);
    if (options === null) continue;
    const fields = Object.fromEntries(Object.entries(entity.attributes ?? {}).flatMap(([tag, stored]) => (stored.value !== undefined ? [[tag, stored.value]] : [])));
    entries.push({ id: entity.id, options, fields, bounds: entityBoundingBox(entity, document.blocks, document) });
  }

  if (order === "document") {
    return entries;
  }

  // Ordem de leitura: uma "linha" começa quando o topo da folha passa da metade da altura da primeira folha da linha.
  const top = (entry: SheetEntry) => entry.bounds?.minY ?? 0;
  const left = (entry: SheetEntry) => entry.bounds?.minX ?? 0;
  const height = (entry: SheetEntry) => (entry.bounds === null ? 0 : entry.bounds.maxY - entry.bounds.minY);
  const byTop = [...entries].sort((first, second) => top(first) - top(second));
  const rows: SheetEntry[][] = [];

  for (const entry of byTop) {
    const row = rows[rows.length - 1];

    if (row !== undefined && top(entry) <= top(row[0]!) + height(row[0]!) / 2) {
      row.push(entry);
    } else {
      rows.push([entry]);
    }
  }

  return rows.flatMap((row) => [...row].sort((first, second) => left(first) - left(second)));
}

export function sheetLabel(number: number, last: number, format: "n/N" | "n"): string {
  return format === "n" ? String(number) : `${number}/${last}`;
}

export function drawingNumber(prefix: string, number: number): string {
  return `${prefix}${String(number).padStart(2, "0")}`;
}

export function normalizedStart(numbering: SheetNumbering): number {
  const start = numbering.start ?? 1;
  return Number.isFinite(start) ? Math.max(0, Math.min(9999, Math.floor(start))) : 1;
}

export type SheetIndexRow = Readonly<{
  id: string;
  number: number;
  // Valor que o campo Folha deveria ter e o que tem agora.
  expectedLabel: string;
  currentLabel: string;
  expectedDrawing: string | null;
  currentDrawing: string;
  title: string;
  // Responsável técnico, registro no CREA ou CAU e ART ou RRT da legenda.
  responsible: string;
  registry: string;
  art: string;
  format: SheetFormat;
  orientation: SheetOrientation;
  revision: string;
  scale: string;
  stale: boolean;
  bounds: BoundingBox | null;
}>;

/** Lista de folhas com o número de cada uma e se o campo da legenda está desatualizado. */
export function sheetIndex(document: CadDocument, numbering: SheetNumbering = {}): ReadonlyArray<SheetIndexRow> {
  const sheets = listSheets(document, numbering.order ?? "position");
  const start = normalizedStart(numbering);
  const last = start + sheets.length - 1;
  const prefix = numbering.drawingPrefix?.trim() ?? "";

  return sheets.map((sheet, index) => {
    const number = start + index;
    const expectedLabel = sheetLabel(number, last, numbering.format ?? "n/N");
    const expectedDrawing = prefix === "" ? null : drawingNumber(prefix, number);
    const currentLabel = sheet.fields.FOLHA ?? "";
    const currentDrawing = sheet.fields.DESENHO ?? "";

    return {
      id: sheet.id,
      number,
      expectedLabel,
      currentLabel,
      expectedDrawing,
      currentDrawing,
      title: sheet.fields.TITULO ?? "",
      responsible: sheet.fields.RESPONSAVEL ?? "",
      registry: sheet.fields.REGISTRO ?? "",
      art: sheet.fields.ART ?? "",
      format: sheet.options.format,
      orientation: sheet.options.orientation,
      revision: sheet.fields.REVISAO ?? "",
      scale: sheet.fields.ESCALA ?? "",
      stale: currentLabel !== expectedLabel || (expectedDrawing !== null && currentDrawing !== expectedDrawing),
      bounds: sheet.bounds
    };
  });
}

export type NumberSheetsResult = Readonly<{ document: CadDocument; count: number; changed: number }>;

/**
 * Numera as folhas: grava "n/N" no campo Folha de cada uma (e o "Desenho nº", se houver prefixo) pela ordem de leitura.
 * Só toca no valor desses campos; o resto da legenda, a geometria e as demais entidades ficam como estão.
 */
export function numberSheets(document: CadDocument, numbering: SheetNumbering = {}): NumberSheetsResult {
  const rows = sheetIndex(document, numbering);
  const byId = new Map(rows.map((row) => [row.id, row]));
  let changed = 0;

  const entities = document.entities.map((entity) => {
    const row = entity.type === "block" ? byId.get(entity.id) : undefined;

    if (row === undefined || entity.type !== "block") {
      return entity;
    }

    const tags = new Set(attributeDefinitions(findBlockDefinition(document.blocks, entity.blockName)?.entities ?? []).map((definition) => definition.attribute.tag));
    const next: Record<string, NonNullable<BlockReferenceEntity["attributes"]>[string]> = { ...(entity.attributes ?? {}) };
    let touched = false;
    const write = (tag: string, value: string | null) => {
      if (value !== null && tags.has(tag) && next[tag]?.value !== value) {
        next[tag] = { ...(next[tag] ?? {}), value };
        touched = true;
      }
    };

    write("FOLHA", row.expectedLabel);
    write("DESENHO", row.expectedDrawing);

    if (touched) {
      changed += 1;
    }

    return touched ? { ...entity, attributes: next } : entity;
  });

  return { document: changed === 0 ? document : { ...document, entities }, count: rows.length, changed };
}

/** Numera as folhas do desenho aberto num único comando; o desfazer devolve os valores anteriores. */
export class NumberSheetsCommand implements CadCommand {
  readonly type = "NumberSheetsCommand";
  readonly description = "Numbers the drawing sheets.";
  private before: CadDocument["entities"] | null = null;
  private lastResult: Readonly<{ count: number; changed: number }> | null = null;

  constructor(readonly numbering: SheetNumbering = {}) {}

  get id(): string {
    return "cmd_number_sheets";
  }

  get result(): Readonly<{ count: number; changed: number }> | null {
    return this.lastResult;
  }

  execute(document: CadDocument): CadDocument {
    this.before = document.entities;
    const result = numberSheets(document, this.numbering);
    this.lastResult = { count: result.count, changed: result.changed };
    return result.document;
  }

  undo(document: CadDocument): CadDocument {
    return this.before === null ? document : { ...document, entities: this.before };
  }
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

// ---------------------------------------------------------------------------------------------------------------
// Carimbo de todas as folhas (do modelo e dos layouts)

// Troca as inserções de folha do modelo e dos layouts; devolve o mesmo desenho quando nada muda.
function mapSheetReferences(document: CadDocument, map: (reference: BlockReferenceEntity, options: SheetOptions) => BlockReferenceEntity): CadDocument {
  const mapEntities = (entities: ReadonlyArray<CadEntity>): ReadonlyArray<CadEntity> => {
    let changed = false;
    const next = entities.map((entity) => {
      const options = entity.type === "block" ? parseSheetBlockName(entity.blockName) : null;
      const mapped = options === null || entity.type !== "block" ? entity : map(entity, options);
      changed ||= mapped !== entity;
      return mapped;
    });
    return changed ? next : entities;
  };
  const entities = mapEntities(document.entities);
  let layoutsChanged = false;
  const layouts = document.layouts?.map((layout) => {
    const next = mapEntities(layout.entities);
    layoutsChanged ||= next !== layout.entities;
    return next === layout.entities ? layout : { ...layout, entities: next };
  });

  if (entities === document.entities && !layoutsChanged) {
    return document;
  }

  return { ...document, entities, ...(layoutsChanged && layouts !== undefined ? { layouts } : {}) };
}

export type SheetSummary = Readonly<{ total: number; outdated: number }>;

/** Quantas folhas o desenho tem (modelo e layouts) e quantas ainda usam a legenda antiga. */
export function sheetSummary(document: CadDocument): SheetSummary {
  let total = 0;
  let outdated = 0;

  mapSheetReferences(document, (reference) => {
    total += 1;
    outdated += reference.blockName.endsWith(LEGEND_SUFFIX) ? 0 : 1;
    return reference;
  });

  return { total, outdated };
}

export type SheetCommonFields = Readonly<{
  // Campos com o mesmo valor em todas as folhas.
  common: SheetFields;
  // Campos que mudam de uma folha para outra.
  varying: ReadonlyArray<string>;
}>;

/** O que o carimbo das folhas (modelo e layouts) tem em comum, para editar todas de uma vez. */
export function sheetCommonFields(document: CadDocument): SheetCommonFields {
  const sheets: SheetFields[] = [];

  mapSheetReferences(document, (reference) => {
    sheets.push(Object.fromEntries(Object.entries(reference.attributes ?? {}).map(([tag, entry]) => [tag, entry.value ?? ""])));
    return reference;
  });

  const common: Record<string, string> = {};
  const varying: string[] = [];

  for (const { tag } of SHEET_FIELDS) {
    const values = new Set(sheets.map((fields) => fields[tag] ?? ""));

    if (values.size > 1) {
      varying.push(tag);
    } else {
      common[tag] = [...values][0] ?? "";
    }
  }

  return { common, varying };
}

// Base dos comandos de carimbo: o desfazer devolve as entidades, os layouts, as camadas e as definições.
abstract class SheetRewriteCommand implements CadCommand {
  abstract readonly type: string;
  abstract readonly description: string;
  abstract get id(): string;
  private before: Pick<CadDocument, "layers" | "blocks" | "entities" | "layouts"> | null = null;
  protected changedCount = 0;

  get changed(): number {
    return this.changedCount;
  }

  protected abstract rewrite(document: CadDocument): CadDocument;

  execute(document: CadDocument): CadDocument {
    this.before = {
      layers: document.layers,
      entities: document.entities,
      ...(document.blocks !== undefined ? { blocks: document.blocks } : {}),
      ...(document.layouts !== undefined ? { layouts: document.layouts } : {})
    };
    this.changedCount = 0;
    return this.rewrite(document);
  }

  undo(document: CadDocument): CadDocument {
    if (this.before === null) {
      return document;
    }

    const { blocks: _blocks, layouts: _layouts, ...rest } = document;
    return { ...rest, ...this.before };
  }
}

/** Grava os campos informados na legenda de todas as folhas; os demais campos de cada folha ficam como estão. */
export class UpdateSheetFieldsCommand extends SheetRewriteCommand {
  readonly type = "UpdateSheetFieldsCommand";
  readonly description = "Updates the title block of all sheets.";

  constructor(readonly fields: SheetFields) {
    super();
  }

  get id(): string {
    return "cmd_update_sheet_fields";
  }

  protected rewrite(document: CadDocument): CadDocument {
    return mapSheetReferences(document, (reference) => {
      const tags = new Set(attributeDefinitions(findBlockDefinition(document.blocks, reference.blockName)?.entities ?? []).map((definition) => definition.attribute.tag));
      const next = { ...(reference.attributes ?? {}) };
      let touched = false;

      for (const [tag, value] of Object.entries(this.fields)) {
        if (tags.has(tag) && (next[tag]?.value ?? "") !== value) {
          next[tag] = { ...(next[tag] ?? {}), value };
          touched = true;
        }
      }

      this.changedCount += touched ? 1 : 0;
      return touched ? { ...reference, attributes: next } : reference;
    });
  }
}

// Altura da legenda antiga, sem os campos do responsável técnico e do local.
const PREVIOUS_LEGEND_HEIGHT = 62;

// Encurta as janelas de um layout que a legenda maior passaria a cobrir, sem mexer no que elas mostram acima dela.
function shortenViewports(entities: ReadonlyArray<CadEntity>, sheet: BlockReferenceEntity, options: SheetOptions, units: string): ReadonlyArray<CadEntity> {
  // No layout a folha é inserida em mm de papel, sem rotação e na escala 1.
  if (Math.abs(sheet.rotation ?? 0) > 1e-9 || Math.abs((sheet.scaleX ?? 1) - 1) > 1e-9) {
    return entities;
  }

  const spec = sheetFormatSpec(options.format);
  const { width, height } = sheetSize(options);
  const right = sheet.position.x + width - spec.margin;
  const left = right - spec.legendWidth;
  const bottom = sheet.position.y - spec.margin;
  const revisions = revisionRowCount(options);
  const table = revisions > 0 ? REVISION_HEADER_HEIGHT + revisions * REVISION_ROW_HEIGHT : 0;
  const top = bottom - SHEET_LEGEND_HEIGHT - table;
  const previousTop = bottom - PREVIOUS_LEGEND_HEIGHT - table;
  let changed = false;

  const next = entities.map((entity) => {
    if (entity.type !== "viewport" || entity.clip !== undefined) {
      return entity;
    }

    const entityBottom = entity.y + entity.height;
    const overlaps = entity.x < right - 1e-6 && entity.x + entity.width > left + 1e-6 && entityBottom > top + 1e-6 && entity.y < top;

    // Só as que respeitavam o selo antigo: as que já passavam por cima dele são escolha de quem desenhou.
    if (!overlaps || entityBottom > previousTop + 1e-6) {
      return entity;
    }

    changed = true;
    const shortened = top - entity.y;
    // O centro do modelo acompanha o centro da janela, para o desenho não se deslocar no papel.
    const perUnit = entity.scale * convertUnit(1, units as CadDocument["units"], "mm");
    return { ...entity, height: shortened, center: { x: entity.center.x, y: entity.center.y - (entity.height - shortened) / 2 / perUnit } };
  });

  return changed ? next : entities;
}

/**
 * Converte as folhas da legenda antiga para a atual: os valores preenchidos (e a cor, altura e visibilidade ajustadas)
 * são mantidos; textos de atributo que tinham sido movidos voltam ao lugar, porque as células mudaram. A definição
 * antiga continua no desenho, com o que o usuário tenha acrescentado a ela no editor de blocos. Nos layouts, as
 * janelas que a legenda maior cobriria são encurtadas.
 */
export class UpgradeSheetsCommand extends SheetRewriteCommand {
  readonly type = "UpgradeSheetsCommand";
  readonly description = "Upgrades the sheets to the current title block.";

  get id(): string {
    return "cmd_upgrade_sheets";
  }

  protected rewrite(document: CadDocument): CadDocument {
    const { layers, frame, text } = ensureSheetLayers(document);
    const added = new Map<string, BlockDefinition>();
    const upgraded = mapSheetReferences(document, (reference, options) => {
      if (reference.blockName.endsWith(LEGEND_SUFFIX)) {
        return reference;
      }

      const name = sheetBlockName(options);
      const definition = findBlockDefinition(document.blocks, name) ?? added.get(name) ?? createSheetDefinition(options, { frame, text });

      if (findBlockDefinition(document.blocks, name) === undefined) {
        added.set(name, definition);
      }

      const previous = reference.attributes ?? {};
      const values = Object.fromEntries(Object.entries(previous).flatMap(([tag, entry]) => (entry.value === undefined ? [] : [[tag, entry.value]])));
      const created = createAttributeValues(definition, { ...values, UNIDADE: values.UNIDADE || sheetUnitLabel(document) }) ?? {};
      const attributes = Object.fromEntries(Object.entries(created).map(([tag, entry]) => {
        const { position: _position, ...kept } = previous[tag] ?? {};
        return [tag, { ...kept, ...entry }];
      }));

      this.changedCount += 1;
      return { ...reference, blockName: name, attributes };
    });

    if (this.changedCount === 0) {
      return document;
    }

    const layouts = upgraded.layouts?.map((layout) => {
      const before = document.layouts?.find((candidate) => candidate.id === layout.id);

      if (before === undefined || before.entities === layout.entities) {
        return layout;
      }

      const entities = before.entities.reduce<ReadonlyArray<CadEntity>>((current, entity) => {
        const options = entity.type === "block" && !entity.blockName.endsWith(LEGEND_SUFFIX) ? parseSheetBlockName(entity.blockName) : null;
        return options === null || entity.type !== "block" ? current : shortenViewports(current, entity, options, document.units);
      }, layout.entities);

      return entities === layout.entities ? layout : { ...layout, entities };
    });

    return { ...upgraded, ...(layouts !== undefined ? { layouts } : {}), layers, blocks: [...(upgraded.blocks ?? []), ...added.values()] };
  }
}
