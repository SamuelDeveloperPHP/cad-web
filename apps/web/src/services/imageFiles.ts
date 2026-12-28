import { detectImageFormat, type ImageFormat } from "@cad-web/cad-core";

/**
 * Arquivos de imagem dos desenhos neste navegador: os bytes ficam no IndexedDB, uma vez por SHA-256 (o documento só
 * guarda o hash). Imagens enormes não passam pelo JSON do desenho nem pela memória de quem não as abre.
 */

export type ImageFile = Readonly<{ hash: string; format: ImageFormat; bytes: Uint8Array }>;

/** Onde os arquivos ficam guardados; trocável nos testes. */
export interface ImageFileBackend {
  get(hash: string): Promise<ImageFile | null>;
  put(file: ImageFile): Promise<void>;
  has(hash: string): Promise<boolean>;
  /** Hashes guardados (para limpeza e diagnóstico). */
  keys(): Promise<ReadonlyArray<string>>;
  delete(hash: string): Promise<void>;
}

/** Guarda na memória (testes e navegadores sem IndexedDB: os arquivos valem só nesta aba). */
export function createMemoryImageBackend(): ImageFileBackend {
  const files = new Map<string, ImageFile>();

  return {
    get: async (hash) => files.get(hash) ?? null,
    put: async (file) => {
      files.set(file.hash, file);
    },
    has: async (hash) => files.has(hash),
    keys: async () => [...files.keys()],
    delete: async (hash) => {
      files.delete(hash);
    }
  };
}

const IDB_NAME = "cad-web-images";
const IDB_STORE = "files";

function openImageDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(IDB_NAME, 1);

    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(IDB_STORE)) {
        request.result.createObjectStore(IDB_STORE, { keyPath: "hash" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Guarda no IndexedDB deste navegador. */
export function createIndexedDbImageBackend(): ImageFileBackend {
  let opened: Promise<IDBDatabase> | null = null;
  const database = () => (opened ??= openImageDatabase());

  async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await database();

    return new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(IDB_STORE, mode);
      const request = action(transaction.objectStore(IDB_STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  return {
    get: async (hash) => ((await run("readonly", (store) => store.get(hash))) as ImageFile | undefined) ?? null,
    put: async (file) => {
      await run("readwrite", (store) => store.put(file));
    },
    has: async (hash) => (await run("readonly", (store) => store.count(hash))) > 0,
    keys: async () => (await run("readonly", (store) => store.getAllKeys())) as ReadonlyArray<string>,
    delete: async (hash) => {
      await run("readwrite", (store) => store.delete(hash));
    }
  };
}

function defaultBackend(): ImageFileBackend {
  try {
    if (typeof indexedDB !== "undefined" && indexedDB !== null) {
      return createIndexedDbImageBackend();
    }
  } catch {
    // Sem IndexedDB (modo privado antigo, contexto restrito): cai para a memória.
  }

  return createMemoryImageBackend();
}

let backend: ImageFileBackend = defaultBackend();
const listeners = new Set<() => void>();

/** Troca onde os arquivos ficam (testes). */
export function setImageFileBackend(next: ImageFileBackend): void {
  backend = next;
}

/** Avisa quando chega um arquivo novo (para redesenhar as imagens que esperavam por ele). */
export function onImageFilesChange(listener: () => void): () => void {
  listeners.add(listener);

  return () => listeners.delete(listener);
}

function notifyImageFilesChanged(): void {
  listeners.forEach((listener) => listener());
}

/** SHA-256 do conteúdo, em hexadecimal minúsculo. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  // O Uint8Array pode ser uma visão de um buffer maior: o digest precisa só dos bytes dele.
  const digest = await crypto.subtle.digest("SHA-256", bytes as unknown as BufferSource);

  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export type StoredImageFile = Readonly<{ hash: string; format: ImageFormat; size: number }>;

/** Guarda o arquivo (formato conferido pela assinatura); null quando não é uma imagem aceita. */
export async function storeImageFile(bytes: Uint8Array): Promise<StoredImageFile | null> {
  const format = detectImageFormat(bytes);

  if (format === null) {
    return null;
  }

  const hash = await sha256Hex(bytes);

  if (!(await backend.has(hash))) {
    await backend.put({ hash, format, bytes });
    notifyImageFilesChanged();
  }

  return { hash, format, size: bytes.length };
}

/** Guarda um arquivo cujo hash já se conhece (baixado da nuvem), conferindo o conteúdo. */
export async function storeVerifiedImageFile(hash: string, bytes: Uint8Array): Promise<boolean> {
  const format = detectImageFormat(bytes);

  if (format === null || (await sha256Hex(bytes)) !== hash) {
    return false;
  }

  if (!(await backend.has(hash))) {
    await backend.put({ hash, format, bytes });
    notifyImageFilesChanged();
  }

  return true;
}

export function readImageFile(hash: string): Promise<ImageFile | null> {
  return backend.get(hash);
}

export function hasImageFile(hash: string): Promise<boolean> {
  return backend.has(hash);
}

export function listImageFileHashes(): Promise<ReadonlyArray<string>> {
  return backend.keys();
}

export function deleteImageFile(hash: string): Promise<void> {
  return backend.delete(hash);
}
