// Transições em espiral, superelevação e superlargura (MVP 6.7): o PI do traçado ganha curva espiral–círculo–espiral, as
// rampas de superelevação e de superlargura saem das curvas, e tudo entra no desenho, nos arquivos e no desfazer.
import { readFile } from "node:fs/promises";
import { expect, test } from "./support/fixtures.js";
import { Editor, type ExportedDocument } from "./support/editor.js";

type Layer = Readonly<{ id: string; name: string; color: string; visible: boolean; locked: boolean; order: number }>;

const layer = (id: string, name: string, order: number): Layer => ({ id, name, color: "#ffffff", visible: true, locked: false, order });

// Terreno plano na cota 100 m (400 m × 300 m, pontos de 20 em 20 m; desenho em mm) e um eixo em polilinha com o PI no centro da
// vista: 180 m para leste e 150 m a 60° à direita (Y para baixo).
function roadDocument(): string {
  const entities: Array<Record<string, unknown>> = [];

  for (let i = 0; i <= 20; i++) {
    for (let j = 0; j <= 15; j++) {
      entities.push({ id: `p${i}_${j}`, type: "point", layerId: "terreno", position: { x: i * 20000, y: j * 20000 }, elevation: 100 });
    }
  }

  const out = { x: 200000 + 150000 * Math.cos(Math.PI / 3), y: 150000 + 150000 * Math.sin(Math.PI / 3) };
  entities.push({ id: "eixo", type: "polyline", layerId: "layer_0", closed: false, points: [{ x: 20000, y: 150000 }, { x: 200000, y: 150000 }, out] });

  return JSON.stringify({
    schemaVersion: "1.0.0",
    application: "CAD-WEB",
    id: "transicoes-e2e",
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

type Alignment = Readonly<{
  id: string;
  segments: ReadonlyArray<{ type: string; length?: number }>;
  superelevation?: Readonly<{ pivot: string; points: ReadonlyArray<{ station: number; left: number; right: number }> }>;
  widening?: ReadonlyArray<{ station: number; left: number; right: number }>;
}>;
type WithAlignments = ExportedDocument & Readonly<{ alignments?: ReadonlyArray<Alignment> }>;

test("curva com espirais, superelevação e superlargura entram no desenho e voltam ao reabrir", async ({ page }) => {
  const editor = await Editor.openBlank(page);
  await editor.importFile("Importar JSON", "estrada.json", Buffer.from(roadDocument()));
  await editor.expectEntities(337);

  // O PI fica no centro da vista (o terreno é simétrico a ele): um clique ali escolhe o eixo.
  await editor.command("ze");
  await editor.tool("Select");
  const box = (await page.locator("canvas").first().boundingBox())!;
  await page.mouse.click(Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2));

  await editor.command("transicao");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Alinhamento, perfil e seções")).toBeVisible();
  await expect(dialog.getByRole("tab", { name: "Curvas" })).toHaveAttribute("aria-selected", "true");

  // Um PI vivo, sem curva: informa raio e espirais e aplica.
  await expect(dialog.getByRole("button", { name: "Remover curva do PI 1" })).toBeDisabled();
  await dialog.getByLabel("Raio do PI 1").fill("150");
  await dialog.getByLabel("Espiral de entrada do PI 1").fill("60");
  await dialog.getByLabel("Espiral de saída do PI 1").fill("60");
  await dialog.getByRole("button", { name: "Aplicar curva do PI 1" }).click();
  await expect(dialog.getByRole("button", { name: "Remover curva do PI 1" })).toBeEnabled();
  await expect(dialog.getByRole("alert")).toHaveCount(0);

  // Espirais longas demais para a deflexão: a janela explica e não muda nada.
  await dialog.getByLabel("Espiral de entrada do PI 1").fill("300");
  await dialog.getByRole("button", { name: "Aplicar curva do PI 1" }).click();
  await expect(dialog.getByRole("alert")).toContainText("espirais somam");
  await dialog.getByLabel("Espiral de entrada do PI 1").fill("60");

  const [curves] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("button", { name: "Baixar tabela de curvas (CSV)" }).click()]);
  const curvesCsv = await readFile(await curves.path(), "utf8");
  expect(curvesCsv).toContain("Espiral–circular–espiral");
  expect(curvesCsv).toContain("150,000;60,000;60,000");

  // Greide em nível na cota do terreno, para as seções terem projeto.
  await dialog.getByRole("tab", { name: "Greide" }).click();
  await dialog.getByRole("button", { name: "Adicionar PIV" }).click();
  await dialog.getByRole("button", { name: "Adicionar PIV" }).click();
  await dialog.getByLabel("Cota do PIV 1").fill("100");
  await dialog.getByLabel("Cota do PIV 2").fill("100");

  // Superelevação de 6 % e superlargura de Voshell nas curvas; seis estacas de superelevação e quatro de superlargura.
  await dialog.getByRole("tab", { name: "Superelevação" }).click();
  await dialog.getByLabel("Superelevação padrão (%)").fill("6");
  await dialog.getByRole("button", { name: "Calcular superlargura (Voshell)" }).click();
  await expect(dialog.getByLabel("Superlargura do PI 1")).toHaveValue("0,74");
  await dialog.getByRole("button", { name: "Gerar tabelas" }).click();
  await expect(dialog.getByLabel(/^Estaca da superelevação \d+$/)).toHaveCount(6);
  await expect(dialog.getByLabel(/^Estaca da superlargura \d+$/)).toHaveCount(4);
  await expect(dialog.getByRole("alert")).toHaveCount(0);

  const [table] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("button", { name: "Baixar superelevação (CSV)" }).click()]);
  expect(await readFile(await table.path(), "utf8")).toContain(";-6,00;6,00;");

  await dialog.getByRole("button", { name: "Salvar e desenhar" }).click();
  await expect(dialog).toBeHidden();

  const saved = (await editor.exportJson()) as WithAlignments;
  const alignment = saved.alignments?.[0];

  expect(saved.alignments).toHaveLength(1);
  expect(alignment?.segments.map((segment) => segment.type)).toEqual(["line", "spiral", "arc", "spiral", "line"]);
  expect(alignment?.superelevation?.pivot).toBe("axis");
  expect(alignment?.superelevation?.points).toHaveLength(6);
  expect(alignment?.superelevation?.points[2]).toMatchObject({ left: -6, right: 6 });
  expect(alignment?.widening?.map((point) => point.right)).toEqual([0, 0.74, 0.74, 0]);

  const drawn = saved.entities.filter((entity) => entity.id.startsWith(`${alignment!.id}:`));
  const texts = drawn.flatMap((entity) => (typeof entity.content === "string" ? [entity.content] : []));

  for (const name of ["TS", "SC", "CS", "ST"]) expect(texts.some((content) => content.startsWith(`${name} `))).toBe(true);
  expect(texts).toContain("SUPERELEV. ESQ. (%)");
  expect(texts.some((content) => content.includes("Inclin. E -6,00 %   D 6,00 %"))).toBe(true);
  expect(texts.some((content) => content.includes("Superlargura E 0,00   D 0,74 m"))).toBe(true);

  // Reabre: a curva e as tabelas voltam no formulário.
  await editor.command("transicao");
  const again = page.getByRole("dialog");
  await expect(again.getByLabel("Raio do PI 1")).toHaveValue("150");
  await expect(again.getByLabel("Espiral de entrada do PI 1")).toHaveValue("60");
  await again.getByRole("tab", { name: "Superelevação" }).click();
  await expect(again.getByLabel(/^Estaca da superelevação \d+$/)).toHaveCount(6);

  // Desfazer a curva: as duas retas voltam, a superelevação some junto com o novo desenho.
  await again.getByRole("tab", { name: "Curvas" }).click();
  await again.getByRole("button", { name: "Remover curva do PI 1" }).click();
  await expect(again.getByRole("button", { name: "Remover curva do PI 1" })).toBeDisabled();
  await again.getByRole("button", { name: "Cancelar" }).click();

  // Um único desfazer tira o alinhamento e todos os desenhos dele.
  await editor.command("undo");
  const undone = (await editor.exportJson()) as WithAlignments;

  expect(undone.alignments).toBeUndefined();
  expect(undone.entities).toHaveLength(337);

  await editor.command("redo");
  expect(((await editor.exportJson()) as WithAlignments).alignments?.[0]?.segments).toHaveLength(5);
});

test("sem curva o painel explica e o vértice vivo pode ganhar curva circular simples", async ({ page }) => {
  const editor = await Editor.openBlank(page);
  await editor.importFile("Importar JSON", "estrada.json", Buffer.from(roadDocument()));
  // A leitura roda em Worker: o zoom só enquadra o desenho depois que as entidades chegam.
  await editor.expectEntities(337);

  await editor.command("ze");
  await editor.tool("Select");
  const box = (await page.locator("canvas").first().boundingBox())!;
  await page.mouse.click(Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2));
  await editor.command("superelevacao");

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("tab", { name: "Superelevação" })).toHaveAttribute("aria-selected", "true");
  await expect(dialog.getByText("Defina o raio das curvas na aba Curvas")).toBeVisible();

  // Curva circular simples (sem espirais): raio 100 m cabe (T = 57,7 m).
  await dialog.getByRole("tab", { name: "Curvas" }).click();
  await dialog.getByLabel("Raio do PI 1").fill("100");
  await dialog.getByRole("button", { name: "Aplicar curva do PI 1" }).click();
  await expect(dialog.getByRole("alert")).toHaveCount(0);

  // Raio grande demais: a tangente passa do início da reta.
  await dialog.getByLabel("Raio do PI 1").fill("900");
  await dialog.getByRole("button", { name: "Aplicar curva do PI 1" }).click();
  await expect(dialog.getByRole("alert")).toContainText("curta demais");
  await dialog.getByRole("button", { name: "Cancelar" }).click();
});
