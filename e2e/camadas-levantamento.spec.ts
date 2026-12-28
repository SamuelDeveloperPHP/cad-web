// Camadas do levantamento (MVP 6.4.2): cada levantamento entra na sua camada e o terreno de cada cálculo
// (alinhamento, curvas, volume entre superfícies) usa só as camadas escolhidas, sem mover pontos.
import { expect, test } from "./support/fixtures.js";
import { Editor, type ExportedDocument } from "./support/editor.js";

// Grade de 5 × 5 pontos de 25 em 25 m em UTM (E, N, Z): o "depois" é o "antes" 2 m mais alto.
function surveyCsv(raise: number): Buffer {
  const lines = ["Ponto;E;N;Z"];

  for (let i = 0; i <= 4; i++) {
    for (let j = 0; j <= 4; j++) {
      const elevation = 100 + i * 0.25 + raise;

      lines.push(`P${i}${j};${(333000 + i * 25).toFixed(3).replace(".", ",")};${(7394000 + j * 25).toFixed(3).replace(".", ",")};${elevation.toFixed(3).replace(".", ",")}`);
    }
  }

  return Buffer.from(lines.join("\n"), "utf8");
}

type WithSurface = ExportedDocument & Readonly<{ alignments?: ReadonlyArray<{ surface: { layerIds?: string[]; breaklineLayerIds?: string[] } }> }>;

async function importSurvey(editor: Editor, name: string, raise: number, layer: string): Promise<void> {
  await editor.command("pontos");
  const dialog = editor.page.getByRole("dialog");
  await expect(dialog.getByText("Importar pontos topográficos")).toBeVisible();
  await dialog.getByLabel("Arquivo de pontos").setInputFiles({ name, mimeType: "text/csv", buffer: surveyCsv(raise) });
  await dialog.getByLabel("Camada de destino").fill(layer);
  await dialog.getByRole("button", { name: /^Importar 25 pontos$/ }).click();
  await expect(dialog).toHaveCount(0);
}

test("cada levantamento entra na sua camada e o terreno de cada cálculo usa só a camada escolhida", async ({ page }) => {
  const editor = await Editor.openBlank(page);

  // O primeiro levantamento vai para a camada pedida; no segundo, o nome do arquivo sugere a camada nova.
  await importSurvey(editor, "lev_antes.csv", 0, "LEV_ANTES");
  await editor.expectEntities(25);

  await editor.command("pontos");
  const importDialog = page.getByRole("dialog");
  await importDialog.getByLabel("Arquivo de pontos").setInputFiles({ name: "lev_depois.csv", mimeType: "text/csv", buffer: surveyCsv(2) });
  await expect(importDialog.getByLabel("Camada de destino")).toHaveValue("lev depois");
  await importDialog.getByLabel("Camada de destino").fill("LEV_ANTES");
  await expect(importDialog.getByTestId("survey-layer-hint")).toContainText("já tem 25 ponto(s)");
  await importDialog.getByLabel("Camada de destino").fill("LEV_DEPOIS");
  await expect(importDialog.getByTestId("survey-layer-hint")).toContainText("Camada nova LEV_DEPOIS");
  await importDialog.getByRole("button", { name: /^Importar 25 pontos$/ }).click();
  await expect(importDialog).toHaveCount(0);
  await editor.expectEntities(50);

  const exported = await editor.exportJson();
  const layerOf = (name: string) => exported.layers.find((layer) => layer.name === name)!.id;

  expect(exported.entities.filter((entity) => entity.layerId === layerOf("LEV_ANTES"))).toHaveLength(25);
  expect(exported.entities.filter((entity) => entity.layerId === layerOf("LEV_DEPOIS"))).toHaveLength(25);

  // Volume entre os dois levantamentos sem mover nenhum ponto: 100 m × 100 m × 2 m = 20 000 m³ de aterro.
  await editor.command("volsup");
  const volume = page.getByRole("dialog");
  await volume.getByLabel("Superfície de referência").selectOption({ label: "LEV_ANTES (25)" });
  await volume.getByLabel("Superfície comparada").selectOption({ label: "LEV_DEPOIS (25)" });
  await volume.getByRole("button", { name: "Calcular" }).click();
  await expect(volume.getByTestId("surface-volume-result")).toContainText("20000,00 m³");

  // "Todos os pontos" mistura as duas camadas: a janela avisa.
  await volume.getByLabel("Superfície de referência").selectOption({ label: "Todos os pontos" });
  await expect(volume.getByRole("alert").filter({ hasText: "mistura" })).toBeVisible();
  await volume.getByRole("button", { name: "Fechar", exact: true }).click();

  // Alinhamento: sem escolha avisa a mistura; com a camada escolhida o aviso some e a escolha é gravada.
  const before = (await editor.exportJson()).entities.length;
  await editor.calibrate();
  // O eixo é desenhado ao lado do nó central da grade, na área visível.
  const center = await editor.viewCenter();
  await editor.line({ x: center.x - 250, y: center.y - 100 }, { x: center.x - 50, y: center.y - 100 });
  await editor.expectEntities(before + 1);
  await editor.tool("Select");
  await editor.click(center.x - 150, center.y - 100);
  await editor.command("alinhamento");

  const alignment = page.getByRole("dialog");
  await alignment.getByRole("tab", { name: "Superfície" }).click();
  await expect(alignment.getByRole("alert").filter({ hasText: "mistura pontos de 2 camadas" })).toBeVisible();
  await alignment.getByLabel("Camada LEV_ANTES", { exact: true }).check();
  await expect(alignment.getByRole("alert").filter({ hasText: "mistura" })).toHaveCount(0);
  await expect(alignment.getByText(/tem 25 pontos com cota/)).toBeVisible();
  await alignment.getByRole("button", { name: "Salvar e desenhar" }).click();
  await expect(alignment).toHaveCount(0);

  const saved = (await editor.exportJson()) as WithSurface;

  expect(saved.alignments?.[0]?.surface.layerIds).toEqual([layerOf("LEV_ANTES")]);

  // Curvas de nível só do "antes": as camadas de saída levam o nome do levantamento.
  await editor.command("curvas");
  const contours = page.getByRole("dialog");
  await expect(contours.getByRole("alert").filter({ hasText: "mistura pontos de 2 camadas" })).toBeVisible();
  await contours.getByLabel("Camada LEV_ANTES").check();
  await expect(contours.getByRole("alert").filter({ hasText: "mistura" })).toHaveCount(0);
  await expect(contours.getByLabel("Conjunto de camadas de saída")).toHaveValue("LEV_ANTES");
  await contours.getByRole("button", { name: "Gerar curvas" }).click();
  await expect(contours.getByText(/sobre 32 triângulos de 25 pontos/)).toBeVisible();
  await contours.getByRole("button", { name: "Fechar", exact: true }).click();

  const withContours = await editor.exportJson();

  expect(withContours.layers.map((layer) => layer.name)).toEqual(expect.arrayContaining(["CURVAS_MESTRAS_LEV_ANTES", "CURVAS_INTERMEDIARIAS_LEV_ANTES"]));
  expect(withContours.layers.map((layer) => layer.name)).not.toContain("CURVAS_MESTRAS");

  // Reabre: a escolha voltou marcada.
  await editor.command("alinhamento");
  const again = page.getByRole("dialog");
  await again.getByRole("tab", { name: "Superfície" }).click();
  await expect(again.getByLabel("Camada LEV_ANTES", { exact: true })).toBeChecked();
  await expect(again.getByLabel("Camada LEV_DEPOIS", { exact: true })).not.toBeChecked();
});
