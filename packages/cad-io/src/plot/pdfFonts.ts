/**
 * Fontes padrão do PDF (as 14 que todo leitor traz, sem embutir nada) com a codificação WinAnsi (Windows-1252),
 * que cobre o português. Aqui ficam a escolha da fonte pela família do texto do CAD, a conversão de texto para
 * bytes WinAnsi e as larguras (Helvetica pelo AFM padrão; Times e Courier aproximadas) usadas só para alinhar
 * texto centralizado ou à direita.
 */

export type PdfFontName =
  | "Helvetica" | "Helvetica-Bold" | "Helvetica-Oblique" | "Helvetica-BoldOblique"
  | "Times-Roman" | "Times-Bold" | "Times-Italic" | "Times-BoldItalic"
  | "Courier" | "Courier-Bold" | "Courier-Oblique" | "Courier-BoldOblique";

export type PdfFontFamily = "Helvetica" | "Times" | "Courier";

/** Família PDF de um `fontFamily` do CAD (ex.: "Arial, sans-serif" → Helvetica; "Times New Roman" → Times). */
export function pdfFontFamily(fontFamily: string | undefined): PdfFontFamily {
  const family = (fontFamily ?? "").toLowerCase();

  if (/courier|consolas|monospace|mono\b|lucida console/.test(family)) {
    return "Courier";
  }

  if (/times|georgia|garamond|palatino|cambria|\bserif\b/.test(family) && !/sans/.test(family)) {
    return "Times";
  }

  return "Helvetica";
}

export function pdfFontName(fontFamily: string | undefined, bold: boolean, italic: boolean): PdfFontName {
  const family = pdfFontFamily(fontFamily);

  if (family === "Times") {
    return bold ? (italic ? "Times-BoldItalic" : "Times-Bold") : italic ? "Times-Italic" : "Times-Roman";
  }

  const suffix = bold ? (italic ? "-BoldOblique" : "-Bold") : italic ? "-Oblique" : "";
  return `${family}${suffix}` as PdfFontName;
}

// Caracteres de 0x80 a 0x9F do Windows-1252 que não existem no Latin-1.
const WIN_ANSI_HIGH: ReadonlyMap<string, number> = new Map([
  ["€", 0x80], ["‚", 0x82], ["ƒ", 0x83], ["„", 0x84], ["…", 0x85], ["†", 0x86], ["‡", 0x87], ["ˆ", 0x88], ["‰", 0x89],
  ["Š", 0x8a], ["‹", 0x8b], ["Œ", 0x8c], ["Ž", 0x8e], ["‘", 0x91], ["’", 0x92], ["“", 0x93], ["”", 0x94], ["•", 0x95],
  ["–", 0x96], ["—", 0x97], ["˜", 0x98], ["™", 0x99], ["š", 0x9a], ["›", 0x9b], ["œ", 0x9c], ["ž", 0x9e], ["Ÿ", 0x9f]
]);

/** Caracteres que não ocupam espaço nem têm glifo: controles, marcas de direção, juntador de largura zero, seletores de variação e hífen opcional. */
export function isIgnorableCharacter(codePoint: number): boolean {
  return (
    (codePoint < 0x20 && codePoint !== 0x09) ||
    (codePoint >= 0x7f && codePoint < 0xa0) ||
    (codePoint >= 0x200b && codePoint <= 0x200f) ||
    (codePoint >= 0x202a && codePoint <= 0x202e) ||
    (codePoint >= 0x2060 && codePoint <= 0x2064) ||
    (codePoint >= 0xfe00 && codePoint <= 0xfe0f) ||
    codePoint === 0xfeff ||
    codePoint === 0xad
  );
}

/** Byte WinAnsi de um caractere; `null` se a fonte padrão não o tem (vira "?" no texto). */
export function winAnsiByte(character: string): number | null {
  const code = character.codePointAt(0)!;

  if (code >= 0x20 && code <= 0x7e) return code;
  if (code >= 0xa0 && code <= 0xff) return code;
  return WIN_ANSI_HIGH.get(character) ?? null;
}

/** Texto em bytes WinAnsi; o que a fonte não tem vira "?" e conta em `missing`. */
export function encodeWinAnsi(text: string): Readonly<{ bytes: Uint8Array; missing: number }> {
  const bytes: number[] = [];
  let missing = 0;

  for (const character of text) {
    if (character === "\t") {
      bytes.push(0x20, 0x20, 0x20, 0x20);
      continue;
    }

    if (isIgnorableCharacter(character.codePointAt(0)!)) {
      continue;
    }

    const byte = winAnsiByte(character);

    if (byte === null) {
      bytes.push(0x3f);
      missing += 1;
    } else {
      bytes.push(byte);
    }
  }

  return { bytes: Uint8Array.from(bytes), missing };
}

/** O texto cabe todo nas fontes padrão do PDF (WinAnsi)? Controles e marcas invisíveis não contam. */
export function isWinAnsiText(text: string): boolean {
  for (const character of text) {
    if (character !== "\t" && !isIgnorableCharacter(character.codePointAt(0)!) && winAnsiByte(character) === null) {
      return false;
    }
  }

  return true;
}

// Larguras da Helvetica (AFM padrão, 1/1000 em) dos caracteres 32 a 126.
const HELVETICA_ASCII: ReadonlyArray<number> = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584
];

// Símbolos do Latin-1 e da faixa 0x80–0x9F (os acentuados usam a largura da letra base).
const HELVETICA_SYMBOLS: ReadonlyMap<string, number> = new Map([
  ["¡", 333], ["¢", 556], ["£", 556], ["¤", 556], ["¥", 556], ["¦", 260], ["§", 556], ["¨", 333], ["©", 737], ["ª", 370],
  ["«", 556], ["¬", 584], ["®", 737], ["¯", 333], ["°", 400], ["±", 584], ["²", 333], ["³", 333], ["´", 333], ["µ", 556],
  ["¶", 537], ["·", 278], ["¸", 333], ["¹", 333], ["º", 365], ["»", 556], ["¼", 834], ["½", 834], ["¾", 834], ["¿", 611],
  ["Æ", 1000], ["Ð", 722], ["×", 584], ["Ø", 778], ["Þ", 667], ["ß", 611], ["æ", 889], ["ð", 556], ["÷", 584], ["ø", 611],
  ["þ", 556], ["€", 556], ["–", 556], ["—", 1000], ["‘", 222], ["’", 222], ["“", 333], ["”", 333], ["•", 350], ["…", 1000],
  ["™", 1000], ["Œ", 1000], ["œ", 944]
]);

function helveticaWidth(character: string): number {
  const code = character.codePointAt(0)!;

  if (code >= 32 && code <= 126) {
    return HELVETICA_ASCII[code - 32]!;
  }

  const symbol = HELVETICA_SYMBOLS.get(character);

  if (symbol !== undefined) {
    return symbol;
  }

  const base = character.normalize("NFD")[0]!;
  const baseCode = base.codePointAt(0)!;
  return baseCode >= 32 && baseCode <= 126 && base !== character ? HELVETICA_ASCII[baseCode - 32]! : 556;
}

/**
 * Largura do texto em "em" (multiplique pelo tamanho da fonte). Helvetica usa o AFM; o negrito soma 6 %, o Times
 * usa 90 % da Helvetica e o Courier tem 0,6 fixo: aproximações que só servem para alinhar à direita ou ao centro.
 */
export function pdfTextWidthEm(text: string, font: PdfFontName): number {
  if (font.startsWith("Courier")) {
    return [...text].length * 0.6;
  }

  let units = 0;

  for (const character of text) {
    units += character === "\t" ? 4 * 278 : isIgnorableCharacter(character.codePointAt(0)!) ? 0 : helveticaWidth(character);
  }

  const family = font.startsWith("Times") ? 0.9 : 1;
  const weight = font.includes("Bold") ? 1.06 : 1;
  return (units / 1000) * family * weight;
}
