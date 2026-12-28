/**
 * Abertura de DWG: converte o arquivo em DXF com o acadrust (Rust) compilado para WebAssembly. O DXF resultante
 * segue para o importador do @cad-web/cad-io; este pacote não conhece o documento CAD.
 *
 * O binário (cerca de 4,5 MB) só é baixado na primeira conversão. A conversão é síncrona e pesada: no navegador,
 * deve rodar em um Web Worker.
 */
import initWasm, { __wbg_reset_state, convert } from "../wasm/cad_dwg.js";

export class DwgConversionError extends Error {
  override readonly name = "DwgConversionError";
}

export type DwgConversion = Readonly<{
  // DXF ASCII pronto para o importador.
  dxf: Uint8Array;
  // Código gravado no arquivo ("AC1009", "AC1021"...) e a versão do AutoCAD correspondente.
  version: string;
  release: string;
  // O que a biblioteca não conseguiu ler.
  warnings: ReadonlyArray<string>;
}>;

export type DwgWasmSource = BufferSource | WebAssembly.Module | URL | Response;

const RELEASES: Readonly<Record<string, string>> = {
  AC1006: "R10",
  AC1009: "R11/R12",
  AC1012: "R13",
  AC1014: "R14",
  AC1015: "2000-2002",
  AC1018: "2004-2006",
  AC1021: "2007-2009",
  AC1024: "2010-2012",
  AC1027: "2013-2017",
  AC1032: "2018 or later"
};

/** Código de versão dos primeiros bytes de um DWG ("AC1021", "AC1.50"...), ou null quando o arquivo não é um DWG. */
export function readDwgVersion(bytes: Uint8Array): string | null {
  const signature = String.fromCharCode(...bytes.subarray(0, 6));
  return /^AC(10\d\d|[12]\.\d\d)/.test(signature) ? signature : null;
}

export function isDwg(bytes: Uint8Array): boolean {
  return readDwgVersion(bytes) !== null;
}

let loading: Promise<unknown> | null = null;

/**
 * Carrega o WebAssembly. No navegador não é preciso informar nada: o arquivo é buscado ao lado do código. No Node
 * (testes e linha de comando), que não busca arquivos locais, use loadDwgFromDisk de "@cad-web/cad-dwg/node".
 */
export function initDwg(source?: DwgWasmSource): Promise<void> {
  loading ??= initWasm(source === undefined ? undefined : { module_or_path: source }).catch((error: unknown) => {
    loading = null;
    throw new DwgConversionError(`O leitor de DWG não pôde ser carregado: ${describe(error)}`);
  });

  return loading.then(() => undefined);
}

export async function convertDwgToDxf(bytes: Uint8Array): Promise<DwgConversion> {
  const version = readDwgVersion(bytes);

  if (version === null) {
    throw new DwgConversionError("Este não é um arquivo DWG.");
  }

  const release = RELEASES[version] ?? version;
  await initDwg();

  try {
    const result = convert(bytes);

    try {
      return { dxf: result.takeDxf(), version, release, warnings: result.warnings };
    } finally {
      result.free();
    }
  } catch (error) {
    // Uma falha fatal (panic ou estouro de pilha) deixa a instância inconsistente: ela é recriada para que o
    // próximo arquivo de um lote não seja afetado.
    if (error instanceof WebAssembly.RuntimeError || error instanceof RangeError) {
      __wbg_reset_state();
    }

    throw new DwgConversionError(`O arquivo DWG (AutoCAD ${release}) não pôde ser lido. Ele pode estar danificado ou usar algo ainda sem suporte; salvá-lo como DXF no CAD que o criou costuma resolver. Detalhe: ${describe(error)}`);
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
