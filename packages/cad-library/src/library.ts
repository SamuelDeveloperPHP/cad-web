import { createEmptyDocument, type BlockDefinition, type CadDocument, type CadEntity } from "@cad-web/cad-core";
import { CadIoValidationError, validateCadDocument } from "@cad-web/cad-io";
import {
  BLOCK_LIBRARY_FORMAT,
  BLOCK_LIBRARY_VERSION,
  BlockLibraryError,
  LIBRARY_DISCIPLINES,
  type BlockLibrary,
  type LibraryBlock,
  type LibraryDiscipline
} from "./types";

const MAX_BLOCKS = 5000;
const MAX_TEXT = 200;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, path: string, options: { optional?: boolean; max?: number } = {}): string | undefined {
  if (value === undefined && options.optional === true) {
    return undefined;
  }

  if (typeof value !== "string" || (options.optional !== true && value.trim() === "")) {
    throw new BlockLibraryError("Expected a non-empty string", path);
  }

  if (value.length > (options.max ?? MAX_TEXT)) {
    throw new BlockLibraryError(`Text longer than ${options.max ?? MAX_TEXT} characters`, path);
  }

  return value;
}

// Nomes de bloco que uma definição referencia diretamente.
export function referencedBlockNames(definition: BlockDefinition): ReadonlyArray<string> {
  const names = new Set<string>();
  const visit = (entities: ReadonlyArray<CadEntity>) => {
    for (const entity of entities) {
      if (entity.type === "block") {
        names.add(entity.blockName);
      }
    }
  };

  visit(definition.entities);
  return [...names];
}

/**
 * Definições de que o bloco depende (transitivamente), na ordem em que devem entrar no desenho: as mais
 * profundas primeiro. Lança erro para bloco aninhado ausente ou ciclo.
 */
export function resolveDependencies(block: LibraryBlock): ReadonlyArray<BlockDefinition> {
  const pool = new Map<string, BlockDefinition>((block.dependencies ?? []).map((definition) => [definition.name, definition]));
  const ordered: BlockDefinition[] = [];
  const done = new Set<string>();
  const visiting = new Set<string>();

  const visit = (definition: BlockDefinition, path: string) => {
    visiting.add(definition.name);

    for (const name of referencedBlockNames(definition)) {
      if (visiting.has(name)) {
        throw new BlockLibraryError(`Block "${name}" references itself`, path);
      }

      if (done.has(name)) {
        continue;
      }

      const dependency = pool.get(name);

      if (dependency === undefined) {
        throw new BlockLibraryError(`Nested block "${name}" is not in dependencies`, path);
      }

      visit(dependency, path);
    }

    visiting.delete(definition.name);

    if (definition.name !== block.definition.name && !done.has(definition.name)) {
      ordered.push(definition);
    }

    done.add(definition.name);
  };

  visit(block.definition, `$.blocks[${block.id}]`);
  return ordered;
}

function validateDefinitions(definitions: ReadonlyArray<BlockDefinition>, path: string): void {
  // O validador do documento já confere todas as entidades de cada definição (tipos, números finitos etc.).
  const probe: CadDocument = { ...createEmptyDocument("library-probe"), blocks: definitions };

  try {
    validateCadDocument(probe);
  } catch (error) {
    if (error instanceof CadIoValidationError) {
      throw new BlockLibraryError(error.message, `${path}${error.path.replace(/^\$\.blocks\[\d+\]/, "")}`);
    }

    throw error;
  }
}

function parseBlock(value: unknown, path: string): LibraryBlock {
  if (!isRecord(value)) {
    throw new BlockLibraryError("Library block must be an object", path);
  }

  const id = text(value.id, `${path}.id`)!;
  const title = text(value.title, `${path}.title`)!;
  const description = text(value.description, `${path}.description`, { optional: true, max: 2000 });
  const category = text(value.category, `${path}.category`)!;
  const tags = value.tags === undefined ? [] : value.tags;

  if (!Array.isArray(tags) || tags.some((tag) => typeof tag !== "string" || tag.length > MAX_TEXT)) {
    throw new BlockLibraryError("Tags must be an array of strings", `${path}.tags`);
  }

  if (!isRecord(value.definition)) {
    throw new BlockLibraryError("Block definition is missing", `${path}.definition`);
  }

  const definition = value.definition as unknown as BlockDefinition;
  const dependencies = value.dependencies === undefined ? [] : value.dependencies;

  if (!Array.isArray(dependencies)) {
    throw new BlockLibraryError("Dependencies must be an array", `${path}.dependencies`);
  }

  const names = [definition, ...(dependencies as BlockDefinition[])].map((candidate) => (isRecord(candidate) ? candidate.name : undefined));

  if (names.some((name) => typeof name !== "string" || name.trim() === "") || new Set(names).size !== names.length) {
    throw new BlockLibraryError("Block names must be non-empty and unique", `${path}.definition.name`);
  }

  validateDefinitions([definition, ...(dependencies as BlockDefinition[])], path);

  const block: LibraryBlock = {
    id,
    title,
    ...(description !== undefined ? { description } : {}),
    category,
    tags: tags as string[],
    definition,
    ...(dependencies.length > 0 ? { dependencies: dependencies as BlockDefinition[] } : {})
  };

  // Garante que as referências aninhadas fecham (sem ausentes nem ciclos).
  resolveDependencies(block);
  return block;
}

export function validateBlockLibrary(value: unknown): BlockLibrary {
  if (!isRecord(value)) {
    throw new BlockLibraryError("A block library must be a JSON object");
  }

  if (value.format !== BLOCK_LIBRARY_FORMAT) {
    throw new BlockLibraryError(`Not a CAD-WEB block library (format must be "${BLOCK_LIBRARY_FORMAT}")`, "$.format");
  }

  if (typeof value.formatVersion !== "number" || value.formatVersion < 1 || value.formatVersion > BLOCK_LIBRARY_VERSION) {
    throw new BlockLibraryError(`Unsupported library version (supported: 1 to ${BLOCK_LIBRARY_VERSION})`, "$.formatVersion");
  }

  const id = text(value.id, "$.id")!;
  const name = text(value.name, "$.name")!;
  const description = text(value.description, "$.description", { optional: true, max: 2000 });
  const version = text(value.version, "$.version")!;
  const discipline = value.discipline;

  if (!LIBRARY_DISCIPLINES.some((candidate) => candidate.id === discipline)) {
    throw new BlockLibraryError("Unknown discipline", "$.discipline");
  }

  if (!Array.isArray(value.blocks) || value.blocks.length > MAX_BLOCKS) {
    throw new BlockLibraryError(`Blocks must be an array of at most ${MAX_BLOCKS} items`, "$.blocks");
  }

  const ids = new Set<string>();
  const names = new Set<string>();
  const blocks = value.blocks.map((entry: unknown, index: number) => {
    const block = parseBlock(entry, `$.blocks[${index}]`);

    if (ids.has(block.id)) {
      throw new BlockLibraryError(`Duplicate block id "${block.id}"`, `$.blocks[${index}].id`);
    }

    const lowered = block.definition.name.toLowerCase();

    if (names.has(lowered)) {
      throw new BlockLibraryError(`Duplicate block name "${block.definition.name}"`, `$.blocks[${index}].definition.name`);
    }

    ids.add(block.id);
    names.add(lowered);
    return block;
  });

  return {
    format: BLOCK_LIBRARY_FORMAT,
    formatVersion: BLOCK_LIBRARY_VERSION,
    id,
    name,
    ...(description !== undefined ? { description } : {}),
    discipline: discipline as LibraryDiscipline,
    version,
    blocks
  };
}

export function parseBlockLibrary(source: string): BlockLibrary {
  let value: unknown;

  try {
    value = JSON.parse(source);
  } catch {
    throw new BlockLibraryError("The file is not valid JSON");
  }

  return validateBlockLibrary(value);
}

export function serializeBlockLibrary(library: BlockLibrary): string {
  validateBlockLibrary(library);
  return JSON.stringify(library, null, 2);
}

/**
 * Entrada de biblioteca a partir de um bloco do desenho: leva junto as definições aninhadas de que ele precisa.
 * Devolve null se o bloco não existe.
 */
export function libraryBlockFromDocument(
  document: CadDocument,
  blockName: string,
  details: Readonly<{ id?: string; title?: string; description?: string; category: string; tags?: ReadonlyArray<string> }>
): LibraryBlock | null {
  const byName = new Map((document.blocks ?? []).map((block) => [block.name, block]));
  const definition = byName.get(blockName);

  if (definition === undefined) {
    return null;
  }

  const dependencies: BlockDefinition[] = [];
  const seen = new Set<string>([blockName]);
  const visit = (current: BlockDefinition) => {
    for (const name of referencedBlockNames(current)) {
      const nested = byName.get(name);

      if (nested !== undefined && !seen.has(name)) {
        seen.add(name);
        dependencies.push(nested);
        visit(nested);
      }
    }
  };

  visit(definition);

  return {
    id: details.id ?? slug(blockName),
    title: details.title?.trim() || blockName,
    ...(details.description !== undefined && details.description.trim() !== "" ? { description: details.description.trim() } : {}),
    category: details.category.trim() || "Geral",
    tags: details.tags ?? [],
    definition,
    ...(dependencies.length > 0 ? { dependencies } : {})
  };
}

export function slug(textValue: string): string {
  const normalized = textValue.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return normalized === "" ? "bloco" : normalized;
}

// Biblioteca nova com um bloco acrescentado ou, se o id já existe, substituído.
export function withLibraryBlock(library: BlockLibrary, block: LibraryBlock): BlockLibrary {
  const exists = library.blocks.some((candidate) => candidate.id === block.id);
  const blocks = exists ? library.blocks.map((candidate) => (candidate.id === block.id ? block : candidate)) : [...library.blocks, block];
  return { ...library, blocks };
}

export function withoutLibraryBlock(library: BlockLibrary, blockId: string): BlockLibrary {
  return { ...library, blocks: library.blocks.filter((block) => block.id !== blockId) };
}

export function createBlockLibrary(details: Readonly<{ id: string; name: string; discipline: LibraryDiscipline; description?: string; version?: string }>): BlockLibrary {
  return {
    format: BLOCK_LIBRARY_FORMAT,
    formatVersion: BLOCK_LIBRARY_VERSION,
    id: details.id,
    name: details.name,
    ...(details.description !== undefined ? { description: details.description } : {}),
    discipline: details.discipline,
    version: details.version ?? "1.0.0",
    blocks: []
  };
}

export type ImportedLibraryResult = Readonly<{
  libraries: ReadonlyArray<BlockLibrary>;
  library: BlockLibrary;
  // true quando uma biblioteca do usuário com o mesmo id foi substituída.
  replaced: boolean;
}>;

function uniqueLibraryId(base: string, taken: ReadonlySet<string>): string {
  let suffix = 2;
  let candidate = `${base}-${suffix}`;

  while (taken.has(candidate)) {
    suffix += 1;
    candidate = `${base}-${suffix}`;
  }

  return candidate;
}

/**
 * Acrescenta uma biblioteca importada de arquivo às do usuário. `reservedIds` são os ids que não podem ser usados
 * (as bibliotecas embutidas): o importado ganha um id novo. Um id que já existe entre as do usuário é substituído
 * quando `onExisting` é "replace" (atualização do mesmo arquivo) ou vira uma cópia com id novo quando é "copy".
 */
export function addImportedLibrary(
  existing: ReadonlyArray<BlockLibrary>,
  imported: BlockLibrary,
  reservedIds: ReadonlyArray<string>,
  onExisting: "replace" | "copy" = "copy"
): ImportedLibraryResult {
  const reserved = new Set(reservedIds);
  const taken = new Set([...reserved, ...existing.map((library) => library.id)]);
  const exists = existing.some((library) => library.id === imported.id);

  if (!reserved.has(imported.id) && exists && onExisting === "replace") {
    const library = imported;
    return { libraries: existing.map((candidate) => (candidate.id === imported.id ? library : candidate)), library, replaced: true };
  }

  if (!taken.has(imported.id)) {
    return { libraries: [...existing, imported], library: imported, replaced: false };
  }

  const library: BlockLibrary = { ...imported, id: uniqueLibraryId(imported.id, taken), name: `${imported.name} (cópia)` };
  return { libraries: [...existing, library], library, replaced: false };
}

// Nome de arquivo seguro para baixar a biblioteca ("minha-biblioteca.cadlib.json").
export function blockLibraryFileName(library: BlockLibrary): string {
  return `${slug(library.name)}.cadlib.json`;
}

export type SaveBlockDetails = Readonly<{ title: string; description: string; category: string; tags: ReadonlyArray<string> }>;

/**
 * Guarda um bloco do desenho (com os aninhados) numa biblioteca: guardar de novo o mesmo bloco atualiza a entrada
 * anterior; um bloco novo ganha um id derivado do título, sem repetir os da biblioteca. O resultado é validado.
 */
export function saveBlockIntoLibrary(
  base: BlockLibrary,
  document: CadDocument,
  blockName: string,
  details: SaveBlockDetails
): { library: BlockLibrary; block: LibraryBlock } | { error: string } {
  const sameBlock = base.blocks.find((block) => block.definition.name === blockName);
  const taken = new Set(base.blocks.map((block) => block.id));
  const wanted = slug(details.title || blockName);
  let id = sameBlock?.id ?? wanted;
  let suffix = 2;

  while (sameBlock === undefined && taken.has(id)) {
    id = `${wanted}-${suffix}`;
    suffix += 1;
  }

  const block = libraryBlockFromDocument(document, blockName, { id, ...details });

  if (block === null) {
    return { error: `O bloco "${blockName}" não existe no desenho.` };
  }

  const library = withLibraryBlock(base, block);

  try {
    validateBlockLibrary(library);
  } catch (error) {
    return { error: error instanceof BlockLibraryError ? error.message : "Bloco inválido para a biblioteca." };
  }

  return { library, block };
}
