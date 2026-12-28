import { imageNameKey, type CadImageDefinition } from "@cad-web/cad-core";
import { measureImage } from "./imageDecode";
import { storeImageFile } from "./imageFiles";

/**
 * Traz arquivos de imagem ao desenho: guarda os bytes no repositório local (por SHA-256) e monta a definição que o
 * documento guarda (nome, formato, tamanho, hash e pixels). Também casa arquivos soltos com as definições que vieram sem
 * o arquivo (DXF/DWG guardam só o caminho original), pelo nome do arquivo.
 */

/** Acima disto o navegador não tenta (uma imagem de centenas de MB decodificada ocupa gigabytes). */
export const MAX_IMAGE_FILE_BYTES = 200 * 1024 * 1024;

export type ImageAttachDeps = Readonly<{
  store: typeof storeImageFile;
  measure: typeof measureImage;
}>;

const DEFAULT_DEPS: ImageAttachDeps = { store: storeImageFile, measure: measureImage };

export type PreparedImage =
  | Readonly<{ ok: true; definition: CadImageDefinition; isNew: boolean }>
  | Readonly<{ ok: false; message: string }>;

// Bytes do arquivo, ou a mensagem do motivo de recusa.
async function readFile(file: Blob & { name?: string }): Promise<Uint8Array | string> {
  if (file.size > MAX_IMAGE_FILE_BYTES) {
    return `O arquivo é grande demais (${Math.round(file.size / 1048576)} MB; o limite é ${MAX_IMAGE_FILE_BYTES / 1048576} MB).`;
  }

  return new Uint8Array(await file.arrayBuffer());
}

async function describeFile(file: Blob & { name: string }, deps: ImageAttachDeps): Promise<Readonly<{ ok: true; fields: Omit<CadImageDefinition, "id" | "name" | "path"> }> | Readonly<{ ok: false; message: string }>> {
  const bytes = await readFile(file);

  if (typeof bytes === "string") {
    return { ok: false, message: bytes };
  }

  const stored = await deps.store(bytes);

  if (stored === null) {
    return { ok: false, message: `"${file.name}" não é uma imagem aceita (JPEG, PNG, GIF, BMP ou WebP). Converta TIFF, JPEG 2000 e outros formatos antes.` };
  }

  const size = await deps.measure(bytes, stored.format);

  if (size === null) {
    return { ok: false, message: `O navegador não conseguiu abrir "${file.name}". O arquivo pode estar corrompido.` };
  }

  return { ok: true, fields: { hash: stored.hash, format: stored.format, bytes: stored.size, width: size.width, height: size.height } };
}

/** Prepara um arquivo escolhido pelo usuário para inserir: reaproveita a definição que já tem o mesmo conteúdo. */
export async function prepareImageFile(
  file: Blob & { name: string },
  existing: ReadonlyArray<CadImageDefinition>,
  newId: () => string,
  deps: ImageAttachDeps = DEFAULT_DEPS
): Promise<PreparedImage> {
  const described = await describeFile(file, deps);

  if (!described.ok) {
    return described;
  }

  const same = existing.find((definition) => definition.hash === described.fields.hash);

  if (same !== undefined) {
    return { ok: true, definition: same.width !== undefined && same.height !== undefined ? same : { ...same, ...described.fields }, isNew: same.width === undefined || same.height === undefined };
  }

  return { ok: true, definition: { id: newId(), name: file.name, ...described.fields }, isNew: true };
}

export type ProvideResult = Readonly<{
  /** Definições atualizadas (com o arquivo), prontas para um único comando. */
  definitions: ReadonlyArray<CadImageDefinition>;
  /** Definições que receberam o arquivo, pelo nome. */
  matched: ReadonlyArray<string>;
  /** Nomes de arquivos fornecidos que não correspondem a nenhuma imagem faltante. */
  unused: ReadonlyArray<string>;
  /** Arquivos que casaram mas não puderam ser usados, com o motivo. */
  rejected: ReadonlyArray<Readonly<{ name: string; message: string }>>;
}>;

/**
 * Casa os arquivos escolhidos com as definições sem arquivo pelo nome (o caminho do DXF/DWG pode ser de outra máquina,
 * então só o nome do arquivo conta, sem diferenciar maiúsculas). Vários arquivos podem alimentar a mesma definição só
 * uma vez: vale o primeiro que o navegador abrir.
 */
export async function provideImageFiles(
  files: ReadonlyArray<Blob & { name: string }>,
  definitions: ReadonlyArray<CadImageDefinition>,
  deps: ImageAttachDeps = DEFAULT_DEPS,
  // Quais definições esperam um arquivo: por padrão as que vieram sem ele; a janela inclui as que têm hash mas cujo
  // arquivo não está neste navegador (desenho aberto de um arquivo JSON, sem nuvem para baixá-lo).
  isMissing: (definition: CadImageDefinition) => boolean = (definition) => definition.hash === undefined
): Promise<ProvideResult> {
  const missing = definitions.filter(isMissing);
  const byKey = new Map<string, CadImageDefinition[]>();

  for (const definition of missing) {
    // O caminho do arquivo original tem prioridade sobre o nome (que pode ter sido trocado depois).
    const key = imageNameKey(definition.path ?? definition.name);
    byKey.set(key, [...(byKey.get(key) ?? []), definition]);
  }

  const updated = new Map<string, CadImageDefinition>();
  const unused: string[] = [];
  const rejected: Array<{ name: string; message: string }> = [];

  for (const file of files) {
    const targets = (byKey.get(imageNameKey(file.name)) ?? []).filter((definition) => !updated.has(definition.id));

    if (targets.length === 0) {
      unused.push(file.name);
      continue;
    }

    const described = await describeFile(file, deps);

    if (!described.ok) {
      rejected.push({ name: file.name, message: described.message });
      continue;
    }

    // Uma imagem com o mesmo nome pode estar em várias definições (mesmo arquivo citado por caminhos diferentes).
    for (const target of targets) {
      updated.set(target.id, { ...target, ...described.fields });
    }
  }

  return { definitions: [...updated.values()], matched: [...updated.values()].map((definition) => definition.name), unused, rejected };
}

/** Troca o arquivo de uma definição (substituir ou fornecer um arquivo com outro nome). */
export async function replaceImageFile(
  file: Blob & { name: string },
  definition: CadImageDefinition,
  deps: ImageAttachDeps = DEFAULT_DEPS
): Promise<PreparedImage> {
  const described = await describeFile(file, deps);

  return described.ok ? { ok: true, definition: { ...definition, ...described.fields }, isNew: false } : described;
}
