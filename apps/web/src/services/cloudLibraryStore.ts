import {
  BlockLibraryError,
  createBlockLibrary,
  saveBlockIntoLibrary,
  validateBlockLibrary,
  withLibraryBlock,
  withoutLibraryBlock,
  type BlockLibrary,
  type LibraryBlock,
  type LibraryDiscipline
} from "@cad-web/cad-library";
import type { CadDocument } from "@cad-web/cad-core";
import { useSyncExternalStore } from "react";
import { api, ApiError, getToken, onTokenChange, type ApiLibraryMeta, type LibraryVisibility } from "./apiClient";
import { adoptLibrary } from "./blockLibraryStore";
import { readStoredText, writeStoredText } from "./cadDocumentStorage";

/**
 * Bibliotecas de blocos compartilhadas pela empresa (API `/api/v1/libraries`). O servidor guarda o arquivo da
 * biblioteca como JSON opaco; aqui ele é validado pelo cad-library na leitura (o que não valida é ignorado e
 * contado) e toda alteração é feita sobre o arquivo lido, enviada com a revisão lida: se outra pessoa alterou
 * antes, o servidor recusa (409) e a lista é recarregada em vez de sobrescrever o trabalho dela.
 */

export type CloudLibrary = Readonly<{
  cloudId: string;
  revision: number;
  canEdit: boolean;
  visibility: LibraryVisibility;
  createdByEmail: string | null;
  // O arquivo como o servidor guarda (com o id original) e a versão que o painel usa (id "nuvem.<cloudId>").
  file: BlockLibrary;
  library: BlockLibrary;
}>;

export type CloudStatus = "signedOut" | "loading" | "ready" | "forbidden" | "error";

type Snapshot = Readonly<{ status: CloudStatus; error: string; skipped: number; libraries: ReadonlyArray<CloudLibrary> }>;

const LINKS_KEY = "user-library-cloud-links";

let snapshot: Snapshot = { status: "signedOut", error: "", skipped: 0, libraries: [] };
const listeners = new Set<() => void>();
let cache = new Map<string, CloudLibrary>();
let refreshSeq = 0;
let started = false;
// Bibliotecas pessoais já publicadas: id local → id na nuvem (a republicação atualiza a mesma).
let links: Record<string, string> = {};
let linksLoaded: Promise<void> | null = null;

function publish(next: Snapshot): void {
  snapshot = next;
  listeners.forEach((listener) => listener());
}

function toEntry(meta: ApiLibraryMeta, file: BlockLibrary): CloudLibrary {
  return {
    cloudId: meta.id,
    revision: meta.revision,
    canEdit: meta.canEdit,
    visibility: meta.visibility,
    createdByEmail: meta.createdByEmail,
    file,
    library: { ...file, id: `nuvem.${meta.id}` }
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Erro inesperado.";
}

/** Recarrega as bibliotecas da empresa; só baixa o arquivo das que mudaram de revisão. */
export async function refreshCloudLibraries(): Promise<void> {
  const seq = ++refreshSeq;

  if (getToken() === null) {
    cache = new Map();
    publish({ status: "signedOut", error: "", skipped: 0, libraries: [] });
    return;
  }

  publish({ ...snapshot, status: "loading", error: "" });

  try {
    const { libraries: metas } = await api.listLibraries();
    let skipped = 0;
    const entries = await Promise.all(
      metas.map(async (meta): Promise<CloudLibrary | null> => {
        const cached = cache.get(meta.id);

        if (cached !== undefined && cached.revision === meta.revision) {
          return toEntry(meta, cached.file);
        }

        try {
          const { library } = await api.getLibrary(meta.id);
          return toEntry(meta, validateBlockLibrary(library.data));
        } catch (error) {
          if (error instanceof BlockLibraryError) {
            skipped += 1;
            return null;
          }

          throw error;
        }
      })
    );

    if (seq !== refreshSeq) {
      return;
    }

    const libraries = entries.filter((entry): entry is CloudLibrary => entry !== null);

    cache = new Map(libraries.map((entry) => [entry.cloudId, entry]));
    publish({ status: "ready", error: "", skipped, libraries });
  } catch (error) {
    if (seq !== refreshSeq) {
      return;
    }

    cache = new Map();

    if (error instanceof ApiError && error.status === 401) {
      publish({ status: "signedOut", error: "", skipped: 0, libraries: [] });
    } else if (error instanceof ApiError && error.status === 403) {
      publish({ status: "forbidden", error: "", skipped: 0, libraries: [] });
    } else {
      publish({ status: "error", error: errorText(error), skipped: 0, libraries: [] });
    }
  }
}

type Outcome<T = CloudLibrary> = { ok: true; value: T } | { error: string };

function ensureLinks(): Promise<void> {
  if (linksLoaded === null) {
    linksLoaded = (async () => {
      try {
        const text = await readStoredText(LINKS_KEY);
        const parsed: unknown = text === null ? {} : JSON.parse(text);

        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          links = Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
        }
      } catch {
        links = {};
      }
    })();
  }

  return linksLoaded;
}

function saveLinks(): void {
  void writeStoredText(LINKS_KEY, JSON.stringify(links));
}

function upsertEntry(meta: ApiLibraryMeta, file: BlockLibrary): CloudLibrary {
  const entry = toEntry(meta, file);

  cache.set(entry.cloudId, entry);
  publish({ ...snapshot, status: "ready", libraries: [...cache.values()].sort((a, b) => a.file.name.localeCompare(b.file.name)) });
  return entry;
}

async function failure(error: unknown): Promise<{ error: string }> {
  if (error instanceof ApiError && error.status === 409) {
    await refreshCloudLibraries();
    return { error: "A biblioteca foi alterada por outra pessoa. A lista foi recarregada; refaça a alteração." };
  }

  if (error instanceof ApiError && error.status === 401) {
    await refreshCloudLibraries();
    return { error: "Sessão encerrada. Entre novamente na Nuvem." };
  }

  return { error: errorText(error) };
}

// Aplica uma alteração ao arquivo de uma biblioteca editável e grava com a revisão lida.
async function mutate(cloudId: string, change: (file: BlockLibrary) => BlockLibrary | { error: string }): Promise<Outcome> {
  const entry = cache.get(cloudId);

  if (entry === undefined) {
    return { error: "Biblioteca não encontrada. Atualize a lista." };
  }

  if (!entry.canEdit) {
    return { error: "Só quem criou a biblioteca ou um administrador pode alterá-la." };
  }

  const next = change(entry.file);

  if ("error" in next) {
    return next;
  }

  try {
    const { library: meta } = await api.updateLibrary(cloudId, entry.revision, { library: next });
    return { ok: true, value: upsertEntry(meta, next) };
  } catch (error) {
    return failure(error);
  }
}

export type CloudSaveDetails = Readonly<{
  title: string;
  description: string;
  category: string;
  tags: ReadonlyArray<string>;
}>;

/** Guarda um bloco do desenho numa biblioteca da nuvem existente. */
export async function saveBlockToCloudLibrary(cloudId: string, document: CadDocument, blockName: string, details: CloudSaveDetails): Promise<Outcome<{ library: CloudLibrary; block: LibraryBlock }>> {
  let saved: LibraryBlock | null = null;
  const result = await mutate(cloudId, (file) => {
    const outcome = saveBlockIntoLibrary(file, document, blockName, details);

    if ("error" in outcome) {
      return outcome;
    }

    saved = outcome.block;
    return outcome.library;
  });

  return "error" in result || saved === null ? { error: "error" in result ? result.error : "Bloco não guardado." } : { ok: true, value: { library: result.value, block: saved } };
}

/** Cria uma biblioteca nova na nuvem já com o bloco do desenho. */
export async function saveBlockToNewCloudLibrary(
  document: CadDocument,
  blockName: string,
  details: CloudSaveDetails & Readonly<{ libraryName: string; discipline: LibraryDiscipline; visibility: LibraryVisibility }>
): Promise<Outcome<{ library: CloudLibrary; block: LibraryBlock }>> {
  const base = createBlockLibrary({ id: `empresa.${Date.now().toString(36)}`, name: details.libraryName.trim() || "Blocos da empresa", discipline: details.discipline });
  const outcome = saveBlockIntoLibrary(base, document, blockName, details);

  if ("error" in outcome) {
    return outcome;
  }

  try {
    const { library: meta } = await api.createLibrary(outcome.library, details.visibility);
    return { ok: true, value: { library: upsertEntry(meta, outcome.library), block: outcome.block } };
  } catch (error) {
    return failure(error);
  }
}

/** Publica uma biblioteca pessoal: atualiza a que já foi publicada dela (se ainda editável) ou cria uma nova. */
export async function publishUserLibrary(library: BlockLibrary, visibility: LibraryVisibility): Promise<Outcome<{ entry: CloudLibrary; updated: boolean }>> {
  await ensureLinks();
  const linked = links[library.id] === undefined ? undefined : cache.get(links[library.id]!);

  try {
    if (linked !== undefined && linked.canEdit) {
      const { library: meta } = await api.updateLibrary(linked.cloudId, linked.revision, { library, visibility });
      return { ok: true, value: { entry: upsertEntry(meta, library), updated: true } };
    }

    const { library: meta } = await api.createLibrary(library, visibility);

    links[library.id] = meta.id;
    saveLinks();
    return { ok: true, value: { entry: upsertEntry(meta, library), updated: false } };
  } catch (error) {
    return failure(error);
  }
}

export function removeBlockFromCloudLibrary(cloudId: string, blockId: string): Promise<Outcome> {
  return mutate(cloudId, (file) => withoutLibraryBlock(file, blockId));
}

export function updateCloudLibraryBlock(cloudId: string, blockId: string, changes: Partial<Pick<LibraryBlock, "title" | "description" | "category" | "tags">>): Promise<Outcome> {
  return mutate(cloudId, (file) => {
    const target = file.blocks.find((block) => block.id === blockId);
    return target === undefined ? file : withLibraryBlock(file, { ...target, ...changes });
  });
}

export function renameCloudLibrary(cloudId: string, name: string): Promise<Outcome> {
  const trimmed = name.trim();
  return trimmed === "" ? Promise.resolve({ error: "Informe um nome." }) : mutate(cloudId, (file) => ({ ...file, name: trimmed }));
}

export async function setCloudLibraryVisibility(cloudId: string, visibility: LibraryVisibility): Promise<Outcome> {
  const entry = cache.get(cloudId);

  if (entry === undefined || !entry.canEdit) {
    return { error: "Só quem criou a biblioteca ou um administrador pode alterá-la." };
  }

  try {
    const { library: meta } = await api.updateLibrary(cloudId, entry.revision, { visibility });
    return { ok: true, value: upsertEntry(meta, entry.file) };
  } catch (error) {
    return failure(error);
  }
}

export async function deleteCloudLibrary(cloudId: string): Promise<{ ok: true } | { error: string }> {
  try {
    await api.deleteLibrary(cloudId);
    cache.delete(cloudId);
    publish({ ...snapshot, libraries: snapshot.libraries.filter((entry) => entry.cloudId !== cloudId) });
    return { ok: true };
  } catch (error) {
    return failure(error);
  }
}

/** Copia a biblioteca da nuvem para as pessoais (neste navegador), para usar sem conexão. */
export function copyCloudLibraryToUser(entry: CloudLibrary): BlockLibrary {
  return adoptLibrary(entry.file);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  if (!started) {
    started = true;
    // Login, logout ou sessão revogada no painel Nuvem recarregam as bibliotecas.
    onTokenChange(() => void refreshCloudLibraries());
    void refreshCloudLibraries();
  }

  return () => listeners.delete(listener);
}

export function useCloudLibraries(): Snapshot {
  return useSyncExternalStore(subscribe, () => snapshot);
}
