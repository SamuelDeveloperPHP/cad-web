import { documentBoundingBox, entityBoundingBox, type CadDocument } from "@cad-web/cad-core";
import { createPlotPdf, DEFAULT_PLOT_STYLE, normalizePlotStyle, PLOT_PAPER_SIZES, type PlotArea, type PlotPaperFormat, type PlotResult, type PlotStyle } from "@cad-web/cad-io";
import type { BoundingBox } from "@cad-web/cad-geometry";
import { plotFontProvider } from "./plotFonts";
import { plotImageSource } from "./plotImages";
import { textRasterProvider } from "./plotTextRaster";
import { yieldToMain } from "./cadDocumentStorage";

/**
 * Plotagem no app: opções lembradas neste navegador (área, papel, escala e estilo de plotagem), estilos de
 * plotagem do usuário, geração do PDF cedendo o controle ao navegador e impressão do PDF gerado.
 */

const SETTINGS_KEY = "cad-web.plot-settings";
const STYLES_KEY = "cad-web.plot-styles";

export type PlotAreaChoice = "sheets" | "layouts" | "extents" | "view" | "selection";

export type PlotSettings = Readonly<{
  area: PlotAreaChoice;
  // Folhas escolhidas; `null` = todas.
  sheetIds: ReadonlyArray<string> | null;
  // Layouts escolhidos; `null` = todos.
  layoutIds: ReadonlyArray<string> | null;
  paperFormat: PlotPaperFormat;
  orientation: "auto" | "landscape" | "portrait";
  scaleMode: "fit" | "ratio";
  // Escala 1:denominador (papel : desenho) quando `scaleMode` é "ratio".
  denominator: number;
  marginMm: number;
  center: boolean;
  tile: boolean;
  style: PlotStyle;
}>;

export const DEFAULT_PLOT_SETTINGS: PlotSettings = {
  area: "sheets",
  sheetIds: null,
  layoutIds: null,
  paperFormat: "A3",
  orientation: "auto",
  scaleMode: "fit",
  denominator: 100,
  marginMm: 10,
  center: true,
  tile: true,
  style: DEFAULT_PLOT_STYLE
};

export const PLOT_PAPER_FORMATS = Object.keys(PLOT_PAPER_SIZES) as ReadonlyArray<PlotPaperFormat>;

// Escalas de uso comum em desenho técnico (NBR 8196), em ordem de redução.
export const COMMON_PLOT_DENOMINATORS: ReadonlyArray<number> = [1, 2, 5, 10, 20, 25, 50, 75, 100, 125, 150, 200, 250, 500, 1000, 2000, 5000];

export function loadPlotSettings(): PlotSettings {
  try {
    const raw = JSON.parse(window.localStorage.getItem(SETTINGS_KEY) ?? "null") as Record<string, unknown> | null;

    if (raw === null || typeof raw !== "object") {
      return DEFAULT_PLOT_SETTINGS;
    }

    const number = (value: unknown, fallback: number, min: number, max: number) =>
      typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;

    return {
      area: raw.area === "extents" || raw.area === "view" || raw.area === "selection" || raw.area === "layouts" ? raw.area : "sheets",
      sheetIds: null,
      layoutIds: null,
      paperFormat: PLOT_PAPER_FORMATS.find((format) => format === raw.paperFormat) ?? DEFAULT_PLOT_SETTINGS.paperFormat,
      orientation: raw.orientation === "landscape" || raw.orientation === "portrait" ? raw.orientation : "auto",
      scaleMode: raw.scaleMode === "ratio" ? "ratio" : "fit",
      denominator: number(raw.denominator, DEFAULT_PLOT_SETTINGS.denominator, 0.001, 1_000_000),
      marginMm: number(raw.marginMm, DEFAULT_PLOT_SETTINGS.marginMm, 0, 100),
      center: raw.center !== false,
      tile: raw.tile !== false,
      style: normalizePlotStyle(raw.style)
    };
  } catch {
    return DEFAULT_PLOT_SETTINGS;
  }
}

export function storePlotSettings(settings: PlotSettings): void {
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...settings, sheetIds: null, layoutIds: null }));
  } catch {
    // Lembrar as opções é conveniência: sem armazenamento, a plotagem segue normalmente.
  }
}

export function loadUserPlotStyles(): ReadonlyArray<PlotStyle> {
  try {
    const raw = JSON.parse(window.localStorage.getItem(STYLES_KEY) ?? "[]") as unknown;
    return Array.isArray(raw) ? raw.map((entry) => normalizePlotStyle(entry)) : [];
  } catch {
    return [];
  }
}

export function storeUserPlotStyles(styles: ReadonlyArray<PlotStyle>): void {
  try {
    window.localStorage.setItem(STYLES_KEY, JSON.stringify(styles));
  } catch {
    // Sem armazenamento local os estilos valem só nesta sessão.
  }
}

/** Cores distintas usadas no desenho (camadas e objetos), para criar as penas de uma vez. */
export function documentColors(document: CadDocument): ReadonlyArray<string> {
  const colors = new Set<string>();

  for (const layer of document.layers) {
    if (/^#[0-9a-f]{6}$/i.test(layer.color)) colors.add(layer.color.toLowerCase());
  }

  for (const entity of document.entities) {
    if (entity.color !== undefined && /^#[0-9a-f]{6}$/i.test(entity.color)) colors.add(entity.color.toLowerCase());
  }

  return [...colors].sort();
}

export type PlotWorld = Readonly<{
  selectedEntityIds: ReadonlyArray<string>;
  // Janela visível na tela, em coordenadas do mundo.
  viewBounds: BoundingBox;
}>;

/** A área escolhida no diálogo e a janela do desenho que ela cobre (`null` se não houver o que plotar). */
export function resolvePlotArea(document: CadDocument, settings: PlotSettings, world: PlotWorld): Readonly<{ area: PlotArea; bounds: BoundingBox | null }> {
  if (settings.area === "sheets") {
    return { area: { kind: "sheets", ...(settings.sheetIds !== null ? { ids: settings.sheetIds } : {}), order: "position" }, bounds: null };
  }

  if (settings.area === "layouts") {
    return { area: { kind: "layouts", ...(settings.layoutIds !== null ? { ids: settings.layoutIds } : {}) }, bounds: null };
  }

  if (settings.area === "extents") {
    return { area: { kind: "extents" }, bounds: documentBoundingBox(document) };
  }

  if (settings.area === "view") {
    return { area: { kind: "window", bounds: world.viewBounds }, bounds: world.viewBounds };
  }

  let bounds: BoundingBox | null = null;

  for (const entity of document.entities) {
    if (!world.selectedEntityIds.includes(entity.id)) continue;
    const box = entityBoundingBox(entity, document.blocks, document);
    if (box === null) continue;
    bounds = bounds === null ? box : { minX: Math.min(bounds.minX, box.minX), minY: Math.min(bounds.minY, box.minY), maxX: Math.max(bounds.maxX, box.maxX), maxY: Math.max(bounds.maxY, box.maxY) };
  }

  return { area: bounds === null ? { kind: "extents" } : { kind: "window", bounds }, bounds };
}

export async function plotDocument(
  document: CadDocument,
  settings: PlotSettings,
  world: PlotWorld,
  hooks: Readonly<{ onProgress?: (fraction: number) => void; shouldCancel?: () => boolean }> = {}
): Promise<PlotResult | null> {
  const { area } = resolvePlotArea(document, settings, world);

  return createPlotPdf(document, {
    area,
    layout: {
      paper: { format: settings.paperFormat, orientation: settings.orientation },
      scale: settings.scaleMode === "ratio" ? { kind: "ratio", denominator: settings.denominator } : { kind: "fit" },
      marginMm: settings.marginMm,
      center: settings.center,
      tile: settings.tile
    },
    style: settings.style,
    title: "Desenho NexoCAD",
    imageSource: plotImageSource,
    fonts: plotFontProvider,
    textRaster: textRasterProvider
  }, { ...hooks, yieldToHost: yieldToMain });
}

export function plotFileName(settings: PlotSettings): string {
  return settings.area === "sheets" ? "cad-web-folhas.pdf" : "cad-web-plotagem.pdf";
}

/**
 * Imprime o PDF pelo navegador: abre o arquivo num quadro oculto e chama a impressão. Se o navegador não deixar
 * imprimir dentro do quadro (visualizador de PDF próprio), abre o PDF numa aba para imprimir de lá.
 */
export function printPdfBlob(blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const frame = window.document.createElement("iframe");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  frame.setAttribute("aria-hidden", "true");
  frame.src = url;

  const cleanup = () => {
    frame.remove();
    URL.revokeObjectURL(url);
  };

  frame.onload = () => {
    try {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
      // O diálogo de impressão bloqueia o quadro; limpar depois de um tempo longo basta.
      window.setTimeout(cleanup, 120_000);
    } catch {
      cleanup();
      const opened = window.open(URL.createObjectURL(blob), "_blank");
      if (opened === null) {
        throw new Error("O navegador bloqueou a janela de impressão. Gere o PDF e imprima pelo leitor de PDF.");
      }
    }
  };

  window.document.body.appendChild(frame);
}
