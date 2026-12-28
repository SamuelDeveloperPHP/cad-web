// Duas pessoas no mesmo desenho: alterações ao vivo e camadas por disciplina.
import { expect, test } from "./support/fixtures.js";
import { Editor } from "./support/editor.js";
import { Api, CloudPanel, uniqueEmail } from "./support/cloud.js";

const layer = (id: string, name: string, color: string, order: number) => ({ id, name, color, visible: true, locked: false, order });

// Desenho com uma linha na camada da elétrica (y = 0).
// Formato JSON nativo; no documento o Y cresce para baixo, então y = -40 aparece 40 mm acima da origem.
function sharedDrawing(): unknown {
  return {
    schemaVersion: "1.0.0",
    application: "CAD-WEB",
    id: "e2e",
    unit: "mm",
    precision: 3,
    metadata: {},
    layers: [layer("layer_0", "Layer 0", "#ffffff", 0), layer("ele", "ELE-TOMADAS", "#f59e0b", 1)],
    activeLayerId: "layer_0",
    entities: [{ id: "tomada", type: "line", layerId: "ele", start: { x: 0, y: -40 }, end: { x: 200, y: -40 } }]
  };
}

test("a alteração aparece na hora para os outros e a camada de outra disciplina fica só para leitura", async ({ request, newPerson }) => {
  const admin = await Api.register(request, uniqueEmail("admin"));
  const memberEmail = uniqueEmail("hidraulica");
  const member = await admin.addMember(memberEmail);
  const { project } = await admin.post<{ project: { id: string } }>("/projects", { name: "Obra" });
  await admin.post(`/projects/${project.id}/drawings`, { name: "Planta", document: sharedDrawing() });

  const boss = await Editor.open(await newPerson(admin.token));
  const hydro = await Editor.open(await newPerson(member.token));
  const bossCloud = new CloudPanel(boss.page);
  await bossCloud.openDrawing("Obra", "Planta");
  await new CloudPanel(hydro.page).openDrawing("Obra", "Planta");

  await boss.line({ x: 0, y: -40 }, { x: 200, y: -40 });
  await hydro.expectEntities(2);

  // O administrador cria a disciplina pela tela; vale na hora para quem está com o desenho aberto.
  await bossCloud.open();
  await bossCloud.root.getByRole("button", { name: new RegExp("^Obra") }).click();
  await bossCloud.root.getByRole("button", { name: "Nova disciplina" }).click();
  await bossCloud.root.getByLabel("Nome da disciplina").fill("Elétrica");
  await bossCloud.root.getByLabel("Camadas da disciplina").fill("ELE-*");
  await bossCloud.root.getByRole("button", { name: "Salvar disciplina" }).click();
  await expect(bossCloud.root.getByText('Disciplina "Elétrica" salva.')).toBeVisible();

  await hydro.page.getByTitle("Camadas", { exact: true }).click();
  await expect(hydro.page.getByText("só leitura · Elétrica")).toBeVisible();

  // Tentar apagar a linha da elétrica não muda nada e explica o motivo.
  await hydro.calibrate();
  await hydro.click(60, 40);
  await hydro.page.keyboard.press("Delete");
  await expect(hydro.message).toContainText("disciplina Elétrica");
  await hydro.expectEntities(2);
  await hydro.escape();

  // Incluída nos responsáveis, a pessoa passa a poder apagar, e o administrador vê.
  await bossCloud.root.getByRole("button", { name: "Editar a disciplina Elétrica" }).click();
  await bossCloud.root.getByRole("checkbox", { name: memberEmail }).check();
  await bossCloud.root.getByRole("button", { name: "Salvar disciplina" }).click();
  await expect(hydro.page.getByText("só leitura · Elétrica")).toBeHidden();
  await bossCloud.close();

  await hydro.click(60, 40);
  await hydro.page.keyboard.press("Delete");
  await hydro.expectEntities(1);
  await boss.expectEntities(1);
});
