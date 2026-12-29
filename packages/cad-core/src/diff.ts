import type { CadDocument, CadEntity, CadLayout } from "./index";
import { stableStringify } from "./jsonStable";
import type { CadImageDefinition } from "./images";
import type { CadXrefDefinition } from "./xrefs";
import type { CadPlatform } from "./platforms";
import type { CadTraverse } from "./traverses";
import type { CadAlignment } from "./roadway";

/** Resultado da comparacao entre dois documentos, entidade a entidade (por id). */
export type DocumentDiff = Readonly<{
  added: ReadonlyArray<CadEntity>;
  removed: ReadonlyArray<CadEntity>;
  modified: ReadonlyArray<Readonly<{ before: CadEntity; after: CadEntity }>>;
  // Layouts (espaço de papel) comparados por id; o layout inteiro conta como uma unidade.
  layouts: Readonly<{
    added: ReadonlyArray<CadLayout>;
    removed: ReadonlyArray<CadLayout>;
    modified: ReadonlyArray<Readonly<{ before: CadLayout; after: CadLayout }>>;
  }>;
  // Alinhamentos comparados por id.
  alignments: Readonly<{ added: ReadonlyArray<CadAlignment>; removed: ReadonlyArray<CadAlignment>; modified: ReadonlyArray<Readonly<{ before: CadAlignment; after: CadAlignment }>> }>;
  platforms: Readonly<{ added: ReadonlyArray<CadPlatform>; removed: ReadonlyArray<CadPlatform>; modified: ReadonlyArray<Readonly<{ before: CadPlatform; after: CadPlatform }>> }>;
  // Poligonais topográficas (por id).
  traverses: Readonly<{ added: ReadonlyArray<CadTraverse>; removed: ReadonlyArray<CadTraverse>; modified: ReadonlyArray<Readonly<{ before: CadTraverse; after: CadTraverse }>> }>;
  // Arquivos de imagem (por id).
  images: Readonly<{ added: ReadonlyArray<CadImageDefinition>; removed: ReadonlyArray<CadImageDefinition>; modified: ReadonlyArray<Readonly<{ before: CadImageDefinition; after: CadImageDefinition }>> }>;
  // Referências externas (por id).
  xrefs: Readonly<{ added: ReadonlyArray<CadXrefDefinition>; removed: ReadonlyArray<CadXrefDefinition>; modified: ReadonlyArray<Readonly<{ before: CadXrefDefinition; after: CadXrefDefinition }>> }>;
}>;

// Indexa as entidades pelo id para comparar os dois documentos em O(n).
function entitiesById(entities: ReadonlyArray<CadEntity>): Map<string, CadEntity> {
  const map = new Map<string, CadEntity>();
  for (const entity of entities) {
    map.set(entity.id, entity);
  }
  return map;
}

/**
 * Compara dois documentos pelas entidades (por id): adicionadas (so no novo),
 * removidas (so no anterior) e modificadas (mesmo id, conteudo diferente).
 * Funcao pura: nao depende de React, Canvas, documento mutavel nem do backend.
 */
export function diffDocuments(previous: CadDocument, next: CadDocument): DocumentDiff {
  const before = entitiesById(previous.entities);
  const after = entitiesById(next.entities);

  const added: CadEntity[] = [];
  const removed: CadEntity[] = [];
  const modified: Array<{ before: CadEntity; after: CadEntity }> = [];

  for (const [id, entity] of after) {
    const old = before.get(id);
    if (old === undefined) {
      added.push(entity);
    } else if (stableStringify(old) !== stableStringify(entity)) {
      modified.push({ before: old, after: entity });
    }
  }

  for (const [id, entity] of before) {
    if (!after.has(id)) {
      removed.push(entity);
    }
  }

  return { added, removed, modified, layouts: diffById(previous.layouts ?? [], next.layouts ?? []), alignments: diffById(previous.alignments ?? [], next.alignments ?? []), platforms: diffById(previous.platforms ?? [], next.platforms ?? []), traverses: diffById(previous.traverses ?? [], next.traverses ?? []), images: diffById(previous.images ?? [], next.images ?? []), xrefs: diffById(previous.xrefs ?? [], next.xrefs ?? []) };
}

function diffById<T extends Readonly<{ id: string }>>(previous: ReadonlyArray<T>, next: ReadonlyArray<T>): Readonly<{ added: T[]; removed: T[]; modified: Array<Readonly<{ before: T; after: T }>> }> {
  const before = new Map(previous.map((layout) => [layout.id, layout]));
  const after = new Map(next.map((layout) => [layout.id, layout]));
  const added = next.filter((layout) => !before.has(layout.id));
  const removed = previous.filter((layout) => !after.has(layout.id));
  const modified = next.flatMap((layout) => {
    const old = before.get(layout.id);
    return old !== undefined && stableStringify(old) !== stableStringify(layout) ? [{ before: old, after: layout }] : [];
  });

  return { added, removed, modified };
}
