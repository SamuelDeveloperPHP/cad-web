import { describe, expect, it } from "vitest";
import { ImageCloudError } from "./imageCloud";
import { ImageSync, type ImageSyncDeps } from "./imageSync";

const flush = async () => {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

function fake(overrides: Partial<ImageSyncDeps> = {}) {
  const local = new Map<string, Uint8Array>();
  const cloud = new Map<string, Uint8Array>();
  const timers: Array<{ action: () => void; delayMs: number; cancelled: boolean }> = [];
  const calls = { upload: [] as string[], download: [] as string[], list: 0 };
  const deps: ImageSyncDeps = {
    hasLocal: async (hash) => local.has(hash),
    readLocal: async (hash) => local.get(hash) ?? null,
    storeLocal: async (hash, bytes) => {
      local.set(hash, bytes);
      return true;
    },
    listCloud: async () => {
      calls.list += 1;
      return [...cloud.keys()];
    },
    upload: async (_drawing, hash, bytes) => {
      calls.upload.push(hash);
      cloud.set(hash, bytes);
    },
    download: async (_drawing, hash) => {
      calls.download.push(hash);
      return cloud.get(hash) ?? null;
    },
    schedule: (action, delayMs) => {
      const timer = { action, delayMs, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    ...overrides
  };

  return { sync: new ImageSync(deps), local, cloud, timers, calls };
}

const bytes = (value: number) => Uint8Array.from([value]);

describe("sincronização dos arquivos de imagem", () => {
  it("envia o que só existe aqui (uma lista da nuvem por desenho) e não repete", async () => {
    const { sync, local, cloud, calls } = fake();
    local.set("a", bytes(1));
    local.set("b", bytes(2));
    cloud.set("b", bytes(2));

    sync.update({ drawingId: "d1", canWrite: true, hashes: ["a", "b"] });
    await flush();

    expect(calls.upload).toEqual(["a"]);
    expect(calls.list).toBe(1);

    sync.update({ drawingId: "d1", canWrite: true, hashes: ["a", "b"] });
    await flush();
    expect(calls.upload).toEqual(["a"]);
    expect(calls.list).toBe(1);
  });

  it("quem só lê não envia, mas baixa o que falta", async () => {
    const { sync, local, cloud, calls } = fake();
    local.set("a", bytes(1));
    cloud.set("c", bytes(3));

    sync.update({ drawingId: "d1", canWrite: false, hashes: ["a", "c"] });
    await flush();

    expect(calls.upload).toEqual([]);
    expect(calls.download).toEqual(["c"]);
    expect(local.get("c")).toEqual(bytes(3));
  });

  it("arquivo que a nuvem ainda não tem espera e é tentado de novo, e chega depois", async () => {
    const { sync, local, cloud, timers } = fake();

    sync.update({ drawingId: "d1", canWrite: false, hashes: ["x"] });
    await flush();
    expect(sync.snapshot().waiting).toEqual(["x"]);
    expect(timers).toHaveLength(1);
    expect(timers[0]!.delayMs).toBe(2_000);

    // Quem inseriu termina de enviar; a nova tentativa baixa o arquivo.
    cloud.set("x", bytes(9));
    timers[0]!.action();
    await flush();

    expect(local.get("x")).toEqual(bytes(9));
    expect(sync.snapshot().waiting).toEqual([]);
  });

  it("falha sem sentido de repetir (limite, permissão) aparece e não entra em loop", async () => {
    const { sync, local, timers } = fake({
      upload: async () => {
        throw new ImageCloudError(413, "O limite de armazenamento de imagens da empresa foi atingido");
      }
    });
    local.set("a", bytes(1));

    sync.update({ drawingId: "d1", canWrite: true, hashes: ["a"] });
    await flush();

    expect(sync.snapshot().failed).toEqual([{ hash: "a", message: "O limite de armazenamento de imagens da empresa foi atingido" }]);
    expect(timers).toHaveLength(0);
  });

  it("sem conexão repete com espera crescente", async () => {
    const { sync, local, timers } = fake({
      upload: async () => {
        throw new ImageCloudError(0, "sem rede");
      }
    });
    local.set("a", bytes(1));

    sync.update({ drawingId: "d1", canWrite: true, hashes: ["a"] });
    await flush();
    expect(timers.map((timer) => timer.delayMs)).toEqual([2_000]);

    timers[0]!.action();
    await flush();
    expect(timers.map((timer) => timer.delayMs)).toEqual([2_000, 5_000]);
  });

  it("trocar de desenho zera o estado e cancela as esperas", async () => {
    const { sync, local, calls, timers } = fake();
    sync.update({ drawingId: "d1", canWrite: false, hashes: ["x"] });
    await flush();
    expect(timers).toHaveLength(1);

    local.set("a", bytes(1));
    sync.update({ drawingId: "d2", canWrite: true, hashes: ["a"] });
    await flush();

    expect(timers[0]!.cancelled).toBe(true);
    expect(calls.upload).toEqual(["a"]);
    expect(sync.snapshot().waiting).toEqual([]);
  });

  it("desenho só local não faz nada", async () => {
    const { sync, calls, local } = fake();
    local.set("a", bytes(1));

    sync.update({ drawingId: null, canWrite: true, hashes: ["a"] });
    await flush();

    expect(calls).toEqual({ upload: [], download: [], list: 0 });
  });

  it("tentar de novo apaga as esperas e as falhas e refaz a rodada", async () => {
    let fail = true;
    const { sync, local, cloud, timers } = fake({
      upload: async () => {
        if (fail) throw new ImageCloudError(413, "limite");
      }
    });
    local.set("a", bytes(1));
    local.set("b", bytes(2));
    sync.update({ drawingId: "d1", canWrite: true, hashes: ["a"] });
    await flush();
    expect(sync.snapshot().failed).toHaveLength(1);

    sync.update({ drawingId: "d1", canWrite: false, hashes: ["x"] });
    await flush();
    expect(timers.filter((timer) => !timer.cancelled)).toHaveLength(1);

    fail = false;
    cloud.set("x", bytes(9));
    sync.retry();
    await flush();

    expect(sync.snapshot().failed).toEqual([]);
    // A espera antiga foi cancelada e o arquivo, que já estava na nuvem, chegou na rodada nova.
    expect(timers.filter((timer) => !timer.cancelled)).toHaveLength(0);
    expect(sync.snapshot().waiting).toEqual([]);
    expect(local.get("x")).toEqual(bytes(9));
  });
});
