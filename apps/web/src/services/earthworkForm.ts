import type { MaterialCategory } from "@cad-web/cad-geometry";

/**
 * Texto dos campos de pares "estaca: valor" do quadro de volumes (limites das camadas de material e linhas de
 * compensação manuais): só leitura e escrita do texto digitado, sem cálculo. Aceita vírgula decimal e separa os
 * pares por ponto e vírgula ou quebra de linha.
 */

export type StationPair = Readonly<{ station: number; value: number }>;

export type ParsedPairs = Readonly<{ pairs: ReadonlyArray<StationPair>; error: string | null }>;

const number = (text: string): number | null => {
  const trimmed = text.trim().replace(",", ".");

  if (trimmed === "") return null;

  const value = Number(trimmed);

  return Number.isFinite(value) ? value : null;
};

/** "0: 1,5; 100: 2" vira os pares ordenados por estaca; o primeiro erro é devolvido em texto. */
export function parseStationPairs(text: string): ParsedPairs {
  const parts = text.split(/[;\n]/).map((part) => part.trim()).filter((part) => part !== "");
  const pairs: StationPair[] = [];

  for (const part of parts) {
    const [left, right, ...rest] = part.split(":");
    const station = left === undefined ? null : number(left);
    const value = right === undefined ? null : number(right);

    if (station === null || value === null || rest.length > 0) {
      return { pairs: [], error: `"${part}" não está no formato estaca: valor.` };
    }

    pairs.push({ station, value });
  }

  pairs.sort((a, b) => a.station - b.station);

  for (let i = 1; i < pairs.length; i++) {
    if (pairs[i]!.station - pairs[i - 1]!.station < 1e-9) return { pairs: [], error: `A estaca ${pairs[i]!.station} aparece mais de uma vez.` };
  }

  return { pairs, error: null };
}

const fixed = (value: number): string => String(Number(value.toFixed(4))).replace(".", ",");

/** Os pares de volta em texto, um por trecho separado por ponto e vírgula. */
export function formatStationPairs(pairs: ReadonlyArray<StationPair>): string {
  return pairs.map((pair) => `${fixed(pair.station)}: ${fixed(pair.value)}`).join("; ");
}

/** Identificador novo e legível para uma camada de material (único entre as existentes). */
export function nextMaterialId(materials: ReadonlyArray<MaterialCategory>): string {
  for (let n = materials.length + 1; ; n++) {
    const id = `mat_${n}`;

    if (!materials.some((material) => material.id === id)) return id;
  }
}

/** Nome padrão da próxima camada: "Solo" para a primeira, "Rocha" para a segunda, depois "Camada n". */
export function nextMaterialName(materials: ReadonlyArray<MaterialCategory>): string {
  const names = ["Solo", "Rocha", "Rocha sã"];

  for (let n = materials.length; ; n++) {
    const name = names[n] ?? `Camada ${n + 1}`;

    if (!materials.some((material) => material.name === name)) return name;
  }
}
