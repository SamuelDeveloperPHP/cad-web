import { collectImageEntities, findLayout, imageAdjustments, imageDefinitionOf, viewportAnchor, viewportAsPolyline, viewportModelWindow, viewportOutline, viewportPaperPerUnit, type CadDocument, type CadImageDefinition, type ViewportEntity } from "@cad-web/cad-core";
import { PdfDocument, type PdfImageData, type PdfPage } from "./pdfWriter";
import { PagePainter, plotImageKey } from "./plotEntities";
import { PlotTextResources, type PlotFontProvider, type PlotTextRasterProvider } from "./plotText";
import { DEFAULT_PLOT_LAYOUT, planPlot, type PlotArea, type PlotLayout, type PlotPage } from "./plotPages";
import { DEFAULT_PLOT_STYLE, type PlotStyle } from "./plotStyle";

/**
 * Entrega os pixels de um arquivo de imagem para o PDF. `adjustments` traz brilho e contraste (1 = sem ajuste) para o
 * provedor aplicar nos pixels quando diferem de 1. Retorna null/undefined quando o arquivo não está disponível ou o
 * formato não é decodificável: a imagem sai só como moldura e o PDF avisa.
 */
export type PlotImageSource = (definition: CadImageDefinition, adjustments: Readonly<{ brightness: number; contrast: number }>) => Promise<PdfImageData | null | undefined>;

export type PlotOptions = Readonly<{
  area: PlotArea;
  layout?: PlotLayout;
  style?: PlotStyle;
  title?: string;
  author?: string;
  subject?: string;
  creationDate?: Date;
  // Fornece os pixels das imagens do desenho; sem ele, as imagens saem só como moldura.
  imageSource?: PlotImageSource;
  // Fonte TrueType (DejaVu Sans) a embutir para o texto fora do alfabeto das fontes padrão do PDF (latim estendido, grego,
  // cirílico, símbolos); sem ele esse texto sai como "?".
  fonts?: PlotFontProvider;
  // Desenha o trecho de texto que nem a fonte embutida cobre (árabe, hebraico, chinês...) como imagem de alta resolução.
  textRaster?: PlotTextRasterProvider;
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
  let missingImages = 0;
  const images = await registerImages(document, pdf, options.imageSource, hooks);
  const text = new PlotTextResources(pdf, options.fonts, options.textRaster);

  for (let pageIndex = 0; pageIndex < plan.pages.length; pageIndex += 1) {
    const page = plan.pages[pageIndex]!;
    const pdfPage = pdf.addPage(page.widthMm, page.heightMm);
    const painter = new PagePainter(document, page, pdfPage, style, { images, text });

    pdfPage.save();
    pdfPage.rect(page.clip.x, page.heightMm - page.clip.y - page.clip.height, page.clip.width, page.clip.height);
    pdfPage.clip();

    if (page.layoutId !== undefined) {
      missingImages += await paintLayoutPage(document, page, pdfPage, style, hooks, images, text);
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

    await painter.flush();
    pdfPage.restore();
    missingGlyphs += pdfPage.missingGlyphs;
    missingImages += painter.counters.missingImages;
  }

  if (missingImages > 0) {
    warnings.push(`${missingImages} imagem(ns) sem o arquivo saíram só como moldura.`);
  }

  if (text.rasterRuns > 0) {
    warnings.push(`${text.rasterRuns} trecho(s) de texto em escritas que as fontes do PDF não trazem (como árabe, hebraico ou chinês) saíram como imagem: ficam nítidos, mas não dá para selecionar nem buscar o texto.`);
  }

  if (missingGlyphs > 0) {
    warnings.push(options.fonts === undefined
      ? `${missingGlyphs} caractere(s) fora do alfabeto latino das fontes do PDF saíram como "?".`
      : `${missingGlyphs} caractere(s) sem glifo nas fontes do PDF saíram como "?".`);
  }

  return { bytes: pdf.build(), pageCount: pdf.pageCount, pages: plan.pages, warnings };
}

/**
 * Uma página de layout: as entidades do papel (em mm, escala 1), o modelo dentro de cada janela (recortado no
 * retângulo, na escala e no enquadramento da janela, sem as camadas congeladas nela) e por fim as molduras das
 * janelas. Janela em camada oculta não aparece.
 */
async function paintLayoutPage(document: CadDocument, page: PlotPage, pdfPage: PdfPage, style: PlotStyle, hooks: PlotHooks, images: ReadonlyMap<string, number>, text: PlotTextResources): Promise<number> {
  const layout = findLayout(document, page.layoutId!);

  if (layout === undefined) {
    return 0;
  }

  let missingImages = 0;

  // O papel do layout está em mm, então cotas e blocos dele usam estilos e unidade em mm.
  const paperDocument: CadDocument = { ...document, units: "mm", displayUnit: "mm", entities: layout.entities };
  const hiddenLayers = new Set(document.layers.filter((layer) => !layer.visible).map((layer) => layer.id));
  const viewports = layout.entities.filter((entity): entity is ViewportEntity => entity.type === "viewport" && !hiddenLayers.has(entity.layerId));

  const paper = new PagePainter(paperDocument, page, pdfPage, style, { images, text });

  for (const entity of layout.entities) {
    if (entity.type !== "viewport") {
      paper.addEntity(entity);
    }
  }

  await paper.flush();
  missingImages += paper.counters.missingImages;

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
    const painter = new PagePainter(document, viewportPage, pdfPage, style, { hiddenLayerIds: new Set(viewport.frozenLayerIds ?? []), visibleWindow: viewportModelWindow(viewport, document.units), images, text });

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

    await painter.flush();
    missingImages += painter.counters.missingImages;
    pdfPage.restore();

    if (hooks.yieldToHost !== undefined) {
      await hooks.yieldToHost();
    }
  }

  const frames = new PagePainter(paperDocument, page, pdfPage, style, { text });

  for (const viewport of viewports) {
    if (viewport.showFrame === false) continue;
    const { id: _id, ...frame } = viewportAsPolyline(viewport);
    frames.addEntity({ ...frame, id: `${viewport.id}~moldura`, ...(viewport.color !== undefined ? { color: viewport.color } : {}), ...(viewport.lineThickness !== undefined ? { lineThickness: viewport.lineThickness } : {}), ...(viewport.lineType !== undefined ? { lineType: viewport.lineType } : {}) });
  }

  await frames.flush();
  return missingImages;
}

/**
 * Carrega os pixels de cada imagem usada (modelo e layouts), uma vez por arquivo e par de ajustes, e as registra no PDF.
 * Imagens sem arquivo, ou que o provedor não entrega, ficam de fora (saem como moldura).
 */
async function registerImages(document: CadDocument, pdf: PdfDocument, source: PlotImageSource | undefined, hooks: PlotHooks): Promise<ReadonlyMap<string, number>> {
  const registered = new Map<string, number>();

  if (source === undefined) {
    return registered;
  }

  const attempted = new Set<string>();

  for (const entity of collectImageEntities(document)) {
    const definition = imageDefinitionOf(document, entity.imageId);
    const adjustments = imageAdjustments(entity);

    if (definition === undefined || definition.hash === undefined) {
      continue;
    }

    const key = plotImageKey(definition.id, adjustments.brightness, adjustments.contrast);

    if (attempted.has(key)) {
      continue;
    }

    attempted.add(key);
    const data = await source(definition, { brightness: adjustments.brightness, contrast: adjustments.contrast });

    if (data !== null && data !== undefined) {
      registered.set(key, pdf.addImage(data));
    }

    if (hooks.yieldToHost !== undefined) {
      await hooks.yieldToHost();
    }

    if (hooks.shouldCancel?.() === true) {
      break;
    }
  }

  return registered;
}
