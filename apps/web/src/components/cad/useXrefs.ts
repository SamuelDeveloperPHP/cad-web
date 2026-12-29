import type { CadXrefDefinition } from "@cad-web/cad-core";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { createCloudImageSync, xrefFileSync, type ImageSync } from "../../services/imageSync";
import { readXrefAutoReload, xrefManager } from "../../services/xrefs";
import type { CadStore } from "../../state/useCadStore";

const NO_XREFS: ReadonlyArray<CadXrefDefinition> = [];
// De quanto em quanto tempo a nuvem é consultada para saber se uma origem mudou (e ao voltar para a aba).
const CHECK_INTERVAL_MS = 30_000;

/**
 * Mantém as referências externas do desenho aberto: lê as origens (nuvem e arquivos deste navegador), confere de tempos
 * em tempos se alguma mudou, sobe e baixa os arquivos das referências por arquivo junto da nuvem e baixa as imagens que
 * as origens da nuvem usam. Sem referências não faz nada.
 */
export function useXrefs(cad: CadStore): void {
  const definitions = cad.modelDocument.xrefs ?? NO_XREFS;
  const drawingId = cad.cloudDrawing?.id ?? null;
  const canWrite = cad.cloudDrawing?.permissions.includes("drawing:write") ?? false;
  const snapshot = useSyncExternalStore(xrefManager.subscribe, xrefManager.snapshot);

  useEffect(() => {
    xrefManager.setAutoReload(readXrefAutoReload());
  }, []);

  useEffect(() => {
    xrefManager.update(drawingId, definitions);
  }, [drawingId, definitions]);

  const hasCloudSource = useMemo(() => definitions.some((xref) => xref.source.kind === "cloud" && xref.source.commitId === undefined && xref.unloaded !== true), [definitions]);

  useEffect(() => {
    if (!hasCloudSource) {
      return undefined;
    }

    const check = () => {
      if (document.visibilityState === "visible") {
        void xrefManager.checkForUpdates();
      }
    };
    const timer = window.setInterval(check, CHECK_INTERVAL_MS);

    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [hasCloudSource]);

  // Os arquivos das referências por arquivo acompanham o desenho da nuvem (quem edita envia, os outros baixam).
  const fileHashes = useMemo(
    () => definitions.flatMap((xref) => (xref.source.kind === "file" && xref.source.hash !== undefined ? [xref.source.hash] : [])).sort().join(","),
    [definitions]
  );

  useEffect(() => {
    xrefFileSync.update({ drawingId, canWrite, hashes: fileHashes === "" ? [] : fileHashes.split(",") });
  }, [drawingId, canWrite, fileHashes]);

  // As imagens das origens da nuvem vêm do desenho de origem (um sincronizador por origem, só para baixar).
  const imageSyncs = useRef(new Map<string, ImageSync>());

  useEffect(() => {
    const syncs = imageSyncs.current;
    const wanted = new Set(snapshot.imageSources.map((source) => source.drawingId));

    for (const source of snapshot.imageSources) {
      let sync = syncs.get(source.drawingId);

      if (sync === undefined) {
        sync = createCloudImageSync();
        syncs.set(source.drawingId, sync);
      }

      sync.update({ drawingId: source.drawingId, canWrite: false, hashes: source.hashes });
    }

    for (const [id, sync] of [...syncs]) {
      if (!wanted.has(id)) {
        sync.dispose();
        syncs.delete(id);
      }
    }
  }, [snapshot.imageSources]);

  useEffect(() => {
    const syncs = imageSyncs.current;

    return () => {
      syncs.forEach((sync) => sync.dispose());
      syncs.clear();
    };
  }, []);
}
