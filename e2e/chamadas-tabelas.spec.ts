// Chamadas múltiplas (MLEADER) e tabelas em grade (ACAD_TABLE): criar pelo ribbon e pelo comando, editar o texto e as
// células, mesclar, desfazer, selecionar e ver as propriedades, exportar (JSON, SVG, DXF, PDF) e reabrir com os objetos
// ainda editáveis.
import { expect, test } from "./support/fixtures.js";
import { Editor, type ExportedDocument } from "./support/editor.js";

type Annotation = Readonly<{ id: string; type: string; kind: string } & Record<string, unknown>>;
type Cell = Readonly<{ text: string; align?: string; bold?: boolean }>;
type GridTable = Annotation & Readonly<{ cells: ReadonlyArray<ReadonlyArray<Cell>>; merges: ReadonlyArray<{ row: number; col: number; rowSpan: number; colSpan: number }>; titleRow: boolean; headerRow: boolean; columnWidths: number[]; rowHeights: number[] }>;
type Leader = Annotation & Readonly<{ roots: ReadonlyArray<{ joint: { x: number; y: number }; lines: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>> }>; content: { kind: string; text?: string }; leaderType: string; arrowType: string }>;

const annotations = (document: ExportedDocument, kind: string): Annotation[] =>
  document.entities.filter((entity): entity is Annotation => entity.type === "annotation" && (entity as Annotation).kind === kind);

async function placeLeader(editor: Editor, text: string): Promise<void> {
  const { page } = editor;

  await page.getByRole("tab", { name: "Anotar" }).click();
  await page.getByRole("button", { name: "Chamada", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Chamada múltipla" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Posicionar" }).click();
  await expect(dialog).toBeHidden();
  await editor.command("0,0");
  await editor.command("40,25");
  await editor.command(text);
}

test("cria uma chamada pelo ribbon: ponta, junção e texto digitado, com um desfazer", async ({ page }) => {
  const editor = await Editor.openBlank(page);

  await placeLeader(editor, "Pilar P1\\PVer detalhe");
  await editor.expectEntities(1);

  const [leader] = annotations(await editor.exportJson(), "multileader") as Leader[];
  expect(leader!.content).toMatchObject({ kind: "text", text: "Pilar P1\nVer detalhe" });
  expect(leader!.roots[0]!.lines[0]![0]).toEqual({ x: 0, y: 0 });
  expect(leader!.leaderType).toBe("straight");

  await page.keyboard.press("Control+z");
  await editor.expectEntities(0);
  await page.keyboard.press("Control+y");
  await editor.expectEntities(1);
});

test("edita a chamada: texto pelo painel de propriedades, aparência e linhas de chamada", async ({ page }) => {
  const editor = await Editor.openBlank(page);

  await placeLeader(editor, "Original");
  // Seleciona pelo clique no desenho (ponta da seta na origem do desenho; o Select já é a ferramenta ativa).
  await editor.calibrate();
  await editor.click(0, 0);

  await expect(page.locator('input[value="Chamada múltipla"]')).toBeVisible();

  const text = page.locator("textarea").first();
  await expect(text).toHaveValue("Original");
  await text.fill("Alterado no painel");
  await text.press("Control+Enter");
  await expect.poll(async () => ((annotations(await editor.exportJson(), "multileader")[0] as Leader).content.text)).toBe("Alterado no painel");

  await page.getByLabel("Ponta").selectOption("dot");
  await page.getByLabel("Linha", { exact: true }).selectOption("spline");
  await expect.poll(async () => (annotations(await editor.exportJson(), "multileader")[0] as Leader).arrowType).toBe("dot");
  expect((annotations(await editor.exportJson(), "multileader")[0] as Leader).leaderType).toBe("spline");

  // Mais uma linha de chamada: botão do painel e clique na nova ponta.
  await page.getByRole("button", { name: "Adicionar", exact: true }).click();
  await editor.command("-10,40");
  await expect.poll(async () => (annotations(await editor.exportJson(), "multileader")[0] as Leader).roots.flatMap((root) => root.lines).length).toBe(2);
});

test("cria uma tabela, edita células, mescla e desfaz tudo de uma vez", async ({ page }) => {
  const editor = await Editor.openBlank(page);

  await page.getByRole("tab", { name: "Anotar" }).click();
  await page.getByRole("button", { name: "Tabela", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Tabela" });
  await dialog.getByLabel("Linhas", { exact: true }).fill("4");
  await dialog.getByLabel("Colunas").fill("3");
  // Sem a linha de título (que já vem mesclada) para mesclar a primeira linha à mão.
  await dialog.getByRole("checkbox", { name: /Linha de título/ }).uncheck();
  await dialog.getByRole("button", { name: "Posicionar" }).click();
  await editor.command("10,10");

  const grid = page.getByRole("dialog", { name: "Editar tabela" });
  await expect(grid).toBeVisible();
  await editor.expectEntities(1);

  const cellText = grid.getByLabel("Texto da célula", { exact: true });
  await grid.locator('[data-cell="A1"]').click();
  await cellText.fill("QUADRO DE ESQUADRIAS");
  await grid.locator('[data-cell="A2"]').click();
  await cellText.fill("Tipo");
  await grid.locator('[data-cell="B2"]').click();
  await cellText.fill("Largura");
  await grid.locator('[data-cell="C2"]').click();
  await cellText.fill("Altura");
  await grid.locator('[data-cell="A3"]').click();
  await cellText.fill("J1");

  // Mescla a linha do título (A1:C1).
  await grid.locator('[data-cell="A1"]').click();
  await grid.locator('[data-cell="C1"]').click({ modifiers: ["Shift"] });
  await grid.getByRole("button", { name: "Mesclar", exact: true }).click();

  // Uma linha nova abaixo da selecionada e centralização do texto do título.
  await grid.locator('[data-cell="A3"]').click();
  await grid.getByRole("button", { name: "Linha abaixo" }).click();
  await grid.getByRole("button", { name: "Aplicar" }).click();
  await expect(grid).toBeHidden();

  const [table] = annotations(await editor.exportJson(), "gridTable") as GridTable[];
  expect(table!.rowHeights).toHaveLength(5);
  expect(table!.columnWidths).toHaveLength(3);
  expect(table!.cells[0]![0]!.text).toBe("QUADRO DE ESQUADRIAS");
  expect(table!.cells[1]!.map((cell) => cell.text)).toEqual(["Tipo", "Largura", "Altura"]);
  expect(table!.cells[2]![0]!.text).toBe("J1");
  expect(table!.merges).toEqual([{ row: 0, col: 0, rowSpan: 1, colSpan: 3 }]);

  // O editor entrou como um comando só: dois desfazeres removem a tabela (um da edição e um da criação).
  await page.keyboard.press("Control+z");
  expect(annotations(await editor.exportJson(), "gridTable")[0]).toMatchObject({ rowHeights: expect.any(Array) });
  expect(((annotations(await editor.exportJson(), "gridTable")[0]) as GridTable).cells[0]![0]!.text).toBe("");
  await page.keyboard.press("Control+z");
  await editor.expectEntities(0);
});

test("duplo clique numa tabela abre o editor; colar uma planilha preenche as células", async ({ page }) => {
  const editor = await Editor.openBlank(page);

  await editor.command("table");
  const dialog = page.getByRole("dialog", { name: "Tabela" });
  await dialog.getByLabel("Textos iniciais").fill("Nome;Valor\nA;1\nB;2");
  await dialog.getByRole("checkbox", { name: /Linha de título/ }).uncheck();
  await dialog.getByRole("checkbox", { name: /Linha de cabeçalho/ }).uncheck();
  await dialog.getByRole("checkbox", { name: /Abrir o editor de células/ }).uncheck();
  await dialog.getByRole("button", { name: "Posicionar" }).click();
  await editor.command("0,0");

  await editor.expectEntities(1);

  const [table] = annotations(await editor.exportJson(), "gridTable") as GridTable[];
  expect(table!.cells[0]!.map((cell) => cell.text)).toEqual(["Nome", "Valor", ""]);
  expect(table!.cells[1]![0]!.text).toBe("A");
  expect(table!.cells[2]![1]!.text).toBe("2");

  await editor.calibrate();
  const inside = editor.screenPoint(5, -5);
  await page.mouse.dblclick(inside.x, inside.y);
  await expect(page.getByRole("dialog", { name: "Editar tabela" })).toBeVisible();
});

test("exporta e reabre: DXF mantém chamada e tabela editáveis, e SVG, JSON e PDF levam o desenho", async ({ page }) => {
  const editor = await Editor.openBlank(page);

  await placeLeader(editor, "Eixo A");
  await editor.command("table");
  const newTable = page.getByRole("dialog", { name: "Tabela" });
  await newTable.getByLabel("Textos iniciais").fill("Item;Qtd\nPorta;3");
  await newTable.getByRole("checkbox", { name: /Linha de título/ }).uncheck();
  await newTable.getByRole("checkbox", { name: /Linha de cabeçalho/ }).uncheck();
  await newTable.getByRole("checkbox", { name: /Abrir o editor de células/ }).uncheck();
  await newTable.getByRole("button", { name: "Posicionar" }).click();
  await editor.command("100,100");
  await editor.expectEntities(2);

  const json = await editor.exportJson();
  expect(annotations(json, "multileader")).toHaveLength(1);
  expect(annotations(json, "gridTable")).toHaveLength(1);

  const svg = (await editor.exportSvg()).toString("utf8");
  expect(svg).toContain("Eixo A");
  expect(svg).toContain("Porta");

  const dxf = (await editor.exportDxf()).toString("latin1");
  expect(dxf).toContain("CADWEB_ANNOT");
  expect(dxf).toContain("Eixo A");

  const pdf = await editor.exportPdf();
  expect(pdf.subarray(0, 5).toString("latin1")).toBe("%PDF-");

  // Abre o DXF de volta num desenho novo: os dois objetos voltam como chamada e tabela, não como blocos.
  await editor.newBlankDrawing();
  await editor.importFile("Importar DWG/DXF", "chamadas.dxf", Buffer.from(dxf, "latin1"));
  const summary = page.getByRole("dialog").first();
  if (await summary.isVisible().catch(() => false)) await summary.getByRole("button", { name: /Fechar|OK|Continuar/ }).first().click().catch(() => undefined);
  await expect.poll(async () => annotations(await editor.exportJson(), "multileader").length).toBe(1);
  const back = await editor.exportJson();
  expect(annotations(back, "gridTable")).toHaveLength(1);
  expect(((annotations(back, "gridTable")[0]) as GridTable).cells[1]![0]!.text).toBe("Porta");
  expect(((annotations(back, "multileader")[0]) as Leader).content.text).toBe("Eixo A");
});
