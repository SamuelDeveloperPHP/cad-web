import { bindAllXrefs, imageHashesInUse, translateDocumentToUtm, type CadDocument, type XrefContents } from "@cad-web/cad-core";
import { createDxfExport, createZip, encodeDxfBytes, planDxfImagePackage, serializeCadDocumentToDxf, type DxfExportDimensionMode, type DxfExportReport, type DxfExportUnit, type DxfExportVersion } from "@cad-web/cad-io";
import { yieldToMain } from "./cadDocumentStorage";
import { readImageFile } from "./imageFiles";

/**
 * Exportação DXF no app: o gerador do cad-io produz o arquivo em pedaços e a coleta cede o controle ao navegador
 * a cada fatia, então um desenho de dezenas de milhares de objetos não congela pan, zoom nem a digitação.
 * Também guarda as últimas opções escolhidas (versão, unidade e modo das cotas). A versão R12 usa o exportador
 * clássico (POLYLINE, sem handles); R2000 e R2018 usam o exportador moderno, com elipse e spline exatas.
 */

export const CAD_DXF_EXPORT_OPTIONS_STORAGE_KEY = "cad-web.dxfExportOptions";

// Fatia máxima (ms) de geração contínua antes de devolver o controle à interface.
const EXPORT_SLICE_MS = 8;

export type DxfFileVersion = DxfExportVersion | "R12";

export type DxfExportChoices = Readonly<{
  version: DxfFileVersion;
  unit: DxfExportUnit;
  dimensions: DxfExportDimensionMode;
  // Grava as coordenadas UTM reais (só vale em desenho georreferenciado; a origem do desenho deixa de ser (0,0)).
  utm?: boolean;
  // Referências externas do desenho: "bind" grava o conteúdo delas dentro do arquivo (como o BIND do AutoCAD, sem depender dos
  // arquivos de origem); "keep" grava só o vínculo (bloco XREF com o caminho), e o arquivo de origem precisa estar ao lado.
  xrefs?: "bind" | "keep";
}>;

export const DEFAULT_DXF_EXPORT_CHOICES: DxfExportChoices = { version: "R2018", unit: "auto", dimensions: "native" };

const VERSIONS: ReadonlyArray<DxfFileVersion> = ["R12", "R2000", "R2018"];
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
      dimensions: DIMENSION_MODES.find((value) => value === record.dimensions) ?? DEFAULT_DXF_EXPORT_CHOICES.dimensions,
      utm: record.utm === true,
      xrefs: record.xrefs === "keep" ? "keep" : "bind"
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

// O R12 não tem relatório detalhado: só a quantidade de objetos do desenho.
export type DxfExportResult = Readonly<{
  blob: Blob;
  report: DxfExportReport | null;
  entities: number;
  // Nome do arquivo a baixar: o DXF, ou o ZIP quando o desenho tem imagens (DXF + imagens).
  filename: string;
  // Imagens que foram dentro do ZIP e imagens do desenho que ficaram de fora (sem arquivo neste navegador).
  packagedImages: number;
  missingImages: number;
}>;

export const DXF_FILE_NAME = "cad-web-drawing.dxf";
export const DXF_PACKAGE_FILE_NAME = "cad-web-drawing.zip";
export const DXF_IMAGE_FOLDER = "imagens";

/** Lê o arquivo de uma imagem pelo hash; separado para o teste trocar o armazenamento. */
export type ImageBytesReader = (hash: string) => Promise<Uint8Array | null>;

const readStoredImage: ImageBytesReader = async (hash) => (await readImageFile(hash))?.bytes ?? null;

// Gera o DXF cedendo o controle entre fatias; o Blob guarda os pedaços sem concatenar uma string gigante.
// Com imagens no desenho (R2000/R2018), o resultado é um ZIP: o DXF e os arquivos das imagens numa pasta, e cada
// IMAGEDEF aponta para o caminho relativo, de modo que o pacote abre completo depois de extraído. O R12 não tem
// objeto de imagem, então sai só o DXF.
export async function exportDxfDocument(
  original: CadDocument,
  choices: DxfExportChoices,
  readImage: ImageBytesReader = readStoredImage,
  xrefContents?: XrefContents
): Promise<DxfExportResult> {
  // As referências lidas entram no arquivo (nomes `NOME$0$camada`, como o BIND do AutoCAD) ou ficam como bloco XREF com o caminho.
  // O R12 não tem como gravar o vínculo (bloco XREF): sempre incorpora.
  const source = choices.xrefs === "keep" && choices.version !== "R12" ? original : bindAllXrefs(original, xrefContents);
  const document = choices.utm === true && source.georeference !== undefined ? translateDocumentToUtm(source) : source;

  if (choices.version === "R12") {
    await yieldToMain();
    return { blob: new Blob([encodeDxfBytes(serializeCadDocumentToDxf(document))], { type: "application/dxf" }), report: null, entities: document.entities.length, filename: DXF_FILE_NAME, packagedImages: 0, missingImages: 0 };
  }

  // Os arquivos das imagens usadas, lidos antes de gerar o DXF para o IMAGEDEF já apontar para o caminho do pacote.
  const inUse = new Set(imageHashesInUse(document));
  const files = new Map<string, Uint8Array>();

  for (const hash of inUse) {
    const bytes = await readImage(hash);

    if (bytes !== null) {
      files.set(hash, bytes);
    }
  }

  const plan = planDxfImagePackage(document, DXF_IMAGE_FOLDER, (definition) => definition.hash !== undefined && files.has(definition.hash));
  const exported = createDxfExport(document, { version: choices.version, unit: choices.unit, dimensions: choices.dimensions, imagePath: plan.imagePath });
  const parts: string[] = [];
  let sliceStart = performance.now();

  for (const chunk of exported.chunks) {
    parts.push(chunk);

    if (performance.now() - sliceStart > EXPORT_SLICE_MS) {
      await yieldToMain();
      sliceStart = performance.now();
    }
  }

  const report = exported.report();
  const dxf = new Blob(parts, { type: "application/dxf" });
  const usedDefinitions = (document.images ?? []).filter((definition) => definition.hash === undefined || inUse.has(definition.hash));
  const missingImages = usedDefinitions.filter((definition) => definition.hash === undefined || !files.has(definition.hash)).length;

  if (plan.fileNames.size === 0) {
    return { blob: dxf, report, entities: report.entities, filename: DXF_FILE_NAME, packagedImages: 0, missingImages };
  }

  // Um arquivo por nome do pacote (definições com o mesmo conteúdo dividem o arquivo).
  const entries: Array<{ path: string; bytes: Uint8Array }> = [{ path: DXF_FILE_NAME, bytes: new Uint8Array(await dxf.arrayBuffer()) }];
  const written = new Set<string>();

  for (const definition of document.images ?? []) {
    const name = plan.fileNames.get(definition.id);
    const bytes = definition.hash === undefined ? undefined : files.get(definition.hash);

    if (name !== undefined && bytes !== undefined && !written.has(name)) {
      written.add(name);
      entries.push({ path: `${DXF_IMAGE_FOLDER}/${name}`, bytes });
    }
  }

  await yieldToMain();

  return {
    blob: new Blob([createZip(entries).slice().buffer as ArrayBuffer], { type: "application/zip" }),
    report,
    entities: report.entities,
    filename: DXF_PACKAGE_FILE_NAME,
    packagedImages: written.size,
    missingImages
  };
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

export function describeDxfExport(result: DxfExportResult, filename: string): ReadonlyArray<string> {
  const { report } = result;
  const images = [
    ...(result.packagedImages > 0 ? [`${result.packagedImages} image file(s) packed with the DXF in the folder "${DXF_IMAGE_FOLDER}": extract the whole ZIP before opening the DXF so the images are found.`] : []),
    ...(result.missingImages > 0 ? [`${result.missingImages} image(s) without a file in this browser were written with their original path only.`] : [])
  ];

  if (report === null) {
    return [`${filename}: ${result.entities} objects (R12; ellipses and splines are written as polylines).`, ...(result.packagedImages + result.missingImages > 0 ? ["R12 has no image object: images are not exported. Use R2000 or R2018."] : [])];
  }

  const skipped = Object.entries(report.skipped).map(([reason, count]) => `${count} × ${reason}`);

  return [
    `${filename}: ${report.entities} objects, ${report.blocks} blocks, ${report.layers} layers (${report.version}, units: ${report.unit}).`,
    ...(report.layouts > 0 ? [`${report.layouts} layouts, ${report.viewports} viewports, ${report.paperEntities} paper space objects.`] : []),
    ...(skipped.length > 0 ? [`Not exported: ${skipped.join(", ")}.`] : []),
    ...images,
    ...report.warnings
  ];
}
