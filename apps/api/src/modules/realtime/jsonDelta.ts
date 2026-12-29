import { z } from 'zod';

/**
 * Delta de documento aplicado sobre JSON puro. O servidor trata o desenho como
 * JSON opaco: nao conhece entidades nem importa o kernel, so sabe aplicar o
 * formato de delta (colecoes de itens com chave, campos simples) que os
 * clientes trocam. A semantica espelha a do `applyCollectionDelta` do kernel:
 *   1. remove  2. update (no lugar; chave ausente = ignora)  3. nested  4. insert (corridas).
 * As duas implementacoes sao conferidas com os mesmos vetores de teste.
 */

export type JsonItem = Record<string, unknown>;

export interface JsonCollectionDelta {
  key: 'id' | 'name';
  remove?: string[];
  update?: JsonItem[];
  insert?: JsonItem[];
  after?: Record<string, string | null>;
  preserve?: string[];
  nested?: Record<string, Record<string, JsonCollectionDelta>>;
}

export interface JsonDocumentDelta {
  collections?: Partial<Record<CollectionName, JsonCollectionDelta>>;
  fields?: Record<string, unknown>;
  removeFields?: string[];
}

/** Colecoes que o formato do desenho tem e o delta pode alterar. */
export const COLLECTION_NAMES = ['entities', 'layers', 'dimensionStyles', 'blocks', 'layouts', 'alignments', 'platforms', 'traverses', 'images', 'xrefs'] as const;
export type CollectionName = (typeof COLLECTION_NAMES)[number];

const MAX_LIST = 400_000;
const keyText = z.string().min(1).max(200);
const item = z.record(z.string(), z.unknown());

// Nomes de campo seguros: nada de __proto__/constructor, e as colecoes nao podem virar campo simples.
const FORBIDDEN_FIELDS = new Set<string>(['__proto__', 'constructor', 'prototype', 'application', 'id', 'schemaVersion', ...COLLECTION_NAMES]);
const fieldName = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9]{0,63}$/)
  .refine((name) => !FORBIDDEN_FIELDS.has(name), 'campo nao permitido');

// Campos de preferencia de cada pessoa: nunca viajam na sincronizacao.
const SESSION_FIELDS = new Set<string>(['activeLayerId', 'activeDimensionStyleId', 'displayUnit']);

const collectionSchema: z.ZodType<JsonCollectionDelta> = z.lazy(() =>
  z
    .object({
      key: z.enum(['id', 'name']),
      remove: z.array(keyText).max(MAX_LIST).optional(),
      update: z.array(item).max(MAX_LIST).optional(),
      insert: z.array(item).max(MAX_LIST).optional(),
      after: z.record(keyText, keyText.nullable()).optional(),
      preserve: z.array(z.literal('entities')).max(1).optional(),
      nested: z.record(keyText, z.object({ entities: collectionSchema.optional() }).strict()).optional(),
    })
    .strict(),
) as z.ZodType<JsonCollectionDelta>;

/** Esquema do delta recebido de um cliente. */
export const documentDeltaSchema: z.ZodType<JsonDocumentDelta> = z
  .object({
    collections: z
      .object({
        entities: collectionSchema.optional(),
        layers: collectionSchema.optional(),
        dimensionStyles: collectionSchema.optional(),
        blocks: collectionSchema.optional(),
        layouts: collectionSchema.optional(),
        alignments: collectionSchema.optional(),
        platforms: collectionSchema.optional(),
        traverses: collectionSchema.optional(),
        images: collectionSchema.optional(),
        xrefs: collectionSchema.optional(),
      })
      .strict()
      .optional(),
    fields: z
      .record(fieldName, z.unknown())
      .refine((fields) => Object.keys(fields).every((name) => !SESSION_FIELDS.has(name)), 'campo de sessao nao sincroniza')
      .optional(),
    removeFields: z
      .array(fieldName)
      .max(64)
      .refine((names) => names.every((name) => !SESSION_FIELDS.has(name)), 'campo de sessao nao sincroniza')
      .optional(),
  })
  .strict() as z.ZodType<JsonDocumentDelta>;

/** Falha de validacao semantica do delta (item sem chave etc.). */
export class DeltaError extends Error {}

function keyOf(entry: JsonItem, key: 'id' | 'name'): string {
  const value = entry[key];
  if (typeof value !== 'string' || value.length === 0 || value.length > 200) {
    throw new DeltaError(`Item sem ${key} valido`);
  }
  return value;
}

function validateCollection(delta: JsonCollectionDelta, expectedKey: 'id' | 'name', allowNested: boolean): void {
  if (delta.key !== expectedKey) {
    throw new DeltaError('Chave de colecao incorreta');
  }
  const keys = new Set<string>();
  for (const entry of [...(delta.update ?? []), ...(delta.insert ?? [])]) {
    keyOf(entry, delta.key);
  }
  for (const entry of delta.insert ?? []) {
    const key = keyOf(entry, delta.key);
    if (keys.has(key)) {
      throw new DeltaError('Chave repetida na insercao');
    }
    keys.add(key);
  }
  if (delta.nested !== undefined) {
    if (!allowNested) {
      throw new DeltaError('Sub-delta nao permitido aqui');
    }
    for (const fields of Object.values(delta.nested)) {
      if (fields.entities !== undefined) {
        validateCollection(fields.entities, 'id', false);
      }
    }
  }
}

/** Confere o que o esquema nao cobre: a chave de cada colecao e de cada item. Lanca DeltaError. */
export function validateDeltaItems(delta: JsonDocumentDelta): void {
  for (const [name, collection] of Object.entries(delta.collections ?? {})) {
    if (collection === undefined) {
      continue;
    }
    validateCollection(collection, name === 'blocks' ? 'name' : 'id', name === 'layouts');
  }
}

function withPreserved(updated: JsonItem, existing: JsonItem, preserve: string[] | undefined): JsonItem {
  if (preserve === undefined || preserve.length === 0) {
    return updated;
  }
  let merged: JsonItem | null = null;
  for (const field of preserve) {
    if (!(field in updated) && field in existing) {
      merged ??= { ...updated };
      merged[field] = existing[field];
    }
  }
  return merged ?? updated;
}

/** Aplica o delta de uma colecao sem alterar a lista recebida; devolve a mesma lista se nada muda. */
export function applyJsonCollectionDelta(items: JsonItem[] | undefined, delta: JsonCollectionDelta): JsonItem[] {
  const source: JsonItem[] = items ?? [];
  const key = delta.key;
  let base: JsonItem[] = source;

  if (delta.remove !== undefined && delta.remove.length > 0) {
    const removed = new Set(delta.remove);
    const kept = source.filter((entry) => !removed.has(keyOf(entry, key)));
    base = kept.length === source.length ? source : kept;
  }

  const update = delta.update ?? [];
  const insert = delta.insert ?? [];
  const nestedEntries = delta.nested === undefined ? [] : Object.entries(delta.nested);
  let out: JsonItem[] | null = null;
  const view = (): JsonItem[] => out ?? base;
  const mutable = (): JsonItem[] => (out ??= base.slice());
  let index: Map<string, number> | null = null;

  if (update.length > 0 || insert.length > 0 || nestedEntries.length > 0) {
    index = new Map();
    base.forEach((entry, position) => index!.set(keyOf(entry, key), position));
  }

  for (const entry of update) {
    const position = index!.get(keyOf(entry, key));
    if (position !== undefined) {
      mutable()[position] = withPreserved(entry, view()[position]!, delta.preserve);
    }
  }

  for (const [itemKey, fields] of nestedEntries) {
    const position = index!.get(itemKey);
    if (position === undefined) {
      continue;
    }
    const existing = view()[position]!;
    const next: JsonItem = { ...existing };
    for (const [field, sub] of Object.entries(fields)) {
      if (sub === undefined) {
        continue;
      }
      const current = existing[field];
      next[field] = applyJsonCollectionDelta(Array.isArray(current) ? (current as JsonItem[]) : [], sub);
    }
    mutable()[position] = next;
  }

  if (insert.length > 0) {
    const afterByKey = delta.after === undefined ? null : new Map<string, string | null>(Object.entries(delta.after));
    const tail: JsonItem[] = [];
    const firstRun: JsonItem[] = [];
    const runs = new Map<string, JsonItem[]>();
    const placed = new Set<string>();
    let current: JsonItem[] = tail;

    for (const entry of insert) {
      const itemKey = keyOf(entry, key);
      const existingPosition = index!.get(itemKey);

      if (existingPosition !== undefined) {
        mutable()[existingPosition] = withPreserved(entry, view()[existingPosition]!, delta.preserve);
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
      current.push(entry);
      placed.add(itemKey);
    }

    if (firstRun.length === 0 && runs.size === 0) {
      return tail.length === 0 ? view() : view().concat(tail);
    }

    const result: JsonItem[] = [...firstRun];
    const consumed = new Set<string>();
    for (const entry of view()) {
      result.push(entry);
      const itemKey = keyOf(entry, key);
      const run = runs.get(itemKey);
      if (run !== undefined) {
        result.push(...run);
        consumed.add(itemKey);
      }
    }
    result.push(...tail);
    for (const [anchor, run] of runs) {
      if (!consumed.has(anchor)) {
        result.push(...run);
      }
    }
    return result;
  }

  return view();
}

/** Aplica um delta ao documento (JSON); devolve o mesmo objeto quando o delta e vazio. */
export function applyJsonDocumentDelta(document: JsonItem, delta: JsonDocumentDelta): JsonItem {
  let result: JsonItem | null = null;
  const draft = (): JsonItem => (result ??= { ...document });

  for (const [name, collection] of Object.entries(delta.collections ?? {})) {
    if (collection === undefined) {
      continue;
    }
    const current = document[name];
    const next = applyJsonCollectionDelta(Array.isArray(current) ? (current as JsonItem[]) : undefined, collection);
    if (next !== current) {
      draft()[name] = next;
    }
  }
  for (const [name, value] of Object.entries(delta.fields ?? {})) {
    draft()[name] = value;
  }
  for (const name of delta.removeFields ?? []) {
    if (name in document) {
      delete draft()[name];
    }
  }
  return result ?? document;
}

function collectionKeys(delta: JsonCollectionDelta): string[] {
  return [
    ...(delta.remove ?? []),
    ...(delta.update ?? []).map((entry) => keyOf(entry, delta.key)),
    ...(delta.insert ?? []).map((entry) => keyOf(entry, delta.key)),
  ];
}

/**
 * Ids de entidade (do modelo e dos layouts) que o delta cria, altera ou remove, para conferir bloqueios.
 * Remover um layout inteiro conta as entidades que ele tem no documento atual.
 */
export function touchedEntityIds(document: JsonItem, delta: JsonDocumentDelta): Set<string> {
  const ids = new Set<string>();
  const entities = delta.collections?.entities;
  if (entities !== undefined) {
    collectionKeys(entities).forEach((id) => ids.add(id));
  }
  const layouts = delta.collections?.layouts;
  if (layouts !== undefined) {
    for (const fields of Object.values(layouts.nested ?? {})) {
      if (fields.entities !== undefined) {
        collectionKeys(fields.entities).forEach((id) => ids.add(id));
      }
    }
    const removed = new Set(layouts.remove ?? []);
    const current = Array.isArray(document.layouts) ? (document.layouts as JsonItem[]) : [];
    for (const layout of current) {
      if (typeof layout.id === 'string' && removed.has(layout.id) && Array.isArray(layout.entities)) {
        for (const entity of layout.entities as JsonItem[]) {
          if (typeof entity.id === 'string') {
            ids.add(entity.id);
          }
        }
      }
    }
    for (const entry of layouts.insert ?? []) {
      if (Array.isArray(entry.entities)) {
        for (const entity of entry.entities as JsonItem[]) {
          if (typeof entity.id === 'string') {
            ids.add(entity.id);
          }
        }
      }
    }
  }
  return ids;
}
