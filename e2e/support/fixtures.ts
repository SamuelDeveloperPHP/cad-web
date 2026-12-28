// Todo teste falha se alguma página registrar erro no console ou exceção não tratada.
import { expect, test as base, type Browser, type BrowserContext, type Page } from "@playwright/test";

type Fixtures = Readonly<{
  errors: string[];
  // Outra pessoa: um navegador separado, opcionalmente já autenticado.
  newPerson(token?: string): Promise<Page>;
}>;

const watch = (context: BrowserContext, errors: string[]): void => {
  context.on("console", (message) => {
    if (message.type() === "error") errors.push(`${message.text()} (${message.location().url})`);
  });
  context.on("weberror", (error) => errors.push(error.error().message));
};

export const TOKEN_KEY = "cad-web:auth-token";

export const test = base.extend<Fixtures>({
  errors: [
    async ({ context }, use) => {
      const errors: string[] = [];
      watch(context, errors);
      await use(errors);
      expect(errors, "erros no console do navegador").toEqual([]);
    },
    { auto: true }
  ],
  newPerson: async ({ browser, errors }: { browser: Browser; errors: string[] }, use) => {
    const contexts: BrowserContext[] = [];

    await use(async (token) => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
      contexts.push(context);
      watch(context, errors);

      if (token !== undefined) {
        await context.addInitScript(([key, value]) => {
          // O script também roda em about:blank, onde o localStorage é negado.
          if (location.protocol.startsWith("http")) localStorage.setItem(key!, value!);
        }, [TOKEN_KEY, token]);
      }

      return context.newPage();
    });

    for (const context of contexts) await context.close();
  }
});

export { expect };
