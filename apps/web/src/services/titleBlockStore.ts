import type { SheetFields } from "@cad-web/cad-core";

// Campos do carimbo que se repetem de um desenho para outro (escritório e responsável), lembrados neste navegador.
// Projeto, título, ART e afins são de cada desenho e não são guardados.
const KEY = "cad-web.title-block";
const REMEMBERED = ["EMPRESA", "DESENHISTA", "PROJETISTA", "RESPONSAVEL", "REGISTRO"] as const;

export function loadTitleBlock(): SheetFields {
  try {
    const raw = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as Record<string, unknown> | null;

    if (raw === null || typeof raw !== "object") {
      return {};
    }

    return Object.fromEntries(REMEMBERED.flatMap((tag) => {
      const value = raw[tag];
      return typeof value === "string" && value !== "" ? [[tag, value.slice(0, 200)]] : [];
    }));
  } catch {
    return {};
  }
}

// Guarda os campos informados; um campo apagado deixa de ser lembrado e um que não veio fica como está.
export function storeTitleBlock(fields: SheetFields): void {
  const next: Record<string, string> = { ...loadTitleBlock() };

  for (const tag of REMEMBERED) {
    const value = fields[tag];

    if (value === "") {
      delete next[tag];
    } else if (value !== undefined) {
      next[tag] = value;
    }
  }

  try {
    window.localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Sem armazenamento local (modo privativo): os dados valem só nesta janela.
  }
}
