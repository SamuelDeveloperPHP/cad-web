import { InsertImageCommand, createEmptyDocument, createImageEntity, type CadDocument, type CadImageDefinition, type ImageEntity } from "@cad-web/cad-core";
import { unzlibSync } from "fflate";
import { describe, expect, it } from "vitest";
import { PdfDocument, readJpegInfo, type PdfImageData } from "./pdfWriter";
import { createPlotPdf } from "./plot";

const latin1 = new TextDecoder("latin1");

// JPEG mínimo: SOI + SOF0 (8 bits, 40 × 20, 3 componentes) + EOI; basta para o cabeçalho e para o DCTDecode.
function fakeJpeg(width = 40, height = 20, components = 3): Uint8Array {
  const sof = [0xff, 0xc0, 0x00, 8 + components * 3, 8, height >> 8, height & 255, width >> 8, width & 255, components, ...Array.from({ length: components * 3 }, () => 1)];
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, ...sof, 0xff, 0xd9]);
}

const definition: CadImageDefinition = { id: "img_1", name: "foto.jpg", hash: "cd".repeat(32), format: "jpeg", width: 40, height: 20 };
const entity = (extra: Partial<ImageEntity> = {}): ImageEntity => ({
  ...createImageEntity({ id: "e1", layerId: "layer_0", imageId: "img_1", widthPixels: 40, heightPixels: 20, insertion: { x: 0, y: 100 }, width: 80 }),
  ...extra
});
const document = (image: ImageEntity): CadDocument => new InsertImageCommand(image, definition).execute(createEmptyDocument("doc"));

// Conteúdos das páginas: fluxos Flate cujo dicionário só tem /Length e /Filter.
function contents(bytes: Uint8Array): string[] {
  const text = latin1.decode(bytes);
  const result: string[] = [];
  const pattern = /<< \/Length (\d+) \/Filter \/FlateDecode >>\nstream\n/g;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    const begin = match.index + match[0].length;
    result.push(latin1.decode(unzlibSync(bytes.slice(begin, begin + Number(match[1])))));
  }

  return result;
}

describe("PDF com imagens", () => {
  it("lê o cabeçalho do JPEG e recusa o que não é JPEG", () => {
    expect(readJpegInfo(fakeJpeg(640, 480, 3))).toEqual({ width: 640, height: 480, components: 3 });
    expect(readJpegInfo(fakeJpeg(10, 10, 1))?.components).toBe(1);
    expect(readJpegInfo(fakeJpeg(10, 10, 4))?.components).toBe(4);
    expect(readJpegInfo(Uint8Array.from([1, 2, 3, 4]))).toBeNull();
    expect(readJpegInfo(new Uint8Array())).toBeNull();
  });

  it("JPEG entra como está (DCTDecode) e a página o desenha com a matriz do quadro", async () => {
    const jpeg = fakeJpeg();
    const result = (await createPlotPdf(document(entity()), { area: { kind: "extents" }, imageSource: async () => ({ kind: "jpeg", width: 40, height: 20, components: 3, bytes: jpeg }) }))!;
    const text = latin1.decode(result.bytes);

    expect(text).toContain("/Subtype /Image");
    expect(text).toContain("/DCTDecode");
    expect(text).toContain("/XObject << /Im0 ");
    expect(latin1.decode(jpeg)).toSatisfy((raw: string) => text.includes(raw));
    expect(contents(result.bytes).join("\n")).toMatch(/\/Im0 Do/);
    expect(result.warnings).toEqual([]);

    // Imagem de 80 × 40 unidades sem giro: a matriz não inclina, a largura é o dobro da altura e o PDF (Y para cima) não inverte.
    const matrix = /([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) ([-\d.]+) cm \/Im0 Do/.exec(contents(result.bytes).join("\n"))!.slice(1).map(Number);
    expect(matrix[1]).toBeCloseTo(0, 6);
    expect(matrix[2]).toBeCloseTo(0, 6);
    expect(matrix[0]! / matrix[3]!).toBeCloseTo(2, 2);
    expect(matrix[3]).toBeGreaterThan(0);
  });

  it("RGB com alfa vira imagem com máscara suave; fade vira opacidade (ExtGState)", async () => {
    const data: PdfImageData = { kind: "rgb", width: 2, height: 1, rgb: Uint8Array.from([255, 0, 0, 0, 255, 0]), alpha: Uint8Array.from([255, 128]) };
    const result = (await createPlotPdf(document(entity({ fade: 40 })), { area: { kind: "extents" }, imageSource: async () => data }))!;
    const text = latin1.decode(result.bytes);

    expect(text).toContain("/SMask");
    expect(text).toContain("/FlateDecode");
    expect(text).toMatch(/\/ExtGState << \/Op60 << \/Type \/ExtGState \/ca 0\.6 \/CA 0\.6 >> >>/);
    expect(contents(result.bytes).join("\n")).toContain("/Op60 gs");
  });

  it("recorte vira caminho de clip antes do desenho da imagem", async () => {
    const clipped = entity({ clip: [{ x: 5, y: 5 }, { x: 35, y: 5 }, { x: 20, y: 18 }] });
    const result = (await createPlotPdf(document(clipped), { area: { kind: "extents" }, imageSource: async () => ({ kind: "jpeg", width: 40, height: 20, components: 3, bytes: fakeJpeg() }) }))!;
    const content = contents(result.bytes).join("\n");

    expect(content.indexOf("W n")).toBeGreaterThan(-1);
    expect(content.indexOf("W n")).toBeLessThan(content.indexOf("/Im0 Do"));
  });

  it("brilho e contraste são pedidos ao provedor, que devolve os pixels já ajustados", async () => {
    const calls: Array<{ brightness: number; contrast: number }> = [];
    await createPlotPdf(document(entity({ brightness: 75, contrast: 25 })), {
      area: { kind: "extents" },
      imageSource: async (_definition, adjustments) => {
        calls.push(adjustments);
        return { kind: "rgb", width: 1, height: 1, rgb: Uint8Array.from([1, 2, 3]) };
      }
    });

    expect(calls).toEqual([{ brightness: 1.5, contrast: 0.5 }]);
  });

  it("sem o arquivo (ou sem provedor) a imagem sai só como moldura e o PDF avisa", async () => {
    const withoutProvider = (await createPlotPdf(document(entity()), { area: { kind: "extents" } }))!;
    const missingFile = (await createPlotPdf(document(entity()), { area: { kind: "extents" }, imageSource: async () => null }))!;

    for (const result of [withoutProvider, missingFile]) {
      expect(latin1.decode(result.bytes)).not.toContain("/Subtype /Image");
      expect(result.warnings.join(" ")).toContain("1 imagem(ns) sem o arquivo");
      expect(contents(result.bytes).join("\n")).not.toContain("Do");
    }
  });

  it("o mesmo arquivo usado duas vezes vira um objeto só", async () => {
    const base = document(entity());
    const twice: CadDocument = { ...base, entities: [...base.entities, { ...entity(), id: "e2" }] };
    let loads = 0;
    const result = (await createPlotPdf(twice, { area: { kind: "extents" }, imageSource: async () => { loads += 1; return { kind: "jpeg", width: 40, height: 20, components: 3, bytes: fakeJpeg() }; } }))!;

    expect(loads).toBe(1);
    expect(latin1.decode(result.bytes).match(/\/Subtype \/Image/g)).toHaveLength(1);
  });

  it("PdfDocument numera as imagens depois das fontes e antes das páginas", () => {
    const pdf = new PdfDocument();
    const index = pdf.addImage({ kind: "rgb", width: 1, height: 1, rgb: Uint8Array.from([1, 2, 3]), alpha: Uint8Array.from([9]) });
    const page = pdf.addPage(10, 10);
    page.image(index, [1, 0, 0, 1, 0, 0]);
    const text = latin1.decode(pdf.build());

    expect(text).toMatch(/4 0 obj\n<< \/Type \/XObject \/Subtype \/Image/);
    expect(text).toContain("/SMask 5 0 R");
    expect(text).toMatch(/6 0 obj\n<< \/Type \/Page /);
  });
});
