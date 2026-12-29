import { decodeXrefFile, isXrefFile } from "@cad-web/cad-io";
import type { CadDocument } from "@cad-web/cad-core";
import { sha256Hex } from "./imageFiles";

/**
 * Arquivos de referência externa neste navegador: o desenho de um DXF, DWG ou JSON, já convertido, guardado no
 * IndexedDB uma vez por SHA-256 (o documento só guarda o hash, como nas imagens). Os bytes têm o cabeçalho do
 * `encodeXrefFile`; o mesmo arquivo sobe para a nuvem para os colegas (ver `xrefFileSync`).
 */

export type XrefFile = Readonly<{ hash: string; bytes: Uint8Array }>;

export interface XrefFileBackend {
  get(hash: string): Promise<XrefFile | null>;
  put(file: XrefFile): Promise<void>;
  has(hash: string): Promise<boolean>;
  delete(hash: string): Promise<void>;
}

/** Guarda na memória (testes e navegadores sem IndexedDB: valem só nesta aba). */
export function createMemoryXrefBackend(): XrefFileBackend {
  const files = new Map<string, XrefFile>();

  return {
    get: async (hash) => files.get(hash) ?? null,
    put: async (file) => {
      files.set(file.hash, file);
    },
    has: async (hash) => files.has(hash),
    delete: async (hash) => {
      files.delete(hash);
    }
  };
}

const IDB_NAME = "cad-web-xrefs";
const IDB_STORE = "files";

function openDatabase(): Promise<IDBDatabase> {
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

export function createIndexedDbXrefBackend(): XrefFileBackend {
  let opened: Promise<IDBDatabase> | null = null;
  const database = () => (opened ??= openDatabase());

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
    get: async (hash) => ((await run("readonly", (store) => store.get(hash))) as XrefFile | undefined) ?? null,
    put: async (file) => {
      await run("readwrite", (store) => store.put(file));
    },
    has: async (hash) => (await run("readonly", (store) => store.count(hash))) > 0,
    delete: async (hash) => {
      await run("readwrite", (store) => store.delete(hash));
    }
  };
}

function defaultBackend(): XrefFileBackend {
  try {
    if (typeof indexedDB !== "undefined" && indexedDB !== null) {
      return createIndexedDbXrefBackend();
    }
  } catch {
    // Sem IndexedDB: cai para a memória.
  }

  return createMemoryXrefBackend();
}

let backend: XrefFileBackend = defaultBackend();
const listeners = new Set<() => void>();

export function setXrefFileBackend(next: XrefFileBackend): void {
  backend = next;
}

/** Avisa quando chega um arquivo novo (para as referências que esperavam por ele serem lidas). */
export function onXrefFilesChange(listener: () => void): () => void {
  listeners.add(listener);

  return () => listeners.delete(listener);
}

/** Guarda os bytes de um arquivo de referência (o cabeçalho é conferido); devolve o hash ou null se não for um. */
export async function storeXrefFile(bytes: Uint8Array): Promise<string | null> {
  if (!isXrefFile(bytes)) {
    return null;
  }

  const hash = await sha256Hex(bytes);

  if (!(await backend.has(hash))) {
    await backend.put({ hash, bytes });
    listeners.forEach((listener) => listener());
  }

  return hash;
}

/** Guarda um arquivo cujo hash se conhece (baixado da nuvem), conferindo o conteúdo. */
export async function storeVerifiedXrefFile(hash: string, bytes: Uint8Array): Promise<boolean> {
  if (!isXrefFile(bytes) || (await sha256Hex(bytes)) !== hash) {
    return false;
  }

  if (!(await backend.has(hash))) {
    await backend.put({ hash, bytes });
    listeners.forEach((listener) => listener());
  }

  return true;
}

export function hasXrefFile(hash: string): Promise<boolean> {
  return backend.has(hash);
}

export async function readXrefFileBytes(hash: string): Promise<Uint8Array | null> {
  return (await backend.get(hash))?.bytes ?? null;
}

/** O desenho do arquivo guardado; null quando este navegador ainda não o tem. Lança erro se o conteúdo for inválido. */
export async function readXrefFileDocument(hash: string): Promise<CadDocument | null> {
  const bytes = await readXrefFileBytes(hash);

  return bytes === null ? null : decodeXrefFile(bytes);
}

export function deleteXrefFile(hash: string): Promise<void> {
  return backend.delete(hash);
}
