import {
  BUILT_IN_LIBRARIES,
  BlockLibraryError,
  addImportedLibrary,
  blockLibraryFileName,
  createBlockLibrary,
  parseBlockLibrary,
  serializeBlockLibrary,
  saveBlockIntoLibrary,
  slug,
  validateBlockLibrary,
  withLibraryBlock,
  withoutLibraryBlock,
  type BlockLibrary,
  type LibraryBlock,
  type LibraryDiscipline
} from "@cad-web/cad-library";
import type { CadDocument } from "@cad-web/cad-core";
import { useSyncExternalStore } from "react";
import { readStoredText, writeStoredText } from "./cadDocumentStorage";

/**
 * Bibliotecas do usuário (as embutidas vêm do pacote cad-library e são somente leitura). Ficam no IndexedDB do
 * navegador, no mesmo banco do desenho, e valem para todos os desenhos abertos neste navegador. O estado é um
 * store externo simples, lido pelos componentes com useSyncExternalStore.
 */

const STORAGE_KEY = "user-block-libraries";
const LOCAL_FALLBACK_KEY = "cad-web:user-block-libraries";

export const USER_LIBRARY_DEFAULT_ID = "usuario.meus-blocos";

type Snapshot = Readonly<{ userLibraries: ReadonlyArray<BlockLibrary>; loaded: boolean }>;

let snapshot: Snapshot = { userLibraries: [], loaded: false };
const listeners = new Set<() => void>();
let loading: Promise<void> | null = null;
// As gravações entram em fila: uma gravação lenta nunca sobrescreve outra mais nova.
let writeQueue: Promise<void> = Promise.resolve();

function publish(next: Snapshot): void {
  snapshot = next;
  listeners.forEach((listener) => listener());
}

function persist(libraries: ReadonlyArray<BlockLibrary>): void {
  const text = JSON.stringify(libraries);

  writeQueue = writeQueue.then(async () => {
    if (!(await writeStoredText(STORAGE_KEY, text))) {
      try {
        localStorage.setItem(LOCAL_FALLBACK_KEY, text);
      } catch {
        // Sem IndexedDB e sem localStorage a biblioteca vale só nesta sessão; o usuário ainda pode exportar o arquivo.
      }
    }
  });
}

function sanitize(raw: unknown): BlockLibrary[] {
  if (!Array.isArray(raw)) {
    return [];
  }

  const libraries: BlockLibrary[] = [];

  for (const candidate of raw) {
    try {
      libraries.push(validateBlockLibrary(candidate));
    } catch {
      // Uma biblioteca ilegível é ignorada; as demais continuam disponíveis.
    }
  }

  return libraries;
}

export function loadUserLibraries(): Promise<void> {
  if (loading === null) {
    loading = (async () => {
      let text = await readStoredText(STORAGE_KEY);

      if (text === null) {
        try {
          text = localStorage.getItem(LOCAL_FALLBACK_KEY);
        } catch {
          text = null;
        }
      }

      let libraries: BlockLibrary[] = [];

      try {
        libraries = text === null ? [] : sanitize(JSON.parse(text));
      } catch {
        libraries = [];
      }

      // O que o usuário já criou nesta sessão antes da leitura terminar não é perdido.
      const fresh = snapshot.userLibraries.filter((library) => !libraries.some((loadedLibrary) => loadedLibrary.id === library.id));
      publish({ userLibraries: [...libraries, ...fresh], loaded: true });
    })();
  }

  return loading;
}

function update(change: (libraries: ReadonlyArray<BlockLibrary>) => ReadonlyArray<BlockLibrary>): void {
  const next = change(snapshot.userLibraries);
  publish({ userLibraries: next, loaded: snapshot.loaded });
  persist(next);
}

export function builtInLibraryIds(): ReadonlyArray<string> {
  return BUILT_IN_LIBRARIES.map((library) => library.id);
}

export type SaveBlockDetails = Readonly<{
  title: string;
  description: string;
  category: string;
  tags: ReadonlyArray<string>;
  // Biblioteca de destino (id) ou uma nova, com nome e disciplina.
  libraryId: string | null;
  newLibraryName?: string;
  discipline: LibraryDiscipline;
}>;

/** Guarda um bloco do desenho (com os aninhados) numa biblioteca do usuário; devolve a biblioteca ou o erro em texto. */
export function saveBlockToUserLibrary(document: CadDocument, blockName: string, details: SaveBlockDetails): { library: BlockLibrary; block: LibraryBlock } | { error: string } {
  const existing = snapshot.userLibraries.find((library) => library.id === details.libraryId);
  const baseLibrary =
    existing ??
    createBlockLibrary({
      id: uniqueUserId(details.newLibraryName ?? "Meus blocos"),
      name: (details.newLibraryName ?? "Meus blocos").trim() || "Meus blocos",
      discipline: details.discipline
    });
  const result = saveBlockIntoLibrary(baseLibrary, document, blockName, details);

  if ("error" in result) {
    return result;
  }

  const { library } = result;

  update((libraries) => (libraries.some((candidate) => candidate.id === library.id) ? libraries.map((candidate) => (candidate.id === library.id ? library : candidate)) : [...libraries, library]));
  return result;
}

function uniqueUserId(name: string): string {
  const base = `usuario.${slug(name)}`;
  const taken = new Set([...builtInLibraryIds(), ...snapshot.userLibraries.map((library) => library.id)]);
  let id = base;
  let suffix = 2;

  while (taken.has(id)) {
    id = `${base}-${suffix}`;
    suffix += 1;
  }

  return id;
}

export function removeBlockFromUserLibrary(libraryId: string, blockId: string): void {
  update((libraries) => libraries.map((library) => (library.id === libraryId ? withoutLibraryBlock(library, blockId) : library)));
}

// Edita título, descrição, categoria e etiquetas de um bloco do usuário.
export function updateUserLibraryBlock(libraryId: string, blockId: string, changes: Partial<Pick<LibraryBlock, "title" | "description" | "category" | "tags">>): void {
  update((libraries) =>
    libraries.map((library) => {
      if (library.id !== libraryId) {
        return library;
      }

      const target = library.blocks.find((block) => block.id === blockId);
      return target === undefined ? library : withLibraryBlock(library, { ...target, ...changes });
    })
  );
}

export function renameUserLibrary(libraryId: string, name: string): void {
  const trimmed = name.trim();

  if (trimmed !== "") {
    update((libraries) => libraries.map((library) => (library.id === libraryId ? { ...library, name: trimmed } : library)));
  }
}

export function deleteUserLibrary(libraryId: string): void {
  update((libraries) => libraries.filter((library) => library.id !== libraryId));
}

/** Lê um arquivo de biblioteca; `confirmReplace` decide o que fazer quando já existe uma do usuário com o mesmo id. */
export async function importBlockLibraryFile(file: File, confirmReplace: (library: BlockLibrary) => boolean): Promise<{ library: BlockLibrary; replaced: boolean } | { error: string }> {
  let imported: BlockLibrary;

  try {
    imported = parseBlockLibrary(await file.text());
  } catch (error) {
    return { error: error instanceof BlockLibraryError ? error.message : "Não foi possível ler o arquivo de biblioteca." };
  }

  const exists = snapshot.userLibraries.some((library) => library.id === imported.id);
  const result = addImportedLibrary(snapshot.userLibraries, imported, builtInLibraryIds(), exists && confirmReplace(imported) ? "replace" : "copy");

  update(() => result.libraries);
  return { library: result.library, replaced: result.replaced };
}

/** Acrescenta uma biblioteca (ex.: copiada da nuvem) às do usuário; id repetido vira uma cópia com id novo. */
export function adoptLibrary(library: BlockLibrary): BlockLibrary {
  const result = addImportedLibrary(snapshot.userLibraries, library, builtInLibraryIds(), "copy");

  update(() => result.libraries);
  return result.library;
}

/**
 * Acrescenta as bibliotecas de uma migração às do usuário numa só alteração. Com `replace`, uma biblioteca do
 * usuário com o mesmo id (migração anterior da mesma pasta) é substituída; sem ele, vira uma cópia com id novo.
 */
export function addMigratedLibraries(libraries: ReadonlyArray<BlockLibrary>, replace: boolean): ReadonlyArray<BlockLibrary> {
  let current = snapshot.userLibraries;
  const added: BlockLibrary[] = [];

  for (const library of libraries) {
    const result = addImportedLibrary(current, library, builtInLibraryIds(), replace ? "replace" : "copy");

    current = result.libraries;
    added.push(result.library);
  }

  update(() => current);
  return added;
}

/** Biblioteca do usuário pelo id (para publicar na nuvem). */
export function findUserLibrary(libraryId: string): BlockLibrary | undefined {
  return snapshot.userLibraries.find((library) => library.id === libraryId);
}

export function downloadBlockLibrary(library: BlockLibrary): void {
  const blob = new Blob([serializeBlockLibrary(library)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");

  anchor.href = url;
  anchor.download = blockLibraryFileName(library);
  anchor.rel = "noopener";
  anchor.click();
  URL.revokeObjectURL(url);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  void loadUserLibraries();
  return () => listeners.delete(listener);
}

// Todas as bibliotecas (embutidas primeiro) e as do usuário, para o painel.
export function useBlockLibraries(): Readonly<{ builtIn: ReadonlyArray<BlockLibrary>; user: ReadonlyArray<BlockLibrary>; all: ReadonlyArray<BlockLibrary>; loaded: boolean }> {
  const current = useSyncExternalStore(subscribe, () => snapshot);

  return {
    builtIn: BUILT_IN_LIBRARIES,
    user: current.userLibraries,
    all: [...BUILT_IN_LIBRARIES, ...current.userLibraries],
    loaded: current.loaded
  };
}
