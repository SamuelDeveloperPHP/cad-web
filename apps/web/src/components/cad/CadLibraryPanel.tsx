import { entityBoundingBox, createAttributeValues, attributeDefinitions, type BlockReferenceEntity, type CadDocument } from "@cad-web/cad-core";
import {
  LIBRARY_DISCIPLINES,
  disciplineLabel,
  libraryCategories,
  planLibraryImport,
  resolveDependencies,
  searchLibrary,
  type BlockLibrary,
  type ImportConflictStrategy,
  type LibraryBlock,
  type LibraryDiscipline,
  type LibraryEntry
} from "@cad-web/cad-library";
import { convertUnit } from "@cad-web/cad-geometry";
import { Cloud, CloudUpload, Copy, Download, FileInput, FolderPlus, Globe, Lock, Pencil, Plus, RefreshCw, Search, Trash2, Upload } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  deleteUserLibrary,
  downloadBlockLibrary,
  importBlockLibraryFile,
  removeBlockFromUserLibrary,
  renameUserLibrary,
  saveBlockToUserLibrary,
  updateUserLibraryBlock,
  useBlockLibraries
} from "../../services/blockLibraryStore";
import {
  copyCloudLibraryToUser,
  deleteCloudLibrary,
  publishUserLibrary,
  refreshCloudLibraries,
  removeBlockFromCloudLibrary,
  renameCloudLibrary,
  saveBlockToCloudLibrary,
  saveBlockToNewCloudLibrary,
  setCloudLibraryVisibility,
  updateCloudLibraryBlock,
  useCloudLibraries,
  type CloudLibrary
} from "../../services/cloudLibraryStore";
import type { LibraryVisibility } from "../../services/apiClient";
import type { CadStore } from "../../state/useCadStore";
import { Modal } from "./CadBlockPanel";
import { LibraryMigrateDialog } from "./CadLibraryMigrateDialog";
import { libraryThumbnail } from "./libraryThumbnail";

type Filter = LibraryDiscipline | "todas" | "usuario" | "nuvem";

const FILTERS: ReadonlyArray<Readonly<{ id: Filter; label: string }>> = [
  { id: "todas", label: "Todas" },
  ...LIBRARY_DISCIPLINES.filter((discipline) => discipline.id !== "geral").map((discipline) => ({ id: discipline.id as Filter, label: discipline.label })),
  { id: "nuvem", label: "Nuvem" },
  { id: "usuario", label: "Minhas" }
];

function entryKey(entry: LibraryEntry): string {
  return `${entry.library.id}/${entry.block.id}`;
}

// A miniatura é desenhada só quando o cartão aparece na rolagem (são mais de cem blocos).
function Thumbnail({ block }: { block: LibraryBlock }) {
  const host = useRef<HTMLDivElement | null>(null);
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    const element = host.current;

    if (element === null) {
      return;
    }

    if (typeof IntersectionObserver === "undefined") {
      setSrc(libraryThumbnail(block));
      return;
    }

    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setSrc(libraryThumbnail(block));
        observer.disconnect();
      }
    });

    observer.observe(element);
    return () => observer.disconnect();
  }, [block]);

  return (
    <div ref={host} className="cad-library-thumb">
      {src !== null && <img src={src} alt="" draggable={false} />}
    </div>
  );
}

// Medidas do bloco na unidade de trabalho (largura × altura), para o usuário saber o tamanho antes de inserir.
function blockSizeText(block: LibraryBlock, document: CadDocument): string {
  try {
    const blocks = [...resolveDependencies(block), block.definition];
    const reference: BlockReferenceEntity = { id: "size", layerId: "layer_0", type: "block", blockName: block.definition.name, position: { x: 0, y: 0 }, ...(createAttributeValues(block.definition) !== undefined ? { attributes: createAttributeValues(block.definition)! } : {}) };
    const box = entityBoundingBox(reference, blocks, document);
    const unit = document.displayUnit || document.units;
    // Os blocos da biblioteca são desenhados em milímetros; o desenho pode usar outra unidade.
    const factor = convertUnit(1, "mm", unit);
    const format = (value: number) => String(Number((value * factor).toPrecision(4)));

    return `${format(box.maxX - box.minX)} × ${format(box.maxY - box.minY)} ${unit}`;
  } catch {
    return "";
  }
}

function parseTags(text: string): string[] {
  return text.split(",").map((tag) => tag.trim()).filter((tag) => tag !== "");
}

/**
 * Biblioteca de blocos por disciplina: busca, categorias, miniaturas e inserção com um clique. Blocos do desenho podem
 * ser guardados numa biblioteca pessoal (que fica no navegador) e as bibliotecas são trocadas por arquivo.
 */
export function CadLibraryPanel({ cad }: { cad: CadStore }) {
  const userStore = useBlockLibraries();
  const cloud = useCloudLibraries();
  // As bibliotecas da nuvem entram na busca geral (ids "nuvem.<id>" não colidem com as outras).
  const libraries = useMemo(
    () => ({ ...userStore, all: [...userStore.all, ...cloud.libraries.map((entry) => entry.library)] }),
    [userStore, cloud.libraries]
  );
  const cloudByLibraryId = useMemo(() => new Map(cloud.libraries.map((entry) => [entry.library.id, entry])), [cloud.libraries]);
  const [cloudLibraryId, setCloudLibraryId] = useState<string>("");
  const [publishing, setPublishing] = useState<BlockLibrary | null>(null);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("todas");
  const [category, setCategory] = useState("");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [userLibraryId, setUserLibraryId] = useState<string>("");
  const [status, setStatus] = useState("");
  const [conflict, setConflict] = useState<Readonly<{ block: LibraryBlock; names: ReadonlyArray<string>; insert: boolean }> | null>(null);
  const [editing, setEditing] = useState<Readonly<{ library: BlockLibrary; block: LibraryBlock }> | null>(null);
  const [migrating, setMigrating] = useState(false);
  const currentCloud = cloud.libraries.find((entry) => entry.cloudId === cloudLibraryId) ?? null;
  const fileInput = useRef<HTMLInputElement | null>(null);

  const pool = useMemo(() => {
    if (filter === "usuario") {
      return libraries.user.filter((library) => userLibraryId === "" || library.id === userLibraryId);
    }

    if (filter === "nuvem") {
      return cloud.libraries.filter((entry) => cloudLibraryId === "" || entry.cloudId === cloudLibraryId).map((entry) => entry.library);
    }

    return libraries.all;
  }, [filter, libraries.all, libraries.user, userLibraryId, cloud.libraries, cloudLibraryId]);
  const discipline = filter === "usuario" || filter === "nuvem" ? "todas" : filter;
  const categories = useMemo(() => libraryCategories(pool, discipline), [pool, discipline]);
  const results = useMemo(() => searchLibrary(pool, { query, discipline, ...(category !== "" ? { category } : {}) }), [pool, query, discipline, category]);
  const selected = results.find((entry) => entryKey(entry) === selectedKey) ?? null;
  const isUserLibrary = (library: BlockLibrary) => libraries.user.some((candidate) => candidate.id === library.id);
  // Bloco editável: de uma biblioteca pessoal ou de uma da nuvem que o usuário pode alterar.
  const isEditable = (library: BlockLibrary) => isUserLibrary(library) || cloudByLibraryId.get(library.id)?.canEdit === true;

  // Resultado de uma operação na nuvem: mostra o erro ou o aviso de sucesso.
  const report = (outcome: { ok: true } | { ok: true; value: unknown } | { error: string }, success: string) => {
    if ("error" in outcome) {
      window.alert(outcome.error);
    } else {
      setStatus(success);
    }
  };
  const cloudAction = async (action: () => Promise<{ ok: true } | { ok: true; value: unknown } | { error: string }>, success: string) => {
    setBusy(true);
    try {
      report(await action(), success);
    } finally {
      setBusy(false);
    }
  };
  const currentUserLibrary = libraries.user.find((library) => library.id === userLibraryId) ?? null;

  // Com uma única biblioteca do usuário, ela já fica escolhida (renomear, exportar e excluir ficam à mão); se a
  // escolhida deixou de existir, volta para "todas".
  useEffect(() => {
    if (filter !== "usuario") {
      return;
    }

    if (userLibraryId !== "" && !libraries.user.some((library) => library.id === userLibraryId)) {
      setUserLibraryId("");
    } else if (userLibraryId === "" && libraries.user.length === 1) {
      setUserLibraryId(libraries.user[0]!.id);
    }
  }, [filter, libraries.user, userLibraryId]);

  useEffect(() => {
    if (filter === "nuvem" && cloudLibraryId !== "" && !cloud.libraries.some((entry) => entry.cloudId === cloudLibraryId)) {
      setCloudLibraryId("");
    }
  }, [filter, cloud.libraries, cloudLibraryId]);

  useEffect(() => {
    if (category !== "" && !categories.includes(category)) {
      setCategory("");
    }
  }, [categories, category]);

  const run = (block: LibraryBlock, insert: boolean, strategy: ImportConflictStrategy) => {
    const plan = insert ? cad.insertLibraryBlock(block, strategy) : cad.addLibraryBlock(block, strategy);
    const renamed = plan.renamed.length > 0 ? ` (renomeado: ${plan.renamed.map((item) => `${item.from} → ${item.to}`).join(", ")})` : "";

    setStatus(insert ? `Inserindo "${plan.blockName}"${renamed}. Clique no desenho; Esc termina.` : plan.add.length === 0 ? `"${plan.blockName}" já está no desenho.` : `"${plan.blockName}" adicionado ao desenho${renamed}.`);
  };

  // Conflito de nome (mesmo nome, conteúdo diferente no desenho) pergunta antes; sem conflito, segue direto.
  const request = (block: LibraryBlock, insert: boolean) => {
    const plan = planLibraryImport(cad.document.blocks, block, "rename");

    if (plan.conflict) {
      setConflict({ block, insert, names: plan.renamed.map((item) => item.from) });
      return;
    }

    run(block, insert, "rename");
  };


  return (
    <div className="cad-library">
      <div className="cad-library-search">
        <Search size={14} aria-hidden />
        <input
          className="cad-cloud-input"
          type="search"
          placeholder="Buscar blocos (ex.: válvula, tomada, M8)"
          aria-label="Buscar blocos na biblioteca"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>

      <div className="cad-library-chips" role="tablist" aria-label="Disciplinas">
        {FILTERS.map((item) => (
          <button key={item.id} type="button" role="tab" aria-selected={filter === item.id} className={filter === item.id ? "active" : ""} onClick={() => setFilter(item.id)}>
            {item.label}
          </button>
        ))}
      </div>

      <div className="cad-library-toolbar">
        <select className="cad-cloud-input" aria-label="Categoria" value={category} onChange={(event) => setCategory(event.target.value)}>
          <option value="">Todas as categorias</option>
          {categories.map((name) => <option key={name} value={name}>{name}</option>)}
        </select>
        <button type="button" className="cad-cloud-btn" title="Importar uma biblioteca de um arquivo (.json)" onClick={() => fileInput.current?.click()}>
          <Upload size={14} /> Importar
        </button>
        <button type="button" className="cad-cloud-btn" title="Migrar arquivos DXF (ou uma pasta) da biblioteca antiga para bibliotecas do CAD-WEB" data-testid="library-migrate-button" onClick={() => setMigrating(true)}>
          <FileInput size={14} /> Importar DWG/DXF
        </button>
        <input
          ref={fileInput}
          type="file"
          accept=".json,application/json"
          hidden
          data-testid="library-file-input"
          onChange={async (event) => {
            const file = event.target.files?.[0];
            event.target.value = "";

            if (file === undefined) {
              return;
            }

            const result = await importBlockLibraryFile(file, (library) => window.confirm(`Já existe uma biblioteca sua com o id "${library.id}". OK substitui; Cancelar importa como cópia.`));

            if ("error" in result) {
              window.alert(`Não foi possível importar a biblioteca: ${result.error}`);
              return;
            }

            setFilter("usuario");
            setUserLibraryId(result.library.id);
            setStatus(`Biblioteca "${result.library.name}" ${result.replaced ? "atualizada" : "importada"} (${result.library.blocks.length} blocos).`);
          }}
        />
      </div>

      {filter === "nuvem" && (
        <div className="cad-library-cloudbar" data-testid="cloud-library-bar">
          {cloud.status === "signedOut" && <div className="cad-library-empty">Entre na Nuvem (ícone da nuvem no topo) para ver as bibliotecas compartilhadas da empresa.</div>}
          {cloud.status === "forbidden" && <div className="cad-library-empty">Convidados não acessam as bibliotecas da empresa.</div>}
          {cloud.status === "error" && <div className="cad-library-empty" role="alert">Não foi possível carregar as bibliotecas: {cloud.error}</div>}
          {(cloud.status === "ready" || cloud.status === "loading") && (
            <div className="cad-library-toolbar">
              <select className="cad-cloud-input" aria-label="Biblioteca da nuvem" value={cloudLibraryId} onChange={(event) => setCloudLibraryId(event.target.value)}>
                <option value="">Todas as da empresa</option>
                {cloud.libraries.map((entry) => <option key={entry.cloudId} value={entry.cloudId}>{entry.file.name}{entry.visibility === "private" ? " (privada)" : ""}</option>)}
              </select>
              <button type="button" className="cad-cloud-btn" disabled={cloud.status === "loading"} title="Recarregar as bibliotecas da empresa" aria-label="Atualizar bibliotecas da nuvem" onClick={() => void refreshCloudLibraries()}>
                <RefreshCw size={14} />
              </button>
            </div>
          )}
          {cloud.skipped > 0 && <div className="cad-library-empty">{cloud.skipped} biblioteca(s) da nuvem com arquivo inválido foram ignoradas.</div>}
          {currentCloud !== null && (
            <div className="cad-library-toolbar">
              <span className="cad-library-owner" title={currentCloud.createdByEmail ?? "criador removido"}>
                {currentCloud.visibility === "private" ? <Lock size={12} /> : <Globe size={12} />} {currentCloud.createdByEmail ?? "criador removido"}
              </span>
              <button type="button" className="cad-cloud-btn" title="Copiar para as minhas bibliotecas (neste navegador)" aria-label="Copiar para Minhas" onClick={() => {
                const copy = copyCloudLibraryToUser(currentCloud);
                setFilter("usuario");
                setUserLibraryId(copy.id);
                setStatus(`Biblioteca "${copy.name}" copiada para as suas.`);
              }}><Copy size={14} /></button>
              <button type="button" className="cad-cloud-btn" title="Exportar a biblioteca para um arquivo" aria-label="Exportar biblioteca da nuvem" onClick={() => downloadBlockLibrary(currentCloud.file)}><Download size={14} /></button>
              {currentCloud.canEdit && (
                <>
                  <button type="button" className="cad-cloud-btn" disabled={busy} title="Renomear a biblioteca" aria-label="Renomear biblioteca da nuvem" onClick={() => {
                    const name = window.prompt("Novo nome da biblioteca", currentCloud.file.name);

                    if (name !== null) {
                      void cloudAction(() => renameCloudLibrary(currentCloud.cloudId, name), "Biblioteca renomeada.");
                    }
                  }}><Pencil size={14} /></button>
                  <button type="button" className="cad-cloud-btn" disabled={busy} title={currentCloud.visibility === "tenant" ? "Visível para a empresa: tornar privada" : "Privada: compartilhar com a empresa"} aria-label="Alterar visibilidade" onClick={() => {
                    const next: LibraryVisibility = currentCloud.visibility === "tenant" ? "private" : "tenant";
                    void cloudAction(() => setCloudLibraryVisibility(currentCloud.cloudId, next), next === "tenant" ? "Biblioteca compartilhada com a empresa." : "Biblioteca agora é privada.");
                  }}>{currentCloud.visibility === "tenant" ? <Globe size={14} /> : <Lock size={14} />}</button>
                  <button type="button" className="cad-cloud-btn" disabled={busy} title="Excluir a biblioteca da nuvem" aria-label="Excluir biblioteca da nuvem" onClick={() => {
                    if (window.confirm(`Excluir "${currentCloud.file.name}" da nuvem para toda a empresa? Os blocos já inseridos em desenhos não são afetados.`)) {
                      void cloudAction(() => deleteCloudLibrary(currentCloud.cloudId), "Biblioteca excluída da nuvem.");
                    }
                  }}><Trash2 size={14} /></button>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {filter === "usuario" && (
        <div className="cad-library-toolbar" data-testid="user-library-bar">
          <select className="cad-cloud-input" aria-label="Biblioteca do usuário" value={userLibraryId} onChange={(event) => setUserLibraryId(event.target.value)}>
            <option value="">Todas as minhas bibliotecas</option>
            {libraries.user.map((library) => <option key={library.id} value={library.id}>{library.name}</option>)}
          </select>
          <button
            type="button"
            className="cad-cloud-btn"
            disabled={currentUserLibrary === null}
            title="Renomear a biblioteca"
            onClick={() => {
              const name = currentUserLibrary === null ? null : window.prompt("Novo nome da biblioteca", currentUserLibrary.name);

              if (currentUserLibrary !== null && name !== null) {
                renameUserLibrary(currentUserLibrary.id, name);
              }
            }}
          >
            <Pencil size={14} />
          </button>
          <button type="button" className="cad-cloud-btn" disabled={currentUserLibrary === null} title="Exportar a biblioteca para um arquivo" onClick={() => currentUserLibrary !== null && downloadBlockLibrary(currentUserLibrary)}>
            <Download size={14} />
          </button>
          <button
            type="button"
            className="cad-cloud-btn"
            disabled={currentUserLibrary === null || cloud.status !== "ready"}
            title={cloud.status === "ready" ? "Publicar na nuvem (compartilhar com a empresa)" : "Entre na Nuvem para publicar"}
            aria-label="Publicar na nuvem"
            onClick={() => currentUserLibrary !== null && setPublishing(currentUserLibrary)}
          >
            <CloudUpload size={14} />
          </button>
          <button
            type="button"
            className="cad-cloud-btn"
            disabled={currentUserLibrary === null}
            title="Excluir a biblioteca"
            onClick={() => {
              if (currentUserLibrary !== null && window.confirm(`Excluir a biblioteca "${currentUserLibrary.name}" e seus ${currentUserLibrary.blocks.length} blocos? Os blocos já inseridos em desenhos não são afetados.`)) {
                deleteUserLibrary(currentUserLibrary.id);
                setUserLibraryId("");
              }
            }}
          >
            <Trash2 size={14} />
          </button>
        </div>
      )}

      <div className="cad-library-count" aria-live="polite">{results.length} bloco{results.length === 1 ? "" : "s"}{status !== "" && <> · {status}</>}</div>

      <div className="cad-library-grid" role="listbox" aria-label="Blocos da biblioteca">
        {results.length === 0 && (
          <div className="cad-library-empty">
            {filter === "nuvem" && cloud.status === "ready" && cloud.libraries.length === 0 ? (
              <>A empresa ainda não tem bibliotecas na nuvem. Publique uma das suas (aba <b>Minhas</b>) ou guarde um bloco do desenho na nuvem.</>
            ) : filter === "usuario" && libraries.user.length === 0 ? (
              <>Nenhuma biblioteca sua ainda. Na aba Blocks, use <b>Biblioteca</b> num bloco do desenho para guardá-lo, ou importe um arquivo.</>
            ) : (
              <>Nenhum bloco encontrado.</>
            )}
          </div>
        )}
        {results.map((entry) => (
          <button
            key={entryKey(entry)}
            type="button"
            role="option"
            aria-selected={selected !== null && entryKey(selected) === entryKey(entry)}
            data-testid="library-card"
            className={`cad-library-card ${selected !== null && entryKey(selected) === entryKey(entry) ? "selected" : ""}`}
            title={entry.block.description ?? entry.block.title}
            onClick={() => setSelectedKey(entryKey(entry))}
            onDoubleClick={() => request(entry.block, true)}
          >
            <Thumbnail block={entry.block} />
            <span className="cad-library-card-title">{entry.block.title}</span>
          </button>
        ))}
      </div>

      {selected !== null && (
        <div className="cad-library-detail" data-testid="library-detail">
          <div className="cad-library-detail-title">{selected.block.title}</div>
          <div className="cad-library-detail-meta">
            {disciplineLabel(selected.library.discipline)} · {selected.block.category} · {selected.library.name}
          </div>
          <div className="cad-library-detail-meta">
            Bloco <code>{selected.block.definition.name}</code> · {blockSizeText(selected.block, cad.document)}
            {attributeDefinitions(selected.block.definition.entities).length > 0 && ` · atributos: ${attributeDefinitions(selected.block.definition.entities).map(({ attribute }) => attribute.tag).join(", ")}`}
          </div>
          {selected.block.description !== undefined && <div className="cad-library-detail-text">{selected.block.description}</div>}
          {selected.block.tags.length > 0 && <div className="cad-library-detail-tags">{selected.block.tags.map((tag) => <span key={tag}>{tag}</span>)}</div>}
          <div className="cad-library-detail-actions">
            <button type="button" className="cad-cloud-btn primary" onClick={() => request(selected.block, true)} title="Adiciona o bloco ao desenho e ativa a inserção">
              <Plus size={14} /> Inserir
            </button>
            <button type="button" className="cad-cloud-btn" onClick={() => request(selected.block, false)} title="Só traz a definição para o painel Blocks, sem inserir">
              <FolderPlus size={14} /> Adicionar ao desenho
            </button>
            {isEditable(selected.library) && (
              <>
                <button type="button" className="cad-cloud-btn" onClick={() => setEditing(selected)} title="Editar título, categoria e etiquetas"><Pencil size={14} /></button>
                <button
                  type="button"
                  className="cad-cloud-btn"
                  title="Remover da biblioteca"
                  onClick={() => {
                    if (window.confirm(`Remover "${selected.block.title}" da biblioteca "${selected.library.name}"?`)) {
                      const shared = cloudByLibraryId.get(selected.library.id);

                      if (shared !== undefined) {
                        void cloudAction(() => removeBlockFromCloudLibrary(shared.cloudId, selected.block.id), "Bloco removido da biblioteca da nuvem.");
                      } else {
                        removeBlockFromUserLibrary(selected.library.id, selected.block.id);
                      }

                      setSelectedKey(null);
                    }
                  }}
                >
                  <Trash2 size={14} />
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {conflict !== null && (
        <Modal
          title="Já existe um bloco com este nome"
          onCancel={() => setConflict(null)}
          onSubmit={() => {
            run(conflict.block, conflict.insert, "rename");
            setConflict(null);
          }}
          actions={
            <>
              <button type="button" className="cad-cloud-btn" onClick={() => setConflict(null)}>Cancelar</button>
              <button
                type="button"
                className="cad-cloud-btn"
                onClick={() => {
                  run(conflict.block, conflict.insert, "reuse");
                  setConflict(null);
                }}
              >
                Usar o do desenho
              </button>
              <button type="submit" className="cad-cloud-btn primary" data-autofocus>Importar com novo nome</button>
            </>
          }
        >
          <p style={{ margin: 0, lineHeight: 1.5 }}>
            O desenho já tem {conflict.names.map((name) => `"${name}"`).join(", ")} com conteúdo diferente do da biblioteca. As inserções existentes não são alteradas:
            escolha importar a versão da biblioteca com um nome novo ou continuar com a definição que já está no desenho.
          </p>
        </Modal>
      )}

      {migrating && (
        <LibraryMigrateDialog
          onClose={(message, firstLibraryId) => {
            setMigrating(false);

            if (message !== null) {
              setFilter("usuario");
              setUserLibraryId(firstLibraryId ?? "");
              setStatus(message);
            }
          }}
        />
      )}

      {editing !== null && (
        <EditBlockDialog
          target={editing}
          shared={cloudByLibraryId.get(editing.library.id) ?? null}
          onSaved={(message) => message !== null && setStatus(message)}
          onClose={() => setEditing(null)}
        />
      )}
      {publishing !== null && (
        <PublishLibraryDialog
          library={publishing}
          onClose={(message) => {
            setPublishing(null);

            if (message !== null) {
              setStatus(message);
              setFilter("nuvem");
            }
          }}
        />
      )}
    </div>
  );
}

function EditBlockDialog({ target, shared, onSaved, onClose }: { target: Readonly<{ library: BlockLibrary; block: LibraryBlock }>; shared: CloudLibrary | null; onSaved(message: string | null): void; onClose(): void }) {
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState(target.block.title);
  const [description, setDescription] = useState(target.block.description ?? "");
  const [category, setCategory] = useState(target.block.category);
  const [tags, setTags] = useState(target.block.tags.join(", "));

  return (
    <Modal
      title="Editar bloco da biblioteca"
      onCancel={onClose}
      onSubmit={async () => {
        const changes = {
          title: title.trim() || target.block.title,
          category: category.trim() || target.block.category,
          tags: parseTags(tags),
          ...(description.trim() !== "" ? { description: description.trim() } : {})
        };

        if (shared === null) {
          updateUserLibraryBlock(target.library.id, target.block.id, changes);
          onClose();
          return;
        }

        setSaving(true);
        const outcome = await updateCloudLibraryBlock(shared.cloudId, target.block.id, changes);

        setSaving(false);

        if ("error" in outcome) {
          setError(outcome.error);
          return;
        }

        onSaved("Bloco atualizado na nuvem.");
        onClose();
      }}
      actions={
        <>
          <button type="button" className="cad-cloud-btn" onClick={onClose}>Cancelar</button>
          <button type="submit" className="cad-cloud-btn primary" disabled={saving}>Salvar</button>
        </>
      }
    >
      <BlockDetailsFields title={title} description={description} category={category} tags={tags} onTitle={setTitle} onDescription={setDescription} onCategory={setCategory} onTags={setTags} />
      {error !== "" && <div role="alert" style={{ color: "#f87171", fontSize: 12, marginTop: 8 }}>{error}</div>}
    </Modal>
  );
}

function BlockDetailsFields(props: {
  title: string;
  description: string;
  category: string;
  tags: string;
  onTitle(value: string): void;
  onDescription(value: string): void;
  onCategory(value: string): void;
  onTags(value: string): void;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <label className="cad-modal-field">Título
        <input className="cad-cloud-input" value={props.title} data-autofocus onChange={(event) => props.onTitle(event.target.value)} />
      </label>
      <label className="cad-modal-field">Categoria
        <input className="cad-cloud-input" value={props.category} onChange={(event) => props.onCategory(event.target.value)} />
      </label>
      <label className="cad-modal-field">Etiquetas (separadas por vírgula)
        <input className="cad-cloud-input" value={props.tags} onChange={(event) => props.onTags(event.target.value)} />
      </label>
      <label className="cad-modal-field">Descrição
        <textarea className="cad-cloud-input" rows={3} value={props.description} onChange={(event) => props.onDescription(event.target.value)} />
      </label>
    </div>
  );
}

/** Janela "Publicar na nuvem": compartilha uma biblioteca pessoal com a empresa (ou a guarda só para o próprio usuário). */
function PublishLibraryDialog({ library, onClose }: { library: BlockLibrary; onClose(message: string | null): void }) {
  const [visibility, setVisibility] = useState<LibraryVisibility>("tenant");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  return (
    <Modal
      title="Publicar biblioteca na nuvem"
      onCancel={() => onClose(null)}
      onSubmit={async () => {
        setSaving(true);
        const outcome = await publishUserLibrary(library, visibility);

        setSaving(false);

        if ("error" in outcome) {
          setError(outcome.error);
          return;
        }

        onClose(outcome.value.updated ? `Biblioteca "${library.name}" atualizada na nuvem.` : `Biblioteca "${library.name}" publicada na nuvem.`);
      }}
      actions={
        <>
          <button type="button" className="cad-cloud-btn" onClick={() => onClose(null)}>Cancelar</button>
          <button type="submit" className="cad-cloud-btn primary" disabled={saving}>Publicar</button>
        </>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ fontSize: 12, opacity: 0.75 }}>
          <b>{library.name}</b> · {library.blocks.length} bloco{library.blocks.length === 1 ? "" : "s"}. Se ela já foi publicada por você, a versão da nuvem é atualizada.
        </div>
        <label className="cad-modal-field">Quem pode ver
          <select className="cad-cloud-input" value={visibility} onChange={(event) => setVisibility(event.target.value as LibraryVisibility)}>
            <option value="tenant">Toda a empresa (somente leitura para os outros)</option>
            <option value="private">Só eu (e os administradores)</option>
          </select>
        </label>
        {error !== "" && <div role="alert" style={{ color: "#f87171", fontSize: 12 }}>{error}</div>}
      </div>
    </Modal>
  );
}

/** Janela "Guardar na biblioteca" aberta pelo painel Blocks: copia o bloco (com os aninhados) para uma biblioteca do usuário. */
export function SaveBlockToLibraryDialog({ document, blockName, onClose }: { document: CadDocument; blockName: string; onClose(message: string | null): void }) {
  const libraries = useBlockLibraries();
  const cloud = useCloudLibraries();
  const editableCloud = cloud.libraries.filter((entry) => entry.canEdit);
  const cloudAvailable = cloud.status === "ready";
  const [where, setWhere] = useState<"local" | "cloud">("local");
  const [cloudId, setCloudId] = useState<string>("");
  const [visibility, setVisibility] = useState<LibraryVisibility>("tenant");
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState(blockName);
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("Meus blocos");
  const [tags, setTags] = useState("");
  const [libraryId, setLibraryId] = useState<string>(libraries.user[0]?.id ?? "");
  const [newName, setNewName] = useState("Meus blocos");
  const [discipline, setDiscipline] = useState<LibraryDiscipline>("geral");
  const toCloud = where === "cloud";
  const creating = toCloud ? cloudId === "" : libraryId === "";
  const [error, setError] = useState("");

  return (
    <Modal
      title="Guardar bloco na biblioteca"
      onCancel={() => onClose(null)}
      onSubmit={async () => {
        if (toCloud) {
          const details = { title, description, category, tags: parseTags(tags) };

          setSaving(true);
          const outcome = creating
            ? await saveBlockToNewCloudLibrary(document, blockName, { ...details, libraryName: newName, discipline, visibility })
            : await saveBlockToCloudLibrary(cloudId, document, blockName, details);

          setSaving(false);

          if ("error" in outcome) {
            setError(outcome.error);
            return;
          }

          onClose(`"${outcome.value.block.title}" guardado na nuvem em "${outcome.value.library.file.name}".`);
          return;
        }

        const result = saveBlockToUserLibrary(document, blockName, {
          title,
          description,
          category,
          tags: parseTags(tags),
          libraryId: creating ? null : libraryId,
          ...(creating ? { newLibraryName: newName } : {}),
          discipline
        });

        if ("error" in result) {
          setError(result.error);
          return;
        }

        onClose(`"${result.block.title}" guardado em "${result.library.name}".`);
      }}
      actions={
        <>
          <button type="button" className="cad-cloud-btn" onClick={() => onClose(null)}>Cancelar</button>
          <button type="submit" className="cad-cloud-btn primary" disabled={saving}>Guardar</button>
        </>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ fontSize: 12, opacity: 0.75 }}>
          Bloco <b>{blockName}</b>
          {(document.blocks ?? []).length > 1 && " — os blocos aninhados que ele usa vão junto."}
        </div>
        <BlockDetailsFields title={title} description={description} category={category} tags={tags} onTitle={setTitle} onDescription={setDescription} onCategory={setCategory} onTags={setTags} />
        <label className="cad-modal-field">Onde guardar
          <select className="cad-cloud-input" aria-label="Onde guardar" value={where} onChange={(event) => {
            const next = event.target.value as "local" | "cloud";

            setWhere(next);

            if (next === "cloud" && cloudId === "" && editableCloud[0] !== undefined) {
              setCloudId(editableCloud[0].cloudId);
            }
          }}>
            <option value="local">Minhas bibliotecas (neste navegador)</option>
            <option value="cloud" disabled={!cloudAvailable}>{cloudAvailable ? "Nuvem (empresa)" : "Nuvem (entre na Nuvem para usar)"}</option>
          </select>
        </label>
        <label className="cad-modal-field">Biblioteca
          {toCloud ? (
            <select className="cad-cloud-input" aria-label="Biblioteca da nuvem" value={cloudId} onChange={(event) => setCloudId(event.target.value)}>
              {editableCloud.map((entry) => <option key={entry.cloudId} value={entry.cloudId}>{entry.file.name}</option>)}
              <option value="">Nova biblioteca…</option>
            </select>
          ) : (
            <select className="cad-cloud-input" value={libraryId} onChange={(event) => setLibraryId(event.target.value)}>
              {libraries.user.map((library) => <option key={library.id} value={library.id}>{library.name}</option>)}
              <option value="">Nova biblioteca…</option>
            </select>
          )}
        </label>
        {toCloud && creating && (
          <label className="cad-modal-field">Quem pode ver
            <select className="cad-cloud-input" value={visibility} onChange={(event) => setVisibility(event.target.value as LibraryVisibility)}>
              <option value="tenant">Toda a empresa</option>
              <option value="private">Só eu (e os administradores)</option>
            </select>
          </label>
        )}
        {creating && (
          <div className="cad-modal-grid">
            <label className="cad-modal-field">Nome da biblioteca
              <input className="cad-cloud-input" value={newName} onChange={(event) => setNewName(event.target.value)} />
            </label>
            <label className="cad-modal-field">Disciplina
              <select className="cad-cloud-input" value={discipline} onChange={(event) => setDiscipline(event.target.value as LibraryDiscipline)}>
                {LIBRARY_DISCIPLINES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
            </label>
          </div>
        )}
        {error !== "" && <div role="alert" style={{ color: "#f87171", fontSize: 12 }}>{error}</div>}
      </div>
    </Modal>
  );
}
