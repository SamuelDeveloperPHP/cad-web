import type { BlockLibrary, LibraryBlock, LibraryDiscipline } from "./types";

export type LibraryEntry = Readonly<{ library: BlockLibrary; block: LibraryBlock }>;

export type LibraryFilter = Readonly<{
  query?: string;
  discipline?: LibraryDiscipline | "todas";
  libraryId?: string;
  category?: string;
}>;

// Minúsculas e sem acentos, para "valvula" achar "Válvula".
export function normalizeSearchText(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

export function libraryEntries(libraries: ReadonlyArray<BlockLibrary>): ReadonlyArray<LibraryEntry> {
  return libraries.flatMap((library) => library.blocks.map((block) => ({ library, block })));
}

function score(entry: LibraryEntry, tokens: ReadonlyArray<string>): number {
  const title = normalizeSearchText(entry.block.title);
  const name = normalizeSearchText(entry.block.definition.name);
  const category = normalizeSearchText(entry.block.category);
  const tags = entry.block.tags.map(normalizeSearchText);
  const description = normalizeSearchText(entry.block.description ?? "");
  let total = 0;

  // Todas as palavras precisam aparecer em algum campo (E lógico); cada campo pesa diferente.
  for (const token of tokens) {
    let best = 0;

    if (title.startsWith(token)) best = Math.max(best, 6);
    else if (title.split(/[^a-z0-9]+/).some((word) => word.startsWith(token))) best = Math.max(best, 5);
    else if (title.includes(token)) best = Math.max(best, 4);

    if (name.includes(token)) best = Math.max(best, 4);
    if (tags.some((tag) => tag === token)) best = Math.max(best, 4);
    else if (tags.some((tag) => tag.includes(token))) best = Math.max(best, 3);
    if (category.includes(token)) best = Math.max(best, 2);
    if (description.includes(token)) best = Math.max(best, 1);

    if (best === 0) {
      return 0;
    }

    total += best;
  }

  return total;
}

/** Busca e filtra as entradas; sem texto, mantém a ordem das bibliotecas e dos blocos. */
export function searchLibrary(libraries: ReadonlyArray<BlockLibrary>, filter: LibraryFilter = {}): ReadonlyArray<LibraryEntry> {
  const tokens = normalizeSearchText(filter.query ?? "").split(/\s+/).filter((token) => token !== "");
  const filtered = libraryEntries(libraries).filter((entry) => {
    if (filter.discipline !== undefined && filter.discipline !== "todas" && entry.library.discipline !== filter.discipline) return false;
    if (filter.libraryId !== undefined && entry.library.id !== filter.libraryId) return false;
    if (filter.category !== undefined && entry.block.category !== filter.category) return false;
    return true;
  });

  if (tokens.length === 0) {
    return filtered;
  }

  return filtered
    .map((entry, index) => ({ entry, index, points: score(entry, tokens) }))
    .filter((item) => item.points > 0)
    .sort((a, b) => b.points - a.points || a.index - b.index)
    .map((item) => item.entry);
}

// Categorias de uma biblioteca (ou de todas), na ordem em que aparecem.
export function libraryCategories(libraries: ReadonlyArray<BlockLibrary>, discipline: LibraryDiscipline | "todas" = "todas"): ReadonlyArray<string> {
  const seen = new Set<string>();

  for (const entry of libraryEntries(libraries)) {
    if (discipline === "todas" || entry.library.discipline === discipline) {
      seen.add(entry.block.category);
    }
  }

  return [...seen];
}
