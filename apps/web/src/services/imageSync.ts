import { storeVerifiedImageFile, hasImageFile, readImageFile } from "./imageFiles";
import { hasXrefFile, readXrefFileBytes, storeVerifiedXrefFile } from "./xrefFiles";
import { downloadCloudImage, listCloudImages, uploadCloudImage, ImageCloudError } from "./imageCloud";

/**
 * Mantém os arquivos de imagem do desenho aberto em dia com a nuvem: envia os que só este navegador tem (quem pode
 * editar) e baixa os que o desenho usa e faltam aqui. Quem insere a imagem envia depois de o documento mudar, então
 * outra pessoa pode receber a definição antes do arquivo: o que a nuvem ainda não tem é tentado de novo com espera.
 */

export type ImageSyncDeps = Readonly<{
  hasLocal: (hash: string) => Promise<boolean>;
  readLocal: (hash: string) => Promise<Uint8Array | null>;
  storeLocal: (hash: string, bytes: Uint8Array) => Promise<boolean>;
  listCloud: (drawingId: string) => Promise<ReadonlyArray<string>>;
  upload: (drawingId: string, hash: string, bytes: Uint8Array) => Promise<void>;
  download: (drawingId: string, hash: string) => Promise<Uint8Array | null>;
  /** Espera antes de tentar de novo (testes trocam por um relógio falso). */
  schedule: (action: () => void, delayMs: number) => () => void;
}>;

export type ImageSyncRequest = Readonly<{
  /** Desenho da nuvem aberto; null = só local (nada a sincronizar). */
  drawingId: string | null;
  /** O usuário pode editar o desenho (envia arquivos). */
  canWrite: boolean;
  /** Arquivos que o documento usa. */
  hashes: ReadonlyArray<string>;
}>;

export type ImageSyncSnapshot = Readonly<{
  /** Enviando ou baixando agora. */
  busy: number;
  /** A nuvem ainda não tem o arquivo (alguém está enviando) ou há falha a repetir. */
  waiting: ReadonlyArray<string>;
  /** Falhas que não adianta repetir sozinhas (sem permissão, limite da empresa, arquivo recusado). */
  failed: ReadonlyArray<Readonly<{ hash: string; message: string }>>;
}>;

const RETRY_DELAYS_MS: ReadonlyArray<number> = [2_000, 5_000, 15_000, 30_000, 60_000];

export class ImageSync {
  private request: ImageSyncRequest = { drawingId: null, canWrite: false, hashes: [] };
  private cloudKnown = new Set<string>();
  private cloudKnownFor: string | null = null;
  private busy = 0;
  private waiting = new Set<string>();
  private failed = new Map<string, string>();
  private attempts = new Map<string, number>();
  private timers = new Map<string, () => void>();
  private running = false;
  private rerun = false;
  private generation = 0;
  private readonly listeners = new Set<() => void>();
  private cached: ImageSyncSnapshot = { busy: 0, waiting: [], failed: [] };

  constructor(private readonly deps: ImageSyncDeps) {}

  snapshot = (): ImageSyncSnapshot => this.cached;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  };

  /** Define o que o desenho aberto usa e sincroniza; pode ser chamado a cada mudança (é barato quando nada falta). */
  update(request: ImageSyncRequest): void {
    const changedDrawing = request.drawingId !== this.request.drawingId;
    this.request = request;

    if (changedDrawing) {
      this.generation += 1;
      this.cloudKnown = new Set();
      this.cloudKnownFor = null;
      this.attempts.clear();
      this.failed.clear();
      this.waiting.clear();
      this.clearTimers();
    }

    this.publish();
    void this.run();
  }

  /** Tenta de novo agora o que está esperando ou falhou (botão "Tentar de novo" da janela de imagens). */
  retry(): void {
    this.clearTimers();
    this.attempts.clear();
    this.failed.clear();
    this.publish();
    void this.run();
  }

  dispose(): void {
    this.generation += 1;
    this.clearTimers();
    this.listeners.clear();
  }

  private clearTimers(): void {
    this.timers.forEach((cancel) => cancel());
    this.timers.clear();
  }

  private publish(): void {
    this.cached = { busy: this.busy, waiting: [...this.waiting], failed: [...this.failed].map(([hash, message]) => ({ hash, message })) };
    this.listeners.forEach((listener) => listener());
  }

  private async run(): Promise<void> {
    if (this.running) {
      this.rerun = true;
      return;
    }

    this.running = true;

    try {
      do {
        this.rerun = false;
        await this.pass();
      } while (this.rerun);
    } finally {
      this.running = false;
    }
  }

  private async pass(): Promise<void> {
    const { drawingId, canWrite, hashes } = this.request;
    const generation = this.generation;

    if (drawingId === null) {
      return;
    }

    for (const hash of new Set(hashes)) {
      if (generation !== this.generation) return;
      if (this.failed.has(hash) || this.timers.has(hash)) continue;

      try {
        this.busy += 1;
        this.publish();
        await this.syncOne(drawingId, canWrite, hash, generation);
      } catch (error) {
        if (generation !== this.generation) return;
        this.handleError(hash, error);
      } finally {
        this.busy -= 1;

        if (generation === this.generation) this.publish();
      }
    }

    // O que saiu da lista de uso deixa de esperar.
    const used = new Set(hashes);

    for (const hash of [...this.waiting]) {
      if (!used.has(hash)) {
        this.waiting.delete(hash);
        this.timers.get(hash)?.();
        this.timers.delete(hash);
      }
    }

    if (generation === this.generation) this.publish();
  }

  private async syncOne(drawingId: string, canWrite: boolean, hash: string, generation: number): Promise<void> {
    if (!(await this.deps.hasLocal(hash))) {
      const bytes = await this.deps.download(drawingId, hash);

      if (generation !== this.generation) return;

      if (bytes === null) {
        // Ainda não está na nuvem: quem inseriu pode estar enviando.
        this.retryLater(hash);
        return;
      }

      if (!(await this.deps.storeLocal(hash, bytes))) {
        this.failed.set(hash, "O arquivo baixado não confere com o desenho.");
        this.waiting.delete(hash);
        return;
      }

      this.cloudKnown.add(hash);
    } else if (canWrite) {
      await this.ensureCloudList(drawingId);

      if (generation !== this.generation) return;

      if (!this.cloudKnown.has(hash)) {
        const bytes = await this.deps.readLocal(hash);

        if (bytes !== null) {
          await this.deps.upload(drawingId, hash, bytes);

          if (generation !== this.generation) return;
          this.cloudKnown.add(hash);
        }
      }
    }

    this.waiting.delete(hash);
    this.attempts.delete(hash);
  }

  private async ensureCloudList(drawingId: string): Promise<void> {
    if (this.cloudKnownFor === drawingId) return;

    const known = await this.deps.listCloud(drawingId);

    if (drawingId === this.request.drawingId) {
      known.forEach((hash) => this.cloudKnown.add(hash));
      this.cloudKnownFor = drawingId;
    }
  }

  private handleError(hash: string, error: unknown): void {
    const status = error instanceof ImageCloudError ? error.status : 0;

    // Sem permissão, arquivo recusado ou limite da empresa: repetir não resolve.
    if (status === 403 || status === 413 || status === 415 || status === 422) {
      this.failed.set(hash, error instanceof Error ? error.message : "Falha ao sincronizar a imagem.");
      this.waiting.delete(hash);
      return;
    }

    // Sem conexão, servidor indisponível ou desenho ainda sem o arquivo: tenta de novo mais tarde.
    this.retryLater(hash);
  }

  private retryLater(hash: string): void {
    const attempt = this.attempts.get(hash) ?? 0;
    this.waiting.add(hash);

    if (attempt >= RETRY_DELAYS_MS.length) {
      // Esgotou as tentativas desta rodada: a próxima mudança do documento ou da conexão tenta de novo.
      this.attempts.delete(hash);
      return;
    }

    this.attempts.set(hash, attempt + 1);
    const cancel = this.deps.schedule(() => {
      this.timers.delete(hash);
      void this.run();
    }, RETRY_DELAYS_MS[attempt]!);
    this.timers.set(hash, cancel);
  }
}

const cloudImageDeps: ImageSyncDeps = {
  hasLocal: hasImageFile,
  readLocal: async (hash) => (await readImageFile(hash))?.bytes ?? null,
  storeLocal: storeVerifiedImageFile,
  listCloud: async (drawingId) => (await listCloudImages(drawingId)).map((item) => item.hash),
  upload: async (drawingId, hash, bytes) => {
    await uploadCloudImage(drawingId, hash, bytes);
  },
  download: downloadCloudImage,
  schedule: (action, delayMs) => {
    const handle = window.setTimeout(action, delayMs);

    return () => window.clearTimeout(handle);
  }
};

/** O sincronizador do app (arquivos no IndexedDB e nuvem pela API). */
export const imageSync = new ImageSync(cloudImageDeps);

/** Outro sincronizador igual (um por desenho de origem de referência externa, só para baixar as imagens dela). */
export function createCloudImageSync(): ImageSync {
  return new ImageSync(cloudImageDeps);
}

/**
 * O sincronizador dos arquivos de referência externa: o mesmo mecanismo das imagens (as referências por arquivo de um
 * desenho da nuvem sobem pelos editores e descem para quem as usa), com os arquivos do `xrefFiles`.
 */
export const xrefFileSync = new ImageSync({
  hasLocal: hasXrefFile,
  readLocal: readXrefFileBytes,
  storeLocal: storeVerifiedXrefFile,
  listCloud: async (drawingId) => (await listCloudImages(drawingId)).map((item) => item.hash),
  upload: async (drawingId, hash, bytes) => {
    await uploadCloudImage(drawingId, hash, bytes);
  },
  download: downloadCloudImage,
  schedule: (action, delayMs) => {
    const handle = window.setTimeout(action, delayMs);

    return () => window.clearTimeout(handle);
  }
});
