import type { DocumentTemplate } from "@cad-web/cad-core";
import { CadIoValidationError, parseDocumentTemplate, serializeDocumentTemplate } from "@cad-web/cad-io";
import { useSyncExternalStore } from "react";
import { api, ApiError, getToken, onTokenChange, type ApiTemplateMeta, type LibraryVisibility } from "./apiClient";

/**
 * Templates compartilhados pela empresa (API `/api/v1/templates`). O servidor guarda o arquivo do template como
 * JSON opaco; aqui ele é validado pelo cad-io na leitura (o que não valida é ignorado e contado) e toda
 * alteração é enviada com a revisão lida: se outra pessoa alterou antes, o servidor recusa (409) e a lista é
 * recarregada em vez de sobrescrever o trabalho dela.
 */

export type CloudTemplate = Readonly<{
  cloudId: string;
  revision: number;
  canEdit: boolean;
  visibility: LibraryVisibility;
  createdByEmail: string | null;
  // O template como o servidor guarda, com o id original; no painel o id é "nuvem.<cloudId>".
  template: DocumentTemplate;
}>;

export type CloudTemplateStatus = "signedOut" | "loading" | "ready" | "forbidden" | "error";

type Snapshot = Readonly<{ status: CloudTemplateStatus; error: string; skipped: number; templates: ReadonlyArray<CloudTemplate> }>;
type Outcome<T = CloudTemplate> = { ok: true; value: T } | { error: string };

let snapshot: Snapshot = { status: "signedOut", error: "", skipped: 0, templates: [] };
const listeners = new Set<() => void>();
let cache = new Map<string, CloudTemplate>();
let refreshSeq = 0;
let started = false;

function publish(next: Snapshot): void {
  snapshot = next;
  listeners.forEach((listener) => listener());
}

function toEntry(meta: ApiTemplateMeta, template: DocumentTemplate): CloudTemplate {
  return {
    cloudId: meta.id,
    revision: meta.revision,
    canEdit: meta.canEdit,
    visibility: meta.visibility,
    createdByEmail: meta.createdByEmail,
    template: { ...template, id: `nuvem.${meta.id}` }
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Erro inesperado.";
}

/** Recarrega os templates da empresa; só baixa o arquivo dos que mudaram de revisão. */
export async function refreshCloudTemplates(): Promise<void> {
  const seq = ++refreshSeq;

  if (getToken() === null) {
    cache = new Map();
    publish({ status: "signedOut", error: "", skipped: 0, templates: [] });
    return;
  }

  publish({ ...snapshot, status: "loading", error: "" });

  try {
    const { templates: metas } = await api.listTemplates();
    let skipped = 0;
    const entries = await Promise.all(
      metas.map(async (meta): Promise<CloudTemplate | null> => {
        const cached = cache.get(meta.id);

        if (cached !== undefined && cached.revision === meta.revision) {
          return toEntry(meta, cached.template);
        }

        try {
          const { template } = await api.getTemplate(meta.id);
          return toEntry(meta, parseDocumentTemplate(template.data));
        } catch (error) {
          if (error instanceof CadIoValidationError) {
            skipped += 1;
            return null;
          }

          throw error;
        }
      })
    );

    if (seq !== refreshSeq) {
      return;
    }

    const templates = entries.filter((entry): entry is CloudTemplate => entry !== null);

    cache = new Map(templates.map((entry) => [entry.cloudId, entry]));
    publish({ status: "ready", error: "", skipped, templates });
  } catch (error) {
    if (seq !== refreshSeq) {
      return;
    }

    cache = new Map();

    if (error instanceof ApiError && error.status === 401) {
      publish({ status: "signedOut", error: "", skipped: 0, templates: [] });
    } else if (error instanceof ApiError && error.status === 403) {
      publish({ status: "forbidden", error: "", skipped: 0, templates: [] });
    } else {
      publish({ status: "error", error: errorText(error), skipped: 0, templates: [] });
    }
  }
}

function upsertEntry(meta: ApiTemplateMeta, template: DocumentTemplate): CloudTemplate {
  const entry = toEntry(meta, template);

  cache.set(entry.cloudId, entry);
  publish({ ...snapshot, status: "ready", templates: [...cache.values()].sort((a, b) => a.template.name.localeCompare(b.template.name)) });
  return entry;
}

async function failure(error: unknown): Promise<{ error: string }> {
  if (error instanceof ApiError && error.status === 409) {
    await refreshCloudTemplates();
    return { error: "O template foi alterado por outra pessoa. A lista foi recarregada; refaça a alteração." };
  }

  if (error instanceof ApiError && error.status === 401) {
    await refreshCloudTemplates();
    return { error: "Sessão encerrada. Entre novamente na Nuvem." };
  }

  return { error: errorText(error) };
}

// O arquivo vai com o id original do template (o do servidor é o cloudId, mantido só na lista).
function fileOf(template: DocumentTemplate): unknown {
  return JSON.parse(serializeDocumentTemplate(template));
}

/** Publica um template na empresa (um novo a cada vez; o id da nuvem é o do servidor). */
export async function publishTemplate(template: DocumentTemplate, visibility: LibraryVisibility): Promise<Outcome> {
  try {
    const { template: meta } = await api.createTemplate(fileOf(template), visibility);
    return { ok: true, value: upsertEntry(meta, template) };
  } catch (error) {
    return failure(error);
  }
}

export async function renameCloudTemplate(cloudId: string, name: string): Promise<Outcome> {
  const entry = cache.get(cloudId);
  const trimmed = name.trim();

  if (entry === undefined) {
    return { error: "Template não encontrado. Atualize a lista." };
  }

  if (!entry.canEdit) {
    return { error: "Só quem criou o template ou um administrador pode alterá-lo." };
  }

  if (trimmed === "") {
    return { error: "Informe um nome." };
  }

  const next = { ...entry.template, name: trimmed };

  try {
    const { template: meta } = await api.updateTemplate(cloudId, entry.revision, { file: fileOf(next) });
    return { ok: true, value: upsertEntry(meta, next) };
  } catch (error) {
    return failure(error);
  }
}

export async function setCloudTemplateVisibility(cloudId: string, visibility: LibraryVisibility): Promise<Outcome> {
  const entry = cache.get(cloudId);

  if (entry === undefined || !entry.canEdit) {
    return { error: "Só quem criou o template ou um administrador pode alterá-lo." };
  }

  try {
    const { template: meta } = await api.updateTemplate(cloudId, entry.revision, { visibility });
    return { ok: true, value: upsertEntry(meta, entry.template) };
  } catch (error) {
    return failure(error);
  }
}

export async function deleteCloudTemplate(cloudId: string): Promise<{ ok: true } | { error: string }> {
  try {
    await api.deleteTemplate(cloudId);
    cache.delete(cloudId);
    publish({ ...snapshot, templates: snapshot.templates.filter((entry) => entry.cloudId !== cloudId) });
    return { ok: true };
  } catch (error) {
    return failure(error);
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  if (!started) {
    started = true;
    // Login, logout ou sessão revogada no painel Nuvem recarregam os templates.
    onTokenChange(() => void refreshCloudTemplates());
    void refreshCloudTemplates();
  }

  return () => listeners.delete(listener);
}

export function useCloudTemplates(): Snapshot {
  return useSyncExternalStore(subscribe, () => snapshot);
}
