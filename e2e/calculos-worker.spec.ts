// Cálculos pesados fora do fio principal (MVP 8.9): numa obra de 62 500 pontos, as curvas de nível rodam num Web
// Worker, mostram o andamento, podem ser canceladas sem gravar nada e deixam o editor responsivo durante o cálculo.
import { expect, test } from "./support/fixtures.js";
import { Editor } from "./support/editor.js";

// A barra de status mostra a contagem com separador de milhar ("62,500").
async function entityCount(editor: Editor): Promise<number> {
  return Number.parseInt(((await editor.status("Entities").textContent()) ?? "0").replace(/\D/g, ""), 10);
}

const GRID = 250; // 250 × 250 = 62 500 pontos, de 5 em 5 m

function bigSurveyCsv(): Buffer {
  const lines = ["Ponto;E;N;Z"];

  for (let i = 0; i < GRID; i++) {
    for (let j = 0; j < GRID; j++) {
      // Relevo suave com ondulação fina (muitas curvas), determinístico.
      const z = 100 + 12 * Math.sin(i / 17) * Math.cos(j / 23) + 0.8 * Math.sin((i * 7 + j * 3) / 5);

      lines.push(`P${i}_${j};${(333000 + i * 5).toFixed(2).replace(".", ",")};${(7394000 + j * 5).toFixed(2).replace(".", ",")};${z.toFixed(3).replace(".", ",")}`);
    }
  }

  return Buffer.from(lines.join("\n"), "utf8");
}

test("curvas de 62 mil pontos rodam no Worker: andamento, cancelamento sem efeito e editor responsivo", async ({ page }) => {
  test.setTimeout(240_000);

  const editor = await Editor.openBlank(page);

  // Importar também usa o Worker (leitura do arquivo e conversão dos pontos); o botão só habilita com a prévia pronta.
  await editor.command("pontos");
  const importDialog = page.getByRole("dialog");
  await importDialog.getByLabel("Arquivo de pontos").setInputFiles({ name: "obra.csv", mimeType: "text/csv", buffer: bigSurveyCsv() });
  const importButton = importDialog.getByRole("button", { name: /^Importar 62500 pontos$/ });
  await expect(importButton).toBeEnabled({ timeout: 60_000 });
  await importButton.click();
  await expect(importDialog).toHaveCount(0, { timeout: 120_000 });
  await expect.poll(() => entityCount(editor), { timeout: 30_000 }).toBe(GRID * GRID);

  await editor.command("curvas");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Superfície e curvas de nível")).toBeVisible();
  // Equidistância fina: muitas curvas, para o cálculo durar o bastante para ser acompanhado e cancelado.
  await dialog.getByLabel("Equidistância", { exact: true }).fill("0,25");

  // Mede as tarefas longas (> 50 ms) do fio principal e a taxa de quadros durante o cálculo.
  await page.evaluate(() => {
    const probe = { longTasks: [] as number[], frames: 0, start: performance.now(), running: true };

    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) probe.longTasks.push(entry.duration);
    }).observe({ type: "longtask", buffered: false });
    const tick = (): void => {
      probe.frames++;
      if (probe.running) requestAnimationFrame(tick);
    };

    requestAnimationFrame(tick);
    (window as unknown as { __probe: typeof probe }).__probe = probe;
  });

  await dialog.getByRole("button", { name: "Gerar curvas" }).click();

  const progress = dialog.locator(".cad-compute-progress");
  await expect(progress).toBeVisible({ timeout: 30_000 });
  // Deixa o Worker trabalhar um pouco com o editor livre, e então cancela.
  await page.waitForTimeout(700);
  await expect(progress).toBeVisible();
  const stage = await progress.locator(".cad-compute-stage").textContent();

  expect(stage).toBeTruthy();

  const probe = await page.evaluate(() => {
    const data = (window as unknown as { __probe: { longTasks: number[]; frames: number; start: number; running: boolean } }).__probe;

    data.running = false;

    return { longest: Math.max(0, ...data.longTasks), count: data.longTasks.length, fps: (data.frames / (performance.now() - data.start)) * 1000 };
  });

  // Com o cálculo no Worker o fio principal só paga a cópia do desenho para o Worker; nada perto dos segundos de antes.
  console.log(`curvas no Worker: tarefa longa máxima ${probe.longest.toFixed(0)} ms (${probe.count} tarefas), ${probe.fps.toFixed(0)} quadros/s`);
  expect(probe.longest).toBeLessThan(600);
  expect(probe.fps).toBeGreaterThan(10);

  await progress.getByRole("button", { name: "Cancelar cálculo" }).click();
  await expect(progress).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Gerar curvas" })).toBeEnabled();
  // Cancelar não grava nada: o desenho segue só com os pontos e a janela segue aberta.
  await expect.poll(() => entityCount(editor), { timeout: 30_000 }).toBe(GRID * GRID);
  await expect(dialog.getByText("Superfície e curvas de nível")).toBeVisible();

  // Depois de cancelar, gerar de novo (Worker novo) conclui e grava as curvas com um desfazer.
  await dialog.getByLabel("Equidistância", { exact: true }).fill("2");
  await dialog.getByRole("button", { name: "Gerar curvas" }).click();
  await expect(dialog.getByText("Curvas de nível geradas")).toBeVisible({ timeout: 180_000 });
  expect(await entityCount(editor)).toBeGreaterThan(GRID * GRID);

  // Um único desfazer remove todas as curvas e deixa só os pontos.
  await dialog.getByRole("button", { name: "Fechar", exact: true }).click();
  await editor.command("undo");
  await expect.poll(() => entityCount(editor), { timeout: 30_000 }).toBe(GRID * GRID);
});
