import { describe, expect, it } from "vitest";
import {
  ApplyDocumentTemplateCommand,
  CommandHistory,
  NBR_LINE_WIDTHS_MM,
  PLOT_SCALES,
  ReplaceDocumentCommand,
  TEMPLATE_CATALOG,
  applyTemplateToDocument,
  createDocumentFromTemplate,
  createEmptyDocument,
  extractTemplateFromDocument,
  findCatalogTemplate,
  isLineType,
  plotScaleLabel,
  scaleDimensionStyle,
  summarizeTemplate,
  templateProblems,
  thicknessToMillimeters,
  type CadDocument,
  type DocumentTemplate
} from "./index";

const small: DocumentTemplate = {
  id: "t",
  name: "Pequeno",
  description: "",
  discipline: "general",
  standards: [],
  units: "mm",
  displayUnit: "cm",
  layers: [
    { name: "PAREDES", color: "#ff0000", lineThickness: 2.8 },
    { name: "EIXOS", color: "#00ffff", lineType: "center", lineThickness: 1 }
  ],
  activeLayerName: "PAREDES",
  dimensionStyles: [{ id: "s1", name: "ABNT 2,5", textHeight: 2.5, arrowSize: 2.5, extensionOffset: 1, extensionOvershoot: 2, precision: 0, unitSuffix: "", arrowType: "tick" }],
  activeDimensionStyleId: "s1",
  plotScale: 50
};

describe("catálogo de templates", () => {
  it("todos são válidos, únicos e usam só espessuras da NBR 8403 e tipos de linha conhecidos", () => {
    const ids = new Set<string>();

    for (const template of TEMPLATE_CATALOG) {
      expect(ids.has(template.id)).toBe(false);
      ids.add(template.id);
      expect(templateProblems(template)).toEqual([]);
      expect(template.layers.length).toBeGreaterThanOrEqual(10);
      expect(template.standards.some((standard) => standard.includes("8403"))).toBe(true);

      for (const item of template.layers) {
        expect(/^#[0-9a-f]{6}$/i.test(item.color)).toBe(true);
        expect(isLineType(item.lineType ?? "solid")).toBe(true);
        expect(NBR_LINE_WIDTHS_MM).toContain(thicknessToMillimeters(item.lineThickness ?? 1));
      }
    }

    expect(TEMPLATE_CATALOG.map((template) => template.discipline).sort()).toEqual(["civil", "electrical", "general", "hydraulic", "mechanical"]);
    expect(findCatalogTemplate("abnt-eletrica")?.name).toBe("Elétrica");
    expect(findCatalogTemplate("nao-existe")).toBeUndefined();
  });

  it("as cotas seguem a NBR 10126 (texto de 2,5 e 3,5 mm no papel)", () => {
    for (const template of TEMPLATE_CATALOG) {
      expect(template.dimensionStyles.map((style) => style.textHeight)).toEqual([2.5, 3.5]);
      expect(template.dimensionStyles.every((style) => style.extensionOvershoot === 2 && style.extensionOffset === 1)).toBe(true);
    }
  });

  it("o resumo conta camadas, estilos e o que usa de linha", () => {
    const summary = summarizeTemplate(findCatalogTemplate("abnt-mecanica")!);
    expect(summary.layerCount).toBeGreaterThan(10);
    expect(summary.lineTypes).toEqual(expect.arrayContaining(["solid", "hidden", "center", "dashdot"]));
    expect(summary.lineWidthsMm).toEqual(expect.arrayContaining([0.13, 0.25, 0.5, 0.7]));
  });
});

describe("escala de plotagem", () => {
  it("multiplica os tamanhos do papel e o inverso devolve o original", () => {
    const style = small.dimensionStyles[0]!;
    const scaled = scaleDimensionStyle(style, 50);
    expect(scaled).toMatchObject({ textHeight: 125, arrowSize: 125, extensionOffset: 50, extensionOvershoot: 100 });
    expect(scaleDimensionStyle(scaled, 1 / 50)).toMatchObject({ textHeight: 2.5, extensionOvershoot: 2 });
    expect(scaleDimensionStyle(style, 0)).toBe(style);
    expect(scaleDimensionStyle(style, Number.NaN)).toBe(style);
  });

  it("rotula as escalas", () => {
    expect(plotScaleLabel(50)).toBe("1:50");
    expect(plotScaleLabel(0.5)).toBe("2:1");
    expect(plotScaleLabel(37)).toBe("1:37");
    expect(plotScaleLabel(0.25)).toBe("4:1");
    expect(PLOT_SCALES.some((scale) => scale.label === "1:100")).toBe(true);
  });
});

describe("desenho novo a partir do template", () => {
  it("traz camada 0, as camadas do template, unidades, ativos e estilos escalados", () => {
    const document = createDocumentFromTemplate(small, { id: "doc_a" });

    expect(document.id).toBe("doc_a");
    expect(document.entities).toEqual([]);
    expect(document.displayUnit).toBe("cm");
    expect(document.layers.map((layer) => layer.name)).toEqual(["0", "PAREDES", "EIXOS"]);
    expect(document.layers[1]).toMatchObject({ color: "#ff0000", lineThickness: 2.8, order: 1 });
    expect("lineType" in document.layers[1]!).toBe(false);
    expect(document.layers[2]).toMatchObject({ lineType: "center", lineThickness: 1 });
    expect(document.activeLayerId).toBe(document.layers[1]!.id);
    expect(document.dimensionStyles).toHaveLength(1);
    expect(document.dimensionStyles[0]).toMatchObject({ name: "ABNT 2,5", textHeight: 125, isDefault: true });
    expect(document.activeDimensionStyleId).toBe(document.dimensionStyles[0]!.id);
  });

  it("a escala escolhida vence a do template", () => {
    expect(createDocumentFromTemplate(small, { id: "d", plotScale: 100 }).dimensionStyles[0]!.textHeight).toBe(250);
    expect(createDocumentFromTemplate(small, { id: "d", plotScale: 1 }).dimensionStyles[0]!.textHeight).toBe(2.5);
  });

  it("sem estilos de cota no template mantém o estilo padrão do kernel", () => {
    const document = createDocumentFromTemplate({ ...small, dimensionStyles: [], activeDimensionStyleId: "" }, { id: "d" });
    expect(document.dimensionStyles.map((style) => style.id)).toEqual(["dimstyle_standard"]);
    expect(document.activeDimensionStyleId).toBe("dimstyle_standard");
  });

  it("cada template do catálogo gera um documento coerente", () => {
    for (const template of TEMPLATE_CATALOG) {
      const document = createDocumentFromTemplate(template, { id: "d" });
      expect(document.layers.length).toBe(template.layers.length + 1);
      expect(new Set(document.layers.map((layer) => layer.id)).size).toBe(document.layers.length);
      expect(document.layers.some((layer) => layer.id === document.activeLayerId)).toBe(true);
      expect(document.dimensionStyles.some((style) => style.id === document.activeDimensionStyleId)).toBe(true);
    }
  });
});

describe("aplicar o template a um desenho existente", () => {
  const existing = (): CadDocument => ({
    ...createEmptyDocument("d"),
    layers: [
      { id: "layer_0", name: "Layer 0", color: "#ffffff", visible: true, locked: false, order: 0 },
      { id: "layer_x", name: "paredes", color: "#123456", visible: false, locked: true, order: 1, lineType: "dashed" }
    ],
    entities: [{ id: "e1", layerId: "layer_x", type: "line", start: { x: 0, y: 0 }, end: { x: 5, y: 5 } }] as CadDocument["entities"]
  });

  it("atualiza o que tem o mesmo nome (sem diferenciar caixa), mantém a visibilidade e acrescenta o resto", () => {
    const { document, report } = applyTemplateToDocument(existing(), small);

    expect(report.updatedLayers).toEqual(["paredes"]);
    expect(report.addedLayers).toEqual(["EIXOS"]);
    expect(document.layers[1]).toMatchObject({ id: "layer_x", color: "#ff0000", visible: false, locked: true, lineThickness: 2.8 });
    // O tipo próprio da camada some quando o template não define um.
    expect("lineType" in document.layers[1]!).toBe(false);
    expect(document.layers[2]).toMatchObject({ name: "EIXOS", lineType: "center" });
    expect(document.entities).toEqual(existing().entities);
    expect(document.dimensionStyles.map((style) => style.name)).toEqual(["Standard", "ABNT 2,5"]);
    expect(document.activeDimensionStyleId).toBe(document.dimensionStyles[1]!.id);
    expect(document.units).toBe("mm");
    expect(document.displayUnit).toBeUndefined();
  });

  it("'keep' preserva o que já existe", () => {
    const { document, report } = applyTemplateToDocument(existing(), small, { existing: "keep" });
    expect(report.keptLayers).toEqual(["paredes"]);
    expect(document.layers[1]).toEqual(existing().layers[1]);
  });

  it("aplica unidades e camada ativa só se pedido, e honra a escala", () => {
    const { document } = applyTemplateToDocument(existing(), small, { applyUnits: true, activateLayer: true, plotScale: 20, activateDimensionStyle: false });
    expect(document.displayUnit).toBe("cm");
    expect(document.activeLayerId).toBe("layer_x");
    expect(document.activeDimensionStyleId).toBe("dimstyle_standard");
    expect(document.dimensionStyles[1]!.textHeight).toBe(50);
  });

  it("a camada 0 do template atualiza layer_0", () => {
    const template = { ...small, layers: [{ name: "0", color: "#00ff00" }] };
    const { document, report } = applyTemplateToDocument(existing(), template);
    expect(report.updatedLayers).toEqual(["Layer 0"]);
    expect(document.layers[0]).toMatchObject({ id: "layer_0", color: "#00ff00" });
  });

  it("o comando é um único desfazer exato (e refaz)", () => {
    const base = existing();
    const history = new CommandHistory(base);
    const command = new ApplyDocumentTemplateCommand(small, { applyUnits: true });

    history.execute(command);
    expect(history.currentDocument.layers).toHaveLength(3);
    expect(command.report?.addedLayers).toEqual(["EIXOS"]);

    history.undo();
    expect(history.currentDocument).toEqual(base);

    history.redo();
    expect(history.currentDocument.layers).toHaveLength(3);
    expect(history.currentDocument.displayUnit).toBe("cm");
  });
});

describe("extrair template do desenho", () => {
  it("volta para mm de papel e a ida e volta preserva camadas e estilos", () => {
    const document = createDocumentFromTemplate(small, { id: "d", plotScale: 50 });
    const extracted = extractTemplateFromDocument(document, { id: "x", name: "Meu", discipline: "civil", plotScale: 50 });

    expect(extracted.plotScale).toBe(50);
    expect(extracted.discipline).toBe("civil");
    expect(extracted.layers.map((layer) => layer.name)).toEqual(["PAREDES", "EIXOS"]);
    expect(extracted.dimensionStyles[0]).toMatchObject({ textHeight: 2.5, arrowSize: 2.5, extensionOvershoot: 2 });
    expect(extracted.activeLayerName).toBe("PAREDES");
    expect(templateProblems(extracted)).toEqual([]);

    const again = createDocumentFromTemplate(extracted, { id: "d2" });
    expect(again.layers.map((layer) => [layer.name, layer.color, layer.lineType, layer.lineThickness])).toEqual(document.layers.map((layer) => [layer.name, layer.color, layer.lineType, layer.lineThickness]));
    expect(again.dimensionStyles[0]!.textHeight).toBe(125);
  });

  it("detecta problemas estruturais", () => {
    const bad: DocumentTemplate = { ...small, layers: [{ name: "A", color: "#fff" }, { name: "a", color: "#fff" }, { name: " ", color: "#fff" }], activeDimensionStyleId: "nao" };
    expect(templateProblems(bad).length).toBe(4);
  });
});

describe("troca do desenho inteiro", () => {
  it("desfaz e refaz o desenho completo", () => {
    const before: CadDocument = { ...createEmptyDocument("antes"), entities: [{ id: "e", layerId: "layer_0", type: "line", start: { x: 0, y: 0 }, end: { x: 1, y: 1 } }] as CadDocument["entities"] };
    const history = new CommandHistory(before);
    const next = createDocumentFromTemplate(small, { id: "depois" });

    history.execute(new ReplaceDocumentCommand(next));
    expect(history.currentDocument).toBe(next);
    history.undo();
    expect(history.currentDocument).toBe(before);
    history.redo();
    expect(history.currentDocument.id).toBe("depois");
  });

  describe("folha (moldura e selo)", () => {
    const civil = findCatalogTemplate("abnt-civil-arquitetura")!;

    it("todo template do catálogo traz uma folha válida", () => {
      for (const template of TEMPLATE_CATALOG) {
        expect(template.sheet, template.id).toBeDefined();
        expect(templateProblems(template), template.id).toEqual([]);
      }
    });

    it("o desenho novo já vem com a folha na escala do template e a legenda preenchida", () => {
      const document = createDocumentFromTemplate(civil, { id: "novo", plotScale: 100 });
      const sheet = document.entities.find((entity) => entity.type === "block");

      expect(document.entities).toHaveLength(1);
      expect(sheet).toMatchObject({ blockName: "FOLHA_A1_H_R3_L2", scaleX: 100, scaleY: 100 });
      expect(sheet?.type === "block" && sheet.attributes?.ESCALA?.value).toBe("1:100");
      expect(sheet?.type === "block" && sheet.attributes?.DISCIPLINA?.value).toBe("Civil e arquitetura");
    });

    it("pode criar o desenho sem a folha", () => {
      const document = createDocumentFromTemplate(civil, { id: "novo", insertSheet: false });

      expect(document.entities).toHaveLength(0);
      expect(document.blocks ?? []).toHaveLength(0);
    });

    it("aplicar ao desenho só insere a folha se pedido, e um desfazer devolve tudo", () => {
      const base = createEmptyDocument("d");
      const history = new CommandHistory(base);

      history.execute(new ApplyDocumentTemplateCommand(civil, {}));
      expect(history.currentDocument.entities).toHaveLength(0);

      history.execute(new ApplyDocumentTemplateCommand(civil, { insertSheet: true, sheetId: "folha_x", sheetFields: { TITULO: "Térreo" } }));
      const withSheet = history.currentDocument;
      expect(withSheet.entities).toHaveLength(1);
      expect(withSheet.blocks).toHaveLength(1);

      history.undo();
      expect(history.currentDocument.entities).toHaveLength(0);
      expect(history.currentDocument.blocks ?? []).toHaveLength(0);
      history.redo();
      expect(history.currentDocument.entities).toHaveLength(1);
    });

    it("extrai a folha do desenho com os campos fixos do escritório, sem os do desenho", () => {
      const document = createDocumentFromTemplate(civil, { id: "d", sheetFields: { EMPRESA: "Nexo", TITULO: "Térreo", PROJETO: "Casa" } });
      const extracted = extractTemplateFromDocument(document, { id: "x", name: "Meu", includeSheet: true, plotScale: 50 });

      expect(extracted.sheet).toEqual({ format: "A1", orientation: "landscape", revisionRows: 3, fields: { EMPRESA: "Nexo", DISCIPLINA: "Civil e arquitetura" } });
      expect(extractTemplateFromDocument(document, { id: "y", name: "Sem" }).sheet).toBeUndefined();
    });

    it("a folha do template leva as marcas de dobra e as medidas voltam ao extrair", () => {
      const withFold = { ...civil, sheet: { ...civil.sheet!, fold: { vertical: 190, horizontal: 297, corner: 0 } } };
      const document = createDocumentFromTemplate(withFold, { id: "d" });

      expect(document.blocks?.[0]?.name).toBe("FOLHA_A1_H_R3_D190X297C0_L2");
      expect(extractTemplateFromDocument(document, { id: "x", name: "N", includeSheet: true }).sheet?.fold).toEqual({ vertical: 190, horizontal: 297, corner: 0 });
    });

    it("criar o desenho numera a folha como 1/1 e aplicar a um desenho com folhas renumera todas", () => {
      const first = createDocumentFromTemplate(civil, { id: "d" });
      const ref = (document: CadDocument) => document.entities.flatMap((entity) => (entity.type === "block" ? [entity.attributes?.FOLHA?.value] : []));

      expect(ref(first)).toEqual(["1/1"]);

      const applied = applyTemplateToDocument(first, civil, { insertSheet: true, sheetId: "segunda" }).document;
      expect([...ref(applied)].sort()).toEqual(["1/2", "2/2"]);

      const manual = applyTemplateToDocument(first, civil, { insertSheet: true, sheetId: "terceira", sheetNumbering: false, sheetFields: { FOLHA: "9/9" } }).document;
      expect(ref(manual)).toEqual(["1/1", "9/9"]);
    });
  });
});
