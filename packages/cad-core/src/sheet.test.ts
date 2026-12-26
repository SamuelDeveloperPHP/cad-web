import { describe, expect, it } from "vitest";
import { CommandHistory, createEmptyDocument, entityBoundingBox, expandBlockReference, referenceAttributes } from "./index";
import { SHEET_FIELDS, SHEET_FORMATS, SHEET_LEGEND_HEIGHT, InsertSheetCommand, addSheetToDocument, createSheetDefinition, sheetBlockName, sheetFrameArea, sheetSize } from "./sheet";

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
    expect(sheetBlockName({ format: "A2", orientation: "landscape", revisionRows: 3 })).toBe("FOLHA_A2_H_R3");
    expect(sheetBlockName({ format: "A2", orientation: "portrait" })).toBe("FOLHA_A2_V");
  });

  it("insere a folha na escala de plotagem com camadas, definição e campos preenchidos", () => {
    const base = createEmptyDocument("d");
    const { document, referenceId } = addSheetToDocument(base, { id: "folha1", format: "A1", orientation: "landscape", plotScale: 50, fields: { TITULO: "Planta baixa", ESCALA: "1:50" } });
    const reference = document.entities.find((entity) => entity.id === referenceId);

    expect(reference).toMatchObject({ type: "block", scaleX: 50, scaleY: 50, position: { x: 0, y: 0 } });
    expect(document.layers.map((layer) => layer.name)).toEqual(expect.arrayContaining(["MOLDURA", "TEXTOS"]));
    expect(document.blocks?.map((block) => block.name)).toEqual(["FOLHA_A1_H"]);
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
});
