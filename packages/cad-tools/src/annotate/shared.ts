import { createTerrainSampler, defaultAnnotationTextHeight, type CadDocument, type TerrainSampler } from "@cad-web/cad-core";
import type { ToolContext } from "../contracts/ToolContext";

// Raio (pixels) em que um clique apanha uma curva de nível.
export const CONTOUR_PICK_PIXELS = 8;

const samplers = new WeakMap<CadDocument, TerrainSampler>();

// A triangulação é montada uma vez por versão do desenho, não a cada movimento do mouse.
export function terrainSampler(document: CadDocument): TerrainSampler {
  let sampler = samplers.get(document);

  if (sampler === undefined) {
    sampler = createTerrainSampler(document);
    samplers.set(document, sampler);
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
