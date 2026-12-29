import { describe, expect, it, vi } from "vitest";
import { createPlotFontProvider, plotFontUrl } from "./plotFonts";

// Cabeçalho TrueType mínimo (versão 1.0) com enchimento para passar do tamanho mínimo aceito.
function ttf(): Uint8Array {
  const bytes = new Uint8Array(4096);
  bytes.set([0, 1, 0, 0]);
  return bytes;
}

const ok = (bytes: Uint8Array) => new Response(bytes as BlobPart, { status: 200 });

describe("fontes do PDF no navegador", () => {
  it("monta o endereço pelo `base` do Vite (/app/ em produção)", () => {
    expect(plotFontUrl("regular", "/app/")).toBe("/app/fonts/dejavu-sans.ttf");
    expect(plotFontUrl("bold", "/")).toBe("/fonts/dejavu-sans-bold.ttf");
  });

  it("baixa cada fonte uma vez e reaproveita nas plotagens seguintes", async () => {
    const fetchFont = vi.fn(async (_url: string) => ok(ttf()));
    const provider = createPlotFontProvider(fetchFont, "/app/");

    const first = await provider("regular");
    const second = await provider("regular");
    await provider("bold");

    expect(first).toBeInstanceOf(Uint8Array);
    expect(second).toBe(first);
    expect(fetchFont.mock.calls.map(([url]) => url)).toEqual(["/app/fonts/dejavu-sans.ttf", "/app/fonts/dejavu-sans-bold.ttf"]);
  });

  it("falha de rede, resposta de erro ou HTML no lugar da fonte dão null, e a próxima plotagem tenta de novo", async () => {
    const fetchFont = vi
      .fn<(url: string) => Promise<Response>>()
      .mockRejectedValueOnce(new Error("sem rede"))
      .mockResolvedValueOnce(new Response("nao achou", { status: 404 }))
      .mockResolvedValueOnce(ok(new TextEncoder().encode("<!doctype html>".padEnd(5000, " "))))
      .mockResolvedValue(ok(ttf()));
    const provider = createPlotFontProvider(fetchFont, "/");

    expect(await provider("regular")).toBeNull();
    expect(await provider("regular")).toBeNull();
    expect(await provider("regular")).toBeNull();
    expect(await provider("regular")).toBeInstanceOf(Uint8Array);
    expect(fetchFont).toHaveBeenCalledTimes(4);
  });
});
