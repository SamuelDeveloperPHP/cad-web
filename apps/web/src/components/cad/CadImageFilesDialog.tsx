import { PurgeUnusedImagesCommand, UpsertImageDefinitionsCommand, listImageUsage, type CadImageDefinition, type ImageUsage } from "@cad-web/cad-core";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { provideImageFiles, replaceImageFile } from "../../services/imageAttach";
import { listImageFileHashes, onImageFilesChange } from "../../services/imageFiles";
import { imageSync } from "../../services/imageSync";
import type { CadStore } from "../../state/useCadStore";

type CadImageFilesDialogProps = Readonly<{
  cad: CadStore;
  onClose(): void;
}>;

const IMAGE_ACCEPT = "image/jpeg,image/png,image/gif,image/bmp,image/webp,.jpg,.jpeg,.png,.gif,.bmp,.webp";

const formatBytes = (bytes: number | undefined): string => {
  if (bytes === undefined) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toLocaleString("pt-BR", { maximumFractionDigits: 0 })} KB`;

  return `${(bytes / 1048576).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} MB`;
};

type Status = Readonly<{ label: string; tone: "ok" | "wait" | "bad" }>;

function statusOf(usage: ImageUsage, local: ReadonlySet<string>, waiting: ReadonlySet<string>, failed: ReadonlyMap<string, string>, cloud: boolean): Status {
  const { hash } = usage.definition;

  if (hash === undefined) return { label: "Sem arquivo — escolha o arquivo", tone: "bad" };
  if (local.has(hash)) return { label: "Neste navegador", tone: "ok" };
  if (failed.has(hash)) return { label: failed.get(hash)!, tone: "bad" };
  // Sem nuvem não há de onde baixar: o arquivo só entra se a pessoa o escolher.
  if (!cloud) return { label: "Arquivo não está neste navegador — escolha-o", tone: "bad" };
  if (waiting.has(hash)) return { label: "Esperando o arquivo na nuvem", tone: "wait" };

  return { label: "Baixando da nuvem…", tone: "wait" };
}

// Arquivos de imagem do desenho: o que está faltando (DXF/DWG trazem só o caminho original), trocar o arquivo e
// limpar o que nenhuma imagem usa mais. Arquivos soltos ou uma pasta inteira são casados pelo nome do arquivo.
export function CadImageFilesDialog({ cad, onClose }: CadImageFilesDialogProps) {
  const usage = useMemo(() => listImageUsage(cad.modelDocument), [cad.modelDocument]);
  const [local, setLocal] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState<ReadonlyArray<string>>([]);
  const [replacing, setReplacing] = useState<CadImageDefinition | null>(null);
  const filesInput = useRef<HTMLInputElement | null>(null);
  const folderInput = useRef<HTMLInputElement | null>(null);
  const replaceInput = useRef<HTMLInputElement | null>(null);
  const sync = useSyncExternalStore(imageSync.subscribe, imageSync.snapshot);
  const waiting = useMemo(() => new Set(sync.waiting), [sync.waiting]);
  const failed = useMemo(() => new Map(sync.failed.map((item) => [item.hash, item.message])), [sync.failed]);
  const canEdit = cad.cloudDrawing === null || cad.cloudDrawing.permissions.includes("drawing:write");
  const cloud = cad.cloudDrawing !== null;
  // Esperam o arquivo: as sem arquivo e, sem nuvem, as que têm hash mas não o conteúdo neste navegador.
  const needsFile = (definition: CadImageDefinition) => definition.hash === undefined || (!cloud && !local.has(definition.hash));
  const missing = usage.filter((item) => needsFile(item.definition)).length;
  const unused = usage.filter((item) => item.uses === 0).length;

  useEffect(() => {
    let alive = true;
    const refresh = () => void listImageFileHashes().then((hashes) => alive && setLocal(new Set(hashes)));

    refresh();
    const stop = onImageFilesChange(refresh);

    return () => {
      alive = false;
      stop();
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const provide = async (files: ReadonlyArray<File>) => {
    if (files.length === 0) return;

    setBusy(true);

    try {
      const result = await provideImageFiles(files, cad.modelDocument.images ?? [], undefined, needsFile);
      const lines: string[] = [];

      if (result.definitions.length > 0) {
        cad.executeCommand(new UpsertImageDefinitionsCommand(result.definitions));
        lines.push(`${result.definitions.length} imagem(ns) receberam o arquivo: ${result.matched.slice(0, 5).join(", ")}${result.matched.length > 5 ? "…" : ""}.`);
      }

      if (result.unused.length > 0 && result.definitions.length === 0) {
        lines.push(`Nenhum dos ${result.unused.length} arquivo(s) escolhido(s) tem o nome de uma imagem faltante.`);
      } else if (result.unused.length > 0) {
        lines.push(`${result.unused.length} arquivo(s) escolhido(s) não correspondem a nenhuma imagem faltante e foram ignorados.`);
      }

      result.rejected.forEach((item) => lines.push(`${item.name}: ${item.message}`));
      setNotes(lines.length === 0 ? ["Nada a fazer."] : lines);
    } finally {
      setBusy(false);
    }
  };

  const replace = async (file: File) => {
    const target = replacing;
    setReplacing(null);

    if (target === null) return;

    setBusy(true);

    try {
      const result = await replaceImageFile(file, target);

      if (result.ok) {
        cad.executeCommand(new UpsertImageDefinitionsCommand([result.definition]));
        setNotes([`"${target.name}" agora usa o arquivo ${file.name}.`]);
      } else {
        setNotes([result.message]);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="cad-dialog-backdrop" role="presentation">
      <div className="cad-dialog cad-image-files" role="dialog" aria-modal="true" aria-labelledby="cad-image-files-title">
        <h2 id="cad-image-files-title">Imagens do desenho</h2>

        {usage.length === 0 ? (
          <p className="cad-dialog-hint">O desenho não tem imagens. Use Inserir → Imagem para trazer um arquivo (JPEG, PNG, GIF, BMP ou WebP).</p>
        ) : (
          <>
            {missing > 0 && (
              <p className="cad-dialog-hint" data-testid="image-files-missing">
                {missing} imagem(ns) sem o arquivo neste navegador (o DXF/DWG guarda só o caminho original). Escolha os arquivos, ou a pasta onde estão: o nome do arquivo decide a quem cada um pertence.
              </p>
            )}
            <table className="cad-image-files-table">
              <thead>
                <tr>
                  <th>Imagem</th>
                  <th>Pixels</th>
                  <th>Arquivo</th>
                  <th>Usos</th>
                  <th>Estado</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {usage.map((item) => {
                  const status = statusOf(item, local, waiting, failed, cloud);

                  return (
                    <tr key={item.definition.id}>
                      <td title={item.definition.path ?? item.definition.name}>{item.definition.name}</td>
                      <td>{item.definition.width !== undefined ? `${item.definition.width} × ${item.definition.height}` : "—"}</td>
                      <td>{formatBytes(item.definition.bytes)}</td>
                      <td>{item.uses}</td>
                      <td className={`cad-image-status ${status.tone}`}>{status.label}</td>
                      <td>
                        <button type="button" disabled={busy || !canEdit} onClick={() => { setReplacing(item.definition); replaceInput.current?.click(); }}>
                          {needsFile(item.definition) ? "Escolher…" : "Trocar…"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </>
        )}

        {notes.map((note) => <p key={note} className="cad-dialog-hint" role="status">{note}</p>)}
        {!canEdit && <p className="cad-dialog-hint">Você só pode ler este desenho da nuvem: o arquivo não pode ser trocado.</p>}

        <div className="cad-dialog-actions">
          {(waiting.size > 0 || failed.size > 0) && <button type="button" onClick={() => imageSync.retry()}>Tentar de novo</button>}
          <button type="button" disabled={busy || !canEdit || unused === 0} onClick={() => cad.executeCommand(new PurgeUnusedImagesCommand())} title="Remove da lista as imagens que nenhum objeto usa">
            Limpar não usadas{unused > 0 ? ` (${unused})` : ""}
          </button>
          <button type="button" disabled={busy || !canEdit || missing === 0} onClick={() => folderInput.current?.click()}>Escolher pasta…</button>
          <button type="button" className={missing > 0 ? "primary" : ""} disabled={busy || !canEdit || missing === 0} onClick={() => filesInput.current?.click()}>Escolher arquivos…</button>
          <button type="button" onClick={onClose}>Fechar</button>
        </div>

        <input
          ref={filesInput}
          className="hidden-input"
          type="file"
          multiple
          accept={IMAGE_ACCEPT}
          data-testid="image-files-input"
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
          accept={IMAGE_ACCEPT}
          data-testid="image-replace-input"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";

            if (file !== undefined) void replace(file);
            else setReplacing(null);
          }}
        />
      </div>
    </div>
  );
}
