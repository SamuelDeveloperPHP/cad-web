import { createEmptyDocument, createImageEntity, type CadDocument, type CadImageDefinition } from "@cad-web/cad-core";
import { readZip } from "@cad-web/cad-io";
import { describe, expect, it } from "vitest";
import { describeDxfExport, exportDxfDocument, type DxfExportChoices } from "./dxfExportService";

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 9, 9, 9]);
const HASH = "ab".repeat(32);
const choices: DxfExportChoices = { version: "R2018", unit: "mm", dimensions: "native" };

// Desenho com uma imagem usada (definição com arquivo) e opcionalmente uma sem arquivo.
const drawing = (extra: ReadonlyArray<CadImageDefinition> = []): CadDocument => {
  const definition: CadImageDefinition = { id: "img_1", name: "planta.png", hash: HASH, format: "png", width: 20, height: 10 };
  const document = { ...createEmptyDocument("d"), images: [definition, ...extra] };
  const entities = [definition, ...extra].map((item, index) => createImageEntity({ id: `e${index}`, layerId: document.layers[0]!.id, imageId: item.id, widthPixels: 20, heightPixels: 10, insertion: { x: index * 100, y: 50 }, width: 40 }));

  return { ...document, entities };
};

const reader = async (hash: string): Promise<Uint8Array | null> => (hash === HASH ? PNG : null);
const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

describe("exportação DXF com imagens", () => {
  it("sem imagens sai só o DXF", async () => {
    const result = await exportDxfDocument(createEmptyDocument("d"), choices, reader);

    expect(result.filename).toBe("cad-web-drawing.dxf");
    expect(result.packagedImages).toBe(0);
    expect(text(new Uint8Array(await result.blob.arrayBuffer()))).toContain("SECTION");
  });

  it("com imagens vira um ZIP com o DXF e os arquivos, e o IMAGEDEF aponta para a pasta", async () => {
    const result = await exportDxfDocument(drawing(), choices, reader);

    expect(result.filename).toBe("cad-web-drawing.zip");
    expect(result.packagedImages).toBe(1);
    expect(result.missingImages).toBe(0);

    const entries = readZip(new Uint8Array(await result.blob.arrayBuffer()));

    expect(Object.keys(entries).sort()).toEqual(["cad-web-drawing.dxf", "imagens/planta.png"]);
    expect(entries["imagens/planta.png"]).toEqual(PNG);
    expect(text(entries["cad-web-drawing.dxf"]!)).toContain("imagens/planta.png");
  });

  it("imagem sem arquivo neste navegador não vai no pacote e é avisada", async () => {
    const result = await exportDxfDocument(drawing([{ id: "img_2", name: "foto.jpg", path: "C:\\obra\\foto.jpg" }]), choices, reader);
    const entries = readZip(new Uint8Array(await result.blob.arrayBuffer()));

    expect(result.packagedImages).toBe(1);
    expect(result.missingImages).toBe(1);
    expect(Object.keys(entries)).not.toContain("imagens/foto.jpg");
    expect(text(entries["cad-web-drawing.dxf"]!)).toContain("C:\\obra\\foto.jpg");
    expect(describeDxfExport(result, result.filename).join("\n")).toContain("without a file in this browser");
  });

  it("quando nenhum arquivo está disponível sai só o DXF com o caminho original", async () => {
    const result = await exportDxfDocument(drawing(), choices, async () => null);

    expect(result.filename).toBe("cad-web-drawing.dxf");
    expect(result.missingImages).toBe(1);
    expect(text(new Uint8Array(await result.blob.arrayBuffer()))).toContain("planta.png");
  });

  it("o R12 não tem imagem: sai só o DXF e o resumo explica", async () => {
    const result = await exportDxfDocument(drawing(), { ...choices, version: "R12" }, reader);

    expect(result.filename).toBe("cad-web-drawing.dxf");
    expect(describeDxfExport({ ...result, missingImages: 1 }, result.filename).join("\n")).toContain("no image object");
  });
});
