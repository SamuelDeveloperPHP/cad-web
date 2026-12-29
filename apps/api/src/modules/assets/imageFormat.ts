/**
 * Formatos aceitos como arquivo de desenho: as imagens que o navegador decodifica e o "arquivo de referencia externa"
 * (o desenho de um DXF/DWG/JSON convertido pelo app, que serve de origem de uma referencia externa).
 */
export type AssetFormat = 'jpeg' | 'png' | 'gif' | 'bmp' | 'webp' | 'xref';

export const ASSET_MIME: Readonly<Record<AssetFormat, string>> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  bmp: 'image/bmp',
  webp: 'image/webp',
  // Nunca e' tratado como pagina: o navegador o baixa como bytes.
  xref: 'application/octet-stream',
};

// Assinatura do arquivo de referencia externa (a mesma de XREF_FILE_MAGIC no cad-io; a API so confere o inicio).
export const XREF_FILE_MAGIC = 'CADWEB-XREF-FILE\n';

// Tamanhos do cabecalho de imagem (DIB) de um BMP; so "BM" aceitaria qualquer texto que comeca assim.
const BMP_DIB_SIZES: ReadonlySet<number> = new Set([12, 40, 52, 56, 64, 108, 124]);

/**
 * Formato pelo conteudo do arquivo (assinatura), nunca pelo que o cliente diz. A API nao importa o kernel, entao esta
 * conta e' a mesma de `detectImageFormat` (cad-core): as duas passam pelos mesmos vetores em
 * packages/cad-core/test-vectors/image-signatures.json.
 */
export function detectAssetFormat(bytes: Uint8Array): AssetFormat | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  )
    return 'png';
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  )
    return 'gif';
  if (
    bytes.length >= 26 &&
    bytes[0] === 0x42 &&
    bytes[1] === 0x4d &&
    BMP_DIB_SIZES.has(bytes[14]! | (bytes[15]! << 8) | (bytes[16]! << 16) | (bytes[17]! << 24))
  )
    return 'bmp';
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  )
    return 'webp';

  if (bytes.length > XREF_FILE_MAGIC.length) {
    let matches = true;

    for (let index = 0; index < XREF_FILE_MAGIC.length; index += 1) {
      if (bytes[index] !== XREF_FILE_MAGIC.charCodeAt(index)) {
        matches = false;
        break;
      }
    }

    if (matches) return 'xref';
  }

  return null;
}
