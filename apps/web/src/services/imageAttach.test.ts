import { describe, expect, it } from "vitest";
import type { CadImageDefinition } from "@cad-web/cad-core";
import { MAX_IMAGE_FILE_BYTES, prepareImageFile, provideImageFiles, replaceImageFile, type ImageAttachDeps } from "./imageAttach";
import { createMemoryImageBackend, setImageFileBackend, storeImageFile } from "./imageFiles";

// PNG mínimo de 1×1 (assinatura + IHDR + IDAT + IEND) — o formato é conferido pela assinatura.
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89]);
const PNG2 = Uint8Array.from([...PNG, 1, 2, 3]);

const file = (name: string, bytes: Uint8Array) => Object.assign(new Blob([bytes as unknown as BlobPart]), { name });
const deps = (size: { width: number; height: number } | null = { width: 640, height: 480 }): ImageAttachDeps => ({ store: storeImageFile, measure: async () => size });
let counter = 0;
const newId = () => `img_${++counter}`;

describe("trazer arquivos de imagem ao desenho", () => {
  it("guarda o arquivo e monta a definição com hash, formato, bytes e pixels", async () => {
    setImageFileBackend(createMemoryImageBackend());
    const result = await prepareImageFile(file("planta.png", PNG), [], newId, deps());

    expect(result).toMatchObject({ ok: true, isNew: true, definition: { name: "planta.png", format: "png", bytes: PNG.length, width: 640, height: 480 } });
    expect(result.ok && result.definition.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("o mesmo conteúdo reaproveita a definição que já existe", async () => {
    setImageFileBackend(createMemoryImageBackend());
    const first = await prepareImageFile(file("a.png", PNG), [], newId, deps());
    const again = await prepareImageFile(file("outro-nome.png", PNG), first.ok ? [first.definition] : [], newId, deps());

    expect(again).toMatchObject({ ok: true, isNew: false });
    expect(again.ok && again.definition.id).toBe(first.ok && first.definition.id);
  });

  it("recusa o que não é uma imagem aceita, o que o navegador não abre e o que é grande demais", async () => {
    setImageFileBackend(createMemoryImageBackend());

    expect(await prepareImageFile(file("a.tif", Uint8Array.from([0x49, 0x49, 0x2a, 0, 8, 0, 0, 0])), [], newId, deps())).toMatchObject({ ok: false, message: expect.stringContaining("não é uma imagem aceita") });
    expect(await prepareImageFile(file("a.png", PNG), [], newId, deps(null))).toMatchObject({ ok: false, message: expect.stringContaining("não conseguiu abrir") });

    const huge = { name: "enorme.png", size: MAX_IMAGE_FILE_BYTES + 1, arrayBuffer: async () => new ArrayBuffer(0) } as unknown as Blob & { name: string };
    expect(await prepareImageFile(huge, [], newId, deps())).toMatchObject({ ok: false, message: expect.stringContaining("grande demais") });
  });
});

const missing = (id: string, name: string, path?: string): CadImageDefinition => ({ id, name, ...(path !== undefined ? { path } : {}) });

describe("fornecer arquivos que faltavam (DXF/DWG)", () => {
  it("casa pelo nome do arquivo, ignorando pasta e caixa, e preenche tudo num resultado só", async () => {
    setImageFileBackend(createMemoryImageBackend());
    const result = await provideImageFiles(
      [file("Fachada.PNG", PNG), file("sobra.png", PNG2)],
      [missing("a", "fachada.png", "C:\\obras\\foto\\fachada.png"), missing("b", "corte.png", "/x/corte.png")],
      deps()
    );

    expect(result.matched).toEqual(["fachada.png"]);
    expect(result.definitions).toHaveLength(1);
    expect(result.definitions[0]).toMatchObject({ id: "a", name: "fachada.png", path: "C:\\obras\\foto\\fachada.png", format: "png", width: 640 });
    expect(result.definitions[0]!.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(result.unused).toEqual(["sobra.png"]);
  });

  it("um arquivo alimenta todas as definições de mesmo nome e definição que já tem arquivo não é tocada", async () => {
    setImageFileBackend(createMemoryImageBackend());
    const already: CadImageDefinition = { id: "c", name: "fachada.png", hash: "f".repeat(64) };
    const result = await provideImageFiles([file("fachada.png", PNG)], [missing("a", "fachada.png", "A:\\fachada.png"), missing("b", "fachada.png", "B:\\fachada.png"), already], deps());

    expect(result.definitions.map((definition) => definition.id).sort()).toEqual(["a", "b"]);
  });

  it("arquivo ilegível é recusado com o motivo e o resto continua", async () => {
    setImageFileBackend(createMemoryImageBackend());
    const result = await provideImageFiles(
      [file("a.png", Uint8Array.from([1, 2, 3])), file("b.png", PNG)],
      [missing("a", "a.png"), missing("b", "b.png")],
      deps()
    );

    expect(result.rejected).toEqual([{ name: "a.png", message: expect.stringContaining("não é uma imagem aceita") }]);
    expect(result.definitions.map((definition) => definition.id)).toEqual(["b"]);
  });

  it("substituir troca o arquivo e mantém identificador, nome e caminho", async () => {
    setImageFileBackend(createMemoryImageBackend());
    const result = await replaceImageFile(file("nova.png", PNG2), { id: "a", name: "velha.png", path: "C:\\velha.png", hash: "0".repeat(64) }, deps({ width: 10, height: 20 }));

    expect(result).toMatchObject({ ok: true, definition: { id: "a", name: "velha.png", path: "C:\\velha.png", width: 10, height: 20 } });
    expect(result.ok && result.definition.hash).not.toBe("0".repeat(64));
  });

  it("com o critério da janela, definição que tem hash mas não tem o arquivo aqui também recebe o arquivo", async () => {
    setImageFileBackend(createMemoryImageBackend());
    const withHash: CadImageDefinition = { id: "a", name: "planta.png", hash: "0".repeat(64), format: "png" };
    const result = await provideImageFiles([file("planta.png", PNG)], [withHash], deps(), (definition) => definition.hash === "0".repeat(64));

    expect(result.definitions).toHaveLength(1);
    expect(result.definitions[0]!.hash).not.toBe("0".repeat(64));
    // Sem o critério, só valem as definições sem hash.
    expect((await provideImageFiles([file("planta.png", PNG)], [withHash], deps())).definitions).toHaveLength(0);
  });
});
