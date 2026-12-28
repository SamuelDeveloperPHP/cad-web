import { LIBRARY_DISCIPLINES, formatMigrationReport, type BlockLibrary, type LibraryDiscipline, type MigrationFileReport, type MigrationInput, type MigrationMode, type MigrationOptions, type MigrationResult, type MigrationUnit } from "@cad-web/cad-library";
import { useEffect, useRef, useState } from "react";
import type { LibraryVisibility } from "../../services/apiClient";
import { addMigratedLibraries } from "../../services/blockLibraryStore";
import { publishUserLibrary, useCloudLibraries } from "../../services/cloudLibraryStore";
import { readMigrationFiles, runLibraryMigration } from "../../services/libraryMigrate";
import { Modal } from "./CadBlockPanel";

const STATUS_LABEL: Readonly<Record<MigrationFileReport["status"], string>> = {
  migrated: "aviso",
  empty: "vazio",
  failed: "erro",
  "needs-conversion": "converter",
  ignored: "ignorado"
};

/**
 * Janela "Importar DWG/DXF": migra arquivos DWG e DXF (vários, ou uma pasta inteira) da biblioteca antiga da empresa
 * para bibliotecas JSON. Primeiro analisa e mostra o que será criado e o que deu problema; só então o usuário adiciona
 * às suas bibliotecas (e, se quiser, publica na nuvem).
 */
export function LibraryMigrateDialog({ onClose }: { onClose(message: string | null, firstLibraryId?: string): void }) {
  const cloud = useCloudLibraries();
  const filesInput = useRef<HTMLInputElement | null>(null);
  const folderInput = useRef<HTMLInputElement | null>(null);
  const [inputs, setInputs] = useState<ReadonlyArray<MigrationInput>>([]);
  const [mode, setMode] = useState<MigrationMode>("auto");
  const [grouping, setGrouping] = useState<"folder" | "single">("folder");
  const [libraryName, setLibraryName] = useState("");
  const [discipline, setDiscipline] = useState<string>("");
  const [unit, setUnit] = useState<MigrationUnit | "">("");
  const [overrideUnit, setOverrideUnit] = useState(false);
  const [replace, setReplace] = useState(true);
  const [publish, setPublish] = useState(false);
  const [visibility, setVisibility] = useState<LibraryVisibility>("tenant");
  const [result, setResult] = useState<MigrationResult | null>(null);
  const [stale, setStale] = useState(false);
  const [working, setWorking] = useState<"" | "reading" | "analyzing" | "saving">("");
  const [error, setError] = useState("");
  const canPublish = cloud.status === "ready";

  // Mudou uma opção depois da análise: o resultado mostrado já não vale.
  useEffect(() => {
    setStale(true);
  }, [mode, grouping, libraryName, discipline, unit, overrideUnit]);

  const options = (): MigrationOptions => ({
    mode,
    grouping,
    ...(libraryName.trim() !== "" ? { libraryName: libraryName.trim() } : {}),
    ...(discipline !== "" ? { discipline: discipline as LibraryDiscipline } : {}),
    ...(unit !== "" ? { assumeUnit: unit } : {}),
    ...(overrideUnit ? { forceUnit: unit === "" ? "mm" : unit } : {})
  });

  const pick = async (list: FileList | null): Promise<void> => {
    if (list === null || list.length === 0) {
      return;
    }

    setWorking("reading");
    setError("");
    setResult(null);

    try {
      const files = [...list].filter((file) => /\.(dxf|dwg)$/i.test(file.name));

      setInputs(await readMigrationFiles(files));
    } catch {
      setError("Não foi possível ler os arquivos escolhidos.");
    } finally {
      setWorking("");
    }
  };

  const analyze = async (): Promise<void> => {
    setWorking("analyzing");
    setError("");

    try {
      setResult(await runLibraryMigration(inputs, options()));
      setStale(false);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "A análise falhou.");
    } finally {
      setWorking("");
    }
  };

  const add = async (): Promise<void> => {
    if (result === null || result.libraries.length === 0) {
      return;
    }

    setWorking("saving");
    const added = addMigratedLibraries(result.libraries, replace);
    const failures: string[] = [];
    let published = 0;

    if (publish && canPublish) {
      for (const library of added) {
        const outcome = await publishUserLibrary(library as BlockLibrary, visibility);

        if ("error" in outcome) {
          failures.push(`${library.name}: ${outcome.error}`);
        } else {
          published += 1;
        }
      }
    }

    setWorking("");

    if (failures.length > 0) {
      setError(`Adicionadas às suas bibliotecas, mas não foi possível publicar: ${failures.join("; ")}`);
      return;
    }

    const blocks = added.reduce((sum, library) => sum + library.blocks.length, 0);

    onClose(`${added.length} biblioteca(s) migrada(s) com ${blocks} bloco(s)${published > 0 ? `; ${published} publicada(s) na nuvem` : ""}.`, added[0]?.id);
  };

  const problems = result?.report.files.filter((file) => file.status !== "migrated" || file.warnings.length > 0) ?? [];
  const busy = working !== "";

  return (
    <Modal
      title="Importar DWG/DXF para a biblioteca"
      onCancel={() => onClose(null)}
      onSubmit={() => (result !== null && !stale ? void add() : void analyze())}
      actions={
        <>
          <button type="button" className="cad-cloud-btn" onClick={() => onClose(null)}>Cancelar</button>
          <button type="button" className="cad-cloud-btn" disabled={busy || inputs.length === 0} onClick={() => void analyze()}>{result === null ? "Analisar" : "Analisar de novo"}</button>
          <button type="submit" className="cad-cloud-btn primary" disabled={busy || result === null || stale || result.libraries.length === 0}>Adicionar às minhas bibliotecas</button>
        </>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0, maxHeight: "70vh", overflow: "auto" }}>
        <div style={{ fontSize: 12, opacity: 0.8 }}>
          Escolha arquivos DWG ou DXF, ou uma pasta inteira. Cada pasta de primeiro nível vira uma biblioteca e as subpastas viram categorias. Se houver um .dwg e um .dxf com o mesmo nome, vale o DXF.
        </div>

        <div className="cad-library-toolbar">
          <button type="button" className="cad-cloud-btn" disabled={busy} onClick={() => filesInput.current?.click()}>Escolher arquivos…</button>
          <button type="button" className="cad-cloud-btn" disabled={busy} onClick={() => folderInput.current?.click()}>Escolher pasta…</button>
          <input ref={filesInput} type="file" multiple accept=".dxf,.dwg" hidden data-testid="migrate-files-input" onChange={(event) => { void pick(event.target.files); event.target.value = ""; }} />
          <input
            ref={folderInput}
            type="file"
            multiple
            hidden
            data-testid="migrate-folder-input"
            {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
            onChange={(event) => { void pick(event.target.files); event.target.value = ""; }}
          />
        </div>
        <div style={{ fontSize: 12 }} data-testid="migrate-count">
          {working === "reading" ? "Lendo arquivos…" : inputs.length === 0 ? "Nenhum arquivo escolhido." : `${inputs.length} arquivo(s) escolhido(s).`}
        </div>

        <label className="cad-modal-field">Cada arquivo é…
          <select className="cad-cloud-input" value={mode} onChange={(event) => setMode(event.target.value as MigrationMode)}>
            <option value="auto">Automático (blocos ou símbolo único)</option>
            <option value="blocks">Prancha: cada bloco é um símbolo</option>
            <option value="file">Símbolo único: o desenho vira um bloco</option>
          </select>
        </label>
        <label className="cad-modal-field">Bibliotecas
          <select className="cad-cloud-input" value={grouping} onChange={(event) => setGrouping(event.target.value as "folder" | "single")}>
            <option value="folder">Uma por pasta de primeiro nível</option>
            <option value="single">Tudo numa biblioteca só</option>
          </select>
        </label>
        <label className="cad-modal-field">Nome da biblioteca {grouping === "single" ? "" : "(arquivos fora de pastas)"}
          <input className="cad-cloud-input" value={libraryName} placeholder="Biblioteca migrada" onChange={(event) => setLibraryName(event.target.value)} />
        </label>
        <label className="cad-modal-field">Disciplina
          <select className="cad-cloud-input" value={discipline} onChange={(event) => setDiscipline(event.target.value)}>
            <option value="">Deduzir pelo nome das pastas</option>
            {LIBRARY_DISCIPLINES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        <label className="cad-modal-field">Unidade dos arquivos sem unidade declarada
          <select className="cad-cloud-input" value={unit} onChange={(event) => setUnit(event.target.value as MigrationUnit | "")}>
            <option value="">Milímetros (padrão do DXF)</option>
            <option value="cm">Centímetros</option>
            <option value="m">Metros</option>
            <option value="in">Polegadas</option>
          </select>
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
          <input type="checkbox" checked={overrideUnit} onChange={(event) => setOverrideUnit(event.target.checked)} />
          Usar essa unidade também nos arquivos que declaram outra
        </label>

        {error !== "" && <div role="alert" style={{ color: "#f87171", fontSize: 12 }}>{error}</div>}
        {working === "analyzing" && <div style={{ fontSize: 12 }}>Analisando…</div>}

        {result !== null && (
          <div data-testid="migrate-result" style={{ fontSize: 12, display: "flex", flexDirection: "column", gap: 6, opacity: stale ? 0.5 : 1 }}>
            {stale && <div>As opções mudaram: analise de novo para atualizar.</div>}
            <div>
              <b>{result.report.totals.blocks}</b> bloco(s) em <b>{result.libraries.length}</b> biblioteca(s) · {result.report.totals.migrated} arquivo(s) migrado(s)
              {result.report.totals.duplicates > 0 ? ` · ${result.report.totals.duplicates} duplicado(s) descartado(s)` : ""}
              {result.report.totals.renamed > 0 ? ` · ${result.report.totals.renamed} renomeado(s)` : ""}
            </div>
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {result.report.libraries.map((library) => (
                <li key={library.id}>{library.name} — {library.blocks} bloco(s), {library.categories} categoria(s)</li>
              ))}
            </ul>
            {problems.length > 0 && (
              <details data-testid="migrate-problems">
                <summary>{problems.length} arquivo(s) com atenção (veja antes de adicionar)</summary>
                <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
                  {problems.map((file) => (
                    <li key={file.path}>
                      [{STATUS_LABEL[file.status]}] {file.path}{file.message !== undefined ? ` — ${file.message}` : ""}
                      {file.warnings.map((warning) => <div key={warning} style={{ opacity: 0.8 }}>· {warning}</div>)}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <button type="button" className="cad-cloud-btn" onClick={() => void navigator.clipboard?.writeText(formatMigrationReport(result.report))}>Copiar relatório</button>
            <label><input type="checkbox" checked={replace} onChange={(event) => setReplace(event.target.checked)} /> Substituir minhas bibliotecas que vieram de uma migração anterior com o mesmo nome</label>
            <label title={canPublish ? "" : "Entre na Nuvem para publicar"}>
              <input type="checkbox" checked={publish} disabled={!canPublish} onChange={(event) => setPublish(event.target.checked)} /> Publicar também na nuvem
            </label>
            {publish && canPublish && (
              <select className="cad-cloud-input" aria-label="Quem pode ver" value={visibility} onChange={(event) => setVisibility(event.target.value as LibraryVisibility)}>
                <option value="tenant">Toda a empresa (somente leitura para os outros)</option>
                <option value="private">Só eu (e os administradores)</option>
              </select>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
