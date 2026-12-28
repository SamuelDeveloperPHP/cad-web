import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("relatório de erros do navegador", () => {
  const send = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
  const bodies = (): Array<Record<string, string>> =>
    (send.mock.calls as unknown as Array<[string, RequestInit]>).map(([, init]) => JSON.parse(init.body as string));

  beforeEach(() => {
    vi.resetModules();
    send.mockClear();
    vi.stubGlobal("fetch", send);
    vi.stubGlobal("window", { location: { pathname: "/app/", search: "?invite=segredo" }, addEventListener: vi.fn() });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("envia o erro uma vez, só com o caminho e sem credenciais", async () => {
    const { reportClientError } = await import("./errorReporter");
    reportClientError("error", new TypeError("quebrou"));
    reportClientError("error", new TypeError("quebrou"));

    expect(send).toHaveBeenCalledTimes(1);
    expect(bodies()[0]).toMatchObject({ kind: "error", name: "TypeError", message: "quebrou", path: "/app/" });
    expect((send.mock.calls[0] as unknown as [string, RequestInit])[1].credentials).toBe("omit");
    expect(JSON.stringify(bodies())).not.toContain("segredo");
  });

  it("ignora ruído do navegador e de extensões, e para depois de 20", async () => {
    const { reportClientError } = await import("./errorReporter");
    const extension = new Error("de fora");
    extension.stack = "Error\n    at chrome-extension://abc/x.js:1:1";
    reportClientError("error", "ResizeObserver loop limit exceeded");
    reportClientError("error", "Script error.");
    reportClientError("error", extension);
    expect(send).not.toHaveBeenCalled();

    for (let index = 0; index < 30; index += 1) reportClientError("rejection", new Error(`falha ${index}`));
    expect(send).toHaveBeenCalledTimes(20);
  });
});
