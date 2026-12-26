import type { SheetNumbering } from "@cad-web/cad-core";

// Preferência de numeração das folhas (ordem, início, formato e prefixo do desenho nº), lembrada neste navegador.
const KEY = "cad-web.sheet-numbering";

export const DEFAULT_SHEET_NUMBERING: Required<Pick<SheetNumbering, "order" | "start" | "format" | "drawingPrefix">> = {
  order: "position",
  start: 1,
  format: "n/N",
  drawingPrefix: ""
};

export function loadSheetNumbering(): SheetNumbering {
  try {
    const raw = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as Partial<SheetNumbering> | null;

    if (raw === null || typeof raw !== "object") {
      return DEFAULT_SHEET_NUMBERING;
    }

    return {
      order: raw.order === "document" ? "document" : "position",
      start: typeof raw.start === "number" && Number.isFinite(raw.start) ? Math.max(0, Math.min(9999, Math.floor(raw.start))) : 1,
      format: raw.format === "n" ? "n" : "n/N",
      drawingPrefix: typeof raw.drawingPrefix === "string" ? raw.drawingPrefix.slice(0, 20) : ""
    };
  } catch {
    return DEFAULT_SHEET_NUMBERING;
  }
}

export function storeSheetNumbering(numbering: SheetNumbering): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(numbering));
  } catch {
    // Sem armazenamento local (modo privativo): a preferência vale só nesta sessão.
  }
}
