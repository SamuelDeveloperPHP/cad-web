// Layouts completos (MVP 7.4): editar o modelo através de uma janela (MSPACE), pan e zoom dentro dela gravados num
// único comando, janela travada, giro da vista, janela poligonal e a ida e volta dos layouts pelo DXF.
import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures.js";
import { Editor, type ExportedDocument, type ExportedEntity } from "./support/editor.js";

type ViewportJson = ExportedEntity & Readonly<{ scale: number; center: { x: number; y: number }; twist?: number; clip?: ReadonlyArray<{ x: number; y: number }>; locked?: boolean }>;
type WithLayouts = ExportedDocument & Readonly<{ layouts?: ReadonlyArray<{ id: string; name: string; entities: ReadonlyArray<ExportedEntity> }> }>;

async function viewports(editor: Editor): Promise<{ document: WithLayouts; list: ViewportJson[] }> {
  const document = (await editor.exportJson()) as WithLayouts;
  const list = (document.layouts?.[0]?.entities ?? []).filter((entity): entity is ViewportJson => entity.type === "viewport");
  return { document, list };
}

// Desenha um retângulo no modelo e abre um layout (sem moldura) com a janela sobre o modelo inteiro.
async function openLayoutOverModel(page: Page): Promise<Editor> {
  const editor = await Editor.openBlank(page);
  await editor.rectangle({ x: 0, y: 0 }, 4000, 3000);
  await editor.expectEntities(1);
  await page.getByRole("button", { name: "Novo layout" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Moldura e legenda").uncheck();
  await dialog.getByRole("button", { name: "Criar layout" }).click();
  await expect(page.getByRole("button", { name: "PAPEL", exact: true })).toBeVisible();
  return editor;
}

async function selectAllInPaper(editor: Editor, page: Page): Promise<void> {
  await editor.command("ze");
  await editor.tool("Select");
  const box = (await page.locator("canvas").first().boundingBox())!;
  await page.mouse.move(box.x + 4, box.y + 4);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 4, box.y + box.height - 4, { steps: 6 });
  await page.mouse.up();
}

const propertyInput = (page: Page, label: string) => page.getByText(label, { exact: true }).locator("xpath=following-sibling::div//input");

test("edita o modelo através da janela ativa, sem sujar o papel", async ({ page }) => {
  const editor = await openLayoutOverModel(page);

  // No papel só existe a janela; o modelo tem o retângulo.
  await editor.expectEntities(1);
  await page.getByRole("button", { name: "PAPEL", exact: true }).click();
  await expect(page.getByRole("button", { name: "MODELO", exact: true })).toHaveAttribute("aria-pressed", "true");

  // As coordenadas digitadas valem no modelo (4000 × 3000 mm), não no papel (mm de papel).
  await editor.line({ x: 0, y: 0 }, { x: 4000, y: 3000 });
  await editor.expectEntities(2);

  const { document, list } = await viewports(editor);
  expect(document.entities).toHaveLength(2);
  expect(document.entities.map((entity) => entity.type)).toEqual(["rectangle", "line"]);
  expect(document.layouts?.[0]?.entities.map((entity) => entity.type)).toEqual(["viewport"]);
  expect(list).toHaveLength(1);

  // Desfazer tira a linha do modelo (um único histórico) e voltar ao papel mostra de novo só a janela.
  await editor.command("undo");
  await editor.expectEntities(1);
  await page.getByRole("button", { name: "MODELO", exact: true }).click();
  await expect(page.getByRole("button", { name: "PAPEL", exact: true })).toHaveAttribute("aria-pressed", "false");
  await editor.expectEntities(1);
});

test("pan e zoom dentro da janela viram um comando só e a janela travada não muda", async ({ page }) => {
  const editor = await openLayoutOverModel(page);
  const before = (await viewports(editor)).list[0]!;

  await editor.command("mspace");
  await expect(page.getByRole("button", { name: "MODELO", exact: true })).toBeVisible();

  // Várias voltas da roda sobre a janela: a vista muda, mas o desfazer devolve tudo de uma vez.
  const box = (await page.locator("canvas").first().boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -240);
  await page.waitForTimeout(900);

  const zoomed = (await viewports(editor)).list[0]!;
  expect(zoomed.scale).toBeGreaterThan(before.scale);

  await editor.command("undo");
  const restored = (await viewports(editor)).list[0]!;
  expect(restored.scale).toBeCloseTo(before.scale, 12);
  expect(restored.center.x).toBeCloseTo(before.center.x, 6);
  expect(restored.center.y).toBeCloseTo(before.center.y, 6);

  // Trava a janela pelas propriedades; com ela travada a roda não mexe na vista.
  await page.getByRole("button", { name: "MODELO", exact: true }).click();
  await selectAllInPaper(editor, page);
  await page.getByLabel("Janela travada").check();
  await editor.escape();
  await editor.command("mspace");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -240);
  await page.waitForTimeout(900);

  const locked = (await viewports(editor)).list[0]!;
  expect(locked.locked).toBe(true);
  expect(locked.scale).toBeCloseTo(before.scale, 12);
  await expect(editor.message).toContainText("travada");
});

test("giro da vista impede a edição pela janela; janela poligonal sai no JSON e no DXF", async ({ page }) => {
  const editor = await openLayoutOverModel(page);

  // Giro de 30° (anti-horário na tela, como no AutoCAD) pelas propriedades.
  await selectAllInPaper(editor, page);
  const twist = propertyInput(page, "Giro da vista (°)");
  await twist.fill("30");
  await twist.press("Enter");

  const turned = (await viewports(editor)).list[0]!;
  // No desenho o ângulo vale no sentido do eixo Y para baixo: 30° na tela é 2π − π/6.
  expect(turned.twist).toBeCloseTo(2 * Math.PI - Math.PI / 6, 9);

  // Com a vista girada o modelo não é editado por ela: avisa e continua no papel.
  await editor.escape();
  await editor.command("mspace");
  await expect(editor.message).toContainText("girada");
  await expect(page.getByRole("button", { name: "PAPEL", exact: true })).toHaveAttribute("aria-pressed", "false");

  // Janela poligonal: três pontos e C para fechar.
  await editor.command("mview");
  await editor.command("p");
  await editor.command("20,20");
  await editor.command("150,20");
  await editor.command("85,120");
  await editor.command("c");

  const { document, list } = await viewports(editor);
  expect(list).toHaveLength(2);
  const polygon = list[1]!;
  expect(polygon.clip).toHaveLength(3);
  // O modelo inteiro cabe dentro do triângulo: a escala é a da menor janela que o comporta.
  expect(polygon.scale).toBeGreaterThan(0);
  expect(document.layouts).toHaveLength(1);

  // Com o layout aberto, o SVG é a folha: papel, janelas recortadas pelo contorno e a vista girada da primeira.
  const svg = (await editor.exportSvg()).toString("utf8");
  expect(svg).toContain("<clipPath");
  expect(svg).toContain("rotate(");

  // O DXF R2018 leva o layout, as duas janelas e o recorte da poligonal.
  const dxf = (await editor.exportDxf()).toString("latin1");
  expect(dxf).toContain("AcDbViewport");
  expect(dxf).toContain("AcDbLayout");
  expect((dxf.match(/AcDbViewport/g) ?? []).length).toBeGreaterThanOrEqual(3);

  // Importar o mesmo DXF devolve o layout com as duas janelas (a principal do DXF não vira janela).
  await editor.importFile("Importar DWG/DXF", "folha.dxf", Buffer.from(dxf, "latin1"));
  await expect(page.getByRole("tab", { name: /Layout/ }).first()).toBeVisible();
  const imported = await viewports(editor);
  expect(imported.list).toHaveLength(2);
  expect(imported.list.some((entity) => entity.clip?.length === 3)).toBe(true);
});

// Mede a conversão tela → coordenadas lidas na barra de status (as do modelo, com a janela ativa).
async function measure(page: Page, editor: Editor): Promise<(x: number, y: number) => { x: number; y: number }> {
  const read = async (label: string) => Number.parseFloat((await editor.status(label).textContent()) ?? "");
  const box = (await page.locator("canvas").first().boundingBox())!;
  const a = { x: Math.round(box.x + box.width * 0.4), y: Math.round(box.y + box.height * 0.6) };
  const b = { x: Math.round(box.x + box.width * 0.6), y: Math.round(box.y + box.height * 0.4) };

  await page.mouse.move(a.x, a.y);
  await expect.poll(async () => Number.isFinite(await read("X"))).toBe(true);
  const worldA = { x: await read("X"), y: await read("Y") };
  await page.mouse.move(b.x, b.y);
  await expect.poll(async () => await read("X")).not.toBe(worldA.x);
  const worldB = { x: await read("X"), y: await read("Y") };
  const scale = (b.x - a.x) / (worldB.x - worldA.x);

  return (x, y) => ({ x: a.x + (x - worldA.x) * scale, y: a.y - (y - worldA.y) * scale });
}

test("duplo clique ativa a janela, a seleção age no modelo e clicar no papel volta", async ({ page }) => {
  const editor = await openLayoutOverModel(page);
  const box = (await page.locator("canvas").first().boundingBox())!;

  // Duplo clique dentro da janela (ferramenta Select) a ativa.
  await editor.tool("Select");
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.getByRole("button", { name: "MODELO", exact: true })).toHaveAttribute("aria-pressed", "true");
  await editor.expectEntities(1);

  // Clicar na borda inferior do retângulo (no modelo, y = 0) seleciona o objeto do modelo; Delete o apaga.
  const toScreen = await measure(page, editor);
  const edge = toScreen(2000, 0);
  await page.mouse.click(edge.x, edge.y);
  await page.keyboard.press("Delete");
  await editor.expectEntities(0);
  await editor.command("undo");
  await editor.expectEntities(1);

  // Um clique no papel, fora da janela, volta ao espaço papel (e o desenho continua com o retângulo no modelo).
  await page.mouse.click(box.x + 3, box.y + 3);
  await expect(page.getByRole("button", { name: "PAPEL", exact: true })).toHaveAttribute("aria-pressed", "false");
  const { document } = await viewports(editor);
  expect(document.entities.map((entity) => entity.type)).toEqual(["rectangle"]);
});
