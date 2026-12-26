/**
 * Espessura de linha (lineweight) do DXF × `lineThickness` do CAD-WEB.
 *
 * No DXF o grupo 370 guarda a espessura em centésimos de milímetro, só entre os valores padrão do AutoCAD
 * (-1 = da camada, -2 = do bloco, -3 = padrão). O `lineThickness` do CAD-WEB é a largura de traço na tela, em que 1
 * (o padrão) corresponde à espessura padrão de 0,25 mm; os demais valores são proporcionais.
 */

export const DXF_LINEWEIGHTS: ReadonlyArray<number> = [0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211];

// 0,25 mm de espessura valem 1 de lineThickness.
const MM_PER_THICKNESS_UNIT = 0.25;

/** `lineThickness` para o grupo 370 lido; null quando é o valor padrão/da camada ou inválido. */
export function lineweightToThickness(lineweight: number): number | null {
  if (!Number.isFinite(lineweight) || lineweight < 0) {
    return null;
  }

  // Fio de cabelo (0,00 mm): o traço mais fino visível.
  const thickness = lineweight === 0 ? 0.5 : Math.round((lineweight / 100 / MM_PER_THICKNESS_UNIT) * 1000) / 1000;
  return thickness === 1 ? null : thickness;
}

/** Valor do grupo 370 (centésimos de mm, o padrão do AutoCAD mais próximo) para um `lineThickness`. */
export function thicknessToLineweight(thickness: number): number {
  const hundredths = thickness * MM_PER_THICKNESS_UNIT * 100;
  let best = DXF_LINEWEIGHTS[1]!;

  for (const candidate of DXF_LINEWEIGHTS) {
    if (candidate > 0 && Math.abs(candidate - hundredths) < Math.abs(best - hundredths)) {
      best = candidate;
    }
  }

  return best;
}
