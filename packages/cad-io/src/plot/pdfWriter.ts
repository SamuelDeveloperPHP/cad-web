import { zlibSync } from "fflate";
import { encodeWinAnsi, isIgnorableCharacter, type PdfFontName } from "./pdfFonts";
import { buildToUnicodeCMap, type TrueTypeFont } from "./pdfTrueType";

/**
 * Escritor de PDF vetorial, mínimo e sem dependência além da compressão (`fflate`): páginas com fluxo de conteúdo
 * comprimido (Flate), fontes padrão com WinAnsi e a tabela de referências clássica. As coordenadas das páginas são
 * em milímetros, com origem no canto inferior esquerdo e Y para cima (a conversão para pontos fica numa matriz
 * única no início de cada página, então larguras de linha, tracejados e tamanho de fonte também são em mm).
 */

const POINTS_PER_MM = 72 / 25.4;

export type PdfInfo = Readonly<{
  title?: string;
  author?: string;
  subject?: string;
  creator?: string;
  producer?: string;
  creationDate?: Date;
}>;

/** Número em até 3 casas, sem zeros sobrando e sem notação científica (o PDF não a aceita). */
export function pdfNumber(value: number): string {
  if (!Number.isFinite(value)) {
    return "0";
  }

  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) || rounded === 0 ? "0" : rounded.toFixed(3).replace(/\.?0+$/, "");
}

function pdfDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `D:${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
}

// Texto livre dos metadados: ASCII direto, senão UTF-16BE com marca de ordem de bytes, em hexadecimal.
function pdfTextString(text: string): string {
  if (/^[\x20-\x7e]*$/.test(text)) {
    return `(${text.replace(/[\\()]/g, (character) => `\\${character}`)})`;
  }

  let hex = "FEFF";

  for (let index = 0; index < text.length; index += 1) {
    hex += text.charCodeAt(index).toString(16).padStart(4, "0");
  }

  return `<${hex}>`;
}

/**
 * Imagem raster de uma página. JPEG de 1 ou 3 componentes entra como está (DCTDecode, sem recomprimir); qualquer outra
 * (PNG, GIF, BMP, WebP, ou a imagem com brilho e contraste aplicados) chega decodificada em RGB 8 bits, com o canal
 * alfa opcional (vira uma máscara suave).
 */
export type PdfImageData =
  | Readonly<{ kind: "jpeg"; width: number; height: number; components: 1 | 3; bytes: Uint8Array }>
  | Readonly<{ kind: "rgb"; width: number; height: number; rgb: Uint8Array; alpha?: Uint8Array }>;

/**
 * Lê o tamanho e o número de componentes de um JPEG (marcador SOF). Retorna null se não for um JPEG legível.
 * CMYK (4 componentes) não entra como está: a cor invertida do Adobe varia entre leitores.
 */
export function readJpegInfo(bytes: Uint8Array): Readonly<{ width: number; height: number; components: number }> | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return null;
  }

  let offset = 2;

  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }

    const marker = bytes[offset + 1]!;

    if (marker === 0xff) {
      offset += 1;
      continue;
    }

    // Marcadores sem tamanho: RSTn, SOI, EOI e TEM.
    if (marker === 0x01 || marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }

    const length = (bytes[offset + 2]! << 8) | bytes[offset + 3]!;

    // SOFn (exceto DHT, JPG e DAC): precisão, altura, largura e componentes.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (offset + 10 > bytes.length) {
        return null;
      }

      const height = (bytes[offset + 5]! << 8) | bytes[offset + 6]!;
      const width = (bytes[offset + 7]! << 8) | bytes[offset + 8]!;
      const components = bytes[offset + 9]!;

      return width > 0 && height > 0 ? { width, height, components } : null;
    }

    if (marker === 0xda) {
      return null;
    }

    offset += 2 + length;
  }

  return null;
}

/**
 * Fonte TrueType embutida no PDF (Type0/Identity-H). O texto grava o número do glifo em 2 bytes; os glifos usados
 * ficam anotados aqui e só eles vão no arquivo (subconjunto), junto com a tabela de larguras e o `ToUnicode`.
 */
export class EmbeddedPdfFont {
  // Glifo → caractere (para o ToUnicode), só os usados.
  readonly used = new Map<number, number>();

  constructor(readonly id: number, readonly font: TrueTypeFont, readonly bold: boolean) {}

  /** O caractere tem glifo na fonte (ou não ocupa espaço e é ignorado)? */
  covers(codePoint: number): boolean {
    return codePoint === 0x09 || isIgnorableCharacter(codePoint) || this.font.hasGlyph(codePoint);
  }

  /** Texto em glifos hexadecimais de 4 dígitos; o que a fonte não tem vira "?" e conta em `missing`. */
  encode(text: string): Readonly<{ hex: string; missing: number }> {
    let hex = "";
    let missing = 0;
    const push = (codePoint: number): void => {
      let glyph = this.font.glyphId(codePoint);
      let recorded = codePoint;

      if (glyph === 0) {
        glyph = this.font.glyphId(0x3f);
        recorded = 0x3f;
        missing += 1;
      }

      this.used.set(glyph, recorded);
      hex += glyph.toString(16).padStart(4, "0");
    };

    for (const character of text) {
      const codePoint = character.codePointAt(0)!;

      if (codePoint === 0x09) {
        for (let count = 0; count < 4; count += 1) push(0x20);
      } else if (!isIgnorableCharacter(codePoint)) {
        push(codePoint);
      }
    }

    return { hex, missing };
  }
}

export class PdfPage {
  private readonly operations: string[] = [];
  readonly fonts = new Set<PdfFontName>();
  readonly embeddedFonts = new Set<EmbeddedPdfFont>();
  // Imagens (índices de `PdfDocument.addImage`) e opacidades (centésimos) usadas na página.
  readonly images = new Set<number>();
  readonly opacities = new Set<number>();
  missingGlyphs = 0;

  constructor(readonly widthMm: number, readonly heightMm: number) {}

  private emit(operation: string): void {
    this.operations.push(operation);
  }

  save(): void { this.emit("q"); }
  restore(): void { this.emit("Q"); }
  setStrokeRgb(r: number, g: number, b: number): void { this.emit(`${pdfNumber(r)} ${pdfNumber(g)} ${pdfNumber(b)} RG`); }
  setFillRgb(r: number, g: number, b: number): void { this.emit(`${pdfNumber(r)} ${pdfNumber(g)} ${pdfNumber(b)} rg`); }
  setLineWidth(width: number): void { this.emit(`${pdfNumber(width)} w`); }
  // 0 = ponta reta, 1 = redonda (pontos de linha pontilhada), 2 = quadrada.
  setLineCap(cap: 0 | 1 | 2): void { this.emit(`${cap} J`); }
  // 0 = mitra, 1 = redonda, 2 = chanfrada.
  setLineJoin(join: 0 | 1 | 2): void { this.emit(`${join} j`); }
  setDash(pattern: ReadonlyArray<number>, phase = 0): void { this.emit(`[${pattern.map(pdfNumber).join(" ")}] ${pdfNumber(phase)} d`); }
  moveTo(x: number, y: number): void { this.emit(`${pdfNumber(x)} ${pdfNumber(y)} m`); }
  lineTo(x: number, y: number): void { this.emit(`${pdfNumber(x)} ${pdfNumber(y)} l`); }
  curveTo(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number): void {
    this.emit(`${pdfNumber(x1)} ${pdfNumber(y1)} ${pdfNumber(x2)} ${pdfNumber(y2)} ${pdfNumber(x3)} ${pdfNumber(y3)} c`);
  }
  closePath(): void { this.emit("h"); }
  // Matriz de transformação (cm) aplicada ao que vem depois, até o restore.
  concat(a: number, b: number, c: number, d: number, e: number, f: number): void { this.emit(`${pdfNumber(a)} ${pdfNumber(b)} ${pdfNumber(c)} ${pdfNumber(d)} ${pdfNumber(e)} ${pdfNumber(f)} cm`); }
  rect(x: number, y: number, width: number, height: number): void { this.emit(`${pdfNumber(x)} ${pdfNumber(y)} ${pdfNumber(width)} ${pdfNumber(height)} re`); }
  stroke(): void { this.emit("S"); }
  fill(evenOdd = false): void { this.emit(evenOdd ? "f*" : "f"); }
  fillAndStroke(evenOdd = false): void { this.emit(evenOdd ? "B*" : "B"); }
  clip(evenOdd = false): void { this.emit(evenOdd ? "W* n" : "W n"); }
  endPath(): void { this.emit("n"); }

  /** Desenha a imagem no quadrado unitário levado pela matriz (em mm): (0, 0) é o canto inferior esquerdo da imagem. */
  image(index: number, matrix: readonly [number, number, number, number, number, number], opacity = 1): void {
    const percent = Math.round(Math.min(1, Math.max(0, opacity)) * 100);
    this.images.add(index);
    this.emit("q");

    if (percent < 100) {
      this.opacities.add(percent);
      this.emit(`/Op${percent} gs`);
    }

    this.emit(`${matrix.map(pdfNumber).join(" ")} cm /Im${index} Do`);
    this.emit("Q");
  }

  /** Uma linha de texto: fonte, matriz do texto (em mm, o tamanho da fonte está nela) e os bytes WinAnsi. */
  text(font: PdfFontName, matrix: readonly [number, number, number, number, number, number], text: string): void {
    const { bytes, missing } = encodeWinAnsi(text);
    let hex = "";

    for (const byte of bytes) {
      hex += byte.toString(16).padStart(2, "0");
    }

    this.fonts.add(font);
    this.missingGlyphs += missing;
    this.emit(`BT /${font} 1 Tf ${matrix.map(pdfNumber).join(" ")} Tm <${hex}> Tj ET`);
  }

  /** Uma linha de texto numa fonte embutida: a matriz do texto (em mm) e os glifos do texto na fonte. */
  embeddedText(font: EmbeddedPdfFont, matrix: readonly [number, number, number, number, number, number], text: string): void {
    const { hex, missing } = font.encode(text);

    this.embeddedFonts.add(font);
    this.missingGlyphs += missing;

    if (hex !== "") {
      this.emit(`BT /EF${font.id} 1 Tf ${matrix.map(pdfNumber).join(" ")} Tm <${hex}> Tj ET`);
    }
  }

  /** Conteúdo em ASCII: a matriz de milímetros para pontos e as operações emitidas. */
  content(): string {
    return `${pdfNumber(POINTS_PER_MM)} 0 0 ${pdfNumber(POINTS_PER_MM)} 0 0 cm\n${this.operations.join("\n")}\n`;
  }

  get operationCount(): number {
    return this.operations.length;
  }
}

// Prefixo de seis letras do nome de uma fonte em subconjunto (PDF 32000-1, 9.6.4), derivado dos glifos usados.
function subsetTag(glyphs: ReadonlyArray<number>): string {
  let hash = 2166136261;

  for (const glyph of glyphs) {
    hash = Math.imul(hash ^ glyph, 16777619) >>> 0;
  }

  let tag = "";

  for (let index = 0; index < 6; index += 1) {
    tag += String.fromCharCode(65 + (hash % 26));
    hash = Math.floor(hash / 26);
  }

  return tag;
}

export class PdfDocument {
  private readonly pages: PdfPage[] = [];
  private readonly images: PdfImageData[] = [];
  private readonly embeddedFonts: EmbeddedPdfFont[] = [];

  constructor(private readonly info: PdfInfo = {}) {}

  /** Registra uma fonte TrueType para as páginas usarem; só os glifos usados entram no arquivo. */
  addEmbeddedFont(font: TrueTypeFont, bold: boolean): EmbeddedPdfFont {
    const embedded = new EmbeddedPdfFont(this.embeddedFonts.length, font, bold);
    this.embeddedFonts.push(embedded);
    return embedded;
  }

  addPage(widthMm: number, heightMm: number): PdfPage {
    const page = new PdfPage(widthMm, heightMm);
    this.pages.push(page);
    return page;
  }

  /** Registra uma imagem para as páginas usarem (uma vez por arquivo, mesmo que apareça em várias páginas). */
  addImage(data: PdfImageData): number {
    this.images.push(data);
    return this.images.length - 1;
  }

  get pageCount(): number {
    return this.pages.length;
  }

  /** Monta o arquivo: objetos numerados, tabela de referências e fim. */
  build(): Uint8Array {
    const encoder = new TextEncoder();
    const chunks: Uint8Array[] = [];
    const offsets: number[] = [];
    let position = 0;
    const push = (chunk: Uint8Array) => { chunks.push(chunk); position += chunk.length; };
    const pushText = (text: string) => push(encoder.encode(text));

    // Numeração: 1 catálogo, 2 páginas, 3 info, depois as fontes usadas e, por página, o objeto e o conteúdo.
    const fontNames = [...new Set(this.pages.flatMap((page) => [...page.fonts]))].sort();
    const fontObject = new Map(fontNames.map((name, index) => [name, 4 + index]));
    // Fontes embutidas usadas: cada uma ocupa 5 objetos (Type0, CIDFont, descritor, arquivo da fonte e ToUnicode).
    const usedEmbedded = this.embeddedFonts.filter((font) => this.pages.some((page) => page.embeddedFonts.has(font)));
    const embeddedObject = new Map<EmbeddedPdfFont, number>();
    let nextObject = 4 + fontNames.length;

    for (const font of usedEmbedded) {
      embeddedObject.set(font, nextObject);
      nextObject += 5;
    }

    // Imagens usadas: cada uma ocupa um objeto, e dois quando tem máscara de transparência.
    const usedImages = [...new Set(this.pages.flatMap((page) => [...page.images]))].sort((left, right) => left - right);
    const imageObject = new Map<number, number>();

    for (const index of usedImages) {
      imageObject.set(index, nextObject);
      nextObject += this.images[index]!.kind === "rgb" && this.images[index]!.alpha !== undefined ? 2 : 1;
    }

    const firstPageObject = nextObject;
    const pageObject = (index: number) => firstPageObject + index * 2;
    const objectCount = firstPageObject - 1 + this.pages.length * 2;

    const beginObject = (id: number) => { offsets[id] = position; pushText(`${id} 0 obj\n`); };
    const endObject = () => pushText("endobj\n");

    pushText("%PDF-1.5\n");
    push(Uint8Array.from([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

    beginObject(1);
    pushText("<< /Type /Catalog /Pages 2 0 R >>\n");
    endObject();

    beginObject(2);
    pushText(`<< /Type /Pages /Count ${this.pages.length} /Kids [${this.pages.map((_, index) => `${pageObject(index)} 0 R`).join(" ")}] >>\n`);
    endObject();

    beginObject(3);
    const date = pdfDate(this.info.creationDate ?? new Date());
    const entries = [
      this.info.title !== undefined ? `/Title ${pdfTextString(this.info.title)}` : "",
      this.info.author !== undefined ? `/Author ${pdfTextString(this.info.author)}` : "",
      this.info.subject !== undefined ? `/Subject ${pdfTextString(this.info.subject)}` : "",
      `/Creator ${pdfTextString(this.info.creator ?? "NexoCAD")}`,
      `/Producer ${pdfTextString(this.info.producer ?? "NexoCAD")}`,
      `/CreationDate (${date})`
    ].filter((entry) => entry !== "");
    pushText(`<< ${entries.join(" ")} >>\n`);
    endObject();

    for (const name of fontNames) {
      beginObject(fontObject.get(name)!);
      pushText(`<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>\n`);
      endObject();
    }

    for (const font of usedEmbedded) {
      const id = embeddedObject.get(font)!;
      const glyphs = [...font.used.keys()].sort((left, right) => left - right);
      const baseName = `${subsetTag(glyphs)}+${font.font.postScriptName}`;
      const scale = 1000 / font.font.metrics.unitsPerEm;
      const { ascent, descent, capHeight, bbox, italicAngle } = font.font.metrics;
      const subsetFont = font.font.subset(new Set(glyphs));
      const subset = zlibSync(subsetFont, { level: 9 });
      const toUnicode = zlibSync(encoder.encode(buildToUnicodeCMap(font.used)), { level: 9 });
      // Larguras em milésimos de em: glifos seguidos agrupados em "primeiro [l1 l2 ...]".
      const widths: string[] = [];

      for (let start = 0; start < glyphs.length; ) {
        let end = start;

        while (end + 1 < glyphs.length && glyphs[end + 1] === glyphs[end]! + 1) end += 1;
        widths.push(`${glyphs[start]} [${glyphs.slice(start, end + 1).map((glyph) => Math.round(font.font.advance(glyph) * scale)).join(" ")}]`);
        start = end + 1;
      }

      beginObject(id);
      pushText(`<< /Type /Font /Subtype /Type0 /BaseFont /${baseName} /Encoding /Identity-H /DescendantFonts [${id + 1} 0 R] /ToUnicode ${id + 4} 0 R >>\n`);
      endObject();

      beginObject(id + 1);
      pushText(`<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${baseName} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${id + 2} 0 R /CIDToGIDMap /Identity /DW 0 /W [${widths.join(" ")}] >>\n`);
      endObject();

      beginObject(id + 2);
      pushText(`<< /Type /FontDescriptor /FontName /${baseName} /Flags ${32 | (italicAngle !== 0 ? 64 : 0)} /FontBBox [${bbox.map((value) => Math.round(value * scale)).join(" ")}] /ItalicAngle ${pdfNumber(italicAngle)} /Ascent ${Math.round(ascent * scale)} /Descent ${Math.round(descent * scale)} /CapHeight ${Math.round(capHeight * scale)} /StemV ${font.bold ? 140 : 80} /FontFile2 ${id + 3} 0 R >>\n`);
      endObject();

      beginObject(id + 3);
      pushText(`<< /Length ${subset.length} /Length1 ${subsetFont.length} /Filter /FlateDecode >>\nstream\n`);
      push(subset);
      pushText("\nendstream\n");
      endObject();

      beginObject(id + 4);
      pushText(`<< /Length ${toUnicode.length} /Filter /FlateDecode >>\nstream\n`);
      push(toUnicode);
      pushText("\nendstream\n");
      endObject();
    }

    for (const index of usedImages) {
      const data = this.images[index]!;
      const id = imageObject.get(index)!;

      if (data.kind === "jpeg") {
        beginObject(id);
        pushText(`<< /Type /XObject /Subtype /Image /Width ${data.width} /Height ${data.height} /ColorSpace ${data.components === 1 ? "/DeviceGray" : "/DeviceRGB"} /BitsPerComponent 8 /Interpolate true /Filter /DCTDecode /Length ${data.bytes.length} >>\nstream\n`);
        push(data.bytes);
        pushText("\nendstream\n");
        endObject();
        continue;
      }

      const pixels = zlibSync(data.rgb, { level: 6 });
      beginObject(id);
      pushText(`<< /Type /XObject /Subtype /Image /Width ${data.width} /Height ${data.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Interpolate true${data.alpha !== undefined ? ` /SMask ${id + 1} 0 R` : ""} /Filter /FlateDecode /Length ${pixels.length} >>\nstream\n`);
      push(pixels);
      pushText("\nendstream\n");
      endObject();

      if (data.alpha !== undefined) {
        const mask = zlibSync(data.alpha, { level: 6 });
        beginObject(id + 1);
        pushText(`<< /Type /XObject /Subtype /Image /Width ${data.width} /Height ${data.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Interpolate true /Filter /FlateDecode /Length ${mask.length} >>\nstream\n`);
        push(mask);
        pushText("\nendstream\n");
        endObject();
      }
    }

    this.pages.forEach((page, index) => {
      const id = pageObject(index);
      const fonts = [
        ...[...page.fonts].sort().map((name) => `/${name} ${fontObject.get(name)} 0 R`),
        ...[...page.embeddedFonts].sort((left, right) => left.id - right.id).map((font) => `/EF${font.id} ${embeddedObject.get(font)} 0 R`)
      ].join(" ");
      const xObjects = [...page.images].sort((left, right) => left - right).map((image) => `/Im${image} ${imageObject.get(image)} 0 R`).join(" ");
      const states = [...page.opacities].sort((left, right) => left - right).map((percent) => `/Op${percent} << /Type /ExtGState /ca ${pdfNumber(percent / 100)} /CA ${pdfNumber(percent / 100)} >>`).join(" ");
      const width = page.widthMm * POINTS_PER_MM;
      const height = page.heightMm * POINTS_PER_MM;

      beginObject(id);
      pushText(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pdfNumber(width)} ${pdfNumber(height)}] /Resources << /ProcSet [/PDF /Text /ImageB /ImageC] /Font << ${fonts} >>${xObjects !== "" ? ` /XObject << ${xObjects} >>` : ""}${states !== "" ? ` /ExtGState << ${states} >>` : ""} >> /Contents ${id + 1} 0 R >>\n`);
      endObject();

      const compressed = zlibSync(encoder.encode(page.content()), { level: 6 });
      beginObject(id + 1);
      pushText(`<< /Length ${compressed.length} /Filter /FlateDecode >>\nstream\n`);
      push(compressed);
      pushText("\nendstream\n");
      endObject();
    });

    const xrefOffset = position;
    let xref = `xref\n0 ${objectCount + 1}\n0000000000 65535 f \n`;

    for (let id = 1; id <= objectCount; id += 1) {
      xref += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
    }

    pushText(`${xref}trailer\n<< /Size ${objectCount + 1} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

    const output = new Uint8Array(position);
    let cursor = 0;

    for (const chunk of chunks) {
      output.set(chunk, cursor);
      cursor += chunk.length;
    }

    return output;
  }
}
