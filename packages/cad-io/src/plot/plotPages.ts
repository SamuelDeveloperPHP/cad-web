import { blockReferenceMatrix, documentBoundingBox, findBlockDefinition, listSheets, sheetFormatSpec, type CadDocument, type SheetFormat, type SheetOrientation } from "@cad-web/cad-core";
import { convertUnit, transformPoint, type BoundingBox } from "@cad-web/cad-geometry";

/**
 * Planejamento das páginas de plotagem: o que entra em cada página (janela do desenho), em que escala e onde
 * fica no papel. Função pura; o PDF é gerado a partir deste plano. Unidades: o desenho em mm (como o kernel) e o
 * papel em mm; `scale` é "mm de papel por unidade do desenho" (em desenho em mm, 1:100 = 0,01; em metros, 1:100 = 10).
 */

export type PlotPaperFormat = SheetFormat | "A5" | "Letter" | "Legal" | "Tabloid";

export const PLOT_PAPER_SIZES: Readonly<Record<PlotPaperFormat, Readonly<{ long: number; short: number }>>> = Object.freeze({
  A0: { long: 1189, short: 841 },
  A1: { long: 841, short: 594 },
  A2: { long: 594, short: 420 },
  A3: { long: 420, short: 297 },
  A4: { long: 297, short: 210 },
  A5: { long: 210, short: 148 },
  Letter: { long: 279.4, short: 215.9 },
  Legal: { long: 355.6, short: 215.9 },
  Tabloid: { long: 431.8, short: 279.4 }
});

export type PlotPaper = Readonly<
  | { format: PlotPaperFormat; orientation: SheetOrientation | "auto" }
  | { widthMm: number; heightMm: number }
>;

export type PlotArea = Readonly<
  // As folhas do desenho (todas ou as escolhidas), uma página por folha, no tamanho e na escala da folha.
  | { kind: "sheets"; ids?: ReadonlyArray<string>; order?: "position" | "document" }
  // Os layouts (espaço de papel), uma página por layout, no tamanho do papel e com as janelas na escala fixa.
  | { kind: "layouts"; ids?: ReadonlyArray<string> }
  | { kind: "extents" }
  | { kind: "window"; bounds: BoundingBox }
>;

export type PlotScale = Readonly<{ kind: "fit" } | { kind: "ratio"; denominator: number; numerator?: number }>;

export type PlotLayout = Readonly<{
  paper: PlotPaper;
  scale: PlotScale;
  // Margem do papel em mm (a área impressa é o papel menos a margem).
  marginMm: number;
  center: boolean;
  // Em escala fixa, divide a área em várias páginas quando não cabe em uma.
  tile: boolean;
}>;

export const DEFAULT_PLOT_LAYOUT: PlotLayout = Object.freeze<PlotLayout>({
  paper: { format: "A4", orientation: "auto" },
  scale: { kind: "fit" },
  marginMm: 10,
  center: true,
  tile: true
});

export type PlotPage = Readonly<{
  label: string;
  widthMm: number;
  heightMm: number;
  // Janela do desenho (mm do mundo) que a página mostra: o canto (minX, minY) cai em (offsetX, offsetY) do papel.
  window: BoundingBox;
  scale: number;
  // Posição, em mm a partir do canto superior esquerdo do papel, do canto superior esquerdo da janela.
  offsetX: number;
  offsetY: number;
  // Retângulo do papel em que se imprime, em mm a partir do canto superior esquerdo.
  clip: Readonly<{ x: number; y: number; width: number; height: number }>;
  sheetId?: string;
  // Página de um layout: o conteúdo vem do layout (papel em mm, escala 1) e das janelas sobre o modelo.
  layoutId?: string;
}>;

export type PlotPlan = Readonly<{ pages: ReadonlyArray<PlotPage>; warnings: ReadonlyArray<string> }>;

export function plotPaperSize(paper: PlotPaper, aspect = 1): Readonly<{ widthMm: number; heightMm: number }> {
  if ("widthMm" in paper) {
    return { widthMm: paper.widthMm, heightMm: paper.heightMm };
  }

  const size = PLOT_PAPER_SIZES[paper.format];
  const landscape = paper.orientation === "auto" ? aspect >= 1 : paper.orientation === "landscape";
  return landscape ? { widthMm: size.long, heightMm: size.short } : { widthMm: size.short, heightMm: size.long };
}

function sheetLabel(fields: Readonly<Record<string, string>>, index: number): string {
  const folha = fields.FOLHA?.trim();
  const titulo = fields.TITULO?.trim();
  const base = folha !== undefined && folha !== "" ? `Folha ${folha}` : `Folha ${index + 1}`;
  return titulo !== undefined && titulo !== "" ? `${base} — ${titulo}` : base;
}

function planSheets(document: CadDocument, area: Extract<PlotArea, { kind: "sheets" }>, warnings: string[]): PlotPage[] {
  const entries = listSheets(document, area.order ?? "position").filter((entry) => area.ids === undefined || area.ids.includes(entry.id));
  const pages: PlotPage[] = [];

  entries.forEach((entry, index) => {
    const reference = document.entities.find((candidate) => candidate.id === entry.id);
    const definition = reference?.type === "block" ? findBlockDefinition(document.blocks, reference.blockName) : undefined;

    if (reference === undefined || reference.type !== "block" || definition === undefined) {
      return;
    }

    const spec = sheetFormatSpec(entry.options.format);
    const widthMm = entry.options.orientation === "landscape" ? spec.long : spec.short;
    const heightMm = entry.options.orientation === "landscape" ? spec.short : spec.long;
    // O papel inteiro da folha, em coordenadas da definição (Y para baixo, origem no canto superior esquerdo).
    const matrix = blockReferenceMatrix(reference, definition);
    const corners = [{ x: 0, y: 0 }, { x: widthMm, y: 0 }, { x: widthMm, y: heightMm }, { x: 0, y: heightMm }].map((corner) => transformPoint(corner, matrix));
    const window: BoundingBox = {
      minX: Math.min(...corners.map((corner) => corner.x)),
      minY: Math.min(...corners.map((corner) => corner.y)),
      maxX: Math.max(...corners.map((corner) => corner.x)),
      maxY: Math.max(...corners.map((corner) => corner.y))
    };
    const windowWidth = window.maxX - window.minX;

    if (Math.abs(reference.rotation ?? 0) > 1e-9) {
      warnings.push(`${sheetLabel(entry.fields, index)}: folha girada no desenho; a página sai sem girar o conteúdo.`);
    }

    pages.push({
      label: sheetLabel(entry.fields, index),
      widthMm,
      heightMm,
      window,
      scale: windowWidth > 0 ? widthMm / windowWidth : 1,
      offsetX: 0,
      offsetY: 0,
      clip: { x: 0, y: 0, width: widthMm, height: heightMm },
      sheetId: entry.id
    });
  });

  return pages;
}

function planLayouts(document: CadDocument, area: Extract<PlotArea, { kind: "layouts" }>): PlotPage[] {
  return (document.layouts ?? [])
    .filter((layout) => area.ids === undefined || area.ids.includes(layout.id))
    .map((layout) => ({
      label: `Layout ${layout.name}`,
      widthMm: layout.paper.widthMm,
      heightMm: layout.paper.heightMm,
      window: { minX: 0, minY: 0, maxX: layout.paper.widthMm, maxY: layout.paper.heightMm },
      scale: 1,
      offsetX: 0,
      offsetY: 0,
      clip: { x: 0, y: 0, width: layout.paper.widthMm, height: layout.paper.heightMm },
      layoutId: layout.id
    }));
}

function planWindow(bounds: BoundingBox, layout: PlotLayout, label: string, warnings: string[], mmPerUnit: number): PlotPage[] {
  const windowWidth = Math.max(bounds.maxX - bounds.minX, 1e-6);
  const windowHeight = Math.max(bounds.maxY - bounds.minY, 1e-6);
  const { widthMm, heightMm } = plotPaperSize(layout.paper, windowWidth / windowHeight);
  const margin = Math.min(Math.max(layout.marginMm, 0), Math.min(widthMm, heightMm) / 2 - 1);
  const printableWidth = widthMm - 2 * margin;
  const printableHeight = heightMm - 2 * margin;
  const clip = { x: margin, y: margin, width: printableWidth, height: printableHeight };

  if (layout.scale.kind === "fit") {
    const scale = Math.min(printableWidth / windowWidth, printableHeight / windowHeight);
    const offsetX = margin + (layout.center ? (printableWidth - windowWidth * scale) / 2 : 0);
    const offsetY = margin + (layout.center ? (printableHeight - windowHeight * scale) / 2 : 0);
    return [{ label, widthMm, heightMm, window: bounds, scale, offsetX, offsetY, clip }];
  }

  const numerator = layout.scale.numerator ?? 1;
  // 1:N é papel por desenho; o desenho está na unidade do documento, então converte para mm de papel por unidade.
  const scale = (numerator / layout.scale.denominator) * mmPerUnit;
  const paperWindowWidth = windowWidth * scale;
  const paperWindowHeight = windowHeight * scale;

  if (paperWindowWidth <= printableWidth + 1e-6 && paperWindowHeight <= printableHeight + 1e-6) {
    const offsetX = margin + (layout.center ? (printableWidth - paperWindowWidth) / 2 : 0);
    const offsetY = margin + (layout.center ? (printableHeight - paperWindowHeight) / 2 : 0);
    return [{ label, widthMm, heightMm, window: bounds, scale, offsetX, offsetY, clip }];
  }

  const columns = Math.ceil(paperWindowWidth / printableWidth - 1e-6);
  const rows = Math.ceil(paperWindowHeight / printableHeight - 1e-6);

  if (!layout.tile) {
    warnings.push(`${label}: a área não cabe em ${columns * rows} página(s) na escala pedida; o excedente é cortado.`);
    return [{ label, widthMm, heightMm, window: bounds, scale, offsetX: margin, offsetY: margin, clip }];
  }

  const pages: PlotPage[] = [];
  const stepX = printableWidth / scale;
  const stepY = printableHeight / scale;

  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const minX = bounds.minX + column * stepX;
      const minY = bounds.minY + row * stepY;
      pages.push({
        label: `${label} (${row + 1}, ${column + 1})`,
        widthMm,
        heightMm,
        window: { minX, minY, maxX: minX + stepX, maxY: minY + stepY },
        scale,
        offsetX: margin,
        offsetY: margin,
        clip
      });
    }
  }

  return pages;
}

/** Monta as páginas de plotagem do desenho; `warnings` traz avisos (nada para imprimir, área cortada...). */
export function planPlot(document: CadDocument, area: PlotArea, layout: PlotLayout = DEFAULT_PLOT_LAYOUT): PlotPlan {
  const warnings: string[] = [];

  if (layout.scale.kind === "ratio" && !(layout.scale.denominator > 0 && (layout.scale.numerator ?? 1) > 0)) {
    return { pages: [], warnings: ["A escala precisa ser positiva."] };
  }

  let pages: PlotPage[] = [];

  if (area.kind === "layouts") {
    pages = planLayouts(document, area);

    if (pages.length === 0) {
      warnings.push("O desenho não tem layouts para plotar.");
    }
  } else if (area.kind === "sheets") {
    pages = planSheets(document, area, warnings);

    if (pages.length === 0) {
      warnings.push("O desenho não tem folhas para plotar.");
    }
  } else {
    const bounds = area.kind === "window" ? area.bounds : documentBoundingBox(document);

    if (bounds === null || bounds.maxX - bounds.minX < 0 || bounds.maxY - bounds.minY < 0) {
      warnings.push("Não há nada para plotar.");
    } else {
      pages = planWindow(bounds, layout, area.kind === "window" ? "Janela" : "Desenho", warnings, convertUnit(1, document.units, "mm"));
    }
  }

  return { pages, warnings };
}
