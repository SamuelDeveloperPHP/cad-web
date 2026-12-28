import { addSheetToDocument, createEmptyDocument, createLayout, viewportAnchor, viewportOutline, withViewportOutline, type CadDocument, type CadEntity, type ViewportEntity } from "@cad-web/cad-core";
import { unzlibSync } from "fflate";
import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { encodeWinAnsi, pdfFontName, pdfTextWidthEm } from "./pdfFonts";
import { PdfDocument, pdfNumber } from "./pdfWriter";
import { createPlotPdf } from "./plot";
import { planPlot } from "./plotPages";
import { PLOT_STYLE_PRESETS, normalizePlotStyle, resolvePlotColor, resolvePlotWidthMm } from "./plotStyle";

const decoder = new TextDecoder("latin1");

// Lê o PDF gerado: conferência da tabela de referências e dos fluxos de conteúdo de cada página.
function inspectPdf(bytes: Uint8Array): { header: string; pages: number; mediaBoxes: number[][]; contents: string[]; text: string } {
  const text = decoder.decode(bytes);
  const startxref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)![1]);
  expect(text.slice(startxref, startxref + 4)).toBe("xref");
  const [, count] = /xref\n0 (\d+)\n/.exec(text.slice(startxref))!.map(Number) as [number, number];
  const entries = text.slice(startxref).split("\n").slice(2, 2 + count);

  // Cada entrada aponta para "N 0 obj".
  entries.slice(1).forEach((entry, index) => {
    const offset = Number(entry.slice(0, 10));
    expect(text.slice(offset, offset + `${index + 1} 0 obj`.length)).toBe(`${index + 1} 0 obj`);
  });

  const contents: string[] = [];
  const streamPattern = /<< \/Length (\d+) \/Filter \/FlateDecode >>\nstream\n/g;
  let match: RegExpExecArray | null;

  while ((match = streamPattern.exec(text)) !== null) {
    const begin = match.index + match[0].length;
    contents.push(decoder.decode(unzlibSync(bytes.slice(begin, begin + Number(match[1])))));
  }

  const mediaBoxes = [...text.matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)].map((box) => [Number(box[1]), Number(box[2])]);
  return { header: text.slice(0, 8), pages: mediaBoxes.length, mediaBoxes, contents, text };
}

const MM = 72 / 25.4;

function sampleDocument(): CadDocument {
  const base = createEmptyDocument("plot");
  const entities: CadEntity[] = [
    { id: "l1", type: "line", layerId: "layer_0", start: { x: 0, y: 0 }, end: { x: 100, y: 0 }, color: "#ff0000", lineThickness: 2 },
    { id: "c1", type: "circle", layerId: "layer_0", center: { x: 50, y: 50 }, radius: 20, lineType: "dashed" },
    { id: "a1", type: "arc", layerId: "layer_0", center: { x: 0, y: 0 }, radius: 30, startAngle: 0, endAngle: Math.PI / 2, clockwise: true },
    { id: "e1", type: "ellipse", layerId: "layer_0", center: { x: 80, y: 30 }, radiusX: 15, radiusY: 8, rotation: 0.3 },
    { id: "r1", type: "rectangle", layerId: "layer_0", x: 10, y: 10, width: 30, height: 20, lineType: "center" },
    { id: "p1", type: "polyline", layerId: "layer_0", points: [{ x: 0, y: 80 }, { x: 40, y: 90 }, { x: 70, y: 80 }], closed: true },
    { id: "s1", type: "spline", layerId: "layer_0", closed: false, controlPoints: [{ x: 0, y: 100 }, { x: 10, y: 110 }, { x: 30, y: 110 }, { x: 40, y: 100 }] },
    { id: "t1", type: "text", layerId: "layer_0", position: { x: 5, y: 120 }, content: "Pilar P1 — ação ½", height: 5 }
  ];
  return { ...base, entities };
}

describe("fontes e texto do PDF", () => {
  it("escolhe a fonte pela família e codifica em WinAnsi", () => {
    expect(pdfFontName("Arial, sans-serif", false, false)).toBe("Helvetica");
    expect(pdfFontName("Times New Roman", true, true)).toBe("Times-BoldItalic");
    expect(pdfFontName("Courier New", false, true)).toBe("Courier-Oblique");
    expect(pdfFontName("Georgia, serif", true, false)).toBe("Times-Bold");

    const { bytes, missing } = encodeWinAnsi("ação — € 漢");
    expect([...bytes]).toEqual([0x61, 0xe7, 0xe3, 0x6f, 0x20, 0x97, 0x20, 0x80, 0x20, 0x3f]);
    expect(missing).toBe(1);
  });

  it("mede o texto com as larguras da Helvetica", () => {
    expect(pdfTextWidthEm("Hello", "Helvetica")).toBeCloseTo((722 + 556 + 222 + 222 + 556) / 1000, 5);
    expect(pdfTextWidthEm("abc", "Courier")).toBeCloseTo(1.8, 5);
    expect(pdfTextWidthEm("ã", "Helvetica")).toBeCloseTo(0.556, 5);
  });
});

describe("escritor de PDF", () => {
  it("formata números sem notação científica", () => {
    expect(pdfNumber(1e-9)).toBe("0");
    expect(pdfNumber(-0.0004)).toBe("0");
    expect(pdfNumber(12.3456789)).toBe("12.346");
    expect(pdfNumber(5)).toBe("5");
    expect(pdfNumber(Number.NaN)).toBe("0");
  });

  it("gera um arquivo válido com páginas de tamanhos diferentes e metadados", () => {
    const pdf = new PdfDocument({ title: "Planta é útil (1)", creationDate: new Date(Date.UTC(2026, 0, 2, 3, 4, 5)) });
    pdf.addPage(297, 210).moveTo(0, 0);
    pdf.addPage(210, 297);
    const info = inspectPdf(pdf.build());

    expect(info.header).toBe("%PDF-1.5");
    expect(info.pages).toBe(2);
    expect(info.mediaBoxes[0]![0]).toBeCloseTo(297 * MM, 2);
    expect(info.mediaBoxes[1]![1]).toBeCloseTo(297 * MM, 2);
    expect(info.text).toContain("/CreationDate (D:20260102030405Z)");
    expect(info.text).toContain("/Title <FEFF");
  });
});

describe("estilo de plotagem", () => {
  const [color, gray, mono, abnt] = PLOT_STYLE_PRESETS as [(typeof PLOT_STYLE_PRESETS)[number], ...(typeof PLOT_STYLE_PRESETS)[number][]];

  it("branco sai preto e o modo escolhe cor, cinza ou preto", () => {
    expect(resolvePlotColor(color, "#ffffff")).toEqual([0, 0, 0]);
    expect(resolvePlotColor(color, "#ff0000")).toEqual([1, 0, 0]);
    expect(resolvePlotColor(gray, "#ff0000")[0]).toBeCloseTo(0.299, 3);
    expect(resolvePlotColor(mono, "#ff0000")).toEqual([0, 0, 0]);
    expect(resolvePlotColor(color, "#f00")).toEqual([1, 0, 0]);
  });

  it("pena define a espessura e a cor de saída; sem pena vale a espessura do objeto", () => {
    expect(resolvePlotWidthMm(color, "#ff0000", 2)).toBe(0.5);
    expect(resolvePlotWidthMm(abnt!, "#ff0000", 8)).toBe(0.18);
    expect(resolvePlotWidthMm(abnt!, "#123456", 8)).toBe(0.25);
    expect(resolvePlotWidthMm({ ...color!, minWidthMm: 0.3 }, "#00ff00", 1)).toBe(0.3);

    const custom = normalizePlotStyle({ ...color, pens: [{ color: "#0F0", widthMm: 0.7, outputColor: "#112233" }] });
    expect(resolvePlotWidthMm(custom, "#00ff00", 1)).toBe(0.7);
    expect(resolvePlotColor(custom, "#00ff00")[2]).toBeCloseTo(0x33 / 255, 5);
  });

  it("normaliza estilos inválidos", () => {
    const style = normalizePlotStyle({ mode: "x", pens: [{ color: "azul" }, { color: "#00f", widthMm: -1 }, { color: "#0000ff" }], defaultWidthMm: 99 });
    expect(style.mode).toBe("monochrome");
    expect(style.pens).toEqual([{ color: "#0000ff" }]);
    expect(style.defaultWidthMm).toBe(5);
  });
});

describe("planejamento das páginas", () => {
  it("encaixa a extensão no papel, centralizada e com a margem", () => {
    const plan = planPlot(sampleDocument(), { kind: "extents" }, { paper: { format: "A3", orientation: "auto" }, scale: { kind: "fit" }, marginMm: 10, center: true, tile: true });
    const page = plan.pages[0]!;

    expect(plan.pages).toHaveLength(1);
    // A extensão é mais alta que larga: o papel automático fica em retrato.
    expect(page.widthMm).toBe(297);
    expect(page.heightMm).toBe(420);
    expect(page.scale).toBeGreaterThan(0);
    const windowWidth = (page.window.maxX - page.window.minX) * page.scale;
    const windowHeight = (page.window.maxY - page.window.minY) * page.scale;
    expect(windowWidth).toBeLessThanOrEqual(277 + 1e-6);
    expect(windowHeight).toBeLessThanOrEqual(400 + 1e-6);
    expect(page.offsetX + windowWidth / 2).toBeCloseTo(148.5, 4);
    expect(page.offsetY + windowHeight / 2).toBeCloseTo(210, 4);
  });

  it("em escala fixa divide em páginas quando não cabe", () => {
    const document: CadDocument = { ...createEmptyDocument("t"), entities: [{ id: "l", type: "line", layerId: "layer_0", start: { x: 0, y: 0 }, end: { x: 1000, y: 500 } }] };
    const plan = planPlot(document, { kind: "extents" }, { paper: { format: "A4", orientation: "landscape" }, scale: { kind: "ratio", denominator: 2 }, marginMm: 10, center: true, tile: true });

    // 1000 × 500 mm a 1:2 = 500 × 250 mm; a área impressa do A4 é 277 × 190.
    expect(plan.pages).toHaveLength(4);
    expect(plan.pages[1]!.window.minX).toBeCloseTo(277 / 0.5, 4);
    expect(plan.pages[2]!.window.minY).toBeCloseTo(190 / 0.5, 4);
    expect(plan.pages.every((page) => page.scale === 0.5)).toBe(true);

    const noTile = planPlot(document, { kind: "extents" }, { paper: { format: "A4", orientation: "landscape" }, scale: { kind: "ratio", denominator: 2 }, marginMm: 10, center: true, tile: false });
    expect(noTile.pages).toHaveLength(1);
    expect(noTile.warnings[0]).toContain("não cabe");
  });

  it("escala fixa respeita a unidade do desenho (1:100 em metros = 10 mm de papel por metro)", () => {
    const document: CadDocument = { ...createEmptyDocument("m"), units: "m", entities: [{ id: "l", type: "line", layerId: "layer_0", start: { x: 0, y: 0 }, end: { x: 10, y: 5 } }] };
    const plan = planPlot(document, { kind: "extents" }, { paper: { format: "A3", orientation: "landscape" }, scale: { kind: "ratio", denominator: 100 }, marginMm: 10, center: true, tile: true });

    expect(plan.pages).toHaveLength(1);
    expect(plan.pages[0]!.scale).toBeCloseTo(10, 9);
  });

  it("uma página por folha, no tamanho e na escala da folha", () => {
    let document = createEmptyDocument("s");
    document = addSheetToDocument(document, { id: "s1", format: "A1", orientation: "landscape", position: { x: 0, y: 0 }, plotScale: 50, numbering: { drawingPrefix: "ARQ-" }, fields: { TITULO: "Planta" } } as never).document;
    document = addSheetToDocument(document, { id: "s2", format: "A3", orientation: "portrait", position: { x: 60000, y: 0 }, plotScale: 100, numbering: { drawingPrefix: "ARQ-" } } as never).document;

    const plan = planPlot(document, { kind: "sheets" });

    expect(plan.pages).toHaveLength(2);
    expect(plan.pages[0]).toMatchObject({ widthMm: 841, heightMm: 594 });
    expect(plan.pages[1]).toMatchObject({ widthMm: 297, heightMm: 420 });
    // A janela é o papel inteiro da folha na escala de plotagem: 841 mm de papel a 1:50 = 42 050 mm de desenho.
    expect((plan.pages[0]!.window.maxX - plan.pages[0]!.window.minX) * plan.pages[0]!.scale).toBeCloseTo(841, 4);
    expect(plan.pages[0]!.label).toContain("Planta");

    const only = planPlot(document, { kind: "sheets", ids: ["s2"] });
    expect(only.pages).toHaveLength(1);
    expect(only.pages[0]!.sheetId).toBe("s2");
  });

  it("avisa quando não há folhas ou desenho", () => {
    expect(planPlot(createEmptyDocument("v"), { kind: "sheets" }).warnings[0]).toContain("folhas");
    expect(planPlot(createEmptyDocument("v"), { kind: "extents" }).warnings[0]).toContain("nada");
    expect(planPlot(sampleDocument(), { kind: "extents" }, { paper: { format: "A4", orientation: "auto" }, scale: { kind: "ratio", denominator: 0 }, marginMm: 5, center: true, tile: true }).pages).toHaveLength(0);
  });
});

describe("geração do PDF", () => {
  it("desenha todas as entidades com cor, espessura, tracejado e texto", async () => {
    const result = (await createPlotPdf(sampleDocument(), { area: { kind: "extents" }, style: PLOT_STYLE_PRESETS[0]!, creationDate: new Date(0) }))!;
    const info = inspectPdf(result.bytes);
    const content = info.contents[0]!;

    expect(info.pages).toBe(1);
    expect(result.pageCount).toBe(1);
    // Linha vermelha com espessura 2 × 0,25 = 0,5 mm.
    expect(content).toContain("1 0 0 RG");
    expect(content).toContain("0.5 w");
    // Tracejada (círculo) e traço-ponto (retângulo de centro) viram [traço vazio ...] em mm de papel.
    expect(content).toMatch(/\[6 3\] 0 d/);
    expect(content).toMatch(/\[12 1\.5 3 1\.5\] 0 d/);
    expect(content).toContain(" c\n");
    expect(content).toContain("BT /Helvetica 1 Tf");
    // "ação ½ — " em WinAnsi: ç = e7, ã = e3, ½ = bd, — = 97.
    expect(content.toLowerCase()).toContain("e7e36f20bd");
    expect(info.text).toContain("/BaseFont /Helvetica /Encoding /WinAnsiEncoding");
  });

  it("monocromático imprime tudo em preto e a hachura sólida vai por baixo", async () => {
    const document: CadDocument = {
      ...createEmptyDocument("h"),
      entities: [
        { id: "line", type: "line", layerId: "layer_0", start: { x: 0, y: 0 }, end: { x: 50, y: 50 }, color: "#00ff00" },
        { id: "hatch", type: "hatch", layerId: "layer_0", color: "#0000ff", fill: "solid", loops: [{ points: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 50 }] }] } as never
      ]
    };
    const result = (await createPlotPdf(document, { area: { kind: "extents" } }))!;
    const content = inspectPdf(result.bytes).contents[0]!;

    expect(content).not.toContain("0 1 0 RG");
    expect(content).not.toContain("0 0 1 rg");
    expect(content.indexOf("\nf*\n")).toBeGreaterThan(-1);
    expect(content.indexOf("\nf*\n")).toBeLessThan(content.indexOf("\nS\n"));
  });

  it("camadas ocultas não saem e o que está fora da janela é ignorado", async () => {
    const base = sampleDocument();
    const hidden: CadDocument = { ...base, layers: [{ ...base.layers[0]!, visible: false }] };
    const empty = (await createPlotPdf({ ...hidden, entities: [...hidden.entities, ...base.entities] }, { area: { kind: "window", bounds: { minX: 0, minY: 0, maxX: 10, maxY: 10 } } }))!;

    expect(inspectPdf(empty.bytes).contents[0]).not.toContain("\nS\n");
  });

  it("gera uma página por folha com o desenho dentro e cancela quando pedido", async () => {
    let document = createEmptyDocument("f");
    document = addSheetToDocument(document, { id: "s1", format: "A4", orientation: "landscape", position: { x: 0, y: 0 }, plotScale: 1, numbering: false, fields: { TITULO: "Teste ABNT" } } as never).document;
    document = { ...document, entities: [...document.entities, { id: "x", type: "line", layerId: "layer_0", start: { x: 30, y: 30 }, end: { x: 200, y: 150 } }] };

    const result = (await createPlotPdf(document, { area: { kind: "sheets" }, title: "Jogo" }))!;
    const info = inspectPdf(result.bytes);

    expect(info.pages).toBe(1);
    expect(info.mediaBoxes[0]![0]).toBeCloseTo(297 * MM, 2);
    expect(info.contents[0]).toContain("BT /Helvetica");
    expect(info.text).toContain("/Title (Jogo)");
    expect(await createPlotPdf(document, { area: { kind: "sheets" } }, { shouldCancel: () => true })).toBeNull();
    await expect(createPlotPdf(createEmptyDocument("v"), { area: { kind: "sheets" } })).rejects.toThrow("folhas");
  });
});

// Arquivo de amostra para conferência com pdfinfo/pdftoppm (só quando a variável é definida).
describe("amostra", () => {
  it.skipIf(process.env.PLOT_SAMPLE_DIR === undefined)("grava o PDF de amostra", async () => {
    let document = sampleDocument();
    document = addSheetToDocument(document, { id: "folha1", format: "A3", orientation: "landscape", position: { x: 0, y: 200 }, plotScale: 1, numbering: false, fields: { TITULO: "Amostra", EMPRESA: "NexoCAD" } } as never).document;
    const result = (await createPlotPdf(document, { area: { kind: "sheets" }, style: PLOT_STYLE_PRESETS[0]! }))!;
    writeFileSync(`${process.env.PLOT_SAMPLE_DIR}/amostra.pdf`, result.bytes);
    const extents = (await createPlotPdf(document, { area: { kind: "extents" }, style: PLOT_STYLE_PRESETS[0]!, layout: { paper: { format: "A4", orientation: "auto" }, scale: { kind: "fit" }, marginMm: 10, center: true, tile: true } }))!;
    writeFileSync(`${process.env.PLOT_SAMPLE_DIR}/extensao.pdf`, extents.bytes);
    expect(result.pageCount).toBe(1);
  });
});

describe("layouts no PDF", () => {
  // Comprimento de cada segmento "x y m / x y l" do conteúdo, em mm de papel.
  function segmentLengths(content: string): number[] {
    const lengths: number[] = [];
    const pattern = /([\d.-]+) ([\d.-]+) m\n([\d.-]+) ([\d.-]+) l\n/g;
    let match: RegExpExecArray | null;

    while ((match = pattern.exec(content)) !== null) {
      lengths.push(Math.hypot(Number(match[3]) - Number(match[1]), Number(match[4]) - Number(match[2])));
    }

    return lengths;
  }

  function documentWithLayout(viewportPatch: Record<string, unknown> = {}): CadDocument {
    const base = createEmptyDocument("lay");
    const model: CadDocument = {
      ...base,
      layers: [...base.layers, { id: "paredes", name: "PAREDES", color: "#ff0000", visible: true, locked: false, order: 1 }],
      entities: [
        { id: "diag", type: "line", layerId: "layer_0", start: { x: 0, y: 0 }, end: { x: 8000, y: 4000 } },
        { id: "parede", type: "line", layerId: "paredes", start: { x: 0, y: 1000 }, end: { x: 3000, y: 1000 } }
      ]
    };
    const created = createLayout(model, { id: "lay1", name: "Planta", format: "A3", orientation: "landscape", sheet: false, viewport: { id: "vp", ratio: 1 / 100, center: { x: 4000, y: 2000 } } });
    const layout = created.layout;
    return {
      ...created.document,
      layouts: [{ ...layout, entities: [...layout.entities.map((entity) => (entity.id === "vp" ? { ...entity, ...viewportPatch } : entity)), { id: "nota", type: "line", layerId: "layer_0", start: { x: 20, y: 20 }, end: { x: 70, y: 20 } }] }]
    } as CadDocument;
  }

  it("uma página por layout, no papel do layout, com o modelo na escala da janela", async () => {
    const result = (await createPlotPdf(documentWithLayout(), { area: { kind: "layouts" }, style: PLOT_STYLE_PRESETS[0]! }))!;
    const info = inspectPdf(result.bytes);
    const content = info.contents[0]!;

    expect(result.pageCount).toBe(1);
    expect(result.pages[0]!.layoutId).toBe("lay1");
    expect(info.mediaBoxes[0]![0]).toBeCloseTo(420 * MM, 2);
    // 8 m × 4 m a 1:100 = 80 × 40 mm: diagonal de 89,44 mm; a parede tem 30 mm e a nota do papel 50 mm.
    const lengths = segmentLengths(content);
    expect(lengths.some((length) => Math.abs(length - 89.443) < 0.01)).toBe(true);
    expect(lengths.some((length) => Math.abs(length - 30) < 0.01)).toBe(true);
    expect(lengths.some((length) => Math.abs(length - 50) < 0.01)).toBe(true);
    // Papel + janela + moldura: pelo menos duas áreas de recorte (a da página e a da janela).
    expect((content.match(/W n/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(content).toContain(" re\n");
  });

  it("a camada congelada na janela não aparece, o resto sim", async () => {
    const result = (await createPlotPdf(documentWithLayout({ frozenLayerIds: ["paredes"] }), { area: { kind: "layouts" } }))!;
    const lengths = segmentLengths(inspectPdf(result.bytes).contents[0]!);

    expect(lengths.some((length) => Math.abs(length - 89.443) < 0.01)).toBe(true);
    expect(lengths.some((length) => Math.abs(length - 30) < 0.01)).toBe(false);
  });

  it("janela em camada oculta some inteira e showFrame=false tira só a moldura", async () => {
    const hiddenDocument = documentWithLayout();
    const hidden: CadDocument = { ...hiddenDocument, layers: hiddenDocument.layers.map((layer) => (layer.id === "layer_viewports" ? { ...layer, visible: false } : layer)) };
    const hiddenContent = inspectPdf((await createPlotPdf(hidden, { area: { kind: "layouts" } }))!.bytes).contents[0]!;
    expect(segmentLengths(hiddenContent).some((length) => Math.abs(length - 89.443) < 0.01)).toBe(false);

    const withFrame = inspectPdf((await createPlotPdf(documentWithLayout(), { area: { kind: "layouts" } }))!.bytes).contents[0]!;
    const noFrame = inspectPdf((await createPlotPdf(documentWithLayout({ showFrame: false }), { area: { kind: "layouts" } }))!.bytes).contents[0]!;
    // A moldura é um retângulo fechado (quatro segmentos e "h") desenhado por último; sem ela, há um traçado a menos.
    expect((withFrame.match(/\nS\n/g) ?? []).length).toBe((noFrame.match(/\nS\n/g) ?? []).length + 1);
  });

  it("janela poligonal recorta pelo contorno (m, l, h, W n) e a vista girada usa a matriz em volta da âncora", async () => {
    const plain = documentWithLayout();
    const vp = plain.layouts![0]!.entities.find((entity) => entity.id === "vp") as ViewportEntity;
    const triangle = withViewportOutline(vp, [{ x: vp.x, y: vp.y }, { x: vp.x + vp.width, y: vp.y }, { x: vp.x + vp.width / 2, y: vp.y + vp.height }]);
    const content = inspectPdf((await createPlotPdf(documentWithLayout(triangle), { area: { kind: "layouts" } }))!.bytes).contents[0]!;

    // O contorno triangular vira um caminho de 3 vértices fechado e usado como recorte.
    expect(/[\d.-]+ [\d.-]+ m\n[\d.-]+ [\d.-]+ l\n[\d.-]+ [\d.-]+ l\nh\nW n\n/.test(content)).toBe(true);
    // Só a matriz de milímetros da página: sem giro, não há outra.
    expect((content.match(/ cm\n/g) ?? []).length).toBe(1);

    const turned = withViewportOutline({ ...vp, twist: Math.PI / 2 }, [...(viewportOutline(vp) as Array<{ x: number; y: number }>)]);
    const twisted = inspectPdf((await createPlotPdf(documentWithLayout(turned), { area: { kind: "layouts" } }))!.bytes).contents[0]!;
    const matrices = [...twisted.matchAll(/([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) ([\d.-]+) cm\n/g)];
    expect(matrices).toHaveLength(2);
    const [a, b, c, d, e, f] = matrices[1]!.slice(1).map(Number) as [number, number, number, number, number, number];
    const anchor = viewportAnchor(vp);
    const apply = (x: number, y: number) => ({ x: a * x + c * y + e, y: b * x + d * y + f });

    // A âncora (centro do modelo) é o ponto fixo da matriz, e o giro de 90° leva (80, 40) de papel para (-40, -80) no PDF.
    const fixed = apply(anchor.x, 297 - anchor.y);
    expect(fixed.x).toBeCloseTo(anchor.x, 6);
    expect(fixed.y).toBeCloseTo(297 - anchor.y, 6);
    const origin = apply(0, 0);
    const moved = apply(80, -40);
    expect(moved.x - origin.x).toBeCloseTo(-40, 6);
    expect(moved.y - origin.y).toBeCloseTo(-80, 6);
  });

  it("escolhe layouts por id e avisa quando não há nenhum", async () => {
    const document = documentWithLayout();
    expect((await createPlotPdf(document, { area: { kind: "layouts", ids: ["lay1"] } }))!.pageCount).toBe(1);
    await expect(createPlotPdf(document, { area: { kind: "layouts", ids: ["nada"] } })).rejects.toThrow("layouts");
  });

  it("escala fixa por unidade: em metros, 1:100 na janela mostra 1 m como 10 mm", async () => {
    const base = documentWithLayout();
    const meters: CadDocument = { ...base, units: "m", entities: base.entities.map((entity) => (entity.type === "line" ? { ...entity, start: { x: entity.start.x / 1000, y: entity.start.y / 1000 }, end: { x: entity.end.x / 1000, y: entity.end.y / 1000 } } : entity)), layouts: base.layouts!.map((layout) => ({ ...layout, entities: layout.entities.map((entity) => (entity.type === "viewport" ? { ...entity, center: { x: 4, y: 2 } } : entity)) })) };
    const lengths = segmentLengths(inspectPdf((await createPlotPdf(meters, { area: { kind: "layouts" } }))!.bytes).contents[0]!);
    expect(lengths.some((length) => Math.abs(length - 89.443) < 0.01)).toBe(true);
  });
});
