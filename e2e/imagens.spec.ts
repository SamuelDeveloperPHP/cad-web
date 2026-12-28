// Imagens raster (MVP 5.9.1): inserir, ajustar, exportar (PDF, SVG, DXF em ZIP), reimportar pedindo os arquivos
// e levar o arquivo da imagem pela nuvem para outro navegador.
import { expect, test } from "./support/fixtures.js";
import { Editor, type ExportedDocument } from "./support/editor.js";
import { Api, CloudPanel, uniqueEmail } from "./support/cloud.js";
import { solidPng } from "./support/png.js";
import { readZipEntries } from "./support/zip.js";
import type { Page } from "@playwright/test";

type ImageDocument = ExportedDocument & { images?: ReadonlyArray<Record<string, unknown>> };

const PNG = solidPng(40, 20, [220, 30, 30]);

// Inserir → Imagem: o arquivo vem do seletor do navegador e o ponto e a largura são digitados.
async function insertImage(editor: Editor, name: string, png: Buffer, point = "0,0", width = "200"): Promise<void> {
  await editor.page.getByRole("tab", { name: "Inserir" }).click();
  const [chooser] = await Promise.all([editor.page.waitForEvent("filechooser"), editor.page.getByRole("button", { name: "Imagem", exact: true }).click()]);
  await chooser.setFiles({ name, mimeType: "image/png", buffer: png });
  await expect(editor.page.getByText("[Imagem] Clique o ponto de inserção")).toBeVisible();
  await editor.command(point);
  await editor.command(width);
}

const imageDocument = async (editor: Editor): Promise<ImageDocument> => (await editor.exportJson()) as ImageDocument;

// Uma cor "avermelhada" em alguma das camadas de canvas: a imagem foi mesmo desenhada.
const hasRedPixel = (page: Page): Promise<boolean> =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll("canvas")).some((canvas) => {
      const context = canvas.getContext("2d");
      if (context === null || canvas.width === 0) return false;
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);

      for (let index = 0; index < data.length; index += 4 * 7) {
        if (data[index]! > 170 && data[index + 1]! < 90 && data[index + 2]! < 90 && data[index + 3]! > 200) return true;
      }

      return false;
    })
  );

test("insere uma imagem, ajusta no painel e a vê desenhada; vai no PDF, no SVG e no DXF em ZIP", async ({ page }) => {
  const editor = await Editor.openBlank(page);
  await insertImage(editor, "planta.png", PNG);
  await editor.expectEntities(1);

  const inserted = await imageDocument(editor);
  const entity = inserted.entities[0]!;
  expect(entity.type).toBe("image");
  // 200 mm de largura para 40 pixels: 5 mm por pixel, e a altura segue a proporção (100 mm).
  expect(entity["width"]).toBe(40);
  expect(entity["height"]).toBe(20);
  expect(entity["u"]).toEqual({ x: 5, y: 0 });
  expect(inserted.images).toHaveLength(1);
  expect(inserted.images![0]).toMatchObject({ name: "planta.png", format: "png", width: 40, height: 20 });
  expect(String(inserted.images![0]!["hash"])).toMatch(/^[0-9a-f]{64}$/);

  // A imagem decodificada chega ao canvas.
  await editor.calibrate();
  await expect.poll(() => hasRedPixel(page)).toBe(true);

  // Painel de propriedades: brilho é gravado só quando difere do padrão.
  const brightness = page.getByText("Brightness (0–100)", { exact: true }).locator("xpath=..").locator("input");
  await brightness.fill("70");
  await brightness.press("Enter");
  await expect.poll(async () => (await imageDocument(editor)).entities[0]!["brightness"]).toBe(70);
  await brightness.fill("50");
  await brightness.press("Enter");
  await expect.poll(async () => (await imageDocument(editor)).entities[0]!["brightness"]).toBeUndefined();

  // SVG com os pixels embutidos; PDF com a imagem como objeto.
  const svg = (await editor.exportSvg()).toString("utf8");
  expect(svg).toContain("<image");
  expect(svg).toContain("data:image/png;base64,");
  const pdf = (await editor.exportPdf()).toString("latin1");
  expect(pdf).toContain("/Subtype /Image");

  // O DXF com imagens vira um ZIP: o DXF, o arquivo da imagem e o IMAGEDEF com o caminho relativo.
  const file = await editor.exportDxfFile();
  expect(file.name).toBe("cad-web-drawing.zip");
  const entries = readZipEntries(file.data);
  expect(Object.keys(entries).sort()).toEqual(["cad-web-drawing.dxf", "imagens/planta.png"]);
  expect(entries["imagens/planta.png"]!.equals(PNG)).toBe(true);
  const dxf = entries["cad-web-drawing.dxf"]!.toString("latin1");
  expect(dxf).toContain("IMAGEDEF");
  expect(dxf).toContain("imagens/planta.png");
});

test("importa um DXF com imagem, pede os arquivos pelo nome e a imagem passa a ter arquivo", async ({ page }) => {
  const editor = await Editor.openBlank(page);
  await insertImage(editor, "planta.png", PNG);
  await editor.expectEntities(1);
  const dxf = readZipEntries((await editor.exportDxfFile()).data)["cad-web-drawing.dxf"]!;

  await editor.newBlankDrawing();
  await editor.importFile("Importar DWG/DXF", "desenho.dxf", dxf);
  await editor.expectEntities(1);

  // O DXF traz só o caminho: a janela de arquivos abre sozinha avisando que falta o arquivo.
  const dialog = page.getByRole("dialog", { name: "Imagens do desenho" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("image-files-missing")).toContainText("1 imagem(ns) sem o arquivo");
  expect(((await imageDocument(editor)).images ?? [])[0]!["hash"]).toBeUndefined();

  // Um arquivo com outro nome não casa; o de mesmo nome (sem diferenciar caixa) casa.
  await dialog.getByTestId("image-files-input").setInputFiles({ name: "outra.png", mimeType: "image/png", buffer: PNG });
  await expect(dialog.getByText("Nenhum dos 1 arquivo(s) escolhido(s)")).toBeVisible();
  await dialog.getByTestId("image-files-input").setInputFiles({ name: "PLANTA.PNG", mimeType: "image/png", buffer: PNG });
  await expect(dialog.getByText("1 imagem(ns) receberam o arquivo")).toBeVisible();
  await expect(dialog.getByTestId("image-files-missing")).toBeHidden();
  await expect.poll(async () => String(((await imageDocument(editor)).images ?? [])[0]!["hash"])).toMatch(/^[0-9a-f]{64}$/);

  // Desfazer devolve a imagem ao estado sem arquivo (um único comando).
  await dialog.getByRole("button", { name: "Fechar" }).click();
  await page.getByRole("button", { name: "Desfazer" }).click();
  expect(((await imageDocument(editor)).images ?? [])[0]!["hash"]).toBeUndefined();
});

test("o arquivo da imagem sobe para a nuvem e chega a outro navegador", async ({ request, newPerson }) => {
  const owner = await Api.register(request, uniqueEmail("imagens"));
  const { project } = await owner.post<{ project: { id: string } }>("/projects", { name: "Obra" });
  await owner.post(`/projects/${project.id}/drawings`, { name: "Planta", document: { schemaVersion: "1.0.0", application: "CAD-WEB", id: "e2e", unit: "mm", precision: 3, metadata: {}, layers: [{ id: "layer_0", name: "Layer 0", color: "#ffffff", visible: true, locked: false, order: 0 }], activeLayerId: "layer_0", entities: [] } });

  const author = await Editor.open(await newPerson(owner.token));
  await new CloudPanel(author.page).openDrawing("Obra", "Planta");
  await insertImage(author, "planta.png", PNG);
  await author.expectEntities(1);

  const [drawing] = (await owner.get<{ drawings: Array<{ id: string }> }>(`/projects/${project.id}/drawings`)).drawings;
  const hash = String(((await imageDocument(author)).images ?? [])[0]!["hash"]);

  // O arquivo sobe sozinho, sem ação de ninguém, e fica no servidor pelo hash.
  await expect
    .poll(async () => (await owner.get<{ assets: Array<{ hash: string }> }>(`/drawings/${drawing!.id}/assets`)).assets.map((asset) => asset.hash))
    .toContain(hash);

  // Outro navegador, sem o arquivo: abre o desenho e o arquivo é baixado sozinho.
  const reader = await Editor.open(await newPerson(owner.token));
  await new CloudPanel(reader.page).openDrawing("Obra", "Planta");
  await reader.expectEntities(1);
  await reader.page.getByRole("tab", { name: "Inserir" }).click();
  await reader.page.getByRole("button", { name: "Arquivos", exact: true }).click();
  const dialog = reader.page.getByRole("dialog", { name: "Imagens do desenho" });
  await expect(dialog.getByText("Neste navegador")).toBeVisible();
  await dialog.getByRole("button", { name: "Fechar" }).click();
  await reader.calibrate();
  await expect.poll(() => hasRedPixel(reader.page)).toBe(true);
});
