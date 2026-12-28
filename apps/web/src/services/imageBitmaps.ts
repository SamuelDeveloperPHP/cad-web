import type { CadImageDefinition, ImageFormat } from "@cad-web/cad-core";
import type { ImageSource } from "@cad-web/cad-renderer";
import { adjustBitmap, decodeImage, type DecodedImage } from "./imageDecode";
import { onImageFilesChange, readImageFile } from "./imageFiles";

/**
 * Cache das bitmaps das imagens na tela. O renderer pede a bitmap de forma síncrona (`ImageSource`); aqui a primeira
 * chamada devolve null e dispara a leitura e a decodificação, e quem desenha é avisado quando a bitmap chega. A cópia com
 * brilho e contraste é guardada à parte, e o total em pixels é limitado (as menos usadas saem primeiro).
 */

export type BitmapLike = CanvasImageSource & { width: number; height: number };

type Loaded = Readonly<{ image: BitmapLike; pixels: number; close?: () => void }>;
type Entry = { state: "loading" } | { state: "absent" } | { state: "failed" } | ({ state: "ready" } & Loaded);

export type BitmapCacheDeps = Readonly<{
  read: (hash: string) => Promise<Readonly<{ bytes: Uint8Array; format: ImageFormat }> | null>;
  decode: (bytes: Uint8Array, format: ImageFormat) => Promise<DecodedImage | null>;
  adjust: (bitmap: BitmapLike, brightness: number, contrast: number) => BitmapLike;
}>;

// Total de pixels guardados (RGBA 4 bytes cada): 64 milhões = 256 MB.
const DEFAULT_PIXEL_BUDGET = 64_000_000;

export class ImageBitmapCache {
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();
  private total = 0;

  constructor(
    private readonly deps: BitmapCacheDeps,
    private readonly pixelBudget: number = DEFAULT_PIXEL_BUDGET
  ) {}

  /** Avisa quando uma bitmap fica pronta (o desenho precisa ser refeito). */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  }

  /** Tenta de novo o que não achou o arquivo (chegou um arquivo novo). */
  retryAbsent(): void {
    for (const [key, entry] of this.entries) {
      if (entry.state === "absent") this.entries.delete(key);
    }

    this.notify();
  }

  clear(): void {
    this.entries.forEach((entry) => entry.state === "ready" && entry.close?.());
    this.entries.clear();
    this.total = 0;
  }

  /** O `ImageSource` do renderer. */
  readonly source: ImageSource = (definition: CadImageDefinition, adjustments) => this.get(definition, adjustments);

  private get(definition: CadImageDefinition, adjustments: Readonly<{ brightness: number; contrast: number }>): CanvasImageSource | null {
    if (definition.hash === undefined) {
      return null;
    }

    const neutral = adjustments.brightness === 1 && adjustments.contrast === 1;
    const baseKey = definition.hash;
    const base = this.entry(baseKey, () => this.loadBase(baseKey));

    if (base?.state !== "ready") {
      return null;
    }

    if (neutral) {
      return base.image;
    }

    const key = `${definition.hash}|${adjustments.brightness.toFixed(3)}|${adjustments.contrast.toFixed(3)}`;
    const adjusted = this.entry(key, () => this.loadAdjusted(key, base, adjustments));

    // Enquanto a cópia ajustada não existe, mostra a original em vez de piscar.
    return adjusted?.state === "ready" ? adjusted.image : base.image;
  }

  // Devolve a entrada (marcando-a como a mais recente) ou dispara o carregamento na primeira vez.
  private entry(key: string, load: () => Entry | null): Entry | undefined {
    const existing = this.entries.get(key);

    if (existing !== undefined) {
      if (existing.state === "ready") {
        this.entries.delete(key);
        this.entries.set(key, existing);
      }

      return existing;
    }

    const created = load();

    return created === null ? undefined : created;
  }

  private loadBase(key: string): Entry {
    const entry: Entry = { state: "loading" };
    this.entries.set(key, entry);

    void (async () => {
      let next: Entry;

      try {
        const file = await this.deps.read(key);

        if (file === null) {
          next = { state: "absent" };
        } else {
          const decoded = await this.deps.decode(file.bytes, file.format);
          next = decoded === null ? { state: "failed" } : { state: "ready", image: decoded.bitmap, pixels: decoded.width * decoded.height, close: () => decoded.bitmap.close() };
        }
      } catch {
        next = { state: "failed" };
      }

      this.settle(key, next);
    })();

    return entry;
  }

  private loadAdjusted(key: string, base: Extract<Entry, { state: "ready" }>, adjustments: Readonly<{ brightness: number; contrast: number }>): Entry {
    const entry: Entry = { state: "loading" };
    this.entries.set(key, entry);

    // O ajuste lê os pixels (síncrono, mas custa): sai do quadro atual para não travar o desenho em andamento.
    queueMicrotask(() => {
      let next: Entry;

      try {
        const image = this.deps.adjust(base.image, adjustments.brightness, adjustments.contrast);
        next = { state: "ready", image, pixels: image.width * image.height };
      } catch {
        next = { state: "failed" };
      }

      this.settle(key, next);
    });

    return entry;
  }

  private settle(key: string, next: Entry): void {
    // O cache pode ter sido esvaziado enquanto carregava.
    if (this.entries.get(key)?.state !== "loading") {
      if (next.state === "ready") next.close?.();
      return;
    }

    this.entries.set(key, next);

    if (next.state === "ready") {
      this.total += next.pixels;
      this.evict(key);
    }

    this.notify();
  }

  private evict(keep: string): void {
    for (const [key, entry] of this.entries) {
      if (this.total <= this.pixelBudget) return;
      if (key === keep || entry.state !== "ready") continue;

      entry.close?.();
      this.total -= entry.pixels;
      this.entries.delete(key);
    }
  }

  private notify(): void {
    this.listeners.forEach((listener) => listener());
  }
}

/** O cache do app: arquivos do IndexedDB, decodificação do navegador. */
export const imageBitmaps = new ImageBitmapCache({
  read: async (hash) => {
    const file = await readImageFile(hash);

    return file === null ? null : { bytes: file.bytes, format: file.format };
  },
  decode: (bytes, format) => decodeImage(bytes, format),
  adjust: (bitmap, brightness, contrast) => adjustBitmap(bitmap as ImageBitmap, brightness, contrast) as BitmapLike
});

// Um arquivo novo no IndexedDB (inserido, baixado ou fornecido para um arquivo faltando) refaz as bitmaps que esperavam.
onImageFilesChange(() => imageBitmaps.retryAbsent());
