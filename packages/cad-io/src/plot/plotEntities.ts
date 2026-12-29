import {
  annotationPrimitives,
  dimensionPrimitives,
  entityBoundingBox,
  expandBlockReference,
  hatchFillLoopIndexes,
  hatchPatternFill,
  imageAdjustments,
  imageCorners,
  imageDefinitionOf,
  imagePixelToWorld,
  lineTypeInfo,
  pointLabelHeight,
  pointLabelTexts,
  resolveLineThickness,
  resolveLineType,
  type CadDocument,
  type CadEntity,
  type CadLayer,
  type LineType
} from "@cad-web/cad-core";
import { arcSweepAngle, flattenHatchLoop, textLayout, type BoundingBox, type Point2D } from "@cad-web/cad-geometry";
import { pdfFontName, pdfTextWidthEm } from "./pdfFonts";
import type { PdfPage } from "./pdfWriter";
import { rasterPixelsPerEm, type PlotTextResources } from "./plotText";
import { resolvePlotColor, resolvePlotWidthMm, type PlotStyle } from "./plotStyle";
import type { PlotPage } from "./plotPages";

/**
 * Desenho das entidades numa página do PDF: cada entidade vira caminhos (linhas e Béziers) em mm de papel, com cor
 * e espessura da tabela de penas e o tipo de linha em traços de papel. Blocos e cotas são expandidos nas entidades
 * simples da tela (mesmo kernel), então o papel sai igual ao desenho.
 */

type PathOp =
  | readonly ["M", number, number]
  | readonly ["L", number, number]
  | readonly ["C", number, number, number, number, number, number]
  | readonly ["Z"];

type Inherited = Readonly<{ color?: string; thickness?: number; lineType?: LineType }>;

export type PlotCounters = { entities: number; skipped: number; missingGlyphs: number; missingImages: number };

type Command = Readonly<{ priority: number; run: () => void | Promise<void> }>;

type Matrix = readonly [number, number, number, number, number, number];

// Inclinação do texto em itálico quando a fonte embutida não tem a versão oblíqua (12°, como o oblíquo padrão).
const SYNTHETIC_ITALIC_SKEW = Math.tan((12 * Math.PI) / 180);

const TWO_PI = Math.PI * 2;

// Segmentos Bézier de um arco elíptico paramétrico (até 90° cada): ponto = centro + R(rotação)·(rx cos t, ry sin t).
function ellipticArcOps(center: Point2D, rx: number, ry: number, rotation: number, startParam: number, sweep: number, moveFirst: boolean): PathOp[] {
  const ops: PathOp[] = [];
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const point = (t: number): Point2D => {
    const x = rx * Math.cos(t);
    const y = ry * Math.sin(t);
    return { x: center.x + x * cos - y * sin, y: center.y + x * sin + y * cos };
  };
  const derivative = (t: number): Point2D => {
    const x = -rx * Math.sin(t);
    const y = ry * Math.cos(t);
    return { x: x * cos - y * sin, y: x * sin + y * cos };
  };
  const segments = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9));
  const step = sweep / segments;
  const k = (4 / 3) * Math.tan(step / 4);

  if (moveFirst) {
    const start = point(startParam);
    ops.push(["M", start.x, start.y]);
  }

  for (let index = 0; index < segments; index += 1) {
    const t0 = startParam + index * step;
    const t1 = t0 + step;
    const p0 = point(t0);
    const p1 = point(t1);
    const d0 = derivative(t0);
    const d1 = derivative(t1);
    ops.push(["C", p0.x + k * d0.x, p0.y + k * d0.y, p1.x - k * d1.x, p1.y - k * d1.y, p1.x, p1.y]);
  }

  return ops;
}

function polygonOps(points: ReadonlyArray<Point2D>, closed: boolean): PathOp[] {
  if (points.length === 0) return [];
  const ops: PathOp[] = [["M", points[0]!.x, points[0]!.y]];

  for (let index = 1; index < points.length; index += 1) {
    ops.push(["L", points[index]!.x, points[index]!.y]);
  }

  if (closed) ops.push(["Z"]);
  return ops;
}

function intersects(a: BoundingBox, b: BoundingBox): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

export type PagePainterOptions = Readonly<{
  // Camadas congeladas só nesta página (as janelas de layout podem congelar camadas do modelo).
  hiddenLayerIds?: ReadonlySet<string>;
  // Parte do modelo a desenhar, quando não é a do recorte retangular da página (janela de layout com contorno girado).
  visibleWindow?: BoundingBox;
  // Imagens já registradas no PDF (`plotImageKey` → índice de `PdfDocument.addImage`); a que falta sai como moldura.
  images?: ReadonlyMap<string, number>;
  // Fontes embutidas e trechos em imagem para o texto fora do WinAnsi; sem isso, o que a fonte padrão não tem sai como "?".
  text?: PlotTextResources;
}>;

/** Chave de uma imagem no PDF: o arquivo e os ajustes que mudam os pixels (brilho e contraste). */
export function plotImageKey(definitionId: string, brightness: number, contrast: number): string {
  return `${definitionId}|${brightness.toFixed(3)}|${contrast.toFixed(3)}`;
}

export class PagePainter {
  private readonly layers: ReadonlyMap<string, CadLayer>;
  private readonly hiddenLayerIds: ReadonlySet<string>;
  private readonly commands: Command[] = [];
  readonly counters: PlotCounters = { entities: 0, skipped: 0, missingGlyphs: 0, missingImages: 0 };
  private readonly images: ReadonlyMap<string, number>;
  private readonly text: PlotTextResources | undefined;
  private readonly visibleWindow: BoundingBox;

  constructor(
    private readonly document: CadDocument,
    private readonly page: PlotPage,
    private readonly pdf: PdfPage,
    private readonly style: PlotStyle,
    options: PagePainterOptions = {}
  ) {
    this.layers = new Map(document.layers.map((layer) => [layer.id, layer]));
    this.hiddenLayerIds = options.hiddenLayerIds ?? new Set();
    this.images = options.images ?? new Map();
    this.text = options.text;
    // A janela visível cobre a área recortada (em escala fixa com ladrilhos o recorte pode ser menor que a janela).
    const { clip, scale, offsetX, offsetY, window } = page;
    this.visibleWindow = options.visibleWindow ?? {
      minX: window.minX + (clip.x - offsetX) / scale,
      minY: window.minY + (clip.y - offsetY) / scale,
      maxX: window.minX + (clip.x + clip.width - offsetX) / scale,
      maxY: window.minY + (clip.y + clip.height - offsetY) / scale
    };
  }

  // Coordenadas do mundo (Y para baixo) para o papel do PDF (mm, Y para cima).
  private px(x: number): number {
    return (x - this.page.window.minX) * this.page.scale + this.page.offsetX;
  }

  private py(y: number): number {
    return this.page.heightMm - ((y - this.page.window.minY) * this.page.scale + this.page.offsetY);
  }

  private traceOps(ops: ReadonlyArray<PathOp>): void {
    for (const op of ops) {
      if (op[0] === "M") this.pdf.moveTo(this.px(op[1]), this.py(op[2]));
      else if (op[0] === "L") this.pdf.lineTo(this.px(op[1]), this.py(op[2]));
      else if (op[0] === "C") this.pdf.curveTo(this.px(op[1]), this.py(op[2]), this.px(op[3]), this.py(op[4]), this.px(op[5]), this.py(op[6]));
      else this.pdf.closePath();
    }
  }

  private applyStroke(color: string | undefined, thickness: number, lineType: LineType): void {
    const [r, g, b] = resolvePlotColor(this.style, color);
    const pattern = lineTypeInfo(lineType).dxfPattern;
    this.pdf.setStrokeRgb(r, g, b);
    this.pdf.setLineWidth(resolvePlotWidthMm(this.style, color, thickness));

    if (pattern.length >= 2) {
      const scaled = pattern.map((value) => Math.abs(value) * this.style.lineTypeScale);
      this.pdf.setDash(scaled.length % 2 === 1 ? [...scaled, ...scaled] : scaled);
      // Os pontos (traço de comprimento zero) só aparecem com a ponta redonda.
      this.pdf.setLineCap(pattern.includes(0) ? 1 : 0);
    } else {
      this.pdf.setDash([]);
      this.pdf.setLineCap(0);
    }

    this.pdf.setLineJoin(0);
  }

  private strokeShape(ops: ReadonlyArray<PathOp>, color: string | undefined, thickness: number, lineType: LineType, fill: boolean): void {
    if (ops.length === 0) return;

    this.commands.push({
      priority: 1,
      run: () => {
        this.pdf.save();
        this.applyStroke(color, thickness, lineType);

        if (fill) {
          const [r, g, b] = resolvePlotColor(this.style, color);
          this.pdf.setFillRgb(r, g, b);
        }

        this.traceOps(ops);
        if (fill) this.pdf.fillAndStroke();
        else this.pdf.stroke();
        this.pdf.restore();
      }
    });
  }

  private fillShape(ops: ReadonlyArray<PathOp>, color: string | undefined): void {
    if (ops.length === 0) return;

    this.commands.push({
      // Preenchimentos sólidos vão por baixo das linhas, como a ordem de exibição das hachuras do AutoCAD.
      priority: 0,
      run: () => {
        this.pdf.save();
        const [r, g, b] = resolvePlotColor(this.style, color);
        this.pdf.setFillRgb(r, g, b);
        this.traceOps(ops);
        this.pdf.fill(true);
        this.pdf.restore();
      }
    });
  }

  private drawText(entity: Extract<CadEntity, { type: "text" }>, color: string | undefined): void {
    if (entity.attribute?.invisible === true && entity.attribute !== undefined) {
      // A definição de atributo invisível não sai no papel.
      return;
    }

    const size = entity.height * this.page.scale;

    if (!(size > 0.02)) {
      this.counters.skipped += 1;
      return;
    }

    const layout = textLayout(entity);
    const rotation = entity.rotation ?? 0;
    // Eixos do texto no papel (Y para cima): o mundo tem Y para baixo, então o ângulo inverte o sinal do seno.
    const xAxis = { x: Math.cos(rotation), y: -Math.sin(rotation) };
    const yAxis = { x: Math.sin(rotation), y: Math.cos(rotation) };
    const widthFactor = entity.widthFactor !== undefined && entity.widthFactor > 0 ? entity.widthFactor : 1;
    const skew = entity.oblique !== undefined && Number.isFinite(entity.oblique) ? Math.tan((entity.oblique * Math.PI) / 180) : 0;
    const font = pdfFontName(entity.fontFamily, entity.bold === true, entity.italic === true);
    const anchor = entity.horizontalAlign === "center" ? 0.5 : entity.horizontalAlign === "right" ? 1 : 0;
    const [r, g, b] = resolvePlotColor(this.style, color);

    this.commands.push({
      priority: 2,
      run: async () => {
        this.pdf.save();
        this.pdf.setFillRgb(r, g, b);
        this.pdf.setStrokeRgb(r, g, b);

        for (const line of layout.lines) {
          if (line.content.trim() === "") continue;

          // Linha fora do WinAnsi: fonte embutida e, no que ela não tem, imagem do trecho (null = só as fontes padrão).
          const runs = this.text?.needs(line.content) === true
            ? await this.text.layout(line.content, { bold: entity.bold === true, italic: entity.italic === true, ...(entity.fontFamily !== undefined ? { fontFamily: entity.fontFamily } : {}), pxPerEm: rasterPixelsPerEm(size * widthFactor), color: [r, g, b] })
            : null;
          const widthEm = runs !== null ? runs.reduce((sum, run) => sum + run.widthEm, 0) : pdfTextWidthEm(line.content, font);
          const width = widthEm * size * widthFactor;
          const originX = this.px(line.origin.x) - anchor * width * xAxis.x;
          const originY = this.py(line.origin.y) - anchor * width * xAxis.y;
          const matrix = (extraSkew: number, advanceEm: number): Matrix => [
            size * widthFactor * xAxis.x,
            size * widthFactor * xAxis.y,
            size * (yAxis.x + (skew + extraSkew) * xAxis.x),
            size * (yAxis.y + (skew + extraSkew) * xAxis.y),
            originX + advanceEm * size * widthFactor * xAxis.x,
            originY + advanceEm * size * widthFactor * xAxis.y
          ];

          if (runs === null) {
            this.pdf.text(font, matrix(0, 0), line.content);
          } else {
            let advance = 0;

            for (const run of runs) {
              if (run.kind === "vector") {
                this.pdf.embeddedText(run.font, matrix(entity.italic === true ? SYNTHETIC_ITALIC_SKEW : 0, advance), run.text);
              } else {
                // O quadrado unitário da imagem vai para a caixa do trecho (em "em", a partir da linha de base) e dela para o papel.
                const [a, b2, c, d, e, f] = matrix(0, advance);
                const height = run.ascentEm + run.descentEm;
                this.pdf.image(run.imageIndex, [run.imageWidthEm * a, run.imageWidthEm * b2, height * c, height * d, e + run.leftEm * a - run.descentEm * c, f + run.leftEm * b2 - run.descentEm * d]);
              }

              advance += run.widthEm;
            }
          }

          if (entity.underline === true) {
            const drop = size * 0.12;
            this.pdf.setLineWidth(Math.max(0.05, size * 0.05));
            this.pdf.setDash([]);
            this.pdf.moveTo(originX - drop * yAxis.x, originY - drop * yAxis.y);
            this.pdf.lineTo(originX + width * xAxis.x - drop * yAxis.x, originY + width * xAxis.y - drop * yAxis.y);
            this.pdf.stroke();
          }
        }

        this.counters.missingGlyphs = this.pdf.missingGlyphs;
        this.pdf.restore();
      }
    });
  }

  /**
   * Imagem: o bitmap esticado no quadro (matriz da entidade), recortado pelo polígono e com o fade como opacidade, por
   * baixo de todo o desenho; a moldura vai com as linhas. Sem o arquivo, só a moldura com as diagonais.
   */
  private drawImage(entity: Extract<CadEntity, { type: "image" }>, color: string | undefined, thickness: number, lineType: LineType): void {
    const definition = imageDefinitionOf(this.document, entity.imageId);
    const adjustments = imageAdjustments(entity);
    const handle = definition !== undefined ? this.images.get(plotImageKey(definition.id, adjustments.brightness, adjustments.contrast)) : undefined;
    const corners = imageCorners(entity);

    if (handle === undefined) {
      this.counters.missingImages += 1;
      this.strokeShape(polygonOps(corners, true), color, thickness, lineType, false);
      this.strokeShape([["M", corners[0].x, corners[0].y], ["L", corners[2].x, corners[2].y], ["M", corners[1].x, corners[1].y], ["L", corners[3].x, corners[3].y]], color, thickness, lineType, false);
      return;
    }

    // O quadrado unitário do PDF tem (0, 0) no canto inferior esquerdo da imagem: world(s, t) = base + s·X + t·Y.
    const bottomLeft = corners[3];
    const X = { x: entity.width * entity.u.x, y: entity.width * entity.u.y };
    const Y = { x: -entity.height * entity.v.x, y: -entity.height * entity.v.y };
    const scale = this.page.scale;
    const matrix: [number, number, number, number, number, number] = [X.x * scale, -X.y * scale, Y.x * scale, -Y.y * scale, this.px(bottomLeft.x), this.py(bottomLeft.y)];
    const clip = entity.clip !== undefined && entity.clip.length >= 3 ? entity.clip.map((point) => imagePixelToWorld(entity, point)) : null;

    this.commands.push({
      // Imagens ficam por baixo dos preenchimentos, das linhas e dos textos.
      priority: -1,
      run: () => {
        this.pdf.save();

        if (clip !== null) {
          this.traceOps(polygonOps(clip, true));
          this.pdf.clip();
        }

        this.pdf.image(handle, matrix, adjustments.opacity);
        this.pdf.restore();
      }
    });

    if (entity.showFrame !== false) {
      this.strokeShape(polygonOps(clip ?? corners, true), color, thickness, lineType, false);
    }
  }

  /** Enfileira a entidade (e o que ela expande) para desenhar; `flush` emite tudo na ordem de empilhamento. */
  addEntity(entity: CadEntity, inherited: Inherited = {}): void {
    const layer = this.layers.get(entity.layerId);

    if (layer?.visible === false || this.hiddenLayerIds.has(entity.layerId)) {
      return;
    }

    const bounds = entityBoundingBox(entity, this.document.blocks, this.document);

    if (bounds !== null && !intersects(bounds, this.visibleWindow)) {
      return;
    }

    this.counters.entities += 1;
    const color = entity.color ?? inherited.color ?? layer?.color;
    const thickness = resolveLineThickness(entity.lineThickness ?? inherited.thickness, layer?.lineThickness);
    const lineType = resolveLineType(entity.lineType ?? inherited.lineType, layer?.lineType);

    switch (entity.type) {
      case "line":
        this.strokeShape(polygonOps([entity.start, entity.end], false), color, thickness, lineType, false);
        break;
      case "rectangle": {
        const rotation = entity.rotation ?? 0;
        const cos = Math.cos(rotation);
        const sin = Math.sin(rotation);
        const corner = (dx: number, dy: number): Point2D => ({ x: entity.x + dx * cos - dy * sin, y: entity.y + dx * sin + dy * cos });
        this.strokeShape(polygonOps([corner(0, 0), corner(entity.width, 0), corner(entity.width, entity.height), corner(0, entity.height)], true), color, thickness, lineType, false);
        break;
      }
      case "circle":
        this.strokeShape([...ellipticArcOps(entity.center, entity.radius, entity.radius, 0, 0, TWO_PI, true), ["Z"]], color, thickness, lineType, false);
        break;
      case "arc": {
        // Sentido horário (ângulos crescentes no mundo Y para baixo) varre para a frente; senão para trás.
        const sweep = arcSweepAngle(entity.startAngle, entity.endAngle, entity.clockwise);
        this.strokeShape(ellipticArcOps(entity.center, entity.radius, entity.radius, 0, entity.startAngle, entity.clockwise ? sweep : -sweep, true), color, thickness, lineType, false);
        break;
      }
      case "ellipse": {
        if (entity.startAngle !== undefined && entity.endAngle !== undefined) {
          const raw = (entity.endAngle - entity.startAngle) % TWO_PI;
          const sweep = raw <= 1e-9 ? raw + TWO_PI : raw;
          this.strokeShape(ellipticArcOps(entity.center, entity.radiusX, entity.radiusY, entity.rotation, entity.startAngle, sweep, true), color, thickness, lineType, false);
        } else {
          this.strokeShape([...ellipticArcOps(entity.center, entity.radiusX, entity.radiusY, entity.rotation, 0, TWO_PI, true), ["Z"]], color, thickness, lineType, false);
        }

        break;
      }
      case "polyline":
        this.strokeShape(polygonOps(entity.points, entity.closed || entity.filled === true), color, thickness, lineType, entity.filled === true);
        break;
      case "spline": {
        const chain = entity.controlPoints;
        const ops: PathOp[] = chain.length > 0 ? [["M", chain[0]!.x, chain[0]!.y]] : [];

        for (let index = 1; index + 2 < chain.length; index += 3) {
          ops.push(["C", chain[index]!.x, chain[index]!.y, chain[index + 1]!.x, chain[index + 1]!.y, chain[index + 2]!.x, chain[index + 2]!.y]);
        }

        if (entity.closed && ops.length > 0) ops.push(["Z"]);
        this.strokeShape(ops, color, thickness, lineType, false);
        break;
      }
      case "text":
        this.drawText(entity, color);
        break;
      case "point": {
        // Marcador em unidades do desenho (acompanha o rótulo) e o rótulo (nome e cota) como texto.
        const half = pointLabelHeight(this.document, entity) * 0.4;
        const { x, y } = entity.position;
        const marker = entity.marker ?? "cross";

        if (marker === "cross") {
          this.strokeShape([["M", x - half, y - half], ["L", x + half, y + half], ["M", x - half, y + half], ["L", x + half, y - half]], color, thickness, "solid", false);
        } else if (marker === "plus") {
          this.strokeShape([["M", x - half, y], ["L", x + half, y], ["M", x, y - half], ["L", x, y + half]], color, thickness, "solid", false);
        } else if (marker === "dot") {
          this.fillShape([...ellipticArcOps({ x, y }, half * 0.5, half * 0.5, 0, 0, TWO_PI, true), ["Z"]], color);
        } else {
          this.strokeShape([...ellipticArcOps({ x, y }, half, half, 0, 0, TWO_PI, true), ["Z"]], color, thickness, "solid", false);
        }

        for (const label of pointLabelTexts(this.document, entity)) {
          this.drawText(label, color);
        }

        break;
      }
      case "block": {
        const next: Inherited = { ...(entity.color !== undefined ? { color: entity.color } : {}), ...(entity.lineThickness !== undefined ? { thickness: entity.lineThickness } : {}), ...(entity.lineType !== undefined ? { lineType: entity.lineType } : {}) };

        for (const child of expandBlockReference(this.document.blocks, entity, this.document)) {
          this.addEntity(child, next);
        }

        break;
      }
      case "annotation": {
        const next: Inherited = { ...(color !== undefined ? { color } : {}), thickness, lineType };

        for (const child of annotationPrimitives(entity, this.document)) {
          this.addEntity(child, next);
        }

        break;
      }
      case "dimension": {
        const next: Inherited = { ...(color !== undefined ? { color } : {}), thickness, lineType };

        for (const child of dimensionPrimitives(entity, this.document)) {
          this.addEntity(child, next);
        }

        break;
      }
      case "image":
        this.drawImage(entity, color, thickness, lineType);
        break;
      case "hatch": {
        if (entity.fill === "solid") {
          const loops = hatchFillLoopIndexes(entity).flatMap((index) => polygonOps(flattenHatchLoop(entity.loops[index]!, Math.PI / 90), true));
          this.fillShape(loops, color);
        } else {
          const segments = hatchPatternFill(entity).segments;
          const ops: PathOp[] = [];

          for (const segment of segments) {
            ops.push(["M", segment.start.x, segment.start.y], ["L", segment.end.x, segment.end.y]);
          }

          this.strokeShape(ops, color, thickness, lineType, false);
        }

        break;
      }
      default:
        // As janelas de layout são desenhadas por `createPlotPdf` (conteúdo recortado e moldura), não aqui.
        this.counters.skipped += 1;
    }
  }

  /**
   * Emite os comandos enfileirados: preenchimentos, depois linhas e por fim textos (a ordem do documento se mantém).
   * É assíncrono porque o texto fora do WinAnsi pode esperar a fonte embutida ou a imagem de um trecho.
   */
  async flush(): Promise<void> {
    const ordered = this.commands
      .map((command, index) => ({ command, index }))
      .sort((left, right) => left.command.priority - right.command.priority || left.index - right.index);

    this.commands.length = 0;

    for (const { command } of ordered) {
      const pending = command.run();

      if (pending !== undefined) {
        await pending;
      }
    }
  }
}
