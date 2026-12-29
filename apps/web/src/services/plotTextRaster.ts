import type { PlotTextRaster, PlotTextRasterProvider, PlotTextRasterRequest } from "@cad-web/cad-io";

/**
 * Texto em escritas que a fonte embutida do PDF não traz (árabe, hebraico, chinês, japonês, coreano, indianas, emoji...)
 * desenhado pelo próprio navegador: ele escolhe a fonte do sistema, liga as letras e ordena a direita para a esquerda.
 * O trecho vira uma máscara de cobertura (só o canal alfa) em alta resolução; o PDF a pinta na cor da caneta.
 */

// Lado máximo e total de pixels de um trecho (os navegadores limitam o canvas por volta de 16 384 px de lado).
const MAX_SIDE = 12_000;
const MAX_PIXELS = 16_000_000;

type Metrics = Readonly<{
  width: number;
  actualBoundingBoxLeft?: number;
  actualBoundingBoxRight?: number;
  actualBoundingBoxAscent?: number;
  actualBoundingBoxDescent?: number;
  fontBoundingBoxAscent?: number;
  fontBoundingBoxDescent?: number;
}>;

/** O que o rasterizador precisa de um canvas 2D (permite testar sem navegador). */
export type RasterContext = {
  font: string;
  fillStyle: string | CanvasGradient | CanvasPattern;
  textBaseline: CanvasTextBaseline;
  textAlign: CanvasTextAlign;
  measureText(text: string): Metrics;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  fillText(text: string, x: number, y: number): void;
  getImageData(x: number, y: number, width: number, height: number): { data: ArrayLike<number> };
};

export type RasterCanvasFactory = (width: number, height: number) => RasterContext | null;

function browserCanvas(width: number, height: number): RasterContext | null {
  if (typeof OffscreenCanvas !== "undefined") {
    return (new OffscreenCanvas(width, height).getContext("2d") as unknown as RasterContext | null) ?? null;
  }

  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return (canvas.getContext("2d", { willReadFrequently: true }) as unknown as RasterContext | null) ?? null;
  }

  return null;
}

/** Família da fonte para o canvas: a do texto do CAD, com as genéricas no fim (o navegador completa cada escrita). */
export function rasterFontFamily(fontFamily: string | undefined): string {
  const family = (fontFamily ?? "").replace(/["';{}:]/g, "").trim();
  return family === "" ? "sans-serif" : `${family}, sans-serif`;
}

export function createTextRasterizer(factory: RasterCanvasFactory = browserCanvas): PlotTextRasterProvider {
  return async (request: PlotTextRasterRequest): Promise<PlotTextRaster | null> => {
    const text = request.text.replace(/\t/g, "    ");
    const px = Math.max(8, request.pxPerEm);
    const font = `${request.italic ? "italic " : ""}${request.bold ? "bold " : ""}${px}px ${rasterFontFamily(request.fontFamily)}`;
    const probe = factory(8, 8);

    if (probe === null) {
      return null;
    }

    probe.font = font;
    probe.textBaseline = "alphabetic";
    const metrics = probe.measureText(text);
    const advance = metrics.width;
    const ascent = Math.max(metrics.fontBoundingBoxAscent ?? 0, metrics.actualBoundingBoxAscent ?? 0, px * 0.8);
    const descent = Math.max(metrics.fontBoundingBoxDescent ?? 0, metrics.actualBoundingBoxDescent ?? 0, px * 0.2);

    if (!(advance > 0)) {
      return null;
    }

    // Folga para o que passa da caixa de avanço (itálico, letras que se projetam para os lados).
    const pad = Math.ceil(px * 0.15);
    const left = Math.max(pad, Math.ceil(metrics.actualBoundingBoxLeft ?? 0) + 2);
    const right = Math.max(pad, Math.ceil((metrics.actualBoundingBoxRight ?? advance) - advance) + 2);
    const logicalWidth = Math.ceil(advance) + left + right;
    const logicalHeight = Math.ceil(ascent + descent) + 2 * pad;
    const scale = Math.min(1, MAX_SIDE / logicalWidth, MAX_SIDE / logicalHeight, Math.sqrt(MAX_PIXELS / (logicalWidth * logicalHeight)));
    const width = Math.max(1, Math.round(logicalWidth * scale));
    const height = Math.max(1, Math.round(logicalHeight * scale));
    const context = factory(width, height);

    if (context === null) {
      return null;
    }

    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.font = font;
    context.textBaseline = "alphabetic";
    context.textAlign = "left";
    context.fillStyle = "#000";
    context.fillText(text, left, pad + ascent);

    const rgba = context.getImageData(0, 0, width, height).data;
    const alpha = new Uint8Array(width * height);
    let ink = 0;

    for (let index = 0; index < alpha.length; index += 1) {
      alpha[index] = rgba[index * 4 + 3]!;
      ink |= alpha[index]!;
    }

    // Nada desenhado (sem fonte para a escrita, por exemplo): deixa o PDF cair no "?" em vez de um retângulo vazio.
    if (ink === 0) {
      return null;
    }

    return {
      width,
      height,
      alpha,
      widthEm: logicalWidth / px,
      ascentEm: (pad + ascent) / px,
      descentEm: (logicalHeight - pad - ascent) / px,
      leftEm: -left / px,
      advanceEm: advance / px
    };
  };
}

export const textRasterProvider: PlotTextRasterProvider = createTextRasterizer();
