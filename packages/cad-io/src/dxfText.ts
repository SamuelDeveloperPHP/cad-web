/**
 * Textos do DXF: códigos especiais do TEXT (%%d, %%p, %%c), escapes Unicode (\U+XXXX), a notação de circunflexo
 * dos caracteres de controle (^J quebra a linha, ^I é tabulação, "^ " é o próprio circunflexo) e a formatação em linha
 * do MTEXT (\P, \f, \C, \H, \S, chaves...), reduzidos a texto simples (várias linhas separadas por \n).
 */

// No DXF a altura do texto é a das maiúsculas; na tela a altura é o corpo da fonte (Arial, cujas maiúsculas
// medem 0,716 do corpo). Os exportadores multiplicam pela razão e o importador divide, em todo texto, para
// o tamanho ser o mesmo do AutoCAD e a ida e volta não mudar nada.
export const DXF_TEXT_CAP_RATIO = 0.716;
// No MTEXT, o fator 1 de espaçamento (grupo 44) vale 5/3 da altura das maiúsculas entre as linhas de base.
export const DXF_MTEXT_LINE_RATIO = 5 / 3;

// Estilos de texto gravados pelo exportador R12.
export const DXF_TEXT_STYLE_PREFIX = "CADWEB_";
export const DXF_DEFAULT_TEXT_STYLE = "CADWEB_ARIAL";

const SPECIAL_CODES: Readonly<Record<string, string>> = { d: "°", p: "±", c: "Ø", "%": "%" };

// Escapes de caractere comuns aos dois tipos de texto.
function decodeEscapes(text: string): string {
  return text
    .replace(/\\U\+([0-9A-Fa-f]{4})/g, (_match, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/%%([dDpPcC%])/g, (_match, code: string) => SPECIAL_CODES[code.toLowerCase()] ?? "")
    // Sublinhado e sobrelinha (%%u, %%o) não têm equivalente no texto simples.
    .replace(/%%[uUoO]/g, "");
}

// O DXF grava os caracteres de controle como circunflexo + letra. Só os de texto são interpretados; o resto fica
// como está, para não estragar um "m^2" escrito sem escape por outros programas.
const CARET_CODES: Readonly<Record<string, string>> = { J: "\n", I: "    ", M: "", " ": "^" };

export function decodeCaret(text: string): string {
  return text.replace(/\^([IJM ])/g, (_match, code: string) => CARET_CODES[code]!);
}

/** Inverso de `decodeCaret` para a exportação: o circunflexo literal vira "^ ". */
export function encodeCaret(text: string): string {
  return text.replace(/\^/g, "^ ");
}

// Nomes de camada e de bloco: só os escapes \U+XXXX (R2000 grava assim o que não é ASCII).
export function decodeDxfName(name: string): string {
  return name.replace(/\\U\+([0-9A-Fa-f]{4})/g, (_match, hex: string) => String.fromCodePoint(parseInt(hex, 16)));
}

export function decodeDxfText(text: string): string {
  return decodeEscapes(decodeCaret(text));
}

/** Formatação do texto inteiro reconhecida num MTEXT (o que vale para a maior parte dos caracteres visíveis). */
export type MtextFormat = Readonly<{
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  fontFamily?: string;
  widthFactor?: number;
  oblique?: number;
}>;

export type ParsedMtext = Readonly<{
  content: string;
  format: MtextFormat;
  // Há trechos com formatação diferente do restante (negrito só numa palavra, por exemplo): o texto guarda só a
  // formatação predominante.
  mixed: boolean;
}>;

type RunState = { bold?: boolean; italic?: boolean; underline?: boolean; family?: string; width?: number; oblique?: number };

// Quantos caracteres visíveis cada valor de cada propriedade cobre.
type Tally = Map<string, Map<string, number>>;

function tally(counts: Tally, key: string, value: string): void {
  const values = counts.get(key) ?? new Map<string, number>();
  values.set(value, (values.get(value) ?? 0) + 1);
  counts.set(key, values);
}

/**
 * Interpreta o conteúdo de um MTEXT: texto simples (quebras \P viram \n; empilhados \S a/b; viram "a/b") e a
 * formatação em linha (fonte com negrito e itálico, sublinhado, largura e inclinação). O CAD-WEB guarda a formatação
 * por texto, não por trecho: vale a predominante, e `mixed` avisa quando havia trechos diferentes. Altura, cor,
 * rastreamento e alinhamento em linha são descartados; chaves delimitam o alcance dos comandos.
 *
 * Com `keepHardSpaces`, o espaço que não quebra (\~) sai como U+00A0, para a quebra por largura o respeitar.
 */
export function parseMtext(source: string, options: Readonly<{ keepHardSpaces?: boolean }> = {}): ParsedMtext {
  let result = "";
  let index = 0;
  let state: RunState = {};
  const stack: RunState[] = [];
  const counts: Tally = new Map();
  let visible = 0;

  const emit = (text: string): void => {
    result += text;

    for (const char of text) {
      if (char === "\n" || char === " ") {
        continue;
      }

      visible += 1;
      tally(counts, "bold", String(state.bold === true));
      tally(counts, "italic", String(state.italic === true));
      tally(counts, "underline", String(state.underline === true));
      tally(counts, "family", state.family ?? "");
      tally(counts, "width", String(state.width ?? ""));
      tally(counts, "oblique", String(state.oblique ?? ""));
    }
  };

  while (index < source.length) {
    const char = source[index]!;

    if (char === "{") {
      stack.push(state);
      state = { ...state };
      index += 1;
      continue;
    }

    if (char === "}") {
      state = stack.pop() ?? state;
      index += 1;
      continue;
    }

    if (char === "^") {
      const control = CARET_CODES[source[index + 1] ?? ""];

      if (control === "\n") {
        result += "\n";
      } else {
        emit(control ?? char);
      }

      index += control === undefined ? 1 : 2;
      continue;
    }

    if (char !== "\\") {
      emit(char);
      index += 1;
      continue;
    }

    const code = source[index + 1];

    if (code === undefined) {
      break;
    }

    // Escapes literais.
    if (code === "\\" || code === "{" || code === "}") {
      emit(code);
      index += 2;
      continue;
    }

    // \P quebra o parágrafo; \p...; só define as propriedades dele (recuos, tabulações, alinhamento).
    if (code === "P") {
      result += "\n";
      index += 2;
      continue;
    }

    if (code === "p") {
      const end = source.indexOf(";", index);
      index = end === -1 ? source.length : end + 1;
      continue;
    }

    if (code === "~") {
      result += options.keepHardSpaces === true ? "\u00a0" : " ";
      index += 2;
      continue;
    }

    // Sublinhado liga (\L) e desliga (\l); sobrelinha e tachado não têm equivalente.
    if (code === "L" || code === "l") {
      state = { ...state, underline: code === "L" };
      index += 2;
      continue;
    }

    if ("OoKk".includes(code)) {
      index += 2;
      continue;
    }

    if (code === "U" && source[index + 2] === "+") {
      const hex = source.slice(index + 3, index + 7);

      if (/^[0-9A-Fa-f]{4}$/.test(hex)) {
        emit(String.fromCodePoint(parseInt(hex, 16)));
        index += 7;
        continue;
      }
    }

    if (code === "S") {
      const end = source.indexOf(";", index);
      const stackText = source.slice(index + 2, end === -1 ? source.length : end);
      // No DXF o separador de tolerância é o circunflexo, gravado como "^ ".
      emit(stackText.replace(/\^ ?|#/g, "/"));
      index = end === -1 ? source.length : end + 1;
      continue;
    }

    // Comandos com argumento até o ponto e vírgula: fonte, cor, altura, largura, inclinação, rastreamento, alinhamento.
    if ("fFCcHhWwQqTtAa".includes(code)) {
      const end = source.indexOf(";", index);
      const argument = source.slice(index + 2, end === -1 ? source.length : end);
      index = end === -1 ? source.length : end + 1;

      if (code === "f" || code === "F") {
        const [family = "", ...flags] = argument.split("|");
        const bold = flags.find((flag) => /^b[01]$/.test(flag));
        const italic = flags.find((flag) => /^i[01]$/.test(flag));
        state = {
          ...state,
          ...(family.trim() !== "" ? { family: family.trim() } : {}),
          ...(bold !== undefined ? { bold: bold === "b1" } : {}),
          ...(italic !== undefined ? { italic: italic === "i1" } : {})
        };
      } else if (code === "W" || code === "w") {
        const width = Number(argument);
        state = { ...state, ...(Number.isFinite(width) && width > 0 ? { width } : {}) };
      } else if (code === "Q" || code === "q") {
        const oblique = Number(argument);
        state = { ...state, ...(Number.isFinite(oblique) && Math.abs(oblique) < 90 ? { oblique } : {}) };
      }

      continue;
    }

    // Escape desconhecido: mantém o caractere seguinte.
    emit(code);
    index += 2;
  }

  // Valor predominante de cada propriedade (mais da metade dos caracteres visíveis) e se algum trecho diverge.
  const dominant = (key: string): { value: string; share: number } => {
    const values = counts.get(key) ?? new Map<string, number>();
    let best = { value: "", share: 0 };

    for (const [value, count] of values) {
      if (count > best.share) {
        best = { value, share: count };
      }
    }

    return best;
  };
  const bold = dominant("bold");
  const italic = dominant("italic");
  const underline = dominant("underline");
  const family = dominant("family");
  const width = dominant("width");
  const oblique = dominant("oblique");
  const mixed = visible > 0 && [bold, italic, underline, family, width, oblique].some((entry) => entry.share < visible);
  const widthFactor = Number(width.value);
  const obliqueDegrees = Number(oblique.value);

  return {
    content: decodeEscapes(result),
    mixed,
    format: {
      ...(bold.value === "true" ? { bold: true } : {}),
      ...(italic.value === "true" ? { italic: true } : {}),
      ...(underline.value === "true" ? { underline: true } : {}),
      ...(family.value !== "" ? { fontFamily: family.value } : {}),
      ...(width.value !== "" && Number.isFinite(widthFactor) && widthFactor !== 1 ? { widthFactor } : {}),
      ...(oblique.value !== "" && Number.isFinite(obliqueDegrees) && obliqueDegrees !== 0 ? { oblique: obliqueDegrees } : {})
    }
  };
}

/**
 * Reduz o conteúdo de um MTEXT a texto simples. Quebras (\P) viram \n; empilhados (\S a/b;) viram "a/b";
 * comandos de fonte, cor, altura, largura, inclinação e rastreamento são descartados; chaves só agrupam.
 */
export function stripMtextFormatting(source: string): string {
  return parseMtext(source).content;
}
