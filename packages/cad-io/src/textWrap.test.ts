import { describe, expect, it } from "vitest";
import { pdfTextWidthEm } from "./plot/pdfFonts";
import { wrapText } from "./textWrap";

const width = (text: string) => pdfTextWidthEm(text, "Helvetica");

describe("wrapText", () => {
  it("quebra nos espaços para as linhas caberem na largura", () => {
    const text = "uma frase comprida o bastante para precisar de várias linhas na caixa";
    const lines = wrapText(text, 10, "Helvetica").split("\n");

    expect(lines.length).toBeGreaterThan(2);
    lines.forEach((line) => expect(width(line)).toBeLessThanOrEqual(10));
    expect(lines.join(" ")).toBe(text);
  });

  it("mantém os parágrafos, o recuo e as linhas vazias", () => {
    expect(wrapText("Título\n\n   item recuado", 50, "Helvetica")).toBe("Título\n\n   item recuado");
  });

  it("palavra maior que a caixa fica sozinha, sem ser partida", () => {
    expect(wrapText("a inconstitucionalissimamente b", 2, "Helvetica")).toBe("a\ninconstitucionalissimamente\nb");
  });

  it("não quebra no espaço fixo e ignora largura nula", () => {
    expect(wrapText("área 10\u00a0m²", width("área 10"), "Helvetica")).toBe("área\n10\u00a0m²");
    expect(wrapText("sem largura definida", 0, "Helvetica")).toBe("sem largura definida");
  });
});
