// PDF com texto fora do alfabeto das fontes padrão (MVP 5.9.1): grego, cirílico e símbolos técnicos vão numa fonte
// TrueType embutida (selecionável); árabe e chinês, que a fonte não traz, saem como imagem desenhada pelo navegador.
import { expect, test } from "./support/fixtures.js";
import { Editor } from "./support/editor.js";
import { unzlibSync } from "fflate";

function pdfStreams(pdf: Buffer): string[] {
  const text = pdf.toString("latin1");
  const streams: string[] = [];

  for (const match of text.matchAll(/<< \/Length (\d+) \/Filter \/FlateDecode >>\nstream\n/g)) {
    const begin = (match.index ?? 0) + match[0].length;
    streams.push(Buffer.from(unzlibSync(pdf.subarray(begin, begin + Number(match[1])))).toString("latin1"));
  }

  return streams;
}

test("PDF com grego, cirílico, símbolos, árabe e chinês: fonte embutida, texto selecionável e imagem do que a fonte não tem", async ({ page }) => {
  const editor = await Editor.openBlank(page);
  await editor.line({ x: 0, y: 0 }, { x: 100, y: 0 });
  const saved = await editor.exportJson();
  const layerId = saved.layers[0]!.id;
  const lines = ["Pilar P1 — ação ½", "Ελληνικά Ж ⌀25 ±0,5 ≤ 3", "مرحبا بالعالم", "你好，世界", "Mix: A Ж 你 B"];
  const texts = lines.map((content, index) => ({ id: `texto-${index}`, type: "text", layerId, position: { x: 5, y: 20 + index * 15 }, content, height: 6 }));

  await editor.newBlankDrawing();
  await editor.importFile("Importar JSON", "textos.json", Buffer.from(JSON.stringify({ ...saved, entities: [...saved.entities, ...texts] })));
  await editor.expectEntities(1 + texts.length);

  const pdf = await editor.exportPdf();
  const text = pdf.toString("latin1");

  // Fonte TrueType embutida em subconjunto (poucos glifos, bem menos que os 270 KB da fonte inteira).
  expect(text).toContain("/Subtype /Type0");
  expect(text).toContain("/Encoding /Identity-H");
  expect(text).toMatch(/\/BaseFont \/[A-Z]{6}\+DejaVuSans /);
  expect(text).toContain("/FontFile2");
  expect(pdf.length).toBeLessThan(120_000);

  // O ToUnicode devolve os caracteres (cópia e busca de texto): "Ж" (U+0416) e "⌀" (U+2300) estão no mapa.
  const toUnicode = pdfStreams(pdf).find((stream) => stream.includes("beginbfchar"))!;
  expect(toUnicode).toMatch(/<[0-9a-f]{4}> <0416>/);
  expect(toUnicode).toMatch(/<[0-9a-f]{4}> <2300>/);

  // Árabe e chinês viraram imagens (com máscara de transparência) e as páginas as desenham com Do.
  expect((text.match(/\/Subtype \/Image/g) ?? []).length).toBeGreaterThanOrEqual(6);
  expect(text).toContain("/SMask");
  expect(pdfStreams(pdf).some((stream) => /\/Im\d+ Do/.test(stream))).toBe(true);
});

test("o resumo da plotagem avisa que parte do texto saiu como imagem", async ({ page }) => {
  const editor = await Editor.openBlank(page);
  await editor.line({ x: 0, y: 0 }, { x: 100, y: 0 });
  const saved = await editor.exportJson();
  const text = { id: "ar", type: "text", layerId: saved.layers[0]!.id, position: { x: 5, y: 20 }, content: "مرحبا بالعالم", height: 6 };

  await editor.newBlankDrawing();
  await editor.importFile("Importar JSON", "arabe.json", Buffer.from(JSON.stringify({ ...saved, entities: [...saved.entities, text] })));
  await editor.expectEntities(2);

  await page.getByLabel("Acesso rapido").getByRole("button", { name: /^Exportar arquivo/ }).click();
  await page.getByLabel("Acesso rapido").getByRole("menuitem", { name: "Exportar PDF…", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Área da plotagem").selectOption("extents");
  const [download] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("button", { name: "Gerar PDF" }).click()]);
  expect(download.suggestedFilename()).toMatch(/\.pdf$/);
  await expect(dialog).toContainText("saíram como imagem");
});
