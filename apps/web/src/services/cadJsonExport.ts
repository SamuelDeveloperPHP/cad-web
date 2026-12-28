import { extractBlockAttributes, type CadDocument } from "@cad-web/cad-core";
import { parseDrawingBuffer, parseJsonDocument } from "./documentParser";
import type { DrawingImportResult } from "./readDrawing";
import { encodeDxfBytes, parseSvgDocument, serializeBlockAttributesToCsv, serializeCadDocument, serializeCadDocumentToDxf, serializeCadDocumentToSvg, type DxfUnitlessUnit } from "@cad-web/cad-io";

export function downloadCadDocument(document: CadDocument): void {
  const blob = new Blob([serializeCadDocument(document)], {
    type: "application/json"
  });
  const url = URL.createObjectURL(blob);
  const anchor = documentCreateDownloadAnchor(url, "cad-web-drawing.json");

  anchor.click();
  URL.revokeObjectURL(url);
}

export function downloadSvgDocument(document: CadDocument): void {
  const blob = new Blob([serializeCadDocumentToSvg(document)], {
    type: "image/svg+xml"
  });
  const url = URL.createObjectURL(blob);
  const anchor = documentCreateDownloadAnchor(url, "cad-web-drawing.svg");

  anchor.click();
  URL.revokeObjectURL(url);
}

export function downloadDxfDocument(document: CadDocument): void {
  const blob = new Blob([encodeDxfBytes(serializeCadDocumentToDxf(document))], {
    type: "application/dxf"
  });
  const url = URL.createObjectURL(blob);
  const anchor = documentCreateDownloadAnchor(url, "cad-web-drawing.dxf");

  anchor.click();
  URL.revokeObjectURL(url);
}

// Lista de atributos (quantitativos); false quando nenhuma inserção tem atributos.
export function downloadAttributesCsv(document: CadDocument): boolean {
  if (extractBlockAttributes(document).rows.length === 0) {
    return false;
  }

  const blob = new Blob([serializeBlockAttributesToCsv(document)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = documentCreateDownloadAnchor(url, "cad-web-atributos.csv");

  anchor.click();
  URL.revokeObjectURL(url);
  return true;
}

export async function readCadDocumentFile(file: File): Promise<CadDocument> {
  return parseJsonDocument(await file.text());
}

// DWG ou DXF; a análise roda em um Worker (ver documentParser).
export async function readDrawingFile(file: File, unitlessUnit?: DxfUnitlessUnit): Promise<DrawingImportResult> {
  return parseDrawingBuffer(await file.arrayBuffer(), `dxf_${Date.now()}`, unitlessUnit);
}

export async function readSvgDocumentFile(file: File): Promise<CadDocument> {
  return parseSvgDocument(await file.text());
}

function documentCreateDownloadAnchor(url: string, filename: string): HTMLAnchorElement {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";

  return anchor;
}
