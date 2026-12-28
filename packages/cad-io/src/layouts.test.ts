import { AddLayoutCommand, CommandHistory, createEmptyDocument, createLayout, layoutViewports, viewportModelToPaper, withViewportOutline, type CadDocument, type ViewportEntity } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import { CadIoValidationError, parseCadDocument, serializeCadDocument, createCadJsonChunks, validateCadDocument } from "./json";
import { serializeCadDocumentToDxf } from "./dxfExport";
import { parseDxfDocument, parseDxfDocumentWithReport } from "./dxf";
import { createDxfExport, serializeCadDocumentToDxfModern } from "./dxfExportModern";
import { serializeCadDocumentToSvg, serializeLayoutToSvg } from "./svg";
import { parseSvgDocument } from "./svgImport";

function documentWithLayout(): CadDocument {
  const model: CadDocument = { ...createEmptyDocument("m"), entities: [{ id: "l", type: "line", layerId: "layer_0", start: { x: 0, y: 0 }, end: { x: 8000, y: 4000 } }] };
  const created = createLayout(model, { id: "lay", name: "Planta", format: "A3", orientation: "landscape", sheet: { fields: { TITULO: "Térreo" } }, viewport: { id: "vp", ratio: 1 / 100 } });
  const history = new CommandHistory(model);
  history.execute(new AddLayoutCommand(created.layout, created.document));
  return history.currentDocument;
}

describe("layouts no JSON nativo", () => {
  it("ida e volta exata, com janela, trava e camadas congeladas", () => {
    const document = documentWithLayout();
    const layout = document.layouts![0]!;
    const vp = layoutViewports(layout)[0]!;
    const edited: CadDocument = { ...document, layouts: [{ ...layout, entities: layout.entities.map((entity) => (entity.id === vp.id ? { ...vp, locked: true, frozenLayerIds: ["layer_0"], showFrame: false } : entity)) }] };

    const restored = parseCadDocument(serializeCadDocument(edited));
    expect(restored.layouts).toEqual(edited.layouts);
    expect(layoutViewports(restored.layouts![0]!)[0]).toMatchObject({ locked: true, frozenLayerIds: ["layer_0"], showFrame: false, scale: 1 / 100 });
  });

  it("a gravação em pedaços traz os layouts", () => {
    const text = [...createCadJsonChunks(documentWithLayout())].join("");
    expect(JSON.parse(text).layouts).toHaveLength(1);
    expect(parseCadDocument(text).layouts?.[0]?.name).toBe("Planta");
  });

  it("documento sem layouts não ganha o campo", () => {
    const text = serializeCadDocument(createEmptyDocument("x"));
    expect(text).not.toContain("layouts");
    expect(parseCadDocument(text).layouts).toBeUndefined();
  });

  it("rejeita layout e janela inválidos", () => {
    const document = documentWithLayout();
    const layout = document.layouts![0]!;
    const vp = layoutViewports(layout)[0]!;
    const withViewport = (patch: Record<string, unknown>): CadDocument => ({ ...document, layouts: [{ ...layout, entities: layout.entities.map((entity) => (entity.id === vp.id ? ({ ...vp, ...patch } as typeof vp) : entity)) }] });

    expect(() => validateCadDocument(withViewport({ scale: 0 }))).toThrow(CadIoValidationError);
    expect(() => validateCadDocument(withViewport({ width: -5 }))).toThrow(/width/);
    expect(() => validateCadDocument(withViewport({ center: { x: "a", y: 1 } }))).toThrow(/center/);
    expect(() => validateCadDocument(withViewport({ locked: "sim" }))).toThrow(/locked/);
    expect(() => validateCadDocument(withViewport({ frozenLayerIds: [1] }))).toThrow(/frozenLayerIds/);
    expect(() => validateCadDocument({ ...document, layouts: [layout, layout] })).toThrow(/unique/);
    expect(() => validateCadDocument({ ...document, layouts: [{ ...layout, paper: { widthMm: 0, heightMm: 10 } }] })).toThrow(/paper/);
    expect(() => validateCadDocument({ ...document, layouts: "x" as never })).toThrow(/layouts/);
  });

  it("SVG e DXF do modelo não quebram com layouts", () => {
    const document = documentWithLayout();
    expect(serializeCadDocumentToSvg(document)).toContain("<svg");
    expect(serializeCadDocumentToDxf(document)).toContain("ENTITIES");
  });
});

function withViewportPatch(document: CadDocument, build: (viewport: ViewportEntity) => ViewportEntity): CadDocument {
  const layout = document.layouts![0]!;
  return { ...document, layouts: [{ ...layout, entities: layout.entities.map((entity) => (entity.type === "viewport" ? build(entity) : entity)) }] };
}

describe("janela poligonal e com giro no JSON e no SVG", () => {
  const triangle = (document: CadDocument): CadDocument =>
    withViewportPatch(document, (viewport) => ({ ...withViewportOutline(viewport, [{ x: 20, y: 30 }, { x: 220, y: 30 }, { x: 120, y: 180 }]), twist: Math.PI / 6, locked: true }));

  it("ida e volta exata pelo JSON", () => {
    const edited = triangle(documentWithLayout());
    const restored = parseCadDocument(serializeCadDocument(edited));

    expect(restored.layouts).toEqual(edited.layouts);
    expect(layoutViewports(restored.layouts![0]!)[0]).toMatchObject({ clip: [{ x: 20, y: 30 }, { x: 220, y: 30 }, { x: 120, y: 180 }], twist: Math.PI / 6 });
  });

  it("rejeita contorno com menos de 3 pontos, que se cruza, giro ou âncora inválidos", () => {
    const document = documentWithLayout();

    expect(() => validateCadDocument(withViewportPatch(document, (viewport) => ({ ...viewport, clip: [{ x: 0, y: 0 }, { x: 10, y: 10 }] })))).toThrow(/clip/);
    expect(() => validateCadDocument(withViewportPatch(document, (viewport) => ({ ...viewport, clip: [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }] })))).toThrow(/simple/);
    expect(() => validateCadDocument(withViewportPatch(document, (viewport) => ({ ...viewport, twist: Number.NaN })))).toThrow(/twist/);
    expect(() => validateCadDocument(withViewportPatch(document, (viewport) => ({ ...viewport, anchor: { x: 1 } as never })))).toThrow(/anchor/);
  });

  it("o SVG do desenho leva os layouts e a reimportação os devolve iguais", () => {
    const edited = triangle(documentWithLayout());
    const restored = parseSvgDocument(serializeCadDocumentToSvg(edited));

    expect(restored.layouts).toEqual(edited.layouts);
  });

  it("layout inválido no SVG editado à mão é descartado e o resto abre", () => {
    const edited = triangle(documentWithLayout());
    const svg = serializeCadDocumentToSvg(edited).replace("&quot;scale&quot;:0.01", "&quot;scale&quot;:0");
    const restored = parseSvgDocument(svg);

    expect(restored.layouts).toBeUndefined();
    expect(restored.entities.length).toBeGreaterThan(0);
  });

  it("o SVG do layout traz a folha, o recorte poligonal e o modelo na escala, âncora e giro da janela", () => {
    const edited = triangle(documentWithLayout());
    const svg = serializeLayoutToSvg(edited, "lay");

    expect(svg).toContain('width="420mm" height="297mm" viewBox="0 0 420 297"');
    expect(svg).toContain('<clipPath id="viewport-clip-0"><polygon points="20,30 220,30 120,180"/></clipPath>');
    // 1:100 em mm de desenho: 0,01 mm de papel por mm do modelo, com a vista girada 30° em volta da âncora.
    expect(svg).toMatch(/transform="translate\([\d. -]+\) rotate\(30\) scale\(0\.01\) translate\(/);
    expect(svg).toContain("clip-path=\"url(#viewport-clip-0)\"");
    expect(svg).toContain('data-role="viewport-frames"');
    // A linha do modelo (8 m × 4 m) entra dentro da janela.
    expect(svg).toContain('x2="8000"');
  });

  it("camada congelada na janela, janela sem moldura e layout inexistente", () => {
    const base = withViewportPatch(documentWithLayout(), (viewport) => ({ ...viewport, frozenLayerIds: ["layer_0"], showFrame: false }));
    const svg = serializeLayoutToSvg(base, "lay");

    expect(svg).not.toContain('x2="8000"');
    expect(svg).not.toContain('data-role="viewport-frames"');
    expect(() => serializeLayoutToSvg(base, "nada")).toThrow(/not found/);
  });
});

describe("layouts no DXF (R2000 e R2018)", () => {
  function twoLayouts(): CadDocument {
    const first = documentWithLayout();
    const second = createLayout(first, { id: "lay2", name: "Detalhe", format: "A4", orientation: "portrait", viewport: { id: "vp2", ratio: 1 / 50 } });
    const history = new CommandHistory(first);
    history.execute(new AddLayoutCommand(second.layout, second.document));
    const document = history.currentDocument;
    const layouts = document.layouts!.map((layout) =>
      layout.id !== "lay2"
        ? layout
        : { ...layout, entities: layout.entities.map((entity) => (entity.type === "viewport" ? ({ ...withViewportOutline(entity, [{ x: 20, y: 30 }, { x: 150, y: 30 }, { x: 90, y: 180 }]), twist: Math.PI / 6, locked: true, showFrame: false, frozenLayerIds: ["layer_0"] } as ViewportEntity) : entity)) }
    );
    return { ...document, layouts };
  }

  const probe = { x: 1234, y: 567 };

  it.each(["R2000", "R2018"] as const)("exporta e reimporta layouts, janelas, recorte, giro, trava e camadas congeladas (%s)", (version) => {
    const original = twoLayouts();
    const { document: restored, report } = parseDxfDocumentWithReport(serializeCadDocumentToDxfModern(original, { version }));

    expect(report.layouts).toBe(2);
    expect(report.viewports).toBe(2);
    expect(restored.layouts!.map((layout) => layout.name)).toEqual(["Planta", "Detalhe"]);
    expect(restored.layouts![0]!.paper).toMatchObject({ widthMm: 420, heightMm: 297 });
    expect(restored.layouts![1]!.paper).toMatchObject({ widthMm: 210, heightMm: 297 });
    // O modelo não ganha as entidades do papel.
    expect(restored.entities).toHaveLength(original.entities.length);

    for (const [index, id] of ["lay", "lay2"].entries()) {
      const before = layoutViewports(original.layouts!.find((layout) => layout.id === id)!)[0]!;
      const after = layoutViewports(restored.layouts![index]!)[0]!;
      expect(after.scale).toBeCloseTo(before.scale, 9);
      expect(after.locked === true).toBe(before.locked === true);
      expect(after.showFrame === false).toBe(before.showFrame === false);
      expect(after.frozenLayerIds ?? []).toEqual(before.frozenLayerIds ?? []);
      expect(after.x).toBeCloseTo(before.x, 5);
      expect(after.y).toBeCloseTo(before.y, 5);
      expect(after.width).toBeCloseTo(before.width, 5);
      expect(after.height).toBeCloseTo(before.height, 5);
      // O mesmo ponto do modelo cai no mesmo ponto do papel, com giro, âncora e escala.
      const a = viewportModelToPaper(before, "mm", probe);
      const b = viewportModelToPaper(after, "mm", probe);
      expect(b.x).toBeCloseTo(a.x, 4);
      expect(b.y).toBeCloseTo(a.y, 4);
    }

    const polygon = layoutViewports(restored.layouts![1]!)[0]!;
    expect(polygon.clip).toHaveLength(3);
    expect(polygon.twist).toBeCloseTo(Math.PI / 6, 9);
    polygon.clip!.forEach((point, index) => {
      expect(point.x).toBeCloseTo([20, 150, 90][index]!, 5);
      expect(point.y).toBeCloseTo([30, 30, 180][index]!, 5);
    });
  });

  it("a folha (moldura e legenda) volta como inserção de bloco no papel, com os atributos", () => {
    const original = documentWithLayout();
    const restored = parseDxfDocument(serializeCadDocumentToDxfModern(original, { version: "R2018" }));
    const sheet = restored.layouts![0]!.entities.find((entity) => entity.type === "block");

    expect(sheet).toBeDefined();
    expect(sheet).toMatchObject({ type: "block", blockName: "FOLHA_A3_H_L2" });
    const originalSheet = original.layouts![0]!.entities.find((entity) => entity.type === "block")!;
    expect((sheet as { position: { x: number; y: number } }).position.x).toBeCloseTo((originalSheet as { position: { x: number } }).position.x, 6);
    expect((sheet as { position: { x: number; y: number } }).position.y).toBeCloseTo((originalSheet as { position: { y: number } }).position.y, 6);
  });

  it("desenho sem layouts continua sem layouts", () => {
    const { document, report } = parseDxfDocumentWithReport(serializeCadDocumentToDxfModern(createEmptyDocument("x"), { version: "R2018" }));
    expect(document.layouts).toBeUndefined();
    expect(report.layouts).toBeUndefined();
  });

  it("o relatório da exportação conta layouts, janelas e entidades do papel", () => {
    const report = createDxfExport(twoLayouts(), { version: "R2018" });
    Array.from(report.chunks);
    expect(report.report()).toMatchObject({ layouts: 2, viewports: 2 });
    expect(report.report().paperEntities).toBeGreaterThanOrEqual(3);
  });
});

// DXF montado à mão: só o que o importador de layouts lê (BLOCK_RECORD, LAYOUT, entidades do papel e VIEWPORT).
function dxfText(groups: ReadonlyArray<readonly [number, string | number]>): string {
  return groups.map(([code, value]) => `${code}\n${value}`).join("\n") + "\n";
}

function paperDxf(options: { layout?: ReadonlyArray<readonly [number, string | number]>; viewport?: ReadonlyArray<readonly [number, string | number]>; entities?: ReadonlyArray<readonly [number, string | number]> }): string {
  const layout: ReadonlyArray<readonly [number, string | number]> = options.layout ?? [
    [0, "LAYOUT"], [5, "30"], [330, "C"], [100, "AcDbPlotSettings"], [1, ""], [4, ""], [40, 0], [41, 0], [42, 0], [43, 0], [44, 297], [45, 210], [70, 0], [72, 1], [73, 1],
    [100, "AcDbLayout"], [1, "Folha 1"], [70, 1], [71, 1], [330, "20"]
  ];
  return dxfText([
    [0, "SECTION"], [2, "HEADER"], [9, "$ACADVER"], [1, "AC1032"], [9, "$INSUNITS"], [70, 4], [0, "ENDSEC"],
    [0, "SECTION"], [2, "TABLES"], [0, "TABLE"], [2, "BLOCK_RECORD"], [0, "BLOCK_RECORD"], [5, "20"], [2, "*Paper_Space"], [340, "30"], [0, "ENDTAB"], [0, "ENDSEC"],
    [0, "SECTION"], [2, "ENTITIES"],
    [0, "LINE"], [5, "100"], [8, "0"], [10, 1], [20, 1], [11, 5], [21, 1],
    [0, "LINE"], [5, "101"], [8, "0"], [67, 1], [330, "20"], [10, 10], [20, 20], [30, 0], [11, 50], [21, 20], [31, 0],
    ...(options.entities ?? []),
    ...(options.viewport ?? []),
    [0, "ENDSEC"],
    [0, "SECTION"], [2, "OBJECTS"], ...layout, [0, "ENDSEC"], [0, "EOF"]
  ]);
}

const VIEWPORT_BASE: ReadonlyArray<readonly [number, string | number]> = [
  [0, "VIEWPORT"], [5, "102"], [330, "20"], [100, "AcDbEntity"], [67, 1], [8, "0"], [100, "AcDbViewport"],
  [10, 100], [20, 80], [30, 0], [40, 120], [41, 60], [68, 2], [69, 2], [12, 5000], [22, 3000], [16, 0], [26, 0], [36, 1], [17, 0], [27, 0], [37, 0], [45, 6000], [51, 0], [90, 32768]
];

describe("importação de layouts de DXF montado à mão", () => {
  it("rotação 90° troca largura e altura; janela com escala 1:50, centro e Y para baixo; a linha do papel vai para mm de papel", () => {
    const { document, report } = parseDxfDocumentWithReport(paperDxf({ viewport: VIEWPORT_BASE }));
    const layout = document.layouts![0]!;

    expect(report).toMatchObject({ layouts: 1, viewports: 1 });
    expect(layout.name).toBe("Folha 1");
    // 44 × 45 = 297 × 210 com rotação 90° → 210 × 297 na tela.
    expect(layout.paper).toMatchObject({ widthMm: 210, heightMm: 297, orientation: "portrait" });
    // A linha do modelo (67 ausente) fica no modelo; a do papel, na folha: (10,20)→(50,20) vira y = 297 − 20.
    expect(document.entities).toHaveLength(1);
    const line = layout.entities.find((entity) => entity.type === "line")!;
    expect(line).toMatchObject({ start: { x: 10, y: 277 }, end: { x: 50, y: 277 } });
    const viewport = layoutViewports(layout)[0]!;
    // 60 mm de papel mostram 6000 mm de modelo: 1:100.
    expect(viewport.scale).toBeCloseTo(0.01, 12);
    expect(viewport).toMatchObject({ x: 40, y: 297 - 80 - 30, width: 120, height: 60 });
    expect(viewport.center).toEqual({ x: 5000, y: -3000 });
  });

  it("papel em polegadas e margem não imprimível deslocam a origem do papel", () => {
    const layout: ReadonlyArray<readonly [number, string | number]> = [
      [0, "LAYOUT"], [5, "30"], [330, "C"], [100, "AcDbPlotSettings"], [1, ""], [4, ""], [40, 0.5], [41, 1], [42, 0.5], [43, 1], [44, 11.69], [45, 8.27], [70, 0], [72, 0], [73, 0],
      [100, "AcDbLayout"], [1, "Imperial"], [70, 1], [71, 1], [330, "20"]
    ];
    const document = parseDxfDocument(paperDxf({ layout }));
    const paper = document.layouts![0]!.paper;
    const line = document.layouts![0]!.entities.find((entity) => entity.type === "line") as { start: { x: number; y: number } };

    expect(paper.widthMm).toBeCloseTo(11.69 * 25.4, 6);
    expect(paper.heightMm).toBeCloseTo(8.27 * 25.4, 6);
    // (10, 20) polegadas do papel + margem (0,5; 1) → x = 10,5 pol; y medido da base: 21 pol.
    expect(line.start.x).toBeCloseTo((10 + 0.5) * 25.4, 6);
    expect(line.start.y).toBeCloseTo(paper.heightMm - (20 + 1) * 25.4, 6);
  });

  it("janela desligada, vista que não é de planta e janela principal não viram janelas", () => {
    const off = VIEWPORT_BASE.map((group) => (group[0] === 68 ? ([68, 0] as const) : group));
    const side = VIEWPORT_BASE.map((group) => (group[0] === 36 ? ([36, 0] as const) : group[0] === 26 ? ([26, 1] as const) : group));
    const main = VIEWPORT_BASE.map((group) => (group[0] === 69 ? ([69, 1] as const) : group));
    const { document, report } = parseDxfDocumentWithReport(paperDxf({ viewport: [...off, ...side, ...main] }));

    expect(layoutViewports(document.layouts![0]!)).toHaveLength(0);
    expect(report.skipped).toMatchObject({ "janelas de layout desligadas": 1, "janelas de layout com vista que não é de planta": 1 });
  });

  it("janela na camada Defpoints fica sem moldura e fora da lista de camadas", () => {
    const viewport = VIEWPORT_BASE.map((group) => (group[0] === 8 ? ([8, "Defpoints"] as const) : group));
    const { document } = parseDxfDocumentWithReport(paperDxf({ viewport }));
    const result = layoutViewports(document.layouts![0]!)[0]!;

    expect(result.showFrame).toBe(false);
    expect(result.layerId).toBe("layer_0");
    expect(document.layers.some((layer) => layer.name.toLowerCase() === "defpoints")).toBe(false);
  });

  it("recorte por polilinha (340) vira janela poligonal e a polilinha não entra como desenho do papel", () => {
    const boundary: ReadonlyArray<readonly [number, string | number]> = [
      [0, "LWPOLYLINE"], [5, "1F0"], [330, "20"], [100, "AcDbEntity"], [67, 1], [8, "0"], [100, "AcDbPolyline"], [90, 3], [70, 1], [10, 50], [20, 40], [10, 150], [20, 40], [10, 100], [20, 120]
    ];
    const viewport = [...VIEWPORT_BASE.filter((group) => group[0] !== 90), [90, 32768 + 65536] as const, [340, "1F0"] as const];
    const { document } = parseDxfDocumentWithReport(paperDxf({ entities: boundary, viewport }));
    const layout = document.layouts![0]!;
    const result = layoutViewports(layout)[0]!;

    expect(result.clip).toHaveLength(3);
    expect(layout.entities.filter((entity) => entity.type === "polyline" || entity.type === "rectangle")).toHaveLength(0);
    expect(result).toMatchObject({ x: 50, width: 100 });
    // O centro do DXF (100, 80) não é o centro da caixa do recorte (100, 80 → y: 40..120 → centro 80): sem âncora aqui.
    expect(result.anchor).toBeUndefined();
  });

  it("arquivo sem objeto LAYOUT (R12) traz o papel como um layout, com a folha pela caixa das entidades", () => {
    const text = dxfText([
      [0, "SECTION"], [2, "ENTITIES"],
      [0, "LINE"], [8, "0"], [10, 0], [20, 0], [11, 10], [21, 0],
      [0, "LINE"], [8, "0"], [67, 1], [10, 0], [20, 0], [11, 297], [21, 210],
      [0, "ENDSEC"], [0, "EOF"]
    ]);
    const { document, report } = parseDxfDocumentWithReport(text);

    expect(report.layouts).toBe(1);
    expect(document.layouts![0]!.name).toBe("Layout1");
    expect(document.layouts![0]!.paper.widthMm).toBe(297);
    expect(document.layouts![0]!.paper.heightMm).toBe(210);
    expect(document.layouts![0]!.entities).toHaveLength(1);
  });

  it("layout vazio (só a janela principal) não é importado", () => {
    const main = VIEWPORT_BASE.map((group) => (group[0] === 69 ? ([69, 1] as const) : group));
    const text = paperDxf({ viewport: main }).replace(/0\nLINE\n5\n101\n[\s\S]*?\n21\n20\n31\n0\n/, "");
    const { document } = parseDxfDocumentWithReport(text);

    expect(document.layouts).toBeUndefined();
  });
});
