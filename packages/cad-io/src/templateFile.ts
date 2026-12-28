import {
  DOCUMENT_TEMPLATE_VERSION,
  isLineType,
  isSheetFormat,
  isTemplateDiscipline,
  SHEET_FIELDS,
  SHEET_FOLD_LIMITS,
  normalizeSheetFold,
  MAX_SHEET_REVISION_ROWS,
  templateProblems,
  type DocumentTemplate,
  type TemplateDimensionStyle,
  type SheetFold,
  type TemplateSheet,
  type TemplateLayer
} from "@cad-web/cad-core";
import { DIMENSION_ARROW_TYPES, type DimensionArrowType } from "@cad-web/cad-geometry";
import { CadIoValidationError } from "./json";

/**
 * Arquivo de template de documento (`.cadtemplate.json`): um template por arquivo, com formato e versão, lido com
 * validação estrita (arquivos vêm de fora: outras máquinas, outras empresas) e sem executar nada.
 */

export const DOCUMENT_TEMPLATE_FORMAT = "cad-web.document-template";
export const DOCUMENT_TEMPLATE_FILE_EXTENSION = ".cadtemplate.json";

const MAX_LAYERS = 500;
const MAX_DIMENSION_STYLES = 100;
const MAX_STANDARDS = 50;
const MAX_TEXT = 200;
const MAX_DESCRIPTION = 2000;
const UNITS = ["mm", "cm", "m", "in"] as const;
const DISPLAY_UNITS = ["um", "mm", "cm", "m", "km"] as const;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

export type DocumentTemplateFile = Readonly<{
  format: typeof DOCUMENT_TEMPLATE_FORMAT;
  version: number;
  template: DocumentTemplate;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, path: string, options: { optional?: boolean; max?: number; allowEmpty?: boolean } = {}): string | undefined {
  if (value === undefined && options.optional === true) {
    return undefined;
  }

  if (typeof value !== "string" || (options.allowEmpty !== true && value.trim() === "")) {
    throw new CadIoValidationError("Expected a non-empty string", path);
  }

  if (value.length > (options.max ?? MAX_TEXT)) {
    throw new CadIoValidationError(`Text longer than ${options.max ?? MAX_TEXT} characters`, path);
  }

  return value;
}

function positive(value: unknown, path: string, max = 1e6): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > max) {
    throw new CadIoValidationError("Expected a positive finite number", path);
  }

  return value;
}

function nonNegative(value: unknown, path: string, max = 1e6): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > max) {
    throw new CadIoValidationError("Expected a non-negative finite number", path);
  }

  return value;
}

function oneOf<T extends string>(value: unknown, allowed: ReadonlyArray<T>, path: string): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new CadIoValidationError(`Value must be one of: ${allowed.join(", ")}`, path);
  }

  return value as T;
}

function color(value: unknown, path: string): string {
  if (typeof value !== "string" || !HEX_COLOR.test(value)) {
    throw new CadIoValidationError("Expected a #rrggbb color", path);
  }

  return value.toLowerCase();
}

function parseLayer(value: unknown, path: string): TemplateLayer {
  if (!isRecord(value)) {
    throw new CadIoValidationError("Template layer must be an object", path);
  }

  const description = text(value.description, `${path}.description`, { optional: true, max: MAX_DESCRIPTION, allowEmpty: true });

  if (value.lineType !== undefined && !isLineType(value.lineType)) {
    throw new CadIoValidationError("Line type is not supported", `${path}.lineType`);
  }

  if (value.visible !== undefined && typeof value.visible !== "boolean") {
    throw new CadIoValidationError("Expected a boolean", `${path}.visible`);
  }

  if (value.locked !== undefined && typeof value.locked !== "boolean") {
    throw new CadIoValidationError("Expected a boolean", `${path}.locked`);
  }

  return {
    name: text(value.name, `${path}.name`)!.trim(),
    color: color(value.color, `${path}.color`),
    ...(value.lineType !== undefined ? { lineType: value.lineType as TemplateLayer["lineType"] & string } : {}),
    ...(value.lineThickness !== undefined ? { lineThickness: positive(value.lineThickness, `${path}.lineThickness`, 100) } : {}),
    ...(value.visible !== undefined ? { visible: value.visible as boolean } : {}),
    ...(value.locked !== undefined ? { locked: value.locked as boolean } : {}),
    ...(description !== undefined && description !== "" ? { description } : {})
  };
}

function parseDimensionStyle(value: unknown, path: string): TemplateDimensionStyle {
  if (!isRecord(value)) {
    throw new CadIoValidationError("Dimension style must be an object", path);
  }

  const optionalColor = (key: "color" | "textColor" | "lineColor") =>
    value[key] === undefined ? {} : { [key]: color(value[key], `${path}.${key}`) };

  return {
    id: text(value.id, `${path}.id`)!,
    name: text(value.name, `${path}.name`)!.trim(),
    textHeight: positive(value.textHeight, `${path}.textHeight`),
    arrowSize: positive(value.arrowSize, `${path}.arrowSize`),
    extensionOffset: nonNegative(value.extensionOffset, `${path}.extensionOffset`),
    extensionOvershoot: nonNegative(value.extensionOvershoot, `${path}.extensionOvershoot`),
    precision: Math.min(8, Math.round(nonNegative(value.precision, `${path}.precision`, 8))),
    unitSuffix: text(value.unitSuffix, `${path}.unitSuffix`, { allowEmpty: true, max: 20 })!,
    arrowType: oneOf<DimensionArrowType>(value.arrowType, DIMENSION_ARROW_TYPES, `${path}.arrowType`),
    ...optionalColor("color"),
    ...optionalColor("textColor"),
    ...optionalColor("lineColor"),
    ...(value.scale !== undefined ? { scale: positive(value.scale, `${path}.scale`) } : {})
  };
}

function parseSheet(value: unknown, path: string): TemplateSheet {
  if (!isRecord(value)) {
    throw new CadIoValidationError("Sheet must be an object", path);
  }

  if (!isSheetFormat(value.format)) {
    throw new CadIoValidationError("Sheet format must be A0, A1, A2, A3 or A4", `${path}.format`);
  }

  const orientation = oneOf(value.orientation, ["landscape", "portrait"] as const, `${path}.orientation`);
  const rows = value.revisionRows === undefined ? 0 : nonNegative(value.revisionRows, `${path}.revisionRows`, MAX_SHEET_REVISION_ROWS);
  let fields: Record<string, string> | undefined;
  let fold: SheetFold | undefined;

  if (value.fold !== undefined) {
    if (!isRecord(value.fold)) {
      throw new CadIoValidationError("Sheet fold must be an object", `${path}.fold`);
    }

    const measure = (key: "vertical" | "horizontal" | "corner", min: number, max: number): number => {
      const number = value.fold && (value.fold as Record<string, unknown>)[key];

      if (typeof number !== "number" || !Number.isInteger(number) || number < min || number > max) {
        throw new CadIoValidationError(`Fold ${key} must be an integer from ${min} to ${max} mm`, `${path}.fold.${key}`);
      }

      return number;
    };

    fold = normalizeSheetFold(value.format, {
      vertical: measure("vertical", SHEET_FOLD_LIMITS.min, SHEET_FOLD_LIMITS.max),
      horizontal: measure("horizontal", SHEET_FOLD_LIMITS.min, SHEET_FOLD_LIMITS.max),
      corner: measure("corner", 0, SHEET_FOLD_LIMITS.cornerMax)
    });
  }

  if (value.fields !== undefined) {
    if (!isRecord(value.fields)) {
      throw new CadIoValidationError("Sheet fields must be an object", `${path}.fields`);
    }

    const known = new Set<string>(SHEET_FIELDS.map((field) => field.tag));
    fields = {};

    for (const [tag, fieldValue] of Object.entries(value.fields)) {
      if (!known.has(tag)) {
        throw new CadIoValidationError(`Unknown sheet field: ${tag}`, `${path}.fields.${tag}`);
      }

      fields[tag] = text(fieldValue, `${path}.fields.${tag}`, { allowEmpty: true, max: 200 })!;
    }
  }

  const projection = value.projection;

  if (projection !== undefined && projection !== "first" && projection !== "third") {
    throw new CadIoValidationError("Sheet projection must be first or third", `${path}.projection`);
  }

  return {
    format: value.format,
    orientation,
    ...(rows > 0 ? { revisionRows: Math.floor(rows) } : {}),
    ...(fold !== undefined ? { fold } : {}),
    ...(projection !== undefined ? { projection } : {}),
    ...(fields !== undefined ? { fields } : {})
  };
}

/** Valida um template qualquer (objeto vindo de JSON). Lança `CadIoValidationError` com o caminho do problema. */
export function parseDocumentTemplateObject(value: unknown, path = "$.template"): DocumentTemplate {
  if (!isRecord(value)) {
    throw new CadIoValidationError("Template must be an object", path);
  }

  if (!Array.isArray(value.layers) || value.layers.length > MAX_LAYERS) {
    throw new CadIoValidationError(`Expected a list of up to ${MAX_LAYERS} layers`, `${path}.layers`);
  }

  if (!Array.isArray(value.dimensionStyles) || value.dimensionStyles.length > MAX_DIMENSION_STYLES) {
    throw new CadIoValidationError(`Expected a list of up to ${MAX_DIMENSION_STYLES} dimension styles`, `${path}.dimensionStyles`);
  }

  const standardsSource = value.standards === undefined ? [] : value.standards;

  if (!Array.isArray(standardsSource) || standardsSource.length > MAX_STANDARDS) {
    throw new CadIoValidationError("Expected a list of standards", `${path}.standards`);
  }

  const description = text(value.description, `${path}.description`, { optional: true, max: MAX_DESCRIPTION, allowEmpty: true }) ?? "";
  const activeLayerName = text(value.activeLayerName, `${path}.activeLayerName`, { optional: true });
  const activeDimensionStyleId = text(value.activeDimensionStyleId, `${path}.activeDimensionStyleId`, { optional: true });

  if (value.discipline !== undefined && !isTemplateDiscipline(value.discipline)) {
    throw new CadIoValidationError("Discipline is not supported", `${path}.discipline`);
  }

  const template: DocumentTemplate = {
    id: text(value.id, `${path}.id`)!,
    name: text(value.name, `${path}.name`)!.trim(),
    description,
    discipline: value.discipline === undefined ? "general" : (value.discipline as DocumentTemplate["discipline"]),
    standards: standardsSource.map((standard, index) => text(standard, `${path}.standards[${index}]`)!),
    units: oneOf(value.units, UNITS, `${path}.units`),
    ...(value.displayUnit !== undefined ? { displayUnit: oneOf(value.displayUnit, DISPLAY_UNITS, `${path}.displayUnit`) } : {}),
    layers: (value.layers as unknown[]).map((layer, index) => parseLayer(layer, `${path}.layers[${index}]`)),
    ...(activeLayerName !== undefined ? { activeLayerName } : {}),
    dimensionStyles: (value.dimensionStyles as unknown[]).map((style, index) => parseDimensionStyle(style, `${path}.dimensionStyles[${index}]`)),
    ...(activeDimensionStyleId !== undefined ? { activeDimensionStyleId } : {}),
    ...(value.plotScale !== undefined ? { plotScale: positive(value.plotScale, `${path}.plotScale`, 1e5) } : {}),
    ...(value.sheet !== undefined ? { sheet: parseSheet(value.sheet, `${path}.sheet`) } : {})
  };

  const problems = templateProblems(template);

  if (problems.length > 0) {
    throw new CadIoValidationError(problems[0]!, path);
  }

  return template;
}

export function serializeDocumentTemplate(template: DocumentTemplate, options: { pretty?: boolean } = {}): string {
  const file: DocumentTemplateFile = { format: DOCUMENT_TEMPLATE_FORMAT, version: DOCUMENT_TEMPLATE_VERSION, template };
  return JSON.stringify(file, null, options.pretty === false ? undefined : 2);
}

/** Lê um arquivo de template (texto JSON ou objeto já lido), validando formato, versão e conteúdo. */
export function parseDocumentTemplate(source: string | unknown): DocumentTemplate {
  let value: unknown = source;

  if (typeof source === "string") {
    try {
      value = JSON.parse(source);
    } catch {
      throw new CadIoValidationError("The file is not valid JSON", "$");
    }
  }

  if (!isRecord(value) || value.format !== DOCUMENT_TEMPLATE_FORMAT) {
    throw new CadIoValidationError(`Expected format "${DOCUMENT_TEMPLATE_FORMAT}"`, "$.format");
  }

  if (typeof value.version !== "number" || !Number.isInteger(value.version) || value.version < 1) {
    throw new CadIoValidationError("Invalid template file version", "$.version");
  }

  if (value.version > DOCUMENT_TEMPLATE_VERSION) {
    throw new CadIoValidationError(`Template file version ${value.version} is newer than this app supports (${DOCUMENT_TEMPLATE_VERSION})`, "$.version");
  }

  return parseDocumentTemplateObject(value.template);
}
