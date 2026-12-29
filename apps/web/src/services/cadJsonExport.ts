import { extractBlockAttributes, findLayout, type CadDocument } from "@cad-web/cad-core";
import { parseDrawingBuffer, parseJsonDocument } from "./documentParser";
import { countUnavailableImages, loadSvgImageSource } from "./plotImages";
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

// Resultado da exportação SVG: quantas imagens ficaram só como moldura por falta do arquivo neste navegador.
export type SvgDownloadResult = Readonly<{ missingImages: number }>;

// Baixa o desenho como SVG; as imagens vão embutidas (data:) quando o arquivo está neste navegador.
export async function downloadSvgDocument(document: CadDocument): Promise<SvgDownloadResult> {
  const imageSource = await loadSvgImageSource(document);
  const blob = new Blob([serializeCadDocumentToSvg(document, { imageSource })], {
    type: "image/svg+xml"
  });
  const url = URL.createObjectURL(blob);
  const anchor = documentCreateDownloadAnchor(url, "cad-web-drawing.svg");

  anchor.click();
  URL.revokeObjectURL(url);
  return { missingImages: await countUnavailableImages(document) };
}

// A folha de um layout (papel, objetos, janelas recortadas e moldura) como SVG; null se o layout não existe.
export async function downloadLayoutSvg(document: CadDocument, layoutId: string): Promise<SvgDownloadResult | null> {
  const layout = findLayout(document, layoutId);

  if (layout === undefined) {
    return null;
  }

  const imageSource = await loadSvgImageSource(document);
  const blob = new Blob([serializeLayoutToSvg(document, layoutId, { imageSource })], { type: "image/svg+xml" });
  const url = URL.createObjectURL(blob);
  const anchor = documentCreateDownloadAnchor(url, `${layout.name.replace(/[^\p{L}\p{N}._-]+/gu, "_") || "layout"}.svg`);

  anchor.click();
  URL.revokeObjectURL(url);
  return { missingImages: await countUnavailableImages(document) };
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
