import type { PlotFontProvider, PlotFontStyle } from "@cad-web/cad-io";

/**
 * Fontes embutidas no PDF (DejaVu Sans normal e negrito, restritas a latim estendido, grego, cirílico e símbolos): o
 * arquivo é um recurso do app (`public/fonts`), baixado só na primeira vez que um PDF precisa dele e guardado pelo
 * navegador. Se o download falhar, o PDF sai sem a fonte (o texto fora do WinAnsi vira "?" e o resumo avisa) e a próxima
 * plotagem tenta de novo.
 */

const FONT_FILES: Readonly<Record<PlotFontStyle, string>> = {
  regular: "fonts/dejavu-sans.ttf",
  bold: "fonts/dejavu-sans-bold.ttf"
};

/** Endereço do arquivo da fonte (respeita o `base` do Vite: `/app/` em produção). */
export function plotFontUrl(style: PlotFontStyle, base: string = import.meta.env.BASE_URL): string {
  return `${base}${FONT_FILES[style]}`;
}

export type PlotFontFetch = (url: string) => Promise<Response>;

/** Cria o provedor de fontes; `fetchFont` e `base` existem para os testes. */
export function createPlotFontProvider(fetchFont: PlotFontFetch = (url) => fetch(url), base: string = import.meta.env.BASE_URL): PlotFontProvider {
  const cache = new Map<PlotFontStyle, Promise<Uint8Array | null>>();

  return (style) => {
    let pending = cache.get(style);

    if (pending === undefined) {
      pending = (async () => {
        try {
          const response = await fetchFont(plotFontUrl(style, base));

          if (!response.ok) {
            return null;
          }

          const bytes = new Uint8Array(await response.arrayBuffer());

          // O servidor de página única devolve o HTML do app quando o arquivo falta: só vale um TrueType de verdade.
          return bytes.length > 1024 && bytes[0] === 0 && bytes[1] === 1 && bytes[2] === 0 && bytes[3] === 0 ? bytes : null;
        } catch {
          return null;
        }
      })();
      cache.set(style, pending);
      // Falha não fica guardada: a próxima plotagem tenta de novo.
      void pending.then((bytes) => {
        if (bytes === null) cache.delete(style);
      });
    }

    return pending;
  };
}

export const plotFontProvider: PlotFontProvider = createPlotFontProvider();
