import { convertDwgToDxf, isDwg } from "@cad-web/cad-dwg";
import { parseDxfDocumentWithReport, type DxfImportOptions, type DxfImportResult } from "@cad-web/cad-io";

// O que se sabe do DWG de origem; null quando o arquivo já era DXF.
export type DwgSummary = Readonly<{ release: string; warnings: ReadonlyArray<string> }>;
export type DrawingImportResult = DxfImportResult & Readonly<{ dwg: DwgSummary | null }>;

/** Lê um DWG ou um DXF, reconhecidos pelo conteúdo: o DWG é convertido em DXF antes de ir ao importador. */
export async function readDrawing(bytes: Uint8Array, options: DxfImportOptions): Promise<DrawingImportResult> {
  if (!isDwg(bytes)) {
    return { ...parseDxfDocumentWithReport(bytes, options), dwg: null };
  }

  const { dxf, release, warnings } = await convertDwgToDxf(bytes);
  return { ...parseDxfDocumentWithReport(dxf, options), dwg: { release, warnings } };
}
