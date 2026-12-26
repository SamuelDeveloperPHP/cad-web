import { createEmptyDocument, type CadDocument, type CadEntity, type TextEntity } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import { parseCadDocument, parseDxfDocumentWithReport, serializeCadDocument, serializeCadDocumentToSvg, serializeCadDocumentToDxfModern } from "./index";

const text = (extra: Partial<TextEntity>): TextEntity => ({
  id: "t1", layerId: "layer_0", type: "text", position: { x: 10, y: -20 }, content: "Planta baixa", height: 5, ...extra
});

function roundTrip(entity: TextEntity) {
  const document: CadDocument = { ...createEmptyDocument("text_fidelity"), entities: [entity as CadEntity] };
  const result = parseDxfDocumentWithReport(serializeCadDocumentToDxfModern(document));
  return { ...result, text: result.document.entities[0] as TextEntity };
}

describe("fidelidade do texto no DXF", () => {
  it("fonte, negrito e itálico voltam pelo estilo (STYLE)", () => {
    const { text: back } = roundTrip(text({ fontFamily: "Times New Roman", bold: true, italic: true }));

    expect(back).toMatchObject({ fontFamily: "Times New Roman", bold: true, italic: true });
  });

  it("largura, inclinação e sublinhado de um TEXT de uma linha", () => {
    const { text: back } = roundTrip(text({ widthFactor: 0.75, oblique: 12, underline: true }));

    expect(back).toMatchObject({ widthFactor: 0.75, oblique: 12, underline: true, content: "Planta baixa" });
  });

  it("MTEXT de várias linhas guarda largura, inclinação e sublinhado em formatação em linha", () => {
    const { text: back } = roundTrip(text({ content: "Linha 1\nLinha 2 {x}", widthFactor: 1.5, oblique: -8, underline: true, bold: true }));

    expect(back).toMatchObject({ content: "Linha 1\nLinha 2 {x}", widthFactor: 1.5, oblique: -8, underline: true, bold: true });
  });

  it("texto sem formatação não ganha campos extras", () => {
    const { text: back } = roundTrip(text({}));

    expect(back.widthFactor).toBeUndefined();
    expect(back.oblique).toBeUndefined();
    expect(back.underline).toBeUndefined();
    expect(back.bold).toBeUndefined();
  });

  it("atributos (ATTDEF) também levam largura e inclinação", () => {
    const { text: back } = roundTrip(text({ content: "TAG", attribute: { tag: "TAG", defaultValue: "x" }, widthFactor: 0.9, oblique: 5 }));

    expect(back).toMatchObject({ widthFactor: 0.9, oblique: 5 });
  });
});

describe("campos novos do texto no JSON e no SVG", () => {
  const formatted = text({ widthFactor: 0.8, oblique: 15, underline: true });

  it("JSON mantém e valida", () => {
    const back = parseCadDocument(serializeCadDocument({ ...createEmptyDocument("j"), entities: [formatted] })).entities[0];

    expect(back).toMatchObject({ widthFactor: 0.8, oblique: 15, underline: true });
    expect(() => serializeCadDocument({ ...createEmptyDocument("j"), entities: [text({ widthFactor: 0 })] })).toThrow("widthFactor");
    expect(() => serializeCadDocument({ ...createEmptyDocument("j"), entities: [text({ oblique: 90 })] })).toThrow("oblique");
    expect(() => serializeCadDocument({ ...createEmptyDocument("j"), entities: [{ ...text({}), underline: "sim" } as unknown as CadEntity] })).toThrow("underline");
  });

  it("SVG desenha sublinhado e a transformação de largura/inclinação", () => {
    const svg = serializeCadDocumentToSvg({ ...createEmptyDocument("s"), entities: [formatted] });

    expect(svg).toContain('text-decoration="underline"');
    expect(svg).toContain("scale(0.8 1)");
    expect(svg).toContain("skewX(-15)");
  });
});
