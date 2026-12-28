import { applyImageAdjustments, IMAGE_MIME_TYPES, type ImageFormat } from "@cad-web/cad-core";

/**
 * Decodificação de imagens no navegador. A orientação EXIF é ignorada de propósito: o AutoCAD e o PDF (JPEG direto) não
 * a aplicam, então a tela precisa mostrar os mesmos pixels que eles.
 */

/** Acima disto a tela usa uma cópia reduzida (a original continua intacta para o PDF). */
export const MAX_DISPLAY_PIXELS = 12_000_000;
/** Maior lado ao levar uma imagem ao PDF como pixels (acima disso reduz; JPEG simples vai sem reduzir). */
export const MAX_PLOT_SIDE = 6000;

export type DecodedImage = Readonly<{ bitmap: ImageBitmap; width: number; height: number; sourceWidth: number; sourceHeight: number }>;

function blobOf(bytes: Uint8Array, format: ImageFormat): Blob {
  return new Blob([bytes as unknown as BlobPart], { type: IMAGE_MIME_TYPES[format] });
}

/** Decodifica o arquivo; reduz quando passa de `maxPixels` mantendo a proporção. Null se o navegador não decodificar. */
export async function decodeImage(bytes: Uint8Array, format: ImageFormat, maxPixels: number = MAX_DISPLAY_PIXELS): Promise<DecodedImage | null> {
  let bitmap: ImageBitmap;

  try {
    bitmap = await createImageBitmap(blobOf(bytes, format), { imageOrientation: "none", premultiplyAlpha: "none", colorSpaceConversion: "none" });
  } catch {
    return null;
  }

  const sourceWidth = bitmap.width;
  const sourceHeight = bitmap.height;

  if (sourceWidth * sourceHeight <= maxPixels) {
    return { bitmap, width: sourceWidth, height: sourceHeight, sourceWidth, sourceHeight };
  }

  const factor = Math.sqrt(maxPixels / (sourceWidth * sourceHeight));
  const width = Math.max(1, Math.floor(sourceWidth * factor));
  const height = Math.max(1, Math.floor(sourceHeight * factor));

  try {
    const reduced = await createImageBitmap(bitmap, { resizeWidth: width, resizeHeight: height, resizeQuality: "high" });
    bitmap.close();

    return { bitmap: reduced, width, height, sourceWidth, sourceHeight };
  } catch {
    // Sem memória para reduzir: usa a original.
    return { bitmap, width: sourceWidth, height: sourceHeight, sourceWidth, sourceHeight };
  }
}

function createCanvas(width: number, height: number): HTMLCanvasElement | OffscreenCanvas {
  if (typeof OffscreenCanvas !== "undefined") {
    return new OffscreenCanvas(width, height);
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;

  return canvas;
}

/** Pixels RGBA da bitmap (sem pré-multiplicar), para ajustes e para o PDF. */
export function readPixels(bitmap: ImageBitmap): ImageData {
  const canvas = createCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;

  if (context === null) {
    throw new Error("Sem canvas 2D para ler a imagem.");
  }

  context.drawImage(bitmap, 0, 0);

  return context.getImageData(0, 0, bitmap.width, bitmap.height);
}

/** Cópia da bitmap com brilho e contraste aplicados (a mesma conta do PDF), pronta para desenhar na tela. */
export function adjustBitmap(bitmap: ImageBitmap, brightness: number, contrast: number): HTMLCanvasElement | OffscreenCanvas {
  const pixels = readPixels(bitmap);
  applyImageAdjustments(pixels.data, brightness, contrast);
  const canvas = createCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;

  if (context === null) {
    throw new Error("Sem canvas 2D para ajustar a imagem.");
  }

  context.putImageData(pixels, 0, 0);

  return canvas;
}

/** Tamanho em pixels do arquivo, sem guardar a bitmap; null se o navegador não decodificar. */
export async function measureImage(bytes: Uint8Array, format: ImageFormat): Promise<Readonly<{ width: number; height: number }> | null> {
  try {
    const bitmap = await createImageBitmap(blobOf(bytes, format), { imageOrientation: "none" });
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();

    return size;
  } catch {
    return null;
  }
}
