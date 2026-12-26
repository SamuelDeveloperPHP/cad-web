import { describe, expect, it } from "vitest";
import { ChangeLayerLineStyleCommand, CommandHistory, LINE_TYPES, createEmptyDocument, isLineType, lineTypeInfo, lineTypePattern, millimetersToThickness, resolveLineThickness, resolveLineType, thicknessToMillimeters, type CadDocument } from "./index";

describe("tipos de linha", () => {
  it("tem os seis tipos com padrões coerentes para a tela e para o DXF", () => {
    expect(LINE_TYPES.map((info) => info.id)).toEqual(["solid", "dashed", "dotted", "dashdot", "center", "hidden"]);
    expect(lineTypePattern("solid")).toEqual([]);
    expect(lineTypePattern("dashdot")).toEqual([12, 3, 2, 3]);
    expect(lineTypePattern(undefined)).toEqual([]);
    expect(new Set(LINE_TYPES.map((info) => info.dxfName)).size).toBe(6);

    for (const info of LINE_TYPES) {
      // Os padrões alternam traço e vazio: tamanho par e traços positivos na tela.
      expect(info.pattern.length % 2).toBe(0);
      expect(info.pattern.every((value) => value > 0)).toBe(true);
      expect(info.dxfPattern.length).toBe(info.pattern.length);
      expect(info.dxfPattern.filter((_, index) => index % 2 === 1).every((value) => value < 0)).toBe(true);
    }

    expect(isLineType("center")).toBe(true);
    expect(isLineType("wavy")).toBe(false);
    expect(lineTypeInfo("hidden").label).toBe("Oculta");
  });

  it("a entidade herda da camada só quando não tem valor próprio", () => {
    expect(resolveLineType(undefined, "center")).toBe("center");
    expect(resolveLineType("dashed", "center")).toBe("dashed");
    expect(resolveLineType("solid", "center")).toBe("solid");
    expect(resolveLineType(undefined, undefined)).toBe("solid");
    expect(resolveLineThickness(undefined, 2.8)).toBe(2.8);
    expect(resolveLineThickness(0.5, 2.8)).toBe(0.5);
    expect(resolveLineThickness(undefined, undefined, 1)).toBe(1);
  });

  it("converte espessuras da NBR 8403 (mm) em lineThickness (1 = 0,25 mm)", () => {
    expect(millimetersToThickness(0.25)).toBe(1);
    expect(millimetersToThickness(0.5)).toBe(2);
    expect(millimetersToThickness(0.13)).toBe(0.52);
    expect(thicknessToMillimeters(millimetersToThickness(1.4))).toBe(1.4);
  });
});

describe("ChangeLayerLineStyleCommand", () => {
  const base = (): CadDocument => ({ ...createEmptyDocument("t"), layers: [{ id: "layer_0", name: "0", color: "#fff", visible: true, locked: false, order: 0 }, { id: "l1", name: "EIXO", color: "#f00", visible: true, locked: false, order: 1, lineThickness: 2 }] });

  it("define tipo e espessura e o undo devolve exatamente o estado anterior", () => {
    const history = new CommandHistory(base());

    history.execute(new ChangeLayerLineStyleCommand("l1", { lineType: "center", lineThickness: 1.4 }));
    expect(history.currentDocument.layers[1]).toMatchObject({ lineType: "center", lineThickness: 1.4 });
    history.undo();
    expect(history.currentDocument.layers[1]).toEqual(base().layers[1]);
    expect("lineType" in history.currentDocument.layers[1]!).toBe(false);
    history.redo();
    expect(history.currentDocument.layers[1]).toMatchObject({ lineType: "center", lineThickness: 1.4 });
  });

  it("null remove o valor da camada, undefined mantém o campo", () => {
    const history = new CommandHistory(base());

    history.execute(new ChangeLayerLineStyleCommand("l1", { lineType: "hidden" }));
    history.execute(new ChangeLayerLineStyleCommand("l1", { lineThickness: null }));
    expect(history.currentDocument.layers[1]).toMatchObject({ lineType: "hidden" });
    expect("lineThickness" in history.currentDocument.layers[1]!).toBe(false);
    history.undo();
    expect(history.currentDocument.layers[1]).toMatchObject({ lineType: "hidden", lineThickness: 2 });
  });

  it("camada inexistente não altera o documento", () => {
    const document = base();
    expect(new ChangeLayerLineStyleCommand("nada", { lineType: "dashed" }).execute(document)).toBe(document);
  });
});
