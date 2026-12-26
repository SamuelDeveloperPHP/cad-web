import { TEMPLATE_CATALOG, type DocumentTemplate } from "@cad-web/cad-core";
import { CadIoValidationError, parseDocumentTemplate, parseDocumentTemplateObject, serializeDocumentTemplate, DOCUMENT_TEMPLATE_FILE_EXTENSION } from "@cad-web/cad-io";
import { useSyncExternalStore } from "react";
import { readStoredText, writeStoredText } from "./cadDocumentStorage";

/**
 * Templates do usuário (os embutidos vêm do cad-core e são somente leitura). Ficam no IndexedDB do navegador,
 * no mesmo banco do desenho, e valem para todos os desenhos abertos neste navegador. O estado é um store externo
 * simples, lido pelos componentes com useSyncExternalStore (o mesmo padrão das bibliotecas de blocos).
 */

const STORAGE_KEY = "user-document-templates";
const LOCAL_FALLBACK_KEY = "cad-web:user-document-templates";

type Snapshot = Readonly<{ templates: ReadonlyArray<DocumentTemplate>; loaded: boolean }>;

let snapshot: Snapshot = { templates: [], loaded: false };
const listeners = new Set<() => void>();
let loading: Promise<void> | null = null;
// As gravações entram em fila: uma gravação lenta nunca sobrescreve outra mais nova.
let writeQueue: Promise<void> = Promise.resolve();

function publish(next: Snapshot): void {
  snapshot = next;
  listeners.forEach((listener) => listener());
}

function persist(templates: ReadonlyArray<DocumentTemplate>): void {
  const text = JSON.stringify(templates);

  writeQueue = writeQueue.then(async () => {
    if (!(await writeStoredText(STORAGE_KEY, text))) {
      try {
        localStorage.setItem(LOCAL_FALLBACK_KEY, text);
      } catch {
        // Sem IndexedDB e sem localStorage o template vale só nesta sessão; o usuário ainda pode exportar o arquivo.
      }
    }
  });
}

function sanitize(raw: unknown): DocumentTemplate[] {
  if (!Array.isArray(raw)) {
    return [];
  }

  const templates: DocumentTemplate[] = [];

  for (const candidate of raw) {
    try {
      templates.push(parseDocumentTemplateObject(candidate));
    } catch {
      // Um template ilegível é ignorado; os demais continuam disponíveis.
    }
  }

  return templates;
}

export function loadUserTemplates(): Promise<void> {
  if (loading === null) {
    loading = (async () => {
      let text = await readStoredText(STORAGE_KEY);

      if (text === null) {
        try {
          text = localStorage.getItem(LOCAL_FALLBACK_KEY);
        } catch {
          text = null;
        }
      }

      let templates: DocumentTemplate[] = [];

      try {
        templates = text === null ? [] : sanitize(JSON.parse(text));
      } catch {
        templates = [];
      }

      // O que o usuário já criou nesta sessão antes da leitura terminar não é perdido.
      const fresh = snapshot.templates.filter((template) => !templates.some((loaded) => loaded.id === template.id));
      publish({ templates: [...templates, ...fresh], loaded: true });
    })();
  }

  return loading;
}

function update(change: (templates: ReadonlyArray<DocumentTemplate>) => ReadonlyArray<DocumentTemplate>): void {
  const next = change(snapshot.templates);
  publish({ templates: next, loaded: snapshot.loaded });
  persist(next);
}

/** Id novo e único para um template do usuário (não colide com os embutidos nem com os já guardados). */
export function newUserTemplateId(name: string): string {
  const base = `usuario.${name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "template"}`;
  const taken = new Set([...TEMPLATE_CATALOG.map((template) => template.id), ...snapshot.templates.map((template) => template.id)]);
  let id = base;
  let suffix = 2;

  while (taken.has(id)) {
    id = `${base}-${suffix}`;
    suffix += 1;
  }

  return id;
}

/** Guarda (ou substitui, pelo id) um template do usuário. */
export function saveUserTemplate(template: DocumentTemplate): void {
  update((templates) => (templates.some((candidate) => candidate.id === template.id) ? templates.map((candidate) => (candidate.id === template.id ? template : candidate)) : [...templates, template]));
}

export function renameUserTemplate(id: string, name: string): void {
  const trimmed = name.trim();

  if (trimmed !== "") {
    update((templates) => templates.map((template) => (template.id === id ? { ...template, name: trimmed } : template)));
  }
}

export function deleteUserTemplate(id: string): void {
  update((templates) => templates.filter((template) => template.id !== id));
}

/**
 * Lê um arquivo de template e o guarda entre os do usuário; `confirmReplace` decide o que fazer quando já existe
 * um com o mesmo id (devolve false para guardar uma cópia com id novo).
 */
export async function importTemplateFile(file: File, confirmReplace: (template: DocumentTemplate) => boolean): Promise<{ template: DocumentTemplate; replaced: boolean } | { error: string }> {
  let imported: DocumentTemplate;

  try {
    imported = parseDocumentTemplate(await file.text());
  } catch (error) {
    return { error: error instanceof CadIoValidationError ? `Arquivo de template inválido: ${error.message}` : "Não foi possível ler o arquivo." };
  }

  await loadUserTemplates();
  const clash = snapshot.templates.some((template) => template.id === imported.id) || TEMPLATE_CATALOG.some((template) => template.id === imported.id);
  const replace = clash && snapshot.templates.some((template) => template.id === imported.id) && confirmReplace(imported);
  const template = clash && !replace ? { ...imported, id: newUserTemplateId(imported.name) } : imported;

  saveUserTemplate(template);
  return { template, replaced: replace };
}

export function templateFileName(template: DocumentTemplate): string {
  const base = template.name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  return `${base || "template"}${DOCUMENT_TEMPLATE_FILE_EXTENSION}`;
}

export function templateFileBlob(template: DocumentTemplate): Blob {
  return new Blob([serializeDocumentTemplate(template)], { type: "application/json" });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  void loadUserTemplates();
  return () => listeners.delete(listener);
}

export function useUserTemplates(): Snapshot {
  return useSyncExternalStore(subscribe, () => snapshot);
}
