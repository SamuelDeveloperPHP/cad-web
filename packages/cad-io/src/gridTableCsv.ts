import type { GridTableEntity } from "@cad-web/cad-core";

// Texto que começaria como fórmula ganha apóstrofo (número negativo continua número).
const FORMULA = /^[=@]|^[+-](?![\d.,])/;

const writeCell = (text: string): string => {
  const safe = FORMULA.test(text) ? `'${text}` : text;

  return /[";\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/**
 * Conteúdo da tabela em CSV para planilhas em português: uma linha por linha da tabela, separador ";", textos de
 * várias linhas entre aspas e marca de ordem de bytes para os acentos. As células cobertas por uma mesclagem saem
 * vazias (o texto fica na célula de origem).
 */
export function serializeGridTableToCsv(table: Pick<GridTableEntity, "cells">): string {
  const lines = table.cells.map((row) => row.map((item) => writeCell(item.text)).join(";"));

  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

/**
 * Separador da planilha colada ou do arquivo: tabulação (cópia de planilhas) se aparecer em alguma linha, senão ";"
 * (CSV em português) e, por fim, "," só quando todas as linhas têm o mesmo número de vírgulas fora das aspas (texto
 * corrido com vírgulas não vira colunas). Olha as primeiras linhas, não só a primeira: um título sem separador no
 * começo não esconde o das linhas seguintes.
 */
function detectDelimiter(text: string): string {
  const candidates = ["\t", ";", ","] as const;
  // Para cada linha (fora das aspas), quantos separadores de cada tipo ela tem.
  const rows: Array<Record<string, number>> = [];
  let counts: Record<string, number> = { "\t": 0, ";": 0, ",": 0 };
  let quoted = false;
  let empty = true;

  const endRow = (): void => {
    if (!empty) rows.push(counts);
    counts = { "\t": 0, ";": 0, ",": 0 };
    empty = true;
  };

  for (let index = 0; index < text.length && rows.length < 100; index += 1) {
    const char = text[index]!;

    if (char === '"') {
      quoted = !quoted;
      empty = false;
    } else if (!quoted && (char === "\n" || char === "\r")) {
      endRow();
    } else {
      if (!quoted && (candidates as ReadonlyArray<string>).includes(char)) counts[char] = (counts[char] ?? 0) + 1;
      if (char.trim() !== "") empty = false;
    }
  }

  endRow();

  const total = (delimiter: string): number => rows.reduce((sum, row) => sum + (row[delimiter] ?? 0), 0);

  if (total("\t") > 0) return "\t";
  if (total(";") > 0) return ";";

  const first = rows[0]?.[","] ?? 0;

  return first > 0 && rows.every((row) => (row[","] ?? 0) === first) ? "," : "\t";
}

/**
 * Lê CSV/TSV (planilha colada ou arquivo): separador detectado, textos entre aspas com aspas duplicadas e quebras de
 * linha dentro das células. O apóstrofo que protege fórmulas é retirado. As linhas ficam completas (mesma largura).
 */
export function parseGridTableCsv(text: string, delimiter?: string): string[][] {
  const source = text.replace(/^\uFEFF/, "");
  const separator = delimiter ?? detectDelimiter(source);
  const rows: string[][] = [];
  let row: string[] = [];
  let value = "";
  let quoted = false;
  let started = false;

  const endCell = (): void => {
    row.push(FORMULA.test(value.slice(1)) && value.startsWith("'") ? value.slice(1) : value);
    value = "";
    started = false;
  };
  const endRow = (): void => {
    endCell();
    rows.push(row);
    row = [];
  };

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;

    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          value += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        value += char;
      }

      continue;
    }

    if (char === '"' && !started) {
      quoted = true;
      started = true;
    } else if (char === separator) {
      endCell();
    } else if (char === "\r" || char === "\n") {
      if (char === "\r" && source[index + 1] === "\n") index += 1;
      endRow();
    } else {
      value += char;
      started = true;
    }
  }

  if (value !== "" || row.length > 0 || started) endRow();

  // Linhas finais vazias (arquivo terminado em quebra de linha) não são linhas da tabela.
  while (rows.length > 0 && rows[rows.length - 1]!.every((item) => item === "")) rows.pop();

  const width = rows.reduce((largest, line) => Math.max(largest, line.length), 0);

  return rows.map((line) => [...line, ...Array.from({ length: width - line.length }, () => "")]);
}
