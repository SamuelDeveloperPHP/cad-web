import type { CadDocument } from "@cad-web/cad-core";
import { createCadJsonChunks, parseCadDocument } from "@cad-web/cad-io";
import { parseJsonDocument } from "./documentParser";

// A chave legada em localStorage é mantida apenas para migração e como fallback quando não há IndexedDB.
export const CAD_DOCUMENT_STORAGE_KEY = "cad-web:mvp-document";

const IDB_NAME = "cad-web";
const IDB_STORE = "documents";
const IDB_DOCUMENT_KEY = "mvp-document";
const IDB_VERSION = 1;

export function createInitialDocument(): CadDocument {
  const standardStyle = {
    id: "dimstyle_standard",
    name: "Standard",
    textHeight: 12,
    arrowSize: 6,
    extensionOffset: 2,
    extensionOvershoot: 3,
    precision: 2,
    unitSuffix: " mm",
    arrowType: "tick" as const,
    isDefault: true
  };

  return {
    schemaVersion: "1.0.0",
    id: "local-mvp-document",
    units: "mm",
    layers: [
      {
        id: "layer_0",
        name: "Layer 0",
        color: "#ffffff",
        visible: true,
        locked: false,
        order: 0
      }
    ],
    activeLayerId: "layer_0",
    dimensionStyles: [standardStyle],
    activeDimensionStyleId: "dimstyle_standard",
    entities: [
      {
        id: "line_seed_001",
        layerId: "layer_0",
        type: "line",
        start: { x: 0, y: 0 },
        end: { x: 80, y: 35 }
      }
    ]
  };
}

// A função sinaliza se o ambiente oferece IndexedDB, evitando quebrar em contextos sem o recurso.
function isIndexedDbAvailable(): boolean {
  try {
    return typeof indexedDB !== "undefined" && indexedDB !== null;
  } catch {
    return false;
  }
}

// A função abre (e cria na primeira vez) o banco IndexedDB usado para guardar o documento.
function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(IDB_NAME, IDB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// A função grava um valor serializado no IndexedDB de forma assíncrona.
async function idbPut(key: string, value: string): Promise<void> {
  const db = await openDatabase();

  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

// A função lê um valor serializado do IndexedDB; retorna null quando a chave não existe.
async function idbGet(key: string): Promise<string | null> {
  const db = await openDatabase();

  try {
    return await new Promise<string | null>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const request = tx.objectStore(IDB_STORE).get(key);
      request.onsuccess = () => {
        const value = request.result;
        resolve(typeof value === "string" ? value : null);
      };
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

// A função remove a chave do documento no IndexedDB.
async function idbDelete(key: string): Promise<void> {
  const db = await openDatabase();

  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

// A função lê de forma síncrona o documento legado guardado em localStorage (usada na hidratação inicial e na migração).
export function loadStoredDocument(): CadDocument | null {
  let source: string | null = null;

  try {
    source = localStorage.getItem(CAD_DOCUMENT_STORAGE_KEY);
  } catch {
    return null;
  }

  if (source === null) {
    return null;
  }

  try {
    return parseCadDocument(source);
  } catch {
    try {
      localStorage.removeItem(CAD_DOCUMENT_STORAGE_KEY);
    } catch {
      // A limpeza é melhor esforço; um erro aqui não impede o carregamento do documento.
    }
    return null;
  }
}

// A função carrega o documento persistido priorizando o IndexedDB e recorrendo ao localStorage legado.
export async function loadPersistedDocument(): Promise<CadDocument | null> {
  if (isIndexedDbAvailable()) {
    try {
      const raw = await idbGet(IDB_DOCUMENT_KEY);
      if (raw !== null) {
        // O JSON de um desenho grande é analisado em um Worker para não congelar a interface na abertura.
        return await parseJsonDocument(raw);
      }
    } catch {
      // Falha no IndexedDB cai para o documento legado em localStorage.
    }
  }

  return loadStoredDocument();
}

// Fatia máxima (ms) de serialização contínua antes de devolver o controle à interface.
const SERIALIZE_SLICE_MS = 8;

// Devolve o controle ao navegador (entrada do usuário e desenho) antes de continuar o trabalho longo.
export function yieldToMain(): Promise<void> {
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;

  if (scheduler?.yield !== undefined) {
    return scheduler.yield();
  }

  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Serializa o documento em fatias de ~8 ms, cedendo o controle entre elas: o JSON de um desenho grande não vira
 * uma tarefa longa que congela pan, zoom e digitação. O documento é imutável, então ceder no meio é seguro.
 * Usa JSON compacto, menor e mais rápido de gravar e ler do que o exportado para arquivo.
 */
export async function serializeDocumentCooperatively(document: CadDocument): Promise<string> {
  const parts: string[] = [];
  let sliceStart = performance.now();

  for (const chunk of createCadJsonChunks(document, { pretty: false })) {
    parts.push(chunk);

    if (performance.now() - sliceStart > SERIALIZE_SLICE_MS) {
      await yieldToMain();
      sliceStart = performance.now();
    }
  }

  return parts.join("");
}

// A função persiste o documento no IndexedDB, escapando da cota de ~5MB do localStorage.
// A serialização é cooperativa e fica fora do caminho de interação por acontecer no agendador com debounce.
export async function persistDocument(document: CadDocument): Promise<void> {
  const serialized = await serializeDocumentCooperatively(document);

  if (isIndexedDbAvailable()) {
    await idbPut(IDB_DOCUMENT_KEY, serialized);
    // A cópia legada em localStorage é descartada: estoura a cota em documentos grandes e não é mais a fonte da verdade.
    try {
      localStorage.removeItem(CAD_DOCUMENT_STORAGE_KEY);
    } catch {
      // A remoção é melhor esforço.
    }
    return;
  }

  // Sem IndexedDB, tenta o localStorage como fallback; documentos grandes podem estourar a cota.
  try {
    localStorage.setItem(CAD_DOCUMENT_STORAGE_KEY, serialized);
  } catch {
    // Documento grande demais para o fallback síncrono; a gravação é ignorada em vez de derrubar a aplicação.
  }
}

// A função apaga o documento persistido em ambas as camadas de armazenamento.
export async function clearPersistedDocument(): Promise<void> {
  if (isIndexedDbAvailable()) {
    try {
      await idbDelete(IDB_DOCUMENT_KEY);
    } catch {
      // A limpeza do IndexedDB é melhor esforço.
    }
  }

  try {
    localStorage.removeItem(CAD_DOCUMENT_STORAGE_KEY);
  } catch {
    // A limpeza do localStorage é melhor esforço.
  }
}

export type DocumentPersister = Readonly<{
  schedule(document: CadDocument): void;
  flush(): Promise<void>;
  dispose(): void;
}>;

// A fábrica cria um gravador com debounce: agrupa rajadas de edições em uma única gravação assíncrona.
// Em desenhos grandes a gravação é mais cara, então o debounce cresce com o tamanho para não competir com a edição.
export function persistenceDelayMs(entityCount: number, baseDelayMs = 500): number {
  return baseDelayMs + Math.min(4500, Math.floor(entityCount / 20));
}

export function createDocumentPersister(delayMs = 500): DocumentPersister {
  let timer: number | null = null;
  let pending: CadDocument | null = null;
  let inFlight: Promise<void> = Promise.resolve();

  const run = () => {
    timer = null;
    const document = pending;
    pending = null;

    if (document === null) {
      return;
    }

    inFlight = persistDocument(document).catch(() => {
      // A persistência é melhor esforço; uma falha não deve interromper a edição.
    });
  };

  return {
    schedule(document: CadDocument): void {
      pending = document;
      if (timer !== null) {
        window.clearTimeout(timer);
      }
      timer = window.setTimeout(run, persistenceDelayMs(document.entities.length, delayMs));
    },
    flush(): Promise<void> {
      if (timer !== null) {
        window.clearTimeout(timer);
        run();
      }
      return inFlight;
    },
    dispose(): void {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    }
  };
}

// Rascunho do editor de blocos: um documento de trabalho por nível aberto (blocos aninhados).
// dirty indica alterações do nível ainda não salvas no bloco.
export type BlockEditDraftLevel = Readonly<{ name: string; document: CadDocument; dirty: boolean }>;

const IDB_BLOCK_DRAFT_KEY = "block-edit-draft";

// Gravações e remoções do rascunho são feitas em fila, para uma gravação atrasada não ressuscitar um rascunho apagado.
let blockDraftQueue: Promise<void> = Promise.resolve();

function enqueueBlockDraft(operation: () => Promise<void>): Promise<void> {
  blockDraftQueue = blockDraftQueue.then(operation).catch(() => {
    // O rascunho é melhor esforço; uma falha não interrompe a edição.
  });
  return blockDraftQueue;
}

export function persistBlockEditDraft(levels: ReadonlyArray<BlockEditDraftLevel>): Promise<void> {
  return enqueueBlockDraft(async () => {
    if (!isIndexedDbAvailable()) {
      return;
    }

    const serialized: Array<{ name: string; document: string; dirty: boolean }> = [];

    for (const level of levels) {
      serialized.push({ name: level.name, document: await serializeDocumentCooperatively(level.document), dirty: level.dirty });
    }

    await idbPut(IDB_BLOCK_DRAFT_KEY, JSON.stringify(serialized));
  });
}

export async function loadBlockEditDraft(): Promise<ReadonlyArray<BlockEditDraftLevel>> {
  if (!isIndexedDbAvailable()) {
    return [];
  }

  try {
    const raw = await idbGet(IDB_BLOCK_DRAFT_KEY);
    const stored = raw === null ? [] : (JSON.parse(raw) as ReadonlyArray<{ name: string; document: string; dirty: boolean }>);

    return stored.map((level) => ({ name: level.name, document: parseCadDocument(level.document), dirty: level.dirty }));
  } catch {
    // Um rascunho ilegível é descartado; o desenho salvo continua intacto.
    return [];
  }
}

export function clearBlockEditDraft(): Promise<void> {
  return enqueueBlockDraft(async () => {
    if (isIndexedDbAvailable()) {
      await idbDelete(IDB_BLOCK_DRAFT_KEY);
    }
  });
}

// Texto avulso no mesmo IndexedDB do desenho (bibliotecas do usuário etc.); null quando não existe ou não há IndexedDB.
export async function readStoredText(key: string): Promise<string | null> {
  if (!isIndexedDbAvailable()) {
    return null;
  }

  try {
    return await idbGet(key);
  } catch {
    return null;
  }
}

// Grava texto avulso; devolve false quando o navegador não oferece IndexedDB ou a gravação falha.
export async function writeStoredText(key: string, value: string): Promise<boolean> {
  if (!isIndexedDbAvailable()) {
    return false;
  }

  try {
    await idbPut(key, value);
    return true;
  } catch {
    return false;
  }
}
