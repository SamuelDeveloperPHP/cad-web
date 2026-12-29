import { parseDxfDocumentWithReport } from "@cad-web/cad-io";
import { describe, expect, it } from "vitest";
import { describeDrawingImport } from "./importReport";

const DXF = ["0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", "0", "0", "ENDSEC", "0", "SECTION", "2", "ENTITIES",
  "0", "LINE", "8", "0", "10", "0", "20", "0", "11", "1", "21", "0", "0", "RAY", "8", "0", "0", "ENDSEC", "0", "EOF"].join("\n");

describe("resumo da importação", () => {
  it("sai em português, com unidade, fator, ignorados e avisos", () => {
    const { report } = parseDxfDocumentWithReport(DXF, { unitlessUnit: "m" });

    expect(describeDrawingImport("casa.dxf", report, null)).toEqual({
      title: "DXF importado: casa.dxf",
      lines: [
        "1 objeto, 0 blocos, 1 camada (unidade: metros, ×1.000 para mm).",
        "Ignorados ou simplificados: 1 × RAY.",
        "O arquivo não declara a unidade ($INSUNITS); unidade escolhida: metros."
      ]
    });
  });

  it("informa os layouts e as janelas lidos do espaço papel", () => {
    const withPaper = ["0", "SECTION", "2", "ENTITIES", "0", "LINE", "8", "0", "10", "0", "20", "0", "11", "1", "21", "0",
      "0", "LINE", "8", "0", "67", "1", "10", "0", "20", "0", "11", "100", "21", "0", "0", "ENDSEC", "0", "EOF"].join("\n");
    const { report } = parseDxfDocumentWithReport(withPaper);

    expect(report.layouts).toBe(1);
    expect(describeDrawingImport("folha.dxf", report, null).lines).toContain("1 layout de papel com 0 janelas.");
  });

  it("no DWG mostra a versão e identifica os avisos do leitor", () => {
    const { report } = parseDxfDocumentWithReport(DXF);
    const summary = describeDrawingImport("casa.dwg", report, { release: "2004-2006", warnings: ["Unsupported object"] });

    expect(summary.title).toBe("DWG importado: casa.dwg");
    expect(summary.lines).toContain("Versão do DWG: AutoCAD 2004-2006.");
    expect(summary.lines).toContain("Aviso do leitor de DWG (em inglês): Unsupported object");
  });

  it("avisa quando o arquivo traz imagens raster sem os arquivos de imagem", () => {
    const { report } = parseDxfDocumentWithReport(DXF);
    const summary = describeDrawingImport("planta.dxf", { ...report, images: 2 }, null);

    expect(summary.lines.some((line) => line.startsWith("2 imagens raster:") && line.includes("Escolha os arquivos"))).toBe(true);
    expect(describeDrawingImport("planta.dxf", { ...report, images: 1 }, null).lines.some((line) => line.startsWith("1 imagem raster:"))).toBe(true);
    expect(describeDrawingImport("planta.dxf", report, null).lines.some((line) => line.includes("imagem"))).toBe(false);
  });

  it("avisa das referências externas (XREF) e dos recortes (XCLIP) do arquivo", () => {
    const { report } = parseDxfDocumentWithReport(DXF);
    const lines = describeDrawingImport("conjunto.dxf", { ...report, xrefs: 2, clippedInserts: 1 }, null).lines;

    expect(lines.some((line) => line.startsWith("2 referências externas (XREF):") && line.includes("Gerenciar"))).toBe(true);
    expect(lines).toContain("1 inserção recortada (XCLIP): o recorte foi mantido.");
    expect(describeDrawingImport("conjunto.dxf", { ...report, xrefs: 1 }, null).lines.some((line) => line.startsWith("1 referência externa (XREF):"))).toBe(true);
    expect(describeDrawingImport("conjunto.dxf", report, null).lines.some((line) => line.includes("XREF") || line.includes("XCLIP"))).toBe(false);
  });
});
