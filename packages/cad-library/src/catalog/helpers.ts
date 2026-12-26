import { BLOCK_LIBRARY_FORMAT, BLOCK_LIBRARY_VERSION, type BlockLibrary, type LibraryBlock, type LibraryDiscipline } from "../types";
import type { SymbolBuilder } from "../builder";
import type { BlockDefinition } from "@cad-web/cad-core";

export type EntrySpec = Readonly<{
  id: string;
  title: string;
  description: string;
  category: string;
  tags: ReadonlyArray<string>;
  builder: SymbolBuilder;
  dependencies?: ReadonlyArray<SymbolBuilder>;
}>;

// Entrada de catálogo a partir do montador do símbolo.
export function entry(spec: EntrySpec): LibraryBlock {
  const dependencies: BlockDefinition[] = (spec.dependencies ?? []).map((dependency) => dependency.build());
  return {
    id: spec.id,
    title: spec.title,
    description: spec.description,
    category: spec.category,
    tags: spec.tags,
    definition: spec.builder.build(),
    ...(dependencies.length > 0 ? { dependencies } : {})
  };
}

export function library(details: Readonly<{ id: string; name: string; discipline: LibraryDiscipline; description: string }>, blocks: ReadonlyArray<LibraryBlock>): BlockLibrary {
  return { format: BLOCK_LIBRARY_FORMAT, formatVersion: BLOCK_LIBRARY_VERSION, ...details, version: "1.0.0", blocks };
}

// Vértices de um polígono regular de n lados com circunraio r (primeiro vértice no ângulo `start`, em graus).
export function regularPolygon(sides: number, radius: number, startDegrees = 0, cx = 0, cy = 0): Array<[number, number]> {
  return Array.from({ length: sides }, (_, index) => {
    const angle = ((startDegrees + (360 / sides) * index) * Math.PI) / 180;
    return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)] as [number, number];
  });
}
