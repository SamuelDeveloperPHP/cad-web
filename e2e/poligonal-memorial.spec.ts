// Poligonal e memorial descritivo (MVP 6.8): medidas digitadas, planilha colada, entrada por ângulos e leitura de um
// contorno selecionado; fechamento, ajuste, área, memorial em texto, planilha CSV, desenho com um único desfazer e a
// definição guardada no desenho para editar depois.
import { readFile } from "node:fs/promises";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures.js";
import { Editor, type ExportedDocument } from "./support/editor.js";

type StoredTraverse = Readonly<{ id: string; name: string; kind: string; entry: string; adjustment: string; start: { northing: number; easting: number }; stations: ReadonlyArray<{ name: string; azimuth?: number; angle?: number; distance?: number; neighbor?: string }>; memorial: { property: string } }>;
type WithTraverses = ExportedDocument & Readonly<{
  traverses?: ReadonlyArray<StoredTraverse>;
  georeference?: { datum: string; zone: number; hemisphere: string; originEasting: number; originNorthing: number };
}>;

const decimalNumber = (text: string): number => Number.parseFloat(text.replace(/\./g, "").replace(",", "."));

/** Número que vem depois de um rótulo numa linha da tabela de resultados ("Área5.000,00 m²" → 5000). */
async function numberAfter(result: Locator, label: RegExp | string): Promise<number> {
  const text = (await result.getByRole("row", { name: label }).first().textContent()) ?? "";
  const match = /([\d.]+,\d+)/.exec(text.replace(typeof label === "string" ? label : "", ""));

  return match === null ? Number.NaN : decimalNumber(match[1]!);
}

async function fillVertices(dialog: Locator, directions: ReadonlyArray<string>, distances: ReadonlyArray<string>): Promise<void> {
  for (const [index, direction] of directions.entries()) {
    await dialog.getByLabel(`Direção do vértice ${index + 1}`).fill(direction);
    await dialog.getByLabel(`Distância do vértice ${index + 1}`).fill(distances[index]!);
  }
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

test("digita as medidas, confere o fechamento, escreve o memorial e desenha com um desfazer", async ({ page }) => {
  const editor = await Editor.openBlank(page);

  await editor.command("poligonal");
  const dialog = page.getByRole("dialog", { name: "Poligonal e memorial descritivo" });
  await expect(dialog).toBeVisible();

  // Terreno retangular de 100 m × 50 m caminhado no sentido horário; o último lado erra 3 cm (fecha em 1 : 10 001).
  await dialog.getByLabel("Norte do primeiro vértice (m)").fill("7000000");
  await dialog.getByLabel("Leste do primeiro vértice (m)").fill("300000");
  await dialog.getByRole("button", { name: "Adicionar vértice" }).click();
  await expect(dialog.getByLabel("Nome do vértice 4")).toHaveValue("P4");
  await fillVertices(dialog, ["90", "180", "270", "0"], ["100", "50", "100", "50,03"]);
  await dialog.getByLabel("Confrontante do vértice 1").fill("Rua das Flores");
  await dialog.getByLabel("Confrontante do vértice 2").fill("Lote 13");
  await dialog.getByLabel("Tolerância linear (1:N, opcional)").fill("5000");

  const result = dialog.getByTestId("traverse-result");
  await expect(result.getByRole("row", { name: /Erro de fechamento linear/ })).toContainText("0,0300 m");
  await expect(result.getByRole("row", { name: /^Precisão/ })).toContainText("1 : 10.001");
  await expect(result.getByRole("row", { name: /^Precisão/ })).toContainText("Dentro da tolerância");

  // Com uma tolerância mais exigente a mesma poligonal passa a ser reprovada.
  await dialog.getByLabel("Tolerância linear (1:N, opcional)").fill("20000");
  await expect(result.getByRole("row", { name: /^Precisão/ })).toContainText("Acima da tolerância");
  await expect(result.getByRole("alert").first()).toBeVisible();

  // O ajuste (Bowditch) distribui o erro: o perímetro ajustado fica entre as distâncias medidas e a área perto de 5 000 m².
  const area = await numberAfter(result, /^Área/);

  expect(area).toBeGreaterThan(4995);
  expect(area).toBeLessThan(5005);
  expect(await numberAfter(result, /^Perímetro/)).toBeCloseTo(300.03, 1);

  await dialog.getByLabel("Imóvel", { exact: true }).fill("Lote 12 da Quadra B");
  await dialog.getByLabel("Proprietário").fill("Maria da Silva");
  await dialog.getByLabel("Localização").fill("Rua das Flores, Centro, Curitiba/PR");
  await dialog.getByLabel("Responsável técnico").fill("João Souza");
  await dialog.getByLabel("Conselho e número").fill("CREA-PR 123456");
  await dialog.getByLabel("Local da assinatura").fill("Curitiba");
  await dialog.getByLabel("Data do memorial").fill("2026-03-15");

  const memorial = dialog.getByLabel("Texto do memorial");
  await expect(memorial).toHaveValue(/MEMORIAL DESCRITIVO/);
  await expect(memorial).toHaveValue(/Imóvel: Lote 12 da Quadra B/);
  await expect(memorial).toHaveValue(/Inicia-se a descrição deste perímetro no vértice P1, de coordenadas N 7\.000\.000,00 m e E 300\.000,00 m/);
  await expect(memorial).toHaveValue(/segue confrontando com Rua das Flores, com azimute de/);
  await expect(memorial).toHaveValue(/Curitiba, 15 de março de 2026\./);
  await expect(memorial).toHaveValue(/CREA-PR 123456/);

  // O memorial e a planilha saem em arquivo.
  const [memorialDownload] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("button", { name: "Baixar memorial (TXT)" }).click()]);
  const memorialFile = await readFile(await memorialDownload.path(), "utf8");

  expect(memorialDownload.suggestedFilename()).toBe("memorial-poligonal-1.txt");
  expect(memorialFile).toContain("Lote 12 da Quadra B");
  expect(memorialFile).toContain("Maria da Silva");

  const [csvDownload] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("button", { name: "Baixar planilha (CSV)" }).click()]);
  const csv = await readFile(await csvDownload.path(), "utf8");

  expect(csvDownload.suggestedFilename()).toBe("poligonal-poligonal-1.csv");
  expect(csv).toContain("P1-P2;");
  expect(csv).toContain("Rua das Flores");

  // Desenha: o desenho não tinha georreferência, então ela nasce com o primeiro vértice na origem.
  await dialog.getByRole("button", { name: "Salvar e desenhar" }).click();
  await expect(dialog.getByTestId("traverse-saved")).toContainText("gravada e desenhada");
  await dialog.getByRole("button", { name: "Fechar", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  const saved = (await editor.exportJson()) as WithTraverses;
  const traverse = saved.traverses?.[0];

  expect(saved.traverses).toHaveLength(1);
  expect(traverse).toMatchObject({ name: "Poligonal 1", kind: "closed", entry: "direction", adjustment: "bowditch", start: { northing: 7000000, easting: 300000 }, memorial: { property: "Lote 12 da Quadra B" } });
  expect(traverse!.stations.map((station) => station.distance)).toEqual([100, 50, 100, 50.03]);
  expect(saved.georeference).toMatchObject({ datum: "SIRGAS2000", zone: 23, hemisphere: "S", originEasting: 300000, originNorthing: 7000000 });

  const drawn = saved.entities.filter((entity) => entity.id.startsWith(`${traverse!.id}:`));

  expect(drawn.length).toBeGreaterThan(8);
  expect(saved.layers.map((layer) => layer.name)).toEqual(expect.arrayContaining(["POLIGONAL", "POLIGONAL_VERTICES", "POLIGONAL_TEXTO", "POLIGONAL_QUADRO"]));
  expect(drawn.some((entity) => entity.type === "polyline")).toBe(true);
  expect(drawn.filter((entity) => entity.type === "point").map((entity) => entity.name)).toEqual(["P1", "P2", "P3", "P4"]);
  expect(drawn.filter((entity) => entity.type === "text")).toHaveLength(4);
  expect(drawn.find((entity) => entity.type === "annotation")).toMatchObject({ kind: "table", title: "Quadro de coordenadas — Poligonal 1" });

  // Um único desfazer tira a definição, o desenho, as camadas e a georreferência criadas; refazer traz tudo de volta.
  await editor.command("undo");
  const undone = (await editor.exportJson()) as WithTraverses;

  expect(undone.traverses).toBeUndefined();
  expect(undone.georeference).toBeUndefined();
  expect(undone.entities).toHaveLength(0);
  expect(undone.layers.map((layer) => layer.name)).not.toContain("POLIGONAL");

  await editor.command("redo");
  expect(((await editor.exportJson()) as WithTraverses).traverses).toHaveLength(1);

  // Reabrir mostra a poligonal guardada, com os valores nos mesmos campos.
  await editor.command("poligonal");
  const again = page.getByRole("dialog", { name: "Poligonal e memorial descritivo" });

  await expect(again.getByLabel("Poligonal", { exact: true })).toHaveValue(traverse!.id);
  await expect(again.getByLabel("Nome da poligonal")).toHaveValue("Poligonal 1");
  await expect(again.getByLabel("Direção do vértice 2")).toHaveValue(/^180°/);
  await expect(again.getByLabel("Distância do vértice 4")).toHaveValue("50,03");
  await expect(again.getByLabel("Confrontante do vértice 2")).toHaveValue("Lote 13");

  // Remover tira só a definição e o desenho dela; desfazer traz de volta.
  await again.getByRole("button", { name: "Remover a poligonal do desenho" }).click();
  await expect(again.getByTestId("traverse-saved")).toContainText("removida");
  await again.getByRole("button", { name: "Fechar", exact: true }).click();
  expect(((await editor.exportJson()) as WithTraverses).traverses).toBeUndefined();
  await editor.command("undo");
  expect(((await editor.exportJson()) as WithTraverses).traverses).toHaveLength(1);
});

test("lê uma planilha colada com azimutes, rumos e confrontantes e aponta a linha com erro", async ({ page }) => {
  const editor = await Editor.openBlank(page);

  await editor.command("memorial");
  const dialog = page.getByRole("dialog", { name: "Poligonal e memorial descritivo" });

  await dialog.getByLabel("Norte do primeiro vértice (m)").fill("7395000");
  await dialog.getByLabel("Leste do primeiro vértice (m)").fill("330000");
  await dialog.locator("summary", { hasText: "Colar ou abrir uma planilha" }).click();

  // Linha com erro: nada é aplicado e a mensagem diz a linha.
  await dialog.getByLabel("Planilha de vértices", { exact: true }).fill("P1;abc;10\nP2;10;10");
  await dialog.getByRole("button", { name: "Aplicar planilha" }).click();
  await expect(dialog.getByText('Linha 1: azimute ou rumo "abc" não é válido.')).toBeVisible();
  await expect(dialog.getByLabel("Nome do vértice 3")).toBeVisible();
  await expect(dialog.getByLabel("Nome do vértice 4")).toHaveCount(0);

  // Planilha certa, com cabeçalho, graus-minutos-segundos, rumo só com o ponto cardeal e vírgula decimal.
  await dialog.getByLabel("Planilha de vértices", { exact: true }).fill([
    "Vértice\tDireção\tDistância\tConfrontante",
    "M-01\t90°00'00\"\t100,00\tRua A",
    "M-02\tS\t50,00\tLote 2",
    "M-03\t270\t100,00\tRua B",
    "M-04\tN\t50,00\tLote 3"
  ].join("\n"));
  await dialog.getByRole("button", { name: "Aplicar planilha" }).click();

  await expect(dialog.getByLabel("Nome do vértice 4")).toHaveValue("M-04");
  await expect(dialog.getByLabel("Direção do vértice 2")).toHaveValue(/^180°00'00"/);
  await expect(dialog.getByLabel("Confrontante do vértice 1")).toHaveValue("Rua A");

  const result = dialog.getByTestId("traverse-result");
  await expect(result.getByRole("row", { name: /^Área/ })).toContainText("5.000,00 m²");
  await expect(result.getByRole("row", { name: /^Área/ })).toContainText("0,5000 ha");
  await expect(result.getByRole("row", { name: /Sentido/ })).toContainText("Horário");
  await expect(dialog.getByLabel("Texto do memorial")).toHaveValue(/confrontando com Lote 2, com azimute de 180°00'00" e distância de 50,00 m, até o vértice M-03/);

  // Direções em rumo: o mesmo valor aparece como rumo e digitar um rumo funciona.
  await dialog.getByLabel("Formato das direções").selectOption("bearing");
  await expect(dialog.getByLabel("Direção do vértice 1")).toHaveValue(/^N 90°.* L$|^L$/);
  await dialog.getByLabel("Direção do vértice 4").fill("N 0°00'00\" L");
  await expect(result.getByRole("row", { name: /^Área/ })).toContainText("5.000,00 m²");

  // O memorial pode usar rumos no texto.
  await dialog.getByLabel("Direções no memorial").selectOption("bearing");
  await expect(dialog.getByLabel("Texto do memorial")).toHaveValue(/com rumo de S.* e distância de 50,00 m/);
  void editor;
});

test("entrada por ângulos mostra o erro angular, a correção e a tolerância", async ({ page }) => {
  const editor = await Editor.openBlank(page);

  await editor.command("poligonal");
  const dialog = page.getByRole("dialog", { name: "Poligonal e memorial descritivo" });

  await dialog.getByLabel("Norte do primeiro vértice (m)").fill("7000000");
  await dialog.getByLabel("Leste do primeiro vértice (m)").fill("300000");
  await dialog.getByLabel("Forma de entrada").selectOption("angle");
  await dialog.getByLabel("Tipo de ângulo").selectOption("left");
  await dialog.getByRole("button", { name: "Adicionar vértice" }).click();
  await dialog.getByLabel("Azimute do primeiro lado", { exact: true }).fill("90");

  // No sentido horário o ângulo à esquerda é o interno: 90° em cada vértice, com 10" a mais no primeiro.
  for (const [index, distance] of ["100", "50", "100", "50"].entries()) {
    await dialog.getByLabel(`Ângulo do vértice ${index + 1}`).fill(index === 0 ? "90°00'10\"" : "90");
    await dialog.getByLabel(`Distância do vértice ${index + 1}`).fill(distance);
  }

  await dialog.getByLabel("Tolerância angular (segundos por √n, opcional)").fill("30");

  const result = dialog.getByTestId("traverse-result");
  await expect(result.getByRole("row", { name: /^Erro angular/ })).toContainText("0°00'10\"");
  await expect(result.getByRole("row", { name: /^Erro angular/ })).toContainText("0°00'02,5\"");
  await expect(result.getByRole("row", { name: /^Tolerância angular/ })).toContainText("Dentro da tolerância");

  // Tolerância apertada: o mesmo erro passa a ser reprovado e a janela avisa.
  await dialog.getByLabel("Tolerância angular (segundos por √n, opcional)").fill("2");
  await expect(result.getByRole("row", { name: /^Tolerância angular/ })).toContainText("Acima da tolerância");

  const area = await numberAfter(result, /^Área/);

  expect(area).toBeGreaterThan(4990);
  expect(area).toBeLessThan(5010);

  // Poligonal ligada pede o ponto de chegada.
  await dialog.getByLabel("Tipo de poligonal").selectOption("connected");
  await expect(dialog.getByLabel("Norte do ponto de chegada (m)")).toBeVisible();
  await expect(dialog.getByLabel("Azimute do último lado")).toBeVisible();
  void editor;
});

test("lê os vértices de um contorno selecionado e guarda a poligonal sem redesenhar", async ({ page }) => {
  const editor = await Editor.openBlank(page);
  const document = {
    schemaVersion: "1.0.0",
    application: "CAD-WEB",
    id: "poligonal-e2e",
    unit: "mm",
    precision: 3,
    metadata: {},
    layers: [{ id: "layer_0", name: "Layer 0", color: "#ffffff", visible: true, locked: false, order: 0 }],
    activeLayerId: "layer_0",
    dimensionStyles: [{ id: "dimstyle_standard", name: "Standard", textHeight: 12, arrowSize: 6, extensionOffset: 2, extensionOvershoot: 3, precision: 2, unitSuffix: " mm", arrowType: "tick", isDefault: true }],
    activeDimensionStyleId: "dimstyle_standard",
    georeference: { datum: "SIRGAS2000", zone: 23, hemisphere: "S", originEasting: 300000, originNorthing: 7000000 },
    entities: [{ id: "contorno", type: "polyline", layerId: "layer_0", closed: true, points: [{ x: 0, y: 0 }, { x: 80000, y: 0 }, { x: 80000, y: 30000 }, { x: 0, y: 30000 }] }]
  };

  await editor.importFile("Importar JSON", "contorno.json", Buffer.from(JSON.stringify(document)));
  await editor.expectEntities(1);
  await selectAll(editor, page);

  await editor.command("poligonal");
  const dialog = page.getByRole("dialog", { name: "Poligonal e memorial descritivo" });

  // O contorno de 80 m × 30 m vira uma poligonal fechada com quatro vértices e 2 400 m².
  await expect(dialog.getByLabel("Nome do vértice 4")).toBeVisible();
  await expect(dialog.getByLabel("Nome do vértice 5")).toHaveCount(0);
  await expect(dialog.getByLabel("Leste do primeiro vértice (m)")).toHaveValue("300000");
  await expect(dialog.getByLabel("Norte do primeiro vértice (m)")).toHaveValue("7000000");

  const result = dialog.getByTestId("traverse-result");
  await expect(result.getByRole("row", { name: /^Área/ })).toContainText("2.400,00 m²");
  await expect(result.getByRole("row", { name: /^Perímetro/ })).toContainText("220,00 m");
  await expect(dialog.getByRole("table", { name: "Coordenadas ajustadas" })).toContainText("300.080,000");

  // A georreferência do desenho já existe: não há o que criar e a janela diz isso.
  await expect(dialog.getByLabel("Criar a georreferência")).toHaveCount(0);

  await dialog.getByLabel("Imóvel", { exact: true }).fill("Gleba 3");
  await dialog.getByRole("button", { name: "Salvar sem desenhar" }).click();
  await expect(dialog.getByTestId("traverse-saved")).toContainText("Definição gravada");
  await dialog.getByRole("button", { name: "Fechar", exact: true }).click();

  const saved = (await editor.exportJson()) as WithTraverses;

  expect(saved.traverses).toHaveLength(1);
  expect(saved.traverses![0]).toMatchObject({ kind: "closed", adjustment: "none", start: { easting: 300000, northing: 7000000 }, memorial: { property: "Gleba 3" } });
  expect(saved.traverses![0]!.stations).toHaveLength(4);
  // Só a definição foi gravada: o desenho continua com o contorno e nada mais.
  expect(saved.entities).toHaveLength(1);
  expect(saved.layers.map((layer) => layer.name)).not.toContain("POLIGONAL");
});
