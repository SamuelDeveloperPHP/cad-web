import { applyImageAdjustments, imageHashesInUse, type CadDocument, type CadImageDefinition } from "@cad-web/cad-core";
import { readJpegInfo, type PdfImageData, type PlotImageSource } from "@cad-web/cad-io";
import { decodeImage, MAX_PLOT_SIDE, readPixels } from "./imageDecode";
import { readImageFile } from "./imageFiles";

/**
 * Imagens na saída (PDF e SVG). O PDF recebe o JPEG como está (sem decodificar) quando não há brilho/contraste a
 * aplicar; os demais casos viram pixels RGB (e transparência), com o mesmo ajuste de brilho e contraste da tela.
 */

/** A `PlotImageSource` do PDF: lê o arquivo no IndexedDB e o entrega ao escritor. Null = arquivo indisponível. */
export const plotImageSource: PlotImageSource = async (definition, adjustments): Promise<PdfImageData | null> => {
  if (definition.hash === undefined) {
    return null;
  }

  const file = await readImageFile(definition.hash);

  if (file === null) {
    return null;
  }

  const neutral = adjustments.brightness === 1 && adjustments.contrast === 1;

  if (file.format === "jpeg" && neutral) {
    const info = readJpegInfo(file.bytes);

    // JPEG de 1 (cinza) ou 3 componentes vai direto (DCTDecode); CMYK e outros passam pela decodificação.
    if (info !== null && (info.components === 1 || info.components === 3)) {
      return { kind: "jpeg", width: info.width, height: info.height, components: info.components, bytes: file.bytes };
    }
  }

  return rgbOf(file.bytes, file.format, adjustments.brightness, adjustments.contrast);
};

async function rgbOf(bytes: Uint8Array, format: Parameters<typeof decodeImage>[1], brightness: number, contrast: number): Promise<PdfImageData | null> {
  // Reduz só o que passa do lado máximo: o limite em pixels é o do quadrado MAX_PLOT_SIDE × MAX_PLOT_SIDE.
  const decoded = await decodeImage(bytes, format, MAX_PLOT_SIDE * MAX_PLOT_SIDE);

  if (decoded === null) {
    return null;
  }

  try {
    const pixels = readPixels(decoded.bitmap);
    applyImageAdjustments(pixels.data, brightness, contrast);
    const count = decoded.width * decoded.height;
    const rgb = new Uint8Array(count * 3);
    const alpha = new Uint8Array(count);
    let translucent = false;

    for (let index = 0; index < count; index += 1) {
      rgb[index * 3] = pixels.data[index * 4]!;
      rgb[index * 3 + 1] = pixels.data[index * 4 + 1]!;
      rgb[index * 3 + 2] = pixels.data[index * 4 + 2]!;
      const value = pixels.data[index * 4 + 3]!;
      alpha[index] = value;

      if (value !== 255) translucent = true;
    }

    return { kind: "rgb", width: decoded.width, height: decoded.height, rgb, ...(translucent ? { alpha } : {}) };
  } finally {
    decoded.bitmap.close();
  }
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;

  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }

  return btoa(binary);
}

/**
 * Endereços `data:` das imagens do documento (para o SVG, que pede o endereço de forma síncrona): lê todos os arquivos
 * antes e devolve a função de consulta. Arquivo que falta fica de fora (o SVG desenha a moldura com o nome).
 */
export async function loadSvgImageSource(document: CadDocument): Promise<(definition: CadImageDefinition) => string | undefined> {
  const urls = new Map<string, string>();

  for (const hash of imageHashesInUse(document)) {
    const file = await readImageFile(hash);

    if (file !== null) {
      const mime = file.format === "jpeg" ? "image/jpeg" : `image/${file.format}`;
      urls.set(hash, `data:${mime};base64,${toBase64(file.bytes)}`);
    }
  }

  return (definition) => (definition.hash === undefined ? undefined : urls.get(definition.hash));
}

/** Quantas imagens do documento estão sem o arquivo neste navegador (para avisar antes de exportar). */
export async function countUnavailableImages(document: CadDocument): Promise<number> {
  let missing = 0;

  for (const hash of imageHashesInUse(document)) {
    if ((await readImageFile(hash)) === null) missing += 1;
  }

  const withoutFile = (document.images ?? []).filter((definition) => definition.hash === undefined).length;

  return missing + withoutFile;
}
