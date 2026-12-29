import type { CadDocument, CadXrefDefinition } from "@cad-web/cad-core";
import { XREF_FILE_MAX_BYTES, encodeXrefFile, type DxfUnitlessUnit } from "@cad-web/cad-io";
import { parseDrawingBuffer, parseJsonDocument } from "./documentParser";
import { storeXrefFile } from "./xrefFiles";

/**
 * Traz um arquivo (DXF, DWG ou JSON do NexoCAD) para ser a origem de uma referência externa: converte em desenho,
 * guarda o arquivo convertido neste navegador por SHA-256 (e, num desenho da nuvem, ele sobe junto) e devolve o hash.
 */

export type XrefFileRead = Readonly<
  | { ok: true; document: CadDocument; hash: string; fileName: string; notes: ReadonlyArray<string> }
  | { ok: false; message: string }
>;

const fileNameOf = (file: File): string => file.name.split(/[\\/]/).pop() ?? file.name;

/** Lê o arquivo escolhido pela pessoa; `forcedUnit` impõe a unidade de um DXF/DWG que a declara errada. */
export async function readXrefSourceFile(file: File, forcedUnit?: DxfUnitlessUnit): Promise<XrefFileRead> {
  const fileName = fileNameOf(file);
  const notes: string[] = [];

  try {
    let document: CadDocument;

    if (/\.json$/i.test(fileName)) {
      document = await parseJsonDocument(await file.text());
    } else {
      const result = await parseDrawingBuffer(await file.arrayBuffer(), `xref_${fileName}`, forcedUnit);
      document = result.document;

      if (!result.report.unitDeclared && forcedUnit === undefined) {
        notes.push("O arquivo não declara a unidade: foi lido como milímetros. Se estiver errado, escolha a unidade e anexe de novo.");
      }

      if ((result.report.xrefs ?? 0) > 0) {
        notes.push(`O arquivo tem ${result.report.xrefs} referência(s) externa(s) próprias: elas aparecem como faltando até você fornecer os arquivos delas na origem.`);
      }

      if ((result.report.images ?? 0) > 0) {
        notes.push(`O arquivo usa ${result.report.images} imagem(ns); os arquivos delas precisam estar neste navegador para aparecer.`);
      }
    }

    const bytes = encodeXrefFile(document);

    if (bytes.length > XREF_FILE_MAX_BYTES) {
      return { ok: false, message: `${fileName}: o desenho convertido passa de ${Math.round(XREF_FILE_MAX_BYTES / 1048576)} MB, o limite de uma referência por arquivo.` };
    }

    const hash = await storeXrefFile(bytes);

    if (hash === null) {
      return { ok: false, message: `${fileName}: não foi possível guardar o arquivo.` };
    }

    return { ok: true, document, hash, fileName, notes };
  } catch (error) {
    return { ok: false, message: `${fileName}: ${error instanceof Error ? error.message : "não foi possível ler o arquivo."}` };
  }
}

export type XrefFilesMatch = Readonly<{
  // Referências que ganharam o arquivo (id → origem nova).
  updates: ReadonlyArray<Readonly<{ xrefId: string; source: Extract<CadXrefDefinition["source"], { kind: "file" }>; fileName: string }>>;
  // Arquivos escolhidos que não pertencem a nenhuma referência faltando.
  unused: ReadonlyArray<string>;
  rejected: ReadonlyArray<Readonly<{ name: string; message: string }>>;
}>;

const baseName = (name: string): string => name.split(/[\\/]/).pop()!.toLowerCase();

/**
 * Casa vários arquivos (ou uma pasta) com as referências por arquivo que ainda não têm o conteúdo, pelo nome do
 * arquivo (como o DXF/DWG o guardava). `needsFile` diz quais referências esperam um arquivo.
 */
export async function provideXrefFiles(
  files: ReadonlyArray<File>,
  definitions: ReadonlyArray<CadXrefDefinition>,
  needsFile: (definition: CadXrefDefinition) => boolean,
  forcedUnit?: DxfUnitlessUnit
): Promise<XrefFilesMatch> {
  const waiting = definitions.filter((definition) => definition.source.kind === "file" && needsFile(definition));
  const byName = new Map<string, CadXrefDefinition[]>();

  for (const definition of waiting) {
    if (definition.source.kind === "file") {
      const key = baseName(definition.source.fileName);
      byName.set(key, [...(byName.get(key) ?? []), definition]);
    }
  }

  const updates: Array<XrefFilesMatch["updates"][number]> = [];
  const unused: string[] = [];
  const rejected: Array<{ name: string; message: string }> = [];

  for (const file of files) {
    const targets = byName.get(baseName(file.name));

    if (targets === undefined || targets.length === 0) {
      unused.push(file.name);
      continue;
    }

    const read = await readXrefSourceFile(file, forcedUnit);

    if (!read.ok) {
      rejected.push({ name: file.name, message: read.message });
      continue;
    }

    for (const target of targets) {
      if (target.source.kind === "file") {
        updates.push({ xrefId: target.id, fileName: target.source.fileName, source: { ...target.source, hash: read.hash } });
      }
    }

    byName.delete(baseName(file.name));
  }

  return { updates, unused, rejected };
}
