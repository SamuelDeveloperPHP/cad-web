import { extractBlockAttributes, findLayout, type CadDocument } from "@cad-web/cad-core";
import { parseDrawingBuffer, parseJsonDocument } from "./documentParser";
import type { DrawingImportResult } from "./readDrawing";
import { encodeDxfBytes, parseSvgDocument, serializeBlockAttributesToCsv, serializeCadDocument, serializeCadDocumentToDxf, serializeCadDocumentToSvg, serializeLayoutToSvg, type DxfUnitlessUnit } from "@cad-web/cad-io";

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

// A folha de um layout (papel, objetos, janelas recortadas e moldura) como SVG; false se o layout não existe.
export function downloadLayoutSvg(document: CadDocument, layoutId: string): boolean {
  const layout = findLayout(document, layoutId);

  if (layout === undefined) {
    return false;
  }

  const blob = new Blob([serializeLayoutToSvg(document, layoutId)], { type: "image/svg+xml" });
  const url = URL.createObjectURL(blob);
  const anchor = documentCreateDownloadAnchor(url, `${layout.name.replace(/[^\p{L}\p{N}._-]+/gu, "_") || "layout"}.svg`);

  anchor.click();
  URL.revokeObjectURL(url);
  return true;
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
export async function readDrawingFile(file: File, forcedUnit?: DxfUnitlessUnit): Promise<DrawingImportResult> {
  return parseDrawingBuffer(await file.arrayBuffer(), `dxf_${Date.now()}`, forcedUnit);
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
