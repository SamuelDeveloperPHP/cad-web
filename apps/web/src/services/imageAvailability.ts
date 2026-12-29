import { listImageUsage, type CadDocument } from "@cad-web/cad-core";
import { listImageFileHashes } from "./imageFiles";

/**
 * Imagens do desenho cujo arquivo não está neste navegador: as que vieram sem arquivo (DXF/DWG) e as que têm hash mas
 * cujo conteúdo não foi guardado aqui (desenho aberto de um arquivo JSON). Só interessa sem nuvem: com um desenho da
 * nuvem aberto o sincronizador baixa o arquivo.
 */
export async function imagesWithoutLocalFile(document: CadDocument): Promise<number> {
  const usage = listImageUsage(document);

  if (usage.length === 0) {
    return 0;
  }

  const local = new Set(await listImageFileHashes());

  return usage.filter((item) => item.definition.hash === undefined || !local.has(item.definition.hash)).length;
}
