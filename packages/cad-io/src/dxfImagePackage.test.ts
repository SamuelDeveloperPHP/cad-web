import { createEmptyDocument, type CadDocument, type CadImageDefinition } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import { createZip, planDxfImagePackage, readZip } from "./dxfImagePackage";

const withImages = (images: ReadonlyArray<CadImageDefinition>): CadDocument => ({ ...createEmptyDocument("d"), images });
const stored = (id: string, name: string, hash: string, format: CadImageDefinition["format"] = "png"): CadImageDefinition => ({ id, name, hash, ...(format === undefined ? {} : { format }) });

describe("pacote DXF + imagens", () => {
  it("aponta o IMAGEDEF para a pasta do pacote e conserva o caminho original de quem não tem arquivo", () => {
    const plan = planDxfImagePackage(withImages([stored("a", "planta.png", "1".repeat(64)), { id: "b", name: "foto.jpg", path: "C:\\obra\\foto.jpg" }]));

    expect(plan.imagePath(stored("a", "planta.png", "1".repeat(64)))).toBe("imagens/planta.png");
    expect(plan.imagePath({ id: "b", name: "foto.jpg", path: "C:\\obra\\foto.jpg" })).toBe("C:\\obra\\foto.jpg");
  });

  it("nomes iguais com conteúdo diferente ganham sufixo; o mesmo conteúdo divide o arquivo", () => {
    const plan = planDxfImagePackage(withImages([
      stored("a", "mapa.png", "1".repeat(64)),
      stored("b", "MAPA.PNG", "2".repeat(64)),
      stored("c", "mapa.png", "1".repeat(64))
    ]));

    expect(plan.fileNames.get("a")).toBe("mapa.png");
    expect(plan.fileNames.get("b")).toBe("MAPA_2.PNG");
    expect(plan.fileNames.get("c")).toBe("mapa.png");
  });

  it("acerta a extensão pelo formato e limpa caracteres que o sistema de arquivos recusa", () => {
    const plan = planDxfImagePackage(withImages([stored("a", "levantamento 2024", "1".repeat(64), "jpeg"), stored("b", "a:b?c.png", "2".repeat(64))]));

    expect(plan.fileNames.get("a")).toBe("levantamento 2024.jpg");
    expect(plan.fileNames.get("b")).toBe("a_b_c.png");
  });

  it("uma imagem cujo arquivo não está disponível fica de fora do pacote", () => {
    const plan = planDxfImagePackage(withImages([stored("a", "planta.png", "1".repeat(64))]), "imagens", () => false);

    expect(plan.fileNames.size).toBe(0);
    expect(plan.imagePath(stored("a", "planta.png", "1".repeat(64)))).toBe("planta.png");
  });

  it("o ZIP volta com os mesmos bytes", () => {
    const dxf = new TextEncoder().encode("0\nEOF\n");
    const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
    const entries = readZip(createZip([{ path: "desenho.dxf", bytes: dxf }, { path: "imagens/a.png", bytes: png }]));

    expect(Object.keys(entries).sort()).toEqual(["desenho.dxf", "imagens/a.png"]);
    expect(entries["desenho.dxf"]).toEqual(dxf);
    expect(entries["imagens/a.png"]).toEqual(png);
  });
});
