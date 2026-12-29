import { describe, expect, it } from "vitest";
import { createEmptyDocument, type CadDocument } from "@cad-web/cad-core";
import { XREF_FILE_MAGIC, decodeXrefFile, encodeXrefFile, isXrefFile } from "./xrefFile";

const sample = (): CadDocument => ({
  ...createEmptyDocument("origem"),
  entities: [{ id: "l1", type: "line", layerId: "layer_0", start: { x: 0, y: 0 }, end: { x: 5, y: 1 } }]
});

describe("arquivo de referência externa", () => {
  it("começa pelo cabeçalho e volta ao mesmo desenho", () => {
    const bytes = encodeXrefFile(sample());

    expect(new TextDecoder().decode(bytes.subarray(0, XREF_FILE_MAGIC.length))).toBe(XREF_FILE_MAGIC);
    expect(isXrefFile(bytes)).toBe(true);
    expect(decodeXrefFile(bytes).entities).toEqual(sample().entities);
  });

  it("recusa bytes que não são do formato, vazios ou com JSON inválido", () => {
    expect(isXrefFile(new TextEncoder().encode("{}"))).toBe(false);
    expect(isXrefFile(new TextEncoder().encode(XREF_FILE_MAGIC))).toBe(false);
    expect(() => decodeXrefFile(new TextEncoder().encode("não é um arquivo"))).toThrow(/não é uma referência/);
    expect(() => decodeXrefFile(new TextEncoder().encode(`${XREF_FILE_MAGIC}{ruim`))).toThrow();
    expect(() => decodeXrefFile(Uint8Array.from([...new TextEncoder().encode(XREF_FILE_MAGIC), 0xff, 0xfe]))).toThrow(/texto válido/);
  });
});
