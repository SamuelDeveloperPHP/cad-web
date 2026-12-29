import type { SurveyPointInput } from "@cad-web/cad-core";
import { serializeCoordinateTableToCsv, serializeGridTableToCsv, serializeSurveyPointsToCsv } from "@cad-web/cad-io";
import { downloadBlob } from "./dxfExportService";

/**
 * Arquivos de pontos topográficos no app: leitura com a codificação certa (UTF-8, senão Windows-1252, a que os
 * coletores e planilhas brasileiras gravam) e gravação da lista de pontos em CSV (UTF-8 com BOM, que o Excel abre).
 */

// Texto do arquivo: UTF-8 estrito; se houver bytes inválidos, Windows-1252 (acentos de "Descrição" e "Cota").
export function decodeSurveyBytes(bytes: ArrayBuffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

export async function readSurveyTextFile(file: File): Promise<string> {
  return decodeSurveyBytes(await file.arrayBuffer());
}

export function downloadSurveyPointsCsv(points: ReadonlyArray<SurveyPointInput>, filename = "cad-web-pontos.csv"): void {
  const csv = serializeSurveyPointsToCsv(points);

  downloadBlob(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }), filename);
}

/** Planilha da tabela de coordenadas (o texto já traz a marca de ordem de bytes). */
export function downloadCoordinateTableCsv(table: Parameters<typeof serializeCoordinateTableToCsv>[0], filename = "cad-web-coordenadas.csv"): void {
  downloadBlob(new Blob([serializeCoordinateTableToCsv(table)], { type: "text/csv;charset=utf-8" }), filename);
}

// Conteúdo da tabela em grade em CSV para planilhas (UTF-8 com BOM, ";").
export function downloadGridTableCsv(table: Parameters<typeof serializeGridTableToCsv>[0], filename = "cad-web-tabela.csv"): void {
  downloadBlob(new Blob([serializeGridTableToCsv(table)], { type: "text/csv;charset=utf-8" }), filename);
}
