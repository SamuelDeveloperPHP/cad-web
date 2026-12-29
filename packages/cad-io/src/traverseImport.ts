import { parseAngle, parseBearing, type TraverseEntry } from "@cad-web/cad-geometry";
import { defaultStationName, type TraverseStation } from "@cad-web/cad-core";

/**
 * Leitura da planilha de uma poligonal colada ou carregada de arquivo (CSV/TXT): uma linha por vértice, com as colunas
 * Vértice, Azimute ou rumo (ou ângulo, na entrada por ângulos), Distância e Confrontante. O separador é a tabulação, o
 * ponto e vírgula ou a vírgula (nesta, o decimal é o ponto); a primeira linha pode ser o cabeçalho. Azimutes e ângulos
 * aceitam graus decimais ou graus, minutos e segundos; os rumos, `N 45°30' E`.
 */

export type TraverseTableResult = Readonly<{
  stations: ReadonlyArray<TraverseStation>;
  // Uma mensagem por linha com problema (a linha é 1-based, como na planilha).
  errors: ReadonlyArray<string>;
}>;

// Aspas só valem no começo da célula ("Rua; Direita"): no meio, são a marca dos segundos (45°30'20").
function splitLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = "";
  let quoted = false;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!;

    if (char === '"' && !quoted && current === "") {
      quoted = true;
    } else if (char === '"' && quoted) {
      if (line[index + 1] === '"') {
        current += '"';
        index += 1;
      } else {
        quoted = false;
      }
    } else if (char === delimiter && !quoted) {
      cells.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }

  cells.push(current.trim());

  return cells;
}

function detectDelimiter(lines: ReadonlyArray<string>): string | null {
  for (const delimiter of ["\t", ";", ","]) {
    if (lines.some((line) => line.includes(delimiter))) return delimiter;
  }

  return null;
}

const decimal = (text: string): number | null => {
  const trimmed = text.trim().replace(",", ".");

  if (trimmed === "" || !/^[+-]?(\d+\.?\d*|\.\d+)$/.test(trimmed)) return null;

  const value = Number(trimmed);

  return Number.isFinite(value) ? value : null;
};

function parseDirection(text: string, entry: TraverseEntry): number | null {
  if (entry === "direction" && /[NSEWLO]/i.test(text.replace(/\d+d|\d+m|\d+s/gi, ""))) {
    // Letras que não são unidades (d, m, s) indicam rumo.
    const bearing = parseBearing(text);

    if (bearing !== null) return bearing;
  }

  return parseAngle(text);
}

export function parseTraverseTable(text: string, entry: TraverseEntry): TraverseTableResult {
  const lines = text
    .replace(/^\uFEFF/, "")
    .split(/\r\n|\r|\n/)
    .map((line, index) => ({ line, number: index + 1 }))
    .filter((item) => item.line.trim() !== "");

  if (lines.length === 0) return { stations: [], errors: ["A planilha está vazia."] };

  const delimiter = detectDelimiter(lines.map((item) => item.line));

  if (delimiter === null) return { stations: [], errors: ["Separe as colunas por tabulação, ponto e vírgula ou vírgula (Vértice, Azimute, Distância, Confrontante)."] };

  const stations: TraverseStation[] = [];
  const errors: string[] = [];
  const label = entry === "angle" ? "ângulo" : "azimute ou rumo";

  lines.forEach((item, position) => {
    const cells = splitLine(item.line, delimiter);
    const [name = "", directionText = "", distanceText = "", neighbor = ""] = cells;
    const direction = directionText === "" ? undefined : parseDirection(directionText, entry);
    const distance = distanceText === "" ? undefined : decimal(distanceText);

    // Cabeçalho: a primeira linha em que a direção e a distância não são números.
    if (position === 0 && directionText !== "" && direction === null && (distanceText === "" || distance === null)) return;

    if (direction === null) {
      errors.push(`Linha ${item.number}: ${label} "${directionText}" não é válido.`);
      return;
    }

    if (distance === null) {
      errors.push(`Linha ${item.number}: distância "${distanceText}" não é um número.`);
      return;
    }

    if (distance !== undefined && distance <= 0) {
      errors.push(`Linha ${item.number}: a distância precisa ser maior que zero.`);
      return;
    }

    if (direction !== undefined && (entry === "angle" ? direction <= 0 || direction >= 360 : direction >= 360)) {
      errors.push(`Linha ${item.number}: ${label} fora do intervalo (${entry === "angle" ? "0° a 360°" : "0° a 360°"}).`);
      return;
    }

    stations.push({
      name: name === "" ? defaultStationName(stations.length) : name,
      ...(direction !== undefined ? (entry === "angle" ? { angle: direction } : { azimuth: direction }) : {}),
      ...(distance !== undefined ? { distance } : {}),
      ...(neighbor !== "" ? { neighbor } : {})
    });
  });

  return { stations, errors };
}
