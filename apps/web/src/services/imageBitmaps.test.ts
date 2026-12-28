import { describe, expect, it } from "vitest";
import type { CadImageDefinition } from "@cad-web/cad-core";
import { ImageBitmapCache, type BitmapCacheDeps, type BitmapLike } from "./imageBitmaps";

const flush = async () => {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

const definition = (hash: string): CadImageDefinition => ({ id: `img_${hash}`, name: `${hash}.png`, hash, format: "png" });
const neutral = { brightness: 1, contrast: 1 };

function setup(files: Record<string, { width: number; height: number }>, budget?: number) {
  const reads: string[] = [];
  const adjusts: Array<[string, number, number]> = [];
  const closed: string[] = [];
  const available = new Map(Object.entries(files));
  const deps: BitmapCacheDeps = {
    read: async (hash) => {
      reads.push(hash);
      return available.has(hash) ? { bytes: Uint8Array.from([1]), format: "png" } : null;
    },
    decode: async () => null,
    adjust: (bitmap, brightness, contrast) => {
      adjusts.push([String((bitmap as unknown as { tag: string }).tag), brightness, contrast]);
      return { width: bitmap.width, height: bitmap.height, tag: "adjusted" } as unknown as BitmapLike;
    }
  };
  // O decode é trocado por um que devolve uma bitmap simulada do tamanho do arquivo.
  const patched: BitmapCacheDeps = {
    ...deps,
    decode: async () => {
      const hash = reads[reads.length - 1]!;
      const size = available.get(hash)!;
      const bitmap = { width: size.width, height: size.height, tag: hash, close: () => closed.push(hash) } as unknown as ImageBitmap;
      return { bitmap, width: size.width, height: size.height, sourceWidth: size.width, sourceHeight: size.height };
    }
  };
  const cache = new ImageBitmapCache(patched, budget);
  let notifications = 0;
  cache.subscribe(() => {
    notifications += 1;
  });

  return { cache, reads, adjusts, closed, available, notifications: () => notifications };
}

describe("cache das bitmaps das imagens", () => {
  it("a primeira chamada devolve null, carrega uma vez e avisa quando fica pronta", async () => {
    const { cache, reads, notifications } = setup({ a: { width: 10, height: 10 } });

    expect(cache.source(definition("a"), neutral)).toBeNull();
    expect(cache.source(definition("a"), neutral)).toBeNull();
    await flush();

    expect(reads).toEqual(["a"]);
    expect(notifications()).toBe(1);
    expect((cache.source(definition("a"), neutral) as unknown as { tag: string }).tag).toBe("a");
    expect(reads).toEqual(["a"]);
  });

  it("definição sem arquivo (sem hash) não carrega nada", async () => {
    const { cache, reads } = setup({});

    expect(cache.source({ id: "x", name: "x.png" }, neutral)).toBeNull();
    await flush();
    expect(reads).toEqual([]);
  });

  it("arquivo ausente espera e é tentado de novo quando chega um arquivo", async () => {
    const { cache, reads, available } = setup({});

    expect(cache.source(definition("a"), neutral)).toBeNull();
    await flush();
    expect(cache.source(definition("a"), neutral)).toBeNull();
    expect(reads).toEqual(["a"]);

    available.set("a", { width: 5, height: 5 });
    cache.retryAbsent();
    expect(cache.source(definition("a"), neutral)).toBeNull();
    await flush();
    expect(reads).toEqual(["a", "a"]);
    expect(cache.source(definition("a"), neutral)).not.toBeNull();
  });

  it("brilho e contraste geram uma cópia à parte; até ficar pronta mostra a original", async () => {
    const { cache, adjusts } = setup({ a: { width: 10, height: 10 } });
    cache.source(definition("a"), neutral);
    await flush();

    const first = cache.source(definition("a"), { brightness: 1.5, contrast: 0.5 }) as unknown as { tag: string };
    expect(first.tag).toBe("a");
    await flush();

    const second = cache.source(definition("a"), { brightness: 1.5, contrast: 0.5 }) as unknown as { tag: string };
    expect(second.tag).toBe("adjusted");
    expect(adjusts).toEqual([["a", 1.5, 0.5]]);
    // O neutro continua devolvendo a original.
    expect((cache.source(definition("a"), neutral) as unknown as { tag: string }).tag).toBe("a");
  });

  it("passando do limite de pixels descarta as menos usadas e fecha as bitmaps", async () => {
    const { cache, closed } = setup({ a: { width: 10, height: 10 }, b: { width: 10, height: 10 }, c: { width: 10, height: 10 } }, 250);
    for (const hash of ["a", "b", "c"]) {
      cache.source(definition(hash), neutral);
      await flush();
    }

    // 300 pixels contra 250 de limite: a mais antiga (a) sai.
    expect(closed).toEqual(["a"]);
    expect(cache.source(definition("c"), neutral)).not.toBeNull();
  });

  it("esvaziar o cache fecha tudo", async () => {
    const { cache, closed } = setup({ a: { width: 4, height: 4 } });
    cache.source(definition("a"), neutral);
    await flush();
    cache.clear();

    expect(closed).toEqual(["a"]);
    expect(cache.source(definition("a"), neutral)).toBeNull();
  });
});
