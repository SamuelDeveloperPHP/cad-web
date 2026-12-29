import { imageHashesInUse } from "@cad-web/cad-core";
import { useEffect, useMemo } from "react";
import { imageSync } from "../../services/imageSync";
import type { CadStore } from "../../state/useCadStore";

/**
 * Mantém os arquivos das imagens em dia com a nuvem enquanto um desenho da nuvem está aberto: quem pode editar envia
 * os que só este navegador tem; todos baixam os que o desenho usa e faltam aqui. Desenho só local não faz nada.
 */
export function useImageAssets(cad: CadStore): void {
  const hashes = useMemo(() => imageHashesInUse(cad.modelDocument), [cad.modelDocument]);
  // O texto evita refazer a rodada a cada edição que não mexe nas imagens.
  const hashKey = hashes.join(",");
  const drawingId = cad.cloudDrawing?.id ?? null;
  const canWrite = cad.cloudDrawing?.permissions.includes("drawing:write") ?? false;

  useEffect(() => {
    imageSync.update({ drawingId, canWrite, hashes: hashKey === "" ? [] : hashKey.split(",") });
  }, [drawingId, canWrite, hashKey]);
}
