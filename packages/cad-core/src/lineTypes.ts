/**
 * Tipos de linha do CAD-WEB (ABNT NBR 8403): contínua, tracejada, pontilhada, traço-ponto, de centro e oculta.
 *
 * Cada tipo tem o padrão de traços para a tela e o SVG (comprimentos em unidades de tela, positivos desenham e
 * negativos não existem aqui: a lista alterna traço, vazio, traço, vazio...) e o padrão do DXF (em unidades do
 * desenho, com traço > 0, vazio < 0 e ponto = 0). A camada pode definir o tipo e a espessura de linha; a entidade
 * que não tem o próprio valor herda o da camada ("por camada").
 */
export type LineType = "solid" | "dashed" | "dotted" | "dashdot" | "center" | "hidden";

export type LineTypeInfo = Readonly<{
  id: LineType;
  label: string;
  // Nome do tipo de linha no DXF (acad.lin).
  dxfName: string;
  dxfDescription: string;
  // Tela e SVG: traço, vazio, traço, vazio... Vazio = contínua.
  pattern: ReadonlyArray<number>;
  // DXF: traço (> 0), vazio (< 0) e ponto (0), em unidades do desenho.
  dxfPattern: ReadonlyArray<number>;
}>;

export const LINE_TYPES: ReadonlyArray<LineTypeInfo> = Object.freeze([
  { id: "solid", label: "Contínua", dxfName: "Continuous", dxfDescription: "Solid line", pattern: [], dxfPattern: [] },
  { id: "dashed", label: "Tracejada", dxfName: "DASHED", dxfDescription: "Dashed __ __ __", pattern: [8, 6], dxfPattern: [12, -6] },
  { id: "dotted", label: "Pontilhada", dxfName: "DOT", dxfDescription: "Dot . . . .", pattern: [2, 4], dxfPattern: [0, -6] },
  { id: "dashdot", label: "Traço e ponto", dxfName: "DASHDOT", dxfDescription: "Dash dot __ . __ . __", pattern: [12, 3, 2, 3], dxfPattern: [12, -3, 0, -3] },
  { id: "center", label: "Centro", dxfName: "CENTER", dxfDescription: "Center ____ _ ____ _ ____", pattern: [16, 3, 4, 3], dxfPattern: [24, -3, 6, -3] },
  { id: "hidden", label: "Oculta", dxfName: "HIDDEN", dxfDescription: "Hidden __ __ __ __", pattern: [5, 4], dxfPattern: [6, -4] }
] as ReadonlyArray<LineTypeInfo>);

const BY_ID = new Map<string, LineTypeInfo>(LINE_TYPES.map((info) => [info.id, info]));

export function isLineType(value: unknown): value is LineType {
  return typeof value === "string" && BY_ID.has(value);
}

export function lineTypeInfo(type: LineType | undefined): LineTypeInfo {
  return BY_ID.get(type ?? "solid") ?? LINE_TYPES[0]!;
}

// Padrão de traços para a tela e o SVG; vazio para contínua ou desconhecido.
export function lineTypePattern(type: LineType | undefined): ReadonlyArray<number> {
  return lineTypeInfo(type).pattern;
}

/**
 * Tipo de linha efetivo de uma entidade: o próprio, senão o da camada, senão contínua. A herança é "por camada":
 * entidade sem `lineType` segue a camada, inclusive quando a camada muda depois.
 */
export function resolveLineType(entityLineType: LineType | undefined, layerLineType: LineType | undefined): LineType {
  return entityLineType ?? layerLineType ?? "solid";
}

/** Espessura efetiva (`lineThickness`, 1 = 0,25 mm): a da entidade, senão a da camada, senão `fallback`. */
export function resolveLineThickness(entityThickness: number | undefined, layerThickness: number | undefined, fallback = 1): number {
  return entityThickness ?? layerThickness ?? fallback;
}

// Espessuras de linha padronizadas pela NBR 8403 (mm) e a conversão para `lineThickness` (1 = 0,25 mm).
export const NBR_LINE_WIDTHS_MM: ReadonlyArray<number> = Object.freeze([0.13, 0.18, 0.25, 0.35, 0.5, 0.7, 1.0, 1.4, 2.0]);

export function millimetersToThickness(millimeters: number): number {
  return Math.round((millimeters / 0.25) * 1000) / 1000;
}

export function thicknessToMillimeters(thickness: number): number {
  return Math.round(thickness * 0.25 * 1000) / 1000;
}
