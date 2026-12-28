import { InsertImageCommand, createEmptyDocument, createImageEntity, type CadDocument, type CadImageDefinition, type ImageEntity } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import { renderDocument2D } from "./renderJob";
import { DEFAULT_RENDER_STYLE } from "./types";

type Call = Readonly<{ name: string; args: ReadonlyArray<unknown> }>;

// Canvas simulado que guarda a ordem das chamadas (com os argumentos) para conferir a matriz, o recorte e a ordem.
function recordingContext() {
  const calls: Call[] = [];
  const state: Record<string, unknown> = { strokeStyle: "#000", fillStyle: "#000", lineWidth: 1, globalAlpha: 1 };
  const target: Record<string | symbol, unknown> = { canvas: { width: 800, height: 600 } };
  const context = new Proxy(target, {
    get(obj, key) {
      if (key in obj) return obj[key];
      if (typeof key === "string" && key in state) return state[key];
      if (key === "measureText") return (text: string) => ({ width: text.length * 6 });
      return (...args: unknown[]) => { calls.push({ name: String(key), args }); };
    },
    set(_obj, key, value) {
      state[String(key)] = value;
      calls.push({ name: `set:${String(key)}`, args: [value] });
      return true;
    }
  }) as unknown as CanvasRenderingContext2D;

  return { context, calls };
}

const definition: CadImageDefinition = { id: "img_1", name: "planta.png", hash: "ab".repeat(32), format: "png" };
const image = (extra: Partial<ImageEntity> = {}): ImageEntity => ({
  ...createImageEntity({ id: "e1", layerId: "layer_0", imageId: "img_1", widthPixels: 200, heightPixels: 100, insertion: { x: 20, y: 150 }, width: 400 }),
  ...extra
});
const documentWith = (entity: ImageEntity, definitions: CadImageDefinition[] = [definition]): CadDocument => ({ ...createEmptyDocument("doc"), images: definitions, entities: [entity] });
const bitmap = { width: 200, height: 100 } as unknown as CanvasImageSource;
const viewport = { origin: { x: 0, y: 0 }, scale: 1 };

describe("desenho de imagens", () => {
  it("a bitmap é esticada no quadro pela matriz u, v e origem", () => {
    const { context, calls } = recordingContext();
    renderDocument2D(context, documentWith(image()), viewport, DEFAULT_RENDER_STYLE, { imageSource: () => bitmap });
    const transform = calls.find((call) => call.name === "transform")!;
    const draw = calls.find((call) => call.name === "drawImage")!;

    // Pixel de 2 unidades; canto superior esquerdo em (20, 150 − 200 = −50).
    expect(transform.args.map((value) => Math.round(value as number))).toEqual([2, 0, 0, 2, 20, -50]);
    expect(draw.args).toEqual([bitmap, 0, 0, 200, 100]);
  });

  it("recorte vira clip antes do desenho; fade vira transparência", () => {
    const { context, calls } = recordingContext();
    renderDocument2D(context, documentWith(image({ clip: [{ x: 20, y: 10 }, { x: 180, y: 10 }, { x: 100, y: 90 }], fade: 50 })), viewport, DEFAULT_RENDER_STYLE, { imageSource: () => bitmap });
    const names = calls.map((call) => call.name);

    expect(names.indexOf("clip")).toBeGreaterThan(-1);
    expect(names.indexOf("clip")).toBeLessThan(names.indexOf("drawImage"));
    expect(calls.find((call) => call.name === "set:globalAlpha")?.args[0]).toBeCloseTo(0.5, 6);
  });

  it("os ajustes de brilho e contraste são pedidos à fonte como fatores", () => {
    const { context } = recordingContext();
    const asked: Array<{ brightness: number; contrast: number }> = [];
    renderDocument2D(context, documentWith(image({ brightness: 75, contrast: 25 })), viewport, DEFAULT_RENDER_STYLE, { imageSource: (_definition, adjustments) => { asked.push(adjustments); return bitmap; } });

    expect(asked).toEqual([{ brightness: 1.5, contrast: 0.5 }]);
  });

  it("imagens ficam por baixo das linhas", () => {
    const { context, calls } = recordingContext();
    const base = documentWith(image());
    const withLine: CadDocument = { ...base, entities: [{ id: "l1", type: "line", layerId: "layer_0", start: { x: 0, y: 0 }, end: { x: 100, y: 100 } }, ...base.entities] };
    renderDocument2D(context, withLine, viewport, DEFAULT_RENDER_STYLE, { imageSource: () => bitmap });
    const names = calls.map((call) => call.name);

    expect(names.indexOf("drawImage")).toBeLessThan(names.lastIndexOf("lineTo"));
  });

  it("sem a bitmap: moldura com as diagonais e o nome do arquivo faltando", () => {
    const { context, calls } = recordingContext();
    renderDocument2D(context, documentWith(image()), viewport, DEFAULT_RENDER_STYLE, { imageSource: () => null });
    const text = calls.find((call) => call.name === "fillText");

    expect(calls.some((call) => call.name === "drawImage")).toBe(false);
    expect(calls.filter((call) => call.name === "lineTo")).toHaveLength(3 + 2);
    expect(String(text?.args[0])).toContain("planta.png");
  });

  it("em modo de destaque (seleção) só a moldura é traçada", () => {
    const { context, calls } = recordingContext();
    renderDocument2D(context, documentWith(image()), viewport, { ...DEFAULT_RENDER_STYLE, overrideStroke: true, strokeColor: "#38bdf8" }, { imageSource: () => bitmap });

    expect(calls.some((call) => call.name === "drawImage")).toBe(false);
    expect(calls.some((call) => call.name === "stroke")).toBe(true);
  });

  it("moldura oculta com a bitmap presente não traça o contorno", () => {
    const { context, calls } = recordingContext();
    renderDocument2D(context, documentWith(image({ showFrame: false })), viewport, DEFAULT_RENDER_STYLE, { imageSource: () => bitmap });

    expect(calls.some((call) => call.name === "drawImage")).toBe(true);
    expect(calls.some((call) => call.name === "stroke")).toBe(false);
  });

  it("imagem em camada oculta não é desenhada", () => {
    const { context, calls } = recordingContext();
    const hidden = documentWith(image());
    renderDocument2D(context, { ...hidden, layers: hidden.layers.map((layer) => ({ ...layer, visible: false })) }, viewport, DEFAULT_RENDER_STYLE, { imageSource: () => bitmap });

    expect(calls.some((call) => call.name === "drawImage")).toBe(false);
    void InsertImageCommand;
  });
});
