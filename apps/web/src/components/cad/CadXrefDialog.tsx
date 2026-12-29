import {
  AttachXrefCommand,
  BindXrefCommand,
  CompositeCommand,
  CreateEntityCommand,
  DetachXrefCommand,
  RenameXrefCommand,
  UpdateXrefCommand,
  countXrefReferences,
  planXrefBind,
  suggestXrefName,
  xrefNameError,
  xrefPlacementByGeoreference,
  type CadXrefDefinition,
  type XrefBindMode,
  type XrefSource
} from "@cad-web/cad-core";
import type { DxfUnitlessUnit } from "@cad-web/cad-io";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { api, getToken, type ApiBranch, type ApiCommitMeta, type ApiDrawingMeta, type ApiProject } from "../../services/apiClient";
import { provideXrefFiles, readXrefSourceFile, type XrefFileRead } from "../../services/xrefAttach";
import { describeXrefStatus, readXrefAutoReload, saveXrefAutoReload, xrefManager, type XrefInfo } from "../../services/xrefs";
import type { CadStore, XrefDialogMode } from "../../state/useCadStore";

type CadXrefDialogProps = Readonly<{
  cad: CadStore;
  mode: XrefDialogMode;
  onClose(): void;
}>;

const XREF_ACCEPT = ".dxf,.dwg,.json,application/json";
const UNIT_OPTIONS: ReadonlyArray<Readonly<{ value: "" | DxfUnitlessUnit; label: string }>> = [
  { value: "", label: "Como o arquivo declara" },
  { value: "mm", label: "Milímetros" },
  { value: "cm", label: "Centímetros" },
  { value: "dm", label: "Decímetros" },
  { value: "m", label: "Metros" },
  { value: "in", label: "Polegadas" },
  { value: "ft", label: "Pés" }
];

const newId = (prefix: string): string => `${prefix}_${typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}_${Math.floor(Math.random() * 1_000_000)}`}`;

type Tone = "ok" | "wait" | "bad";

function toneOf(info: XrefInfo | undefined): Tone {
  if (info === undefined || info.status === "loading") return "wait";
  if (info.status === "loaded") return info.outdated ? "wait" : "ok";
  if (info.status === "unloaded") return "wait";

  return "bad";
}

function describeSource(source: XrefSource): string {
  if (source.kind === "cloud") {
    return `Nuvem: ${source.name}${source.commitId !== undefined ? " (versão fixa)" : ""}`;
  }

  return `Arquivo: ${source.fileName}`;
}

// ---------------------------------------------------------------------------------------------------
// Escolha da origem

type SourceChoice = Readonly<{ source: XrefSource; suggestedName: string; notes: ReadonlyArray<string> }>;

// Desenhos da nuvem (de qualquer projeto a que a pessoa tenha acesso) e, opcionalmente, uma versão fixa (commit).
function CloudSourcePicker({ hostDrawingId, onChange }: Readonly<{ hostDrawingId: string | null; onChange(choice: SourceChoice | null): void }>) {
  const [projects, setProjects] = useState<ReadonlyArray<ApiProject>>([]);
  const [drawings, setDrawings] = useState<ReadonlyArray<ApiDrawingMeta>>([]);
  const [projectId, setProjectId] = useState("");
  const [drawingId, setDrawingId] = useState("");
  const [pinned, setPinned] = useState(false);
  const [branches, setBranches] = useState<ReadonlyArray<ApiBranch>>([]);
  const [branchId, setBranchId] = useState("");
  const [commits, setCommits] = useState<ReadonlyArray<ApiCommitMeta>>([]);
  const [commitId, setCommitId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const signedIn = getToken() !== null;

  const fail = (reason: unknown) => setError(reason instanceof Error ? reason.message : "Não foi possível consultar a nuvem.");

  useEffect(() => {
    if (!signedIn) return;

    let alive = true;

    api.listProjects().then((result) => alive && setProjects(result.projects), (reason) => alive && fail(reason));
    return () => {
      alive = false;
    };
  }, [signedIn]);

  useEffect(() => {
    setDrawings([]);
    setDrawingId("");

    if (projectId === "") return;

    let alive = true;

    api.listDrawings(projectId).then((result) => alive && setDrawings(result.drawings), (reason) => alive && fail(reason));
    return () => {
      alive = false;
    };
  }, [projectId]);

  useEffect(() => {
    setBranches([]);
    setBranchId("");
    setCommits([]);
    setCommitId("");

    if (!pinned || drawingId === "") return;

    let alive = true;

    api.listBranches(drawingId).then((result) => {
      if (!alive) return;

      setBranches(result.branches);
      setBranchId(result.branches.find((branch) => branch.name === "main")?.id ?? result.branches[0]?.id ?? "");
    }, (reason) => alive && fail(reason));

    return () => {
      alive = false;
    };
  }, [pinned, drawingId]);

  useEffect(() => {
    setCommits([]);
    setCommitId("");

    if (branchId === "") return;

    let alive = true;

    api.listBranchCommits(branchId).then((result) => {
      if (!alive) return;

      setCommits(result.commits);
      setCommitId(result.commits[0]?.id ?? "");
    }, (reason) => alive && fail(reason));

    return () => {
      alive = false;
    };
  }, [branchId]);

  useEffect(() => {
    const drawing = drawings.find((item) => item.id === drawingId);

    if (drawing === undefined || (pinned && commitId === "")) {
      onChange(null);
      return;
    }

    onChange({
      source: { kind: "cloud", drawingId: drawing.id, name: drawing.name, ...(pinned ? { commitId } : {}) },
      suggestedName: drawing.name,
      notes: []
    });
    // `onChange` troca a cada render do pai; só a escolha interessa.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawings, drawingId, pinned, commitId]);

  if (!signedIn) {
    return <p className="cad-dialog-hint" data-testid="xref-cloud-signin">Entre na sua conta (botão Nuvem) para usar um desenho da nuvem como referência.</p>;
  }

  return (
    <>
      <label>
        Projeto
        <select value={projectId} onChange={(event) => setProjectId(event.currentTarget.value)} data-testid="xref-project">
          <option value="">Escolha o projeto…</option>
          {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select>
      </label>
      <label>
        Desenho
        <select value={drawingId} disabled={projectId === ""} onChange={(event) => setDrawingId(event.currentTarget.value)} data-testid="xref-drawing">
          <option value="">Escolha o desenho…</option>
          {drawings.map((drawing) => (
            <option key={drawing.id} value={drawing.id} disabled={drawing.id === hostDrawingId}>
              {drawing.name}{drawing.id === hostDrawingId ? " (este desenho)" : ""}
            </option>
          ))}
        </select>
      </label>
      <label className="cad-xref-check">
        <input type="checkbox" checked={pinned} disabled={drawingId === ""} onChange={(event) => setPinned(event.currentTarget.checked)} data-testid="xref-pinned" />
        Fixar uma versão (commit): a referência não muda quando o desenho de origem mudar
      </label>
      {pinned && (
        <div className="cad-xref-pair">
          <label>
            Branch
            <select value={branchId} onChange={(event) => setBranchId(event.currentTarget.value)}>
              {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
            </select>
          </label>
          <label>
            Versão
            <select value={commitId} onChange={(event) => setCommitId(event.currentTarget.value)} data-testid="xref-commit">
              {commits.length === 0 && <option value="">Sem commits</option>}
              {commits.map((commit) => (
                <option key={commit.id} value={commit.id}>{new Date(commit.createdAt).toLocaleString("pt-BR")} — {commit.message}</option>
              ))}
            </select>
          </label>
        </div>
      )}
      {error !== null && <p className="cad-dialog-hint" role="alert">{error}</p>}
      <p className="cad-dialog-hint">Sem versão fixa, a referência acompanha o desenho de origem: o app avisa quando ele muda e você escolhe quando recarregar.</p>
    </>
  );
}

// Arquivo DXF, DWG ou JSON deste computador. O desenho convertido fica guardado neste navegador (e vai junto do desenho
// quando ele está na nuvem), então a referência não depende de a pessoa ainda ter o arquivo original.
function FileSourcePicker({ onChange }: Readonly<{ onChange(choice: SourceChoice | null): void }>) {
  const [unit, setUnit] = useState<"" | DxfUnitlessUnit>("");
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<XrefFileRead | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (file === null) {
      setResult(null);
      return;
    }

    let alive = true;

    setBusy(true);
    readXrefSourceFile(file, unit === "" ? undefined : unit).then((read) => {
      if (alive) {
        setResult(read);
        setBusy(false);
      }
    });

    return () => {
      alive = false;
    };
  }, [file, unit]);

  useEffect(() => {
    onChange(result?.ok === true ? { source: { kind: "file", fileName: result.fileName, hash: result.hash }, suggestedName: result.fileName, notes: result.notes } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);

  return (
    <>
      <label>
        Arquivo (DXF, DWG ou JSON do NexoCAD)
        <input type="file" accept={XREF_ACCEPT} data-testid="xref-file-input" onChange={(event) => setFile(event.currentTarget.files?.[0] ?? null)} />
      </label>
      <label>
        Unidade do desenho
        <select value={unit} onChange={(event) => setUnit(event.currentTarget.value as "" | DxfUnitlessUnit)}>
          {UNIT_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label>
      {busy && <p className="cad-dialog-hint" role="status">Lendo o arquivo…</p>}
      {result?.ok === false && <p className="cad-dialog-hint" role="alert">{result.message}</p>}
      {result?.ok === true && result.notes.map((note) => <p key={note} className="cad-dialog-hint" role="status">{note}</p>)}
      <p className="cad-dialog-hint">O desenho é convertido e guardado como está agora; para ver uma versão nova do arquivo, anexe-o de novo (Trocar origem).</p>
    </>
  );
}

// ---------------------------------------------------------------------------------------------------
// Anexar (ou trocar a origem de) uma referência

function AttachView({ cad, replacing, initialTab, canEdit, onBack, onClose }: Readonly<{
  cad: CadStore;
  replacing: CadXrefDefinition | null;
  initialTab: "cloud" | "file";
  canEdit: boolean;
  onBack(): void;
  onClose(): void;
}>) {
  const [tab, setTab] = useState<"cloud" | "file">(initialTab);
  const [choice, setChoice] = useState<SourceChoice | null>(null);
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [overlay, setOverlay] = useState(false);
  const [insertAfter, setInsertAfter] = useState(true);
  const document = cad.modelDocument;

  // O nome sugerido segue a origem escolhida, até a pessoa digitar o seu.
  useEffect(() => {
    if (replacing === null && !nameTouched && choice !== null) {
      setName(suggestXrefName(document, choice.suggestedName));
    }
  }, [choice, document, nameTouched, replacing]);

  useEffect(() => setChoice(null), [tab]);

  const nameError = replacing === null ? xrefNameError(document, name) : null;
  const ready = canEdit && choice !== null && nameError === null;

  const confirm = () => {
    if (choice === null) return;

    if (replacing !== null) {
      cad.executeCommand(new UpdateXrefCommand(replacing.id, { source: choice.source }));
      onBack();
      return;
    }

    const definition: CadXrefDefinition = { id: newId("xref"), name: name.trim(), source: choice.source, ...(overlay ? { overlay: true } : {}) };

    if (insertAfter) {
      cad.attachXrefAndInsert(definition);
      onClose();
    } else {
      cad.executeCommand(new AttachXrefCommand(definition));
      onBack();
    }
  };

  return (
    <>
      <h2 id="cad-xref-title">{replacing === null ? "Anexar referência externa" : `Trocar a origem de ${replacing.name}`}</h2>
      <div className="cad-xref-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "cloud"} className={tab === "cloud" ? "active" : ""} onClick={() => setTab("cloud")} data-testid="xref-tab-cloud">Desenho da nuvem</button>
        <button type="button" role="tab" aria-selected={tab === "file"} className={tab === "file" ? "active" : ""} onClick={() => setTab("file")} data-testid="xref-tab-file">Arquivo</button>
      </div>

      {tab === "cloud" ? <CloudSourcePicker hostDrawingId={cad.cloudDrawing?.id ?? null} onChange={setChoice} /> : <FileSourcePicker onChange={setChoice} />}

      {replacing === null && (
        <>
          <label>
            Nome da referência
            <input
              type="text"
              value={name}
              data-testid="xref-name"
              onChange={(event) => {
                setName(event.currentTarget.value);
                setNameTouched(true);
              }}
            />
          </label>
          {name !== "" && nameError !== null && <p className="cad-dialog-hint" role="alert">{nameError}</p>}
          <label className="cad-xref-check">
            <input type="radio" name="xref-kind" checked={!overlay} onChange={() => setOverlay(false)} />
            Anexo: continua aparecendo quando este desenho for usado como referência por outro
          </label>
          <label className="cad-xref-check">
            <input type="radio" name="xref-kind" checked={overlay} onChange={() => setOverlay(true)} data-testid="xref-overlay" />
            Sobreposição: some quando este desenho for usado como referência (evita referência circular)
          </label>
          <label className="cad-xref-check">
            <input type="checkbox" checked={insertAfter} onChange={(event) => setInsertAfter(event.currentTarget.checked)} data-testid="xref-insert-after" />
            Clicar no desenho para posicionar depois de anexar
          </label>
        </>
      )}
      {choice !== null && choice.notes.length > 0 && tab === "cloud" && choice.notes.map((note) => <p key={note} className="cad-dialog-hint">{note}</p>)}
      {!canEdit && <p className="cad-dialog-hint">Você só pode ler este desenho da nuvem: não é possível anexar referências.</p>}

      <div className="cad-dialog-actions">
        <button type="button" onClick={onBack}>Voltar</button>
        <button type="button" className="primary" disabled={!ready} onClick={confirm} data-testid="xref-confirm">
          {replacing === null ? "Anexar" : "Trocar origem"}
        </button>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------------------------------
// Lista

type Pending = Readonly<{ id: string; action: "detach" | "bind"; mode?: XrefBindMode }>;

function ListView({ cad, canEdit, onAttach, onReplace, onClose }: Readonly<{
  cad: CadStore;
  canEdit: boolean;
  onAttach(tab: "cloud" | "file"): void;
  onReplace(definition: CadXrefDefinition): void;
  onClose(): void;
}>) {
  const document = cad.modelDocument;
  const definitions = document.xrefs ?? [];
  const snapshot = useSyncExternalStore(xrefManager.subscribe, xrefManager.snapshot);
  const [autoReload, setAutoReload] = useState(readXrefAutoReload);
  const [pending, setPending] = useState<Pending | null>(null);
  const [renaming, setRenaming] = useState<Readonly<{ id: string; value: string }> | null>(null);
  const [notes, setNotes] = useState<ReadonlyArray<string>>([]);
  const [busy, setBusy] = useState(false);
  const filesInput = useRef<HTMLInputElement | null>(null);
  const folderInput = useRef<HTMLInputElement | null>(null);
  const replaceInput = useRef<HTMLInputElement | null>(null);
  const [fileTarget, setFileTarget] = useState<CadXrefDefinition | null>(null);
  const outdated = definitions.filter((definition) => snapshot.infos.get(definition.id)?.outdated === true).length;
  const missingFiles = useMemo(
    () => definitions.filter((definition) => definition.source.kind === "file" && snapshot.infos.get(definition.id)?.status === "missing"),
    [definitions, snapshot.infos]
  );
  const georeferenced = document.georeference !== undefined;

  useEffect(() => {
    const info = pending === null ? undefined : snapshot.infos.get(pending.id);

    if (pending !== null && info === undefined && !definitions.some((definition) => definition.id === pending.id)) {
      setPending(null);
    }
  }, [definitions, pending, snapshot.infos]);

  const provide = async (files: ReadonlyArray<File>) => {
    if (files.length === 0) return;

    setBusy(true);

    try {
      const match = await provideXrefFiles(files, definitions, (definition) => snapshot.infos.get(definition.id)?.status === "missing");
      const lines: string[] = [];

      if (match.updates.length > 0) {
        cad.executeCommand(new CompositeCommand(match.updates.map((update) => new UpdateXrefCommand(update.xrefId, { source: update.source })), "Provides external reference files."));
        lines.push(`${match.updates.length} referência(s) receberam o arquivo: ${match.updates.slice(0, 5).map((update) => update.fileName).join(", ")}${match.updates.length > 5 ? "…" : ""}.`);
      } else if (match.unused.length > 0) {
        lines.push(`Nenhum dos ${match.unused.length} arquivo(s) escolhido(s) tem o nome de uma referência faltando.`);
      }

      if (match.updates.length > 0 && match.unused.length > 0) {
        lines.push(`${match.unused.length} arquivo(s) escolhido(s) não correspondem a nenhuma referência faltando e foram ignorados.`);
      }

      match.rejected.forEach((item) => lines.push(item.message));
      setNotes(lines.length === 0 ? ["Nada a fazer."] : lines);
    } finally {
      setBusy(false);
    }
  };

  const provideOne = async (file: File, target: CadXrefDefinition) => {
    setBusy(true);

    try {
      const read = await readXrefSourceFile(file);

      if (read.ok) {
        cad.executeCommand(new UpdateXrefCommand(target.id, { source: { kind: "file", fileName: read.fileName, ...(target.source.kind === "file" && target.source.path !== undefined ? { path: target.source.path } : {}), hash: read.hash } }));
        setNotes([`"${target.name}" agora usa o arquivo ${read.fileName}.`, ...read.notes]);
      } else {
        setNotes([read.message]);
      }
    } finally {
      setBusy(false);
    }
  };

  const insertGeoreferenced = (definition: CadXrefDefinition) => {
    const content = snapshot.contents.get(definition.id);
    const placement = content === undefined ? null : xrefPlacementByGeoreference(document, content.document);

    if (placement === null) {
      setNotes(["Não deu para posicionar pela georreferência: o desenho e a origem precisam ter georreferência."]);
      return;
    }

    cad.executeCommand(new CreateEntityCommand({
      id: newId("block"),
      type: "block",
      layerId: document.activeLayerId,
      blockName: definition.name,
      position: placement.position,
      rotation: placement.rotation,
      scaleX: placement.scale,
      scaleY: placement.scale
    }));
    setNotes([`"${definition.name}" foi inserida nas coordenadas UTM da origem.`]);
  };

  const bind = (id: string, mode: XrefBindMode) => {
    const plan = planXrefBind(document, id, snapshot.contents, mode);

    if (plan === null) {
      setNotes(["A referência precisa estar carregada para ser incorporada."]);
    } else {
      cad.executeCommand(new BindXrefCommand(plan));
      setNotes([mode === "bind" ? "Referência incorporada: camadas e blocos entraram com o prefixo da referência." : "Referência incorporada: camadas e blocos foram juntados aos de mesmo nome."]);
    }

    setPending(null);
  };

  const commitRename = () => {
    if (renaming === null) return;

    const error = xrefNameError(document, renaming.value, renaming.id);

    if (error !== null) {
      setNotes([error]);
      return;
    }

    cad.executeCommand(new RenameXrefCommand(renaming.id, renaming.value.trim()));
    setRenaming(null);
  };

  return (
    <>
      <h2 id="cad-xref-title">Referências externas</h2>

      {definitions.length === 0 ? (
        <p className="cad-dialog-hint" data-testid="xref-empty">O desenho não tem referências externas. Anexe outro desenho (da nuvem ou um arquivo DXF, DWG ou JSON): ele aparece aqui como uma referência, sem ser copiado para este desenho.</p>
      ) : (
        <>
          {outdated > 0 && (
            <div className="cad-xref-banner" role="status" data-testid="xref-outdated">
              <span>{outdated} referência(s) foram alteradas na origem depois de lidas.</span>
              <button type="button" onClick={() => xrefManager.reload()} data-testid="xref-reload-all">Recarregar</button>
            </div>
          )}
          {missingFiles.length > 0 && (
            <p className="cad-dialog-hint" data-testid="xref-missing">
              {missingFiles.length} referência(s) por arquivo estão sem o desenho (o DXF/DWG guarda só o caminho original). Escolha os arquivos, ou a pasta onde estão: o nome do arquivo decide a quem cada um pertence.
            </p>
          )}
          <table className="cad-image-files-table cad-xref-table">
            <thead>
              <tr>
                <th>Referência</th>
                <th>Origem</th>
                <th>Tipo</th>
                <th>Usos</th>
                <th>Estado</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {definitions.map((definition) => {
                const info = snapshot.infos.get(definition.id);
                const loaded = info?.status === "loaded";
                const confirming = pending?.id === definition.id ? pending : null;
                const uses = countXrefReferences(document, definition);
                const canPlace = loaded && georeferenced && snapshot.contents.get(definition.id)?.document.georeference !== undefined;

                return (
                  <tr key={definition.id} data-testid={`xref-row-${definition.name}`}>
                    <td title={definition.id}>
                      {renaming?.id === definition.id ? (
                        <input
                          type="text"
                          value={renaming.value}
                          autoFocus
                          data-testid="xref-rename-input"
                          onChange={(event) => setRenaming({ id: definition.id, value: event.currentTarget.value })}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") commitRename();
                            if (event.key === "Escape") {
                              event.stopPropagation();
                              setRenaming(null);
                            }
                          }}
                        />
                      ) : definition.name}
                    </td>
                    <td title={definition.source.kind === "file" ? definition.source.path ?? definition.source.fileName : describeSource(definition.source)}>{describeSource(definition.source)}</td>
                    <td>{definition.overlay === true ? "Sobreposição" : "Anexo"}</td>
                    <td>{uses}</td>
                    <td className={`cad-image-status ${toneOf(info)}`} title={[info?.message, ...(info?.nestedIssues ?? [])].filter(Boolean).join("\n")}>
                      {info === undefined ? "Lendo…" : describeXrefStatus(info)}
                      {info?.message !== undefined && <div className="cad-xref-detail">{info.message}</div>}
                      {(info?.nestedIssues ?? []).length > 0 && <div className="cad-xref-detail">{info!.nestedIssues.length} aviso(s) nas referências da origem</div>}
                    </td>
                    <td className="cad-xref-actions">
                      {confirming?.action === "detach" ? (
                        <>
                          <span>Desanexar e apagar {uses} inserção(ões)?</span>
                          <button type="button" data-testid="xref-detach-confirm" onClick={() => { cad.executeCommand(new DetachXrefCommand(definition.id)); setPending(null); }}>Desanexar</button>
                          <button type="button" onClick={() => setPending(null)}>Cancelar</button>
                        </>
                      ) : confirming?.action === "bind" ? (
                        <>
                          <button type="button" data-testid="xref-bind-bind" title={`Camadas e blocos entram como ${definition.name}$0$nome`} onClick={() => bind(definition.id, "bind")}>Incorporar (com prefixo)</button>
                          <button type="button" data-testid="xref-bind-insert" title="Camadas e blocos se juntam aos de mesmo nome" onClick={() => bind(definition.id, "insert")}>Incorporar (juntar)</button>
                          <button type="button" onClick={() => setPending(null)}>Cancelar</button>
                        </>
                      ) : (
                        <>
                          <button type="button" disabled={!canEdit || !loaded} onClick={() => { cad.startBlockInsert(definition.name); onClose(); }} title="Posicionar uma nova inserção clicando no desenho">Inserir</button>
                          {canPlace && <button type="button" disabled={!canEdit} onClick={() => insertGeoreferenced(definition)} title="Insere nas coordenadas UTM da origem">Georreferenciada</button>}
                          {definition.source.kind === "file" && info?.status === "missing" && (
                            <button type="button" disabled={busy || !canEdit} onClick={() => { setFileTarget(definition); replaceInput.current?.click(); }}>Escolher arquivo…</button>
                          )}
                          <button type="button" disabled={!canEdit || definition.unloaded !== true && info?.status === "loading"} onClick={() => cad.executeCommand(new UpdateXrefCommand(definition.id, { unloaded: definition.unloaded !== true }))}>
                            {definition.unloaded === true ? "Carregar" : "Descarregar"}
                          </button>
                          <button type="button" disabled={definition.unloaded === true} onClick={() => xrefManager.reload(definition.id)} title={definition.source.kind === "cloud" && definition.source.commitId !== undefined ? "A versão fixa não muda; recarregar só tenta de novo" : "Lê a origem de novo"}>Recarregar</button>
                          <button type="button" disabled={!canEdit} onClick={() => setRenaming({ id: definition.id, value: definition.name })}>Renomear</button>
                          <button type="button" disabled={!canEdit} onClick={() => onReplace(definition)}>Trocar origem…</button>
                          <button type="button" disabled={!canEdit} onClick={() => cad.executeCommand(new UpdateXrefCommand(definition.id, { overlay: definition.overlay !== true }))}>
                            {definition.overlay === true ? "Tornar anexo" : "Tornar sobreposição"}
                          </button>
                          <button type="button" disabled={!canEdit || !loaded} onClick={() => setPending({ id: definition.id, action: "bind" })}>Incorporar…</button>
                          <button type="button" disabled={!canEdit} onClick={() => setPending({ id: definition.id, action: "detach" })}>Desanexar…</button>
                        </>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}

      {notes.map((note) => <p key={note} className="cad-dialog-hint" role="status">{note}</p>)}
      {!canEdit && <p className="cad-dialog-hint">Você só pode ler este desenho da nuvem: as referências não podem ser alteradas.</p>}

      <label className="cad-xref-check">
        <input
          type="checkbox"
          checked={autoReload}
          data-testid="xref-auto-reload"
          onChange={(event) => {
            setAutoReload(event.currentTarget.checked);
            saveXrefAutoReload(event.currentTarget.checked);
          }}
        />
        Recarregar sozinho quando a origem mudar na nuvem
      </label>

      <div className="cad-dialog-actions">
        {missingFiles.length > 0 && (
          <>
            <button type="button" disabled={busy || !canEdit} onClick={() => folderInput.current?.click()}>Escolher pasta…</button>
            <button type="button" disabled={busy || !canEdit} onClick={() => filesInput.current?.click()} data-testid="xref-provide-files">Escolher arquivos…</button>
          </>
        )}
        <button type="button" disabled={!canEdit} onClick={() => onAttach("file")} data-testid="xref-attach-file">Anexar arquivo…</button>
        <button type="button" className="primary" disabled={!canEdit} onClick={() => onAttach("cloud")} data-testid="xref-attach-cloud">Anexar da nuvem…</button>
        <button type="button" onClick={onClose}>Fechar</button>
      </div>

      <input
        ref={filesInput}
        className="hidden-input"
        type="file"
        multiple
        accept={XREF_ACCEPT}
        data-testid="xref-files-input"
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          void provide(files);
        }}
      />
      <input
        ref={folderInput}
        className="hidden-input"
        type="file"
        multiple
        {...{ webkitdirectory: "" }}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          void provide(files);
        }}
      />
      <input
        ref={replaceInput}
        className="hidden-input"
        type="file"
        accept={XREF_ACCEPT}
        data-testid="xref-file-one-input"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          const target = fileTarget;
          event.currentTarget.value = "";
          setFileTarget(null);

          if (file !== undefined && target !== null) void provideOne(file, target);
        }}
      />
    </>
  );
}

// Gerenciador das referências externas (XREF do AutoCAD): anexar da nuvem ou de um arquivo, ver o estado de cada uma,
// recarregar quando a origem muda, descarregar, trocar a origem, incorporar ao desenho ou desanexar.
export function CadXrefDialog({ cad, mode, onClose }: CadXrefDialogProps) {
  const [view, setView] = useState<Readonly<{ kind: "list" } | { kind: "attach"; tab: "cloud" | "file"; replacing: CadXrefDefinition | null }>>(
    mode === "attach" ? { kind: "attach", tab: "cloud", replacing: null } : { kind: "list" }
  );
  const canEdit = cad.cloudDrawing === null || cad.cloudDrawing.permissions.includes("drawing:write");

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;

      if (view.kind === "attach") setView({ kind: "list" });
      else onClose();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose, view.kind]);

  return (
    <div className="cad-dialog-backdrop" role="presentation">
      <div className="cad-dialog cad-image-files cad-xref-dialog" role="dialog" aria-modal="true" aria-labelledby="cad-xref-title" data-testid="xref-dialog">
        {view.kind === "list" ? (
          <ListView
            cad={cad}
            canEdit={canEdit}
            onClose={onClose}
            onAttach={(tab) => setView({ kind: "attach", tab, replacing: null })}
            onReplace={(definition) => setView({ kind: "attach", tab: definition.source.kind === "cloud" ? "cloud" : "file", replacing: definition })}
          />
        ) : (
          <AttachView cad={cad} replacing={view.replacing} initialTab={view.tab} canEdit={canEdit} onBack={() => setView({ kind: "list" })} onClose={onClose} />
        )}
      </div>
    </div>
  );
}
