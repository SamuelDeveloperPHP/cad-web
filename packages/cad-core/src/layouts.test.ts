import { convertUnit } from "@cad-web/cad-geometry";
import { describe, expect, it } from "vitest";
import { addSheetToDocument } from "./sheet";
import {
  AddLayoutCommand,
  AddMultipleEntitiesCommand,
  CommandHistory,
  DeleteEntitiesCommand,
  LayoutScopedCommand,
  MoveEntitiesCommand,
  NumberLayoutsCommand,
  RemoveLayoutCommand,
  RenameLayoutCommand,
  SetLayoutPaperCommand,
  createEmptyDocument,
  createLayout,
  createLayoutFromSheet,
  duplicateLayout,
  entityBoundingBox,
  findLayout,
  layoutSheetIndex,
  layoutViewports,
  layoutWorkingDocument,
  mirrorEntity,
  moveEntity,
  rotateEntity,
  scaleEntity,
  stretchEntity,
  uniqueLayoutName,
  type CadDocument,
  type CadEntity,
  type ViewportEntity
} from "./index";
import {
  VIEWPORT_STANDARD_SCALES,
  fitViewportScale,
  fitViewportToBounds,
  parseViewportScale,
  viewportModelToPaper,
  viewportModelWindow,
  viewportPaperToModel,
  viewportScaleLabel,
  withViewportScale
} from "./viewport";

const viewport = (patch: Partial<ViewportEntity> = {}): ViewportEntity => ({ id: "vp", type: "viewport", layerId: "layer_0", x: 20, y: 30, width: 200, height: 100, center: { x: 5000, y: 3000 }, scale: 1 / 100, ...patch });

function modelDocument(): CadDocument {
  const base = createEmptyDocument("m");
  const entities: CadEntity[] = [
    { id: "a", type: "line", layerId: "layer_0", start: { x: 0, y: 0 }, end: { x: 10000, y: 0 } },
    { id: "b", type: "line", layerId: "layer_0", start: { x: 0, y: 0 }, end: { x: 0, y: 6000 } }
  ];
  return { ...base, entities };
}

describe("escala da janela", () => {
  it("escreve e lê escalas", () => {
    expect(viewportScaleLabel(1 / 50)).toBe("1:50");
    expect(viewportScaleLabel(2)).toBe("2:1");
    expect(viewportScaleLabel(1)).toBe("1:1");
    expect(viewportScaleLabel(1 / 133.5)).toBe("1:133.5");
    expect(viewportScaleLabel(4)).toBe("4:1");
    expect(viewportScaleLabel(0)).toBe("—");
    expect(parseViewportScale("1:50")).toBeCloseTo(0.02, 12);
    expect(parseViewportScale("2:1")).toBe(2);
    expect(parseViewportScale("50")).toBeCloseTo(0.02, 12);
    expect(parseViewportScale(" 1 : 12,5 ")).toBeCloseTo(0.08, 12);
    expect(parseViewportScale("0:1")).toBeNull();
    expect(parseViewportScale("a:b")).toBeNull();
    expect(parseViewportScale("1:2:3")).toBeNull();
    expect(parseViewportScale("1:10000000")).toBeNull();
    expect(VIEWPORT_STANDARD_SCALES.every((scale) => viewportScaleLabel(scale.ratio) === scale.label)).toBe(true);
  });

  it("converte entre modelo e papel pela janela, em qualquer unidade do desenho", () => {
    const vp = viewport();
    expect(viewportModelToPaper(vp, "mm", { x: 5000, y: 3000 })).toEqual({ x: 120, y: 80 });
    expect(viewportModelToPaper(vp, "mm", { x: 6000, y: 3000 })).toEqual({ x: 130, y: 80 });
    // Em metros, 1:100 = 10 mm de papel por metro.
    const meters = viewport({ center: { x: 5, y: 3 } });
    expect(viewportModelToPaper(meters, "m", { x: 6, y: 3 }).x).toBeCloseTo(130, 9);
    const back = viewportPaperToModel(meters, "m", viewportModelToPaper(meters, "m", { x: 7.25, y: 2.5 }));
    expect(back.x).toBeCloseTo(7.25, 9);
    expect(back.y).toBeCloseTo(2.5, 9);
  });

  it("calcula o trecho do modelo que a janela mostra", () => {
    const window = viewportModelWindow(viewport(), "mm");
    expect(window).toEqual({ minX: 5000 - 10000, minY: 3000 - 5000, maxX: 5000 + 10000, maxY: 3000 + 5000 });
  });

  it("escolhe a maior escala da lista em que o modelo cabe", () => {
    // 10 × 6 m num retângulo de 200 × 100 mm com 95 % de folga: 1:50 daria 200 × 120 (não cabe); 1:75, 133 × 80, cabe.
    expect(fitViewportScale(200, 100, { minX: 0, minY: 0, maxX: 10000, maxY: 6000 }, "mm")).toBeCloseTo(1 / 75, 12);
    // Modelo minúsculo: amplia (escala > 1).
    expect(fitViewportScale(200, 100, { minX: 0, minY: 0, maxX: 10, maxY: 5 }, "mm")).toBe(10);
    // Em metros a mesma folha mostra 10 × 6 m na mesma escala.
    expect(fitViewportScale(200, 100, { minX: 0, minY: 0, maxX: 10, maxY: 6 }, "m")).toBeCloseTo(1 / 75, 12);
    // Modelo gigante: sem escala da lista que sirva, devolve o ajuste exato.
    const huge = fitViewportScale(200, 100, { minX: 0, minY: 0, maxX: 5e9, maxY: 1e9 }, "mm");
    expect(huge).toBeLessThan(1 / 10000);
  });

  it("não troca a escala de uma janela travada", () => {
    expect(withViewportScale(viewport({ locked: true }), 1 / 50).scale).toBe(1 / 100);
    expect(withViewportScale(viewport(), 1 / 50).scale).toBe(1 / 50);
    expect(withViewportScale(viewport(), -1).scale).toBe(1 / 100);
  });
});

describe("transformações da janela", () => {
  it("move, gira o centro, escala o retângulo e espelha sem mexer na escala do modelo", () => {
    const vp = viewport();
    expect(moveEntity(vp, { x: 10, y: -5 })).toMatchObject({ x: 30, y: 25, width: 200, height: 100, scale: 1 / 100 });

    // Girar 90° em torno do canto (0,0) leva o centro (120, 80) para (-80, 120); a janela vira poligonal (caixa 100 × 200)
    // e a vista gira junto.
    const rotated = rotateEntity(vp, { x: 0, y: 0 }, Math.PI / 2) as ViewportEntity;
    expect(rotated.x + rotated.width / 2).toBeCloseTo(-80, 9);
    expect(rotated.y + rotated.height / 2).toBeCloseTo(120, 9);
    expect(rotated.width).toBeCloseTo(100, 9);
    expect(rotated.height).toBeCloseTo(200, 9);
    expect(rotated.twist).toBeCloseTo(Math.PI / 2, 12);
    expect(rotated.clip).toHaveLength(4);

    const scaled = scaleEntity(vp, { x: 0, y: 0 }, 0.5) as ViewportEntity;
    expect(scaled).toMatchObject({ x: 10, y: 15, width: 100, height: 50, scale: 1 / 100 });

    const mirrored = mirrorEntity(vp, { x: 0, y: 0 }, { x: 0, y: 10 }) as ViewportEntity;
    expect(mirrored.x + mirrored.width / 2).toBeCloseTo(-120, 9);
    expect(mirrored.center).toEqual(vp.center);
  });

  it("estica pelas arestas cujos cantos estão na janela de captura", () => {
    const vp = viewport();
    // Captura só o canto direito (x=220): a aresta direita anda.
    const right = stretchEntity(vp, { minX: 210, minY: 0, maxX: 300, maxY: 200 }, { x: 30, y: 0 }) as ViewportEntity;
    expect(right).toMatchObject({ x: 20, width: 230, height: 100 });
    // Captura tudo: move.
    const all = stretchEntity(vp, { minX: 0, minY: 0, maxX: 500, maxY: 500 }, { x: 5, y: 5 }) as ViewportEntity;
    expect(all).toMatchObject({ x: 25, y: 35, width: 200, height: 100 });
    // Fora da janela: a mesma referência.
    expect(stretchEntity(vp, { minX: 900, minY: 900, maxX: 1000, maxY: 1000 }, { x: 5, y: 5 })).toBe(vp);
    // Esticar para dentro de si mesma até colapsar mantém a janela.
    expect(stretchEntity(vp, { minX: 210, minY: 0, maxX: 300, maxY: 200 }, { x: -500, y: 0 })).toBe(vp);
  });

  it("a caixa envolvente é o retângulo no papel", () => {
    expect(entityBoundingBox(viewport(), undefined, undefined)).toEqual({ minX: 20, minY: 30, maxX: 220, maxY: 130 });
  });
});

describe("criar layout", () => {
  it("A3 com folha e janela principal no modelo inteiro", () => {
    const document = modelDocument();
    const { document: prepared, layout } = createLayout(document, { id: "lay1", name: "Planta", format: "A3", orientation: "landscape", sheet: { fields: { TITULO: "Planta térreo" } }, viewport: { id: "vp1" } });

    expect(layout.paper).toMatchObject({ widthMm: 420, heightMm: 297, format: "A3" });
    expect(layout.entities.map((entity) => entity.type)).toEqual(["block", "viewport"]);

    const sheet = layout.entities[0]!;
    expect(sheet.type === "block" && sheet.position).toEqual({ x: 0, y: 297 });
    expect(sheet.type === "block" && sheet.scaleX).toBe(1);
    expect(sheet.type === "block" && sheet.attributes?.TITULO?.value).toBe("Planta térreo");

    const vp = layout.entities[1] as ViewportEntity;
    // Dentro da moldura (25 mm à esquerda, 7 mm nas demais), acima da legenda.
    expect(vp.x).toBe(25);
    expect(vp.y).toBe(7);
    expect(vp.x + vp.width).toBe(420 - 7);
    expect(vp.y + vp.height).toBeCloseTo(297 - 7 - 82, 9);
    expect(vp.center).toEqual({ x: 5000, y: 3000 });
    // 10 × 6 m na janela de 388 × ~201 mm: a maior escala da lista que cabe é 1:50.
    expect(vp.scale).toBeCloseTo(1 / 50, 12);
    // Sem escala pedida, o campo ESCALA da legenda leva a escala escolhida para a janela.
    expect(sheet.type === "block" && sheet.attributes?.ESCALA?.value).toBe("1:50");
    expect(prepared.layers.map((layer) => layer.name)).toContain("VIEWPORTS");
    expect(prepared.layers.map((layer) => layer.name)).toContain("MOLDURA");
    expect(prepared.blocks?.some((block) => block.name.startsWith("FOLHA_A3_H"))).toBe(true);
    expect(vp.layerId).toBe("layer_viewports");
  });

  it("papel em branco e personalizado, sem janela", () => {
    const { layout } = createLayout(modelDocument(), { id: "l2", name: "  ", format: "custom", orientation: "landscape", custom: { widthMm: 500, heightMm: 300 }, sheet: false, viewport: false });
    expect(layout.entities).toEqual([]);
    expect(layout.name).toBe("Layout");
    expect(layout.paper).toEqual({ widthMm: 500, heightMm: 300, format: "custom", orientation: "landscape" });
  });

  it("escreve a escala da janela no campo ESCALA da legenda", () => {
    const { layout } = createLayout(modelDocument(), { id: "l3", name: "X", format: "A1", orientation: "landscape", sheet: {}, viewport: { id: "v", ratio: 1 / 200 } });
    const sheet = layout.entities[0]!;
    expect(sheet.type === "block" && sheet.attributes?.ESCALA?.value).toBe("1:200");
  });

  it("modelo vazio: janela em 1:100 centrada na origem", () => {
    const { layout } = createLayout(createEmptyDocument("e"), { id: "l4", name: "X", format: "A4", orientation: "portrait", sheet: false });
    const vp = layoutViewports(layout)[0]!;
    expect(vp.center).toEqual({ x: 0, y: 0 });
    expect(vp.scale).toBe(1 / 100);
    expect(vp).toMatchObject({ x: 10, y: 10, width: 190, height: 277 });
  });

  it("nomes únicos", () => {
    const document = { ...createEmptyDocument("n"), layouts: [{ id: "1", name: "Layout 1", paper: { widthMm: 1, heightMm: 1 }, entities: [] }, { id: "2", name: "layout 2", paper: { widthMm: 1, heightMm: 1 }, entities: [] }] };
    expect(uniqueLayoutName(document, "Corte")).toBe("Corte");
    expect(uniqueLayoutName(document, "Layout 1")).toBe("Layout 3");
    expect(uniqueLayoutName(document, "")).toBe("Layout");
  });
});

describe("layout de uma folha do modelo", () => {
  function withSheet(units: "mm" | "m" = "mm"): { document: CadDocument; sheetId: string } {
    const base = { ...modelDocument(), units };
    const inserted = addSheetToDocument(base, { id: "folha", format: "A2", orientation: "landscape", position: { x: 2000 / (units === "m" ? 1000 : 1), y: 30000 / (units === "m" ? 1000 : 1) }, plotScale: 50, fields: { TITULO: "Corte AA", PROJETO: "Casa" } });
    return { document: inserted.document, sheetId: "folha" };
  }

  it("mesma folha e campos e janela com a escala de plotagem sobre o trecho que a folha cobre", () => {
    const { document, sheetId } = withSheet();
    const result = createLayoutFromSheet(document, sheetId, { id: "lay", name: "Corte AA", viewportId: "vp" })!;
    const vp = layoutViewports(result.layout)[0]!;
    const sheet = result.layout.entities.find((entity) => entity.type === "block");

    expect(result.layout.paper).toMatchObject({ widthMm: 594, heightMm: 420, format: "A2" });
    expect(sheet?.type === "block" && sheet.attributes?.TITULO?.value).toBe("Corte AA");
    expect(sheet?.type === "block" && sheet.attributes?.PROJETO?.value).toBe("Casa");
    expect(vp.scale).toBeCloseTo(1 / 50, 12);

    // A folha tem canto inferior esquerdo em (2000, 30000) e 594 × 420 mm × 50: o centro da janela (papel x=25+(594-32)/2, y=7+(420-14-62)/2) vira x=2000+306·50... conferido em mm.
    const paperCenterX = vp.x + vp.width / 2;
    const paperCenterY = vp.y + vp.height / 2;
    expect(vp.center.x).toBeCloseTo(2000 + paperCenterX * 50, 6);
    expect(vp.center.y).toBeCloseTo(30000 - 420 * 50 + paperCenterY * 50, 6);
  });

  it("em metros, a escala e o centro respeitam a unidade", () => {
    const { document, sheetId } = withSheet("m");
    const result = createLayoutFromSheet(document, sheetId, { id: "lay", name: "L", viewportId: "vp" })!;
    const vp = layoutViewports(result.layout)[0]!;
    expect(vp.scale).toBeCloseTo(1 / 50, 12);
    expect(vp.center.x).toBeCloseTo(2 + ((vp.x + vp.width / 2) * 50) / 1000, 9);
  });

  it("devolve null para folha inexistente ou girada", () => {
    const { document, sheetId } = withSheet();
    expect(createLayoutFromSheet(document, "nada", { id: "l", name: "L", viewportId: "v" })).toBeNull();
    const rotated: CadDocument = { ...document, entities: document.entities.map((entity) => (entity.id === sheetId ? { ...entity, rotation: 0.5 } : entity)) };
    expect(createLayoutFromSheet(rotated, sheetId, { id: "l", name: "L", viewportId: "v" })).toBeNull();
  });
});

describe("comandos de layout", () => {
  function documentWithLayout() {
    const model = modelDocument();
    const created = createLayout(model, { id: "lay", name: "Planta", format: "A3", orientation: "landscape", sheet: {}, viewport: { id: "vp" } });
    const history = new CommandHistory(model);
    history.execute(new AddLayoutCommand(created.layout, created.document));
    return { history, created };
  }

  it("adicionar com desfazer remove o layout, a camada e a definição da folha", () => {
    const { history } = documentWithLayout();
    const added = history.currentDocument;
    expect(added.layouts).toHaveLength(1);
    expect(added.blocks?.length).toBe(1);
    expect(added.layers.some((layer) => layer.name === "VIEWPORTS")).toBe(true);

    history.undo();
    expect(history.currentDocument.layouts).toEqual([]);
    expect(history.currentDocument.blocks).toBeUndefined();
    expect(history.currentDocument.layers.some((layer) => layer.name === "VIEWPORTS")).toBe(false);

    history.redo();
    expect(history.currentDocument.layouts).toHaveLength(1);
  });

  it("remover volta para a mesma posição; renomear e trocar o papel desfazem", () => {
    const { history } = documentWithLayout();
    history.execute(new AddLayoutCommand({ id: "outro", name: "Corte", paper: { widthMm: 297, heightMm: 210 }, entities: [] }));
    history.execute(new RemoveLayoutCommand("lay"));
    expect(history.currentDocument.layouts?.map((layout) => layout.id)).toEqual(["outro"]);
    history.undo();
    expect(history.currentDocument.layouts?.map((layout) => layout.id)).toEqual(["lay", "outro"]);

    history.execute(new RenameLayoutCommand("lay", "  Planta baixa  "));
    expect(findLayout(history.currentDocument, "lay")?.name).toBe("Planta baixa");
    history.execute(new RenameLayoutCommand("lay", "   "));
    expect(findLayout(history.currentDocument, "lay")?.name).toBe("Planta baixa");
    history.undo();
    history.undo();
    expect(findLayout(history.currentDocument, "lay")?.name).toBe("Planta");

    history.execute(new SetLayoutPaperCommand("lay", { widthMm: 594, heightMm: 420, format: "A2", orientation: "landscape" }));
    expect(findLayout(history.currentDocument, "lay")?.paper.widthMm).toBe(594);
    history.undo();
    expect(findLayout(history.currentDocument, "lay")?.paper.widthMm).toBe(420);
  });

  it("o documento de trabalho do layout tem as entidades do layout, em mm, e o escopo as leva de volta", () => {
    const { history } = documentWithLayout();
    const base = history.currentDocument;
    const working = layoutWorkingDocument(base, "lay")!;

    expect(working.units).toBe("mm");
    expect(working.displayUnit).toBe("mm");
    expect(working.entities).toBe(findLayout(base, "lay")!.entities);
    expect(layoutWorkingDocument(base, "nada")).toBeNull();

    const note: CadEntity = { id: "nota", type: "line", layerId: "layer_0", start: { x: 10, y: 10 }, end: { x: 50, y: 10 } };
    history.execute(new LayoutScopedCommand("lay", new AddMultipleEntitiesCommand([note])));

    const after = history.currentDocument;
    expect(after.entities.map((entity) => entity.id)).toEqual(["a", "b"]);
    expect(findLayout(after, "lay")!.entities.map((entity) => entity.id)).toContain("nota");
    expect(after.units).toBe("mm");
    expect(after.displayUnit).toBeUndefined();

    history.execute(new LayoutScopedCommand("lay", new MoveEntitiesCommand(["nota"], { x: 5, y: 5 })));
    expect(findLayout(history.currentDocument, "lay")!.entities.find((entity) => entity.id === "nota")).toMatchObject({ start: { x: 15, y: 15 } });

    history.execute(new LayoutScopedCommand("lay", new DeleteEntitiesCommand(["nota"])));
    expect(findLayout(history.currentDocument, "lay")!.entities.some((entity) => entity.id === "nota")).toBe(false);

    history.undo();
    history.undo();
    history.undo();
    expect(findLayout(history.currentDocument, "lay")!.entities.some((entity) => entity.id === "nota")).toBe(false);
    expect(history.currentDocument.entities.map((entity) => entity.id)).toEqual(["a", "b"]);
  });

  it("o escopo preserva a unidade de exibição do desenho e ignora layout inexistente", () => {
    const { history } = documentWithLayout();
    history.replaceDocument({ ...history.currentDocument, units: "m", displayUnit: "cm" });
    history.execute(new LayoutScopedCommand("lay", new AddMultipleEntitiesCommand([{ id: "x", type: "line", layerId: "layer_0", start: { x: 0, y: 0 }, end: { x: 1, y: 1 } }])));
    expect(history.currentDocument.units).toBe("m");
    expect(history.currentDocument.displayUnit).toBe("cm");

    const before = history.currentDocument;
    history.execute(new LayoutScopedCommand("nada", new AddMultipleEntitiesCommand([])));
    expect(history.currentDocument).toBe(before);
  });

  it("duplica um layout com ids novos", () => {
    const { created } = documentWithLayout();
    const copy = duplicateLayout(created.layout, "copia", "Planta (cópia)");
    expect(copy.name).toBe("Planta (cópia)");
    expect(copy.entities.map((entity) => entity.id)).toEqual(created.layout.entities.map((entity) => `copia~${entity.id}`));
  });

  it("numera as folhas dos layouts pela ordem das abas, com prefixo, e desfaz", () => {
    const model = modelDocument();
    let document = model;
    const history = new CommandHistory(document);

    for (const [index, name] of ["Planta", "Corte", "Fachada"].entries()) {
      const created = createLayout(history.currentDocument, { id: `l${index}`, name, format: "A3", orientation: "landscape", sheet: {}, viewport: false });
      history.execute(new AddLayoutCommand(created.layout, created.document));
    }

    history.execute(new AddLayoutCommand({ id: "branco", name: "Branco", paper: { widthMm: 297, heightMm: 210 }, entities: [] }));
    document = history.currentDocument;

    const rows = layoutSheetIndex(document, { drawingPrefix: "ARQ-" });
    expect(rows.map((row) => [row.name, row.expectedLabel, row.expectedDrawing])).toEqual([["Planta", "1/3", "ARQ-01"], ["Corte", "2/3", "ARQ-02"], ["Fachada", "3/3", "ARQ-03"]]);
    expect(rows.every((row) => row.stale)).toBe(true);

    const command = new NumberLayoutsCommand({ drawingPrefix: "ARQ-" });
    history.execute(command);
    expect(command.result).toEqual({ count: 3, changed: 3 });
    expect(layoutSheetIndex(history.currentDocument, { drawingPrefix: "ARQ-" }).some((row) => row.stale)).toBe(false);

    const again = new NumberLayoutsCommand({ drawingPrefix: "ARQ-" });
    history.execute(again);
    expect(again.result?.changed).toBe(0);

    history.undo();
    history.undo();
    expect(layoutSheetIndex(history.currentDocument, { drawingPrefix: "ARQ-" }).every((row) => row.currentLabel === "")).toBe(true);
  });

  it("converte unidades do desenho para a janela de layout em polegadas", () => {
    const vp = viewport({ center: { x: 100, y: 100 } });
    // 1:100 em polegadas: 25,4 mm × 0,01 = 0,254 mm de papel por polegada.
    expect(viewportModelToPaper(vp, "in", { x: 200, y: 100 }).x - 120).toBeCloseTo(100 * 0.01 * convertUnit(1, "in", "mm"), 9);
  });
});

describe("ordem das abas e janela criada pela ferramenta", () => {
  it("move o layout de posição e desfaz", async () => {
    const { MoveLayoutCommand, CreateViewportCommand } = await import("./index");
    const model = createEmptyDocument("o");
    const history = new CommandHistory(model);
    for (const id of ["a", "b", "c"]) {
      history.execute(new AddLayoutCommand({ id, name: id, paper: { widthMm: 1, heightMm: 1 }, entities: [] }));
    }
    history.execute(new MoveLayoutCommand("c", 0));
    expect(history.currentDocument.layouts?.map((layout) => layout.id)).toEqual(["c", "a", "b"]);
    history.execute(new MoveLayoutCommand("c", 99));
    expect(history.currentDocument.layouts?.map((layout) => layout.id)).toEqual(["a", "b", "c"]);
    history.undo();
    history.undo();
    expect(history.currentDocument.layouts?.map((layout) => layout.id)).toEqual(["a", "b", "c"]);

    // A janela criada traz a camada VIEWPORTS e o desfazer tira as duas.
    const blank = new CommandHistory(createEmptyDocument("v"));
    blank.execute(new CreateViewportCommand({ id: "v1", type: "viewport", layerId: "layer_0", x: 0, y: 0, width: 10, height: 10, center: { x: 0, y: 0 }, scale: 0.01 }));
    expect(blank.currentDocument.entities[0]).toMatchObject({ id: "v1", layerId: "layer_viewports" });
    expect(blank.currentDocument.layers.some((layer) => layer.name === "VIEWPORTS")).toBe(true);
    blank.undo();
    expect(blank.currentDocument.entities).toEqual([]);
    expect(blank.currentDocument.layers.some((layer) => layer.name === "VIEWPORTS")).toBe(false);
  });
});

describe("ajustar a janela à extensão do modelo", () => {
  const bounds = { minX: 0, minY: 0, maxX: 10000, maxY: 6000 };

  it("na janela retangular sem giro equivale à escala de ajuste e não cria âncora", () => {
    const fit = fitViewportToBounds(viewport(), bounds, "mm");

    expect(fit.scale).toBe(fitViewportScale(200, 100, bounds, "mm"));
    expect(fit.center).toEqual({ x: 5000, y: 3000 });
    expect(fit.anchor).toBeUndefined();
  });

  it("sem escala padrão devolve a escala exata do ajuste (zoom por janela)", () => {
    const fit = fitViewportToBounds(viewport(), { minX: 0, minY: 0, maxX: 3000, maxY: 1000 }, "mm", { fill: 1, standard: false });

    // 200 mm de papel para 3000 mm de modelo.
    expect(fit.scale).toBeCloseTo(200 / 3000, 12);
    expect(fit.center).toEqual({ x: 1500, y: 500 });
  });

  it("com giro de 90° troca largura e altura da caixa do modelo", () => {
    const upright = fitViewportToBounds(viewport({ twist: Math.PI / 2 }), bounds, "mm");
    // 6000 × 10000 num retângulo de 200 × 100 mm: pela altura (100 mm ÷ 10000) → 1:112 ou menor.
    expect(upright.scale).toBeLessThanOrEqual(100 / (10000 * 1.0526));
    expect(upright.scale).toBe(fitViewportScale(200, 100, { minX: 0, minY: 0, maxX: 6000, maxY: 10000 }, "mm"));
  });

  it("na janela poligonal os cantos da caixa do modelo ficam dentro do polígono e a âncora vai ao centro da caixa", () => {
    // Triângulo no papel: a caixa do modelo (retangular) precisa caber nele, o que exige escala menor que a da caixa.
    const triangle = viewport({ clip: [{ x: 20, y: 130 }, { x: 220, y: 130 }, { x: 120, y: 30 }], x: 20, y: 30, width: 200, height: 100 });
    const fit = fitViewportToBounds(triangle, bounds, "mm");
    const rectangleFit = fitViewportToBounds(viewport(), bounds, "mm");

    expect(fit.scale).toBeLessThan(rectangleFit.scale);
    expect(fit.anchor).toEqual({ x: 120, y: 80 });

    const placed: ViewportEntity = { ...triangle, ...fit };
    for (const corner of [{ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 6000 }, { x: 0, y: 6000 }]) {
      const paper = viewportModelToPaper(placed, "mm", corner);
      expect(paper.y).toBeGreaterThanOrEqual(30 - 1e-6);
      expect(paper.y).toBeLessThanOrEqual(130 + 1e-6);
    }
  });
});
