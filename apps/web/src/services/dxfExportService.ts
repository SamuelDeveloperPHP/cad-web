import type { CadDocument } from "@cad-web/cad-core";
import { createDxfExport, type DxfExportDimensionMode, type DxfExportOptions, type DxfExportReport, type DxfExportUnit, type DxfExportVersion } from "@cad-web/cad-io";
import { yieldToMain } from "./cadDocumentStorage";

/**
 * Exportação DXF no app: o gerador do cad-io produz o arquivo em pedaços e a coleta cede o controle ao navegador
 * a cada fatia, então um desenho de dezenas de milhares de objetos não congela pan, zoom nem a digitação.
 * Também guarda as últimas opções escolhidas (versão, unidade e modo das cotas).
 */

export const CAD_DXF_EXPORT_OPTIONS_STORAGE_KEY = "cad-web.dxfExportOptions";

// Fatia máxima (ms) de geração contínua antes de devolver o controle à interface.
const EXPORT_SLICE_MS = 8;

export type DxfExportChoices = Readonly<{
  version: DxfExportVersion;
  unit: DxfExportUnit;
  dimensions: DxfExportDimensionMode;
}>;

export const DEFAULT_DXF_EXPORT_CHOICES: DxfExportChoices = { version: "R2018", unit: "auto", dimensions: "native" };

const VERSIONS: ReadonlyArray<DxfExportVersion> = ["R2000", "R2018"];
const UNITS: ReadonlyArray<DxfExportUnit> = ["auto", "um", "mm", "cm", "m", "km", "in"];
const DIMENSION_MODES: ReadonlyArray<DxfExportDimensionMode> = ["native", "exploded"];

export function loadDxfExportChoices(): DxfExportChoices {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(CAD_DXF_EXPORT_OPTIONS_STORAGE_KEY) ?? "null");

    if (typeof parsed !== "object" || parsed === null) {
      return DEFAULT_DXF_EXPORT_CHOICES;
    }

    const record = parsed as Record<string, unknown>;

    return {
      version: VERSIONS.find((value) => value === record.version) ?? DEFAULT_DXF_EXPORT_CHOICES.version,
      unit: UNITS.find((value) => value === record.unit) ?? DEFAULT_DXF_EXPORT_CHOICES.unit,
      dimensions: DIMENSION_MODES.find((value) => value === record.dimensions) ?? DEFAULT_DXF_EXPORT_CHOICES.dimensions
    };
  } catch {
    return DEFAULT_DXF_EXPORT_CHOICES;
  }
}

export function storeDxfExportChoices(choices: DxfExportChoices): void {
  try {
    localStorage.setItem(CAD_DXF_EXPORT_OPTIONS_STORAGE_KEY, JSON.stringify(choices));
  } catch {
    // Lembrar as opções é conveniência: sem armazenamento, a exportação segue normalmente.
  }
}

export type DxfExportResult = Readonly<{ blob: Blob; report: DxfExportReport }>;

// Gera o DXF cedendo o controle entre fatias; o Blob guarda os pedaços sem concatenar uma string gigante.
export async function exportDxfDocument(document: CadDocument, options: DxfExportOptions): Promise<DxfExportResult> {
  const exported = createDxfExport(document, options);
  const parts: string[] = [];
  let sliceStart = performance.now();

  for (const chunk of exported.chunks) {
    parts.push(chunk);

    if (performance.now() - sliceStart > EXPORT_SLICE_MS) {
      await yieldToMain();
      sliceStart = performance.now();
    }
  }

  return { blob: new Blob(parts, { type: "application/dxf" }), report: exported.report() };
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = window.document.createElement("a");

  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  anchor.click();
  // O download começa depois do clique; revogar na hora cancela arquivos grandes em alguns navegadores.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function describeDxfExport(report: DxfExportReport, filename: string): ReadonlyArray<string> {
  const skipped = Object.entries(report.skipped).map(([reason, count]) => `${count} × ${reason}`);

  return [
    `${filename}: ${report.entities} objects, ${report.blocks} blocks, ${report.layers} layers (${report.version}, units: ${report.unit}).`,
    ...(skipped.length > 0 ? [`Not exported: ${skipped.join(", ")}.`] : []),
    ...report.warnings
  ];
}
