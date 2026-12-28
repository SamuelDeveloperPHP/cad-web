// Nuvem: cadastro, salvar, reabrir em outro navegador, commit, branch, merge request e merge.
import { expect, test, TOKEN_KEY } from "./support/fixtures.js";
import { Editor } from "./support/editor.js";
import { Api, CloudPanel, PASSWORD, uniqueEmail } from "./support/cloud.js";

test("cadastra a empresa, salva, versiona em branches, mescla e reabre", async ({ page, request, newPerson }) => {
  const email = uniqueEmail("dona");
  const editor = await Editor.openBlank(page);
  const cloud = new CloudPanel(page);

  await cloud.open();
  await cloud.root.getByRole("button", { name: "Criar empresa" }).click();
  await cloud.root.getByLabel("Empresa").fill("Engenharia E2E");
  await cloud.root.getByLabel("E-mail").fill(email);
  await cloud.root.getByLabel("Senha").fill(PASSWORD);
  await cloud.root.getByRole("button", { name: "Criar e entrar" }).click();

  // Sai e entra de novo pela tela de login.
  await cloud.root.getByRole("button", { name: "Sair" }).click();
  await cloud.root.getByRole("button", { name: "Entrar", exact: true }).click();
  await cloud.root.getByLabel("E-mail").fill(email);
  await cloud.root.getByLabel("Senha").fill(PASSWORD);
  await cloud.root.locator('button[type="submit"]').click();

  await cloud.answer("Novo", "Obra");
  await expect(cloud.root.getByText('Projeto "Obra" criado.')).toBeVisible();
  await cloud.close();
  await editor.line({ x: 0, y: 0 }, { x: 200, y: 0 });
  await cloud.open();
  await cloud.answer("Salvar como novo", "Planta");
  await expect(cloud.root.getByText('Desenho "Planta" salvo no servidor.')).toBeVisible();

  await cloud.answer("Commit", "Base");
  await expect(cloud.root.getByText("Commit criado.")).toBeVisible();
  await cloud.answer("Branch", "revisao");
  await expect(cloud.root.getByText('Branch "revisao" criada.')).toBeVisible();
  await cloud.close();

  await editor.circle({ x: 100, y: 60 }, 30);
  await editor.expectEntities(2);
  await expect(page.getByText("Sincronizado")).toBeVisible();
  await cloud.open();
  await cloud.answer("Commit", "Circulo na revisao");
  await expect(cloud.root.getByText("Circulo na revisao", { exact: true })).toBeVisible();
  await cloud.root.getByTitle("Ver mudanças (vs. commit anterior)").first().click();
  await expect(cloud.root.getByText("+1 / −0 / ~0")).toBeVisible();

  await cloud.root.getByLabel("Branch de origem").selectOption({ label: "revisao" });
  await cloud.root.getByLabel("Branch de destino").selectOption({ label: "main" });
  await cloud.root.getByPlaceholder("Titulo do merge request").fill("Incluir o círculo");
  await cloud.root.getByRole("button", { name: "Abrir MR" }).click();
  await cloud.root.getByTitle("Aprovar").click();
  await expect(cloud.root.getByText("Merge request aprovado.")).toBeVisible();
  await cloud.root.getByTitle("Mesclar (3-vias)").click();
  await expect(cloud.root.getByText("Merge concluido.")).toBeVisible();

  // O que ficou na main, direto do servidor.
  const api = new Api(request, (await page.evaluate((key) => localStorage.getItem(key), TOKEN_KEY))!);
  const [project] = (await api.get<{ projects: Array<{ id: string }> }>("/projects")).projects;
  const [drawing] = (await api.get<{ drawings: Array<{ id: string }> }>(`/projects/${project!.id}/drawings`)).drawings;
  const { branches } = await api.get<{ branches: Array<{ id: string; name: string }> }>(`/drawings/${drawing!.id}/branches`);
  const main = branches.find((branch) => branch.name === "main")!;
  const { commits } = await api.get<{ commits: Array<{ id: string }> }>(`/branches/${main.id}/commits`);
  const { commit } = await api.get<{ commit: { document: { entities: Array<{ type: string }> } } }>(`/commits/${commits[0]!.id}`);
  expect(commit.document.entities.map((entity) => entity.type).sort()).toEqual(["circle", "line"]);

  // Outro navegador, com o mesmo login: o desenho volta como foi salvo.
  const elsewhere = await newPerson(api.token);
  const reopened = await Editor.open(elsewhere);
  await new CloudPanel(elsewhere).openDrawing("Obra", "Planta");
  await reopened.expectEntities(2);
});
