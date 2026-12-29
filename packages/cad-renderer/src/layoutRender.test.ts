import { AddLayoutCommand, CommandHistory, createEmptyDocument, createImageEntity, createLayout, withViewportOutline, type CadDocument, type ViewportEntity } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import { LayoutRenderJob, viewportContentViewport, viewportFromContentViewport, viewportTwistPivot } from "./layoutRender";
import { worldToScreen } from "./viewport";

// Canvas simulado: guarda os retângulos de recorte, os traços (com o recorte ativo) e as pilhas de estado.
function createContext() {
  const clips: number[][] = [];
  const strokes: Array<{ start: number[]; clip: number[] | null }> = [];
  const fills: number[][] = [];
  const stack: Array<number[] | null> = [];
  let activeClip: number[] | null = null;
  let path: number[][] = [];
  const rotations: number[] = [];
  let firstPoint: number[] = [];
  let depth = 0;
  const state: Record<string, unknown> = {};
  const target: Record<string | symbol, unknown> = { canvas: { width: 1000, height: 800 } };
  const context = new Proxy(target, {
    get(obj, key) {
      if (key in obj) return obj[key];
      if (typeof key === "string" && key in state) return state[key];
      if (key === "save") return () => { depth += 1; stack.push(activeClip); };
      if (key === "restore") return () => { depth -= 1; activeClip = stack.pop() ?? null; };
      if (key === "beginPath") return () => { path = []; };
      if (key === "rect") return (x: number, y: number, w: number, h: number) => { path.push([x, y], [x + w, y + h]); };
      if (key === "lineTo") return (x: number, y: number) => { path.push([x, y]); };
      if (key === "rotate") return (angle: number) => { rotations.push(angle); };
      if (key === "clip") return () => {
        const xs = path.map((point) => point[0]!);
        const ys = path.map((point) => point[1]!);
        activeClip = [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
        clips.push(activeClip);
      };
      if (key === "fillRect") return (...args: number[]) => { fills.push(args); };
      if (key === "moveTo") return (x: number, y: number) => { firstPoint = [x, y]; path.push([x, y]); };
      if (key === "stroke") return () => { strokes.push({ start: firstPoint, clip: activeClip }); };
      if (key === "measureText") return () => ({ width: 10 });
      return () => undefined;
    },
    set(_o, key, value) { state[String(key)] = value; return true; }
  }) as unknown as CanvasRenderingContext2D;
  return { context, clips, strokes, fills, rotations, depth: () => depth };
}

function setup(): { document: CadDocument; vp: ViewportEntity } {
  const model: CadDocument = { ...createEmptyDocument("m"), entities: [{ id: "a", type: "line", layerId: "layer_0", start: { x: 4000, y: 2000 }, end: { x: 5000, y: 2000 } }] };
  const created = createLayout(model, { id: "lay", name: "L", format: "A4", orientation: "landscape", sheet: false, viewport: { id: "vp", ratio: 1 / 100, center: { x: 4000, y: 2000 } } });
  const history = new CommandHistory(model);
  history.execute(new AddLayoutCommand({ ...created.layout, entities: [...created.layout.entities, { id: "nota", type: "line", layerId: "layer_0", start: { x: 0, y: 0 }, end: { x: 0, y: 0 } }] }, created.document));
  return { document: history.currentDocument, vp: created.layout.entities.find((entity) => entity.type === "viewport") as ViewportEntity };
}

describe("desenho de layout", () => {
  it("o modelo aparece na janela na escala e no enquadramento dela", () => {
    const { vp } = setup();
    const paper = { origin: { x: -10, y: -20 }, scale: 3 };
    const content = viewportContentViewport(vp, "mm", paper);
    // 1:100 em mm: 0,01 mm de papel por mm do modelo; na tela, 0,03 px por mm do modelo.
    expect(content.scale).toBeCloseTo(0.03, 12);
    // O centro da janela no modelo cai no centro da janela no papel.
    const onScreen = worldToScreen({ x: 4000, y: 2000 }, content);
    expect(onScreen.x).toBeCloseTo((vp.x + vp.width / 2 - paper.origin.x) * paper.scale, 9);
    expect(onScreen.y).toBeCloseTo((vp.y + vp.height / 2 - paper.origin.y) * paper.scale, 9);
    // Em metros a mesma janela tem 1000 vezes mais escala por unidade.
    expect(viewportContentViewport(vp, "m", paper).scale).toBeCloseTo(30, 9);
  });

  it("o enquadramento desejado do modelo volta como escala e centro da janela (ida e volta)", () => {
    const { vp } = setup();
    const paper = { origin: { x: -10, y: -20 }, scale: 3 };
    const content = viewportContentViewport(vp, "mm", paper);
    const same = viewportFromContentViewport(vp, "mm", paper, content);

    expect(same?.scale).toBeCloseTo(vp.scale, 12);
    expect(same?.center.x).toBeCloseTo(vp.center.x, 6);
    expect(same?.center.y).toBeCloseTo(vp.center.y, 6);

    // Dar zoom de 2× em volta de um ponto da tela: o ponto do modelo sob ele continua sob ele na janela atualizada.
    const pivot = { x: 150, y: 120 };
    const before = { x: content.origin.x + pivot.x / content.scale, y: content.origin.y + pivot.y / content.scale };
    const zoomed = { scale: content.scale * 2, origin: { x: before.x - pivot.x / (content.scale * 2), y: before.y - pivot.y / (content.scale * 2) } };
    const next = viewportFromContentViewport(vp, "mm", paper, zoomed)!;
    const moved = { ...vp, ...next };
    const again = viewportContentViewport(moved, "mm", paper);

    expect(next.scale).toBeCloseTo(vp.scale * 2, 12);
    expect(again.scale).toBeCloseTo(zoomed.scale, 12);
    expect(again.origin.x).toBeCloseTo(zoomed.origin.x, 6);
    expect(again.origin.y).toBeCloseTo(zoomed.origin.y, 6);
  });

  it("limita a escala da janela e recusa enquadramentos inválidos", () => {
    const { vp } = setup();
    const paper = { origin: { x: 0, y: 0 }, scale: 1 };

    expect(viewportFromContentViewport(vp, "mm", paper, { origin: { x: 0, y: 0 }, scale: 1e9 })?.scale).toBe(1000);
    expect(viewportFromContentViewport(vp, "mm", paper, { origin: { x: 0, y: 0 }, scale: 1e-12 })?.scale).toBe(1e-6);
    expect(viewportFromContentViewport(vp, "mm", paper, { origin: { x: 0, y: 0 }, scale: Number.NaN })).toBeNull();
    expect(viewportFromContentViewport(vp, "mm", { origin: { x: 0, y: 0 }, scale: 0 }, { origin: { x: 0, y: 0 }, scale: 1 })).toBeNull();
  });

  it("as imagens do modelo (dentro da janela) e as do papel pedem a bitmap pela fonte do layout", () => {
    const { document } = setup();
    const definition = { id: "img_1", name: "foto.png", hash: "ab".repeat(32), format: "png" as const };
    const modelImage = createImageEntity({ id: "im1", layerId: "layer_0", imageId: "img_1", widthPixels: 10, heightPixels: 10, insertion: { x: 4000, y: 2100 }, width: 500 });
    const paperImage = createImageEntity({ id: "im2", layerId: "layer_0", imageId: "img_1", widthPixels: 10, heightPixels: 10, insertion: { x: 20, y: 60 }, width: 30 });
    const layout = document.layouts![0]!;
    const withImages: CadDocument = { ...document, images: [definition], entities: [...document.entities, modelImage], layouts: [{ ...layout, entities: [...layout.entities, paperImage] }] };
    const { context } = createContext();
    const requested: string[] = [];
    const job = new LayoutRenderJob(context, withImages, withImages.layouts![0]!, { origin: { x: 0, y: 0 }, scale: 2 }, undefined, {
      screenSize: { width: 1000, height: 800 },
      imageSource: (asked) => { requested.push(asked.id); return null; }
    });

    expect(job.step()).toBe(true);
    // Uma vez pela imagem do papel e uma pela do modelo dentro da janela.
    expect(requested).toEqual(["img_1", "img_1"]);
  });

  it("desenha papel, entidades e a janela recortada, e restaura o estado do canvas", () => {
    const { document } = setup();
    const layout = document.layouts![0]!;
    const { context, clips, strokes, fills, depth } = createContext();
    const job = new LayoutRenderJob(context, document, layout, { origin: { x: 0, y: 0 }, scale: 2 }, undefined, { screenSize: { width: 1000, height: 800 } });

    expect(job.step()).toBe(true);
    expect(job.done).toBe(true);
    expect(depth()).toBe(0);
    // Sombra + papel.
    expect(fills.length).toBeGreaterThanOrEqual(2);
    expect(fills.some((rect) => rect[2] === 297 * 2 && rect[3] === 210 * 2)).toBe(true);
    // O recorte é o retângulo da janela em pixels (x=10 mm → 20 px).
    expect(clips.some((rect) => rect[0] === 20 && rect[1] === 20)).toBe(true);
    // O traço do modelo sai dentro do recorte da janela.
    const inViewport = strokes.filter((stroke) => stroke.clip !== null && stroke.clip[0] === 20);
    expect(inViewport.length).toBeGreaterThan(0);
  });

  it("a janela poligonal recorta pelo contorno e a vista girada roda em volta da âncora", () => {
    const { document, vp } = setup();
    const polygon = withViewportOutline({ ...vp, twist: Math.PI / 2 }, [{ x: 10, y: 10 }, { x: 110, y: 10 }, { x: 60, y: 90 }]);
    const layout = { ...document.layouts![0]!, entities: document.layouts![0]!.entities.map((entity) => (entity.id === "vp" ? polygon : entity)) };
    const { context, clips, rotations, strokes, depth } = createContext();
    const job = new LayoutRenderJob(context, document, layout, { origin: { x: 0, y: 0 }, scale: 2 }, undefined, { screenSize: { width: 1000, height: 800 } });

    expect(job.step()).toBe(true);
    expect(depth()).toBe(0);
    // Caixa do triângulo em pixels (10 mm → 20 px; 100 mm de largura → 200 px).
    expect(clips.some((rect) => rect[0] === 20 && rect[1] === 20 && rect[2] === 200 && rect[3] === 160)).toBe(true);
    expect(rotations).toEqual([Math.PI / 2]);
    expect(strokes.length).toBeGreaterThan(0);
  });

  it("o viewport do conteúdo usa a âncora e o ponto do modelo no centro cai nela", () => {
    const { vp } = setup();
    const anchored = { ...vp, anchor: { x: 50, y: 40 } };
    const paper = { origin: { x: 0, y: 0 }, scale: 2 };
    const onScreen = worldToScreen(anchored.center, viewportContentViewport(anchored, "mm", paper));

    expect(onScreen).toEqual({ x: 100, y: 80 });
    expect(viewportTwistPivot(anchored, paper)).toEqual({ x: 100, y: 80 });
  });

  it("cancelar interrompe e deixa o estado equilibrado", () => {
    const { document } = setup();
    const { context, depth } = createContext();
    const job = new LayoutRenderJob(context, document, document.layouts![0]!, { origin: { x: 0, y: 0 }, scale: 1 });
    job.step(0);
    job.cancel();
    expect(job.step()).toBe(true);
    expect(depth()).toBe(0);
  });

  it("janela em camada oculta não desenha o modelo", () => {
    const { document } = setup();
    const hidden: CadDocument = { ...document, layers: document.layers.map((layer) => (layer.id === "layer_viewports" ? { ...layer, visible: false } : layer)) };
    const { context, strokes } = createContext();
    new LayoutRenderJob(context, hidden, hidden.layouts![0]!, { origin: { x: 0, y: 0 }, scale: 2 }, undefined, { screenSize: { width: 1000, height: 800 } }).step();
    expect(strokes.filter((stroke) => stroke.clip !== null && stroke.clip[0] === 20)).toHaveLength(0);
  });
});
