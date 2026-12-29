import type { CadDocument } from "./index";

// Delta de documento: a diferença entre dois estados do desenho em termos de itens de coleção (entidades,
// camadas, estilos de cota, blocos, layouts,
// alinhamentos) e de campos simples. É a base da sincronização ao vivo:
// cada comando vira um delta pequeno que viaja pela rede e é aplicado, na mesma ordem, por todos os
// participantes. Tudo aqui é puro (sem React, rede ou estado) e opera sobre estruturas JSON.
//
// Semântica de aplicação de uma coleção (idêntica no servidor, que a reimplementa sobre JSON puro):
//   1. `remove`  — tira os itens com essas chaves (as que não existem são ignoradas);
//   2. `update`  — troca o item de mesma chave no lugar (se a chave não existe mais, a remoção vence e o item é ignorado);
//   3. `nested`  — aplica sub-deltas a campos-lista de itens existentes (ex.: as entidades de um layout);
//   4. `insert`  — coloca itens novos em "corridas": o item que aparece em `after` abre uma corrida logo depois
//      da âncora (ou no início, se null); os seguintes sem `after` continuam a corrida atual; antes de qualquer
//      corrida, ou quando a âncora não existe, vão para o fim da lista.

export type DeltaItem = Readonly<Record<string, unknown>>;

export interface CollectionDelta {
  // Campo que identifica o item: `id` para quase tudo, `name` para as definições de bloco.
  readonly key: "id" | "name";
  readonly remove?: ReadonlyArray<string>;
  readonly update?: ReadonlyArray<DeltaItem>;
  readonly insert?: ReadonlyArray<DeltaItem>;
  readonly after?: Readonly<Record<string, string | null>>;
  // Campos do item antigo mantidos quando o `update` não os traz (ex.: `entities` do layout, tratado em `nested`).
  readonly preserve?: ReadonlyArray<string>;
  // chave do item → campo-lista → sub-delta.
  readonly nested?: Readonly<Record<string, Readonly<Record<string, CollectionDelta>>>>;
}

export interface DocumentDelta {
  readonly collections?: Readonly<Record<string, CollectionDelta>>;
  readonly fields?: Readonly<Record<string, unknown>>;
  readonly removeFields?: ReadonlyArray<string>;
}

export interface DeltaOptions {
  // Campos simples que não entram no delta (preferências da sessão, como a camada ativa).
  readonly excludeFields?: ReadonlyArray<string>;
}

// Coleções do documento e o campo-chave de cada uma. Os layouts levam as entidades em sub-delta.
const COLLECTIONS: ReadonlyArray<readonly [name: string, key: "id" | "name"]> = [
  ["entities", "id"],
  ["layers", "id"],
  ["dimensionStyles", "id"],
  ["blocks", "name"],
  ["layouts", "id"],
  // O alinhamento inteiro é uma unidade (traçado, greide e seção-tipo).
  ["alignments", "id"],
  // A plataforma inteira (contorno, cota e taludes) é uma unidade.
  ["platforms", "id"],
  // A poligonal inteira (medidas, ajuste e dados do memorial) é uma unidade.
  ["traverses", "id"],
  // Cada arquivo de imagem (nome, hash do conteúdo) é uma unidade; os pixels não viajam, só a referência.
  ["images", "id"],
  // Cada referência externa (origem, tipo, camadas alteradas) é uma unidade; a geometria vem da origem, não do delta.
  ["xrefs", "id"]
];
const COLLECTION_NAMES = new Set(COLLECTIONS.map(([name]) => name));

/** Campos do documento que são preferência de cada pessoa e não viajam na sincronização. */
export const SESSION_DOCUMENT_FIELDS: ReadonlyArray<string> = ["activeLayerId", "activeDimensionStyleId", "displayUnit"];

type ItemList = ReadonlyArray<DeltaItem>;

// ---------------------------------------------------------------------------------------------------
// Igualdade estrutural de JSON (ignora propriedades `undefined`, como o JSON faria)

export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }

  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return typeof a === "number" && typeof b === "number" && Number.isNaN(a) && Number.isNaN(b);
  }

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }

    for (let index = 0; index < a.length; index += 1) {
      if (!jsonEqual(a[index], b[index])) {
        return false;
      }
    }

    return true;
  }

  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  let leftCount = 0;

  for (const name of Object.keys(left)) {
    if (left[name] === undefined) {
      continue;
    }

    leftCount += 1;

    if (!jsonEqual(left[name], right[name])) {
      return false;
    }
  }

  let rightCount = 0;

  for (const name of Object.keys(right)) {
    if (right[name] !== undefined) {
      rightCount += 1;
    }
  }

  return leftCount === rightCount;
}

// ---------------------------------------------------------------------------------------------------
// Aplicação

function keyOf(item: DeltaItem, key: "id" | "name"): string {
  return String(item[key]);
}

function withPreserved(updated: DeltaItem, existing: DeltaItem, preserve: ReadonlyArray<string> | undefined): DeltaItem {
  if (preserve === undefined || preserve.length === 0) {
    return updated;
  }

  let merged: Record<string, unknown> | null = null;

  for (const field of preserve) {
    if (!(field in updated) && field in existing) {
      merged ??= { ...updated };
      merged[field] = existing[field];
    }
  }

  return merged ?? updated;
}

/** Aplica o delta de uma coleção; devolve a mesma lista (referência) quando nada muda. */
export function applyCollectionDelta<T extends DeltaItem>(items: ReadonlyArray<T> | undefined, delta: CollectionDelta): ReadonlyArray<T> {
  const source: ReadonlyArray<T> = items ?? [];
  const key = delta.key;
  let base: ReadonlyArray<T> = source;

  if (delta.remove !== undefined && delta.remove.length > 0) {
    const removed = new Set(delta.remove);
    const kept = source.filter((item) => !removed.has(keyOf(item, key)));
    base = kept.length === source.length ? source : kept;
  }

  const update = delta.update ?? [];
  const insert = delta.insert ?? [];
  const nestedEntries = delta.nested === undefined ? [] : Object.entries(delta.nested);
  let out: T[] | null = null;
  const view = (): ReadonlyArray<T> => out ?? base;
  const mutable = (): T[] => (out ??= base.slice());

  let index: Map<string, number> | null = null;

  if (update.length > 0 || insert.length > 0 || nestedEntries.length > 0) {
    index = new Map<string, number>();
    base.forEach((item, position) => index!.set(keyOf(item, key), position));
  }

  for (const item of update) {
    const position = index!.get(keyOf(item, key));

    if (position !== undefined) {
      mutable()[position] = withPreserved(item, view()[position]!, delta.preserve) as T;
    }
  }

  for (const [itemKey, fields] of nestedEntries) {
    const position = index!.get(itemKey);

    if (position === undefined) {
      continue;
    }

    const existing = view()[position]!;
    const next: Record<string, unknown> = { ...existing };

    for (const [field, sub] of Object.entries(fields)) {
      const current = existing[field];
      next[field] = applyCollectionDelta(Array.isArray(current) ? (current as ItemList) : [], sub);
    }

    mutable()[position] = next as T;
  }

  if (insert.length > 0) {
    const afterByKey = delta.after === undefined ? null : new Map<string, string | null>(Object.entries(delta.after));
    const tail: T[] = [];
    const firstRun: T[] = [];
    const runs = new Map<string, T[]>();
    const placed = new Set<string>();
    let current: T[] = tail;

    for (const item of insert) {
      const itemKey = keyOf(item, key);
      const existingPosition = index!.get(itemKey);

      // Chave que já existe: comporta-se como atualização no lugar, sem duplicar o item.
      if (existingPosition !== undefined) {
        mutable()[existingPosition] = withPreserved(item, view()[existingPosition]!, delta.preserve) as T;
        continue;
      }

      if (placed.has(itemKey)) {
        continue;
      }

      if (afterByKey?.has(itemKey)) {
        const anchor = afterByKey.get(itemKey) ?? null;

        if (anchor === null) {
          current = firstRun;
        } else {
          let run = runs.get(anchor);

          if (run === undefined) {
            run = [];
            runs.set(anchor, run);
          }

          current = run;
        }
      }

      current.push(item as T);
      placed.add(itemKey);
    }

    if (firstRun.length === 0 && runs.size === 0) {
      return tail.length === 0 ? view() : view().concat(tail);
    }

    const result: T[] = [...firstRun];
    const consumed = new Set<string>();

    for (const item of view()) {
      result.push(item);
      const itemKey = keyOf(item, key);
      const run = runs.get(itemKey);

      if (run !== undefined) {
        for (const placedItem of run) {
          result.push(placedItem);
        }

        consumed.add(itemKey);
      }
    }

    for (const placedItem of tail) {
      result.push(placedItem);
    }

    // Corridas de âncoras que não existem mais vão para o fim, na ordem em que apareceram.
    for (const [anchor, run] of runs) {
      if (!consumed.has(anchor)) {
        for (const placedItem of run) {
          result.push(placedItem);
        }
      }
    }

    return result;
  }

  return view();
}

/** Aplica um delta de documento; devolve o mesmo documento quando o delta está vazio. */
export function applyDocumentDelta(document: CadDocument, delta: DocumentDelta): CadDocument {
  let result: Record<string, unknown> | null = null;
  const draft = (): Record<string, unknown> => (result ??= { ...(document as unknown as Record<string, unknown>) });

  for (const [name, collection] of Object.entries(delta.collections ?? {})) {
    const current = (document as unknown as Record<string, unknown>)[name];
    const next = applyCollectionDelta(Array.isArray(current) ? (current as ItemList) : undefined, collection);

    if (next !== current) {
      draft()[name] = next;
    }
  }

  for (const [name, value] of Object.entries(delta.fields ?? {})) {
    if (!jsonEqual((document as unknown as Record<string, unknown>)[name], value)) {
      draft()[name] = value;
    }
  }

  for (const name of delta.removeFields ?? []) {
    if (name in (document as unknown as object)) {
      delete draft()[name];
    }
  }

  return (result ?? document) as unknown as CadDocument;
}

// ---------------------------------------------------------------------------------------------------
// Diferença

// Posições (em `sequence`) que formam a maior subsequência crescente.
function longestIncreasingPositions(sequence: ReadonlyArray<number>): Set<number> {
  const tails: number[] = [];
  const tailPosition: number[] = [];
  const previous: number[] = new Array<number>(sequence.length).fill(-1);

  for (let position = 0; position < sequence.length; position += 1) {
    const value = sequence[position]!;
    let low = 0;
    let high = tails.length;

    while (low < high) {
      const middle = (low + high) >> 1;

      if (tails[middle]! < value) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }

    tails[low] = value;
    tailPosition[low] = position;
    previous[position] = low > 0 ? tailPosition[low - 1]! : -1;
  }

  const result = new Set<number>();
  let cursor = tailPosition.length > 0 ? tailPosition[tailPosition.length - 1]! : -1;

  while (cursor >= 0) {
    result.add(cursor);
    cursor = previous[cursor]!;
  }

  return result;
}

interface DiffHooks {
  readonly equal?: (previous: DeltaItem, next: DeltaItem) => boolean;
  // Carga de um item que continua no lugar mas mudou (o layout não leva as entidades: elas vão em `nested`).
  readonly updatePayload?: (item: DeltaItem) => DeltaItem;
  readonly preserve?: ReadonlyArray<string>;
  readonly nested?: (previous: DeltaItem, next: DeltaItem) => Readonly<Record<string, CollectionDelta>> | null;
}

function buildCollectionDelta(parts: {
  key: "id" | "name";
  remove: string[];
  update: DeltaItem[];
  insert: DeltaItem[];
  after: Record<string, string | null>;
  nested: Record<string, Record<string, CollectionDelta>>;
  preserve: ReadonlyArray<string> | undefined;
}): CollectionDelta | null {
  const hasAfter = Object.keys(parts.after).length > 0;
  const hasNested = Object.keys(parts.nested).length > 0;

  if (parts.remove.length === 0 && parts.update.length === 0 && parts.insert.length === 0 && !hasNested) {
    return null;
  }

  return {
    key: parts.key,
    ...(parts.remove.length > 0 ? { remove: parts.remove } : {}),
    ...(parts.update.length > 0 ? { update: parts.update } : {}),
    ...(parts.insert.length > 0 ? { insert: parts.insert } : {}),
    ...(hasAfter ? { after: parts.after } : {}),
    ...(parts.preserve !== undefined && (parts.update.length > 0 || hasNested) ? { preserve: parts.preserve } : {}),
    ...(hasNested ? { nested: parts.nested } : {})
  };
}

/** Delta que leva `previous` a `next` numa coleção; null quando são equivalentes. */
export function diffCollection(
  previous: ItemList | undefined,
  next: ItemList | undefined,
  key: "id" | "name",
  hooks: DiffHooks = {}
): CollectionDelta | null {
  if (previous === next) {
    return null;
  }

  const before = previous ?? [];
  const after = next ?? [];
  const equal = hooks.equal ?? jsonEqual;
  const updatePayload = hooks.updatePayload ?? ((item: DeltaItem) => item);
  const update: DeltaItem[] = [];
  const nested: Record<string, Record<string, CollectionDelta>> = {};

  const noteNested = (before_: DeltaItem, after_: DeltaItem): void => {
    const sub = hooks.nested?.(before_, after_) ?? null;

    if (sub !== null && Object.keys(sub).length > 0) {
      nested[keyOf(after_, key)] = { ...sub };
    }
  };

  let aligned = before.length === after.length;

  for (let position = 0; aligned && position < after.length; position += 1) {
    aligned = keyOf(before[position]!, key) === keyOf(after[position]!, key);
  }

  // Caminho rápido: mesma sequência de chaves (a maioria dos comandos só troca entidades no lugar).
  if (aligned) {
    for (let position = 0; position < after.length; position += 1) {
      const old = before[position]!;
      const item = after[position]!;

      if (old === item) {
        continue;
      }

      if (!equal(old, item)) {
        update.push(updatePayload(item));
      }

      noteNested(old, item);
    }

    return buildCollectionDelta({ key, remove: [], update, insert: [], after: {}, nested, preserve: hooks.preserve });
  }

  // Caminho rápido: só houve acréscimos no fim (criar entidades) e os itens de antes são os mesmos objetos.
  if (after.length > before.length) {
    let appendOnly = true;

    for (let position = 0; appendOnly && position < before.length; position += 1) {
      appendOnly = before[position] === after[position];
    }

    if (appendOnly) {
      return buildCollectionDelta({ key, remove: [], update: [], insert: after.slice(before.length), after: {}, nested: {}, preserve: hooks.preserve });
    }
  }

  const previousIndex = new Map<string, number>();
  before.forEach((item, position) => previousIndex.set(keyOf(item, key), position));
  const nextKeys = new Set<string>();
  after.forEach((item) => nextKeys.add(keyOf(item, key)));

  const remove: string[] = [];

  for (const item of before) {
    const itemKey = keyOf(item, key);

    if (!nextKeys.has(itemKey)) {
      remove.push(itemKey);
    }
  }

  // Itens comuns que mudaram de posição relativa saem (remove) e voltam como inserção.
  const commonPositions: number[] = [];
  const sequence: number[] = [];

  after.forEach((item, position) => {
    const old = previousIndex.get(keyOf(item, key));

    if (old !== undefined) {
      commonPositions.push(position);
      sequence.push(old);
    }
  });

  const stable = new Set<number>();
  let increasing = true;

  for (let index = 1; index < sequence.length; index += 1) {
    if (sequence[index]! < sequence[index - 1]!) {
      increasing = false;
      break;
    }
  }

  if (increasing) {
    commonPositions.forEach((position) => stable.add(position));
  } else {
    longestIncreasingPositions(sequence).forEach((sequenceIndex) => stable.add(commonPositions[sequenceIndex]!));
  }

  const placed: boolean[] = new Array<boolean>(after.length).fill(false);

  after.forEach((item, position) => {
    const itemKey = keyOf(item, key);
    const old = previousIndex.get(itemKey);

    if (old === undefined) {
      placed[position] = true;
      return;
    }

    if (!stable.has(position)) {
      placed[position] = true;
      remove.push(itemKey);
      return;
    }

    const oldItem = before[old]!;

    if (oldItem !== item && !equal(oldItem, item)) {
      update.push(updatePayload(item));
    }

    if (oldItem !== item) {
      noteNested(oldItem, item);
    }
  });

  // A corrida final (sufixo de itens colocados) vai para o fim da lista, sem âncora; as demais ficam
  // logo depois do item estável que as antecede.
  let suffixStart = after.length;

  while (suffixStart > 0 && placed[suffixStart - 1]) {
    suffixStart -= 1;
  }

  const insert: DeltaItem[] = [];
  const anchors: Record<string, string | null> = {};

  for (let position = suffixStart; position < after.length; position += 1) {
    insert.push(after[position]!);
  }

  for (let position = 0; position < suffixStart; position += 1) {
    if (!placed[position]) {
      continue;
    }

    const item = after[position]!;
    insert.push(item);

    if (position === 0 || !placed[position - 1]) {
      anchors[keyOf(item, key)] = position === 0 ? null : keyOf(after[position - 1]!, key);
    }
  }

  return buildCollectionDelta({ key, remove, update, insert, after: anchors, nested, preserve: hooks.preserve });
}

const LAYOUT_ENTITIES = "entities";

function withoutEntities(layout: DeltaItem): DeltaItem {
  const { [LAYOUT_ENTITIES]: _entities, ...rest } = layout;
  return rest;
}

const layoutHooks: DiffHooks = {
  equal: (a, b) => jsonEqual(withoutEntities(a), withoutEntities(b)),
  updatePayload: withoutEntities,
  preserve: [LAYOUT_ENTITIES],
  nested: (before, after) => {
    const sub = diffCollection(before[LAYOUT_ENTITIES] as ItemList | undefined, after[LAYOUT_ENTITIES] as ItemList | undefined, "id");
    return sub === null ? null : { [LAYOUT_ENTITIES]: sub };
  }
};

/**
 * Delta que leva `previous` a `next`. `applyDocumentDelta(previous, diffDocumentDelta(previous, next))`
 * reproduz `next` (inclusive a ordem das entidades), exceto nos campos de `excludeFields`.
 */
export function diffDocumentDelta(previous: CadDocument, next: CadDocument, options: DeltaOptions = {}): DocumentDelta {
  const before = previous as unknown as Record<string, unknown>;
  const after = next as unknown as Record<string, unknown>;
  const collections: Record<string, CollectionDelta> = {};

  for (const [name, key] of COLLECTIONS) {
    const delta = diffCollection(
      before[name] as ItemList | undefined,
      after[name] as ItemList | undefined,
      key,
      name === "layouts" ? layoutHooks : {}
    );

    if (delta !== null) {
      collections[name] = delta;
    }
  }

  const excluded = new Set(options.excludeFields ?? []);
  const fields: Record<string, unknown> = {};
  const removeFields: string[] = [];

  for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (COLLECTION_NAMES.has(name) || excluded.has(name)) {
      continue;
    }

    const oldValue = before[name];
    const newValue = after[name];

    if (newValue === undefined) {
      if (oldValue !== undefined) {
        removeFields.push(name);
      }
    } else if (!jsonEqual(oldValue, newValue)) {
      fields[name] = newValue;
    }
  }

  return {
    ...(Object.keys(collections).length > 0 ? { collections } : {}),
    ...(Object.keys(fields).length > 0 ? { fields } : {}),
    ...(removeFields.length > 0 ? { removeFields } : {})
  };
}

export function isEmptyDocumentDelta(delta: DocumentDelta): boolean {
  return (
    Object.keys(delta.collections ?? {}).length === 0 &&
    Object.keys(delta.fields ?? {}).length === 0 &&
    (delta.removeFields ?? []).length === 0
  );
}

// ---------------------------------------------------------------------------------------------------
// Entidades tocadas (para bloqueios)

function collectionKeys(delta: CollectionDelta): string[] {
  return [
    ...(delta.remove ?? []),
    ...(delta.update ?? []).map((item) => keyOf(item, delta.key)),
    ...(delta.insert ?? []).map((item) => keyOf(item, delta.key))
  ];
}

/** Ids das entidades (do modelo e dos layouts) que o delta cria, altera ou remove. */
export function deltaTouchedEntityIds(delta: DocumentDelta): Set<string> {
  const ids = new Set<string>();
  const entities = delta.collections?.entities;

  if (entities !== undefined) {
    collectionKeys(entities).forEach((id) => ids.add(id));
  }

  for (const fields of Object.values(delta.collections?.layouts?.nested ?? {})) {
    const sub = fields[LAYOUT_ENTITIES];

    if (sub !== undefined) {
      collectionKeys(sub).forEach((id) => ids.add(id));
    }
  }

  return ids;
}

// ---------------------------------------------------------------------------------------------------
// Pegada (footprint): o que um comando tocou, para desfazer/refazer sem atropelar o trabalho dos outros

export interface DeltaFootprint {
  readonly collections: ReadonlyMap<string, ReadonlySet<string>>;
  // coleção → item → campo → chaves
  readonly nested: ReadonlyMap<string, ReadonlyMap<string, ReadonlyMap<string, ReadonlySet<string>>>>;
  readonly fields: ReadonlySet<string>;
}

export function footprintOfDelta(delta: DocumentDelta): DeltaFootprint {
  const collections = new Map<string, Set<string>>();
  const nested = new Map<string, Map<string, Map<string, Set<string>>>>();
  const fields = new Set<string>([...Object.keys(delta.fields ?? {}), ...(delta.removeFields ?? [])]);

  for (const [name, collection] of Object.entries(delta.collections ?? {})) {
    collections.set(name, new Set(collectionKeys(collection)));

    for (const [itemKey, subFields] of Object.entries(collection.nested ?? {})) {
      const byItem = nested.get(name) ?? new Map<string, Map<string, Set<string>>>();
      const byField = byItem.get(itemKey) ?? new Map<string, Set<string>>();

      for (const [field, sub] of Object.entries(subFields)) {
        byField.set(field, new Set([...(byField.get(field) ?? []), ...collectionKeys(sub)]));
      }

      byItem.set(itemKey, byField);
      nested.set(name, byItem);
    }
  }

  return { collections, nested, fields };
}

export function mergeFootprints(a: DeltaFootprint, b: DeltaFootprint): DeltaFootprint {
  const collections = new Map<string, Set<string>>();

  for (const source of [a.collections, b.collections]) {
    for (const [name, keys] of source) {
      const merged = collections.get(name) ?? new Set<string>();
      keys.forEach((key) => merged.add(key));
      collections.set(name, merged);
    }
  }

  const nested = new Map<string, Map<string, Map<string, Set<string>>>>();

  for (const source of [a.nested, b.nested]) {
    for (const [name, items] of source) {
      const byItem = nested.get(name) ?? new Map<string, Map<string, Set<string>>>();

      for (const [itemKey, fields] of items) {
        const byField = byItem.get(itemKey) ?? new Map<string, Set<string>>();

        for (const [field, keys] of fields) {
          const merged = byField.get(field) ?? new Set<string>();
          keys.forEach((key) => merged.add(key));
          byField.set(field, merged);
        }

        byItem.set(itemKey, byField);
      }

      nested.set(name, byItem);
    }
  }

  return { collections, nested, fields: new Set([...a.fields, ...b.fields]) };
}

function restrictCollection(
  delta: CollectionDelta,
  allowed: ReadonlySet<string> | undefined,
  nestedAllowed: ReadonlyMap<string, ReadonlyMap<string, ReadonlySet<string>>> | undefined
): CollectionDelta | null {
  const has = (itemKey: string): boolean => allowed?.has(itemKey) === true;
  const remove = (delta.remove ?? []).filter(has);
  const update = (delta.update ?? []).filter((item) => has(keyOf(item, delta.key)));
  const insert = (delta.insert ?? []).filter((item) => has(keyOf(item, delta.key)));
  const after: Record<string, string | null> = {};

  for (const [itemKey, anchor] of Object.entries(delta.after ?? {})) {
    if (has(itemKey)) {
      after[itemKey] = anchor;
    }
  }

  const nested: Record<string, Record<string, CollectionDelta>> = {};

  for (const [itemKey, fields] of Object.entries(delta.nested ?? {})) {
    const itemAllowed = nestedAllowed?.get(itemKey);
    const wholeItem = has(itemKey);

    if (!wholeItem && itemAllowed === undefined) {
      continue;
    }

    for (const [field, sub] of Object.entries(fields)) {
      const restricted = wholeItem ? sub : restrictCollection(sub, itemAllowed?.get(field), undefined);

      if (restricted !== null) {
        (nested[itemKey] ??= {})[field] = restricted;
      }
    }
  }

  return buildCollectionDelta({ key: delta.key, remove, update, insert, after, nested, preserve: delta.preserve });
}

/** Mantém do delta só o que cai dentro da pegada informada. */
export function restrictDeltaToFootprint(delta: DocumentDelta, footprint: DeltaFootprint): DocumentDelta {
  const collections: Record<string, CollectionDelta> = {};

  for (const [name, collection] of Object.entries(delta.collections ?? {})) {
    const restricted = restrictCollection(collection, footprint.collections.get(name), footprint.nested.get(name));

    if (restricted !== null) {
      collections[name] = restricted;
    }
  }

  const fields: Record<string, unknown> = {};

  for (const [name, value] of Object.entries(delta.fields ?? {})) {
    if (footprint.fields.has(name)) {
      fields[name] = value;
    }
  }

  const removeFields = (delta.removeFields ?? []).filter((name) => footprint.fields.has(name));

  return {
    ...(Object.keys(collections).length > 0 ? { collections } : {}),
    ...(Object.keys(fields).length > 0 ? { fields } : {}),
    ...(removeFields.length > 0 ? { removeFields } : {})
  };
}

// ---------------------------------------------------------------------------------------------------
// Divisão em pedaços (limite de tamanho por mensagem)

function sizeOf(value: unknown): number {
  return JSON.stringify(value).length + 1;
}

/**
 * Divide um delta em vários que, aplicados em sequência, dão o mesmo resultado que o original e cabem
 * (aproximadamente) em `maxBytes`. Um único item maior que o limite vai sozinho num pedaço.
 */
export function splitDocumentDelta(delta: DocumentDelta, maxBytes: number): DocumentDelta[] {
  type Piece = { size: number; collections?: Record<string, CollectionDelta>; fields?: Record<string, unknown>; removeFields?: string[] };
  const pieces: Piece[] = [];

  for (const [name, collection] of Object.entries(delta.collections ?? {})) {
    const head = { key: collection.key, ...(collection.preserve !== undefined ? { preserve: collection.preserve } : {}) };
    const push = (part: Omit<CollectionDelta, "key">, size: number): void => {
      pieces.push({ size, collections: { [name]: { ...head, ...part } } });
    };

    for (const slice of sliceBySize(collection.remove ?? [], maxBytes)) {
      push({ remove: slice.items }, slice.size);
    }

    for (const slice of sliceBySize(collection.update ?? [], maxBytes)) {
      push({ update: slice.items }, slice.size);
    }

    if (collection.nested !== undefined) {
      push({ nested: collection.nested }, sizeOf(collection.nested));
    }

    let previousKey: string | null = null;

    for (const slice of sliceBySize(collection.insert ?? [], maxBytes)) {
      const after: Record<string, string | null> = {};

      for (const item of slice.items) {
        const itemKey = keyOf(item, collection.key);

        if (collection.after !== undefined && Object.prototype.hasOwnProperty.call(collection.after, itemKey)) {
          after[itemKey] = collection.after[itemKey] ?? null;
        }
      }

      const firstKey = keyOf(slice.items[0]!, collection.key);

      // O primeiro item de um pedaço que continua uma corrida precisa de âncora explícita.
      if (previousKey !== null && !Object.prototype.hasOwnProperty.call(after, firstKey)) {
        after[firstKey] = previousKey;
      }

      previousKey = keyOf(slice.items[slice.items.length - 1]!, collection.key);
      push({ insert: slice.items, ...(Object.keys(after).length > 0 ? { after } : {}) }, slice.size + sizeOf(after));
    }
  }

  if (delta.fields !== undefined || delta.removeFields !== undefined) {
    pieces.push({
      size: sizeOf(delta.fields ?? {}) + sizeOf(delta.removeFields ?? []),
      ...(delta.fields !== undefined ? { fields: { ...delta.fields } } : {}),
      ...(delta.removeFields !== undefined ? { removeFields: [...delta.removeFields] } : {})
    });
  }

  const chunks: DocumentDelta[] = [];
  let current: { size: number; collections: Record<string, CollectionDelta[]>; fields: Record<string, unknown>; removeFields: string[] } | null = null;

  const flush = (): void => {
    if (current === null) {
      return;
    }

    const collections: Record<string, CollectionDelta> = {};

    for (const [name, parts] of Object.entries(current.collections)) {
      collections[name] = mergeCollectionParts(parts);
    }

    chunks.push({
      ...(Object.keys(collections).length > 0 ? { collections } : {}),
      ...(Object.keys(current.fields).length > 0 ? { fields: current.fields } : {}),
      ...(current.removeFields.length > 0 ? { removeFields: current.removeFields } : {})
    });
    current = null;
  };

  for (const piece of pieces) {
    if (current !== null && current.size + piece.size > maxBytes) {
      flush();
    }

    current ??= { size: 0, collections: {}, fields: {}, removeFields: [] };
    current.size += piece.size;

    for (const [name, part] of Object.entries(piece.collections ?? {})) {
      (current.collections[name] ??= []).push(part);
    }

    Object.assign(current.fields, piece.fields ?? {});
    current.removeFields.push(...(piece.removeFields ?? []));
  }

  flush();

  return chunks;
}

// Junta partes da mesma coleção dentro de um pedaço, preservando a ordem remove → update → nested → insert.
function mergeCollectionParts(parts: ReadonlyArray<CollectionDelta>): CollectionDelta {
  if (parts.length === 1) {
    return parts[0]!;
  }

  const remove: string[] = [];
  const update: DeltaItem[] = [];
  const insert: DeltaItem[] = [];
  const after: Record<string, string | null> = {};
  const nested: Record<string, Record<string, CollectionDelta>> = {};

  for (const part of parts) {
    remove.push(...(part.remove ?? []));
    update.push(...(part.update ?? []));
    insert.push(...(part.insert ?? []));
    Object.assign(after, part.after ?? {});
    Object.assign(nested, part.nested ?? {});
  }

  return buildCollectionDelta({ key: parts[0]!.key, remove, update, insert, after, nested, preserve: parts[0]!.preserve }) ?? { key: parts[0]!.key };
}

function sliceBySize<T>(items: ReadonlyArray<T>, maxBytes: number): Array<{ items: T[]; size: number }> {
  const slices: Array<{ items: T[]; size: number }> = [];
  let current: { items: T[]; size: number } | null = null;

  for (const item of items) {
    const size = sizeOf(item);

    if (current !== null && current.size + size > maxBytes) {
      slices.push(current);
      current = null;
    }

    current ??= { items: [], size: 0 };
    current.items.push(item);
    current.size += size;
  }

  if (current !== null) {
    slices.push(current);
  }

  return slices;
}
