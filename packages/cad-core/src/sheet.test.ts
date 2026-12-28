import { describe, expect, it } from "vitest";
import { CommandHistory, createLayout, createEmptyDocument, entityBoundingBox, expandBlockReference, referenceAttributes } from "./index";
import { NumberSheetsCommand, SHEET_FIELDS, listSheets, numberSheets, sheetIndex, defaultSheetFold, findSheetReference, normalizeSheetFold, parseSheetBlockName, sheetFoldMarks, SHEET_FORMATS, SHEET_LEGEND_HEIGHT, InsertSheetCommand, addSheetToDocument, createSheetDefinition, UpdateSheetFieldsCommand, UpgradeSheetsCommand, sheetSummary, sheetBlockName, sheetFrameArea, sheetSize } from "./sheet";

describe("folha de desenho", () => {
  it("usa as medidas dos formatos A0 a A4 nas duas orientações", () => {
    expect(SHEET_FORMATS.map((format) => [format.id, format.long, format.short])).toEqual([["A0", 1189, 841], ["A1", 841, 594], ["A2", 594, 420], ["A3", 420, 297], ["A4", 297, 210]]);
    expect(sheetSize({ format: "A3", orientation: "landscape" })).toEqual({ width: 420, height: 297 });
    expect(sheetSize({ format: "A3", orientation: "portrait" })).toEqual({ width: 297, height: 420 });
  });

  it("deixa margem de 25 mm à esquerda e 10 mm (A0/A1) ou 7 mm nas demais", () => {
    expect(sheetFrameArea({ format: "A1", orientation: "landscape" })).toEqual({ left: 25, bottom: 10, width: 841 - 35, height: 594 - 20 });
    expect(sheetFrameArea({ format: "A4", orientation: "portrait" })).toEqual({ left: 25, bottom: 7, width: 210 - 32, height: 297 - 14 });
  });

  it("gera um bloco com um atributo para cada campo da legenda", () => {
    const definition = createSheetDefinition({ format: "A1", orientation: "landscape" });
    const tags = definition.entities.flatMap((entity) => (entity.type === "text" && entity.attribute !== undefined ? [entity.attribute.tag] : []));

    expect(tags).toEqual(SHEET_FIELDS.map((field) => field.tag).sort((a, b) => tags.indexOf(a) - tags.indexOf(b)));
    expect(new Set(tags).size).toBe(tags.length);
    expect(SHEET_FIELDS.every((field) => tags.includes(field.tag))).toBe(true);
  });

  it("mantém moldura e legenda dentro da folha", () => {
    for (const format of SHEET_FORMATS) {
      for (const orientation of ["landscape", "portrait"] as const) {
        const options = { format: format.id, orientation, revisionRows: 4 } as const;
        const { width, height } = sheetSize(options);
        const definition = createSheetDefinition(options);
        const sheet = { ...createEmptyDocument("x"), entities: definition.entities };
        const boxes = definition.entities.map((entity) => entityBoundingBox(entity, undefined, sheet)).filter((box) => box !== null);

        expect(boxes.length).toBeGreaterThan(0);
        for (const box of boxes) {
          expect(box!.minX).toBeGreaterThanOrEqual(-0.5);
          expect(box!.minY).toBeGreaterThanOrEqual(-0.5);
          expect(box!.maxX).toBeLessThanOrEqual(width + 0.5);
          expect(box!.maxY).toBeLessThanOrEqual(height + 0.5);
        }
      }
    }
  });

  it("a legenda tem 178 mm de largura (175 mm no A4) e fica no canto inferior direito", () => {
    const a1 = createSheetDefinition({ format: "A1", orientation: "landscape" });
    const a4 = createSheetDefinition({ format: "A4", orientation: "landscape" });
    const legend = (definition: typeof a1, width: number) => definition.entities.find((entity) => entity.type === "rectangle" && Math.abs(entity.width - width) < 1e-9 && Math.abs(entity.height - SHEET_LEGEND_HEIGHT) < 1e-9);

    expect(legend(a1, 178)).toMatchObject({ x: 841 - 10 - 178, y: 594 - 10 - SHEET_LEGEND_HEIGHT });
    expect(legend(a4, 175)).toMatchObject({ x: 297 - 7 - 175, y: 210 - 7 - SHEET_LEGEND_HEIGHT });
  });

  it("a tabela de revisões acrescenta atributos REV_n, DATA_n, DESC_n e POR_n", () => {
    const definition = createSheetDefinition({ format: "A2", orientation: "landscape", revisionRows: 3 });
    const tags = definition.entities.flatMap((entity) => (entity.type === "text" && entity.attribute !== undefined ? [entity.attribute.tag] : []));

    expect(tags).toEqual(expect.arrayContaining(["REV_1", "DATA_2", "DESC_3", "POR_1"]));
    expect(tags).not.toContain("REV_4");
    expect(sheetBlockName({ format: "A2", orientation: "landscape", revisionRows: 3 })).toBe("FOLHA_A2_H_R3_L2");
    expect(sheetBlockName({ format: "A2", orientation: "portrait" })).toBe("FOLHA_A2_V_L2");
  });

  it("insere a folha na escala de plotagem com camadas, definição e campos preenchidos", () => {
    const base = createEmptyDocument("d");
    const { document, referenceId } = addSheetToDocument(base, { id: "folha1", format: "A1", orientation: "landscape", plotScale: 50, fields: { TITULO: "Planta baixa", ESCALA: "1:50" } });
    const reference = document.entities.find((entity) => entity.id === referenceId);

    expect(reference).toMatchObject({ type: "block", scaleX: 50, scaleY: 50, position: { x: 0, y: 0 } });
    expect(document.layers.map((layer) => layer.name)).toEqual(expect.arrayContaining(["MOLDURA", "TEXTOS"]));
    expect(document.blocks?.map((block) => block.name)).toEqual(["FOLHA_A1_H_L2"]);
    expect(reference?.type === "block" && reference.attributes?.TITULO?.value).toBe("Planta baixa");
    expect(reference?.type === "block" && reference.attributes?.CLIENTE?.value).toBe("");

    const rows = referenceAttributes(document.blocks, reference as never);
    expect(rows.length).toBe(SHEET_FIELDS.length);

    const expanded = expandBlockReference(document.blocks, reference as never, document);
    const maxX = Math.max(...expanded.map((entity) => entityBoundingBox(entity, undefined, document)?.maxX ?? 0));
    expect(maxX).toBeCloseTo(841 * 50, 3);
  });

  it("considera a unidade do desenho (folha em mm, desenho em cm)", () => {
    const base = { ...createEmptyDocument("d"), units: "cm" as const };
    const { document } = addSheetToDocument(base, { id: "f", format: "A3", orientation: "landscape", plotScale: 100 });
    const reference = document.entities[0];

    expect(reference).toMatchObject({ scaleX: 10, scaleY: 10 });
  });

  it("reaproveita a definição e as camadas já existentes", () => {
    const first = addSheetToDocument(createEmptyDocument("d"), { id: "a", format: "A4", orientation: "portrait" });
    const second = addSheetToDocument(first.document, { id: "b", format: "A4", orientation: "portrait", position: { x: 500, y: 0 } });

    expect(second.document.blocks).toHaveLength(1);
    expect(second.document.layers.filter((layer) => layer.name === "MOLDURA")).toHaveLength(1);
    expect(second.document.entities).toHaveLength(2);
  });

  it("usa a camada do desenho que já tem o nome MOLDURA com outro id", () => {
    const base = createEmptyDocument("d");
    const document = { ...base, layers: [...base.layers, { id: "layer_x", name: "moldura", color: "#ff0000", visible: true, locked: false, order: 1 }] };
    const result = addSheetToDocument(document, { id: "f", format: "A4", orientation: "landscape" });

    expect(result.document.layers.filter((layer) => layer.name.toLowerCase() === "moldura")).toHaveLength(1);
    expect(result.document.entities[0]?.layerId).toBe("layer_x");
    expect(result.document.blocks?.[0]?.entities.some((entity) => entity.layerId === "layer_x")).toBe(true);
  });

  it("InsertSheetCommand desfaz e refaz por inteiro", () => {
    const history = new CommandHistory(createEmptyDocument("d"));
    history.execute(new InsertSheetCommand({ id: "f", format: "A2", orientation: "landscape", plotScale: 20 }));

    expect(history.currentDocument.entities).toHaveLength(1);
    expect(history.currentDocument.blocks).toHaveLength(1);

    history.undo();
    expect(history.currentDocument.entities).toHaveLength(0);
    expect(history.currentDocument.blocks ?? []).toHaveLength(0);
    expect(history.currentDocument.layers.map((layer) => layer.name)).toEqual(["Layer 0"]);

    history.redo();
    expect(history.currentDocument.entities).toHaveLength(1);
  });

  describe("marcas de dobra", () => {
    const fold = { vertical: 185, horizontal: 297, corner: 25 };

    it("A4 não tem marcas, mesmo se pedidas", () => {
      expect(sheetFoldMarks({ format: "A4", orientation: "portrait", fold })).toBeNull();
      expect(normalizeSheetFold("A4", fold)).toBeUndefined();
      expect(sheetBlockName({ format: "A4", orientation: "portrait", fold })).toBe("FOLHA_A4_V_L2");
    });

    it("dobras verticais de 185 mm a partir da direita e horizontais de 297 mm a partir de baixo", () => {
      expect(sheetFoldMarks({ format: "A1", orientation: "landscape", fold })).toEqual({ verticalFromRight: [185, 370, 555, 740], horizontalFromBottom: [297], corner: 25 });
      expect(sheetFoldMarks({ format: "A3", orientation: "landscape", fold: { ...fold, corner: 0 } })).toEqual({ verticalFromRight: [185, 370], horizontalFromBottom: [], corner: 0 });
      expect(sheetFoldMarks({ format: "A0", orientation: "portrait", fold })?.horizontalFromBottom).toEqual([297, 594, 891]);
    });

    it("o padrão do formato leva o canto dobrado só em A0, A1 e A2", () => {
      expect(["A0", "A1", "A2", "A3"].map((format) => defaultSheetFold(format as "A0").corner)).toEqual([25, 25, 25, 0]);
    });

    it("limita e arredonda as medidas", () => {
      expect(normalizeSheetFold("A1", { vertical: 10, horizontal: 999.6, corner: -3 })).toEqual({ vertical: 50, horizontal: 400, corner: 0 });
      expect(normalizeSheetFold("A1", { vertical: Number.NaN, horizontal: 297.4, corner: 25 })).toEqual({ vertical: 185, horizontal: 297, corner: 25 });
    });

    it("o nome da definição carrega as medidas e volta no parse", () => {
      const options = { format: "A2", orientation: "landscape", revisionRows: 2, fold: { vertical: 190, horizontal: 297, corner: 0 } } as const;
      const name = sheetBlockName(options);

      expect(name).toBe("FOLHA_A2_H_R2_D190X297C0_L2");
      expect(parseSheetBlockName(name)).toEqual(options);
      expect(parseSheetBlockName("FOLHA_A1_H")).toEqual({ format: "A1", orientation: "landscape" });
    });

    it("desenha traços nas bordas, a diagonal tracejada e continua dentro da folha", () => {
      const plain = createSheetDefinition({ format: "A1", orientation: "landscape" });
      const folded = createSheetDefinition({ format: "A1", orientation: "landscape", fold });
      const extra = folded.entities.length - plain.entities.length;

      // 4 dobras verticais × 2 traços + 1 horizontal × 2 traços + 1 diagonal.
      expect(extra).toBe(4 * 2 + 1 * 2 + 1);
      expect(folded.entities.filter((entity) => entity.lineType === "dashed")).toHaveLength(1);

      const sheet = { ...createEmptyDocument("x"), entities: folded.entities };
      for (const entity of folded.entities) {
        const box = entityBoundingBox(entity, undefined, sheet);
        expect(box!.minX).toBeGreaterThanOrEqual(-1e-9);
        expect(box!.minY).toBeGreaterThanOrEqual(-1e-9);
        expect(box!.maxX).toBeLessThanOrEqual(841 + 1e-9);
        expect(box!.maxY).toBeLessThanOrEqual(594 + 1e-9);
      }
    });

    it("insere a folha com dobra e o findSheetReference devolve as medidas", () => {
      const { document } = addSheetToDocument(createEmptyDocument("d"), { id: "f", format: "A2", orientation: "landscape", fold });
      const found = findSheetReference(document);

      expect(found?.options.fold).toEqual(fold);
      expect(document.blocks?.[0]?.name).toBe("FOLHA_A2_H_D185X297C25_L2");
    });
  });

  describe("numeração das folhas", () => {
    // Três folhas A3: duas na linha de cima (a da direita foi inserida primeiro) e uma embaixo.
    const build = () => {
      let document = createEmptyDocument("d");
      const place = (id: string, x: number, y: number, title: string) => {
        document = addSheetToDocument(document, { id, format: "A3", orientation: "landscape", position: { x, y }, numbering: false, fields: { TITULO: title } }).document;
      };
      place("direita", 1000, 0, "Direita");
      place("esquerda", 0, 0, "Esquerda");
      place("baixo", 0, 600, "Baixo");
      return document;
    };
    const labels = (document: ReturnType<typeof build>, key = "FOLHA") =>
      document.entities.flatMap((entity) => (entity.type === "block" ? [[entity.id, entity.attributes?.[key]?.value]] : []));

    it("ordena pela posição: linhas de cima para baixo, da esquerda para a direita", () => {
      expect(listSheets(build()).map((sheet) => sheet.id)).toEqual(["esquerda", "direita", "baixo"]);
      expect(listSheets(build(), "document").map((sheet) => sheet.id)).toEqual(["direita", "esquerda", "baixo"]);
    });

    it("numera n/N pela ordem de leitura", () => {
      const { document, count, changed } = numberSheets(build());

      expect(count).toBe(3);
      expect(changed).toBe(3);
      expect(Object.fromEntries(labels(document))).toEqual({ esquerda: "1/3", direita: "2/3", baixo: "3/3" });
    });

    it("aceita número inicial, formato só n, ordem do documento e prefixo do desenho", () => {
      const { document } = numberSheets(build(), { start: 5, format: "n", order: "document", drawingPrefix: "ARQ-" });

      expect(Object.fromEntries(labels(document))).toEqual({ direita: "5", esquerda: "6", baixo: "7" });
      expect(Object.fromEntries(labels(document, "DESENHO"))).toEqual({ direita: "ARQ-05", esquerda: "ARQ-06", baixo: "ARQ-07" });
      expect(Object.fromEntries(labels(numberSheets(build(), { start: 5 }).document))).toEqual({ esquerda: "5/7", direita: "6/7", baixo: "7/7" });
    });

    it("não mexe no resto da legenda e é idempotente", () => {
      const first = numberSheets(build()).document;
      const second = numberSheets(first);

      expect(second.changed).toBe(0);
      expect(second.document).toBe(first);
      expect(Object.fromEntries(labels(first, "TITULO"))).toEqual({ direita: "Direita", esquerda: "Esquerda", baixo: "Baixo" });
    });

    it("o índice marca como desatualizada a folha que mudou de lugar ou foi apagada", () => {
      const numbered = numberSheets(build()).document;
      expect(sheetIndex(numbered).every((row) => !row.stale)).toBe(true);

      const withoutOne = { ...numbered, entities: numbered.entities.filter((entity) => entity.id !== "esquerda") };
      const rows = sheetIndex(withoutOne);

      expect(rows.map((row) => [row.id, row.expectedLabel, row.currentLabel, row.stale])).toEqual([["direita", "1/2", "2/3", true], ["baixo", "2/2", "3/3", true]]);
    });

    it("inserir uma folha já renumera todas; numbering: false mantém o campo informado", () => {
      const numbered = numberSheets(build()).document;
      const added = addSheetToDocument(numbered, { id: "nova", format: "A3", orientation: "landscape", position: { x: 2000, y: 0 } }).document;

      expect(Object.fromEntries(labels(added))).toEqual({ esquerda: "1/4", direita: "2/4", baixo: "4/4", nova: "3/4" });

      const manual = addSheetToDocument(createEmptyDocument("d"), { id: "x", format: "A3", orientation: "landscape", numbering: false, fields: { FOLHA: "7/9" } }).document;
      expect(labels(manual as never)).toEqual([["x", "7/9"]]);
    });

    it("NumberSheetsCommand desfaz e refaz", () => {
      const history = new CommandHistory(build());
      const command = new NumberSheetsCommand({ drawingPrefix: "E-" });

      history.execute(command);
      expect(command.result).toEqual({ count: 3, changed: 3 });
      expect(Object.fromEntries(labels(history.currentDocument as never))).toEqual({ esquerda: "1/3", direita: "2/3", baixo: "3/3" });

      history.undo();
      expect(labels(history.currentDocument as never).every(([, value]) => value === "")).toBe(true);
      history.redo();
      expect(Object.fromEntries(labels(history.currentDocument as never, "DESENHO"))).toEqual({ esquerda: "E-01", direita: "E-02", baixo: "E-03" });
    });

    it("desenho sem folhas não muda", () => {
      const base = createEmptyDocument("d");

      expect(numberSheets(base)).toEqual({ document: base, count: 0, changed: 0 });
      expect(sheetIndex(base)).toEqual([]);
    });
  });
});

describe("carimbo: responsável técnico, local, unidade e projeção", () => {
  const tagsOf = (definition: ReturnType<typeof createSheetDefinition>) => definition.entities.flatMap((entity) => (entity.type === "text" && entity.attribute !== undefined ? [entity.attribute.tag] : []));
  const valueOf = (entity: unknown, tag: string) => (entity as { attributes?: Record<string, { value?: string }> }).attributes?.[tag]?.value;

  // Uma folha como as de antes: definição sem o sufixo e sem os campos novos.
  const oldSheetDocument = () => {
    const current = createSheetDefinition({ format: "A3", orientation: "landscape" });
    const added = ["LOCAL", "UNIDADE", "REGISTRO", "ART"];
    const old = { ...current, name: "FOLHA_A3_H", entities: current.entities.filter((entity) => !(entity.type === "text" && entity.attribute !== undefined && added.includes(entity.attribute.tag))) };
    const inserted = addSheetToDocument({ ...createEmptyDocument("d"), units: "m" as const }, { id: "s", format: "A3", orientation: "landscape", fields: { TITULO: "Planta" }, numbering: false }).document;
    const reference = inserted.entities[0] as never as { attributes: Record<string, unknown> };
    const attributes = Object.fromEntries(Object.entries(reference.attributes).filter(([tag]) => !added.includes(tag)));
    return { ...inserted, blocks: [old], entities: [{ ...(inserted.entities[0] as object), blockName: "FOLHA_A3_H", attributes: { ...attributes, TITULO: { value: "Planta", color: "#ff0000", position: { x: 1, y: 1 } } } } as never] };
  };

  it("traz os campos do responsável técnico, o local e a unidade do desenho", () => {
    const tags = tagsOf(createSheetDefinition({ format: "A1", orientation: "landscape" }));
    expect(tags).toEqual(expect.arrayContaining(["LOCAL", "UNIDADE", "REGISTRO", "ART", "RESPONSAVEL"]));

    const inserted = addSheetToDocument({ ...createEmptyDocument("d"), units: "cm" as const, displayUnit: "m" as const }, { id: "s", format: "A1", orientation: "landscape" }).document;
    expect(valueOf(inserted.entities[0], "UNIDADE")).toBe("m");
  });

  it("o símbolo de projeção muda o nome da definição e a ordem cone/círculos", () => {
    const circleX = (projection: "first" | "third") => {
      const definition = createSheetDefinition({ format: "A2", orientation: "landscape", projection });
      const circle = definition.entities.find((entity) => entity.type === "circle")!;
      const cone = definition.entities.filter((entity) => entity.type === "line" && entity.lineType === undefined && Math.abs(entity.start.x - entity.end.x) < 1e-9 && Math.abs(Math.abs(entity.end.y - entity.start.y) - 5.5) < 1e-9)[0]!;
      return circle.type === "circle" && cone.type === "line" ? circle.center.x - cone.start.x : 0;
    };

    expect(circleX("first")).toBeGreaterThan(0);
    expect(circleX("third")).toBeLessThan(0);
    expect(sheetBlockName({ format: "A2", orientation: "landscape", projection: "third" })).toBe("FOLHA_A2_H_P3_L2");
    expect(parseSheetBlockName("FOLHA_A2_H_P3_L2")).toEqual({ format: "A2", orientation: "landscape", projection: "third" });
    expect(createSheetDefinition({ format: "A2", orientation: "landscape" }).entities.some((entity) => entity.type === "circle")).toBe(false);
  });

  it("grava os campos em todas as folhas, do modelo e dos layouts, com um desfazer", () => {
    const model = addSheetToDocument(createEmptyDocument("d"), { id: "a", format: "A3", orientation: "landscape", fields: { TITULO: "Um" } }).document;
    const created = createLayout(model, { id: "l1", name: "Prancha", format: "A3", orientation: "landscape", sheet: {} });
    const document = { ...created.document, layouts: [created.layout] };
    const history = new CommandHistory(document);
    const command = new UpdateSheetFieldsCommand({ REGISTRO: "CREA-SP 123456", ART: "2026/1" });
    const next = history.execute(command);

    expect(command.changed).toBe(2);
    expect(valueOf(next.entities[0], "REGISTRO")).toBe("CREA-SP 123456");
    expect(valueOf(next.entities[0], "TITULO")).toBe("Um");
    expect(valueOf(next.layouts![0]!.entities[0], "ART")).toBe("2026/1");
    expect(history.undo()).toEqual(document);
  });

  it("converte as folhas antigas mantendo os valores e desfaz", () => {
    const document = oldSheetDocument();
    expect(sheetSummary(document)).toEqual({ total: 1, outdated: 1 });

    const history = new CommandHistory(document);
    const command = new UpgradeSheetsCommand();
    const next = history.execute(command);
    const reference = next.entities[0] as never as { blockName: string; attributes: Record<string, { value?: string; color?: string; position?: unknown }> };

    expect(command.changed).toBe(1);
    expect(reference.blockName).toBe("FOLHA_A3_H_L2");
    expect(reference.attributes.TITULO).toEqual({ value: "Planta", color: "#ff0000" });
    expect(reference.attributes.UNIDADE?.value).toBe("m");
    expect(reference.attributes.REGISTRO?.value).toBe("");
    expect(next.blocks?.map((block) => block.name)).toEqual(["FOLHA_A3_H", "FOLHA_A3_H_L2"]);
    expect(sheetSummary(next)).toEqual({ total: 1, outdated: 0 });
    expect(new UpgradeSheetsCommand().execute(next)).toBe(next);
    expect(history.undo()).toEqual(document);
  });

  it("ao converter, encurta a janela do layout que o selo maior cobriria, sem deslocar o desenho", () => {
    const old = oldSheetDocument();
    const viewport = { id: "v", layerId: "layer_0", type: "viewport" as const, x: 25, y: 7, width: 388, height: 297 - 14 - 62, center: { x: 10, y: 20 }, scale: 0.01 };
    const sheet = { ...(old.entities[0] as object), id: "l1~folha", position: { x: 0, y: 297 }, scaleX: 1, scaleY: 1 } as never;
    const document = { ...old, layouts: [{ id: "l1", name: "P", paper: { format: "A3" as const, orientation: "landscape" as const, widthMm: 420, heightMm: 297 }, entities: [sheet, viewport] }] };
    const next = new UpgradeSheetsCommand().execute(document as never);
    const shortened = next.layouts![0]!.entities[1] as typeof viewport;

    expect(shortened.height).toBeCloseTo(297 - 14 - 82, 9);
    // Escala 1:100 com o desenho em metros: 1 m = 10 mm no papel; o ponto do topo da janela não muda.
    expect(shortened.center.y - shortened.height / 2 / 10).toBeCloseTo(viewport.center.y - viewport.height / 2 / 10, 9);
  });
});
