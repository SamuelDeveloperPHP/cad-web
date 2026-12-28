import { findLayout, viewportAnchor, viewportAsPolyline, viewportModelWindow, viewportOutline, viewportPaperPerUnit, type CadDocument, type ViewportEntity } from "@cad-web/cad-core";
import { PdfDocument, type PdfPage } from "./pdfWriter";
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

    if (page.layoutId !== undefined) {
      await paintLayoutPage(document, page, pdfPage, style, hooks);
      pdfPage.restore();
      missingGlyphs += pdfPage.missingGlyphs;
      hooks.onProgress?.((pageIndex + 1) / plan.pages.length);

      if (hooks.shouldCancel?.() === true) {
        return null;
      }

      continue;
    }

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

/**
 * Uma página de layout: as entidades do papel (em mm, escala 1), o modelo dentro de cada janela (recortado no
 * retângulo, na escala e no enquadramento da janela, sem as camadas congeladas nela) e por fim as molduras das
 * janelas. Janela em camada oculta não aparece.
 */
async function paintLayoutPage(document: CadDocument, page: PlotPage, pdfPage: PdfPage, style: PlotStyle, hooks: PlotHooks): Promise<void> {
  const layout = findLayout(document, page.layoutId!);

  if (layout === undefined) {
    return;
  }

  // O papel do layout está em mm, então cotas e blocos dele usam estilos e unidade em mm.
  const paperDocument: CadDocument = { ...document, units: "mm", displayUnit: "mm", entities: layout.entities };
  const hiddenLayers = new Set(document.layers.filter((layer) => !layer.visible).map((layer) => layer.id));
  const viewports = layout.entities.filter((entity): entity is ViewportEntity => entity.type === "viewport" && !hiddenLayers.has(entity.layerId));

  const paper = new PagePainter(paperDocument, page, pdfPage, style);

  for (const entity of layout.entities) {
    if (entity.type !== "viewport") {
      paper.addEntity(entity);
    }
  }

  paper.flush();

  const mmPerUnit = viewportPaperPerUnit({ scale: 1 }, document.units);

  for (const viewport of viewports) {
    const anchor = viewportAnchor(viewport);
    const twist = viewport.twist ?? 0;
    // O centro do modelo cai na âncora; o giro da vista vem de uma matriz em volta dela (o recorte fica de fora dela).
    const viewportPage: PlotPage = {
      label: page.label,
      widthMm: page.widthMm,
      heightMm: page.heightMm,
      window: { minX: viewport.center.x, minY: viewport.center.y, maxX: viewport.center.x, maxY: viewport.center.y },
      scale: viewport.scale * mmPerUnit,
      offsetX: anchor.x,
      offsetY: anchor.y,
      clip: { x: viewport.x, y: viewport.y, width: viewport.width, height: viewport.height }
    };
    const painter = new PagePainter(document, viewportPage, pdfPage, style, { hiddenLayerIds: new Set(viewport.frozenLayerIds ?? []), visibleWindow: viewportModelWindow(viewport, document.units) });

    pdfPage.save();
    viewportOutline(viewport).forEach((vertex, index) => {
      if (index === 0) pdfPage.moveTo(vertex.x, page.heightMm - vertex.y);
      else pdfPage.lineTo(vertex.x, page.heightMm - vertex.y);
    });
    pdfPage.closePath();
    pdfPage.clip();

    if (twist !== 0) {
      // Y do papel do PDF é para cima: o giro (Y para baixo) vira o giro oposto em volta da âncora.
      const pivotX = anchor.x;
      const pivotY = page.heightMm - anchor.y;
      const cos = Math.cos(twist);
      const sin = Math.sin(twist);
      pdfPage.concat(cos, -sin, sin, cos, pivotX - cos * pivotX - sin * pivotY, pivotY + sin * pivotX - cos * pivotY);
    }

    for (const entity of document.entities) {
      painter.addEntity(entity);
    }

    painter.flush();
    pdfPage.restore();

    if (hooks.yieldToHost !== undefined) {
      await hooks.yieldToHost();
    }
  }

  const frames = new PagePainter(paperDocument, page, pdfPage, style);

  for (const viewport of viewports) {
    if (viewport.showFrame === false) continue;
    const { id: _id, ...frame } = viewportAsPolyline(viewport);
    frames.addEntity({ ...frame, id: `${viewport.id}~moldura`, ...(viewport.color !== undefined ? { color: viewport.color } : {}), ...(viewport.lineThickness !== undefined ? { lineThickness: viewport.lineThickness } : {}), ...(viewport.lineType !== undefined ? { lineType: viewport.lineType } : {}) });
  }

  frames.flush();
}
