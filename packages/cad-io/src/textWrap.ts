/**
 * Quebra de texto pela largura da caixa, como o MTEXT do AutoCAD faz: o documento guarda o texto já em linhas, então
 * a quebra é feita uma vez, na importação, medindo com as larguras da fonte.
 */

import { pdfTextWidthEm, type PdfFontName } from "./plot/pdfFonts";

/**
 * Quebra cada parágrafo (separado por \n) nos espaços, de modo que as linhas caibam em `maxWidthEm`. Uma palavra
 * maior que a caixa fica sozinha na sua linha, sem ser partida. O espaço que não quebra (U+00A0) é respeitado.
 */
export function wrapText(content: string, maxWidthEm: number, font: PdfFontName): string {
  if (!(maxWidthEm > 0)) {
    return content;
  }

  const width = (text: string): number => pdfTextWidthEm(text.replace(/\u00a0/g, " "), font);

  return content
    .split("\n")
    .map((paragraph) => {
      const lines: string[] = [];
      let line = "";
      let used = 0;

      // Cada pedaço é uma palavra com os espaços que a precedem.
      for (const token of paragraph.match(/ *[^ ]+/g) ?? [paragraph]) {
        const size = width(token);

        if (line !== "" && used + size > maxWidthEm) {
          lines.push(line);
          line = token.replace(/^ +/, "");
          used = width(line);
        } else {
          line += token;
          used += size;
        }
      }

      lines.push(line);
      return lines.join("\n");
    })
    .join("\n");
}
