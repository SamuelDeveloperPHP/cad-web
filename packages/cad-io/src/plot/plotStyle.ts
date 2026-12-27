import { thicknessToMillimeters } from "@cad-web/cad-core";

/**
 * Estilo de plotagem (equivalente ao CTB do AutoCAD): como as cores do desenho viram cores e espessuras no papel.
 * A tabela de penas liga a cor original da entidade a uma espessura (mm de papel) e, se quiser, a uma cor de saída;
 * sem pena para a cor, vale a espessura do próprio objeto (`lineThickness`, 1 = 0,25 mm) ou a padrão.
 */

export type PlotColorMode = "color" | "grayscale" | "monochrome";

export type PlotPen = Readonly<{
  // Cor do desenho a que a pena se aplica, em "#rrggbb".
  color: string;
  // Espessura em mm de papel; ausente = a do objeto.
  widthMm?: number;
  // Cor impressa; ausente = a própria cor (ajustada pelo modo).
  outputColor?: string;
}>;

export type PlotStyle = Readonly<{
  name: string;
  mode: PlotColorMode;
  pens: ReadonlyArray<PlotPen>;
  // Usa a espessura de cada objeto quando a pena não define uma; senão vale `defaultWidthMm`.
  objectWidths: boolean;
  defaultWidthMm: number;
  // Nenhuma linha sai mais fina que isto.
  minWidthMm: number;
  // Branco e quase branco (cor padrão da camada no tema escuro) saem pretos no papel.
  whiteAsBlack: boolean;
  // Multiplicador dos padrões de traço (os comprimentos do DXF em mm de papel); 0,5 dá traços de 6 mm na tracejada.
  lineTypeScale: number;
}>;

export type PlotRgb = readonly [number, number, number];

const BLACK: PlotRgb = [0, 0, 0];

export function normalizeHexColor(color: string | undefined): string | null {
  if (color === undefined) return null;
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (match === null) return null;
  const hex = match[1]!.toLowerCase();
  return `#${hex.length === 3 ? hex.split("").map((digit) => digit + digit).join("") : hex}`;
}

function hexToRgb(hex: string): PlotRgb {
  return [parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255];
}

function luminance(rgb: PlotRgb): number {
  return 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
}

// Penas das cores clássicas do CAD (vermelho, amarelo, verde, ciano, azul e magenta) na série da NBR 8403.
const ABNT_PENS: ReadonlyArray<PlotPen> = Object.freeze([
  { color: "#ff0000", widthMm: 0.18 },
  { color: "#ffff00", widthMm: 0.25 },
  { color: "#00ff00", widthMm: 0.35 },
  { color: "#00ffff", widthMm: 0.5 },
  { color: "#0000ff", widthMm: 0.7 },
  { color: "#ff00ff", widthMm: 1 },
  { color: "#ffffff", widthMm: 0.35 }
]);

const BASE_STYLE = { pens: [] as ReadonlyArray<PlotPen>, objectWidths: true, defaultWidthMm: 0.25, minWidthMm: 0.05, whiteAsBlack: true, lineTypeScale: 0.5 };

export const PLOT_STYLE_PRESETS: ReadonlyArray<PlotStyle> = Object.freeze([
  { ...BASE_STYLE, name: "Cores originais", mode: "color" },
  { ...BASE_STYLE, name: "Escala de cinza", mode: "grayscale" },
  { ...BASE_STYLE, name: "Preto e branco", mode: "monochrome" },
  { ...BASE_STYLE, name: "Preto e branco, penas ABNT por cor", mode: "monochrome", pens: ABNT_PENS, objectWidths: false }
] as ReadonlyArray<PlotStyle>);

export const DEFAULT_PLOT_STYLE: PlotStyle = PLOT_STYLE_PRESETS[2]!;

function findPen(style: PlotStyle, color: string | undefined): PlotPen | undefined {
  const normalized = normalizeHexColor(color);
  return normalized === null ? undefined : style.pens.find((pen) => normalizeHexColor(pen.color) === normalized);
}

/** Cor impressa (RGB 0–1) de uma cor do desenho: pena, depois o modo (cor, cinza, preto) e o branco virando preto. */
export function resolvePlotColor(style: PlotStyle, color: string | undefined): PlotRgb {
  if (style.mode === "monochrome") {
    return BLACK;
  }

  const pen = findPen(style, color);
  const chosen = normalizeHexColor(pen?.outputColor) ?? normalizeHexColor(color);
  const rgb = chosen === null ? BLACK : hexToRgb(chosen);

  if (style.whiteAsBlack && pen?.outputColor === undefined && luminance(rgb) >= 0.93) {
    return BLACK;
  }

  if (style.mode === "grayscale") {
    const gray = luminance(rgb);
    return [gray, gray, gray];
  }

  return rgb;
}

/** Espessura impressa em mm de papel: a da pena, senão a do objeto (ou a padrão), nunca abaixo do mínimo. */
export function resolvePlotWidthMm(style: PlotStyle, color: string | undefined, thickness: number): number {
  const pen = findPen(style, color);
  const width = pen?.widthMm ?? (style.objectWidths ? thicknessToMillimeters(thickness) : style.defaultWidthMm);
  return Math.max(style.minWidthMm, width);
}

/** Valida e completa um estilo vindo de armazenamento (campos faltando ou fora do intervalo voltam ao padrão). */
export function normalizePlotStyle(value: unknown): PlotStyle {
  const source = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const number = (candidate: unknown, fallback: number, min: number, max: number) =>
    typeof candidate === "number" && Number.isFinite(candidate) ? Math.min(max, Math.max(min, candidate)) : fallback;
  const pens: PlotPen[] = [];

  if (Array.isArray(source.pens)) {
    for (const entry of source.pens) {
      const pen = (typeof entry === "object" && entry !== null ? entry : {}) as Record<string, unknown>;
      const color = normalizeHexColor(typeof pen.color === "string" ? pen.color : undefined);

      if (color === null || pens.some((existing) => existing.color === color)) continue;

      const outputColor = normalizeHexColor(typeof pen.outputColor === "string" ? pen.outputColor : undefined);
      pens.push({
        color,
        ...(typeof pen.widthMm === "number" && Number.isFinite(pen.widthMm) && pen.widthMm > 0 ? { widthMm: Math.min(5, pen.widthMm) } : {}),
        ...(outputColor !== null ? { outputColor } : {})
      });
    }
  }

  return {
    name: typeof source.name === "string" && source.name.trim() !== "" ? source.name.trim().slice(0, 80) : DEFAULT_PLOT_STYLE.name,
    mode: source.mode === "color" || source.mode === "grayscale" || source.mode === "monochrome" ? source.mode : DEFAULT_PLOT_STYLE.mode,
    pens,
    objectWidths: typeof source.objectWidths === "boolean" ? source.objectWidths : DEFAULT_PLOT_STYLE.objectWidths,
    defaultWidthMm: number(source.defaultWidthMm, DEFAULT_PLOT_STYLE.defaultWidthMm, 0.01, 5),
    minWidthMm: number(source.minWidthMm, DEFAULT_PLOT_STYLE.minWidthMm, 0, 1),
    whiteAsBlack: typeof source.whiteAsBlack === "boolean" ? source.whiteAsBlack : DEFAULT_PLOT_STYLE.whiteAsBlack,
    lineTypeScale: number(source.lineTypeScale, DEFAULT_PLOT_STYLE.lineTypeScale, 0.05, 20)
  };
}
