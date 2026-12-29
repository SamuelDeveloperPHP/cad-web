import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TrueTypeFont, buildToUnicodeCMap } from "./pdfTrueType";

// As fontes que o app embute (subconjunto do DejaVu Sans): a mesma conferência vale para o arquivo que vai para produção.
const regular = new Uint8Array(readFileSync(new URL("../../../../apps/web/public/fonts/dejavu-sans.ttf", import.meta.url)));
const bold = new Uint8Array(readFileSync(new URL("../../../../apps/web/public/fonts/dejavu-sans-bold.ttf", import.meta.url)));

type Directory = Map<string, { offset: number; length: number }>;

function directoryOf(bytes: Uint8Array): { view: DataView; tables: Directory } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tables: Directory = new Map();

  for (let index = 0; index < view.getUint16(4); index += 1) {
    const entry = 12 + index * 16;
    tables.set(String.fromCharCode(...bytes.subarray(entry, entry + 4)), { offset: view.getUint32(entry + 8), length: view.getUint32(entry + 12) });
  }

  return { view, tables };
}

function wholeChecksum(bytes: Uint8Array): number {
  const padded = new Uint8Array((bytes.length + 3) & ~3);
  padded.set(bytes);
  const view = new DataView(padded.buffer);
  let sum = 0;

  for (let offset = 0; offset < padded.length; offset += 4) sum = (sum + view.getUint32(offset)) >>> 0;
  return sum;
}

// Bytes do glifo no `glyf` do arquivo.
function glyphLength(bytes: Uint8Array, glyph: number): number {
  const { view, tables } = directoryOf(bytes);
  const loca = tables.get("loca")!;
  return view.getUint32(loca.offset + (glyph + 1) * 4) - view.getUint32(loca.offset + glyph * 4);
}

describe("fonte TrueType do PDF", () => {
  const font = TrueTypeFont.parse(regular)!;

  it("lê a fonte embutida: métricas, cmap e larguras", () => {
    expect(font).not.toBeNull();
    expect(font.metrics.unitsPerEm).toBe(2048);
    expect(font.postScriptName).toBe("DejaVuSans");
    expect(TrueTypeFont.parse(bold)!.postScriptName).toBe("DejaVuSans-Bold");

    // Latim, latim estendido, grego, cirílico e símbolos técnicos têm glifo; árabe, hebraico e CJK não (vão como imagem).
    for (const character of ["A", "ã", "Ł", "ệ", "α", "Σ", "Ж", "⌀", "±", "≤", "→", "€", "°"]) {
      expect(font.hasGlyph(character.codePointAt(0)!), character).toBe(true);
    }

    for (const character of ["م", "ש", "你", "あ", "한", "अ"]) {
      expect(font.hasGlyph(character.codePointAt(0)!), character).toBe(false);
      expect(font.glyphId(character.codePointAt(0)!)).toBe(0);
    }

    // Larguras do DejaVu Sans (2048 unidades por em): H = 1540, espaço = 651.
    expect(font.advance(font.glyphId(0x48))).toBe(1540);
    expect(font.advance(font.glyphId(0x20))).toBe(651);
    expect(font.textWidthEm("H H")).toBeCloseTo((1540 * 2 + 651) / 2048, 6);
  });

  it("a largura de tabulação e de caracteres invisíveis segue o que o PDF desenha", () => {
    expect(font.textWidthEm("\t")).toBeCloseTo((4 * 651) / 2048, 6);
    expect(font.textWidthEm("A\u200bB")).toBeCloseTo(font.textWidthEm("AB"), 9);
    // Sem glifo, o PDF desenha "?": a largura é a dele.
    expect(font.textWidthEm("你")).toBeCloseTo(font.textWidthEm("?"), 9);
  });

  it("recusa o que não é TrueType com contornos ou está incompleto", () => {
    expect(TrueTypeFont.parse(new Uint8Array(0))).toBeNull();
    expect(TrueTypeFont.parse(new Uint8Array(200))).toBeNull();
    expect(TrueTypeFont.parse(Uint8Array.from([0x4f, 0x54, 0x54, 0x4f, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeNull();
    expect(TrueTypeFont.parse(regular.slice(0, 4000))).toBeNull();
  });

  it("o subconjunto tem só os glifos pedidos, mantém os números e passa na soma de conferência", () => {
    const wanted = new Set([font.glyphId(0x41), font.glyphId(0x416)]);
    const subset = font.subset(wanted);
    const { tables } = directoryOf(subset);

    expect([...tables.keys()].sort()).toEqual(["glyf", "head", "hhea", "hmtx", "loca", "maxp", "post"]);
    expect(wholeChecksum(subset)).toBe(0xb1b0afba);
    expect(subset.length).toBeLessThan(regular.length / 20);
    // Os pedidos e o .notdef têm contorno; o resto da faixa, não.
    expect(glyphLength(subset, font.glyphId(0x41))).toBeGreaterThan(0);
    expect(glyphLength(subset, font.glyphId(0x416))).toBeGreaterThan(0);
    expect(glyphLength(subset, font.glyphId(0x42))).toBe(0);
    // O número de glifos vai até o maior pedido.
    expect(new DataView(subset.buffer, subset.byteOffset).getUint16(tables.get("maxp")!.offset + 4)).toBe(Math.max(...wanted) + 1);
  });

  it("glifo composto leva os componentes (a letra e o acento)", () => {
    const composed = font.glyphId(0xe3); // ã = a + til
    const base = font.glyphId(0x61);
    const subset = font.subset(new Set([composed]));

    expect(glyphLength(subset, composed)).toBeGreaterThan(0);
    expect(glyphLength(subset, base)).toBeGreaterThan(0);
    expect(wholeChecksum(subset)).toBe(0xb1b0afba);
  });

  it("as larguras do subconjunto são as da fonte original", () => {
    const wanted = [0x41, 0x416, 0x3b1, 0x2300].map((code) => font.glyphId(code));
    const subset = font.subset(new Set(wanted));
    const { view, tables } = directoryOf(subset);
    const hmtx = tables.get("hmtx")!;

    for (const glyph of wanted) {
      expect(view.getUint16(hmtx.offset + glyph * 4)).toBe(font.advance(glyph));
    }
  });

  it("pedido de glifo inexistente é ignorado", () => {
    const subset = font.subset(new Set([99999, -1, font.glyphId(0x41)]));
    expect(wholeChecksum(subset)).toBe(0xb1b0afba);
  });
});

describe("ToUnicode do PDF", () => {
  it("mapeia glifo para caractere em hexadecimal, com par substituto acima do plano básico", () => {
    const cmap = buildToUnicodeCMap(new Map([[36, 0x41], [500, 0x416], [900, 0x1f600], [0, 0x20]]));

    expect(cmap).toContain("begincodespacerange\n<0000> <FFFF>");
    expect(cmap).toContain("<0024> <0041>");
    expect(cmap).toContain("<01f4> <0416>");
    expect(cmap).toContain("<0384> <d83dde00>");
    // O glifo 0 (.notdef) não entra.
    expect(cmap).not.toContain("<0000> <0020>");
    expect(cmap).toContain("3 beginbfchar");
  });

  it("agrupa em blocos de até 100 entradas (limite do PDF)", () => {
    const map = new Map<number, number>();
    for (let glyph = 1; glyph <= 250; glyph += 1) map.set(glyph, 0x100 + glyph);
    const blocks = buildToUnicodeCMap(map).match(/(\d+) beginbfchar/g)!;

    expect(blocks).toEqual(["100 beginbfchar", "100 beginbfchar", "50 beginbfchar"]);
  });
});
