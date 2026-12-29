import { parseDxfDocumentWithReport } from "@cad-web/cad-io";
import { readFileSync, readdirSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { DwgConversionError, convertDwgToDxf, isDwg, readDwgVersion } from "./index";
import { loadDwgFromDisk } from "./node";

// Desenhos reais versionados no repositório: 20 em R11/R12 e um em 2007.
const folder = new URL("../../../docs/modelos-cad/", import.meta.url);
const files = readdirSync(folder).filter((name) => name.toLowerCase().endsWith(".dwg"));
const read = (name: string) => new Uint8Array(readFileSync(new URL(name, folder)));

beforeAll(() => loadDwgFromDisk());

describe("assinatura do arquivo", () => {
  it("reconhece a versão pelos primeiros bytes", () => {
    expect(readDwgVersion(read("DES-01.DWG"))).toBe("AC1009");
    expect(isDwg(new TextEncoder().encode("  0\nSECTION\n"))).toBe(false);
  });
});

describe("conversão dos desenhos de exemplo", () => {
  it.each(files)("%s vira um DXF que o importador lê sem descartar objetos", async (name) => {
    const conversion = await convertDwgToDxf(read(name));
    const { document, report } = parseDxfDocumentWithReport(conversion.dxf, { unitlessUnit: "m" });

    expect(document.entities.length).toBeGreaterThan(0);
    // O desenho do hospital tem 5 imagens raster (entram como imagem, à espera do arquivo) e objetos invisíveis, que ficam de fora.
    expect(report.skipped).toEqual(name.startsWith("356-") ? { "objetos invisíveis": 992 } : {});
    expect(report.images ?? 0).toBe(name.startsWith("356-") ? 5 : 0);
    expect(["R11/R12", "2007-2009"]).toContain(conversion.release);
  }, 30_000);

  it("leva para o DXF as variáveis de cota que o R12 guarda só no cabeçalho", async () => {
    const { dxf } = await convertDwgToDxf(read("DES-04.DWG"));
    const { document } = parseDxfDocumentWithReport(dxf, { unitlessUnit: "m" });
    const standard = document.dimensionStyles.find((style) => style.id === document.activeDimensionStyleId)!;

    // DIMTXT 0,2 m, marcas de 0,06 m e DIMLFAC 100 (cotas em centímetros).
    expect(standard.arrowType).toBe("tick");
    expect(standard.arrowSize).toBeCloseTo(120, 6);
    expect(standard.linearFactor).toBeCloseTo(100, 6);
  });
});

describe("arquivos inválidos", () => {
  it("recusa o que não é DWG", async () => {
    await expect(convertDwgToDxf(new TextEncoder().encode("não é um desenho"))).rejects.toThrow(DwgConversionError);
  });

  it("um DWG corrompido dá erro e não atrapalha o arquivo seguinte", async () => {
    const original = read("DES-16.DWG");
    const broken = [original.slice(0, 100), original.map((byte, index) => (index < 6 ? byte : (byte * 31 + index) & 0xff))];

    for (const bytes of broken) {
      await convertDwgToDxf(bytes).catch((error: unknown) => expect(error).toBeInstanceOf(DwgConversionError));
    }

    const conversion = await convertDwgToDxf(original);
    expect(parseDxfDocumentWithReport(conversion.dxf).report.entities).toBeGreaterThan(0);
  }, 30_000);
});
