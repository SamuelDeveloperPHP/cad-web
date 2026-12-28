import { zlibSync } from "fflate";
import { encodeWinAnsi, type PdfFontName } from "./pdfFonts";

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

export class PdfPage {
  private readonly operations: string[] = [];
  readonly fonts = new Set<PdfFontName>();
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

  /** Conteúdo em ASCII: a matriz de milímetros para pontos e as operações emitidas. */
  content(): string {
    return `${pdfNumber(POINTS_PER_MM)} 0 0 ${pdfNumber(POINTS_PER_MM)} 0 0 cm\n${this.operations.join("\n")}\n`;
  }

  get operationCount(): number {
    return this.operations.length;
  }
}

export class PdfDocument {
  private readonly pages: PdfPage[] = [];

  constructor(private readonly info: PdfInfo = {}) {}

  addPage(widthMm: number, heightMm: number): PdfPage {
    const page = new PdfPage(widthMm, heightMm);
    this.pages.push(page);
    return page;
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
    const firstPageObject = 4 + fontNames.length;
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

    this.pages.forEach((page, index) => {
      const id = pageObject(index);
      const fonts = [...page.fonts].sort().map((name) => `/${name} ${fontObject.get(name)} 0 R`).join(" ");
      const width = page.widthMm * POINTS_PER_MM;
      const height = page.heightMm * POINTS_PER_MM;

      beginObject(id);
      pushText(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pdfNumber(width)} ${pdfNumber(height)}] /Resources << /ProcSet [/PDF /Text] /Font << ${fonts} >> >> /Contents ${id + 1} 0 R >>\n`);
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
