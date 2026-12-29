import { GEODETIC_DATUMS, Ntv2FormatError, ntv2Extent, parseNtv2, DATUM_TRANSLATIONS_TO_SIRGAS2000, type DatumGrids, type GeodeticDatum, type Ntv2Grid } from "@cad-web/cad-geometry";
import { useEffect, useSyncExternalStore } from "react";

/**
 * Grades NTv2 (.gsb) carregadas pela pessoa para a transformação de datum: o programa não embute grades (as do IBGE
 * têm licença e tamanho próprios), então cada pessoa carrega a do seu datum uma vez e ela fica neste navegador.
 * Os bytes ficam no IndexedDB (`cad-web-datum-grids`); a grade lida (`parseNtv2`) fica na memória e vale para
 * todas as janelas da topografia. Sem grade, o datum usa as três translações do `cad-geometry` (≈ 5 m).
 */

/** Maior arquivo aceito (o IBGE publica grades de alguns MB; acima disso é outro tipo de arquivo). */
export const DATUM_GRID_MAX_BYTES = 256 * 1024 * 1024;

export type DatumGridEntry = Readonly<{
  datum: GeodeticDatum;
  fileName: string;
  size: number;
  savedAt: string;
  /** Sistemas do cabeçalho do arquivo (texto livre, como "SAD69"). */
  systemFrom: string;
  systemTo: string;
  subgrids: number;
  nodes: number;
  /** Cobertura em graus. */
  extent: Readonly<{ south: number; north: number; west: number; east: number }>;
}>;

type StoredGrid = Readonly<{ datum: GeodeticDatum; fileName: string; savedAt: string; bytes: ArrayBuffer }>;

/** Onde os arquivos ficam guardados; trocável nos testes. */
export interface DatumGridBackend {
  list(): Promise<ReadonlyArray<StoredGrid>>;
  put(grid: StoredGrid): Promise<void>;
  delete(datum: GeodeticDatum): Promise<void>;
}

export function createMemoryDatumGridBackend(): DatumGridBackend {
  const grids = new Map<GeodeticDatum, StoredGrid>();

  return {
    list: async () => [...grids.values()],
    put: async (grid) => {
      grids.set(grid.datum, grid);
    },
    delete: async (datum) => {
      grids.delete(datum);
    }
  };
}

const IDB_NAME = "cad-web-datum-grids";
const IDB_STORE = "grids";

function openGridDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(IDB_NAME, 1);

    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(IDB_STORE)) {
        request.result.createObjectStore(IDB_STORE, { keyPath: "datum" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function createIndexedDbDatumGridBackend(): DatumGridBackend {
  let opened: Promise<IDBDatabase> | null = null;
  const database = () => (opened ??= openGridDatabase());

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
    list: async () => (await run("readonly", (store) => store.getAll())) as StoredGrid[],
    put: async (grid) => {
      await run("readwrite", (store) => store.put(grid));
    },
    delete: async (datum) => {
      await run("readwrite", (store) => store.delete(datum));
    }
  };
}

function defaultBackend(): DatumGridBackend {
  try {
    if (typeof indexedDB !== "undefined" && indexedDB !== null) {
      return createIndexedDbDatumGridBackend();
    }
  } catch {
    // Sem IndexedDB (contexto restrito): a grade vale só nesta aba.
  }

  return createMemoryDatumGridBackend();
}

type Snapshot = Readonly<{ entries: ReadonlyArray<DatumGridEntry>; grids: DatumGrids; loaded: boolean }>;

let backend: DatumGridBackend = defaultBackend();
let snapshot: Snapshot = { entries: [], grids: {}, loaded: false };
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function publish(next: Snapshot): void {
  snapshot = next;
  listeners.forEach((listener) => listener());
}

/** Troca onde os arquivos ficam (testes) e esquece o que já havia sido lido. */
export function setDatumGridBackend(next: DatumGridBackend): void {
  backend = next;
  loading = null;
  snapshot = { entries: [], grids: {}, loaded: false };
  listeners.forEach((listener) => listener());
}

/** Data que aceitam grade: os que o `cad-geometry` transforma para SIRGAS 2000 (SIRGAS 2000 e WGS 84 não têm). */
export function datumsWithGrid(): ReadonlyArray<GeodeticDatum> {
  return (Object.keys(GEODETIC_DATUMS) as GeodeticDatum[]).filter((datum) => DATUM_TRANSLATIONS_TO_SIRGAS2000[datum] !== undefined);
}

function describe(datum: GeodeticDatum, fileName: string, savedAt: string, size: number, grid: Ntv2Grid): DatumGridEntry {
  return { datum, fileName, size, savedAt, systemFrom: grid.systemFrom, systemTo: grid.systemTo, subgrids: grid.subgrids.length, nodes: grid.nodes, extent: ntv2Extent(grid) };
}

function withGrid(current: Snapshot, entry: DatumGridEntry, grid: Ntv2Grid): Snapshot {
  return {
    loaded: true,
    entries: [...current.entries.filter((candidate) => candidate.datum !== entry.datum), entry].sort((a, b) => a.datum.localeCompare(b.datum)),
    grids: { ...current.grids, [entry.datum]: grid }
  };
}

/** Lê as grades guardadas (uma vez; chamadas seguintes esperam a mesma leitura). Arquivo ilegível é ignorado. */
export function loadDatumGrids(): Promise<void> {
  if (loading === null) {
    loading = (async () => {
      let next: Snapshot = { entries: [], grids: {}, loaded: true };

      try {
        for (const stored of await backend.list()) {
          try {
            const grid = parseNtv2(stored.bytes);

            next = withGrid(next, describe(stored.datum, stored.fileName, stored.savedAt, stored.bytes.byteLength, grid), grid);
          } catch {
            // Uma grade danificada não impede as demais.
          }
        }
      } catch {
        // Sem leitura do IndexedDB: segue sem grades (as translações valem).
      }

      publish(next);
    })();
  }

  return loading;
}

/**
 * Guarda a grade do arquivo para o datum. Lança `Error` com mensagem em português se o datum não aceita grade,
 * se o arquivo é grande demais ou não é uma grade NTv2 válida.
 */
export async function addDatumGrid(datum: GeodeticDatum, file: Readonly<{ name: string; size: number; arrayBuffer(): Promise<ArrayBuffer> }>): Promise<DatumGridEntry> {
  if (!datumsWithGrid().includes(datum)) {
    throw new Error(`${GEODETIC_DATUMS[datum].label} não usa grade: ele é o datum de referência (SIRGAS 2000 e WGS 84 coincidem aqui).`);
  }

  if (file.size > DATUM_GRID_MAX_BYTES) {
    throw new Error("O arquivo é grande demais para ser uma grade NTv2 (limite de 256 MB).");
  }

  const bytes = await file.arrayBuffer();
  let grid: Ntv2Grid;

  try {
    grid = parseNtv2(bytes);
  } catch (error) {
    throw error instanceof Ntv2FormatError ? new Error(error.message) : error;
  }

  await loadDatumGrids();

  const savedAt = new Date().toISOString();
  const entry = describe(datum, file.name, savedAt, bytes.byteLength, grid);

  await backend.put({ datum, fileName: file.name, savedAt, bytes });
  publish(withGrid(snapshot, entry, grid));

  return entry;
}

export async function removeDatumGrid(datum: GeodeticDatum): Promise<void> {
  await loadDatumGrids();
  await backend.delete(datum);

  const { [datum]: removed, ...grids } = snapshot.grids;

  void removed;
  publish({ loaded: true, entries: snapshot.entries.filter((entry) => entry.datum !== datum), grids });
}

/** Grades carregadas agora (vazio até a leitura terminar); entra nos pedidos de cálculo. */
export function currentDatumGrids(): DatumGrids {
  return snapshot.grids;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  return () => listeners.delete(listener);
}

/** Grades guardadas neste navegador, lidas na primeira chamada. */
export function useDatumGrids(): Readonly<{ entries: ReadonlyArray<DatumGridEntry>; grids: DatumGrids; loaded: boolean }> {
  const current = useSyncExternalStore(subscribe, () => snapshot);

  useEffect(() => {
    void loadDatumGrids();
  }, []);

  return current;
}
