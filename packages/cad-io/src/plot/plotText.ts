import { isWinAnsiText } from "./pdfFonts";
import { TrueTypeFont } from "./pdfTrueType";
import { EmbeddedPdfFont, type PdfDocument, type PdfImageData } from "./pdfWriter";

/**
 * Texto fora do alfabeto das fontes padrão do PDF. Três caminhos, escolhidos por linha:
 *  1. só caracteres WinAnsi (português, inglês...): fontes padrão do PDF, sem embutir nada;
 *  2. a fonte TrueType embutida (subconjunto, vetorial e selecionável) cobre a linha: latim estendido, grego, cirílico
 *     e símbolos técnicos (⌀, ±, ≤, setas...);
 *  3. o que a fonte não tem (árabe, hebraico, chinês, indiano, emoji...) sai como imagem de alta resolução do trecho,
 *     desenhada pelo navegador (que sabe ligar, ordenar e posicionar essas escritas), na cor da caneta.
 */

export type PlotFontStyle = "regular" | "bold";

/** Entrega os bytes de uma fonte TrueType (DejaVu Sans, normal ou negrito); null/undefined se não houver. */
export type PlotFontProvider = (style: PlotFontStyle) => Promise<Uint8Array | null | undefined>;

export type PlotTextRasterRequest = Readonly<{
  text: string;
  bold: boolean;
  italic: boolean;
  fontFamily?: string;
  // Pixels por "em": a resolução em que o trecho deve ser desenhado.
  pxPerEm: number;
}>;

/**
 * Trecho de texto desenhado como máscara de cobertura (0 a 255 por pixel, linhas de cima para baixo), `width` × `height`
 * pixels. A caixa da imagem vai de `-descentEm` a `ascentEm` acima da linha de base e tem `widthEm` de largura, com a
 * borda esquerda `leftEm` à direita do início do trecho (negativo quando a letra passa da margem). `advanceEm` é quanto
 * o trecho avança a linha (a largura do texto; igual a `widthEm` se não for informado). Tudo em "em".
 */
export type PlotTextRaster = Readonly<{
  width: number;
  height: number;
  alpha: Uint8Array;
  widthEm: number;
  ascentEm: number;
  descentEm: number;
  leftEm?: number;
  advanceEm?: number;
}>;

export type PlotTextRasterProvider = (request: PlotTextRasterRequest) => Promise<PlotTextRaster | null | undefined>;

export type TextRun =
  | Readonly<{ kind: "vector"; font: EmbeddedPdfFont; text: string; widthEm: number }>
  // `widthEm` é o avanço do trecho na linha; a imagem tem `imageWidthEm` de largura, começando em `leftEm`.
  | Readonly<{ kind: "raster"; imageIndex: number; text: string; widthEm: number; imageWidthEm: number; leftEm: number; ascentEm: number; descentEm: number }>;

export type TextLayoutRequest = Readonly<{
  bold: boolean;
  italic: boolean;
  fontFamily?: string;
  pxPerEm: number;
  // Cor da caneta (0 a 1) em que o trecho em imagem é pintado.
  color: readonly [number, number, number];
}>;

// Limites de segurança do trecho em imagem (o provedor é código de fora).
const MAX_RASTER_PIXELS = 24_000_000;

/** Resolução (pixels por em) do trecho em imagem: ~600 dpi no papel, entre 24 e 512. */
export function rasterPixelsPerEm(sizeMm: number): number {
  return Math.min(512, Math.max(24, Math.round((sizeMm * 600) / 25.4 / 4) * 4));
}

// Espaços e pontuação entre dois trechos em imagem entram no trecho (a ordem das palavras da escrita da direita para a esquerda não pode quebrar).
function isNeutral(character: string): boolean {
  return /^[\s\p{P}\p{S}]$/u.test(character);
}

/**
 * Recursos de texto de um PDF: carrega as fontes embutidas e os trechos em imagem sob demanda (uma vez cada) e monta o
 * desenho de cada linha. Sem provedor de fontes o texto fora do WinAnsi segue como "?" nas fontes padrão.
 */
export class PlotTextResources {
  private readonly fonts = new Map<PlotFontStyle, Promise<EmbeddedPdfFont | null>>();
  private readonly rasters = new Map<string, Promise<number | null>>();
  private readonly rasterInfo = new Map<number, Readonly<{ widthEm: number; imageWidthEm: number; leftEm: number; ascentEm: number; descentEm: number }>>();
  // Trechos em imagem desenhados (para o aviso do PDF).
  rasterRuns = 0;

  constructor(
    private readonly pdf: PdfDocument,
    private readonly fontProvider?: PlotFontProvider,
    private readonly rasterProvider?: PlotTextRasterProvider
  ) {}

  /** A linha precisa dos recursos de texto (tem caractere fora do WinAnsi) e há fonte para ela? */
  needs(text: string): boolean {
    return this.fontProvider !== undefined && !isWinAnsiText(text);
  }

  private embeddedFont(bold: boolean): Promise<EmbeddedPdfFont | null> {
    const style: PlotFontStyle = bold ? "bold" : "regular";
    let cached = this.fonts.get(style);

    if (cached === undefined) {
      cached = (async () => {
        try {
          const bytes = await this.fontProvider!(style);
          const font = bytes === null || bytes === undefined ? null : TrueTypeFont.parse(bytes);
          return font === null ? null : this.pdf.addEmbeddedFont(font, bold);
        } catch {
          return null;
        }
      })();
      this.fonts.set(style, cached);
    }

    return cached;
  }

  /** O desenho da linha em trechos (vetor e imagem); null se a fonte embutida não está disponível. */
  async layout(text: string, request: TextLayoutRequest): Promise<ReadonlyArray<TextRun> | null> {
    const font = await this.embeddedFont(request.bold);

    if (font === null) {
      return null;
    }

    // Classifica cada caractere: a fonte tem o glifo (vetor) ou não (imagem, se houver provedor).
    const canRaster = this.rasterProvider !== undefined;
    const pieces: Array<{ raster: boolean; text: string }> = [];

    for (const character of text) {
      const raster = canRaster && !font.covers(character.codePointAt(0)!);
      const last = pieces[pieces.length - 1];

      if (last !== undefined && last.raster === raster) {
        last.text += character;
      } else {
        pieces.push({ raster, text: character });
      }
    }

    // Trecho só de espaços e pontuação entre dois trechos em imagem vira parte da imagem.
    for (let index = 1; index < pieces.length - 1; index += 1) {
      const piece = pieces[index]!;

      if (!piece.raster && pieces[index - 1]!.raster && pieces[index + 1]!.raster && [...piece.text].every(isNeutral)) {
        piece.raster = true;
      }
    }

    const merged: Array<{ raster: boolean; text: string }> = [];

    for (const piece of pieces) {
      const last = merged[merged.length - 1];

      if (last !== undefined && last.raster === piece.raster) {
        last.text += piece.text;
      } else {
        merged.push({ ...piece });
      }
    }

    const runs: TextRun[] = [];

    for (const piece of merged) {
      if (piece.raster) {
        const imageIndex = await this.rasterImage(piece.text, request);

        if (imageIndex !== null) {
          const info = this.rasterInfo.get(imageIndex)!;
          this.rasterRuns += 1;
          runs.push({ kind: "raster", imageIndex, text: piece.text, ...info });
          continue;
        }
      }

      runs.push({ kind: "vector", font, text: piece.text, widthEm: font.font.textWidthEm(piece.text) });
    }

    return runs;
  }

  // Registra no PDF a imagem de um trecho (uma vez por texto, estilo, resolução e cor); null se o provedor não a entrega.
  private rasterImage(text: string, request: TextLayoutRequest): Promise<number | null> {
    const [r, g, b] = request.color.map((channel) => Math.round(Math.min(1, Math.max(0, channel)) * 255)) as [number, number, number];
    const key = `${request.bold ? "b" : "r"}${request.italic ? "i" : "n"}|${request.fontFamily ?? ""}|${request.pxPerEm}|${r},${g},${b}|${text}`;
    let cached = this.rasters.get(key);

    if (cached === undefined) {
      cached = (async () => {
        try {
          const raster = await this.rasterProvider!({
            text,
            bold: request.bold,
            italic: request.italic,
            ...(request.fontFamily !== undefined ? { fontFamily: request.fontFamily } : {}),
            pxPerEm: request.pxPerEm
          });

          if (
            raster === null ||
            raster === undefined ||
            !(raster.width > 0) ||
            !(raster.height > 0) ||
            raster.width * raster.height > MAX_RASTER_PIXELS ||
            raster.alpha.length !== raster.width * raster.height ||
            !(raster.widthEm > 0) ||
            !Number.isFinite(raster.ascentEm + raster.descentEm + (raster.leftEm ?? 0) + (raster.advanceEm ?? 0)) ||
            !(raster.advanceEm === undefined || raster.advanceEm >= 0)
          ) {
            return null;
          }

          const rgb = new Uint8Array(raster.width * raster.height * 3);

          for (let offset = 0; offset < rgb.length; offset += 3) {
            rgb[offset] = r;
            rgb[offset + 1] = g;
            rgb[offset + 2] = b;
          }

          const data: PdfImageData = { kind: "rgb", width: raster.width, height: raster.height, rgb, alpha: raster.alpha };
          const index = this.pdf.addImage(data);
          this.rasterInfo.set(index, { widthEm: raster.advanceEm ?? raster.widthEm, imageWidthEm: raster.widthEm, leftEm: raster.leftEm ?? 0, ascentEm: raster.ascentEm, descentEm: raster.descentEm });
          return index;
        } catch {
          return null;
        }
      })();
      this.rasters.set(key, cached);
    }

    return cached;
  }
}
