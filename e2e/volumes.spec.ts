// Volumes de terraplenagem (MVP 6.4.1): volume entre dois levantamentos e alinhamento com camadas de material,
// correção de curvatura e transporte. Os pontos entram por um arquivo JSON, como se viessem de dois levantamentos.
import { expect, test } from "./support/fixtures.js";
import { Editor, type ExportedDocument } from "./support/editor.js";

type Layer = Readonly<{ id: string; name: string; color: string; visible: boolean; locked: boolean; order: number }>;

const layer = (id: string, name: string, order: number): Layer => ({ id, name, color: "#ffffff", visible: true, locked: false, order });

// Grade de pontos de 25 em 25 m (o desenho está em mm; a cota, em m).
function surveyDocument(): string {
  const entities: Array<Record<string, unknown>> = [];

  for (let i = 0; i <= 8; i++) {
    for (let j = -2; j <= 2; j++) {
      const x = i * 25000;
      const y = j * 25000;

      // Terreno sobe 2 m ao longo dos 200 m do eixo; o "depois" é o mesmo terreno 2 m mais alto, com a espessura
      // variando de 1 m a 3 m de um lado ao outro (média de 2 m).
      entities.push({ id: `a${i}_${j}`, type: "point", layerId: "antes", position: { x, y }, elevation: 100 + (i * 25) / 100 });
      entities.push({ id: `d${i}_${j}`, type: "point", layerId: "depois", position: { x, y }, elevation: 102 + (i * 25) / 100 + j * 0.5 });
    }
  }

  return JSON.stringify({
    schemaVersion: "1.0.0",
    application: "CAD-WEB",
    id: "volumes-e2e",
    unit: "mm",
    precision: 3,
    metadata: {},
    layers: [layer("layer_0", "Layer 0", 0), layer("antes", "LEV_ANTES", 1), layer("depois", "LEV_DEPOIS", 2)],
    activeLayerId: "layer_0",
    dimensionStyles: [{ id: "dimstyle_standard", name: "Standard", textHeight: 12, arrowSize: 6, extensionOffset: 2, extensionOvershoot: 3, precision: 2, unitSuffix: " mm", arrowType: "tick", isDefault: true }],
    activeDimensionStyleId: "dimstyle_standard",
    entities
  });
}

type WithAlignments = ExportedDocument & Readonly<{ alignments?: ReadonlyArray<{ earthwork?: { curvature?: boolean; materials?: ReadonlyArray<{ name: string }>; haul?: { freeHaul: number } } }> }>;

test("calcula o volume entre dois levantamentos, desenha o quadro com um desfazer e baixa a planilha", async ({ page }) => {
  const editor = await Editor.openBlank(page);
  await editor.importFile("Importar JSON", "levantamentos.json", Buffer.from(surveyDocument()));
  await editor.expectEntities(90);

  await editor.command("volsup");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Volume entre superfícies").first()).toBeVisible();

  await dialog.getByLabel("Superfície de referência").selectOption({ label: "LEV_ANTES (45)" });
  await dialog.getByLabel("Superfície comparada").selectOption({ label: "LEV_DEPOIS (45)" });
  await dialog.getByRole("button", { name: "Calcular" }).click();

  // Os pontos cobrem 200 m × 100 m e a diferença é de 2 m em toda a área: 40 000 m³ de aterro, nenhum corte.
  const result = dialog.getByTestId("surface-volume-result");
  await expect(result).toContainText("40000,00 m³");
  await expect(result).toContainText("20000,00 m²");
  await expect(result).toContainText("0,00 m³");

  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "CSV do volume" }).click();
  expect((await download).suggestedFilename()).toBe("volume-entre-superficies.csv");

  await dialog.getByRole("button", { name: "Desenhar no projeto" }).click();
  await expect(dialog.getByRole("button", { name: /Desenhado/ })).toBeDisabled();
  await dialog.getByRole("button", { name: "Fechar", exact: true }).click();

  const drawn = (await editor.exportJson()).entities.length;
  expect(drawn).toBeGreaterThan(90);

  const exported = await editor.exportJson();
  expect(exported.layers.map((item) => item.name)).toEqual(expect.arrayContaining(["VOLUME_SUPERFICIES", "ESPESSURA_ATERRO"]));

  // Um único desfazer remove o quadro e as curvas.
  await page.getByRole("button", { name: "Desfazer" }).click();
  await editor.expectEntities(90);
});

test("alinhamento com correção de curvatura, camadas de material e transporte", async ({ page }) => {
  const editor = await Editor.openBlank(page);
  await editor.importFile("Importar JSON", "levantamentos.json", Buffer.from(surveyDocument()));
  await editor.expectEntities(90);

  // Eixo de 200 m ao longo do levantamento, escolhido com o mouse.
  await editor.calibrate();
  await editor.line({ x: 0, y: 0 }, { x: 200000, y: 0 });
  await editor.expectEntities(91);
  await editor.tool("Select");
  await editor.click(100, 0);
  await editor.command("alinhamento");

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Alinhamento, perfil e seções")).toBeVisible();

  // Greide em nível na cota 101: corta o trecho alto e aterra o baixo.
  await dialog.getByRole("tab", { name: "Superfície" }).click();
  await dialog.getByRole("tab", { name: "Greide" }).click();
  await dialog.getByRole("button", { name: "Adicionar PIV" }).click();
  await dialog.getByRole("button", { name: "Adicionar PIV" }).click();
  await dialog.getByLabel("Cota do PIV 1").fill("101");
  await dialog.getByLabel("Cota do PIV 2").fill("101");

  await dialog.getByRole("tab", { name: "Volumes" }).click();
  await expect(dialog.getByTestId("volume-totals")).toBeVisible();

  await dialog.getByLabel("Correção de curvatura").check();
  await dialog.getByRole("button", { name: "Adicionar camada" }).click();
  await dialog.getByRole("button", { name: "Adicionar camada" }).click();
  await expect(dialog.getByTestId("material-1")).toBeVisible();
  await dialog.getByLabel("Camada 2 aproveitável").uncheck();
  await dialog.getByLabel("Limite da camada 2 (estaca: valor)").fill("0: 0,5; 200: 0,5");

  await dialog.getByLabel("Distribuir o transporte").check();
  await dialog.getByLabel("Transporte livre (m)").fill("30");
  await dialog.getByLabel("Distância ao bota-fora (m)").fill("500");

  // Totais por material e a distribuição do transporte aparecem com os números do kernel.
  const materials = dialog.getByTestId("material-totals");
  await expect(materials).toContainText("Solo");
  await expect(materials).toContainText("Rocha");
  await expect(dialog.getByTestId("haul-summary")).toContainText("Momento total");
  await expect(dialog.getByTestId("curvature-summary")).toBeVisible();

  // Um limite fora do formato avisa e não apaga o que já estava salvo.
  await dialog.getByLabel("Limite da camada 2 (estaca: valor)").fill("0: abc");
  await expect(dialog.getByRole("alert")).toContainText("formato");
  await dialog.getByLabel("Limite da camada 2 (estaca: valor)").fill("0: 0,5; 200: 0,5");
  await expect(dialog.getByRole("alert")).toHaveCount(0);

  await dialog.getByRole("button", { name: "Salvar e desenhar" }).click();
  await expect(dialog).toHaveCount(0);

  const exported = (await editor.exportJson()) as WithAlignments;
  const earthwork = exported.alignments?.[0]?.earthwork;

  expect(earthwork?.curvature).toBe(true);
  expect(earthwork?.materials?.map((material) => material.name)).toEqual(["Solo", "Rocha"]);
  expect(earthwork?.haul?.freeHaul).toBe(30);
  expect(exported.layers.map((item) => item.name)).toEqual(expect.arrayContaining(["VOLUME_QUADRO", "VOLUME_MASSA", "VOLUME_TRANSPORTE"]));

  // Reabre: as escolhas voltaram.
  await editor.command("volumes");
  const again = page.getByRole("dialog");
  await expect(again.getByLabel("Correção de curvatura")).toBeChecked();
  await expect(again.getByTestId("material-totals")).toContainText("Rocha");
});
