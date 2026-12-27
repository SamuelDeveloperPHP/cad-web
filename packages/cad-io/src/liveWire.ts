import type { CadDocument, DocumentDelta } from "@cad-web/cad-core";
import { fromCadJsonDocument } from "./json";

// Fio da sincronização ao vivo: o servidor guarda o desenho no formato nativo salvo (JSON de `serializeCadDocument`)
// e os deltas do kernel usam os nomes do documento em memória. A única diferença de nomes entre os dois é
// `units` (memória) × `unit` (arquivo); as coleções (entities, layers, dimensionStyles, blocks, layouts) coincidem.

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
