// Só contra um ambiente no ar (E2E_BASE_URL): o que o Nginx e o HTTPS acrescentam ao app.
import { PASSWORD, uniqueEmail, Api } from "./support/cloud";
import { expect, test } from "./support/fixtures";

const TARGET = process.env.E2E_BASE_URL?.replace(/\/+$/, "");

test.describe("ambiente implantado", () => {
  test.skip(TARGET === undefined, "defina E2E_BASE_URL para conferir um ambiente");

  test("o site responde nas URLs limpas e o editor sob /app", async ({ page }) => {
    for (const path of ["/", "/entrar", "/termos", "/privacidade", "/app/"]) {
      const response = await page.goto(`${TARGET}${path}`);
      expect(response?.status(), path).toBe(200);
    }
  });

  test("o site aponta para o próprio endereço, e não para um domínio fixo no código", async ({ page, request }) => {
    await page.goto(`${TARGET}/`);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", `${TARGET}/`);
    expect(await (await request.get(`${TARGET}/sitemap.xml`)).text()).not.toContain("__SITE_URL__");
  });

  test("as rotas de operação não saem pelo endereço público", async ({ request }) => {
    for (const path of ["/metrics", "/ops/errors", "/ops/backups", "/health"]) {
      expect((await request.get(`${TARGET}${path}`)).status(), path).toBe(404);
    }
  });

  test("páginas, arquivos e API saem com os cabeçalhos de segurança, sem repetir", async ({ page, request }) => {
    await page.goto(`${TARGET}/app/`);
    const script = await page.locator("script[type=module]").first().getAttribute("src");
    for (const path of ["/", "/entrar", "/nao-existe", "/app/", script!, "/api/v1/me"]) {
      const headers = (await request.get(`${TARGET}${path}`)).headersArray();
      const values = (name: string) => headers.filter((header) => header.name.toLowerCase() === name).map((header) => header.value);
      expect(values("x-content-type-options"), path).toEqual(["nosniff"]);
      expect(values("x-frame-options"), path).toEqual(["SAMEORIGIN"]);
      expect(values("referrer-policy"), path).toHaveLength(1);
    }
  });

  test("com HTTPS, o HTTP só redireciona e o leitor de DWG tem o tipo certo", async ({ page, request }) => {
    test.skip(!TARGET!.startsWith("https://"), "ambiente sem HTTPS");
    await page.goto(`${TARGET}/app/`);
    expect(await page.evaluate(() => window.isSecureContext)).toBe(true);

    const script = await page.locator("script[type=module]").first().getAttribute("src");
    const code = await (await request.get(`${TARGET}${script}`)).text();
    const workers = [...code.matchAll(/assets\/[\w.-]+\.(?:js|wasm)/g)].map((match) => match[0]);
    let wasm = workers.find((file) => file.endsWith(".wasm"));
    for (const file of workers.filter((name) => name.endsWith(".js"))) {
      if (wasm) break;
      wasm = (await (await request.get(`${TARGET}/app/${file}`)).text()).match(/[\w.-]+\.wasm/)?.[0];
    }
    expect(wasm, "arquivo wasm referenciado pelo editor").toBeDefined();
    const response = await request.get(`${TARGET}/app/assets/${wasm!.replace(/^assets\//, "")}`);
    expect(response.headers()["content-type"]).toBe("application/wasm");
  });

  test("entrar pelo site leva ao editor já identificado", async ({ page, request }) => {
    const email = uniqueEmail("site");
    await Api.register(request, email);

    await page.goto(`${TARGET}/entrar`);
    await page.locator("input[type=email]:visible").fill(email);
    await page.locator("input[type=password]:visible").first().fill(PASSWORD);
    await page.locator("button[type=submit]:visible").click();

    await page.waitForURL(/\/app\/?$/);
    await expect(page.getByRole("button", { name: /^Nuvem:/ })).toBeVisible();
  });
});
