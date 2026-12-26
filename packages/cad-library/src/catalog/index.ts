import type { BlockLibrary } from "../types";
import { CIVIL } from "./civil";
import { ELETRICA } from "./eletrica";
import { HIDRAULICA } from "./hidraulica";
import { MECANICA } from "./mecanica";

// Bibliotecas que acompanham o app (somente leitura); as do usuário ficam à parte.
export const BUILT_IN_LIBRARIES: ReadonlyArray<BlockLibrary> = [ELETRICA, HIDRAULICA, MECANICA, CIVIL];

export function builtInLibrary(id: string): BlockLibrary | undefined {
  return BUILT_IN_LIBRARIES.find((candidate) => candidate.id === id);
}
