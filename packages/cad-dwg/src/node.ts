/** Carregamento do leitor de DWG no Node (testes e ferramentas de linha de comando). */
import { readFile } from "node:fs/promises";
import { initDwg } from "./index";

export async function loadDwgFromDisk(): Promise<void> {
  // O caminho vale tanto a partir de src/ quanto de dist/, que são vizinhos de wasm/.
  await initDwg(await readFile(new URL("../wasm/cad_dwg_bg.wasm", import.meta.url)));
}
