import { describe, expect, it } from "vitest";
import {
  CommandHistory,
  createEmptyDocument,
  expandBlockReference,
  type BlockReferenceEntity,
  type CadDocument,
  type CadEntity,
  type CadLayer,
  type CadXrefDefinition
} from "./index";
import {
  applyXrefs,
  AttachXrefCommand,
  bindAllXrefs,
  BindXrefCommand,
  countXrefReferences,
  DetachXrefCommand,
  findXrefByName,
  isXrefReference,
  mergeXrefDefinitions,
  planXrefBind,
  RenameXrefCommand,
  SetXrefLayerOverrideCommand,
  suggestXrefName,
  UpdateXrefCommand,
  xrefLayersOf,
  xrefNameError,
  xrefPlacementByGeoreference,
  xrefVirtualId,
  type XrefContents
} from "./xrefs";
import { diffDocuments } from "./diff";
import { mergeDocuments } from "./merge";
import { applyDocumentDelta, diffDocumentDelta } from "./documentDelta";
import { entityBoundingBox } from "./spatial";

function layer(id: string, name: string, color = "#ffffff", extra: Partial<CadLayer> = {}): CadLayer {
  return { id, name, color, visible: true, locked: false, order: 0, ...extra };
}

function line(id: string, layerId: string, x1: number, y1: number, x2: number, y2: number): CadEntity {
  return { id, type: "line", layerId, start: { x: x1, y: y1 }, end: { x: x2, y: y2 } };
}

function reference(id: string, name: string, x: number, y: number, extra: Partial<BlockReferenceEntity> = {}): BlockReferenceEntity {
  return { id, type: "block", layerId: "layer_0", blockName: name, position: { x, y }, ...extra };
}

function source(entities: CadEntity[], extra: Partial<CadDocument> = {}): CadDocument {
  return {
    ...createEmptyDocument("origem"),
    units: "mm",
    layers: [layer("layer_0", "0"), layer("paredes", "Paredes", "#ff0000", { lineType: "dashed" })],
    entities,
    ...extra
  };
}

const xrefA: CadXrefDefinition = { id: "x1", name: "Estrutura", source: { kind: "cloud", drawingId: "d1", name: "Estrutura.cad" } };

function host(xrefs: CadXrefDefinition[], entities: CadEntity[] = []): CadDocument {
  return { ...createEmptyDocument("destino"), units: "mm", xrefs, entities };
}

describe("desenho efetivo com referências externas", () => {
  it("sem referências, sem conteúdo ou descarregada devolve o próprio desenho", () => {
    const plain = host([]);

    expect(applyXrefs(plain, new Map())).toBe(plain);

    const withXref = host([xrefA]);

    expect(applyXrefs(withXref, undefined)).toBe(withXref);
    expect(applyXrefs(withXref, new Map())).toBe(withXref);

    const contents: XrefContents = new Map([["x1", { document: source([line("l1", "paredes", 0, 0, 100, 0)]) }]]);

    expect(applyXrefs({ ...withXref, xrefs: [{ ...xrefA, unloaded: true }] }, contents)).toEqual({ ...withXref, xrefs: [{ ...xrefA, unloaded: true }] });
  });

  it("a referência vira um bloco virtual com camadas NOME|camada e a geometria da origem na posição da inserção", () => {
    const document = host([xrefA], [reference("r1", "Estrutura", 1000, 500)]);
    const contents: XrefContents = new Map([["x1", { document: source([line("l1", "paredes", 0, 0, 100, 0)]) }]]);
    const effective = applyXrefs(document, contents);
    const block = effective.blocks!.find((item) => item.name === "Estrutura")!;

    expect(block.xref).toBe("x1");
    expect(block.entities).toHaveLength(1);
    expect(block.entities[0]!.layerId).toBe(xrefVirtualId("x1", "paredes"));

    const virtualLayer = effective.layers.find((item) => item.id === xrefVirtualId("x1", "paredes"))!;

    expect(virtualLayer).toMatchObject({ name: "Estrutura|Paredes", color: "#ff0000", visible: true, lineType: "dashed", xref: { id: "x1", layerId: "paredes" } });
    expect(xrefLayersOf(effective, "x1").map((item) => item.name)).toEqual(["Estrutura|0", "Estrutura|Paredes"]);

    const expanded = expandBlockReference(effective.blocks, document.entities[0] as BlockReferenceEntity, effective);

    expect(expanded).toHaveLength(1);
    expect(expanded[0]).toMatchObject({ type: "line", layerId: xrefVirtualId("x1", "paredes"), start: { x: 1000, y: 500 }, end: { x: 1100, y: 500 } });
    expect(document.blocks).toBeUndefined();
    expect(document.layers).toHaveLength(1);
  });

  it("a inserção gira e escala a referência como qualquer bloco", () => {
    const document = host([xrefA], [reference("r1", "Estrutura", 0, 0, { rotation: Math.PI / 2, scaleX: 2, scaleY: 2 })]);
    const effective = applyXrefs(document, new Map([["x1", { document: source([line("l1", "paredes", 10, 0, 20, 0)]) }]]));
    const [expanded] = expandBlockReference(effective.blocks, document.entities[0] as BlockReferenceEntity, effective);
    const box = entityBoundingBox(expanded!);

    expect(box.minX).toBeCloseTo(0, 6);
    expect(box.maxX).toBeCloseTo(0, 6);
    expect(box.minY).toBeCloseTo(20, 6);
    expect(box.maxY).toBeCloseTo(40, 6);
  });

  it("a mudança de camada da origem vale só aqui: oculta e recolorida", () => {
    const document = host([{ ...xrefA, layerOverrides: { paredes: { visible: false, color: "#00ff00" } } }]);
    const effective = applyXrefs(document, new Map([["x1", { document: source([line("l1", "paredes", 0, 0, 1, 0)]) }]]));
    const virtualLayer = effective.layers.find((item) => item.id === xrefVirtualId("x1", "paredes"))!;

    expect(virtualLayer.visible).toBe(false);
    expect(virtualLayer.color).toBe("#00ff00");
  });

  it("camada oculta na origem continua oculta", () => {
    const hidden = source([line("l1", "paredes", 0, 0, 1, 0)], { layers: [layer("layer_0", "0"), layer("paredes", "Paredes", "#ff0000", { visible: false })] });
    const effective = applyXrefs(host([xrefA]), new Map([["x1", { document: hidden }]]));

    expect(effective.layers.find((item) => item.id === xrefVirtualId("x1", "paredes"))!.visible).toBe(false);
  });

  it("os blocos da origem vêm como NOME|bloco; a camada 0 dentro deles continua herdando a da inserção", () => {
    const origin = source([{ ...reference("b1", "Pilar", 50, 50), layerId: "paredes" }], {
      blocks: [{ name: "Pilar", basePoint: { x: 0, y: 0 }, entities: [line("p1", "layer_0", 0, 0, 10, 0), line("p2", "paredes", 0, 0, 0, 10)] }]
    });
    const document = host([xrefA], [reference("r1", "Estrutura", 0, 0)]);
    const effective = applyXrefs(document, new Map([["x1", { document: origin }]]));

    expect(effective.blocks!.map((item) => item.name)).toEqual(["Estrutura", "Estrutura|Pilar"]);

    const expanded = expandBlockReference(effective.blocks, document.entities[0] as BlockReferenceEntity, effective);

    expect(expanded).toHaveLength(2);
    // layer_0 do bloco herda a camada da inserção de Pilar (a "paredes" da origem), não a "0" da referência.
    expect(expanded.map((item) => item.layerId)).toEqual([xrefVirtualId("x1", "paredes"), xrefVirtualId("x1", "paredes")]);
    expect(expanded[0]).toMatchObject({ start: { x: 50, y: 50 }, end: { x: 60, y: 50 } });
  });

  it("estilos de cota e imagens da origem viram virtuais e a cota aponta para o estilo virtual", () => {
    const origin = source(
      [{ id: "d1", type: "dimension", layerId: "paredes", dimensionType: "linear", definition: { firstPoint: { x: 0, y: 0 }, secondPoint: { x: 100, y: 0 }, dimensionLinePoint: { x: 50, y: -20 }, orientation: "horizontal" } } as CadEntity],
      { images: [{ id: "img", name: "foto.png", hash: "a".repeat(64), format: "png" }] }
    );
    const effective = applyXrefs(host([xrefA]), new Map([["x1", { document: origin }]]));
    const block = effective.blocks!.find((item) => item.name === "Estrutura")!;
    const dimension = block.entities[0] as CadEntity & { dimensionStyleId?: string };

    expect(dimension.dimensionStyleId).toBe(xrefVirtualId("x1", "dimstyle_standard"));
    expect(effective.dimensionStyles.find((style) => style.id === dimension.dimensionStyleId)).toMatchObject({ name: "Estrutura|Standard", xref: "x1" });
    expect(effective.images).toEqual([{ id: xrefVirtualId("x1", "img"), name: "foto.png", hash: "a".repeat(64), format: "png", xref: "x1" }]);
  });

  it("converte a unidade da origem para a do desenho (cm → mm) nas entidades e nas inserções de blocos", () => {
    const origin = source([line("l1", "paredes", 0, 0, 10, 0), reference("b1", "Pilar", 5, 5)], {
      units: "cm",
      blocks: [{ name: "Pilar", basePoint: { x: 0, y: 0 }, entities: [line("p1", "paredes", 0, 0, 2, 0)] }]
    });
    const document = host([xrefA], [reference("r1", "Estrutura", 0, 0)]);
    const effective = applyXrefs(document, new Map([["x1", { document: origin }]]));
    const expanded = expandBlockReference(effective.blocks, document.entities[0] as BlockReferenceEntity, effective);
    const lengths = expanded.map((item) => (item.type === "line" ? Math.hypot(item.end.x - item.start.x, item.end.y - item.start.y) : 0)).sort((a, b) => a - b);

    expect(lengths[0]).toBeCloseTo(20, 9);
    expect(lengths[1]).toBeCloseTo(100, 9);
    expect(expanded.find((item) => item.type === "line" && Math.abs(item.start.x - 50) < 1e-9)).toBeDefined();
  });

  it("aninha referências anexadas, leva o nome composto e deixa de fora as sobreposições da origem", () => {
    const deep = source([line("d1", "paredes", 0, 0, 5, 0)]);
    const middle = source([line("m1", "paredes", 0, 0, 7, 0)], {
      xrefs: [
        { id: "y1", name: "Fundacao", source: { kind: "cloud", drawingId: "d3", name: "F" } },
        { id: "y2", name: "Rascunho", overlay: true, source: { kind: "cloud", drawingId: "d4", name: "R" } }
      ]
    });
    const contents: XrefContents = new Map([
      [
        "x1",
        {
          document: middle,
          contents: new Map([["y1", { document: deep }], ["y2", { document: deep }]])
        }
      ]
    ]);
    const effective = applyXrefs(host([xrefA]), contents);
    const names = effective.blocks!.map((item) => item.name);

    expect(names).toContain("Estrutura");
    expect(names).toContain("Estrutura|Fundacao");
    expect(names).not.toContain("Estrutura|Rascunho");
    expect(effective.layers.map((item) => item.name)).toContain("Estrutura|Fundacao|Paredes");

    // A sobreposição do próprio desenho que referencia, essa sim, aparece.
    const overlay = applyXrefs(host([{ ...xrefA, overlay: true }]), contents);

    expect(overlay.blocks!.map((item) => item.name)).toContain("Estrutura");
  });

  it("corta ciclos e profundidade excessiva sem travar", () => {
    let current = source([line("c", "paredes", 0, 0, 1, 0)]);
    let contents: XrefContents | undefined;

    for (let level = 0; level < 12; level += 1) {
      current = source([line(`c${level}`, "paredes", 0, 0, 1, 0)], { xrefs: [{ id: "n", name: `N${level}`, source: { kind: "cloud", drawingId: `d${level}`, name: "x" } }] });
      contents = new Map([["n", { document: current, ...(contents !== undefined ? { contents } : {}) }]]);
    }

    const effective = applyXrefs(host([{ ...xrefA, id: "n" }]), contents);

    expect(effective.blocks!.length).toBeLessThanOrEqual(12);
  });

  it("reaproveita as listas virtuais enquanto a referência e o conteúdo não mudam (cache de expansão preservado)", () => {
    const contents: XrefContents = new Map([["x1", { document: source([line("l1", "paredes", 0, 0, 1, 0)]) }]]);
    const first = host([xrefA], [reference("r1", "Estrutura", 0, 0)]);
    const second: CadDocument = { ...first, entities: [...first.entities, line("outra", "layer_0", 0, 0, 5, 5)] };
    const effectiveFirst = applyXrefs(first, contents);
    const effectiveSecond = applyXrefs(second, contents);

    expect(effectiveSecond.blocks).toBe(effectiveFirst.blocks);
    expect(effectiveSecond.layers).toBe(effectiveFirst.layers);

    const entity = first.entities[0] as BlockReferenceEntity;

    expect(expandBlockReference(effectiveSecond.blocks, entity, effectiveSecond)).toBe(expandBlockReference(effectiveFirst.blocks, entity, effectiveFirst));

    // Mudar uma camada real refaz só a lista de camadas.
    const withLayer: CadDocument = { ...first, layers: [...first.layers, layer("nova", "Nova")] };
    const effectiveLayer = applyXrefs(withLayer, contents);

    expect(effectiveLayer.blocks).toBe(effectiveFirst.blocks);
    expect(effectiveLayer.layers).not.toBe(effectiveFirst.layers);
    expect(effectiveLayer.layers.map((item) => item.name)).toContain("Nova");
  });

  it("reconhece a inserção de referência e conta os usos (modelo, layouts e blocos)", () => {
    const document: CadDocument = {
      ...host([xrefA], [reference("r1", "Estrutura", 0, 0), reference("r2", "Outro", 0, 0)]),
      blocks: [{ name: "Moldura", basePoint: { x: 0, y: 0 }, entities: [reference("r3", "Estrutura", 0, 0)] }],
      layouts: [{ id: "lay", name: "A1", paper: { width: 841, height: 594 }, entities: [reference("r4", "Estrutura", 0, 0)] } as never]
    };

    expect(isXrefReference(document, document.entities[0]!)).toBe(true);
    expect(isXrefReference(document, document.entities[1]!)).toBe(false);
    expect(countXrefReferences(document, xrefA)).toBe(3);
    expect(findXrefByName(document, "estrutura")).toBe(xrefA);
  });
});

describe("nomes das referências", () => {
  it("recusa nome vazio, caracteres proibidos e nome já usado por bloco ou por outra referência", () => {
    const document: CadDocument = { ...host([xrefA]), blocks: [{ name: "Porta", basePoint: { x: 0, y: 0 }, entities: [] }] };

    expect(xrefNameError(document, "  ")).toMatch(/Informe/);
    expect(xrefNameError(document, "A|B")).toMatch(/não pode/);
    expect(xrefNameError(document, "estrutura")).toMatch(/referência externa/);
    expect(xrefNameError(document, "PORTA")).toMatch(/bloco/);
    expect(xrefNameError(document, "Hidraulica")).toBeNull();
    expect(xrefNameError(document, "Estrutura", "x1")).toBeNull();
  });

  it("sugere um nome livre a partir do nome do arquivo", () => {
    const document: CadDocument = host([xrefA]);

    expect(suggestXrefName(document, "Estrutura.dwg")).toBe("Estrutura_2");
    expect(suggestXrefName(document, "Planta: térreo/1.dxf")).toBe("Planta_ térreo_1");
  });
});

describe("comandos das referências", () => {
  it("anexar desfaz a referência e a inserção juntas", () => {
    const history = new CommandHistory(host([]));
    history.execute(new AttachXrefCommand(xrefA, reference("r1", "Estrutura", 10, 10)));

    expect(history.document.xrefs).toEqual([xrefA]);
    expect(history.document.entities).toHaveLength(1);

    history.undo();

    expect(history.document.xrefs).toBeUndefined();
    expect(history.document.entities).toHaveLength(0);

    history.redo();

    expect(history.document.xrefs).toEqual([xrefA]);
  });

  it("descarregar, trocar a origem e o tipo, e desfazer", () => {
    const history = new CommandHistory(host([xrefA]));
    history.execute(new UpdateXrefCommand("x1", { unloaded: true, overlay: true }));

    expect(history.document.xrefs![0]).toMatchObject({ unloaded: true, overlay: true });

    history.execute(new UpdateXrefCommand("x1", { unloaded: false, source: { kind: "file", fileName: "estrutura.dxf" } }));

    expect(history.document.xrefs![0]).toEqual({ id: "x1", name: "Estrutura", source: { kind: "file", fileName: "estrutura.dxf" }, overlay: true });

    history.undo();
    history.undo();

    expect(history.document.xrefs![0]).toEqual(xrefA);
  });

  it("mudar uma camada da referência e voltar ao que a origem define", () => {
    const history = new CommandHistory(host([xrefA]));
    history.execute(new SetXrefLayerOverrideCommand("x1", "paredes", { visible: false }));

    expect(history.document.xrefs![0]!.layerOverrides).toEqual({ paredes: { visible: false } });

    history.execute(new SetXrefLayerOverrideCommand("x1", "paredes", null));

    expect(history.document.xrefs![0]!.layerOverrides).toBeUndefined();

    history.undo();
    history.undo();

    expect(history.document.xrefs![0]).toEqual(xrefA);
  });

  it("renomear atualiza as inserções (modelo, layouts e blocos) e desfaz tudo; nome inválido não faz nada", () => {
    const document: CadDocument = {
      ...host([xrefA], [reference("r1", "Estrutura", 0, 0)]),
      blocks: [{ name: "Moldura", basePoint: { x: 0, y: 0 }, entities: [reference("r3", "Estrutura", 0, 0)] }]
    };
    const history = new CommandHistory(document);
    history.execute(new RenameXrefCommand("x1", "Estrutura|"));

    expect(history.document.xrefs![0]!.name).toBe("Estrutura");

    history.execute(new RenameXrefCommand("x1", "Concreto"));

    expect(history.document.xrefs![0]!.name).toBe("Concreto");
    expect((history.document.entities[0] as BlockReferenceEntity).blockName).toBe("Concreto");
    expect((history.document.blocks![0]!.entities[0] as BlockReferenceEntity).blockName).toBe("Concreto");

    history.undo();

    expect(history.document.xrefs![0]!.name).toBe("Estrutura");
    expect((history.document.entities[0] as BlockReferenceEntity).blockName).toBe("Estrutura");
    expect((history.document.blocks![0]!.entities[0] as BlockReferenceEntity).blockName).toBe("Estrutura");
  });

  it("desanexar remove a referência e todas as inserções, e o desfazer devolve tudo", () => {
    const document: CadDocument = {
      ...host([xrefA], [reference("r1", "Estrutura", 0, 0), line("keep", "layer_0", 0, 0, 1, 1)]),
      layouts: [{ id: "lay", name: "A1", paper: { width: 841, height: 594 }, entities: [reference("r4", "Estrutura", 0, 0)] } as never]
    };
    const history = new CommandHistory(document);
    history.execute(new DetachXrefCommand("x1"));

    expect(history.document.xrefs).toBeUndefined();
    expect(history.document.entities.map((item) => item.id)).toEqual(["keep"]);
    expect(history.document.layouts![0]!.entities).toHaveLength(0);

    history.undo();

    expect(history.document.xrefs).toEqual([xrefA]);
    expect(history.document.entities.map((item) => item.id)).toEqual(["r1", "keep"]);
    expect(history.document.layouts![0]!.entities).toHaveLength(1);
  });
});

describe("incorporar a referência ao desenho", () => {
  const origin = source([line("l1", "paredes", 0, 0, 100, 0), { ...reference("b1", "Pilar", 5, 5), layerId: "paredes" }], {
    blocks: [{ name: "Pilar", basePoint: { x: 0, y: 0 }, entities: [line("p1", "layer_0", 0, 0, 2, 0)] }],
    images: [{ id: "img", name: "foto.png", hash: "b".repeat(64), format: "png" }]
  });
  const contents: XrefContents = new Map([["x1", { document: origin }]]);

  it("em 'bind' as camadas e os blocos ganham o prefixo NOME$0$ e a inserção continua válida", () => {
    const document: CadDocument = { ...host([xrefA], [reference("r1", "Estrutura", 100, 100)]), layers: [layer("layer_0", "0")] };
    const plan = planXrefBind(document, "x1", contents, "bind")!;

    expect(plan.blocks.map((item) => item.name)).toEqual(["Estrutura", "Estrutura$0$Pilar"]);
    expect(plan.layers.map((item) => item.name)).toEqual(["Estrutura$0$0", "Estrutura$0$Paredes"]);
    expect(plan.images).toHaveLength(1);

    const history = new CommandHistory(document);
    history.execute(new BindXrefCommand(plan));

    expect(history.document.xrefs).toBeUndefined();
    expect(history.document.blocks!.map((item) => item.name)).toEqual(["Estrutura", "Estrutura$0$Pilar"]);
    expect(history.document.blocks!.every((block) => block.xref === undefined)).toBe(true);
    expect(history.document.layers.every((item) => item.xref === undefined)).toBe(true);

    const expanded = expandBlockReference(history.document.blocks, history.document.entities[0] as BlockReferenceEntity, history.document);
    const paredes = history.document.layers.find((item) => item.name === "Estrutura$0$Paredes")!;

    expect(expanded.map((item) => item.layerId)).toEqual([paredes.id, paredes.id]);
    expect(paredes).toMatchObject({ color: "#ff0000", lineType: "dashed" });

    // A geometria é a mesma que o desenho efetivo mostrava.
    const effective = applyXrefs(document, contents);
    const before = expandBlockReference(effective.blocks, document.entities[0] as BlockReferenceEntity, effective).map((item) => entityBoundingBox(item));
    const after = expanded.map((item) => entityBoundingBox(item));

    expect(after).toEqual(before);

    history.undo();

    expect(history.document.xrefs).toEqual([xrefA]);
    expect(history.document.blocks).toBeUndefined();
    expect(history.document.layers).toHaveLength(1);
    expect(history.document.images).toBeUndefined();
  });

  it("em 'insert' usa os nomes da origem e junta com o que o desenho já tem", () => {
    const document: CadDocument = {
      ...host([xrefA], [reference("r1", "Estrutura", 0, 0)]),
      layers: [layer("layer_0", "0"), layer("ja", "Paredes", "#123456")],
      blocks: [{ name: "Pilar", basePoint: { x: 0, y: 0 }, entities: [line("meu", "layer_0", 0, 0, 9, 0)] }]
    };
    const plan = planXrefBind(document, "x1", contents, "insert")!;

    expect(plan.layers.map((item) => item.name)).toEqual([]);
    expect(plan.blocks.map((item) => item.name)).toEqual(["Estrutura"]);

    const history = new CommandHistory(document);
    history.execute(new BindXrefCommand(plan));

    // O bloco Pilar do desenho vence o da origem, e as camadas se juntam pelo nome (a "Paredes" existente).
    const root = history.document.blocks!.find((item) => item.name === "Estrutura")!;
    const inserted = root.entities.find((item) => item.type === "block") as BlockReferenceEntity;

    expect(inserted.blockName).toBe("Pilar");
    expect(root.entities.every((item) => item.layerId === "ja" || item.layerId === "layer_0")).toBe(true);
  });

  it("bindAllXrefs incorpora todas as carregadas e deixa as outras como referência", () => {
    const xrefB: CadXrefDefinition = { id: "x2", name: "Hidraulica", source: { kind: "file", fileName: "hidr.dxf" } };
    const xrefC: CadXrefDefinition = { id: "x3", name: "Eletrica", source: { kind: "file", fileName: "elet.dxf" } };
    const other = source([line("h1", "layer_0", 0, 0, 5, 5)]);
    const document = host([xrefA, xrefB, xrefC], [reference("r1", "Estrutura", 0, 0), reference("r2", "Hidraulica", 50, 0)]);
    const many: XrefContents = new Map([["x1", { document: origin }], ["x2", { document: other }]]);
    const bound = bindAllXrefs(document, many);

    // A Eletrica não tem conteúdo: segue como referência.
    expect(bound.xrefs).toEqual([xrefC]);
    expect(bound.blocks!.map((item) => item.name)).toEqual(["Estrutura", "Estrutura$0$Pilar", "Hidraulica"]);
    expect(bound.layers.map((item) => item.name)).toContain("Estrutura$0$Paredes");
    expect(bound.layers.map((item) => item.name)).toContain("Hidraulica$0$0");
    expect([...bound.blocks!, ...bound.layers].every((item) => !("xref" in item))).toBe(true);
    // O desenho recebido não muda.
    expect(document.xrefs).toHaveLength(3);
    expect(bindAllXrefs(document, undefined)).toBe(document);
  });

  it("não há plano para referência descarregada, sem conteúdo ou desconhecida", () => {
    const document = host([xrefA]);

    expect(planXrefBind(document, "x1", undefined, "bind")).toBeNull();
    expect(planXrefBind(document, "x1", new Map(), "bind")).toBeNull();
    expect(planXrefBind({ ...document, xrefs: [{ ...xrefA, unloaded: true }] }, "x1", contents, "bind")).toBeNull();
    expect(planXrefBind(document, "nada", contents, "bind")).toBeNull();
  });
});

describe("diferenças, fusão e delta das referências", () => {
  it("o diff conta referências adicionadas, removidas e alteradas", () => {
    const before = host([xrefA]);
    const after = host([{ ...xrefA, unloaded: true }, { id: "x2", name: "Hidraulica", source: { kind: "file", fileName: "h.dxf" } }]);
    const diff = diffDocuments(before, after);

    expect(diff.xrefs.added.map((item) => item.id)).toEqual(["x2"]);
    expect(diff.xrefs.modified).toHaveLength(1);
    expect(diff.xrefs.removed).toHaveLength(0);
  });

  it("a fusão une as referências dos dois ramos e a que tem o arquivo vence a que não tem", () => {
    const base = host([]);
    const ours = { ...base, xrefs: [{ id: "f", name: "Eletrica", source: { kind: "file", fileName: "e.dxf" } } as CadXrefDefinition] };
    const theirs = { ...base, xrefs: [{ id: "f", name: "Eletrica", source: { kind: "file", fileName: "e.dxf", hash: "c".repeat(64) } } as CadXrefDefinition, xrefA] };
    const merged = mergeDocuments(base, ours, theirs);

    expect(merged.merged.xrefs!.map((item) => item.id).sort()).toEqual(["f", "x1"]);
    expect(merged.merged.xrefs!.find((item) => item.id === "f")!.source).toMatchObject({ hash: "c".repeat(64) });
    expect(mergeXrefDefinitions([], [])).toEqual([]);
  });

  it("o delta ao vivo leva a referência inteira e aplica de volta", () => {
    const before = host([]);
    const after = host([xrefA]);
    const delta = diffDocumentDelta(before, after);

    expect(delta.collections?.xrefs?.insert?.map((item) => (item as { id: string }).id)).toEqual(["x1"]);
    expect(applyDocumentDelta(before, delta).xrefs).toEqual([xrefA]);

    const removal = diffDocumentDelta(after, before);

    expect(applyDocumentDelta(after, removal).xrefs ?? []).toEqual([]);
  });
});

describe("posição pela georreferência", () => {
  it("coloca a origem da referência onde as coordenadas UTM coincidem", () => {
    const hostDocument: CadDocument = {
      ...host([xrefA]),
      units: "m",
      georeference: { datum: "SIRGAS2000", zone: 23, hemisphere: "S", originEasting: 333000, originNorthing: 7394000 }
    };
    const sourceDocument: CadDocument = {
      ...source([]),
      units: "m",
      georeference: { datum: "SIRGAS2000", zone: 23, hemisphere: "S", originEasting: 333100, originNorthing: 7394050 }
    };
    const placement = xrefPlacementByGeoreference(hostDocument, sourceDocument)!;

    // A origem da referência está 100 m a leste e 50 m ao norte da do desenho (Y do desenho cresce para baixo).
    expect(placement.position.x).toBeCloseTo(100, 6);
    expect(placement.position.y).toBeCloseTo(-50, 6);
    expect(placement.rotation).toBeCloseTo(0, 9);
    expect(placement.scale).toBeCloseTo(1, 9);
    expect(xrefPlacementByGeoreference(hostDocument, source([]))).toBeNull();
  });

  it("compensa o datum e o giro da quadrícula", () => {
    const hostDocument: CadDocument = {
      ...host([xrefA]),
      units: "m",
      georeference: { datum: "SIRGAS2000", zone: 23, hemisphere: "S", originEasting: 333000, originNorthing: 7394000 }
    };
    const sourceDocument: CadDocument = {
      ...source([]),
      units: "m",
      georeference: { datum: "SAD69", zone: 23, hemisphere: "S", originEasting: 333000, originNorthing: 7394000 }
    };
    const placement = xrefPlacementByGeoreference(hostDocument, sourceDocument)!;

    // SAD 69 → SIRGAS 2000 desloca algumas dezenas de metros no mesmo fuso (ver MVP 6.1.1).
    expect(Math.hypot(placement.position.x, placement.position.y)).toBeGreaterThan(20);
    expect(Math.hypot(placement.position.x, placement.position.y)).toBeLessThan(80);
    expect(Math.abs(placement.rotation)).toBeLessThan(1e-4);
  });
});
