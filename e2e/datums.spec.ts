// Datums da topografia (MVP 6.1.1): importar pontos em outro datum, converter a georreferência do desenho para
// outro datum ou fuso (um desfazer), grade NTv2 carregada pela pessoa (guardada no navegador) e CSV em outro sistema.
// Os valores de referência vêm do PROJ (pyproj 3.8 / PROJ 9.8): São Paulo em SAD 69 e em SIRGAS 2000, e a divisa dos fusos 22 e 23.
import { readFile } from "node:fs/promises";
import { expect, test } from "./support/fixtures.js";
import { Editor, type ExportedDocument } from "./support/editor.js";
import { buildNtv2 } from "./support/ntv2.js";

const SAD69 = { easting: 333287.31176770903, northing: 7394579.31319997 };
const SIRGAS = { easting: 333242.240762886, northing: 7394533.590764483 };
// A mesma coordenada com a grade sintética de e2e/support/ntv2.ts (PROJ: hgridshift).
const SAD69_GRID = { easting: 333258.8558310821, northing: 7394649.5168110095 };
const ZONE_22 = { easting: 813915.8488452733, northing: 7785706.161439883 };

type Georeferenced = ExportedDocument & Readonly<{
  // O JSON nativo grava a unidade do desenho em "unit".
  unit: string;
  georeference?: { datum: string; zone: number; hemisphere: string; originEasting: number; originNorthing: number; rotation?: number; scale?: number };
}>;

const decimal = (value: number) => value.toFixed(3).replace(".", ",");

function csv(rows: ReadonlyArray<Readonly<{ name: string; easting: number; northing: number }>>): Buffer {
  return Buffer.from(["Ponto;E;N;Z", ...rows.map((row) => `${row.name};${decimal(row.easting)};${decimal(row.northing)};760,0`)].join("\n"), "utf8");
}

async function importFile(editor: Editor, name: string, buffer: Buffer, choose?: (dialog: ReturnType<Editor["page"]["getByRole"]>) => Promise<void>): Promise<void> {
  await editor.command("pontos");
  const dialog = editor.page.getByRole("dialog");
  await dialog.getByLabel("Arquivo de pontos").setInputFiles({ name, mimeType: "text/csv", buffer });
  await choose?.(dialog);
  await dialog.getByRole("button", { name: /^Importar \d+ pontos$/ }).click();
  await expect(dialog).toHaveCount(0);
}

const georeference = async (editor: Editor) => ((await editor.exportJson()) as Georeferenced).georeference!;

test("importa em SAD 69, converte para SIRGAS 2000 e desfaz; a grade NTv2 guardada muda o resultado", async ({ page }) => {
  const editor = await Editor.openBlank(page);

  // O desenho ainda não tem georreferência: o sistema escolhido na importação passa a ser o do desenho.
  await importFile(editor, "lev_sad69.csv", csv([{ name: "P1", ...SAD69 }]), async (dialog) => {
    await dialog.getByLabel("Datum", { exact: true }).selectOption({ label: "SAD 69 (GRS67)" });
  });
  await editor.expectEntities(1);

  const original = await georeference(editor);

  expect(original).toMatchObject({ datum: "SAD69", zone: 23, hemisphere: "S" });

  // Converter para SIRGAS 2000 (mesmo fuso): só a origem se desloca, pelas três translações.
  await editor.command("converterdatum");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("convert-current")).toContainText("SAD 69 (GRS67) · fuso 23S");
  await dialog.getByLabel("Datum", { exact: true }).selectOption({ label: "SIRGAS 2000 (GRS80)" });
  await expect(dialog.getByTestId("convert-plan")).toContainText("Só a origem muda");
  await expect(dialog.getByTestId("datum-grid-SAD69")).toContainText("sem grade NTv2");
  await dialog.getByRole("button", { name: "Converter", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  const converted = await georeference(editor);

  expect(converted.datum).toBe("SIRGAS2000");
  expect(converted.rotation).toBeUndefined();
  expect(converted.originEasting).toBeCloseTo(original.originEasting + (SIRGAS.easting - SAD69.easting), 2);
  expect(converted.originNorthing).toBeCloseTo(original.originNorthing + (SIRGAS.northing - SAD69.northing), 2);
  // A barra de status passa a mostrar o datum e o fuso do E/N.
  await expect(editor.status("UTM")).toHaveText("SIRGAS 2000 (GRS80) · fuso 23S");

  // Um Ctrl+Z desfaz a conversão inteira.
  await editor.command("undo");
  expect(await georeference(editor)).toEqual(original);

  // Carrega a grade NTv2 do SAD 69: o resultado passa a ser o do PROJ com a grade.
  await editor.command("converterdatum");
  const withGrid = page.getByRole("dialog");
  await withGrid.getByLabel("Datum", { exact: true }).selectOption({ label: "SIRGAS 2000 (GRS80)" });
  await withGrid.getByLabel("Grade NTv2 de SAD 69 (GRS67)").setInputFiles({ name: "sad69_sp.gsb", mimeType: "application/octet-stream", buffer: buildNtv2() });
  await expect(withGrid.getByTestId("datum-grid-SAD69")).toContainText("sad69_sp.gsb");
  await withGrid.getByRole("button", { name: "Converter", exact: true }).click();
  await expect(withGrid).toHaveCount(0);

  const gridded = await georeference(editor);

  expect(gridded.originEasting).toBeCloseTo(original.originEasting + (SAD69_GRID.easting - SAD69.easting), 2);
  expect(gridded.originNorthing).toBeCloseTo(original.originNorthing + (SAD69_GRID.northing - SAD69.northing), 2);
  await editor.command("undo");

  // A grade fica neste navegador: depois de recarregar a página ela continua carregada e pode ser removida.
  await editor.waitForLocalSave(1);
  await page.reload();
  await editor.expectEntities(1);
  await editor.command("converterdatum");
  const afterReload = page.getByRole("dialog");
  await afterReload.getByLabel("Datum", { exact: true }).selectOption({ label: "SIRGAS 2000 (GRS80)" });
  await expect(afterReload.getByTestId("datum-grid-SAD69")).toContainText("sad69_sp.gsb");
  await afterReload.getByTestId("datum-grid-SAD69").getByRole("button", { name: "Remover grade" }).click();
  await expect(afterReload.getByTestId("datum-grid-SAD69")).toContainText("sem grade NTv2");
  await afterReload.getByRole("button", { name: "Cancelar" }).click();
});

test("arquivo em SAD 69 importado num desenho SIRGAS 2000 cai no mesmo lugar, e o CSV sai em outro datum", async ({ page }) => {
  const editor = await Editor.openBlank(page);

  await importFile(editor, "ref_sirgas.csv", csv([{ name: "A", ...SIRGAS }]));
  expect(await georeference(editor)).toMatchObject({ datum: "SIRGAS2000", zone: 23 });

  // O mesmo ponto físico, escrito em SAD 69.
  await importFile(editor, "lev_sad69.csv", csv([{ name: "B", ...SAD69 }]), async (dialog) => {
    const source = dialog.getByTestId("survey-source-system");
    await source.getByLabel("Datum", { exact: true }).selectOption({ label: "SAD 69 (GRS67)" });
    await expect(source.getByTestId("datum-transform-note")).toContainText("Deslocamento de datum de até");
  });
  await editor.expectEntities(2);

  const document = (await editor.exportJson()) as Georeferenced;
  const [a, b] = ["A", "B"].map((name) => document.entities.find((entity) => entity.name === name)!.position as { x: number; y: number });
  const toMeters = document.unit === "mm" ? 0.001 : document.unit === "cm" ? 0.01 : 1;

  // Os dois pontos coincidem: o arredondamento dos arquivos é de 1 mm e a conversão acerta o PROJ a menos de 1 mm.
  expect(document.unit).toBe("mm");
  expect(Math.hypot((a!.x - b!.x) * toMeters, (a!.y - b!.y) * toMeters)).toBeLessThan(0.002);

  // CSV em SAD 69: os dois pontos voltam às coordenadas do arquivo original.
  await editor.command("exportarpontos");
  const dialog = page.getByRole("dialog");
  await dialog.getByTestId("export-target-system").getByLabel("Datum", { exact: true }).selectOption({ label: "SAD 69 (GRS67)" });
  const [download] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("button", { name: "Exportar 2 ponto(s)" }).click()]);
  const text = await readFile(await download.path(), "utf8");
  const rows = text.replace(/^\uFEFF/, "").trim().split(/\r?\n/).slice(1).map((line) => line.split(";").map((cell) => Number(cell.replace(",", "."))));

  expect(rows).toHaveLength(2);

  for (const [, northing, easting] of rows) {
    expect(Math.abs(easting! - SAD69.easting)).toBeLessThan(0.01);
    expect(Math.abs(northing! - SAD69.northing)).toBeLessThan(0.01);
  }
});

test("troca de fuso 22 → 23 grava o giro e a escala da quadrícula, mesmo num desenho de um ponto só", async ({ page }) => {
  const editor = await Editor.openBlank(page);

  await importFile(editor, "divisa.csv", csv([{ name: "D", ...ZONE_22 }]), async (dialog) => {
    await dialog.getByLabel("Fuso UTM", { exact: true }).fill("22");
  });
  expect(await georeference(editor)).toMatchObject({ datum: "SIRGAS2000", zone: 22 });

  await editor.command("converterdatum");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Fuso UTM", { exact: true }).fill("23");
  await expect(dialog.getByTestId("convert-plan")).toContainText("a origem, o giro e a escala", { ignoreCase: true });
  await dialog.getByRole("button", { name: "Converter", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  const converted = await georeference(editor);

  expect(converted.zone).toBe(23);
  // Convergência de meridianos: a quadrícula do fuso 23 gira ≈ 2,05° (0,0358 rad) em relação à do 22 a 20° S.
  expect(converted.rotation!).toBeGreaterThan(0.034);
  expect(converted.rotation!).toBeLessThan(0.038);
  expect(converted.scale).toBeDefined();
});
