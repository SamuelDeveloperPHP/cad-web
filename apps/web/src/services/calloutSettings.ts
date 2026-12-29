import type { DimensionArrowType, MultiLeaderFrame, MultiLeaderLineType } from "@cad-web/cad-geometry";

// Aparência da chamada múltipla lembrada neste navegador (como o estilo corrente do MLEADER).
export type LeaderStyleSettings = Readonly<{
  leaderType: MultiLeaderLineType;
  arrowType: DimensionArrowType;
  frame: MultiLeaderFrame | "none";
  // Altura do texto na unidade de trabalho; vazio = a sugerida para o desenho.
  textHeight: string;
  content: "text" | "block";
  blockName: string;
  blockScale: string;
}>;

// Nova tabela: tamanho e textos iniciais lembrados.
export type NewTableSettings = Readonly<{
  rows: string;
  columns: string;
  textHeight: string;
  columnWidth: string;
  titleRow: boolean;
  headerRow: boolean;
  openEditor: boolean;
}>;

const LEADER_KEY = "cad-web:callout:leader-style";
const TABLE_KEY = "cad-web:callout:new-table";

export const DEFAULT_LEADER_STYLE: LeaderStyleSettings = {
  leaderType: "straight",
  arrowType: "arrow",
  frame: "none",
  textHeight: "",
  content: "text",
  blockName: "",
  blockScale: "1"
};

export const DEFAULT_NEW_TABLE: NewTableSettings = {
  rows: "5",
  columns: "3",
  textHeight: "",
  columnWidth: "",
  titleRow: true,
  headerRow: true,
  openEditor: true
};

function read<T extends object>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);

    if (raw === null) {
      return fallback;
    }

    const parsed: unknown = JSON.parse(raw);

    return typeof parsed === "object" && parsed !== null ? { ...fallback, ...(parsed as Partial<T>) } : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: object): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Sem armazenamento disponível a escolha vale só para esta janela.
  }
}

export const loadLeaderStyle = (): LeaderStyleSettings => read(LEADER_KEY, DEFAULT_LEADER_STYLE);
export const storeLeaderStyle = (value: LeaderStyleSettings): void => write(LEADER_KEY, value);
export const loadNewTable = (): NewTableSettings => read(TABLE_KEY, DEFAULT_NEW_TABLE);
export const storeNewTable = (value: NewTableSettings): void => write(TABLE_KEY, value);
