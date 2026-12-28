import {
  createEmptyDocument,
  type CadCommand,
  type CadDisplayUnit,
  type CadDocument,
  type CadLayer,
  type DimensionStyle
} from "./index";
import { isLineType, type LineType } from "./lineTypes";
import { addSheetToDocument, findSheetReference, isSheetFormat, type SheetFields, type SheetNumbering, type TemplateSheet } from "./sheet";

/**
 * Templates de documento: camadas (cor, tipo e espessura de linha), estilos de cota e unidades padronizados por
 * disciplina. O template é dado puro e serializável; criar um desenho a partir dele e aplicá-lo a um desenho
 * existente são funções puras do kernel, e a aplicação ao desenho aberto é um único comando com desfazer.
 */

export const DOCUMENT_TEMPLATE_VERSION = 1;

export type TemplateDiscipline = "general" | "civil" | "electrical" | "hydraulic" | "mechanical";

export const TEMPLATE_DISCIPLINES: ReadonlyArray<Readonly<{ id: TemplateDiscipline; label: string }>> = Object.freeze([
  Object.freeze({ id: "general" as const, label: "Geral" }),
  Object.freeze({ id: "civil" as const, label: "Civil e arquitetura" }),
  Object.freeze({ id: "electrical" as const, label: "Elétrica" }),
  Object.freeze({ id: "hydraulic" as const, label: "Hidráulica" }),
  Object.freeze({ id: "mechanical" as const, label: "Mecânica" })
]);

export function isTemplateDiscipline(value: unknown): value is TemplateDiscipline {
  return TEMPLATE_DISCIPLINES.some((discipline) => discipline.id === value);
}

export function templateDisciplineLabel(discipline: TemplateDiscipline): string {
  return TEMPLATE_DISCIPLINES.find((candidate) => candidate.id === discipline)?.label ?? discipline;
}

// A camada de um template; `lineThickness` segue a convenção do documento (1 = 0,25 mm).
export type TemplateLayer = Readonly<{
  name: string;
  color: string;
  lineType?: LineType;
  lineThickness?: number;
  visible?: boolean;
  locked?: boolean;
  // Para que serve a camada; aparece na pré-visualização do template.
  description?: string;
}>;

// Estilo de cota do template: os tamanhos são os do PAPEL (mm); `plotScale` os leva para o desenho.
export type TemplateDimensionStyle = Omit<DimensionStyle, "isDefault">;

export type DocumentTemplate = Readonly<{
  id: string;
  name: string;
  description: string;
  discipline: TemplateDiscipline;
  // Normas que o template segue (texto livre, ex.: "ABNT NBR 8403").
  standards: ReadonlyArray<string>;
  units: CadDocument["units"];
  displayUnit?: CadDisplayUnit;
  layers: ReadonlyArray<TemplateLayer>;
  // Camada ativa ao criar o desenho (por nome); sem ela vale a camada 0.
  activeLayerName?: string;
  dimensionStyles: ReadonlyArray<TemplateDimensionStyle>;
  activeDimensionStyleId?: string;
  // Denominador da escala de plotagem sugerida (50 = 1:50); 1 quando ausente.
  plotScale?: number;
  // Moldura e legenda (selo) que entram junto com o desenho novo.
  sheet?: TemplateSheet;
}>;

// Escalas da NBR 8196 (denominador de redução; menor que 1 = ampliação, ex.: 0,5 = 2:1).
export const PLOT_SCALES: ReadonlyArray<Readonly<{ label: string; value: number }>> = Object.freeze([
  { label: "10:1", value: 0.1 },
  { label: "5:1", value: 0.2 },
  { label: "2:1", value: 0.5 },
  { label: "1:1", value: 1 },
  { label: "1:2", value: 2 },
  { label: "1:5", value: 5 },
  { label: "1:10", value: 10 },
  { label: "1:20", value: 20 },
  { label: "1:25", value: 25 },
  { label: "1:50", value: 50 },
  { label: "1:75", value: 75 },
  { label: "1:100", value: 100 },
  { label: "1:125", value: 125 },
  { label: "1:200", value: 200 },
  { label: "1:500", value: 500 },
  { label: "1:1000", value: 1000 }
]);

export function plotScaleLabel(scale: number): string {
  const known = PLOT_SCALES.find((candidate) => candidate.value === scale);

  if (known !== undefined) {
    return known.label;
  }

  return scale >= 1 ? `1:${formatNumber(scale)}` : `${formatNumber(1 / scale)}:1`;
}

function formatNumber(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

function round(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

// Multiplica os tamanhos do estilo de cota (papel → desenho, ou o inverso com o fator inverso).
export function scaleDimensionStyle<T extends Pick<DimensionStyle, "textHeight" | "arrowSize" | "extensionOffset" | "extensionOvershoot">>(style: T, factor: number): T {
  if (!(factor > 0) || !Number.isFinite(factor) || factor === 1) {
    return style;
  }

  return {
    ...style,
    textHeight: round(style.textHeight * factor),
    arrowSize: round(style.arrowSize * factor),
    extensionOffset: round(style.extensionOffset * factor),
    extensionOvershoot: round(style.extensionOvershoot * factor)
  };
}

function slug(text: string): string {
  const base = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

  return base === "" ? "x" : base;
}

function uniqueId(prefix: string, text: string, taken: Set<string>): string {
  const base = `${prefix}_${slug(text)}`;
  let candidate = base;
  let counter = 2;

  while (taken.has(candidate)) {
    candidate = `${base}_${counter}`;
    counter += 1;
  }

  taken.add(candidate);
  return candidate;
}

const sameName = (first: string, second: string): boolean => first.trim().toLowerCase() === second.trim().toLowerCase();

// A camada 0 do documento: o template a chama "0" ou "Layer 0" (ou nem a cita).
const isZeroLayerName = (name: string): boolean => sameName(name, "0") || sameName(name, "Layer 0");

export type ApplyTemplateOptions = Readonly<{
  // Escala de plotagem: os tamanhos dos estilos de cota (do papel) são multiplicados por ela. Padrão: a do template.
  plotScale?: number;
  // O que fazer com camadas e estilos que já existem com o mesmo nome: atualizar ou manter como estão.
  existing?: "update" | "keep";
  // Adotar as unidades do template (criar um desenho sempre as adota).
  applyUnits?: boolean;
  // Tornar ativa a camada do template.
  activateLayer?: boolean;
  // Tornar ativo o estilo de cota do template.
  activateDimensionStyle?: boolean;
  // Inserir a folha do template (padrão: sim ao criar um desenho, não ao aplicar a um desenho existente).
  insertSheet?: boolean;
  // Id da inserção da folha (o chamador garante que seja único); sem ele a folha não entra.
  sheetId?: string;
  // Valores da legenda que valem mais que os do template (projeto, título, data...).
  sheetFields?: SheetFields;
  // Numeração das folhas do desenho depois de inserir a da template (padrão: numera; false desliga).
  sheetNumbering?: SheetNumbering | false;
}>;

export type ApplyTemplateReport = Readonly<{
  addedLayers: ReadonlyArray<string>;
  updatedLayers: ReadonlyArray<string>;
  keptLayers: ReadonlyArray<string>;
  addedDimensionStyles: ReadonlyArray<string>;
  updatedDimensionStyles: ReadonlyArray<string>;
  keptDimensionStyles: ReadonlyArray<string>;
  sheetInserted: boolean;
}>;

export type ApplyTemplateResult = Readonly<{ document: CadDocument; report: ApplyTemplateReport }>;

export function effectivePlotScale(template: Pick<DocumentTemplate, "plotScale">, options?: Pick<ApplyTemplateOptions, "plotScale">): number {
  const scale = options?.plotScale ?? template.plotScale ?? 1;
  return scale > 0 && Number.isFinite(scale) ? scale : 1;
}

function layerFromTemplate(source: TemplateLayer, id: string, order: number, previous?: CadLayer): CadLayer {
  const base = previous ?? { id, name: source.name, color: source.color, visible: true, locked: false, order };
  const { lineType: _lineType, lineThickness: _lineThickness, ...rest } = base;

  return {
    ...rest,
    color: source.color,
    ...(source.visible !== undefined ? { visible: source.visible } : {}),
    ...(source.locked !== undefined ? { locked: source.locked } : {}),
    ...(source.lineType !== undefined && source.lineType !== "solid" ? { lineType: source.lineType } : {}),
    ...(source.lineThickness !== undefined ? { lineThickness: source.lineThickness } : {})
  };
}

/**
 * Aplica o template a um documento sem tocar nas entidades: as camadas e os estilos de cota do template entram
 * (os de mesmo nome são atualizados ou mantidos, conforme `existing`) e, se pedido, unidades e ativos mudam.
 */
export function applyTemplateToDocument(document: CadDocument, template: DocumentTemplate, options: ApplyTemplateOptions = {}): ApplyTemplateResult {
  const mode = options.existing ?? "update";
  const factor = effectivePlotScale(template, options);
  const layers: CadLayer[] = [...document.layers];
  const takenLayerIds = new Set(layers.map((layer) => layer.id));
  const addedLayers: string[] = [];
  const updatedLayers: string[] = [];
  const keptLayers: string[] = [];
  const idByTemplateLayerName = new Map<string, string>();

  for (const source of template.layers) {
    const index = layers.findIndex((layer) => sameName(layer.name, source.name) || (isZeroLayerName(source.name) && layer.id === "layer_0"));

    if (index >= 0) {
      const found = layers[index]!;
      idByTemplateLayerName.set(source.name, found.id);

      if (mode === "update") {
        layers[index] = layerFromTemplate(source, found.id, found.order, found);
        updatedLayers.push(found.name);
      } else {
        keptLayers.push(found.name);
      }

      continue;
    }

    const id = uniqueId("layer", source.name, takenLayerIds);
    layers.push(layerFromTemplate(source, id, layers.length));
    idByTemplateLayerName.set(source.name, id);
    addedLayers.push(source.name);
  }

  const styles: DimensionStyle[] = [...document.dimensionStyles];
  const takenStyleIds = new Set(styles.map((style) => style.id));
  const addedDimensionStyles: string[] = [];
  const updatedDimensionStyles: string[] = [];
  const keptDimensionStyles: string[] = [];
  const idByTemplateStyleId = new Map<string, string>();

  for (const source of template.dimensionStyles) {
    const scaled = scaleDimensionStyle(source, factor);
    const index = styles.findIndex((style) => sameName(style.name, source.name));

    if (index >= 0) {
      const found = styles[index]!;
      idByTemplateStyleId.set(source.id, found.id);

      if (mode === "update") {
        styles[index] = { ...scaled, id: found.id, ...(found.isDefault !== undefined ? { isDefault: found.isDefault } : {}) };
        updatedDimensionStyles.push(found.name);
      } else {
        keptDimensionStyles.push(found.name);
      }

      continue;
    }

    const id = uniqueId("dimstyle", source.name, takenStyleIds);
    styles.push({ ...scaled, id });
    idByTemplateStyleId.set(source.id, id);
    addedDimensionStyles.push(source.name);
  }

  const activeLayerId = options.activateLayer === true && template.activeLayerName !== undefined
    ? idByTemplateLayerName.get(template.activeLayerName) ?? document.activeLayerId
    : document.activeLayerId;
  const activeDimensionStyleId = options.activateDimensionStyle !== false && template.activeDimensionStyleId !== undefined
    ? idByTemplateStyleId.get(template.activeDimensionStyleId) ?? document.activeDimensionStyleId
    : document.activeDimensionStyleId;
  const adoptUnits = options.applyUnits === true;

  const next: CadDocument = {
    ...document,
    layers,
    dimensionStyles: styles,
    activeLayerId,
    activeDimensionStyleId,
    ...(adoptUnits ? { units: template.units } : {})
  };
  const { displayUnit: _displayUnit, ...withoutDisplay } = next;
  const result: CadDocument = adoptUnits && template.displayUnit !== undefined
    ? { ...withoutDisplay, displayUnit: template.displayUnit }
    : adoptUnits
      ? withoutDisplay
      : next;

  const sheet = options.insertSheet === true && options.sheetId !== undefined ? template.sheet : undefined;
  const withSheet = sheet === undefined
    ? result
    : addSheetToDocument(result, {
        id: options.sheetId!,
        format: sheet.format,
        orientation: sheet.orientation,
        ...(sheet.revisionRows !== undefined ? { revisionRows: sheet.revisionRows } : {}),
        ...(sheet.fold !== undefined ? { fold: sheet.fold } : {}),
        ...(sheet.projection !== undefined ? { projection: sheet.projection } : {}),
        plotScale: factor,
        ...(options.sheetNumbering !== undefined ? { numbering: options.sheetNumbering } : {}),
        fields: { DISCIPLINA: templateDisciplineLabel(template.discipline), ESCALA: plotScaleLabel(factor), ...sheet.fields, ...options.sheetFields }
      }).document;

  return {
    document: withSheet,
    report: { addedLayers, updatedLayers, keptLayers, addedDimensionStyles, updatedDimensionStyles, keptDimensionStyles, sheetInserted: sheet !== undefined }
  };
}

/**
 * O desenho novo de um template: só as camadas e os estilos do template (a camada 0 sempre existe), nas
 * unidades dele, com a camada e o estilo de cota ativos que ele define.
 */
export function createDocumentFromTemplate(template: DocumentTemplate, options: ApplyTemplateOptions & Readonly<{ id: string }>): CadDocument {
  const empty = createEmptyDocument(options.id);
  const base: CadDocument = {
    ...empty,
    units: template.units,
    layers: empty.layers.map((layer) => ({ ...layer, name: "0" })),
    dimensionStyles: [],
    activeDimensionStyleId: ""
  };
  const { displayUnit: _displayUnit, ...withoutDisplay } = base;
  const start: CadDocument = template.displayUnit !== undefined ? { ...withoutDisplay, displayUnit: template.displayUnit } : withoutDisplay;
  const applied = applyTemplateToDocument(start, template, {
    ...options,
    existing: "update",
    activateLayer: true,
    activateDimensionStyle: true,
    insertSheet: options.insertSheet ?? true,
    sheetId: options.sheetId ?? `${options.id}_folha`
  });
  const document = applied.document;

  // Todo desenho tem ao menos um estilo de cota: o padrão do kernel entra se o template não trouxe nenhum.
  if (document.dimensionStyles.length === 0) {
    return { ...document, dimensionStyles: empty.dimensionStyles, activeDimensionStyleId: empty.activeDimensionStyleId };
  }

  const active = document.dimensionStyles.some((style) => style.id === document.activeDimensionStyleId)
    ? document.activeDimensionStyleId
    : document.dimensionStyles[0]!.id;

  return {
    ...document,
    activeDimensionStyleId: active,
    dimensionStyles: document.dimensionStyles.map((style, index) => ({ ...style, isDefault: index === 0 }))
  };
}

export type ExtractTemplateOptions = Readonly<{
  id: string;
  name: string;
  description?: string;
  discipline?: TemplateDiscipline;
  standards?: ReadonlyArray<string>;
  // Escala em que o desenho está: os tamanhos dos estilos de cota voltam para o papel (divididos por ela).
  plotScale?: number;
  // Levar a folha do desenho (formato, orientação, revisões e legenda) para o template.
  includeSheet?: boolean;
}>;

/** Extrai um template do desenho: camadas, estilos de cota (em mm de papel), unidades e ativos. */
export function extractTemplateFromDocument(document: CadDocument, options: ExtractTemplateOptions): DocumentTemplate {
  const plotScale = options.plotScale !== undefined && options.plotScale > 0 && Number.isFinite(options.plotScale) ? options.plotScale : 1;
  const ordered = [...document.layers].sort((first, second) => first.order - second.order);
  const layers: TemplateLayer[] = ordered
    .filter((layer) => layer.id !== "layer_0")
    .map((layer) => ({
      name: layer.name,
      color: layer.color,
      ...(layer.lineType !== undefined && layer.lineType !== "solid" ? { lineType: layer.lineType } : {}),
      ...(layer.lineThickness !== undefined ? { lineThickness: layer.lineThickness } : {}),
      ...(layer.visible === false ? { visible: false } : {}),
      ...(layer.locked ? { locked: true } : {})
    }));
  const active = document.layers.find((layer) => layer.id === document.activeLayerId);
  const found = options.includeSheet === true ? findSheetReference(document) : null;
  // Campos que acompanham o template: os fixos do escritório; o que é de cada desenho (projeto, título, data...) fica de fora.
  const fixedFields = found === null ? {} : Object.fromEntries(Object.entries(found.fields).filter(([tag, value]) => ["EMPRESA", "DISCIPLINA"].includes(tag) && value !== ""));

  return {
    id: options.id,
    name: options.name,
    description: options.description ?? "",
    discipline: options.discipline ?? "general",
    standards: options.standards ?? [],
    units: document.units,
    ...(document.displayUnit !== undefined ? { displayUnit: document.displayUnit } : {}),
    layers,
    ...(active !== undefined && active.id !== "layer_0" ? { activeLayerName: active.name } : {}),
    dimensionStyles: document.dimensionStyles.map((style) => {
      const { isDefault: _isDefault, ...rest } = style;
      return scaleDimensionStyle(rest, 1 / plotScale);
    }),
    activeDimensionStyleId: document.activeDimensionStyleId,
    ...(plotScale !== 1 ? { plotScale } : {}),
    ...(found !== null
      ? {
          sheet: {
            format: found.options.format,
            orientation: found.options.orientation,
            ...(found.options.revisionRows !== undefined ? { revisionRows: found.options.revisionRows } : {}),
            ...(found.options.fold !== undefined ? { fold: found.options.fold } : {}),
            ...(found.options.projection !== undefined ? { projection: found.options.projection } : {}),
            ...(Object.keys(fixedFields).length > 0 ? { fields: fixedFields } : {})
          }
        }
      : {})
  };
}

// Resumo para a pré-visualização: contagens e o que o template usa de tipos e espessuras de linha.
export type TemplateSummary = Readonly<{
  layerCount: number;
  dimensionStyleCount: number;
  lineTypes: ReadonlyArray<LineType>;
  lineWidthsMm: ReadonlyArray<number>;
}>;

export function summarizeTemplate(template: DocumentTemplate): TemplateSummary {
  const types = new Set<LineType>();
  const widths = new Set<number>();

  for (const layer of template.layers) {
    types.add(layer.lineType ?? "solid");
    widths.add(Math.round((layer.lineThickness ?? 1) * 0.25 * 1000) / 1000);
  }

  return {
    layerCount: template.layers.length,
    dimensionStyleCount: template.dimensionStyles.length,
    lineTypes: [...types],
    lineWidthsMm: [...widths].sort((first, second) => first - second)
  };
}

/** Verificação estrutural de um template (usada pelo cad-io ao ler arquivos); devolve os problemas encontrados. */
export function templateProblems(template: DocumentTemplate): ReadonlyArray<string> {
  const problems: string[] = [];
  const names = new Set<string>();

  for (const layer of template.layers) {
    const key = layer.name.trim().toLowerCase();

    if (layer.name.trim() === "") {
      problems.push("Camada sem nome.");
    } else if (names.has(key)) {
      problems.push(`Camada repetida: ${layer.name}.`);
    }

    names.add(key);

    if (layer.lineType !== undefined && !isLineType(layer.lineType)) {
      problems.push(`Tipo de linha desconhecido na camada ${layer.name}.`);
    }
  }

  const styleIds = new Set<string>();

  for (const style of template.dimensionStyles) {
    if (styleIds.has(style.id)) {
      problems.push(`Estilo de cota repetido: ${style.id}.`);
    }

    styleIds.add(style.id);
  }

  if (template.activeDimensionStyleId !== undefined && !styleIds.has(template.activeDimensionStyleId)) {
    problems.push("O estilo de cota ativo não existe no template.");
  }

  if (template.sheet !== undefined && !isSheetFormat(template.sheet.format)) {
    problems.push("Formato de folha desconhecido.");
  }

  if (template.activeLayerName !== undefined && !names.has(template.activeLayerName.trim().toLowerCase()) && !isZeroLayerName(template.activeLayerName)) {
    problems.push("A camada ativa não existe no template.");
  }

  return problems;
}

/**
 * Aplica um template ao desenho aberto num único comando: um desfazer devolve camadas, estilos de cota, ativos e
 * unidades exatamente como estavam. `report` conta o que entrou e o que foi atualizado depois de executado.
 */
export class ApplyDocumentTemplateCommand implements CadCommand {
  readonly type = "ApplyDocumentTemplateCommand";
  readonly description: string;
  private before: Pick<CadDocument, "layers" | "dimensionStyles" | "activeLayerId" | "activeDimensionStyleId" | "units" | "displayUnit" | "entities" | "blocks"> | null = null;
  private lastReport: ApplyTemplateReport | null = null;

  constructor(readonly template: DocumentTemplate, readonly options: ApplyTemplateOptions = {}) {
    this.description = `Applies the template ${template.name}.`;
  }

  get id(): string {
    return `cmd_apply_template_${this.template.id}`;
  }

  get report(): ApplyTemplateReport | null {
    return this.lastReport;
  }

  execute(document: CadDocument): CadDocument {
    this.before = {
      layers: document.layers,
      dimensionStyles: document.dimensionStyles,
      activeLayerId: document.activeLayerId,
      activeDimensionStyleId: document.activeDimensionStyleId,
      units: document.units,
      entities: document.entities,
      ...(document.blocks !== undefined ? { blocks: document.blocks } : {}),
      ...(document.displayUnit !== undefined ? { displayUnit: document.displayUnit } : {})
    };
    const result = applyTemplateToDocument(document, this.template, this.options);
    this.lastReport = result.report;
    return result.document;
  }

  undo(document: CadDocument): CadDocument {
    if (this.before === null) {
      return document;
    }

    const { displayUnit: _displayUnit, blocks: _blocks, ...rest } = document;
    const restored: CadDocument = {
      ...rest,
      ...(this.before.blocks !== undefined ? { blocks: this.before.blocks } : {}),
      entities: this.before.entities,
      layers: this.before.layers,
      dimensionStyles: this.before.dimensionStyles,
      activeLayerId: this.before.activeLayerId,
      activeDimensionStyleId: this.before.activeDimensionStyleId,
      units: this.before.units
    };

    return this.before.displayUnit !== undefined ? { ...restored, displayUnit: this.before.displayUnit } : restored;
  }
}

/**
 * Troca o desenho inteiro por outro (ex.: um desenho novo criado de um template) num único comando: o desfazer
 * devolve o desenho anterior por completo (entidades, camadas, estilos, blocos e unidades).
 */
export class ReplaceDocumentCommand implements CadCommand {
  readonly type = "ReplaceDocumentCommand";
  private previous: CadDocument | null = null;

  constructor(readonly next: CadDocument, readonly description = "Replaces the whole document.") {}

  get id(): string {
    return `cmd_replace_document_${this.next.id}`;
  }

  execute(document: CadDocument): CadDocument {
    this.previous = document;
    return this.next;
  }

  undo(document: CadDocument): CadDocument {
    return this.previous ?? document;
  }
}
