// Referências externas (MVP 5.10): anexar um arquivo, ver as camadas virtuais, recortar (XCLIP), exportar (SVG e DXF
// incorporando ou mantendo o XREF), incorporar, desanexar e acompanhar um desenho da nuvem que mudou.
import { expect, test } from "./support/fixtures.js";
import { Editor, type ExportedDocument } from "./support/editor.js";
import { Api, CloudPanel, uniqueEmail } from "./support/cloud.js";
import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";

type XrefDocument = ExportedDocument & { xrefs?: ReadonlyArray<Record<string, unknown>>; blocks?: ReadonlyArray<Record<string, unknown>> };

// DXF mínimo (R12, milímetros): uma parede de 200 mm na camada PAREDES (vermelha) e um eixo de 100 mm em EIXOS.
const SOURCE_DXF = [
  "0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", "4", "0", "ENDSEC",
  "0", "SECTION", "2", "TABLES",
  "0", "TABLE", "2", "LAYER", "70", "3",
  "0", "LAYER", "2", "0", "70", "0", "62", "7", "6", "CONTINUOUS",
  "0", "LAYER", "2", "PAREDES", "70", "0", "62", "1", "6", "CONTINUOUS",
  "0", "LAYER", "2", "EIXOS", "70", "0", "62", "3", "6", "CONTINUOUS",
  "0", "ENDTAB", "0", "ENDSEC",
  "0", "SECTION", "2", "ENTITIES",
  "0", "LINE", "8", "PAREDES", "10", "0", "20", "0", "11", "200", "21", "0",
  "0", "LINE", "8", "EIXOS", "10", "0", "20", "0", "11", "0", "21", "100",
  "0", "ENDSEC", "0", "EOF"
].join("\n");

const xrefDocument = async (editor: Editor): Promise<XrefDocument> => (await editor.exportJson()) as XrefDocument;

// Anexa o arquivo pelo botão do ribbon e posiciona a inserção digitando o ponto.
async function attachFile(editor: Editor, name: string, data: string, referenceName: string, at = "0,0"): Promise<void> {
  const { page } = editor;
  await page.getByRole("tab", { name: "Inserir" }).click();
  await page.getByTestId("ribbon-xattach").click();
  await page.getByTestId("xref-tab-file").click();
  await page.getByTestId("xref-file-input").setInputFiles({ name, mimeType: "application/dxf", buffer: Buffer.from(data, "latin1") });
  await expect(page.getByTestId("xref-name")).not.toHaveValue("");
  await page.getByTestId("xref-name").fill(referenceName);
  await page.getByTestId("xref-confirm").click();
  // A origem é lida e a ferramenta Insert já vem com a referência escolhida, esperando o ponto.
  await expect(page.locator(".cad-command-line")).toContainText(`[Insert] "${referenceName}"`);
  await editor.command(at);
  await editor.escape();
}

// Abre o menu de exportar DXF, escolhe como tratar as referências e baixa o arquivo.
async function exportDxfWith(page: Page, xrefs: "bind" | "keep"): Promise<string> {
  const bar = page.getByLabel("Acesso rapido");
  await bar.getByRole("button", { name: /^Exportar arquivo/ }).click();
  await bar.getByRole("menuitem", { name: "Exportar DXF…", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByTestId("dxf-xrefs").selectOption(xrefs);
  const [download] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("button", { name: "Exportar", exact: true }).click()]);

  return (await readFile(await download.path())).toString("latin1");
}

test("anexa um arquivo como referência: camadas virtuais, recorte, SVG e DXF incorporado ou mantido", async ({ page }) => {
  const editor = await Editor.openBlank(page);
  await attachFile(editor, "predio.dxf", SOURCE_DXF, "Predio");
  await editor.expectEntities(1);

  // O desenho guarda só o vínculo e a inserção: nada da geometria nem das camadas da origem.
  const attached = await xrefDocument(editor);
  expect(attached.entities[0]).toMatchObject({ type: "block", blockName: "Predio" });
  expect(attached.xrefs).toHaveLength(1);
  expect(attached.xrefs![0]).toMatchObject({ name: "Predio", source: { kind: "file", fileName: "predio.dxf" } });
  expect(attached.layers.some((layer) => layer.name.includes("|"))).toBe(false);
  expect(attached.blocks ?? []).toEqual([]);

  // As camadas da referência aparecem no painel (NOME|camada), com cor, visibilidade e espessura só para este desenho.
  await page.getByTitle("Camadas", { exact: true }).click();
  const layers = page.getByTestId("xref-layers");
  await expect(layers.getByTestId("xref-layer-Predio|PAREDES")).toBeVisible();
  await expect(layers.getByTestId("xref-layer-Predio|EIXOS")).toBeVisible();

  // Ocultar a camada EIXOS some com a linha do SVG (a de 100 mm) e é um comando só (desfazer volta).
  expect((await editor.exportSvg()).toString("utf8")).toMatch(/y2="100"|y2="-100"/);
  await layers.getByRole("button", { name: "Ocultar Predio|EIXOS" }).click();
  await expect.poll(async () => (await editor.exportSvg()).toString("utf8")).not.toMatch(/y2="100"|y2="-100"/);
  await page.getByRole("button", { name: "Desfazer" }).click();
  await expect.poll(async () => (await editor.exportSvg()).toString("utf8")).toMatch(/y2="100"|y2="-100"/);

  // XCLIP: escolhe a inserção, depois o retângulo por dois cantos digitados (50,-20 e 150,60).
  await editor.calibrate();
  await editor.command("xclip");
  await editor.click(100, 0);
  await editor.command("50,-20");
  await editor.command("150,60");
  await expect(page.locator(".cad-command-line")).toContainText("Inserção recortada");
  const clipped = await xrefDocument(editor);
  expect((clipped.entities[0] as { clip?: unknown }).clip).toHaveLength(4);

  // A parede (0 a 200) ficou de 50 a 150; o eixo vertical (x = 0) saiu inteiro do recorte.
  await expect.poll(async () => (await editor.exportSvg()).toString("utf8")).toMatch(/x1="50"[^>]*x2="150"/);
  const svg = (await editor.exportSvg()).toString("utf8");
  expect(svg).not.toMatch(/x2="200"/);

  // DXF incorporado: as camadas ganham o prefixo e o arquivo abre sem a origem.
  const bound = await exportDxfWith(page, "bind");
  expect(bound).toContain("Predio$0$PAREDES");
  expect(bound).not.toContain("predio.dxf");

  // DXF mantendo o XREF: o bloco carrega o caminho do arquivo e o desenho não leva a geometria da origem.
  const kept = await exportDxfWith(page, "keep");
  expect(kept).toContain("predio.dxf");
  expect(kept).not.toContain("Predio$0$PAREDES");
});

test("incorpora a referência (um desfazer) e desanexa; o gerenciador mostra o estado", async ({ page }) => {
  const editor = await Editor.openBlank(page);
  await attachFile(editor, "predio.dxf", SOURCE_DXF, "Predio", "100,100");
  await editor.expectEntities(1);

  await page.getByTestId("ribbon-xref").click();
  const row = page.getByTestId("xref-row-Predio");
  await expect(row).toContainText("Carregada");

  // Incorporar com prefixo: o vínculo some, as camadas e o bloco passam a ser do desenho.
  await row.getByRole("button", { name: "Incorporar…" }).click();
  await page.getByTestId("xref-bind-bind").click();
  await expect(page.getByTestId("xref-empty")).toBeVisible();
  const bound = await xrefDocument(editor);
  expect(bound.xrefs ?? []).toEqual([]);
  expect(bound.layers.map((layer) => layer.name)).toEqual(expect.arrayContaining(["Predio$0$PAREDES", "Predio$0$EIXOS"]));
  expect((bound.blocks ?? []).some((block) => block["name"] === "Predio")).toBe(true);

  // Desfazer devolve a referência (e some com as camadas incorporadas).
  await page.getByRole("dialog", { name: /Referências externas/ }).getByRole("button", { name: "Fechar" }).click();
  await page.getByRole("button", { name: "Desfazer" }).click();
  const undone = await xrefDocument(editor);
  expect(undone.xrefs).toHaveLength(1);
  expect(undone.layers.some((layer) => layer.name.includes("$0$"))).toBe(false);

  // Desanexar apaga o vínculo e as inserções (com confirmação).
  await page.getByTestId("ribbon-xref").click();
  await page.getByTestId("xref-row-Predio").getByRole("button", { name: "Desanexar…" }).click();
  await page.getByTestId("xref-detach-confirm").click();
  await expect(page.getByTestId("xref-empty")).toBeVisible();
  await page.getByRole("dialog", { name: /Referências externas/ }).getByRole("button", { name: "Fechar" }).click();
  await editor.expectEntities(0);
  expect((await xrefDocument(editor)).xrefs ?? []).toEqual([]);
});

test("explodir e editar uma referência externa são recusados com a explicação", async ({ page }) => {
  const editor = await Editor.openBlank(page);
  await attachFile(editor, "predio.dxf", SOURCE_DXF, "Predio");
  await editor.calibrate();

  await page.getByRole("tab", { name: "Início" }).click();
  await editor.tool("Select");
  await editor.click(100, 0);
  await editor.command("explode");
  await expect(page.locator(".cad-command-line")).toContainText("External references cannot be exploded");
  await editor.escape();
  await editor.expectEntities(1);

  await editor.command("bedit Predio");
  await expect(page.locator(".cad-command-line")).toContainText("referência externa");
});

test("um desenho da nuvem como referência: aviso de mudança e recarregar", async ({ request, newPerson }) => {
  const owner = await Api.register(request, uniqueEmail("xref"));
  const { project } = await owner.post<{ project: { id: string } }>("/projects", { name: "Obra" });
  const emptyDocument = {
    schemaVersion: "1.0.0", application: "CAD-WEB", id: "e2e", unit: "mm", precision: 3, metadata: {},
    layers: [{ id: "layer_0", name: "Layer 0", color: "#ffffff", visible: true, locked: false, order: 0 }],
    activeLayerId: "layer_0"
  };
  const withLine = (x2: number) => ({ ...emptyDocument, entities: [{ id: "l1", type: "line", layerId: "layer_0", start: { x: 0, y: 0 }, end: { x: x2, y: 0 } }] });
  const source = (await owner.post<{ drawing: { id: string } }>(`/projects/${project.id}/drawings`, { name: "Estrutura", document: withLine(100) })).drawing;
  await owner.post(`/projects/${project.id}/drawings`, { name: "Arquitetura", document: { ...emptyDocument, entities: [] } });

  const editor = await Editor.open(await newPerson(owner.token));
  const { page } = editor;
  await new CloudPanel(page).openDrawing("Obra", "Arquitetura");

  // Anexa o desenho "Estrutura" da nuvem e insere em 0,0.
  await page.getByRole("tab", { name: "Inserir" }).click();
  await page.getByTestId("ribbon-xattach").click();
  await page.getByTestId("xref-project").selectOption({ label: "Obra" });
  await page.getByTestId("xref-drawing").selectOption({ label: "Estrutura" });
  await page.getByTestId("xref-name").fill("Estrutura");
  await page.getByTestId("xref-confirm").click();
  await expect(page.locator(".cad-command-line")).toContainText('[Insert] "Estrutura"');
  await editor.command("0,0");
  await editor.escape();
  await editor.expectEntities(1);
  expect((await editor.exportSvg()).toString("utf8")).toMatch(/x2="100"/);

  // Quem edita a origem salva uma versão nova: o aviso aparece (a verificação roda ao voltar o foco à janela).
  await owner.put(`/drawings/${source.id}`, { document: withLine(300) });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.getByTestId("ribbon-xref").click();
  await expect(page.getByTestId("xref-outdated")).toBeVisible();

  // Recarregar traz o desenho novo (300 mm) sem mexer no documento do host.
  await page.getByTestId("xref-reload-all").click();
  await expect(page.getByTestId("xref-outdated")).toBeHidden();
  await page.getByRole("dialog", { name: /Referências externas/ }).getByRole("button", { name: "Fechar" }).click();
  await expect.poll(async () => (await editor.exportSvg()).toString("utf8")).toMatch(/x2="300"/);
  const host = await xrefDocument(editor);
  expect(host.entities).toHaveLength(1);
  expect(host.xrefs![0]).toMatchObject({ source: { kind: "cloud", name: "Estrutura" } });
});
