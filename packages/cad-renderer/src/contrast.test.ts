import { describe, expect, it } from "vitest";

import { contrastRatio, visibleColor } from "./contrast";

const DARK = "#101214";

describe("visibleColor", () => {
  it("clareia o cinza quase preto no fundo escuro", () => {
    const adjusted = visibleColor("#333333", DARK);

    expect(adjusted).not.toBe("#333333");
    expect(contrastRatio(adjusted, DARK)).toBeGreaterThanOrEqual(2.6);
  });

  it("não mexe nas cores que já se destacam, nem no azul puro do AutoCAD", () => {
    for (const color of ["#ffffff", "#ffff00", "#0000ff", "#a50000", "#5b5b5b"]) {
      expect(visibleColor(color, DARK)).toBe(color);
    }
  });

  it("escurece no fundo claro e devolve como veio o que não é #rrggbb", () => {
    expect(contrastRatio(visibleColor("#eeeeee", "#ffffff"), "#ffffff")).toBeGreaterThanOrEqual(2.6);
    expect(visibleColor("red", DARK)).toBe("red");
  });
});
