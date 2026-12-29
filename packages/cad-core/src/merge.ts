import type { BlockDefinition, CadDocument, CadEntity, CadLayer, CadLayout } from "./index";
import { mergeImageDefinitions } from "./images";
import { mergeXrefDefinitions } from "./xrefs";
import type { CadPlatform } from "./platforms";
import type { CadTraverse } from "./traverses";
import type { CadAlignment } from "./roadway";
import { stableStringify } from "./jsonStable";

/** Tipo de conflito encontrado ao mesclar duas versoes de um documento. */
export type MergeConflictKind = "modified-both" | "modified-deleted" | "added-both";

/** Um conflito em uma entidade (por id), com as versoes envolvidas. */
export type MergeConflict = Readonly<{
  // Id da entidade; num conflito de layout (`layout` presente) é o id do layout.
  entityId: string;
  kind: MergeConflictKind;
  base?: CadEntity;
  ours?: CadEntity;
  theirs?: CadEntity;
  // Conflito num layout inteiro (o layout é a unidade de merge: as entidades dele não se mesclam uma a uma).
  layout?: Readonly<{ base?: CadLayout; ours?: CadLayout; theirs?: CadLayout }>;
  // Conflito num alinhamento inteiro.
  alignment?: Readonly<{ base?: CadAlignment; ours?: CadAlignment; theirs?: CadAlignment }>;
  // Conflito numa plataforma de terraplanagem inteira.
  platform?: Readonly<{ base?: CadPlatform; ours?: CadPlatform; theirs?: CadPlatform }>;
  // Conflito numa poligonal topográfica inteira.
  traverse?: Readonly<{ base?: CadTraverse; ours?: CadTraverse; theirs?: CadTraverse }>;
}>;

/** Resultado do merge: documento mesclado (ou null quando ha conflitos). */
export type MergeResult = Readonly<{
  merged: CadDocument | null;
  conflicts: ReadonlyArray<MergeConflict>;
}>;

function byId(entities: ReadonlyArray<CadEntity>): Map<string, CadEntity> {
  const map = new Map<string, CadEntity>();
  for (const entity of entities) {
    map.set(entity.id, entity);
  }
  return map;
}

function equal(a: unknown, b: unknown): boolean {
  return stableStringify(a) === stableStringify(b);
}

// Une duas listas por chave: mantem as de `base` e acrescenta as novas de `extra`.
function unionBy<T>(base: ReadonlyArray<T>, extra: ReadonlyArray<T>, keyOf: (item: T) => string): T[] {
  const result = [...base];
  const have = new Set(base.map(keyOf));
  for (const item of extra) {
    if (!have.has(keyOf(item))) {
      result.push(item);
    }
  }
  return result;
}

/**
 * Mescla tres versoes de um documento no nivel de entidade (por id), no estilo
 * de um merge 3-vias de Git:
 * - alterada so de um lado -> fica a alteracao;
 * - alterada igual dos dois -> fica a alteracao;
 * - alterada diferente dos dois -> conflito (modified-both);
 * - alterada de um lado e removida do outro -> conflito (modified-deleted);
 * - adicionada dos dois com conteudo diferente -> conflito (added-both).
 *
 * Sem conflitos, devolve o documento mesclado: usa o `ours` (destino) como molde,
 * preserva a ordem das entidades (as de `ours` primeiro, depois as adicionadas por
 * `theirs`) e une layers e blocks para nao deixar referencias orfas. Funcao pura.
 */
export function mergeDocuments(
  base: CadDocument,
  ours: CadDocument,
  theirs: CadDocument,
): MergeResult {
  const baseMap = byId(base.entities);
  const oursMap = byId(ours.entities);
  const theirsMap = byId(theirs.entities);
  const ids = new Set<string>([...oursMap.keys(), ...theirsMap.keys(), ...baseMap.keys()]);

  const resolution = new Map<string, CadEntity>();
  const conflicts: MergeConflict[] = [];

  for (const id of ids) {
    const be = baseMap.get(id);
    const oe = oursMap.get(id);
    const te = theirsMap.get(id);

    if (oe !== undefined && te !== undefined) {
      if (be === undefined) {
        // Adicionada pelos dois lados.
        if (equal(oe, te)) {
          resolution.set(id, oe);
        } else {
          conflicts.push({ entityId: id, kind: "added-both", ours: oe, theirs: te });
        }
        continue;
      }
      const oursChanged = !equal(be, oe);
      const theirsChanged = !equal(be, te);
      if (oursChanged && theirsChanged) {
        if (equal(oe, te)) {
          resolution.set(id, oe);
        } else {
          conflicts.push({ entityId: id, kind: "modified-both", base: be, ours: oe, theirs: te });
        }
      } else if (oursChanged) {
        resolution.set(id, oe);
      } else if (theirsChanged) {
        resolution.set(id, te);
      } else {
        resolution.set(id, oe);
      }
    } else if (oe !== undefined && te === undefined) {
      // Ausente em theirs: adicao de ours, ou remocao por theirs.
      if (be === undefined) {
        resolution.set(id, oe);
      } else if (!equal(be, oe)) {
        conflicts.push({ entityId: id, kind: "modified-deleted", base: be, ours: oe });
      }
      // ours inalterada + theirs removeu -> remove (nao resolve).
    } else if (oe === undefined && te !== undefined) {
      // Ausente em ours: adicao de theirs, ou remocao por ours.
      if (be === undefined) {
        resolution.set(id, te);
      } else if (!equal(be, te)) {
        conflicts.push({ entityId: id, kind: "modified-deleted", base: be, theirs: te });
      }
      // theirs inalterada + ours removeu -> remove.
    }
    // Ausente dos dois -> removida de ambos.
  }

  const layoutMerge = mergeLayouts(base.layouts ?? [], ours.layouts ?? [], theirs.layouts ?? []);
  conflicts.push(...layoutMerge.conflicts);
  const alignmentMerge = mergeAlignments(base.alignments ?? [], ours.alignments ?? [], theirs.alignments ?? []);
  conflicts.push(...alignmentMerge.conflicts);
  const platformMerge = mergePlatforms(base.platforms ?? [], ours.platforms ?? [], theirs.platforms ?? []);
  conflicts.push(...platformMerge.conflicts);
  const traverseMerge = mergeTraverses(base.traverses ?? [], ours.traverses ?? [], theirs.traverses ?? []);
  conflicts.push(...traverseMerge.conflicts);

  if (conflicts.length > 0) {
    return { merged: null, conflicts };
  }

  // Preserva a ordem: entidades de `ours` primeiro, depois as adicionadas por `theirs`.
  const mergedEntities: CadEntity[] = [];
  const placed = new Set<string>();
  for (const entity of ours.entities) {
    const resolved = resolution.get(entity.id);
    if (resolved !== undefined && !placed.has(entity.id)) {
      mergedEntities.push(resolved);
      placed.add(entity.id);
    }
  }
  for (const entity of theirs.entities) {
    const resolved = resolution.get(entity.id);
    if (resolved !== undefined && !placed.has(entity.id)) {
      mergedEntities.push(resolved);
      placed.add(entity.id);
    }
  }

  const mergedLayers = unionBy<CadLayer>(ours.layers, theirs.layers, (layer) => layer.id);
  const withoutLayouts: CadDocument = { ...ours, layers: mergedLayers, entities: mergedEntities };
  const withLayouts: CadDocument = ours.layouts === undefined && theirs.layouts === undefined ? withoutLayouts : { ...withoutLayouts, layouts: layoutMerge.layouts };
  const { alignments: _alignments, ...withoutAlignments } = withLayouts;
  const withAlignments: CadDocument = alignmentMerge.alignments.length === 0 ? withoutAlignments : { ...withoutAlignments, alignments: alignmentMerge.alignments };
  const { platforms: _platforms, ...withoutPlatforms } = withAlignments;
  const withPlatformsMerged: CadDocument = platformMerge.items.length === 0 ? withoutPlatforms : { ...withoutPlatforms, platforms: platformMerge.items };
  const { traverses: _traverses, ...withoutTraverses } = withPlatformsMerged;
  const withTraversesMerged: CadDocument = traverseMerge.items.length === 0 ? withoutTraverses : { ...withoutTraverses, traverses: traverseMerge.items };
  const { images: _images, ...withoutImages } = withTraversesMerged;
  const mergedImages = mergeImageDefinitions(ours.images ?? [], theirs.images ?? []);
  const withImagesMerged: CadDocument = mergedImages.length === 0 ? withoutImages : { ...withoutImages, images: mergedImages };
  const { xrefs: _xrefs, ...withoutXrefs } = withImagesMerged;
  const mergedXrefs = mergeXrefDefinitions(ours.xrefs ?? [], theirs.xrefs ?? []);
  const merged: CadDocument = mergedXrefs.length === 0 ? withoutXrefs : { ...withoutXrefs, xrefs: mergedXrefs };

  if (ours.blocks !== undefined || theirs.blocks !== undefined) {
    const mergedBlocks = unionBy<BlockDefinition>(
      ours.blocks ?? [],
      theirs.blocks ?? [],
      (block) => block.name,
    );
    return { merged: { ...merged, blocks: mergedBlocks }, conflicts: [] };
  }

  return { merged, conflicts: [] };
}

/** Merge 3-vias das plataformas por id, cada uma como unidade inteira (mesma regra dos alinhamentos). */
function mergePlatforms(
  base: ReadonlyArray<CadPlatform>,
  ours: ReadonlyArray<CadPlatform>,
  theirs: ReadonlyArray<CadPlatform>
): Readonly<{ items: ReadonlyArray<CadPlatform>; conflicts: ReadonlyArray<MergeConflict> }> {
  const baseMap = new Map(base.map((item) => [item.id, item]));
  const oursMap = new Map(ours.map((item) => [item.id, item]));
  const theirsMap = new Map(theirs.map((item) => [item.id, item]));
  const items: CadPlatform[] = [];
  const conflicts: MergeConflict[] = [];

  for (const id of new Set([...oursMap.keys(), ...theirsMap.keys()])) {
    const be = baseMap.get(id);
    const oe = oursMap.get(id);
    const te = theirsMap.get(id);

    if (oe !== undefined && te !== undefined) {
      if (equal(oe, te)) items.push(oe);
      else if (be === undefined) conflicts.push({ entityId: id, kind: "added-both", platform: { ours: oe, theirs: te } });
      else if (equal(be, oe)) items.push(te);
      else if (equal(be, te)) items.push(oe);
      else conflicts.push({ entityId: id, kind: "modified-both", platform: { base: be, ours: oe, theirs: te } });
      continue;
    }

    const only = (oe ?? te)!;

    if (be === undefined) items.push(only);
    else if (!equal(be, only)) conflicts.push({ entityId: id, kind: "modified-deleted", platform: { base: be, ...(oe !== undefined ? { ours: oe } : { theirs: te! }) } });
  }

  return { items, conflicts };
}

/** Merge 3-vias das poligonais por id, cada uma como unidade inteira (mesma regra das plataformas). */
function mergeTraverses(
  base: ReadonlyArray<CadTraverse>,
  ours: ReadonlyArray<CadTraverse>,
  theirs: ReadonlyArray<CadTraverse>
): Readonly<{ items: ReadonlyArray<CadTraverse>; conflicts: ReadonlyArray<MergeConflict> }> {
  const baseMap = new Map(base.map((item) => [item.id, item]));
  const oursMap = new Map(ours.map((item) => [item.id, item]));
  const theirsMap = new Map(theirs.map((item) => [item.id, item]));
  const items: CadTraverse[] = [];
  const conflicts: MergeConflict[] = [];

  for (const id of new Set([...oursMap.keys(), ...theirsMap.keys()])) {
    const be = baseMap.get(id);
    const oe = oursMap.get(id);
    const te = theirsMap.get(id);

    if (oe !== undefined && te !== undefined) {
      if (equal(oe, te)) items.push(oe);
      else if (be === undefined) conflicts.push({ entityId: id, kind: "added-both", traverse: { ours: oe, theirs: te } });
      else if (equal(be, oe)) items.push(te);
      else if (equal(be, te)) items.push(oe);
      else conflicts.push({ entityId: id, kind: "modified-both", traverse: { base: be, ours: oe, theirs: te } });
      continue;
    }

    const only = (oe ?? te)!;

    if (be === undefined) items.push(only);
    else if (!equal(be, only)) conflicts.push({ entityId: id, kind: "modified-deleted", traverse: { base: be, ...(oe !== undefined ? { ours: oe } : { theirs: te! }) } });
  }

  return { items, conflicts };
}

/** Merge 3-vias dos alinhamentos por id, cada um como unidade (mesma regra dos layouts). */
function mergeAlignments(
  base: ReadonlyArray<CadAlignment>,
  ours: ReadonlyArray<CadAlignment>,
  theirs: ReadonlyArray<CadAlignment>
): Readonly<{ alignments: ReadonlyArray<CadAlignment>; conflicts: ReadonlyArray<MergeConflict> }> {
  const baseMap = new Map(base.map((item) => [item.id, item]));
  const oursMap = new Map(ours.map((item) => [item.id, item]));
  const theirsMap = new Map(theirs.map((item) => [item.id, item]));
  const alignments: CadAlignment[] = [];
  const conflicts: MergeConflict[] = [];

  for (const id of new Set([...oursMap.keys(), ...theirsMap.keys()])) {
    const be = baseMap.get(id);
    const oe = oursMap.get(id);
    const te = theirsMap.get(id);

    if (oe !== undefined && te !== undefined) {
      if (equal(oe, te)) alignments.push(oe);
      else if (be === undefined) conflicts.push({ entityId: id, kind: "added-both", alignment: { ours: oe, theirs: te } });
      else if (equal(be, oe)) alignments.push(te);
      else if (equal(be, te)) alignments.push(oe);
      else conflicts.push({ entityId: id, kind: "modified-both", alignment: { base: be, ours: oe, theirs: te } });
      continue;
    }

    const only = (oe ?? te)!;

    if (be === undefined) alignments.push(only);
    else if (!equal(be, only)) conflicts.push({ entityId: id, kind: "modified-deleted", alignment: { base: be, ...(oe !== undefined ? { ours: oe } : { theirs: te! }) } });
  }

  return { alignments, conflicts };
}

/**
 * Merge 3-vias dos layouts por id, com o layout inteiro como unidade: alterado de um lado só fica a alteração,
 * igual dos dois lados fica, diferente dos dois ou alterado × removido é conflito. A ordem das abas é a de `ours`
 * seguida dos layouts novos de `theirs`.
 */
function mergeLayouts(base: ReadonlyArray<CadLayout>, ours: ReadonlyArray<CadLayout>, theirs: ReadonlyArray<CadLayout>): Readonly<{ layouts: ReadonlyArray<CadLayout>; conflicts: ReadonlyArray<MergeConflict> }> {
  const baseMap = new Map(base.map((layout) => [layout.id, layout]));
  const oursMap = new Map(ours.map((layout) => [layout.id, layout]));
  const theirsMap = new Map(theirs.map((layout) => [layout.id, layout]));
  const resolution = new Map<string, CadLayout>();
  const conflicts: MergeConflict[] = [];

  for (const id of new Set([...oursMap.keys(), ...theirsMap.keys(), ...baseMap.keys()])) {
    const be = baseMap.get(id);
    const oe = oursMap.get(id);
    const te = theirsMap.get(id);

    if (oe !== undefined && te !== undefined) {
      if (be === undefined) {
        if (equal(oe, te)) resolution.set(id, oe);
        else conflicts.push({ entityId: id, kind: "added-both", layout: { ours: oe, theirs: te } });
        continue;
      }

      const oursChanged = !equal(be, oe);
      const theirsChanged = !equal(be, te);

      if (oursChanged && theirsChanged && !equal(oe, te)) {
        conflicts.push({ entityId: id, kind: "modified-both", layout: { base: be, ours: oe, theirs: te } });
      } else {
        resolution.set(id, theirsChanged && !oursChanged ? te : oe);
      }
    } else if (oe !== undefined) {
      if (be === undefined) resolution.set(id, oe);
      else if (!equal(be, oe)) conflicts.push({ entityId: id, kind: "modified-deleted", layout: { base: be, ours: oe } });
    } else if (te !== undefined) {
      if (be === undefined) resolution.set(id, te);
      else if (!equal(be, te)) conflicts.push({ entityId: id, kind: "modified-deleted", layout: { base: be, theirs: te } });
    }
  }

  const ordered: CadLayout[] = [];

  for (const layout of [...ours, ...theirs]) {
    const resolved = resolution.get(layout.id);

    if (resolved !== undefined && !ordered.some((entry) => entry.id === layout.id)) {
      ordered.push(resolved);
    }
  }

  return { layouts: ordered, conflicts };
}
