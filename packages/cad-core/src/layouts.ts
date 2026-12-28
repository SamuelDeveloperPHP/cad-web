import { convertUnit, transformPoint, type BoundingBox, type Point2D } from "@cad-web/cad-geometry";
import { blockReferenceMatrix, findBlockDefinition } from "./blocks";
import {
  addSheetToDocument,
  drawingNumber,
  listSheets,
  normalizedStart,
  parseSheetBlockName,
  sheetUnitLabel,
  type SheetProjection,
  sheetFormatSpec,
  sheetFrameArea,
  sheetLabel,
  sheetSize,
  SHEET_LEGEND_HEIGHT,
  type SheetFields,
  type SheetFold,
  type SheetFormat,
  type SheetNumbering,
  type SheetOrientation
} from "./sheet";
import type { BlockReferenceEntity, CadCommand, CadDocument, CadEntity, CadLayer, CadLayout, LayoutPaper, ViewportEntity } from "./index";
import { documentBoundingBox } from "./spatial";
import { fitViewportScale, viewportScaleLabel, VIEWPORT_MIN_SIZE_MM } from "./viewport";

/**
 * Layouts (espaço de papel): cada layout é uma folha em mm de papel (Y para baixo, origem no canto superior
 * esquerdo) com as próprias entidades — moldura e selo ABNT, anotações e janelas (`viewport`) que mostram o modelo
 * numa escala fixa. Camadas, blocos e estilos são os do desenho. Para editar um layout com as mesmas ferramentas
 * do modelo, o documento de trabalho é o desenho com `entities` trocadas pelas do layout e a unidade em mm
 * (`layoutWorkingDocument`); `LayoutScopedCommand` leva o resultado de volta ao layout num único histórico, então
 * desfazer vale em qualquer espaço.
 */

export const VIEWPORT_LAYER_ID = "layer_viewports";
export const MAX_LAYOUT_NAME_LENGTH = 60;

export function findLayout(document: Pick<CadDocument, "layouts">, id: string): CadLayout | undefined {
  return document.layouts?.find((layout) => layout.id === id);
}

/** Nome que ainda não existe entre os layouts ("Layout 1", "Layout 2"...), ou o próprio `base` se estiver livre. */
export function uniqueLayoutName(document: Pick<CadDocument, "layouts">, base: string): string {
  const names = new Set((document.layouts ?? []).map((layout) => layout.name.toLowerCase()));
  const clean = base.trim().slice(0, MAX_LAYOUT_NAME_LENGTH) || "Layout";

  if (!names.has(clean.toLowerCase())) {
    return clean;
  }

  const stem = clean.replace(/\s*\d+$/, "") || clean;

  for (let index = 1; index < 10_000; index += 1) {
    const candidate = `${stem} ${index}`;

    if (!names.has(candidate.toLowerCase())) {
      return candidate;
    }
  }

  return `${clean} ${Date.now()}`;
}

export function layoutPaper(format: SheetFormat | "custom", orientation: SheetOrientation, custom?: Readonly<{ widthMm: number; heightMm: number }>): LayoutPaper {
  if (format === "custom") {
    const widthMm = Math.min(5000, Math.max(50, custom?.widthMm ?? 297));
    const heightMm = Math.min(5000, Math.max(50, custom?.heightMm ?? 210));
    return { widthMm, heightMm, format: "custom", orientation: widthMm >= heightMm ? "landscape" : "portrait" };
  }

  const { width, height } = sheetSize({ format, orientation });
  return { widthMm: width, heightMm: height, format, orientation };
}

// ---------------------------------------------------------------------------------------------------------------
// Documento de trabalho de um layout

/** O desenho com as entidades trocadas pelas do layout e a unidade em mm de papel; `null` se o layout não existe. */
export function layoutWorkingDocument(document: CadDocument, layoutId: string): CadDocument | null {
  const layout = findLayout(document, layoutId);

  if (layout === undefined) {
    return null;
  }

  return { ...document, entities: layout.entities, units: "mm", displayUnit: "mm" };
}

/** Leva o documento de trabalho de volta: entidades para o layout; camadas, blocos e estilos valem para o desenho. */
export function mergeLayoutWorkingDocument(base: CadDocument, layoutId: string, working: CadDocument): CadDocument {
  const { layouts: _ignoredLayouts, displayUnit: _ignoredDisplay, ...rest } = working;

  return {
    ...rest,
    units: base.units,
    entities: base.entities,
    ...(base.displayUnit !== undefined ? { displayUnit: base.displayUnit } : {}),
    layouts: (base.layouts ?? []).map((layout) => (layout.id === layoutId ? { ...layout, entities: working.entities } : layout))
  };
}

/** Executa um comando do modelo dentro de um layout: as entidades são as do layout e o desfazer volta para ele. */
export class LayoutScopedCommand implements CadCommand {
  readonly type: string;
  readonly description: string;

  constructor(readonly layoutId: string, readonly inner: CadCommand) {
    this.type = inner.type;
    this.description = inner.description;
  }

  get id(): string {
    return `${this.inner.id}@${this.layoutId}`;
  }

  execute(document: CadDocument): CadDocument {
    const working = layoutWorkingDocument(document, this.layoutId);
    return working === null ? document : mergeLayoutWorkingDocument(document, this.layoutId, this.inner.execute(working));
  }

  undo(document: CadDocument): CadDocument {
    const working = layoutWorkingDocument(document, this.layoutId);
    return working === null ? document : mergeLayoutWorkingDocument(document, this.layoutId, this.inner.undo(working));
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Comandos de layout

export class AddLayoutCommand implements CadCommand {
  readonly type = "AddLayoutCommand";
  readonly description: string;
  private before: Pick<CadDocument, "layers" | "blocks"> | null = null;

  /** `prepared` é o desenho com as camadas e a definição da folha que o layout usa (resultado de `createLayout`). */
  constructor(readonly layout: CadLayout, private readonly prepared?: CadDocument) {
    this.description = `Adds the layout "${layout.name}".`;
  }

  get id(): string {
    return `cmd_add_layout_${this.layout.id}`;
  }

  execute(document: CadDocument): CadDocument {
    this.before = { layers: document.layers, ...(document.blocks !== undefined ? { blocks: document.blocks } : {}) };
    const source = this.prepared === undefined ? document : { ...document, layers: this.prepared.layers, ...(this.prepared.blocks !== undefined ? { blocks: this.prepared.blocks } : {}) };
    return { ...source, layouts: [...(document.layouts ?? []).filter((layout) => layout.id !== this.layout.id), this.layout] };
  }

  undo(document: CadDocument): CadDocument {
    const { blocks: _blocks, ...rest } = document;
    const restored: CadDocument = {
      ...rest,
      layers: this.before?.layers ?? document.layers,
      layouts: (document.layouts ?? []).filter((layout) => layout.id !== this.layout.id)
    };
    return this.before?.blocks !== undefined ? { ...restored, blocks: this.before.blocks } : restored;
  }
}

export class RemoveLayoutCommand implements CadCommand {
  readonly type = "RemoveLayoutCommand";
  readonly description = "Removes the layout.";
  private removed: Readonly<{ layout: CadLayout; index: number }> | null = null;

  constructor(readonly layoutId: string) {}

  get id(): string {
    return `cmd_remove_layout_${this.layoutId}`;
  }

  execute(document: CadDocument): CadDocument {
    const layouts = document.layouts ?? [];
    const index = layouts.findIndex((layout) => layout.id === this.layoutId);

    if (index < 0) {
      return document;
    }

    this.removed = { layout: layouts[index]!, index };
    return { ...document, layouts: layouts.filter((_, position) => position !== index) };
  }

  undo(document: CadDocument): CadDocument {
    if (this.removed === null) {
      return document;
    }

    const layouts = [...(document.layouts ?? [])];
    layouts.splice(Math.min(this.removed.index, layouts.length), 0, this.removed.layout);
    return { ...document, layouts };
  }
}

export class RenameLayoutCommand implements CadCommand {
  readonly type = "RenameLayoutCommand";
  readonly description: string;
  private previous: string | null = null;

  constructor(readonly layoutId: string, readonly name: string) {
    this.description = `Renames the layout to "${name}".`;
  }

  get id(): string {
    return `cmd_rename_layout_${this.layoutId}`;
  }

  execute(document: CadDocument): CadDocument {
    const layout = findLayout(document, this.layoutId);

    if (layout === undefined) {
      return document;
    }

    this.previous = layout.name;
    const name = this.name.trim().slice(0, MAX_LAYOUT_NAME_LENGTH);
    return name === "" ? document : { ...document, layouts: (document.layouts ?? []).map((entry) => (entry.id === this.layoutId ? { ...entry, name } : entry)) };
  }

  undo(document: CadDocument): CadDocument {
    return this.previous === null ? document : { ...document, layouts: (document.layouts ?? []).map((entry) => (entry.id === this.layoutId ? { ...entry, name: this.previous! } : entry)) };
  }
}

export class SetLayoutPaperCommand implements CadCommand {
  readonly type = "SetLayoutPaperCommand";
  readonly description = "Changes the layout paper size.";
  private previous: LayoutPaper | null = null;

  constructor(readonly layoutId: string, readonly paper: LayoutPaper) {}

  get id(): string {
    return `cmd_layout_paper_${this.layoutId}`;
  }

  execute(document: CadDocument): CadDocument {
    const layout = findLayout(document, this.layoutId);

    if (layout === undefined) {
      return document;
    }

    this.previous = layout.paper;
    return { ...document, layouts: (document.layouts ?? []).map((entry) => (entry.id === this.layoutId ? { ...entry, paper: this.paper } : entry)) };
  }

  undo(document: CadDocument): CadDocument {
    return this.previous === null ? document : { ...document, layouts: (document.layouts ?? []).map((entry) => (entry.id === this.layoutId ? { ...entry, paper: this.previous! } : entry)) };
  }
}

/** Cópia do layout com outro id e nome (as entidades ganham ids novos). */
export function duplicateLayout(layout: CadLayout, id: string, name: string): CadLayout {
  return { ...layout, id, name, entities: layout.entities.map((entity) => ({ ...entity, id: `${id}~${entity.id}` })) };
}

// ---------------------------------------------------------------------------------------------------------------
// Criação

export type CreateLayoutSheet = Readonly<{
  fields?: SheetFields;
  fold?: SheetFold;
  revisionRows?: number;
  projection?: SheetProjection;
}>;

export type CreateLayoutOptions = Readonly<{
  id: string;
  name: string;
  format: SheetFormat | "custom";
  orientation: SheetOrientation;
  custom?: Readonly<{ widthMm: number; heightMm: number }>;
  // Moldura e selo ABNT no papel (formatos A0–A4); false = papel em branco.
  sheet?: CreateLayoutSheet | false;
  // Janela principal sobre o modelo; false = sem janela. Escala/centro padrão: o modelo inteiro na melhor escala da lista.
  viewport?: Readonly<{ id: string; ratio?: number; center?: Point2D }> | false;
}>;

export type CreateLayoutResult = Readonly<{ document: CadDocument; layout: CadLayout }>;

function viewportLayer(): CadLayer {
  return { id: VIEWPORT_LAYER_ID, name: "VIEWPORTS", color: "#7f8c8d", visible: true, locked: false, order: 0 };
}

/** A camada das janelas (criada se faltar) e o desenho com ela. */
export function ensureViewportLayer(document: CadDocument): Readonly<{ document: CadDocument; layerId: string }> {
  const known = document.layers.find((layer) => layer.id === VIEWPORT_LAYER_ID || layer.name.toLowerCase() === "viewports");

  if (known !== undefined) {
    return { document, layerId: known.id };
  }

  return { document: { ...document, layers: [...document.layers, { ...viewportLayer(), order: document.layers.length }] }, layerId: VIEWPORT_LAYER_ID };
}

// Altura reservada embaixo (legenda e tabela de revisões) que a janela principal não cobre.
function reservedBottom(revisionRows: number): number {
  return SHEET_LEGEND_HEIGHT + (revisionRows > 0 ? 5 + 6 * revisionRows : 0);
}

/**
 * Cria um layout: papel, moldura e selo (se pedidos) e a janela principal sobre o modelo (se pedida). Devolve o
 * layout e o desenho com as camadas e a definição da folha que ele usa; `AddLayoutCommand` aplica os dois.
 */
export function createLayout(document: CadDocument, options: CreateLayoutOptions): CreateLayoutResult {
  const paper = layoutPaper(options.format, options.orientation, options.custom);
  let working = document;
  const entities: CadEntity[] = [];
  let area = { x: 10, y: 10, width: paper.widthMm - 20, height: paper.heightMm - 20 };
  const sheet = options.sheet === false || options.sheet === undefined || options.format === "custom" ? null : options.sheet;

  const withViewport = options.viewport === undefined ? true : options.viewport !== false;
  const request = options.viewport === undefined || options.viewport === false ? { id: `${options.id}~janela` } : options.viewport;
  const bounds = documentBoundingBox(document);

  if (sheet !== null && options.format !== "custom") {
    const format: SheetFormat = options.format;
    const frame = sheetFrameArea({ format, orientation: options.orientation });
    const reserved = reservedBottom(sheet.revisionRows ?? 0);
    area = { x: frame.left, y: sheetFormatSpec(format).margin, width: frame.width, height: Math.max(VIEWPORT_MIN_SIZE_MM, frame.height - reserved) };
  }

  // A escala da janela: a pedida, ou a maior da lista em que o modelo cabe no retângulo (1:100 sem modelo).
  const ratio = request.ratio ?? (bounds === null ? 1 / 100 : fitViewportScale(area.width, area.height, bounds, document.units));

  if (sheet !== null && options.format !== "custom") {
    const format: SheetFormat = options.format;
    // A folha é desenhada em mm de papel; o documento temporário usa mm para inseri-la na escala 1.
    const temporary: CadDocument = { ...working, units: "mm", entities: [], layouts: [] };
    const inserted = addSheetToDocument(temporary, {
      id: `${options.id}~folha`,
      format,
      orientation: options.orientation,
      position: { x: 0, y: paper.heightMm },
      plotScale: 1,
      numbering: false,
      ...(sheet.fold !== undefined ? { fold: sheet.fold } : {}),
      ...(sheet.revisionRows !== undefined ? { revisionRows: sheet.revisionRows } : {}),
      ...(sheet.projection !== undefined ? { projection: sheet.projection } : {}),
      // O documento temporário é em mm: a unidade da legenda é a do desenho.
      fields: { ...(withViewport && sheet.fields?.ESCALA === undefined ? { ESCALA: viewportScaleLabel(ratio) } : {}), ...(sheet.fields ?? {}), UNIDADE: sheet.fields?.UNIDADE || sheetUnitLabel(working) }
    });
    working = { ...working, layers: inserted.document.layers, ...(inserted.document.blocks !== undefined ? { blocks: inserted.document.blocks } : {}) };
    entities.push(...inserted.document.entities);
  }

  if (withViewport) {
    const withLayer = ensureViewportLayer(working);
    working = withLayer.document;
    const center = request.center ?? (bounds === null ? { x: 0, y: 0 } : { x: (bounds.minX + bounds.maxX) / 2, y: (bounds.minY + bounds.maxY) / 2 });
    entities.push({ id: request.id, type: "viewport", layerId: withLayer.layerId, ...area, center, scale: ratio });
  }

  return { document: working, layout: { id: options.id, name: options.name.trim().slice(0, MAX_LAYOUT_NAME_LENGTH) || "Layout", paper, entities } };
}

export type CreateLayoutFromSheetResult = CreateLayoutResult & Readonly<{ sheetId: string }>;

/**
 * Cria o layout de uma folha do modelo (as folhas de `addSheetToDocument`): mesmo formato, orientação, campos e
 * marcas de dobra, e uma janela sobre o trecho do modelo que a folha cobre, na escala de plotagem da folha.
 * `null` se a folha não existe ou está girada (a janela não gira).
 */
export function createLayoutFromSheet(document: CadDocument, sheetId: string, options: Readonly<{ id: string; name: string; viewportId: string }>): CreateLayoutFromSheetResult | null {
  const entry = listSheets(document, "document").find((candidate) => candidate.id === sheetId);
  const reference = document.entities.find((entity): entity is BlockReferenceEntity => entity.type === "block" && entity.id === sheetId);
  const definition = reference === undefined ? undefined : findBlockDefinition(document.blocks, reference.blockName);

  if (entry === undefined || reference === undefined || definition === undefined || Math.abs(reference.rotation ?? 0) > 1e-9) {
    return null;
  }

  const unitScale = convertUnit(1, "mm", document.units);
  const plotScale = (reference.scaleX ?? 1) / unitScale;

  if (!(plotScale > 0) || !Number.isFinite(plotScale)) {
    return null;
  }

  const spec = sheetFormatSpec(entry.options.format);
  const frame = sheetFrameArea(entry.options);
  const reserved = reservedBottom(entry.options.revisionRows ?? 0);
  const area = { x: frame.left, y: spec.margin, width: frame.width, height: Math.max(VIEWPORT_MIN_SIZE_MM, frame.height - reserved) };
  // O centro da janela no papel, nas coordenadas da definição (Y para baixo), levado ao modelo pela inserção.
  const center = transformPoint({ x: area.x + area.width / 2, y: area.y + area.height / 2 }, blockReferenceMatrix(reference, definition));

  const created = createLayout(document, {
    id: options.id,
    name: options.name,
    format: entry.options.format,
    orientation: entry.options.orientation,
    sheet: { fields: entry.fields, ...(entry.options.fold !== undefined ? { fold: entry.options.fold } : {}), ...(entry.options.revisionRows !== undefined ? { revisionRows: entry.options.revisionRows } : {}), ...(entry.options.projection !== undefined ? { projection: entry.options.projection } : {}) },
    viewport: { id: options.viewportId, ratio: 1 / plotScale, center }
  });

  return { ...created, sheetId };
}

// ---------------------------------------------------------------------------------------------------------------
// Numeração das folhas dos layouts

export type LayoutSheetRow = Readonly<{
  layoutId: string;
  name: string;
  number: number;
  expectedLabel: string;
  expectedDrawing: string | null;
  currentLabel: string;
  currentDrawing: string;
  stale: boolean;
}>;

function layoutSheetReference(layout: CadLayout): BlockReferenceEntity | undefined {
  return layout.entities.find((entity): entity is BlockReferenceEntity => entity.type === "block" && parseSheetBlockName(entity.blockName) !== null);
}

/** Os layouts que têm folha ABNT, na ordem das abas, com o número esperado e o atual. */
export function layoutSheetIndex(document: CadDocument, numbering: SheetNumbering = {}): ReadonlyArray<LayoutSheetRow> {
  const withSheet = (document.layouts ?? []).flatMap((layout) => {
    const reference = layoutSheetReference(layout);
    return reference === undefined ? [] : [{ layout, reference }];
  });
  const start = normalizedStart(numbering);
  const last = start + withSheet.length - 1;
  const prefix = numbering.drawingPrefix?.trim() ?? "";

  return withSheet.map(({ layout, reference }, index) => {
    const number = start + index;
    const expectedLabel = sheetLabel(number, last, numbering.format ?? "n/N");
    const expectedDrawing = prefix === "" ? null : drawingNumber(prefix, number);
    const currentLabel = reference.attributes?.FOLHA?.value ?? "";
    const currentDrawing = reference.attributes?.DESENHO?.value ?? "";

    return { layoutId: layout.id, name: layout.name, number, expectedLabel, expectedDrawing, currentLabel, currentDrawing, stale: currentLabel !== expectedLabel || (expectedDrawing !== null && currentDrawing !== expectedDrawing) };
  });
}

/** Numera as folhas dos layouts pela ordem das abas (campo Folha e, com prefixo, Desenho nº). */
export function numberLayoutSheets(document: CadDocument, numbering: SheetNumbering = {}): Readonly<{ document: CadDocument; count: number; changed: number }> {
  const rows = layoutSheetIndex(document, numbering);
  const byLayout = new Map(rows.map((row) => [row.layoutId, row]));
  let changed = 0;

  const layouts = (document.layouts ?? []).map((layout) => {
    const row = byLayout.get(layout.id);
    const reference = layoutSheetReference(layout);

    if (row === undefined || reference === undefined) {
      return layout;
    }

    const next: Record<string, NonNullable<BlockReferenceEntity["attributes"]>[string]> = { ...(reference.attributes ?? {}) };
    let touched = false;
    const write = (tag: string, value: string | null) => {
      if (value !== null && next[tag]?.value !== value) {
        next[tag] = { ...(next[tag] ?? {}), value };
        touched = true;
      }
    };

    write("FOLHA", row.expectedLabel);
    write("DESENHO", row.expectedDrawing);

    if (!touched) {
      return layout;
    }

    changed += 1;
    return { ...layout, entities: layout.entities.map((entity) => (entity.id === reference.id ? { ...reference, attributes: next } : entity)) };
  });

  return { document: changed === 0 ? document : { ...document, layouts }, count: rows.length, changed };
}

export class NumberLayoutsCommand implements CadCommand {
  readonly type = "NumberLayoutsCommand";
  readonly description = "Numbers the layout sheets.";
  private before: CadDocument["layouts"] | null = null;
  private lastResult: Readonly<{ count: number; changed: number }> | null = null;

  constructor(readonly numbering: SheetNumbering = {}) {}

  get id(): string {
    return "cmd_number_layouts";
  }

  get result(): Readonly<{ count: number; changed: number }> | null {
    return this.lastResult;
  }

  execute(document: CadDocument): CadDocument {
    this.before = document.layouts;
    const result = numberLayoutSheets(document, this.numbering);
    this.lastResult = { count: result.count, changed: result.changed };
    return result.document;
  }

  undo(document: CadDocument): CadDocument {
    if (this.before === undefined || this.before === null) {
      return document;
    }

    return { ...document, layouts: this.before };
  }
}

/** As janelas de um layout, na ordem das entidades. */
export function layoutViewports(layout: CadLayout): ReadonlyArray<ViewportEntity> {
  return layout.entities.filter((entity): entity is ViewportEntity => entity.type === "viewport");
}

/** Caixa envolvente do papel do layout em mm. */
export function layoutPaperBounds(layout: CadLayout): BoundingBox {
  return { minX: 0, minY: 0, maxX: layout.paper.widthMm, maxY: layout.paper.heightMm };
}

/** Cria uma janela no layout e, se faltar, a camada VIEWPORTS; um único desfazer remove os dois. */
export class CreateViewportCommand implements CadCommand {
  readonly type = "CreateViewportCommand";
  readonly description = "Creates a layout viewport.";
  private layersBefore: CadDocument["layers"] | null = null;

  constructor(readonly viewport: ViewportEntity) {}

  get id(): string {
    return `cmd_create_viewport_${this.viewport.id}`;
  }

  execute(document: CadDocument): CadDocument {
    this.layersBefore = document.layers;
    const { document: prepared, layerId } = ensureViewportLayer(document);
    const entity: ViewportEntity = { ...this.viewport, layerId };
    return { ...prepared, entities: [...prepared.entities, entity] };
  }

  undo(document: CadDocument): CadDocument {
    return { ...document, layers: this.layersBefore ?? document.layers, entities: document.entities.filter((entity) => entity.id !== this.viewport.id) };
  }
}

/** Muda a posição do layout na ordem das abas (desfazer volta à posição anterior). */
export class MoveLayoutCommand implements CadCommand {
  readonly type = "MoveLayoutCommand";
  readonly description = "Reorders the layout tabs.";
  private previousIndex = -1;

  constructor(readonly layoutId: string, readonly toIndex: number) {}

  get id(): string {
    return `cmd_move_layout_${this.layoutId}`;
  }

  execute(document: CadDocument): CadDocument {
    const layouts = [...(document.layouts ?? [])];
    this.previousIndex = layouts.findIndex((layout) => layout.id === this.layoutId);

    if (this.previousIndex < 0) {
      return document;
    }

    const [layout] = layouts.splice(this.previousIndex, 1);
    layouts.splice(Math.max(0, Math.min(layouts.length, this.toIndex)), 0, layout!);
    return { ...document, layouts };
  }

  undo(document: CadDocument): CadDocument {
    if (this.previousIndex < 0) {
      return document;
    }

    const layouts = [...(document.layouts ?? [])];
    const current = layouts.findIndex((layout) => layout.id === this.layoutId);

    if (current < 0) {
      return document;
    }

    const [layout] = layouts.splice(current, 1);
    layouts.splice(this.previousIndex, 0, layout!);
    return { ...document, layouts };
  }
}
