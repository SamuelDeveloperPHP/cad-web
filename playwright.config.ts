// Testes ponta a ponta (MVP 8.6): o app web já compilado, a API de verdade e um PostgreSQL em memória (PGlite).
// Antes de rodar, os pacotes precisam estar compilados (`npm run test:e2e` cuida disso).
import { defineConfig, devices } from "@playwright/test";

const API_PORT = Number(process.env.E2E_API_PORT ?? 5391);
const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 5392);
const API_URL = `http://127.0.0.1:${API_PORT}`;
const WEB_URL = `http://127.0.0.1:${WEB_PORT}/app/`;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  outputDir: "./test-results",
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 2,
  forbidOnly: process.env.CI !== undefined,
  use: {
    baseURL: WEB_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure"
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }],
  webServer: [
    {
      command: "npx tsx e2e/apiServer.ts",
      url: `${API_URL}/health`,
      env: { E2E_API_PORT: String(API_PORT) },
      timeout: 60_000
    },
    {
      // A mesma compilação de produção que vai para o Nginx (base /app/), apontada para a API de teste.
      command: `npx vite build --outDir dist-e2e --emptyOutDir && npx vite preview --outDir dist-e2e --base /app/ --host 127.0.0.1 --port ${WEB_PORT} --strictPort`,
      cwd: "apps/web",
      url: WEB_URL,
      env: { VITE_API_URL: API_URL },
      timeout: 240_000
    }
  ]
});
