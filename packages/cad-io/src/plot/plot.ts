import type { CadDocument } from "@cad-web/cad-core";
import { PdfDocument } from "./pdfWriter";
import { PagePainter } from "./plotEntities";
import { DEFAULT_PLOT_LAYOUT, planPlot, type PlotArea, type PlotLayout, type PlotPage } from "./plotPages";
import { DEFAULT_PLOT_STYLE, type PlotStyle } from "./plotStyle";

export type PlotOptions = Readonly<{
  area: PlotArea;
  layout?: PlotLayout;
  style?: PlotStyle;
  title?: string;
  author?: string;
  subject?: string;
  creationDate?: Date;
}>;

export type PlotHooks = Readonly<{
  // Progresso de 0 a 1 (páginas e entidades).
  onProgress?: (fraction: number) => void;
  // Devolve o controle ao navegador entre páginas (para a interface não congelar).
  yieldToHost?: () => Promise<void>;
  // Verdadeiro cancela a geração; o resultado é `null`.
  shouldCancel?: () => boolean;
}>;

export type PlotResult = Readonly<{
  bytes: Uint8Array;
  pageCount: number;
  pages: ReadonlyArray<PlotPage>;
  warnings: ReadonlyArray<string>;
}>;

const ENTITY_CHUNK = 2000;

/**
 * Gera o PDF vetorial do desenho: uma página por folha (no tamanho e na escala da folha) ou pela janela/extensão
 * escolhida, com cores e espessuras da tabela de penas. O resultado é `null` se for cancelado.
 */
export async function createPlotPdf(document: CadDocument, options: PlotOptions, hooks: PlotHooks = {}): Promise<PlotResult | null> {
  const plan = planPlot(document, options.area, options.layout ?? DEFAULT_PLOT_LAYOUT);
  const style = options.style ?? DEFAULT_PLOT_STYLE;
  const warnings = [...plan.warnings];

  if (plan.pages.length === 0) {
    throw new Error(warnings[0] ?? "Não há nada para plotar.");
  }

  const pdf = new PdfDocument({
    ...(options.title !== undefined ? { title: options.title } : {}),
    ...(options.author !== undefined ? { author: options.author } : {}),
    ...(options.subject !== undefined ? { subject: options.subject } : {}),
    ...(options.creationDate !== undefined ? { creationDate: options.creationDate } : {})
  });
  let missingGlyphs = 0;

  for (let pageIndex = 0; pageIndex < plan.pages.length; pageIndex += 1) {
    const page = plan.pages[pageIndex]!;
    const pdfPage = pdf.addPage(page.widthMm, page.heightMm);
    const painter = new PagePainter(document, page, pdfPage, style);

    pdfPage.save();
    pdfPage.rect(page.clip.x, page.heightMm - page.clip.y - page.clip.height, page.clip.width, page.clip.height);
    pdfPage.clip();

    for (let start = 0; start < document.entities.length; start += ENTITY_CHUNK) {
      for (const entity of document.entities.slice(start, start + ENTITY_CHUNK)) {
        painter.addEntity(entity);
      }

      hooks.onProgress?.((pageIndex + Math.min(1, (start + ENTITY_CHUNK) / Math.max(1, document.entities.length))) / plan.pages.length);

      if (hooks.yieldToHost !== undefined) {
        await hooks.yieldToHost();
      }

      if (hooks.shouldCancel?.() === true) {
        return null;
      }
    }

    painter.flush();
    pdfPage.restore();
    missingGlyphs += pdfPage.missingGlyphs;
  }

  if (missingGlyphs > 0) {
    warnings.push(`${missingGlyphs} caractere(s) fora do alfabeto latino das fontes do PDF saíram como "?".`);
  }

  return { bytes: pdf.build(), pageCount: pdf.pageCount, pages: plan.pages, warnings };
}
