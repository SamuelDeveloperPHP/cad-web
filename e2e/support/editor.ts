// O editor visto por quem usa: ferramentas, linha de comando, cliques em coordenadas do desenho e arquivos.
import { readFile } from "node:fs/promises";
import { expect, type Locator, type Page } from "@playwright/test";

type Point = Readonly<{ x: number; y: number }>;

export type ExportedEntity = Readonly<{ id: string; type: string; layerId: string } & Record<string, unknown>>;
export type ExportedDocument = Readonly<{ entities: ExportedEntity[]; layers: ReadonlyArray<{ id: string; name: string }> }>;

export class Editor {
  // Conversão desenho → tela, medida por `calibrate` (Y do desenho para cima, como o usuário digita e lê).
  private mapping: Readonly<{ scale: number; originX: number; originY: number }> | null = null;

  constructor(readonly page: Page) {}

  static async open(page: Page): Promise<Editor> {
    const editor = new Editor(page);
    await page.goto("./");
    await expect(editor.status("Entities")).toBeVisible();
    return editor;
  }

  // Os testes começam sempre de um desenho novo em branco, criado pela janela de templates.
  static async openBlank(page: Page): Promise<Editor> {
    const editor = await Editor.open(page);
    await editor.newBlankDrawing();
    return editor;
  }

  status(label: string): Locator {
    return this.page.locator(`.cad-statusbar-item[title^="${label}: "] strong`);
  }

  async expectEntities(count: number): Promise<void> {
    await expect(this.status("Entities")).toHaveText(String(count));
  }

  get message(): Locator {
    return this.page.locator(".cad-command-line-message");
  }

  async tool(name: string): Promise<void> {
    await this.page.getByRole("navigation", { name: "Ferramentas CAD" }).getByRole("button", { name, exact: true }).click();
  }

  async command(text: string): Promise<void> {
    const input = this.page.getByLabel("Linha de comando CAD");
    await input.fill(text);
    await input.press("Enter");
  }

  async escape(): Promise<void> {
    await this.page.keyboard.press("Escape");
  }

  private async pointerWorld(): Promise<Point> {
    const read = async (label: string) => Number.parseFloat((await this.status(label).textContent()) ?? "");
    return { x: await read("X"), y: await read("Y") };
  }

  /**
   * Fixa a escala em 1:2 (cabem uns 600 × 340 mm) e mede a escala e a origem da vista movendo o mouse por dois
   * pontos, com o snap desligado.
   */
  async calibrate(): Promise<void> {
    const scaleInput = this.page.getByLabel("Escala do desenho (ex.: 1:50 ou 2:1)");
    await scaleInput.fill("1:2");
    await scaleInput.press("Enter");

    const snap = this.page.locator("footer").getByRole("button", { name: "SNAP", exact: true });
    const snapping = (await snap.getAttribute("class"))?.includes("active") === true;
    if (snapping) await snap.click();

    const box = (await this.page.locator("canvas").first().boundingBox())!;
    const a = { x: Math.round(box.x + box.width * 0.3), y: Math.round(box.y + box.height * 0.7) };
    const b = { x: Math.round(box.x + box.width * 0.7), y: Math.round(box.y + box.height * 0.3) };

    await this.page.mouse.move(a.x, a.y);
    await expect.poll(async () => Number.isFinite((await this.pointerWorld()).x)).toBe(true);
    const worldA = await this.pointerWorld();
    await this.page.mouse.move(b.x, b.y);
    await expect.poll(async () => (await this.pointerWorld()).x).not.toBe(worldA.x);
    const worldB = await this.pointerWorld();

    const scale = (b.x - a.x) / (worldB.x - worldA.x);
    this.mapping = { scale, originX: a.x - worldA.x * scale, originY: a.y + worldA.y * scale };
    if (snapping) await snap.click();
  }

  /** Ponto do desenho no centro da vista (lido do cursor), para desenhar onde a pessoa está olhando. */
  async viewCenter(): Promise<Point> {
    const box = (await this.page.locator("canvas").first().boundingBox())!;

    await this.page.mouse.move(Math.round(box.x + box.width / 2 - 3), Math.round(box.y + box.height / 2 - 3));
    await this.page.mouse.move(Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2));
    await expect.poll(async () => Number.isFinite((await this.pointerWorld()).x)).toBe(true);

    const world = await this.pointerWorld();

    return { x: Math.round(world.x), y: Math.round(world.y) };
  }

  screenPoint(x: number, y: number): Point {
    if (this.mapping === null) throw new Error("chame calibrate() antes de clicar em coordenadas do desenho");
    return { x: this.mapping.originX + x * this.mapping.scale, y: this.mapping.originY - y * this.mapping.scale };
  }

  async click(x: number, y: number): Promise<void> {
    const point = this.screenPoint(x, y);
    const box = (await this.page.locator("canvas").first().boundingBox())!;
    expect(point.x > box.x && point.x < box.x + box.width && point.y > box.y && point.y < box.y + box.height, `(${x}, ${y}) fora da vista`).toBe(true);
    await this.page.mouse.move(point.x, point.y);
    await this.page.mouse.click(point.x, point.y);
  }

  // --- Desenho digitado (coordenadas exatas) ---

  async line(from: Point, to: Point): Promise<void> {
    await this.tool("Line");
    await this.command(`${from.x},${from.y}`);
    await this.command(`${to.x},${to.y}`);
    await this.escape();
  }

  async circle(center: Point, radius: number): Promise<void> {
    await this.tool("Circle");
    await this.command(`${center.x},${center.y}`);
    await this.command(String(radius));
    await this.escape();
  }

  async rectangle(corner: Point, width: number, height: number): Promise<void> {
    await this.tool("Rect");
    await this.command(`${corner.x},${corner.y}`);
    await this.command(`${width},${height}`);
    await this.escape();
  }

  // --- Arquivos ---

  private async download(action: () => Promise<void>): Promise<Readonly<{ name: string; data: Buffer }>> {
    const [download] = await Promise.all([this.page.waitForEvent("download"), action()]);
    return { name: download.suggestedFilename(), data: await readFile(await download.path()) };
  }

  private async menu(button: RegExp, item: string): Promise<void> {
    const bar = this.page.getByLabel("Acesso rapido");
    await bar.getByRole("button", { name: button }).click();
    await bar.getByRole("menuitem", { name: item, exact: true }).click();
  }

  async exportJson(): Promise<ExportedDocument> {
    const { data } = await this.download(() => this.menu(/^Exportar arquivo/, "Exportar JSON"));
    return JSON.parse(data.toString("utf8")) as ExportedDocument;
  }

  async exportSvg(): Promise<Buffer> {
    return (await this.download(() => this.menu(/^Exportar arquivo/, "Exportar SVG"))).data;
  }

  async exportDxf(): Promise<Buffer> {
    return (await this.exportDxfFile()).data;
  }

  // Com imagens no desenho a exportação baixa um ZIP; o nome do arquivo diz qual dos dois veio.
  async exportDxfFile(): Promise<Readonly<{ name: string; data: Buffer }>> {
    await this.menu(/^Exportar arquivo/, "Exportar DXF…");
    return this.download(() => this.page.getByRole("dialog").getByRole("button", { name: "Exportar", exact: true }).click());
  }

  async exportPdf(): Promise<Buffer> {
    await this.menu(/^Exportar arquivo/, "Exportar PDF…");
    const dialog = this.page.getByRole("dialog");
    // Sem folhas no desenho, plota a extensão dos objetos.
    await dialog.getByLabel("Área da plotagem").selectOption("extents");
    const file = await this.download(() => dialog.getByRole("button", { name: "Gerar PDF" }).click());
    const close = dialog.getByRole("button", { name: "Fechar", exact: true });
    if (await close.isVisible()) await close.click();
    return file.data;
  }

  async importFile(item: "Importar JSON" | "Importar SVG" | "Importar DWG/DXF", name: string, data: Buffer): Promise<void> {
    const [chooser] = await Promise.all([this.page.waitForEvent("filechooser"), this.menu(/^Importar arquivo/, item)]);
    await chooser.setFiles({ name, mimeType: "application/octet-stream", buffer: data });
  }

  async newBlankDrawing(): Promise<void> {
    await this.page.getByRole("button", { name: /^Novo desenho/ }).click();
    await this.page.getByRole("button", { name: "Criar desenho" }).click();
    await this.expectEntities(0);
  }

  /** Espera a gravação local (IndexedDB, com atraso) alcançar a quantidade de objetos. */
  async waitForLocalSave(count: number): Promise<void> {
    await expect
      .poll(() =>
        this.page.evaluate(
          () =>
            new Promise<number>((resolve) => {
              const open = indexedDB.open("cad-web");
              open.onerror = () => resolve(-1);
              open.onsuccess = () => {
                const request = open.result.transaction("documents").objectStore("documents").get("mvp-document");
                request.onerror = () => resolve(-1);
                request.onsuccess = () => {
                  const stored = typeof request.result === "string" ? JSON.parse(request.result) : request.result;
                  open.result.close();
                  resolve(stored?.entities?.length ?? -1);
                };
              };
            })
        )
      )
      .toBe(count);
  }
}
