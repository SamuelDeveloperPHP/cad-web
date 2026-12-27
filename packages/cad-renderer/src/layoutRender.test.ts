import { AddLayoutCommand, CommandHistory, createEmptyDocument, createLayout, type CadDocument, type ViewportEntity } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import { LayoutRenderJob, viewportContentViewport } from "./layoutRender";
import { worldToScreen } from "./viewport";

// Canvas simulado: guarda os retângulos de recorte, os traços (com o recorte ativo) e as pilhas de estado.
function createContext() {
  const clips: number[][] = [];
  const strokes: Array<{ start: number[]; clip: number[] | null }> = [];
  const fills: number[][] = [];
  const stack: Array<number[] | null> = [];
  let activeClip: number[] | null = null;
  let lastRect: number[] = [];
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
      if (key === "rect") return (...args: number[]) => { lastRect = args; };
      if (key === "clip") return () => { activeClip = lastRect; clips.push(lastRect); };
      if (key === "fillRect") return (...args: number[]) => { fills.push(args); };
      if (key === "moveTo") return (x: number, y: number) => { firstPoint = [x, y]; };
      if (key === "stroke") return () => { strokes.push({ start: firstPoint, clip: activeClip }); };
      if (key === "measureText") return () => ({ width: 10 });
      return () => undefined;
    },
    set(_o, key, value) { state[String(key)] = value; return true; }
  }) as unknown as CanvasRenderingContext2D;
  return { context, clips, strokes, fills, depth: () => depth };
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
