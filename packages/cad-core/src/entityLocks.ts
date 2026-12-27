import type { CadDocument, CadEntity } from "./index";
import { stableStringify } from "./jsonStable";

// Bloqueio de entidades na edição colaborativa: o servidor diz quais ids pertencem a outras pessoas e o
// kernel garante, de forma pura, que nenhum comando as altere. A verificação compara o documento antes e
// depois do comando, só nos ids bloqueados, então não depende de cada comando declarar o que toca.

export type LockedEntityIds = ReadonlySet<string> | ReadonlyMap<string, unknown>;

// Motivo devolvido pelo guarda do histórico quando um comando alteraria entidades bloqueadas por outra pessoa.
export interface CommandRejection {
  readonly message: string;
  readonly ids: ReadonlyArray<string>;
}

// Erro lançado pelo histórico quando o guarda rejeita um comando (execute, undo ou redo).
export class CommandRejectedError extends Error {
  readonly ids: ReadonlyArray<string>;

  constructor(message: string, ids: ReadonlyArray<string>) {
    super(message);
    this.name = "CommandRejectedError";
    this.ids = ids;
  }
}

function lockedCount(locked: LockedEntityIds): number {
  return locked instanceof Map ? locked.size : (locked as ReadonlySet<string>).size;
}

function lockedIdList(locked: LockedEntityIds): string[] {
  return locked instanceof Map ? [...locked.keys()] : [...(locked as ReadonlySet<string>)];
}

// Índice id → entidade de uma lista; construído uma vez por documento e só quando há bloqueios.
function indexEntities(entities: ReadonlyArray<CadEntity>, wanted: ReadonlySet<string>, into: Map<string, CadEntity>): void {
  for (const entity of entities) {
    if (wanted.has(entity.id) && !into.has(entity.id)) {
      into.set(entity.id, entity);
    }
  }
}

function lockedEntitiesOf(document: CadDocument, wanted: ReadonlySet<string>): Map<string, CadEntity> {
  const found = new Map<string, CadEntity>();
  indexEntities(document.entities, wanted, found);

  for (const layout of document.layouts ?? []) {
    indexEntities(layout.entities, wanted, found);
  }

  return found;
}

// Ids bloqueados cuja entidade mudou ou sumiu entre os dois documentos. Referência igual = intacta; se a
// referência mudou, compara o conteúdo (alguns comandos recriam objetos sem alterá-los).
export function findLockedViolations(before: CadDocument, after: CadDocument, locked: LockedEntityIds): string[] {
  if (lockedCount(locked) === 0 || (before.entities === after.entities && before.layouts === after.layouts)) {
    return [];
  }

  const wanted = new Set(lockedIdList(locked));
  const previous = lockedEntitiesOf(before, wanted);

  if (previous.size === 0) {
    return [];
  }

  const next = lockedEntitiesOf(after, wanted);
  const violations: string[] = [];

  for (const [id, entity] of previous) {
    const updated = next.get(id);

    if (updated === entity) {
      continue;
    }

    if (updated === undefined || stableStringify(updated) !== stableStringify(entity)) {
      violations.push(id);
    }
  }

  return violations;
}

// Guarda para o CommandHistory: devolve a rejeição (mensagem e ids) ou null quando o comando é permitido.
// `getLocked` é chamado a cada comando, então reflete os bloqueios mais recentes.
export function createEntityLockGuard(
  getLocked: () => LockedEntityIds,
  describe: (ids: ReadonlyArray<string>) => string = (ids) => `${ids.length} entidade(s) bloqueada(s) por outra pessoa`
): (before: CadDocument, after: CadDocument) => CommandRejection | null {
  return (before, after) => {
    const ids = findLockedViolations(before, after, getLocked());
    return ids.length === 0 ? null : { message: describe(ids), ids };
  };
}
