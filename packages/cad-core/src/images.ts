import { boundingBoxContainsPoint, transformPoint, type BoundingBox, type Matrix2D, type Point2D } from "@cad-web/cad-geometry";
import type { BaseEntity, CadCommand, CadDocument, CadEntity } from "./index";

/**
 * Imagem raster no desenho (JPEG, PNG, GIF, BMP e WebP, os formatos que o navegador decodifica). A entidade guarda só
 * a posição e a escala; os pixels ficam num repositório de arquivos à parte (por hash SHA-256), e `document.images`
 * liga o nome do arquivo ao hash. Sem o arquivo (como no DXF/DWG, que só guardam o caminho), a imagem é desenhada
 * como moldura com o nome, e o arquivo pode ser fornecido depois sem mexer na geometria.
 */

export type ImageFormat = "jpeg" | "png" | "gif" | "bmp" | "webp";

/** Arquivo de imagem usado pelo desenho. Sem `hash`, o arquivo ainda não foi fornecido ("faltando"). */
export type CadImageDefinition = Readonly<{
  id: string;
  // Nome do arquivo, sem pasta.
  name: string;
  // Caminho que o arquivo importado (DXF/DWG) guardava; só informativo.
  path?: string;
  // SHA-256 (hex) do arquivo no repositório.
  hash?: string;
  format?: ImageFormat;
  // Tamanho do arquivo em bytes.
  bytes?: number;
  // Tamanho natural do arquivo em pixels, quando conhecido.
  width?: number;
  height?: number;
  // Só no desenho efetivo: id da referência externa de onde a imagem vem; nunca é gravado.
  xref?: string;
}>;

/**
 * Quadro da imagem: `origin` é o canto superior esquerdo do bitmap no desenho (Y para baixo), `u` o vetor de um pixel
 * ao longo da largura e `v` o de um pixel ao longo da altura, de cima para baixo na imagem. Os dois vetores aceitam
 * qualquer matriz afim (giro, escala, espelho), então a imagem sempre acompanha as transformações da seleção.
 */
export type ImageEntity = BaseEntity & Readonly<{
  type: "image";
  imageId: string;
  origin: Point2D;
  u: Point2D;
  v: Point2D;
  // Tamanho do quadro em pixels (o do IMAGE do DXF); o bitmap é esticado nele.
  width: number;
  height: number;
  // Recorte poligonal em pixels (x da esquerda, y de cima, de 0 a width/height); ausente = imagem inteira.
  clip?: ReadonlyArray<Point2D>;
  // 0–100; ausentes = 50, 50 e 0 (sem ajuste).
  brightness?: number;
  contrast?: number;
  fade?: number;
  // Moldura desenhada em volta; ausente = visível.
  showFrame?: boolean;
}>;

export const IMAGE_FORMATS: ReadonlyArray<ImageFormat> = ["jpeg", "png", "gif", "bmp", "webp"];

export const IMAGE_MIME_TYPES: Readonly<Record<ImageFormat, string>> = {
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  bmp: "image/bmp",
  webp: "image/webp"
};

const EPSILON = 1e-9;

const BMP_DIB_SIZES: ReadonlySet<number> = new Set([12, 40, 52, 56, 64, 108, 124]);

/** Formato pelo conteúdo do arquivo (assinatura), nunca pela extensão; null se não for um dos aceitos. */
export function detectImageFormat(bytes: Uint8Array): ImageFormat | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return "png";
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return "gif";
  // BMP: "BM" e o tamanho do cabeçalho de imagem (DIB) no deslocamento 14 — só "BM" aceitaria qualquer texto que começa assim.
  if (bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d && BMP_DIB_SIZES.has(bytes[14]! | (bytes[15]! << 8) | (bytes[16]! << 16) | (bytes[17]! << 24))) return "bmp";
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "webp";

  return null;
}

/** Nome do arquivo de um caminho do Windows ou do Unix. */
export function imageFileName(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;

  return name.trim();
}

/** Chave para casar o arquivo fornecido com o caminho do DXF: nome sem diferenciar caixa. */
export function imageNameKey(name: string): string {
  return imageFileName(name).toLowerCase();
}

export function isImageEntity(entity: CadEntity): entity is ImageEntity {
  return entity.type === "image";
}

/** Canto superior esquerdo, superior direito, inferior direito e inferior esquerdo do quadro, no desenho. */
export function imageCorners(image: ImageEntity): [Point2D, Point2D, Point2D, Point2D] {
  const { origin, u, v, width, height } = image;
  const right = { x: origin.x + u.x * width, y: origin.y + u.y * width };
  const left = { x: origin.x + v.x * height, y: origin.y + v.y * height };

  return [origin, right, { x: right.x + v.x * height, y: right.y + v.y * height }, left];
}

/** Ponto do bitmap (pixels, y de cima) no desenho. */
export function imagePixelToWorld(image: ImageEntity, pixel: Point2D): Point2D {
  return { x: image.origin.x + image.u.x * pixel.x + image.v.x * pixel.y, y: image.origin.y + image.u.y * pixel.x + image.v.y * pixel.y };
}

/** Ponto do desenho no bitmap (pixels); null se o quadro for degenerado. */
export function imageWorldToPixel(image: ImageEntity, point: Point2D): Point2D | null {
  const determinant = image.u.x * image.v.y - image.u.y * image.v.x;

  if (Math.abs(determinant) < EPSILON * EPSILON) {
    return null;
  }

  const dx = point.x - image.origin.x;
  const dy = point.y - image.origin.y;

  return { x: (dx * image.v.y - dy * image.v.x) / determinant, y: (image.u.x * dy - image.u.y * dx) / determinant };
}

/** Contorno visível da imagem no desenho: o recorte, se houver, ou o quadro inteiro. */
export function imageOutline(image: ImageEntity): ReadonlyArray<Point2D> {
  return image.clip !== undefined && image.clip.length >= 3 ? image.clip.map((point) => imagePixelToWorld(image, point)) : imageCorners(image);
}

export function imageBoundingBox(image: ImageEntity): BoundingBox {
  const points = imageOutline(image);
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);

  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

/** Largura e altura do quadro no desenho (comprimento dos lados). */
export function imageSize(image: ImageEntity): Readonly<{ width: number; height: number }> {
  return { width: Math.hypot(image.u.x, image.u.y) * image.width, height: Math.hypot(image.v.x, image.v.y) * image.height };
}

/** Giro do lado superior da imagem em relação ao eixo X do desenho (radianos do mundo). */
export function imageRotation(image: ImageEntity): number {
  return Math.atan2(image.u.y, image.u.x);
}

/** O desenho está espelhado (determinante dos vetores negativo, considerando o Y para baixo da imagem). */
/**
 * Ajustes de exibição da imagem como fatores: brilho e contraste (1 = sem ajuste; 50 do AutoCAD = 1, 0 = preto/cinza
 * liso, 100 = o dobro) e opacidade (o "fade" mistura a imagem com o fundo). Telas, SVG e PDF usam os mesmos fatores.
 */
export function imageAdjustments(image: ImageEntity): Readonly<{ brightness: number; contrast: number; opacity: number; neutral: boolean }> {
  const clamp = (value: number | undefined, fallback: number) => Math.min(100, Math.max(0, value ?? fallback));
  const brightness = clamp(image.brightness, 50) / 50;
  const contrast = clamp(image.contrast, 50) / 50;
  const opacity = 1 - clamp(image.fade, 0) / 100;

  return { brightness, contrast, opacity, neutral: brightness === 1 && contrast === 1 && opacity === 1 };
}

/**
 * Aplica brilho e contraste (fatores de `imageAdjustments`) a pixels RGBA 8 bits, no próprio vetor. O contraste gira em
 * torno do cinza médio e o brilho multiplica; o alfa não muda. Tela e PDF usam esta mesma conta, então saem iguais.
 */
export function applyImageAdjustments(rgba: Uint8ClampedArray | Uint8Array, brightness: number, contrast: number): void {
  if (brightness === 1 && contrast === 1) {
    return;
  }

  // Tabela de 256 entradas: o mesmo valor de canal sempre dá o mesmo resultado.
  const table = new Uint8Array(256);

  for (let value = 0; value < 256; value += 1) {
    const adjusted = ((value / 255 - 0.5) * contrast + 0.5) * brightness * 255;
    table[value] = Math.min(255, Math.max(0, Math.round(adjusted)));
  }

  for (let index = 0; index < rgba.length; index += 4) {
    rgba[index] = table[rgba[index]!]!;
    rgba[index + 1] = table[rgba[index + 1]!]!;
    rgba[index + 2] = table[rgba[index + 2]!]!;
  }
}

export function imageIsMirrored(image: ImageEntity): boolean {
  return image.u.x * image.v.y - image.u.y * image.v.x < 0;
}

// ------------------------------------------------------------------------------------------------
// Transformações
// ------------------------------------------------------------------------------------------------

/**
 * Leva a imagem por uma transformação afim dada pela imagem de pontos (mover, girar, escalar, espelhar): o canto
 * e os dois vetores se transformam, então qualquer composição das operações é exata.
 */
export function transformImage(image: ImageEntity, map: (point: Point2D) => Point2D): ImageEntity {
  const origin = map(image.origin);
  const atU = map({ x: image.origin.x + image.u.x, y: image.origin.y + image.u.y });
  const atV = map({ x: image.origin.x + image.v.x, y: image.origin.y + image.v.y });

  return { ...image, origin, u: { x: atU.x - origin.x, y: atU.y - origin.y }, v: { x: atV.x - origin.x, y: atV.y - origin.y } };
}

export function transformImageByMatrix(image: ImageEntity, matrix: Matrix2D): ImageEntity {
  return transformImage(image, (point) => transformPoint(point, matrix));
}

export function moveImage(image: ImageEntity, displacement: Point2D): ImageEntity {
  return { ...image, origin: { x: image.origin.x + displacement.x, y: image.origin.y + displacement.y } };
}

/** Ponto de inserção da imagem: o canto inferior esquerdo do quadro, em torno do qual ela escala e gira (como no AutoCAD). */
export function imageInsertionPoint(image: ImageEntity): Point2D {
  return imageCorners(image)[3];
}

/** Muda a largura do quadro mantendo a proporção e o ponto de inserção; null se a largura não for positiva ou o quadro for degenerado. */
export function resizeImageWidth(image: ImageEntity, width: number): ImageEntity | null {
  const current = imageSize(image).width;

  if (!Number.isFinite(width) || width <= 0 || current < EPSILON) {
    return null;
  }

  const factor = width / current;
  const anchor = imageInsertionPoint(image);

  return transformImage(image, (point) => ({ x: anchor.x + (point.x - anchor.x) * factor + 0, y: anchor.y + (point.y - anchor.y) * factor + 0 }));
}

/** Gira a imagem (radianos do mundo) em torno do ponto de inserção. */
export function rotateImageAboutInsertion(image: ImageEntity, radians: number): ImageEntity {
  const anchor = imageInsertionPoint(image);
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);

  return transformImage(image, (point) => {
    const dx = point.x - anchor.x;
    const dy = point.y - anchor.y;

    return { x: anchor.x + dx * cos - dy * sin + 0, y: anchor.y + dx * sin + dy * cos + 0 };
  });
}

/** A imagem só anda no Stretch quando os quatro cantos do quadro estão dentro da janela. */
export function stretchImage(image: ImageEntity, window: BoundingBox, displacement: Point2D): ImageEntity {
  return imageCorners(image).every((corner) => boundingBoxContainsPoint(window, corner)) ? moveImage(image, displacement) : image;
}

// ------------------------------------------------------------------------------------------------
// Criação
// ------------------------------------------------------------------------------------------------

export type ImagePlacement = Readonly<{
  id: string;
  layerId: string;
  imageId: string;
  // Tamanho do bitmap em pixels.
  widthPixels: number;
  heightPixels: number;
  // Canto inferior esquerdo da imagem, no desenho (como o ponto de inserção do AutoCAD).
  insertion: Point2D;
  // Largura final da imagem em unidades do desenho; a altura acompanha a proporção do bitmap.
  width: number;
  // Giro do mundo em radianos (a mesma convenção da rotação das entidades).
  rotation?: number;
}>;

export function createImageEntity(placement: ImagePlacement): ImageEntity {
  const pixelSize = placement.width / placement.widthPixels;
  const cos = Math.cos(placement.rotation ?? 0);
  const sin = Math.sin(placement.rotation ?? 0);
  // O "+ 0" troca -0 por 0 (o JSON não distingue os dois, e a ida e volta tem de devolver o mesmo valor).
  const u = { x: pixelSize * cos + 0, y: pixelSize * sin + 0 };
  // O Y do mundo é para baixo: "para baixo na imagem" é o vetor de u girado de +90° no sentido do mundo.
  const v = { x: -pixelSize * sin + 0, y: pixelSize * cos + 0 };
  const origin = { x: placement.insertion.x - v.x * placement.heightPixels + 0, y: placement.insertion.y - v.y * placement.heightPixels + 0 };

  return { id: placement.id, layerId: placement.layerId, type: "image", imageId: placement.imageId, origin, u, v, width: placement.widthPixels, height: placement.heightPixels };
}

// ------------------------------------------------------------------------------------------------
// Definições no documento
// ------------------------------------------------------------------------------------------------

export function imageDefinitionOf(document: CadDocument, imageId: string): CadImageDefinition | undefined {
  return document.images?.find((definition) => definition.id === imageId);
}

/** Todas as imagens que o documento usa: as do modelo, as dos layouts e as dentro de definições de bloco. */
export function collectImageEntities(document: CadDocument): ReadonlyArray<ImageEntity> {
  const layoutEntities = (document.layouts ?? []).flatMap((layout) => layout.entities);
  const blockEntities = (document.blocks ?? []).flatMap((block) => block.entities);

  return [...document.entities, ...layoutEntities, ...blockEntities].filter(isImageEntity);
}

export type ImageUsage = Readonly<{ definition: CadImageDefinition; uses: number; missing: boolean }>;

/** Definições com a quantidade de usos e se o arquivo falta. Definição citada por uma entidade e ausente também aparece. */
export function listImageUsage(document: CadDocument): ReadonlyArray<ImageUsage> {
  const counts = new Map<string, number>();

  for (const image of collectImageEntities(document)) {
    counts.set(image.imageId, (counts.get(image.imageId) ?? 0) + 1);
  }

  const known = new Map((document.images ?? []).map((definition) => [definition.id, definition]));
  const usage: ImageUsage[] = [];

  for (const definition of known.values()) {
    usage.push({ definition, uses: counts.get(definition.id) ?? 0, missing: definition.hash === undefined });
  }

  for (const [imageId, uses] of counts) {
    if (!known.has(imageId)) {
      usage.push({ definition: { id: imageId, name: imageId }, uses, missing: true });
    }
  }

  return usage;
}

/** Hashes dos arquivos que o documento usa (sem repetição), para o repositório baixar ou subir. */
export function imageHashesInUse(document: CadDocument): ReadonlyArray<string> {
  const used = new Set(collectImageEntities(document).map((image) => image.imageId));

  return [...new Set((document.images ?? []).filter((definition) => used.has(definition.id) && definition.hash !== undefined).map((definition) => definition.hash!))];
}

function withImages(document: CadDocument, images: ReadonlyArray<CadImageDefinition> | undefined): CadDocument {
  const { images: _previous, ...rest } = document;

  return images === undefined || images.length === 0 ? rest : { ...rest, images };
}

function upsertDefinitions(current: ReadonlyArray<CadImageDefinition>, definitions: ReadonlyArray<CadImageDefinition>): ReadonlyArray<CadImageDefinition> {
  const next = [...current];

  for (const definition of definitions) {
    const index = next.findIndex((item) => item.id === definition.id);

    if (index === -1) {
      next.push(definition);
    } else {
      next[index] = definition;
    }
  }

  return next;
}

/** Cria ou atualiza as definições (inclusive fornecer o arquivo que faltava) num único desfazer. */
export class UpsertImageDefinitionsCommand implements CadCommand {
  readonly type = "UpsertImageDefinitionsCommand";
  readonly description = "Adds or updates image files used by the drawing.";
  private previous: ReadonlyArray<CadImageDefinition> | undefined;
  private hadField = false;

  constructor(readonly definitions: ReadonlyArray<CadImageDefinition>, readonly commandId = `cmd_upsert_images_${definitions.map((definition) => definition.id).join("_")}`) {}

  get id(): string {
    return this.commandId;
  }

  execute(document: CadDocument): CadDocument {
    this.previous = document.images;
    this.hadField = document.images !== undefined;

    return withImages(document, upsertDefinitions(document.images ?? [], this.definitions));
  }

  undo(document: CadDocument): CadDocument {
    return withImages(document, this.hadField ? this.previous : undefined);
  }
}

/** Insere a imagem (e a definição, se for nova) com um desfazer só. */
export class InsertImageCommand implements CadCommand {
  readonly type = "InsertImageCommand";
  readonly description = "Inserts an image.";
  private previousImages: ReadonlyArray<CadImageDefinition> | undefined;
  private hadField = false;

  constructor(readonly entity: ImageEntity, readonly definition?: CadImageDefinition) {}

  get id(): string {
    return `cmd_insert_image_${this.entity.id}`;
  }

  execute(document: CadDocument): CadDocument {
    this.previousImages = document.images;
    this.hadField = document.images !== undefined;
    const images = this.definition === undefined ? document.images : upsertDefinitions(document.images ?? [], [this.definition]);

    return { ...withImages(document, images), entities: [...document.entities, this.entity] };
  }

  undo(document: CadDocument): CadDocument {
    return { ...withImages(document, this.hadField ? this.previousImages : undefined), entities: document.entities.filter((entity) => entity.id !== this.entity.id) };
  }
}

/** Remove as definições que nenhuma imagem do desenho (modelo ou layout) usa mais. */
export class PurgeUnusedImagesCommand implements CadCommand {
  readonly type = "PurgeUnusedImagesCommand";
  readonly description = "Removes image files that no image uses.";
  private previous: ReadonlyArray<CadImageDefinition> | undefined;

  get id(): string {
    return "cmd_purge_images";
  }

  execute(document: CadDocument): CadDocument {
    this.previous = document.images;
    const used = new Set(collectImageEntities(document).map((image) => image.imageId));

    return withImages(document, (document.images ?? []).filter((definition) => used.has(definition.id)));
  }

  undo(document: CadDocument): CadDocument {
    return withImages(document, this.previous);
  }
}

/** Mescla as listas de definições de dois ramos: a que tem o arquivo vence a que não tem; empate fica com a primeira. */
export function mergeImageDefinitions(ours: ReadonlyArray<CadImageDefinition>, theirs: ReadonlyArray<CadImageDefinition>): ReadonlyArray<CadImageDefinition> {
  const merged = new Map(ours.map((definition) => [definition.id, definition]));

  for (const definition of theirs) {
    const current = merged.get(definition.id);

    if (current === undefined || (current.hash === undefined && definition.hash !== undefined)) {
      merged.set(definition.id, definition);
    }
  }

  return [...merged.values()];
}
