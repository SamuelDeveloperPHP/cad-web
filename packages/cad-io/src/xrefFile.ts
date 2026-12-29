import type { CadDocument } from "@cad-web/cad-core";
import { parseCadDocument, serializeCadDocument } from "./json";

/**
 * Arquivo de referência externa: o desenho de um DXF, DWG ou JSON, já convertido pelo app, em bytes que o repositório de
 * arquivos guarda por SHA-256 (no navegador e, para os colegas, na nuvem). É um cabeçalho fixo e o JSON nativo do
 * desenho. A API só confere o cabeçalho (`XREF_FILE_MAGIC`, o mesmo texto de `apps/api/.../imageFormat.ts`); nunca
 * interpreta o desenho.
 */

export const XREF_FILE_MAGIC = "CADWEB-XREF-FILE\n";

export const XREF_FILE_MAX_BYTES = 25 * 1024 * 1024;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const MAGIC_BYTES = encoder.encode(XREF_FILE_MAGIC);

/** O arquivo que representa o desenho. */
export function encodeXrefFile(document: CadDocument): Uint8Array {
  const body = encoder.encode(serializeCadDocument(document));
  const bytes = new Uint8Array(MAGIC_BYTES.length + body.length);

  bytes.set(MAGIC_BYTES, 0);
  bytes.set(body, MAGIC_BYTES.length);

  return bytes;
}

/** Os bytes têm o cabeçalho de um arquivo de referência externa? */
export function isXrefFile(bytes: Uint8Array): boolean {
  if (bytes.length <= MAGIC_BYTES.length) {
    return false;
  }

  for (let index = 0; index < MAGIC_BYTES.length; index += 1) {
    if (bytes[index] !== MAGIC_BYTES[index]) {
      return false;
    }
  }

  return true;
}

/** O desenho do arquivo; lança erro quando não é um arquivo de referência ou o desenho é inválido. */
export function decodeXrefFile(bytes: Uint8Array): CadDocument {
  if (!isXrefFile(bytes)) {
    throw new Error("O arquivo não é uma referência externa do NexoCAD.");
  }

  let text: string;

  try {
    text = decoder.decode(bytes.subarray(MAGIC_BYTES.length));
  } catch {
    throw new Error("O conteúdo da referência externa não é texto válido.");
  }

  return parseCadDocument(text);
}
