import { createEmptyDocument, type CadDocument } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import { renderDocument2D } from "./index";

// Contexto 2D de mentira: só anota o que foi escrito e traçado.
const fakeContext = () => {
  const texts: string[] = [];
  let strokes = 0;
  const context = new Proxy({ canvas: { width: 800, height: 600 } } as Record<string, unknown>, {
    get(target, property: string) {
      if (property === "fillText") return (content: string) => texts.push(content);
      if (property === "stroke") return () => { strokes += 1; };
      if (property === "measureText") return () => ({ width: 10 });
      return property in target ? target[property] : () => undefined;
    },
    set(target, property: string, value) {
      target[property] = value;
      return true;
    }
  });

  return { context: context as unknown as CanvasRenderingContext2D, texts, strokes: () => strokes };
};

describe("renderização das anotações", () => {
  const document: CadDocument = {
    ...createEmptyDocument("r"),
    entities: [
      { id: "l", type: "annotation", kind: "level", layerId: "layer_0", position: { x: 10, y: 10 }, textPoint: { x: 30, y: -10 }, textHeight: 12, symbol: "plan", value: { source: "manual", elevation: 3.5 }, decimals: 2, label: "PISO" }
    ]
  };

  it("desenha o símbolo e os textos derivados", () => {
    const fake = fakeContext();
    renderDocument2D(fake.context, document, { origin: { x: -100, y: -100 }, scale: 2 }, { strokeColor: "#fff", lineWidth: 1 });

    expect(fake.texts).toEqual(["+3,50", "PISO"]);
    expect(fake.strokes()).toBeGreaterThan(0);
  });
});
