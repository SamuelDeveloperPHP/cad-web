import { layoutWorkingDocument, viewportAnchor, viewportModelWindow, viewportOutline, viewportPaperPerUnit, type CadDocument, type CadLayout, type ViewportEntity } from "@cad-web/cad-core";
import type { Point2D } from "@cad-web/cad-geometry";
import type { ImageSource } from "./images";
import { DocumentRenderJob, type RenderStats } from "./renderJob";
import { DEFAULT_RENDER_STYLE, type RenderStyle, type ScreenSize, type Viewport } from "./types";

export type LayoutRenderOptions = Readonly<{
  screenSize?: ScreenSize;
  // Fundo do papel e cor da borda; o papel segue o tema escuro do editor (cores das camadas valem como no modelo).
  paperFill?: string;
  paperBorder?: string;
  // Sombra do papel (px de deslocamento); 0 desliga.
  paperShadow?: number;
  // Bitmaps das imagens do desenho (as do papel e as do modelo dentro das janelas).
  imageSource?: ImageSource;
}>;

export const DEFAULT_PAPER_FILL = "#1b2432";
export const DEFAULT_PAPER_BORDER = "#8a97ab";

/**
 * O viewport (origem e escala em pixels por unidade do modelo) com que o modelo aparece dentro de uma janela do
 * layout, dado o viewport do papel na tela. Vale sem o giro da vista (`twist`): com giro, o desenho aplica a rotação
 * em volta da âncora por cima deste viewport (`viewportTwistPivot`). Funções puras: o renderer só lê a geometria.
 */
export function viewportContentViewport(viewport: ViewportEntity, units: CadDocument["units"], paperViewport: Viewport): Viewport {
  const paperPerUnit = viewportPaperPerUnit(viewport, units);
  const scale = paperPerUnit * paperViewport.scale;
  const anchor = viewportAnchor(viewport);
  return {
    scale,
    origin: {
      x: viewport.center.x + (paperViewport.origin.x - anchor.x) / paperPerUnit,
      y: viewport.center.y + (paperViewport.origin.y - anchor.y) / paperPerUnit
    }
  };
}

/**
 * O inverso de `viewportContentViewport`: dado o enquadramento desejado do modelo dentro da janela (origem e escala em
 * pixels por unidade), a escala e o centro que a janela precisa ter. É o que o pan e o zoom dentro de uma janela
 * ativa (MSPACE) gravam. A escala da janela fica entre 1:1.000.000 e 1000:1; fora disso é limitada. Só vale sem giro.
 */
export function viewportFromContentViewport(
  viewport: ViewportEntity,
  units: CadDocument["units"],
  paperViewport: Viewport,
  content: Viewport
): Readonly<{ scale: number; center: Point2D }> | null {
  const mmPerUnit = viewportPaperPerUnit({ scale: 1 }, units);
  const paperScale = paperViewport.scale;

  if (!(content.scale > 0) || !(paperScale > 0) || !Number.isFinite(content.scale) || !(mmPerUnit > 0)) {
    return null;
  }

  const scale = Math.min(1000, Math.max(1e-6, content.scale / paperScale / mmPerUnit));
  const perUnit = scale * mmPerUnit;
  const anchor = viewportAnchor(viewport);

  return {
    scale,
    center: {
      x: content.origin.x - (paperViewport.origin.x - anchor.x) / perUnit,
      y: content.origin.y - (paperViewport.origin.y - anchor.y) / perUnit
    }
  };
}

/** A âncora da janela na tela (pixels), centro do giro da vista. */
export function viewportTwistPivot(viewport: ViewportEntity, paperViewport: Viewport): Point2D {
  const anchor = viewportAnchor(viewport);
  return { x: (anchor.x - paperViewport.origin.x) * paperViewport.scale, y: (anchor.y - paperViewport.origin.y) * paperViewport.scale };
}

function outlinePath(context: CanvasRenderingContext2D, viewport: ViewportEntity, paperViewport: Viewport): void {
  context.beginPath();

  viewportOutline(viewport).forEach((vertex, index) => {
    const x = (vertex.x - paperViewport.origin.x) * paperViewport.scale;
    const y = (vertex.y - paperViewport.origin.y) * paperViewport.scale;

    if (index === 0) {
      context.moveTo(x, y);
    } else {
      context.lineTo(x, y);
    }
  });

  context.closePath();
}

type Stage = "paper" | "layout" | "viewports" | "frames" | "done";

/**
 * Desenho de um layout em fatias de tempo: o papel, as entidades do layout (em mm de papel) e, para cada janela, o
 * modelo recortado no retângulo, na escala e no enquadramento da janela (sem as camadas congeladas nela) e por fim as
 * molduras. Janela em camada oculta não aparece. Tem o mesmo contrato de passo/cancelamento do `DocumentRenderJob`.
 */
export class LayoutRenderJob {
  private stage: Stage = "paper";
  private cancelled = false;
  private current: DocumentRenderJob | null = null;
  private viewportIndex = 0;
  private readonly workingDocument: CadDocument | null;
  private readonly viewports: ReadonlyArray<ViewportEntity>;
  private readonly aggregate: RenderStats = { visibleEntities: 0, renderedEntities: 0, totalEntities: 0, indexQueryTimeMs: 0, renderTimeMs: 0, strokeCalls: 0, dotEntities: 0, decimatedVertices: 0, steps: 0, complete: false };

  constructor(
    private readonly context: CanvasRenderingContext2D,
    private readonly modelDocument: CadDocument,
    private readonly layout: CadLayout,
    private readonly paperViewport: Viewport,
    private readonly style: RenderStyle = DEFAULT_RENDER_STYLE,
    private readonly options: LayoutRenderOptions = {}
  ) {
    this.workingDocument = layoutWorkingDocument(modelDocument, layout.id);
    const hidden = new Set(modelDocument.layers.filter((layer) => !layer.visible).map((layer) => layer.id));
    this.viewports = layout.entities.filter((entity): entity is ViewportEntity => entity.type === "viewport" && !hidden.has(entity.layerId));
    this.aggregate.totalEntities = layout.entities.length + modelDocument.entities.length;
  }

  get done(): boolean {
    return this.stage === "done";
  }

  get stats(): RenderStats {
    return this.aggregate;
  }

  get progress(): number {
    return this.stage === "done" ? 1 : this.stage === "paper" ? 0 : this.stage === "layout" ? 0.1 : this.stage === "viewports" ? 0.2 + 0.7 * (this.viewports.length === 0 ? 1 : this.viewportIndex / this.viewports.length) : 0.95;
  }

  cancel(): void {
    if (this.stage === "done") return;
    this.cancelled = true;
    this.current?.cancel();
    this.current = null;
    this.stage = "done";
  }

  step(budgetMs = Number.POSITIVE_INFINITY): boolean {
    if (this.stage === "done" || this.cancelled) return true;

    const started = performance.now();
    const deadline = started + budgetMs;
    this.aggregate.steps += 1;

    do {
      this.advance(Math.max(0.5, deadline - performance.now()));
    } while (!this.done && performance.now() < deadline);

    this.aggregate.renderTimeMs += performance.now() - started;
    this.aggregate.complete = this.done;
    return this.done;
  }

  private advance(budget: number): void {
    const context = this.context;

    if (this.stage === "paper") {
      this.drawPaper();
      this.stage = "layout";
      return;
    }

    if (this.stage === "layout") {
      if (this.workingDocument === null) {
        this.stage = "done";
        return;
      }

      if (this.current === null) {
        const paperDocument: CadDocument = { ...this.workingDocument, entities: this.layout.entities.filter((entity) => entity.type !== "viewport") };
        this.current = new DocumentRenderJob(context, paperDocument, this.paperViewport, this.style, { ...(this.options.screenSize === undefined ? {} : { screenSize: this.options.screenSize }), ...(this.options.imageSource === undefined ? {} : { imageSource: this.options.imageSource }) });
      }

      if (this.current.step(budget)) {
        this.collect(this.current.stats);
        this.current = null;
        this.stage = "viewports";
      }

      return;
    }

    if (this.stage === "viewports") {
      const viewport = this.viewports[this.viewportIndex];

      if (viewport === undefined) {
        this.stage = "frames";
        return;
      }

      if (this.current === null) {
        const hiddenInViewport = new Set(viewport.frozenLayerIds ?? []);
        const document: CadDocument = hiddenInViewport.size === 0 ? this.modelDocument : { ...this.modelDocument, layers: this.modelDocument.layers.map((layer) => (hiddenInViewport.has(layer.id) ? { ...layer, visible: false } : layer)) };
        const view = viewportContentViewport(viewport, this.modelDocument.units, this.paperViewport);
        context.save();
        outlinePath(context, viewport, this.paperViewport);
        context.clip();

        // Giro da vista: o modelo é desenhado como sempre e a rotação em volta da âncora vem por cima do recorte.
        if (viewport.twist !== undefined && viewport.twist !== 0) {
          const pivot = viewportTwistPivot(viewport, this.paperViewport);
          context.translate(pivot.x, pivot.y);
          context.rotate(viewport.twist);
          context.translate(-pivot.x, -pivot.y);
        }

        this.current = new DocumentRenderJob(context, document, view, this.style, { ...(this.options.screenSize === undefined ? {} : { screenSize: this.options.screenSize }), ...(this.options.imageSource === undefined ? {} : { imageSource: this.options.imageSource }), visibleWorld: viewportModelWindow(viewport, this.modelDocument.units) });
      }

      if (this.current.step(budget)) {
        this.collect(this.current.stats);
        this.current = null;
        context.restore();
        this.viewportIndex += 1;
      }

      return;
    }

    if (this.stage === "frames") {
      this.drawFrames();
      this.stage = "done";
    }
  }

  private collect(stats: RenderStats): void {
    this.aggregate.visibleEntities += stats.visibleEntities;
    this.aggregate.renderedEntities += stats.renderedEntities;
    this.aggregate.indexQueryTimeMs += stats.indexQueryTimeMs;
    this.aggregate.strokeCalls += stats.strokeCalls;
    this.aggregate.dotEntities += stats.dotEntities;
    this.aggregate.decimatedVertices += stats.decimatedVertices;
  }

  private drawPaper(): void {
    const { context, paperViewport: view, layout } = this;
    const x = -view.origin.x * view.scale;
    const y = -view.origin.y * view.scale;
    const width = layout.paper.widthMm * view.scale;
    const height = layout.paper.heightMm * view.scale;
    const shadow = this.options.paperShadow ?? 6;

    context.save();

    if (shadow > 0) {
      context.fillStyle = "rgba(0, 0, 0, 0.35)";
      context.fillRect(x + shadow, y + shadow, width, height);
    }

    context.fillStyle = this.options.paperFill ?? DEFAULT_PAPER_FILL;
    context.fillRect(x, y, width, height);
    context.strokeStyle = this.options.paperBorder ?? DEFAULT_PAPER_BORDER;
    context.lineWidth = 1;
    context.strokeRect(x + 0.5, y + 0.5, width, height);
    context.restore();
  }

  private drawFrames(): void {
    const { context, paperViewport: view } = this;
    context.save();
    context.lineWidth = 1;

    for (const viewport of this.viewports) {
      if (viewport.showFrame === false) continue;
      const layer = this.modelDocument.layers.find((candidate) => candidate.id === viewport.layerId);
      context.strokeStyle = viewport.color ?? layer?.color ?? this.style.strokeColor;
      outlinePath(context, viewport, view);
      context.stroke();
    }

    context.restore();
  }
}
