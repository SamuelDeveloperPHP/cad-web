import { imageFileName, type CadDocument, type CadImageDefinition, type ImageFormat } from "@cad-web/cad-core";
import { unzipSync, zipSync, type Zippable } from "fflate";

/**
 * Pacote DXF + imagens. O DXF guarda só o caminho do arquivo de cada imagem (IMAGEDEF), então um desenho com imagens
 * só abre completo no AutoCAD se os arquivos estiverem ao lado dele. A exportação com imagens vira um ZIP com o DXF
 * e as imagens numa pasta, e o IMAGEDEF aponta para o caminho relativo dentro do pacote.
 */

const EXTENSIONS: Readonly<Record<ImageFormat, ReadonlyArray<string>>> = {
  jpeg: [".jpg", ".jpeg", ".jpe", ".jfif"],
  png: [".png"],
  gif: [".gif"],
  bmp: [".bmp", ".dib"],
  webp: [".webp"]
};

const DEFAULT_EXTENSION: Readonly<Record<ImageFormat, string>> = { jpeg: ".jpg", png: ".png", gif: ".gif", bmp: ".bmp", webp: ".webp" };

export type DxfImagePlan = Readonly<{
  /** Nome do arquivo no pacote de cada definição que tem arquivo (pelo id da definição). */
  fileNames: ReadonlyMap<string, string>;
  /** Caminho gravado no IMAGEDEF: `<pasta>/<arquivo>` para quem tem arquivo; o original para quem não tem. */
  imagePath(definition: CadImageDefinition): string;
}>;

function safeName(raw: string): string {
  // Sem pasta, sem caracteres que o Windows e o ZIP recusam e sem pontos ou espaços nas pontas.
  const cleaned = imageFileName(raw).replace(/[\u0000-\u001f<>:"/\\|?*]+/g, "_").replace(/^[. ]+|[. ]+$/g, "");

  return cleaned === "" ? "imagem" : cleaned;
}

/**
 * Decide o nome de cada arquivo no pacote: o nome da definição (sem caixa distinta, como no Windows), com a extensão
 * certa para o formato e um sufixo `_2`, `_3`… quando dois arquivos diferentes terminam com o mesmo nome.
 */
export function planDxfImagePackage(document: CadDocument, folder = "imagens", available: (definition: CadImageDefinition) => boolean = (definition) => definition.hash !== undefined): DxfImagePlan {
  const fileNames = new Map<string, string>();
  const used = new Set<string>();
  // Duas definições com o mesmo conteúdo (mesmo hash) dividem o arquivo.
  const byHash = new Map<string, string>();

  for (const definition of document.images ?? []) {
    if (definition.hash === undefined || !available(definition)) {
      continue;
    }

    const shared = byHash.get(definition.hash);

    if (shared !== undefined) {
      fileNames.set(definition.id, shared);
      continue;
    }

    let name = safeName(definition.name);
    const extensions = definition.format === undefined ? [] : EXTENSIONS[definition.format];

    if (definition.format !== undefined && !extensions.some((extension) => name.toLowerCase().endsWith(extension))) {
      name = `${name}${DEFAULT_EXTENSION[definition.format]}`;
    }

    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot) : "";
    let candidate = name;

    for (let counter = 2; used.has(candidate.toLowerCase()); counter += 1) {
      candidate = `${stem}_${counter}${extension}`;
    }

    used.add(candidate.toLowerCase());
    byHash.set(definition.hash, candidate);
    fileNames.set(definition.id, candidate);
  }

  return {
    fileNames,
    imagePath(definition) {
      const name = fileNames.get(definition.id);

      return name === undefined ? definition.path ?? definition.name : `${folder}/${name}`;
    }
  };
}

export type ZipEntry = Readonly<{ path: string; bytes: Uint8Array }>;

/** Monta um ZIP; imagens já vêm comprimidas e entram sem compressão, o texto (DXF) é comprimido. */
export function createZip(entries: ReadonlyArray<ZipEntry>): Uint8Array {
  const files: Zippable = {};

  for (const entry of entries) {
    const compressed = /\.(jpe?g|png|gif|webp)$/i.test(entry.path);
    files[entry.path] = [entry.bytes, { level: compressed ? 0 : 6 }];
  }

  return zipSync(files);
}

/** Lê um ZIP (caminho → bytes); usado para conferir o pacote exportado. */
export function readZip(bytes: Uint8Array): Record<string, Uint8Array> {
  return unzipSync(bytes);
}
