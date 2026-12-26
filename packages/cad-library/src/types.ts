import type { BlockDefinition } from "@cad-web/cad-core";

/**
 * Biblioteca de blocos: um arquivo JSON versionado com blocos prontos (símbolos elétricos, hidráulicos, peças
 * mecânicas, elementos civis) que o desenho copia para `document.blocks` na hora de inserir.
 */

export const BLOCK_LIBRARY_FORMAT = "cad-web.block-library";
export const BLOCK_LIBRARY_VERSION = 1;

export type LibraryDiscipline = "eletrica" | "hidraulica" | "mecanica" | "civil" | "geral";

export const LIBRARY_DISCIPLINES: ReadonlyArray<Readonly<{ id: LibraryDiscipline; label: string }>> = [
  { id: "eletrica", label: "Elétrica" },
  { id: "hidraulica", label: "Hidráulica" },
  { id: "mecanica", label: "Mecânica" },
  { id: "civil", label: "Civil" },
  { id: "geral", label: "Geral" }
];

export function disciplineLabel(discipline: LibraryDiscipline): string {
  return LIBRARY_DISCIPLINES.find((candidate) => candidate.id === discipline)?.label ?? discipline;
}

export type LibraryBlock = Readonly<{
  // Identificador estável dentro da biblioteca (não muda com o título nem com o nome do bloco).
  id: string;
  title: string;
  description?: string;
  // Agrupamento dentro da biblioteca ("Tomadas e interruptores").
  category: string;
  tags: ReadonlyArray<string>;
  // Definição que entra no desenho; `name` é o nome do bloco no desenho.
  definition: BlockDefinition;
  // Blocos aninhados que a definição usa, direta ou indiretamente.
  dependencies?: ReadonlyArray<BlockDefinition>;
}>;

export type BlockLibrary = Readonly<{
  format: typeof BLOCK_LIBRARY_FORMAT;
  formatVersion: number;
  id: string;
  name: string;
  description?: string;
  discipline: LibraryDiscipline;
  // Versão do conteúdo da biblioteca (texto livre, ex.: "1.0.0").
  version: string;
  blocks: ReadonlyArray<LibraryBlock>;
}>;

export class BlockLibraryError extends Error {
  constructor(message: string, readonly path = "$") {
    super(`${message} (${path})`);
    this.name = "BlockLibraryError";
  }
}
