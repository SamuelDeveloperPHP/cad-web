// Plataformas de terraplanagem (MVP 6.6): o contorno vem de um retângulo selecionado, a cota e os taludes são
// calculados contra o terreno (volume exato), o resultado é desenhado com um único desfazer e a definição fica no
// desenho para atualizar ou remover depois.
import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures.js";
import { Editor, type ExportedDocument } from "./support/editor.js";

type Layer = Readonly<{ id: string; name: string; color: string; visible: boolean; locked: boolean; order: number }>;

const layer = (id: string, name: string, order: number): Layer => ({ id, name, color: "#ffffff", visible: true, locked: false, order });

// Terreno de 100 m × 100 m (desenho em mm, cotas em m) que sobe 1 cm por metro em X, e um retângulo de 20 m × 20 m no meio.
function terrainDocument(): string {
  const entities: Array<Record<string, unknown>> = [];

  for (let i = 0; i <= 4; i++) {
    for (let j = 0; j <= 4; j++) {
      entities.push({ id: `p${i}_${j}`, type: "point", layerId: "terreno", position: { x: i * 25000, y: j * 25000 }, elevation: 100 + i * 0.25 });
    }
  }

  entities.push({ id: "contorno", type: "rectangle", layerId: "layer_0", x: 40000, y: 40000, width: 20000, height: 20000 });

  return JSON.stringify({
    schemaVersion: "1.0.0",
    application: "CAD-WEB",
    id: "plataformas-e2e",
    unit: "mm",
    precision: 3,
    metadata: {},
    layers: [layer("layer_0", "Layer 0", 0), layer("terreno", "TERRENO", 1)],
    activeLayerId: "layer_0",
    dimensionStyles: [{ id: "dimstyle_standard", name: "Standard", textHeight: 12, arrowSize: 6, extensionOffset: 2, extensionOvershoot: 3, precision: 2, unitSuffix: " mm", arrowType: "tick", isDefault: true }],
    activeDimensionStyleId: "dimstyle_standard",
    entities
  });
}

async function selectAll(editor: Editor, page: Page): Promise<void> {
  await editor.command("ze");
  await editor.tool("Select");
  const box = (await page.locator("canvas").first().boundingBox())!;
  await page.mouse.move(box.x + 4, box.y + 4);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 4, box.y + box.height - 4, { steps: 6 });
  await page.mouse.up();
}

type WithPlatforms = ExportedDocument & Readonly<{ platforms?: ReadonlyArray<{ id: string; name: string; elevation: { mode: string; elevation: number }; cut: { ratio: number }; fill: { ratio: number } }> }>;

test("calcula a plataforma, desenha com um desfazer, atualiza a cota e remove", async ({ page }) => {
  const editor = await Editor.openBlank(page);
  await editor.importFile("Importar JSON", "terreno.json", Buffer.from(terrainDocument()));
  await editor.expectEntities(26);

  // Seleciona tudo por janela: o contorno é o retângulo (os pontos não formam polígono).
  await selectAll(editor, page);

  await editor.command("plataforma");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Plataforma de terraplanagem").first()).toBeVisible();
  await expect(dialog.getByTestId("platform-outline")).toContainText("Contorno com 4 vértices");

  // Cota 1 m acima do terreno médio da área (100,5 m): 20 m × 20 m × 1 m = 400 m³ de aterro só na plataforma.
  await dialog.getByLabel("Cota da plataforma (m)").fill("101,5");
  await dialog.getByRole("button", { name: "Calcular" }).click();

  const result = dialog.getByTestId("platform-result");
  await expect(result).toBeVisible();
  await expect(result.getByRole("row", { name: /Corte total/ })).toContainText("0,00 m³");
  await expect(result.getByRole("row", { name: /Aterro na plataforma/ })).toContainText("400,00 m³");
  await expect(result.getByRole("alert")).toHaveCount(0);

  const total = await result.getByRole("row", { name: /Aterro total/ }).textContent();
  const totalFill = Number.parseFloat((/Aterro total([\d.,]+) m³/.exec(total ?? "") ?? [])[1]?.replace(".", "").replace(",", ".") ?? "NaN");

  // Os taludes de aterro (2H:1V) somam volume além dos 400 m³ da plataforma.
  expect(totalFill).toBeGreaterThan(400);
  expect(totalFill).toBeLessThan(520);

  // A planilha sai com os mesmos números.
  const [download] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("button", { name: "CSV dos volumes" }).click()]);
  const csv = await readFile(await download.path(), "utf8");

  expect(csv).toContain("Plataforma;0,00;400,00");

  await dialog.getByRole("button", { name: "Salvar e desenhar" }).click();
  await expect(dialog.getByText(/gravada e desenhada/)).toBeVisible();
  await dialog.getByRole("button", { name: "Fechar", exact: true }).click();

  const saved = (await editor.exportJson()) as WithPlatforms;
  const platform = saved.platforms?.[0];

  expect(saved.platforms).toHaveLength(1);
  expect(platform).toMatchObject({ name: "Plataforma 1", elevation: { mode: "flat", elevation: 101.5 }, cut: { ratio: 1.5 }, fill: { ratio: 2 } });

  const drawn = saved.entities.filter((entity) => entity.id.startsWith(`${platform!.id}:`));
  const layerNames = saved.layers.map((item) => item.name);

  expect(drawn.length).toBeGreaterThan(10);
  expect(layerNames).toEqual(expect.arrayContaining(["PLATAFORMA_PE_ATERRO", "PLATAFORMA_TRACOS", "PLATAFORMA_QUADRO"]));
  expect(layerNames).not.toContain("PLATAFORMA_CRISTA_CORTE");

  const table = drawn.find((entity) => entity.type === "text") as unknown as { content: string } | undefined;

  expect(table?.content).toContain("PLATAFORMA PLATAFORMA 1");
  expect(table?.content).toContain("ATERRO: ");

  // Um único desfazer tira a definição e todo o desenho (e as camadas que ela criou).
  await editor.command("undo");
  const undone = (await editor.exportJson()) as WithPlatforms;

  expect(undone.platforms).toBeUndefined();
  expect(undone.entities).toHaveLength(26);
  expect(undone.layers.map((item) => item.name)).not.toContain("PLATAFORMA_PE_ATERRO");

  await editor.command("redo");
  expect(((await editor.exportJson()) as WithPlatforms).platforms).toHaveLength(1);

  // Reabre: a definição guardada volta no formulário; muda a cota e redesenha sem duplicar nada.
  await editor.command("plataforma");
  const again = page.getByRole("dialog");
  await expect(again.getByLabel("Plataforma", { exact: true })).toHaveValue(platform!.id);
  await expect(again.getByLabel("Cota da plataforma (m)")).toHaveValue("101,5");
  await again.getByLabel("Cota da plataforma (m)").fill("102,5");
  await again.getByRole("button", { name: "Calcular" }).click();
  await expect(again.getByTestId("platform-result").getByRole("row", { name: /Aterro na plataforma/ })).toContainText("800,00 m³");
  await again.getByRole("button", { name: "Atualizar o desenho" }).click();
  await again.getByRole("button", { name: "Fechar", exact: true }).click();

  const updated = (await editor.exportJson()) as WithPlatforms;
  const ids = updated.entities.map((entity) => entity.id);

  expect(updated.platforms?.[0]?.elevation.elevation).toBe(102.5);
  expect(new Set(ids).size).toBe(ids.length);
  expect(updated.entities.filter((entity) => entity.id.startsWith(`${platform!.id}:`)).length).toBeGreaterThan(10);

  // Remover apaga a definição e o desenho dela.
  await editor.command("plataforma");
  const last = page.getByRole("dialog");
  await last.getByRole("button", { name: "Remover plataforma" }).click();
  await expect(last.getByText(/Plataforma removida/)).toBeVisible();
  await last.getByRole("button", { name: "Fechar", exact: true }).click();

  const removed = (await editor.exportJson()) as WithPlatforms;

  expect(removed.platforms).toBeUndefined();
  expect(removed.entities).toHaveLength(26);
});

test("avisa quando o talude não encontra o terreno e quando falta contorno", async ({ page }) => {
  const editor = await Editor.openBlank(page);
  await editor.importFile("Importar JSON", "terreno.json", Buffer.from(terrainDocument()));
  await editor.expectEntities(26);

  // Sem nada selecionado não há contorno: o botão Calcular fica desligado e a janela explica o que fazer.
  await editor.command("plataforma");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("platform-outline")).toContainText("Sem contorno");
  await expect(dialog.getByRole("button", { name: "Calcular" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Fechar", exact: true }).click();

  // Com o contorno selecionado, uma cota muito acima do terreno faz o talude passar da área levantada: o resultado avisa.
  await selectAll(editor, page);
  await editor.command("plataforma");
  const open = page.getByRole("dialog");
  await open.getByLabel("Cota da plataforma (m)").fill("140");
  await open.getByRole("button", { name: "Calcular" }).click();
  await expect(open.getByTestId("platform-result").getByRole("alert").filter({ hasText: "talude" }).first()).toBeVisible();
  await open.getByRole("button", { name: "Fechar", exact: true }).click();
});
