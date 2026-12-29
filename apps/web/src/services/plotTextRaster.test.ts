import { describe, expect, it } from "vitest";
import { createTextRasterizer, rasterFontFamily, type RasterContext } from "./plotTextRaster";

type Call = { width: number; height: number; context: FakeContext };

type Extras = Readonly<{ fontBoundingBoxAscent?: number; fontBoundingBoxDescent?: number; actualBoundingBoxLeft?: number; actualBoundingBoxRight?: number }>;

// Canvas falso: mede cada caractere com 0,6 em e "desenha" preenchendo o alfa de um retângulo.
class FakeContext implements RasterContext {
  font = "";
  fillStyle: string | CanvasGradient | CanvasPattern = "";
  textBaseline: CanvasTextBaseline = "alphabetic";
  textAlign: CanvasTextAlign = "left";
  transform: number[] = [1, 0, 0, 1, 0, 0];
  drawn: Array<{ text: string; x: number; y: number }> = [];

  constructor(readonly width: number, readonly height: number, private readonly ink: boolean, private readonly extras: Extras = {}) {}

  measureText(text: string): { width: number } & Extras {
    const px = Number(/(\d+(?:\.\d+)?)px/.exec(this.font)![1]);
    return { width: [...text].length * px * 0.6, ...this.extras };
  }

  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.transform = [a, b, c, d, e, f];
  }

  fillText(text: string, x: number, y: number): void {
    this.drawn.push({ text, x, y });
  }

  getImageData(_x: number, _y: number, width: number, height: number) {
    const data = new Uint8ClampedArray(width * height * 4);

    if (this.ink) {
      for (let index = 0; index < width * height; index += 1) data[index * 4 + 3] = index % 2 === 0 ? 255 : 128;
    }

    return { data };
  }
}

function factory(options: { ink?: boolean; extras?: Extras; fail?: boolean } = {}) {
  const calls: Call[] = [];
  const create = (width: number, height: number): RasterContext | null => {
    if (options.fail === true) return null;
    const context = new FakeContext(width, height, options.ink ?? true, options.extras);
    calls.push({ width, height, context });
    return context;
  };

  return { calls, create };
}

describe("texto em imagem para o PDF", () => {
  it("desenha o texto na fonte do CAD com as genéricas no fim e devolve só o canal alfa", async () => {
    const { calls, create } = factory();
    const raster = (await createTextRasterizer(create)({ text: "你好", bold: true, italic: true, fontFamily: "Arial", pxPerEm: 100 }))!;
    const drawing = calls[calls.length - 1]!.context;

    expect(drawing.font).toBe("italic bold 100px Arial, sans-serif");
    expect(drawing.fillStyle).toBe("#000");
    expect(raster.alpha).toBeInstanceOf(Uint8Array);
    expect(raster.alpha.length).toBe(raster.width * raster.height);
    expect(raster.alpha[0]).toBe(255);
    expect(raster.alpha[1]).toBe(128);
  });

  it("as medidas em em: avanço do texto, folga nas bordas e linha de base dentro da caixa", async () => {
    const { create } = factory({ extras: { fontBoundingBoxAscent: 90, fontBoundingBoxDescent: 25 } });
    const raster = (await createTextRasterizer(create)({ text: "ab", bold: false, italic: false, pxPerEm: 100 }))!;

    expect(raster.advanceEm).toBeCloseTo(1.2, 6);
    expect(raster.leftEm).toBeLessThan(0);
    expect(raster.widthEm).toBeGreaterThan(raster.advanceEm!);
    // Ascendente e descendente da fonte (0,90 e 0,25 em) mais a folga vertical (0,15 em de cada lado).
    expect(raster.ascentEm).toBeCloseTo(1.05, 6);
    expect(raster.descentEm).toBeCloseTo(0.4, 6);
    expect(raster.width / 100).toBeCloseTo(raster.widthEm, 1);
    expect(raster.height / 100).toBeCloseTo(raster.ascentEm + raster.descentEm, 1);
  });

  it("tabulação vira quatro espaços e o texto sai na posição (folga, linha de base)", async () => {
    const { calls, create } = factory();
    await createTextRasterizer(create)({ text: "a\tb", bold: false, italic: false, pxPerEm: 50 });
    const drawing = calls[calls.length - 1]!.context;

    expect(drawing.drawn).toHaveLength(1);
    expect(drawing.drawn[0]!.text).toBe("a    b");
    expect(drawing.drawn[0]!.x).toBeGreaterThanOrEqual(8);
    expect(drawing.drawn[0]!.y).toBeGreaterThan(30);
  });

  it("texto muito comprido é desenhado em escala menor, sem passar do limite do canvas, e as medidas em em não mudam", async () => {
    const { calls, create } = factory();
    const text = "漢".repeat(1000);
    const raster = (await createTextRasterizer(create)({ text, bold: false, italic: false, pxPerEm: 400 }))!;
    const drawing = calls[calls.length - 1]!.context;

    expect(raster.width).toBeLessThanOrEqual(12_000);
    expect(raster.width * raster.height).toBeLessThanOrEqual(16_000_000);
    expect(drawing.transform[0]).toBeLessThan(1);
    // 1000 caracteres de 0,6 em.
    expect(raster.advanceEm).toBeCloseTo(600, 3);
  });

  it("sem nada desenhado (a escrita não tem fonte) ou sem canvas devolve null", async () => {
    expect(await createTextRasterizer(factory({ ink: false }).create)({ text: "你", bold: false, italic: false, pxPerEm: 40 })).toBeNull();
    expect(await createTextRasterizer(factory({ fail: true }).create)({ text: "你", bold: false, italic: false, pxPerEm: 40 })).toBeNull();
  });

  it("texto vazio ou só de caracteres sem largura devolve null", async () => {
    expect(await createTextRasterizer(factory().create)({ text: "", bold: false, italic: false, pxPerEm: 40 })).toBeNull();
  });

  it("a família do CAD não injeta nada no atributo de fonte", () => {
    expect(rasterFontFamily(undefined)).toBe("sans-serif");
    expect(rasterFontFamily("Times New Roman")).toBe("Times New Roman, sans-serif");
    expect(rasterFontFamily('Arial"; color: red; {')).toBe("Arial color red, sans-serif");
  });
});
