import type { CadDocument, CollectionDelta, DeltaItem, DocumentDelta } from "@cad-web/cad-core";
import { fromCadJsonDocument, validateBlockDefinitionItem, validateCadEntityItem, validateLayerItem, validateAlignmentItem, validateLayoutItem, validatePlatformItem, validateTraverseItem, validateImageDefinitionItem, validateXrefDefinitionItem } from "./json";

// Fio da sincronização ao vivo: o servidor guarda o desenho no formato nativo salvo (JSON de `serializeCadDocument`)
// e os deltas do kernel usam os nomes do documento em memória. A única diferença de nomes entre os dois é
// `units` (memória) × `unit` (arquivo); as coleções (entities, layers, dimensionStyles, blocks, layouts, alignments, platforms, traverses, images, xrefs) coincidem.

const MEMORY_TO_FILE: Readonly<Record<string, string>> = { units: "unit" };
const FILE_TO_MEMORY: Readonly<Record<string, string>> = { unit: "units" };

function renameDeltaFields(delta: DocumentDelta, names: Readonly<Record<string, string>>): DocumentDelta {
  const fields = delta.fields === undefined ? undefined : Object.fromEntries(Object.entries(delta.fields).map(([name, value]) => [names[name] ?? name, value]));
  const removeFields = delta.removeFields?.map((name) => names[name] ?? name);

  return {
    ...(delta.collections !== undefined ? { collections: delta.collections } : {}),
    ...(fields !== undefined ? { fields } : {}),
    ...(removeFields !== undefined ? { removeFields } : {})
  };
}

/** Delta do documento em memória → delta no formato do arquivo (o que o servidor aplica). */
export function liveDeltaToWire(delta: DocumentDelta): DocumentDelta {
  return renameDeltaFields(delta, MEMORY_TO_FILE);
}

/** Delta recebido do servidor (formato do arquivo) → delta aplicável ao documento em memória. */
export function liveDeltaFromWire(delta: DocumentDelta): DocumentDelta {
  return renameDeltaFields(delta, FILE_TO_MEMORY);
}

/** Retrato completo recebido do servidor (JSON do formato nativo) → documento em memória, validado. */
export function liveDocumentFromWire(source: unknown): CadDocument {
  return fromCadJsonDocument(source);
}

/** Resultado da conferência de um delta vindo de outra pessoa. */
export interface LiveDeltaCheck {
  // O delta sem os itens inválidos (é o próprio delta recebido quando tudo vale).
  readonly delta: DocumentDelta;
  // Quantos itens foram descartados.
  readonly rejected: number;
}

type ItemValidator = (item: DeltaItem) => void;

// Cada coleção confere os itens com as regras do documento inteiro; o que não passa é descartado.
const ITEM_VALIDATORS: Readonly<Record<string, ItemValidator>> = {
  entities: (item) => validateCadEntityItem(item),
  layers: (item) => validateLayerItem(item),
  dimensionStyles: () => undefined,
  blocks: (item) => validateBlockDefinitionItem(item),
  layouts: (item) => validateLayoutItem(item),
  alignments: (item) => validateAlignmentItem(item),
  platforms: (item) => validatePlatformItem(item),
  traverses: (item) => validateTraverseItem(item),
  images: (item) => validateImageDefinitionItem(item),
  xrefs: (item) => validateXrefDefinitionItem(item)
};

function isValidItem(item: DeltaItem, key: "id" | "name", validate: ItemValidator): boolean {
  if (typeof item !== "object" || item === null || typeof item[key] !== "string" || (item[key] as string).length === 0) {
    return false;
  }

  try {
    validate(item);
    return true;
  } catch {
    return false;
  }
}

// Tira os itens inválidos da lista de inserção; a posição pedida por um item descartado passa ao próximo da corrida.
function checkInsertions(delta: CollectionDelta, validate: ItemValidator): { insert: DeltaItem[]; after: Record<string, string | null>; rejected: number } {
  const insert: DeltaItem[] = [];
  const after: Record<string, string | null> = { ...(delta.after ?? {}) };
  let carried: { value: string | null } | null = null;
  let rejected = 0;

  for (const item of delta.insert ?? []) {
    const id = typeof item?.[delta.key] === "string" ? (item[delta.key] as string) : "";
    const anchored = id !== "" && Object.prototype.hasOwnProperty.call(after, id);

    if (isValidItem(item, delta.key, validate)) {
      if (carried !== null && !anchored) {
        after[id] = carried.value;
      }

      carried = null;
      insert.push(item);
      continue;
    }

    rejected += 1;

    if (anchored) {
      carried = { value: after[id]! };
      delete after[id];
    }
  }

  return { insert, after, rejected };
}

function checkCollection(name: string, delta: CollectionDelta): { delta: CollectionDelta; rejected: number } {
  const validate = ITEM_VALIDATORS[name];

  if (validate === undefined) {
    return { delta, rejected: 0 };
  }

  let rejected = 0;
  const update = (delta.update ?? []).filter((item) => {
    const valid = isValidItem(item, delta.key, validate);
    rejected += valid ? 0 : 1;
    return valid;
  });
  const inserted = checkInsertions(delta, validate);
  rejected += inserted.rejected;
  let nested = delta.nested;

  if (name === "layouts" && delta.nested !== undefined) {
    const checkedNested: Record<string, Record<string, CollectionDelta>> = {};

    for (const [layoutKey, fields] of Object.entries(delta.nested)) {
      const checkedFields: Record<string, CollectionDelta> = {};

      for (const [field, sub] of Object.entries(fields)) {
        const checked = field === "entities" ? checkCollection("entities", sub) : { delta: sub, rejected: 0 };
        checkedFields[field] = checked.delta;
        rejected += checked.rejected;
      }

      checkedNested[layoutKey] = checkedFields;
    }

    nested = checkedNested;
  }

  if (rejected === 0) {
    return { delta, rejected: 0 };
  }

  const { insert: _insert, update: _update, after: _after, nested: _nested, ...rest } = delta;

  return {
    delta: {
      ...rest,
      ...(update.length > 0 ? { update } : {}),
      ...(inserted.insert.length > 0 ? { insert: inserted.insert, ...(Object.keys(inserted.after).length > 0 ? { after: inserted.after } : {}) } : {}),
      ...(nested !== undefined ? { nested } : {})
    },
    rejected
  };
}

/** Confere os itens de um delta recebido (entidades, camadas, blocos, layouts) e descarta os que o documento não aceitaria. */
export function checkLiveDelta(delta: DocumentDelta): LiveDeltaCheck {
  if (delta.collections === undefined) {
    return { delta, rejected: 0 };
  }

  let rejected = 0;
  const collections: Record<string, CollectionDelta> = {};

  for (const [name, collection] of Object.entries(delta.collections)) {
    const checked = checkCollection(name, collection);
    collections[name] = checked.delta;
    rejected += checked.rejected;
  }

  return rejected === 0 ? { delta, rejected: 0 } : { delta: { ...delta, collections }, rejected };
}
