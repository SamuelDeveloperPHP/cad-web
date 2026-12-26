import type { BlockDefinition, CadEntity } from "@cad-web/cad-core";
import { sameDefinition } from "./equality";
import { resolveDependencies } from "./library";
import type { LibraryBlock } from "./types";

/**
 * Plano para trazer um bloco da biblioteca ao desenho. Definições idênticas às do desenho são reaproveitadas; um
 * nome igual com conteúdo diferente é um conflito, resolvido por `onConflict`:
 *   "rename" (padrão) — a definição da biblioteca entra com um nome novo (NOME_2...), sem tocar nas inserções existentes;
 *   "reuse" — mantém a definição que já está no desenho (o usuário a considera a certa).
 * Os nomes são comparados sem diferenciar maiúsculas, como no AutoCAD.
 */
export type ImportConflictStrategy = "rename" | "reuse";

export type LibraryImportPlan = Readonly<{
  // Nome do bloco no desenho depois da importação (pode ser diferente do da biblioteca).
  blockName: string;
  // Definições a acrescentar (as aninhadas antes), já com as referências corrigidas.
  add: ReadonlyArray<BlockDefinition>;
  renamed: ReadonlyArray<Readonly<{ from: string; to: string }>>;
  // Nomes que o desenho já tinha com o mesmo conteúdo ou que foram mantidos por "reuse".
  reused: ReadonlyArray<string>;
  // Há ao menos um nome do desenho com conteúdo diferente do da biblioteca.
  conflict: boolean;
}>;

function uniqueName(base: string, taken: ReadonlySet<string>): string {
  let suffix = 2;
  let candidate = `${base}_${suffix}`;

  while (taken.has(candidate.toLowerCase())) {
    suffix += 1;
    candidate = `${base}_${suffix}`;
  }

  return candidate;
}

function remapReferences(entities: ReadonlyArray<CadEntity>, names: ReadonlyMap<string, string>): ReadonlyArray<CadEntity> {
  return entities.map((entity) => {
    if (entity.type !== "block") {
      return entity;
    }

    const target = names.get(entity.blockName);
    return target === undefined || target === entity.blockName ? entity : { ...entity, blockName: target };
  });
}

export function planLibraryImport(
  documentBlocks: ReadonlyArray<BlockDefinition> | undefined,
  block: LibraryBlock,
  onConflict: ImportConflictStrategy = "rename"
): LibraryImportPlan {
  const existing = new Map((documentBlocks ?? []).map((definition) => [definition.name.toLowerCase(), definition]));
  const taken = new Set(existing.keys());
  // Nome da biblioteca → nome no desenho (só as dependências aninhadas e o próprio bloco).
  const mapping = new Map<string, string>();
  const add: BlockDefinition[] = [];
  const renamed: Array<{ from: string; to: string }> = [];
  const reused: string[] = [];
  let conflict = false;

  // Mais profundas primeiro: quando uma definição é processada, as que ela usa já têm o nome final.
  for (const definition of [...resolveDependencies(block), block.definition]) {
    const adjusted: BlockDefinition = { ...definition, entities: remapReferences(definition.entities, mapping) };
    const found = existing.get(definition.name.toLowerCase());

    if (found === undefined) {
      mapping.set(definition.name, definition.name);
      taken.add(definition.name.toLowerCase());
      add.push(adjusted);
    } else if (sameDefinition(found, adjusted)) {
      mapping.set(definition.name, found.name);
      reused.push(found.name);
    } else {
      conflict = true;

      if (onConflict === "reuse") {
        mapping.set(definition.name, found.name);
        reused.push(found.name);
      } else {
        const name = uniqueName(definition.name, taken);
        taken.add(name.toLowerCase());
        mapping.set(definition.name, name);
        renamed.push({ from: definition.name, to: name });
        add.push({ ...adjusted, name });
      }
    }
  }

  return { blockName: mapping.get(block.definition.name) ?? block.definition.name, add, renamed, reused, conflict };
}

/** Há conflito de nome (mesmo nome, conteúdo diferente) ao trazer o bloco para o desenho? */
export function libraryImportConflicts(documentBlocks: ReadonlyArray<BlockDefinition> | undefined, block: LibraryBlock): boolean {
  return planLibraryImport(documentBlocks, block, "rename").conflict;
}
