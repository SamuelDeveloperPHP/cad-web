// Fluxos locais: desenhar, cotar, gravar, reabrir e exportar.
import { expect, test } from "./support/fixtures.js";
import { Editor, type ExportedDocument } from "./support/editor.js";

const types = (document: ExportedDocument): string[] => document.entities.map((entity) => entity.type).sort();

test("abre vazio na primeira visita, sem nenhum objeto", async ({ page }) => {
  const editor = await Editor.open(page);
  await editor.expectEntities(0);
});

test("desenha com o mouse e digitando, cota com snap, desfaz e recupera depois de recarregar", async ({ page }) => {
  const editor = await Editor.openBlank(page);
  await editor.calibrate();

  // Primeiro ponto com o mouse, segundo digitado.
  await editor.tool("Line");
  await editor.click(0, 0);
  await editor.command("200,0");
  await editor.escape();
  await editor.expectEntities(1);

  // Retângulo com dois cliques.
  await editor.tool("Rect");
  await editor.click(20, 40);
  await editor.click(100, 90);
  await editor.escape();
  await editor.circle({ x: 150, y: 70 }, 25);
  await editor.expectEntities(3);

  // Cota linear: os cliques perto das pontas são puxados pelo snap Endpoint.
  await editor.command("dli");
  await editor.click(0.8, 0.8);
  await editor.click(199.2, -0.8);
  await editor.click(100, -30);
  await editor.escape();
  await editor.expectEntities(4);

  const exported = await editor.exportJson();
  expect(types(exported)).toEqual(["circle", "dimension", "line", "rectangle"]);
  const line = exported.entities.find((entity) => entity.type === "line")!;
  expect(line["end"]).toEqual({ x: 200, y: 0 });
  // A cota mede exatamente os 200 mm da linha (o clique torto foi corrigido pelo snap).
  const dimension = exported.entities.find((entity) => entity.type === "dimension")!;
  expect(JSON.stringify(dimension)).toContain('"x":200,"y":0');

  await page.getByRole("button", { name: "Desfazer" }).click();
  await editor.expectEntities(3);
  await page.getByRole("button", { name: "Refazer" }).click();
  await editor.expectEntities(4);

  await editor.waitForLocalSave(4);
  await page.reload();
  await editor.expectEntities(4);
});

test("salva em JSON e reabre o mesmo desenho; exporta SVG, DXF e PDF e importa de volta", async ({ page }) => {
  const editor = await Editor.openBlank(page);
  await editor.line({ x: 0, y: 0 }, { x: 120, y: 0 });
  await editor.circle({ x: 60, y: 50 }, 20);
  await editor.rectangle({ x: 0, y: 80 }, 100, 40);
  await editor.expectEntities(3);

  const saved = await editor.exportJson();
  await editor.newBlankDrawing();
  await editor.importFile("Importar JSON", "desenho.json", Buffer.from(JSON.stringify(saved)));
  await editor.expectEntities(3);
  expect((await editor.exportJson()).entities).toEqual(saved.entities);

  const svg = await editor.exportSvg();
  expect(svg.toString("utf8")).toContain("<svg");
  await editor.newBlankDrawing();
  await editor.importFile("Importar SVG", "desenho.svg", svg);
  await editor.expectEntities(3);

  const dxf = await editor.exportDxf();
  expect(dxf.toString("latin1")).toContain("SECTION");
  expect(dxf.toString("latin1").trimEnd().endsWith("EOF")).toBe(true);
  await editor.newBlankDrawing();
  await editor.importFile("Importar DWG/DXF", "desenho.dxf", dxf);
  await editor.expectEntities(3);
  expect(types(await editor.exportJson())).toContain("circle");

  const pdf = await editor.exportPdf();
  expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  expect(pdf.length).toBeGreaterThan(500);
});

// Aberto por http://ip-do-servidor o navegador não oferece crypto.randomUUID.
test("desenha mesmo sem crypto.randomUUID, como num acesso por HTTP", async ({ page }) => {
  await page.addInitScript(() => {
    delete (Crypto.prototype as { randomUUID?: unknown }).randomUUID;
  });
  const editor = await Editor.openBlank(page);

  await editor.line({ x: 0, y: 0 }, { x: 100, y: 0 });
  await editor.circle({ x: 50, y: 60 }, 20);

  await editor.expectEntities(2);
});
