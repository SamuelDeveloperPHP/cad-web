import { describe, expect, it } from "vitest";
import { decodeDxfText, encodeCaret, parseMtext } from "./dxfText";

describe("parseMtext (formatação em linha)", () => {
  it("lê fonte, negrito, itálico, sublinhado, largura e inclinação do texto inteiro", () => {
    const parsed = parseMtext("{\\fCalibri|b1|i1|c0|p34;\\W0.8;\\Q12;\\LOlá mundo\\l}");

    expect(parsed.content).toBe("Olá mundo");
    expect(parsed.mixed).toBe(false);
    expect(parsed.format).toEqual({ bold: true, italic: true, underline: true, fontFamily: "Calibri", widthFactor: 0.8, oblique: 12 });
  });

  it("formatação só numa palavra: fica a predominante e avisa que é mista", () => {
    const parsed = parseMtext("Texto normal {\\fArial|b1;negrito}");

    expect(parsed.content).toBe("Texto normal negrito");
    expect(parsed.mixed).toBe(true);
    // 7 das 17 letras são em negrito: a maioria não é, então o texto fica sem negrito.
    expect(parsed.format.bold).toBeUndefined();
  });

  it("a maioria em negrito torna o texto negrito", () => {
    const parsed = parseMtext("{\\fArial|b1;Titulo grande} e x");

    expect(parsed.format.bold).toBe(true);
    expect(parsed.mixed).toBe(true);
  });

  it("quebras, empilhados e escapes continuam como em stripMtextFormatting", () => {
    expect(parseMtext("a\\Pb \\S1/2; \\{x\\}").content).toBe("a\nb 1/2 {x}");
    expect(parseMtext("\\U+00B0").content).toBe("°");
  });
});

describe("propriedades de parágrafo do MTEXT", () => {
  it("\\p...; some sem quebrar a linha; só \\P quebra", () => {
    expect(parseMtext("\\pxt0;Planta 1/200").content).toBe("Planta 1/200");
    expect(parseMtext("Nota\\P\\pxqc,i-3,l3,t3;Item").content).toBe("Nota\nItem");
  });
});

describe("notação de circunflexo", () => {
  it("^J quebra a linha, ^I vira espaços, ^M some e \"^ \" é o próprio circunflexo", () => {
    expect(decodeDxfText("um^Jdois^Itrês^M^ quatro")).toBe("um\ndois    três^quatro");
    expect(parseMtext("Aviso^J^JTexto m^ 2").content).toBe("Aviso\n\nTexto m^2");
    // Circunflexo sem código conhecido fica como está.
    expect(decodeDxfText("m^2")).toBe("m^2");
    expect(parseMtext("m^2").content).toBe("m^2");
  });

  it("o empilhado de tolerância (\"^ \") vira barra", () => {
    expect(parseMtext("\\S+0.1^ -0.1;").content).toBe("+0.1/-0.1");
  });

  it("encodeCaret é o inverso para a exportação", () => {
    const original = "a^Jb ^ c";
    expect(decodeDxfText(encodeCaret(original))).toBe(original);
    expect(parseMtext(encodeCaret(original)).content).toBe(original);
  });

  it("o espaço fixo (\\~) só sai como U+00A0 quando pedido", () => {
    expect(parseMtext("a\\~b").content).toBe("a b");
    expect(parseMtext("a\\~b", { keepHardSpaces: true }).content).toBe("a\u00a0b");
  });
});
