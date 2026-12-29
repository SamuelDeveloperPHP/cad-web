import { MAX_XREF_DEPTH, type CadDocument, type CadXrefDefinition, type XrefContent, type XrefContents, type XrefSource } from "@cad-web/cad-core";
import { parseCadDocument } from "@cad-web/cad-io";
import { api, ApiError } from "./apiClient";
import { onXrefFilesChange, readXrefFileDocument } from "./xrefFiles";

/**
 * Leitura das referências externas de um desenho: busca o desenho de origem (nuvem, versão fixa ou arquivo guardado
 * neste navegador), resolve as referências dele (aninhamento, até `MAX_XREF_DEPTH` níveis, com detecção de ciclo) e
 * entrega o conteúdo que o `applyXrefs` do kernel junta ao desenho. A geometria da origem existe só em memória: nunca vai
 * para o desenho que a usa. Também confere de tempos em tempos se a origem mudou depois de lida (aviso e recarga).
 */

export type XrefStatus = "loading" | "loaded" | "unloaded" | "missing" | "notFound" | "denied" | "cycle" | "error";

export type XrefInfo = Readonly<{
  id: string;
  status: XrefStatus;
  // Explicação para a pessoa (erro, arquivo faltando...).
  message?: string;
  // Nome do desenho de origem (o da nuvem na última leitura, ou o do arquivo).
  sourceName?: string;
  // A origem (desenho da nuvem, versão mais recente) mudou depois de lida.
  outdated: boolean;
  // Versão fixa: nunca fica desatualizada.
  pinned: boolean;
  // Problemas das referências da própria origem (ciclo, arquivo faltando, desenho sem acesso).
  nestedIssues: ReadonlyArray<string>;
}>;

export type XrefSnapshot = Readonly<{
  contents: XrefContents;
  infos: ReadonlyMap<string, XrefInfo>;
  // Imagens que as origens da nuvem usam (por desenho de origem): quem abre a referência baixa os arquivos delas de lá.
  imageSources: ReadonlyArray<Readonly<{ drawingId: string; hashes: ReadonlyArray<string> }>>;
}>;

export type XrefSourceDocument = Readonly<{ document: CadDocument; revision: string; name: string }>;

export class XrefLoadError extends Error {
  constructor(
    readonly kind: "notFound" | "denied" | "missing" | "error",
    message: string
  ) {
    super(message);
    this.name = "XrefLoadError";
  }
}

export type XrefDeps = Readonly<{
  loadCloud(drawingId: string, commitId: string | undefined): Promise<XrefSourceDocument>;
  /** Data da última gravação do desenho da nuvem; null quando não deu para consultar. */
  cloudRevision(drawingId: string): Promise<string | null>;
  /** O desenho do arquivo guardado; null quando este navegador não o tem. */
  loadFile(hash: string): Promise<CadDocument | null>;
}>;

type Entry =
  | Readonly<{ state: "loading" }>
  | Readonly<{ state: "error"; kind: XrefLoadError["kind"]; message: string }>
  | Readonly<{ state: "loaded"; document: CadDocument; revision: string; name: string; outdated: boolean; pinned: boolean; cloudId: string | null }>;

type Built = Readonly<{ info: Omit<XrefInfo, "id">; content: XrefContent | null }>;

const NO_ISSUES: ReadonlyArray<string> = [];

/** Chave da origem (o que é lido uma vez e compartilhado por quem a referencia). */
export function xrefSourceKey(source: XrefSource): string | null {
  if (source.kind === "cloud") {
    return source.commitId === undefined ? `cloud:${source.drawingId}` : `cloud:${source.drawingId}@${source.commitId}`;
  }

  return source.hash === undefined ? null : `file:${source.hash}`;
}

function sameContents(a: XrefContents | undefined, b: XrefContents | undefined): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined || a.size !== b.size) return false;

  for (const [id, content] of a) {
    if (b.get(id) !== content) return false;
  }

  return true;
}

export class XrefManager {
  private hostKey: string | null = null;
  private definitions: ReadonlyArray<CadXrefDefinition> = [];
  private readonly entries = new Map<string, Entry>();
  private readonly assembled = new Map<string, XrefContent>();
  private cached: XrefSnapshot = { contents: new Map(), infos: new Map(), imageSources: [] };
  private visited = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private autoReload = false;

  constructor(private readonly deps: XrefDeps) {}

  snapshot = (): XrefSnapshot => this.cached;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  };

  /** Recarrega sozinho o que mudou na origem (em vez de só avisar). */
  setAutoReload(enabled: boolean): void {
    this.autoReload = enabled;
  }

  /** Define o desenho aberto (hostDrawingId = desenho da nuvem aberto, para barrar o ciclo) e as referências dele. */
  update(hostDrawingId: string | null, definitions: ReadonlyArray<CadXrefDefinition>): void {
    const hostKey = hostDrawingId === null ? null : `cloud:${hostDrawingId}`;

    if (hostKey === this.hostKey && definitions === this.definitions) {
      return;
    }

    this.hostKey = hostKey;
    this.definitions = definitions;
    this.refresh();
  }

  /** Lê de novo uma referência (e as da origem dela) ou, sem id, todas as de versão mais recente. */
  reload(xrefId?: string): void {
    const keys = new Set<string>();
    const targets = xrefId === undefined ? this.definitions : this.definitions.filter((definition) => definition.id === xrefId);

    for (const definition of targets) {
      this.collectKeys(definition.source, keys, 0);
    }

    for (const key of keys) {
      // Uma versão fixa (commit) é imutável: só um erro justifica ler de novo.
      const entry = this.entries.get(key);

      if (entry === undefined || (entry.state === "loaded" && entry.pinned)) {
        continue;
      }

      this.entries.delete(key);
    }

    this.refresh();
  }

  /** Tenta de novo o que falhou (arquivo que acabou de chegar, conexão que voltou). */
  retryFailed(): void {
    let changed = false;

    for (const [key, entry] of [...this.entries]) {
      if (entry.state === "error" && (entry.kind === "missing" || entry.kind === "error")) {
        this.entries.delete(key);
        changed = true;
      }
    }

    if (changed) {
      this.refresh();
    }
  }

  /** Confere na nuvem se alguma origem mudou depois de lida. */
  async checkForUpdates(): Promise<void> {
    const checks: Array<Promise<void>> = [];

    for (const [key, entry] of this.entries) {
      if (entry.state !== "loaded" || entry.pinned || entry.cloudId === null || entry.outdated) {
        continue;
      }

      checks.push(
        this.deps.cloudRevision(entry.cloudId).then((revision) => {
          const current = this.entries.get(key);

          if (revision !== null && current?.state === "loaded" && current === entry && revision !== entry.revision) {
            this.entries.set(key, { ...entry, outdated: true });
          }
        }).catch(() => undefined)
      );
    }

    await Promise.all(checks);

    const anyOutdated = [...this.entries.values()].some((entry) => entry.state === "loaded" && entry.outdated);

    if (anyOutdated && this.autoReload) {
      this.reload();
    } else {
      this.refresh();
    }
  }

  private collectKeys(source: XrefSource, keys: Set<string>, depth: number): void {
    const key = xrefSourceKey(source);

    if (key === null || keys.has(key) || depth > MAX_XREF_DEPTH) {
      return;
    }

    keys.add(key);
    const entry = this.entries.get(key);

    if (entry?.state === "loaded") {
      for (const nested of entry.document.xrefs ?? []) {
        this.collectKeys(nested.source, keys, depth + 1);
      }
    }
  }

  private refresh(): void {
    this.cached = this.build();
    this.listeners.forEach((listener) => listener());
  }

  private build(): XrefSnapshot {
    const infos = new Map<string, XrefInfo>();
    const contents = new Map<string, XrefContent>();
    this.visited = new Set();

    for (const definition of this.definitions) {
      if (definition.unloaded === true) {
        infos.set(definition.id, { id: definition.id, status: "unloaded", outdated: false, pinned: definition.source.kind === "file" || definition.source.commitId !== undefined, nestedIssues: NO_ISSUES });
        continue;
      }

      const built = this.resolve(definition.source, this.hostKey === null ? [] : [this.hostKey], 1);
      infos.set(definition.id, { id: definition.id, ...built.info });

      if (built.content !== null) {
        contents.set(definition.id, built.content);
      }
    }

    // O mesmo mapa enquanto nada mudou: quem usa o conteúdo não refaz o desenho efetivo.
    const sameInfos = infos.size === this.cached.infos.size && [...infos].every(([id, info]) => {
      const previous = this.cached.infos.get(id);

      return previous !== undefined && previous.status === info.status && previous.message === info.message && previous.sourceName === info.sourceName && previous.outdated === info.outdated && previous.pinned === info.pinned && previous.nestedIssues.join("\n") === info.nestedIssues.join("\n");
    });

    const imageSources: Array<{ drawingId: string; hashes: string[] }> = [];

    for (const key of this.visited) {
      const entry = this.entries.get(key);

      if (entry?.state === "loaded" && entry.cloudId !== null) {
        const hashes = [...new Set((entry.document.images ?? []).flatMap((image) => (image.hash === undefined ? [] : [image.hash])))].sort();

        if (hashes.length > 0) {
          imageSources.push({ drawingId: entry.cloudId, hashes });
        }
      }
    }

    const sameSources = imageSources.length === this.cached.imageSources.length && imageSources.every((source, index) => {
      const previous = this.cached.imageSources[index];

      return previous !== undefined && previous.drawingId === source.drawingId && previous.hashes.join(",") === source.hashes.join(",");
    });

    return {
      contents: sameContents(this.cached.contents, contents) ? this.cached.contents : contents,
      infos: sameInfos ? this.cached.infos : infos,
      imageSources: sameSources ? this.cached.imageSources : imageSources
    };
  }

  private resolve(source: XrefSource, chain: ReadonlyArray<string>, depth: number): Built {
    // O arquivo é imutável (o hash é o conteúdo) e a versão fixa também: nenhum dos dois fica desatualizado.
    const pinned = source.kind === "file" || source.commitId !== undefined;
    const key = xrefSourceKey(source);

    if (key === null) {
      return { info: { status: "missing", message: "O arquivo da referência ainda não foi fornecido.", ...(source.kind === "file" ? { sourceName: source.fileName } : {}), outdated: false, pinned, nestedIssues: NO_ISSUES }, content: null };
    }

    // Ciclo: a origem já está no caminho (o próprio desenho aberto ou uma origem acima).
    if (chain.includes(key) || (source.kind === "cloud" && !pinned && chain.includes(`cloud:${source.drawingId}`))) {
      return { info: { status: "cycle", message: "A referência levaria o desenho a se incluir (ciclo).", outdated: false, pinned, nestedIssues: NO_ISSUES }, content: null };
    }

    this.visited.add(key);
    const entry = this.entries.get(key) ?? this.start(key, source);

    if (entry.state === "loading") {
      return { info: { status: "loading", outdated: false, pinned, nestedIssues: NO_ISSUES }, content: null };
    }

    if (entry.state === "error") {
      const status: XrefStatus = entry.kind === "error" ? "error" : entry.kind;

      return { info: { status, message: entry.message, ...(source.kind === "file" ? { sourceName: source.fileName } : {}), outdated: false, pinned, nestedIssues: NO_ISSUES }, content: null };
    }

    const nestedContents = new Map<string, XrefContent>();
    const issues: string[] = [];

    for (const nested of entry.document.xrefs ?? []) {
      // A sobreposição da origem não entra quando ela é referenciada; as descarregadas ficam de fora.
      if (nested.overlay === true || nested.unloaded === true) {
        continue;
      }

      if (depth >= MAX_XREF_DEPTH) {
        issues.push(`"${nested.name}": passa de ${MAX_XREF_DEPTH} níveis de referências.`);
        continue;
      }

      const inner = this.resolve(nested.source, [...chain, key], depth + 1);

      if (inner.content !== null) {
        nestedContents.set(nested.id, inner.content);
      } else if (inner.info.status !== "loading") {
        issues.push(`"${nested.name}": ${inner.info.message ?? statusText(inner.info.status)}`);
      }

      issues.push(...inner.info.nestedIssues.map((issue) => `${nested.name} › ${issue}`));
    }

    const previous = this.assembled.get(key);
    const content: XrefContent = previous !== undefined && previous.document === entry.document && sameContents(previous.contents, nestedContents.size === 0 ? undefined : nestedContents)
      ? previous
      : { document: entry.document, ...(nestedContents.size > 0 ? { contents: nestedContents } : {}) };

    this.assembled.set(key, content);

    return { info: { status: "loaded", sourceName: entry.name, outdated: entry.outdated, pinned, nestedIssues: issues.length === 0 ? NO_ISSUES : issues }, content };
  }

  private start(key: string, source: XrefSource): Entry {
    const loading: Entry = { state: "loading" };
    this.entries.set(key, loading);

    const done = (entry: Entry) => {
      // A origem pode ter sido descartada (recarga) enquanto era lida: o resultado velho não vale.
      if (this.entries.get(key) !== loading) {
        return;
      }

      this.entries.set(key, entry);
      this.refresh();
    };

    const loadSource = async (): Promise<Entry> => {
      if (source.kind === "cloud") {
        const loaded = await this.deps.loadCloud(source.drawingId, source.commitId);

        return { state: "loaded", document: loaded.document, revision: loaded.revision, name: loaded.name, outdated: false, pinned: source.commitId !== undefined, cloudId: source.drawingId };
      }

      const document = await this.deps.loadFile(source.hash!);

      if (document === null) {
        return { state: "error", kind: "missing", message: `O arquivo "${source.fileName}" não está neste navegador. Forneça-o no Gerenciador de referências.` };
      }

      return { state: "loaded", document, revision: source.hash!, name: source.fileName, outdated: false, pinned: true, cloudId: null };
    };

    loadSource().then(done, (error: unknown) => {
      if (error instanceof XrefLoadError) {
        done({ state: "error", kind: error.kind, message: error.message });
      } else {
        done({ state: "error", kind: "error", message: error instanceof Error ? error.message : "Não foi possível ler a referência." });
      }
    });

    return loading;
  }
}

function statusText(status: XrefStatus): string {
  switch (status) {
    case "missing": return "arquivo faltando.";
    case "notFound": return "desenho não encontrado.";
    case "denied": return "sem permissão para ler o desenho.";
    case "cycle": return "ciclo de referências.";
    case "error": return "falha ao ler.";
    default: return status;
  }
}

export function describeXrefStatus(info: XrefInfo): string {
  switch (info.status) {
    case "loading": return "Lendo…";
    case "loaded": return info.outdated ? "Desatualizada" : "Carregada";
    case "unloaded": return "Descarregada";
    case "missing": return "Arquivo faltando";
    case "notFound": return "Desenho não encontrado";
    case "denied": return "Sem permissão";
    case "cycle": return "Ciclo";
    case "error": return "Erro";
  }
}

async function parseSource(payload: Record<string, unknown>): Promise<CadDocument> {
  try {
    return parseCadDocument(JSON.stringify(payload));
  } catch (error) {
    throw new XrefLoadError("error", `O desenho de origem não pôde ser lido: ${error instanceof Error ? error.message : "formato inválido"}.`);
  }
}

function toLoadError(error: unknown): XrefLoadError {
  if (error instanceof XrefLoadError) {
    return error;
  }

  if (error instanceof ApiError) {
    if (error.status === 404) return new XrefLoadError("notFound", "O desenho de origem não existe mais (ou saiu da empresa).");
    if (error.status === 403) return new XrefLoadError("denied", "Você não tem permissão para ler o desenho de origem.");
    if (error.status === 401) return new XrefLoadError("denied", "Entre na conta para ler o desenho de origem.");
  }

  return new XrefLoadError("error", error instanceof Error ? error.message : "Não foi possível ler o desenho de origem.");
}

/** As leituras reais: nuvem pela API e arquivos do IndexedDB. */
export const xrefDeps: XrefDeps = {
  async loadCloud(drawingId, commitId) {
    try {
      if (commitId !== undefined) {
        const { commit } = await api.getCommit(commitId);

        if (commit.drawingId !== drawingId) {
          throw new XrefLoadError("notFound", "A versão não pertence ao desenho de origem.");
        }

        const metaName = await api.getDrawingRevision(drawingId).then((meta) => meta.name, () => "Desenho");

        return { document: await parseSource(commit.document), revision: commit.id, name: metaName };
      }

      const { drawing } = await api.getDrawing(drawingId);

      return { document: await parseSource(drawing.document), revision: drawing.updatedAt, name: drawing.name };
    } catch (error) {
      throw toLoadError(error);
    }
  },
  async cloudRevision(drawingId) {
    try {
      return (await api.getDrawingRevision(drawingId)).updatedAt;
    } catch {
      return null;
    }
  },
  loadFile: readXrefFileDocument
};

export const xrefManager = new XrefManager(xrefDeps);

// Um arquivo que chegou (baixado da nuvem ou fornecido) destrava as referências que esperavam por ele.
onXrefFilesChange(() => xrefManager.retryFailed());

const AUTO_RELOAD_KEY = "cad-web:xref-auto-reload";

/** Se a pessoa quer que as origens que mudaram sejam relidas sozinhas (a escolha fica neste navegador). */
export function readXrefAutoReload(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(AUTO_RELOAD_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveXrefAutoReload(enabled: boolean): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(AUTO_RELOAD_KEY, enabled ? "1" : "0");
    }
  } catch {
    // Sem armazenamento (modo privado): vale só nesta sessão.
  }

  xrefManager.setAutoReload(enabled);
}
