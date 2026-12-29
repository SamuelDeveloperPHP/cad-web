// Nuvem: preparação de contas pela API e o painel usado como uma pessoa usa.
import { expect, type APIRequestContext, type Page } from "@playwright/test";

// Num ambiente no ar (E2E_BASE_URL) a API responde no mesmo endereço do site, pelo Nginx.
const TARGET = process.env.E2E_BASE_URL?.replace(/\/+$/, "");
export const API_URL = `${TARGET ?? `http://127.0.0.1:${process.env.E2E_API_PORT ?? 5391}`}/api/v1`;
export const PASSWORD = "senha-de-teste-123";

// Cada teste cria a sua empresa: a API é uma só para a suíte inteira.
export const uniqueEmail = (name: string): string => `${name}.${Date.now()}.${Math.floor(Math.random() * 1e6)}@teste.local`;

export class Api {
  constructor(
    private readonly request: APIRequestContext,
    readonly token: string
  ) {}

  static async register(request: APIRequestContext, email: string): Promise<Api> {
    const response = await request.post(`${API_URL}/auth/register`, { data: { tenantName: "Empresa de teste", email, password: PASSWORD } });
    expect(response.ok(), await response.text()).toBe(true);
    return new Api(request, ((await response.json()) as { token: string }).token);
  }

  async get<T>(path: string): Promise<T> {
    const response = await this.request.get(`${API_URL}${path}`, { headers: { Authorization: `Bearer ${this.token}` } });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()) as T;
  }

  async post<T>(path: string, data: unknown): Promise<T> {
    const response = await this.request.post(`${API_URL}${path}`, { headers: { Authorization: `Bearer ${this.token}` }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()) as T;
  }

  async put<T>(path: string, data: unknown): Promise<T> {
    const response = await this.request.put(`${API_URL}${path}`, { headers: { Authorization: `Bearer ${this.token}` }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()) as T;
  }

  async addMember(email: string): Promise<Api> {
    await this.post("/users", { email, password: PASSWORD, role: "member" });
    const response = await this.request.post(`${API_URL}/auth/login`, { data: { email, password: PASSWORD } });
    return new Api(this.request, ((await response.json()) as { token: string }).token);
  }
}

export class CloudPanel {
  constructor(readonly page: Page) {}

  get root() {
    return this.page.getByRole("dialog", { name: "Desenhos na nuvem" });
  }

  async open(): Promise<void> {
    await this.page.getByRole("button", { name: /^Nuvem:/ }).click();
    await expect(this.root).toBeVisible();
  }

  async close(): Promise<void> {
    await this.root.getByRole("button", { name: "Fechar", exact: true }).first().click();
    await expect(this.root).toBeHidden();
  }

  // Botão que abre uma caixa de pergunta do navegador (nome do projeto, do desenho, da branch, do commit).
  async answer(button: string, text: string): Promise<void> {
    this.page.once("dialog", (dialog) => void dialog.accept(text));
    await this.root.getByRole("button", { name: button, exact: true }).click();
  }

  async openDrawing(project: string, drawing: string): Promise<void> {
    await this.open();
    await this.root.getByRole("button", { name: new RegExp(`^${project}`) }).click();
    await this.root.getByRole("button", { name: drawing, exact: true }).click();
    await expect(this.root).toBeHidden();
    await expect(this.page.getByText("Sincronizado")).toBeVisible();
  }
}
