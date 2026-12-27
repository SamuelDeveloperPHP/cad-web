import type { SurveyPointInput } from "@cad-web/cad-core";

/**
 * Leitura e gravação de pontos de levantamento em texto (CSV/TXT): colunas N, E, Z com ou sem nome do ponto e
 * descrição. Detecta separador (`;`, tabulação, `,` ou espaços), vírgula decimal, linha de cabeçalho e a
 * ordem das colunas; tudo pode ser forçado pelo chamador (a janela de importação mostra a prévia e deixa trocar).
 */

export type SurveyColumn = "name" | "northing" | "easting" | "elevation" | "code" | "skip";
export type SurveyDelimiter = ";" | "\t" | "," | " ";

export type SurveyFormatPreset = Readonly<{
  id: string;
  label: string;
  columns: ReadonlyArray<SurveyColumn>;
}>;

export const SURVEY_FORMAT_PRESETS: ReadonlyArray<SurveyFormatPreset> = [
  { id: "NEZ", label: "N, E, Z", columns: ["northing", "easting", "elevation"] },
  { id: "ENZ", label: "E, N, Z (X, Y, Z)", columns: ["easting", "northing", "elevation"] },
  { id: "PNEZ", label: "Ponto, N, E, Z", columns: ["name", "northing", "easting", "elevation"] },
  { id: "PENZ", label: "Ponto, E, N, Z", columns: ["name", "easting", "northing", "elevation"] },
  { id: "PNEZD", label: "Ponto, N, E, Z, Descrição", columns: ["name", "northing", "easting", "elevation", "code"] },
  { id: "PENZD", label: "Ponto, E, N, Z, Descrição", columns: ["name", "easting", "northing", "elevation", "code"] },
  { id: "NEZD", label: "N, E, Z, Descrição", columns: ["northing", "easting", "elevation", "code"] },
  { id: "ENZD", label: "E, N, Z, Descrição", columns: ["easting", "northing", "elevation", "code"] }
];

export type SurveySkippedLine = Readonly<{ line: number; reason: string; text: string }>;

export type SurveyParseOptions = Readonly<{
  // Ordem das colunas; por padrão é deduzida do cabeçalho e dos valores.
  columns?: ReadonlyArray<SurveyColumn>;
  delimiter?: SurveyDelimiter | "auto";
  decimal?: "." | "," | "auto";
  // Linhas de cabeçalho a ignorar; "auto" detecta uma.
  skipRows?: number | "auto";
}>;

export type SurveyParseResult = Readonly<{
  points: ReadonlyArray<SurveyPointInput>;
  skipped: ReadonlyArray<SurveySkippedLine>;
  skippedCount: number;
  delimiter: SurveyDelimiter;
  decimal: "." | ",";
  columns: ReadonlyArray<SurveyColumn>;
  // Linha de cabeçalho encontrada (texto original) ou null.
  header: string | null;
  // Primeiras linhas de dados já separadas em campos (para a prévia).
  previewRows: ReadonlyArray<ReadonlyArray<string>>;
  dataLineCount: number;
}>;

const MAX_SKIPPED_LISTED = 200;

const HEADER_SYNONYMS: Readonly<Record<string, SurveyColumn>> = {
  p: "name", ponto: "name", point: "name", id: "name", nome: "name", name: "name", num: "name", numero: "name", no: "name", pt: "name",
  n: "northing", norte: "northing", north: "northing", northing: "northing", y: "northing", lat: "northing",
  e: "easting", leste: "easting", east: "easting", easting: "easting", x: "easting", este: "easting", lon: "easting",
  z: "elevation", cota: "elevation", elev: "elevation", elevacao: "elevation", altitude: "elevation", alt: "elevation", h: "elevation", elevation: "elevation",
  d: "code", desc: "code", descricao: "code", codigo: "code", code: "code", obs: "code", cod: "code", feicao: "code"
};

function stripAccents(value: string): string {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function splitLine(line: string, delimiter: SurveyDelimiter): string[] {
  // Sem aspas (o caso comum) a divisão direta é bem mais rápida.
  if (!line.includes("\"")) {
    return delimiter === " " ? line.trim().split(/\s+/) : line.split(delimiter).map((field) => field.trim());
  }

  const fields: string[] = [];
  let current = "";
  let quoted = false;
  const text = delimiter === " " ? line.trim() : line;

  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;

    if (char === "\"") {
      if (quoted && text[i + 1] === "\"") {
        current += "\"\"";
        i++;
      } else {
        quoted = !quoted;
        current += char;
      }
    } else if (!quoted && (delimiter === " " ? /\s/.test(char) : char === delimiter)) {
      fields.push(current.trim());
      current = "";

      if (delimiter === " ") {
        while (i + 1 < text.length && /\s/.test(text[i + 1]!)) i++;
      }
    } else {
      current += char;
    }
  }

  fields.push(current.trim());

  return fields;
}

function unquote(field: string): string {
  return field.length >= 2 && field.startsWith("\"") && field.endsWith("\"") ? field.slice(1, -1).replace(/""/g, "\"") : field;
}

/** Linhas de conteúdo (sem vazias nem comentários), com o número da linha original. */
function contentLines(text: string): Array<{ line: number; text: string }> {
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  const result: Array<{ line: number; text: string }> = [];

  lines.forEach((value, index) => {
    const trimmed = value.trim();

    if (trimmed !== "" && !trimmed.startsWith("#") && !trimmed.startsWith("//")) {
      result.push({ line: index + 1, text: value });
    }
  });

  return result;
}

function detectDelimiter(lines: ReadonlyArray<{ text: string }>): SurveyDelimiter {
  const sample = lines.slice(0, 25).map((entry) => entry.text);

  if (sample.length === 0) {
    return ";";
  }

  const consistent = (delimiter: SurveyDelimiter): boolean => {
    const counts = sample.map((line) => splitLine(line, delimiter).length);
    const mode = counts.sort((a, b) => a - b)[Math.floor(counts.length / 2)]!;

    if (mode < 3) {
      return false;
    }

    const matching = sample.filter((line) => splitLine(line, delimiter).length === mode).length;

    if (matching / sample.length < 0.6) {
      return false;
    }

    // Vírgula só vale como separador quando nenhum campo tem espaço no meio (senão é vírgula decimal).
    return delimiter !== "," || sample.every((line) => splitLine(line, delimiter).every((field) => !/\s/.test(field)));
  };

  for (const candidate of [";", "\t", ",", " "] as const) {
    if (sample.every((line) => candidate === " " || line.includes(candidate)) && consistent(candidate)) {
      return candidate;
    }
  }

  return " ";
}

function detectDecimal(fields: ReadonlyArray<string>, delimiter: SurveyDelimiter): "." | "," {
  if (delimiter === ",") {
    return ".";
  }

  return fields.some((field) => /^[+-]?\d+,\d+$/.test(field)) && !fields.some((field) => /^[+-]?\d+\.\d+$/.test(field)) ? "," : ".";
}

function parseNumber(field: string, decimal: "." | ","): number {
  let value = unquote(field).trim();

  if (value === "") {
    return Number.NaN;
  }

  if (decimal === ",") {
    value = value.replace(/\./g, "").replace(",", ".");
  } else {
    value = value.replace(/,/g, "");
  }

  return /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(value) ? Number(value) : Number.NaN;
}

function isNumeric(field: string, decimal: "." | ","): boolean {
  return Number.isFinite(parseNumber(field, decimal));
}

function columnsFromHeader(fields: ReadonlyArray<string>): ReadonlyArray<SurveyColumn> | null {
  const columns = fields.map((field) => HEADER_SYNONYMS[stripAccents(unquote(field)).toLowerCase().replace(/[^a-z]/g, "")] ?? "skip");

  return columns.includes("northing") && columns.includes("easting") && columns.includes("elevation") ? columns : null;
}

/** Deduz a ordem das colunas pela quantidade de campos e pela magnitude dos valores (E < N no hemisfério sul). */
export function guessSurveyColumns(rows: ReadonlyArray<ReadonlyArray<string>>, decimal: "." | ","): ReadonlyArray<SurveyColumn> {
  const first = rows[0] ?? [];
  const count = first.length;
  const numeric = first.map((field) => isNumeric(field, decimal));

  if (count < 3) {
    return ["easting", "northing", "elevation"].slice(0, count) as SurveyColumn[];
  }

  // Em quais posições estão os três números de coordenada: sem nome, no início; com nome, a partir da segunda.
  // Nome do ponto: texto, ou um número inteiro curto (≤ 5 dígitos; um Leste UTM tem 6) quando há 4+ colunas.
  const hasName = !numeric[0] || (count >= 4 && /^\d{1,5}$/.test(first[0]!.trim()));
  const start = hasName ? 1 : 0;
  const a = parseNumber(first[start]!, decimal);
  const b = parseNumber(first[start + 1]!, decimal);
  // Valores de UTM: o Norte do hemisfério sul tem 7 dígitos e o Leste 6; se a diferença é clara, decide.
  const northFirst = Number.isFinite(a) && Number.isFinite(b) && Math.max(a, b) / Math.max(1, Math.min(a, b)) > 1.5 ? a > b : true;
  const coordinates: SurveyColumn[] = northFirst ? ["northing", "easting", "elevation"] : ["easting", "northing", "elevation"];
  const columns: SurveyColumn[] = [...(hasName ? ["name" as const] : []), ...coordinates];

  while (columns.length < count) {
    columns.push(columns.length === start + 3 ? "code" : "skip");
  }

  return columns.slice(0, count);
}

/** Lê pontos de um texto CSV/TXT. Nunca lança: linhas inválidas vão para `skipped`. */
export function parseSurveyPoints(text: string, options: SurveyParseOptions = {}): SurveyParseResult {
  const lines = contentLines(text);
  const delimiter = options.delimiter === undefined || options.delimiter === "auto" ? detectDelimiter(lines) : options.delimiter;
  const probe = lines.slice(0, 25).flatMap((entry) => splitLine(entry.text, delimiter));
  const decimal = options.decimal === undefined || options.decimal === "auto" ? detectDecimal(probe, delimiter) : options.decimal;
  let startIndex = 0;
  let header: string | null = null;
  let headerColumns: ReadonlyArray<SurveyColumn> | null = null;

  if (options.skipRows !== undefined && options.skipRows !== "auto") {
    startIndex = Math.min(options.skipRows, lines.length);
    header = startIndex > 0 ? lines[startIndex - 1]!.text : null;
  } else if (lines.length > 0) {
    // Cabeçalho: a primeira linha não tem três campos numéricos.
    const fields = splitLine(lines[0]!.text, delimiter);

    if (fields.filter((field) => isNumeric(field, decimal)).length < 3) {
      startIndex = 1;
      header = lines[0]!.text;
      headerColumns = columnsFromHeader(fields);
    }
  }

  const dataLines = lines.slice(startIndex);
  const previewRows = dataLines.slice(0, 8).map((entry) => splitLine(entry.text, delimiter).map(unquote));
  const columns = options.columns ?? headerColumns ?? guessSurveyColumns(previewRows, decimal);
  const indexOf = (kind: SurveyColumn): number => columns.indexOf(kind);
  const nameIndex = indexOf("name");
  const northIndex = indexOf("northing");
  const eastIndex = indexOf("easting");
  const elevationIndex = indexOf("elevation");
  const codeIndex = indexOf("code");
  const points: SurveyPointInput[] = [];
  const skipped: SurveySkippedLine[] = [];
  let skippedCount = 0;

  const skip = (line: number, reason: string, original: string): void => {
    skippedCount++;

    if (skipped.length < MAX_SKIPPED_LISTED) {
      skipped.push({ line, reason, text: original.length > 120 ? `${original.slice(0, 117)}...` : original });
    }
  };

  if (northIndex < 0 || eastIndex < 0 || elevationIndex < 0) {
    for (const entry of dataLines.slice(0, 1)) {
      skip(entry.line, "As colunas N, E e Z precisam estar na ordem das colunas.", entry.text);
    }

    return { points, skipped, skippedCount, delimiter, decimal, columns, header, previewRows, dataLineCount: dataLines.length };
  }

  const needed = Math.max(northIndex, eastIndex, elevationIndex) + 1;

  for (const entry of dataLines) {
    const fields = splitLine(entry.text, delimiter);

    if (fields.length < needed) {
      skip(entry.line, `Faltam colunas (${fields.length} de ${needed}).`, entry.text);
      continue;
    }

    const northing = parseNumber(fields[northIndex]!, decimal);
    const easting = parseNumber(fields[eastIndex]!, decimal);
    const elevation = parseNumber(fields[elevationIndex]!, decimal);

    if (!Number.isFinite(northing) || !Number.isFinite(easting) || !Number.isFinite(elevation)) {
      skip(entry.line, "N, E ou Z não é um número.", entry.text);
      continue;
    }

    const name = nameIndex >= 0 ? unquote(fields[nameIndex] ?? "") : "";
    const code = codeIndex >= 0 ? unquote(fields.slice(codeIndex).join(delimiter === " " ? " " : delimiter)) : "";

    points.push({
      ...(name !== "" ? { name } : {}),
      easting,
      northing,
      elevation,
      ...(code !== "" ? { code } : {})
    });
  }

  return { points, skipped, skippedCount, delimiter, decimal, columns, header, previewRows, dataLineCount: dataLines.length };
}

export type SurveyCsvOptions = Readonly<{
  delimiter?: ";" | "," | "\t";
  decimal?: "." | ",";
  columns?: ReadonlyArray<SurveyColumn>;
  header?: boolean;
  // Casas decimais de E/N/Z.
  decimals?: number;
}>;

const COLUMN_HEADERS: Readonly<Record<SurveyColumn, string>> = { name: "Ponto", northing: "N", easting: "E", elevation: "Z", code: "Descricao", skip: "" };

/** Pontos como texto CSV (por padrão `Ponto;N;E;Z;Descricao`, vírgula decimal e ponto-e-vírgula). */
export function serializeSurveyPointsToCsv(points: ReadonlyArray<SurveyPointInput>, options: SurveyCsvOptions = {}): string {
  const delimiter = options.delimiter ?? ";";
  const decimal = options.decimal ?? (delimiter === "," ? "." : ",");
  const columns = options.columns ?? ["name", "northing", "easting", "elevation", "code"];
  const decimals = options.decimals ?? 3;
  const format = (value: number): string => (decimal === "," ? value.toFixed(decimals).replace(".", ",") : value.toFixed(decimals));
  const escape = (value: string): string => (value.includes(delimiter) || value.includes("\"") || /[\r\n]/.test(value) ? `"${value.replace(/"/g, "\"\"")}"` : value);
  const rows: string[] = [];

  if (options.header !== false) {
    rows.push(columns.map((column) => COLUMN_HEADERS[column]).join(delimiter));
  }

  points.forEach((point, index) => {
    rows.push(
      columns
        .map((column) => {
          switch (column) {
            case "name": return escape(point.name ?? String(index + 1));
            case "northing": return format(point.northing);
            case "easting": return format(point.easting);
            case "elevation": return format(point.elevation);
            case "code": return escape(point.code ?? "");
            default: return "";
          }
        })
        .join(delimiter)
    );
  });

  return `${rows.join("\r\n")}\r\n`;
}
