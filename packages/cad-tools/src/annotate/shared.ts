import { createTerrainSampler, defaultAnnotationTextHeight, type CadDocument, type TerrainSampler } from "@cad-web/cad-core";
import type { ToolContext } from "../contracts/ToolContext";

// Raio (pixels) em que um clique apanha uma curva de nível.
export const CONTOUR_PICK_PIXELS = 8;

const samplers = new WeakMap<CadDocument, Map<string, TerrainSampler>>();

/** Camadas escolhidas para ler o terreno, sem repetição e sem ids que o desenho não tem mais; vazio = todas. */
export function terrainLayersOf(context: Pick<ToolContext, "document" | "terrainLayerIds">): ReadonlyArray<string> | undefined {
  const chosen = context.terrainLayerIds;

  if (chosen === undefined || chosen.length === 0) {
    return undefined;
  }

  const known = new Set(context.document.layers.map((layer) => layer.id));
  const kept = [...new Set(chosen)].filter((id) => known.has(id));

  // Todas as camadas escolhidas sumiram: sem leitura (não vira "todas" em silêncio).
  return kept.length > 0 ? kept : ["__sem_camada__"];
}

// A triangulação é montada uma vez por versão do desenho (e por conjunto de camadas), não a cada movimento do mouse.
export function terrainSampler(document: CadDocument, layerIds?: ReadonlyArray<string>): TerrainSampler {
  const key = layerIds === undefined || layerIds.length === 0 ? "" : [...layerIds].sort().join("|");
  let perDocument = samplers.get(document);

  if (perDocument === undefined) {
    perDocument = new Map();
    samplers.set(document, perDocument);
  }

  let sampler = perDocument.get(key);

  if (sampler === undefined) {
    sampler = createTerrainSampler(document, layerIds);
    perDocument.set(key, sampler);
  }

  return sampler;
}

/** Número digitado com vírgula ou ponto decimal (e sinal); null quando não é um número. */
export function parseTypedNumber(input: string): number | null {
  const text = input.trim().replace(/%$/, "").replace(",", ".");

  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(text)) {
    return null;
  }

  return Number(text);
}

/** Altura de texto de uma anotação nova: a escolhida na ferramenta ou a sugerida para o desenho. */
export function annotationTextHeight(context: ToolContext, chosen: number | null): number {
  if (chosen !== null) {
    return chosen;
  }

  // No papel (layout) a unidade é o milímetro impresso.
  return context.layout ? 2.5 : defaultAnnotationTextHeight(context.document);
}

export function activeLayerLocked(context: ToolContext): boolean {
  return context.document.layers.find((layer) => layer.id === context.document.activeLayerId)?.locked === true;
}
