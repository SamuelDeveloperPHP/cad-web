/**
 * Fonte TrueType para embutir no PDF (Identity-H): leitura das tabelas necessárias (cabeçalho, métricas, cmap e
 * contornos), consulta de glifo e largura por caractere e geração de um subconjunto só com os glifos usados.
 * O subconjunto mantém os números originais dos glifos (os não usados ficam vazios), então o texto do PDF grava
 * direto o número do glifo e o `CIDToGIDMap` é a identidade. Não há layout complexo (ligaduras, kerning, escritas
 * que mudam a forma da letra): quem precisa disso passa pelo caminho de imagem. Fontes CFF (OpenType com `OTTO`) e
 * coleções (`ttcf`) não são lidas; `parse` devolve null.
 */

import { isIgnorableCharacter } from "./pdfFonts";

const TAG_TRUE_TYPE = 0x00010000;
const TAG_TRUE = 0x74727565; // "true"

type Table = Readonly<{ offset: number; length: number }>;

/** Limite de glifos de um arquivo TrueType (campo de 16 bits). */
const MAX_GLYPHS = 65535;

export type TrueTypeMetrics = Readonly<{
  unitsPerEm: number;
  // Em unidades da fonte; o descendente é negativo.
  ascent: number;
  descent: number;
  capHeight: number;
  bbox: readonly [number, number, number, number];
  italicAngle: number;
}>;

export class TrueTypeFont {
  readonly metrics: TrueTypeMetrics;
  readonly postScriptName: string;
  readonly numGlyphs: number;
  private readonly cmap: ReadonlyMap<number, number>;
  private readonly numberOfHMetrics: number;
  private readonly glyphOffsets: ReadonlyArray<number>;

  /** Uso interno: quem lê uma fonte usa `TrueTypeFont.parse`. */
  constructor(
    private readonly bytes: Uint8Array,
    private readonly view: DataView,
    private readonly tables: ReadonlyMap<string, Table>,
    metrics: TrueTypeMetrics,
    postScriptName: string,
    numGlyphs: number,
    cmap: ReadonlyMap<number, number>,
    numberOfHMetrics: number,
    glyphOffsets: ReadonlyArray<number>
  ) {
    this.metrics = metrics;
    this.postScriptName = postScriptName;
    this.numGlyphs = numGlyphs;
    this.cmap = cmap;
    this.numberOfHMetrics = numberOfHMetrics;
    this.glyphOffsets = glyphOffsets;
  }

  /** Lê a fonte; null se o arquivo não for um TrueType com contornos `glyf` ou estiver incompleto. */
  static parse(bytes: Uint8Array): TrueTypeFont | null {
    try {
      return readFont(bytes);
    } catch {
      return null;
    }
  }

  /** Número do glifo de um caractere (ponto de código); 0 (.notdef) se a fonte não o tem. */
  glyphId(codePoint: number): number {
    return this.cmap.get(codePoint) ?? 0;
  }

  hasGlyph(codePoint: number): boolean {
    return this.cmap.has(codePoint);
  }

  /** Largura de avanço do glifo em unidades da fonte. */
  advance(glyph: number): number {
    const index = Math.min(glyph, this.numberOfHMetrics - 1);
    const table = this.tables.get("hmtx")!;

    return this.view.getUint16(table.offset + index * 4);
  }

  private leftSideBearing(glyph: number): number {
    const table = this.tables.get("hmtx")!;

    if (glyph < this.numberOfHMetrics) {
      return this.view.getInt16(table.offset + glyph * 4 + 2);
    }

    return this.view.getInt16(table.offset + this.numberOfHMetrics * 4 + (glyph - this.numberOfHMetrics) * 2);
  }

  /** Largura do texto em "em" (multiplique pelo tamanho da fonte); sem kerning. */
  textWidthEm(text: string): number {
    let units = 0;

    for (const character of text) {
      const code = character.codePointAt(0)!;

      if (code === 9) {
        units += 4 * this.advance(this.glyphId(0x20));
      } else if (!isIgnorableCharacter(code)) {
        // Sem glifo, o texto sai como "?" (ver `EmbeddedPdfFont.encode`), então a largura é a dele.
        units += this.advance(this.glyphId(this.hasGlyph(code) ? code : 0x3f));
      }
    }

    return units / this.metrics.unitsPerEm;
  }

  /** Dados de um glifo no `glyf` original (vazio para glifo sem contorno). */
  private glyphBytes(glyph: number): Uint8Array {
    const table = this.tables.get("glyf")!;
    const start = this.glyphOffsets[glyph]!;
    const end = this.glyphOffsets[glyph + 1]!;

    return this.bytes.subarray(table.offset + start, table.offset + end);
  }

  /** Glifos que um glifo composto referencia (um nível; o fechamento é feito em `subset`). */
  private componentsOf(glyph: number): ReadonlyArray<number> {
    const data = this.glyphBytes(glyph);

    if (data.length < 10) {
      return [];
    }

    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);

    if (view.getInt16(0) >= 0) {
      return [];
    }

    const components: number[] = [];
    let offset = 10;

    while (offset + 4 <= data.length) {
      const flags = view.getUint16(offset);
      components.push(view.getUint16(offset + 2));
      offset += 4 + (flags & 0x0001 ? 4 : 2);

      if (flags & 0x0008) offset += 2;
      else if (flags & 0x0040) offset += 4;
      else if (flags & 0x0080) offset += 8;

      if (!(flags & 0x0020)) {
        break;
      }
    }

    return components;
  }

  /**
   * Fonte com só os glifos pedidos (mais o .notdef e os componentes dos compostos), nos mesmos números. Mantém
   * cabeçalho, métricas e contornos; descarta cmap, nomes e instruções de hinting (o PDF não precisa deles).
   */
  subset(requested: ReadonlySet<number>): Uint8Array {
    const keep = new Set<number>([0]);
    const queue: number[] = [];

    for (const glyph of requested) {
      if (glyph >= 0 && glyph < this.numGlyphs && !keep.has(glyph)) {
        keep.add(glyph);
        queue.push(glyph);
      }
    }

    while (queue.length > 0) {
      for (const component of this.componentsOf(queue.pop()!)) {
        if (component < this.numGlyphs && !keep.has(component)) {
          keep.add(component);
          queue.push(component);
        }
      }
    }

    const count = Math.max(...keep) + 1;
    const glyphChunks: Uint8Array[] = [];
    const loca = new DataView(new ArrayBuffer((count + 1) * 4));
    let glyfLength = 0;

    for (let glyph = 0; glyph < count; glyph += 1) {
      loca.setUint32(glyph * 4, glyfLength);

      if (keep.has(glyph)) {
        const data = this.glyphBytes(glyph);
        const padded = new Uint8Array((data.length + 3) & ~3);
        padded.set(data);
        glyphChunks.push(padded);
        glyfLength += padded.length;
      }
    }

    loca.setUint32(count * 4, glyfLength);

    const glyf = new Uint8Array(glyfLength);
    let cursor = 0;

    for (const chunk of glyphChunks) {
      glyf.set(chunk, cursor);
      cursor += chunk.length;
    }

    const head = new Uint8Array(this.tableBytes("head"));
    const headView = new DataView(head.buffer);
    headView.setUint32(8, 0); // checkSumAdjustment, recalculado no fim
    headView.setInt16(50, 1); // loca com deslocamentos de 32 bits

    const hhea = new Uint8Array(this.tableBytes("hhea"));
    new DataView(hhea.buffer).setUint16(34, count);

    const maxp = new Uint8Array(this.tableBytes("maxp"));
    new DataView(maxp.buffer).setUint16(4, count);

    const hmtx = new DataView(new ArrayBuffer(count * 4));

    for (let glyph = 0; glyph < count; glyph += 1) {
      hmtx.setUint16(glyph * 4, this.advance(glyph));
      hmtx.setInt16(glyph * 4 + 2, this.leftSideBearing(glyph));
    }

    // `post` mínima (formato 3, sem nomes de glifo): alguns leitores exigem a tabela para abrir a fonte embutida.
    const post = new Uint8Array(32);
    new DataView(post.buffer).setUint32(0, 0x00030000);

    return assembleFont([
      ["glyf", glyf],
      ["head", head],
      ["hhea", hhea],
      ["hmtx", new Uint8Array(hmtx.buffer)],
      ["loca", new Uint8Array(loca.buffer)],
      ["maxp", maxp],
      ["post", post]
    ]);
  }

  private tableBytes(tag: string): Uint8Array {
    const table = this.tables.get(tag)!;

    return this.bytes.slice(table.offset, table.offset + table.length);
  }
}

function readFont(bytes: Uint8Array): TrueTypeFont | null {
  if (bytes.length < 12) {
    return null;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = view.getUint32(0);

  if (tag !== TAG_TRUE_TYPE && tag !== TAG_TRUE) {
    return null;
  }

  const tableCount = view.getUint16(4);
  const tables = new Map<string, Table>();

  for (let index = 0; index < tableCount; index += 1) {
    const entry = 12 + index * 16;

    if (entry + 16 > bytes.length) {
      return null;
    }

    const name = String.fromCharCode(bytes[entry]!, bytes[entry + 1]!, bytes[entry + 2]!, bytes[entry + 3]!);
    const offset = view.getUint32(entry + 8);
    const length = view.getUint32(entry + 12);

    if (offset + length > bytes.length) {
      return null;
    }

    tables.set(name, { offset, length });
  }

  for (const required of ["head", "hhea", "maxp", "hmtx", "loca", "glyf", "cmap"]) {
    if (!tables.has(required)) {
      return null;
    }
  }

  const head = tables.get("head")!;
  const hhea = tables.get("hhea")!;
  const maxp = tables.get("maxp")!;
  const unitsPerEm = view.getUint16(head.offset + 18);
  const locaFormat = view.getInt16(head.offset + 50);
  const numGlyphs = view.getUint16(maxp.offset + 4);
  const numberOfHMetrics = view.getUint16(hhea.offset + 34);

  if (unitsPerEm < 16 || numGlyphs === 0 || numGlyphs > MAX_GLYPHS || numberOfHMetrics === 0 || numberOfHMetrics > numGlyphs) {
    return null;
  }

  const loca = tables.get("loca")!;
  const glyfLength = tables.get("glyf")!.length;
  const glyphOffsets: number[] = [];

  for (let index = 0; index <= numGlyphs; index += 1) {
    const position = loca.offset + index * (locaFormat === 0 ? 2 : 4);

    if (position + (locaFormat === 0 ? 2 : 4) > loca.offset + loca.length) {
      return null;
    }

    const value = locaFormat === 0 ? view.getUint16(position) * 2 : view.getUint32(position);

    if (value > glyfLength || (index > 0 && value < glyphOffsets[index - 1]!)) {
      return null;
    }

    glyphOffsets.push(value);
  }

  const hmtx = tables.get("hmtx")!;

  if (hmtx.length < numberOfHMetrics * 4 + (numGlyphs - numberOfHMetrics) * 2) {
    return null;
  }

  const os2 = tables.get("OS/2");
  const post = tables.get("post");
  const ascent = view.getInt16(hhea.offset + 4);
  const descent = view.getInt16(hhea.offset + 6);
  const capHeight = os2 !== undefined && os2.length >= 90 && view.getUint16(os2.offset) >= 2 ? view.getInt16(os2.offset + 88) : Math.round(ascent * 0.7);
  const bbox: [number, number, number, number] = [view.getInt16(head.offset + 36), view.getInt16(head.offset + 38), view.getInt16(head.offset + 40), view.getInt16(head.offset + 42)];
  const italicAngle = post !== undefined && post.length >= 8 ? view.getInt32(post.offset + 4) / 65536 : 0;
  const cmap = readCmap(view, tables.get("cmap")!);

  if (cmap === null) {
    return null;
  }

  return new TrueTypeFont(
    bytes,
    view,
    tables,
    { unitsPerEm, ascent, descent, capHeight: capHeight > 0 ? capHeight : Math.round(ascent * 0.7), bbox, italicAngle },
    readPostScriptName(bytes, view, tables.get("name")) ?? "EmbeddedFont",
    numGlyphs,
    cmap,
    numberOfHMetrics,
    glyphOffsets
  );
}

/** Mapa caractere → glifo do melhor subconjunto Unicode do `cmap` (formatos 12 e 4); null se não houver. */
function readCmap(view: DataView, table: Table): ReadonlyMap<number, number> | null {
  const count = view.getUint16(table.offset + 2);
  let best: { rank: number; offset: number } | null = null;

  for (let index = 0; index < count; index += 1) {
    const entry = table.offset + 4 + index * 8;
    const platform = view.getUint16(entry);
    const encoding = view.getUint16(entry + 2);
    const offset = table.offset + view.getUint32(entry + 4);
    // Preferência: Unicode completo (formato 12), depois o BMP.
    const rank = platform === 3 && encoding === 10 ? 4 : platform === 0 && (encoding === 4 || encoding === 6) ? 3 : platform === 3 && encoding === 1 ? 2 : platform === 0 ? 1 : 0;

    if (rank > 0 && (best === null || rank > best.rank)) {
      best = { rank, offset };
    }
  }

  if (best === null) {
    return null;
  }

  const map = new Map<number, number>();
  const format = view.getUint16(best.offset);

  if (format === 12) {
    const groups = view.getUint32(best.offset + 12);

    for (let index = 0; index < groups; index += 1) {
      const group = best.offset + 16 + index * 12;
      const first = view.getUint32(group);
      const last = view.getUint32(group + 4);
      const glyph = view.getUint32(group + 8);

      if (last < first || last - first > 0x10ffff) {
        return null;
      }

      for (let code = first; code <= last; code += 1) {
        map.set(code, glyph + (code - first));
      }
    }

    return map;
  }

  if (format === 4) {
    const segments = view.getUint16(best.offset + 6) / 2;
    const ends = best.offset + 14;
    const starts = ends + segments * 2 + 2;
    const deltas = starts + segments * 2;
    const rangeOffsets = deltas + segments * 2;

    for (let segment = 0; segment < segments; segment += 1) {
      const end = view.getUint16(ends + segment * 2);
      const start = view.getUint16(starts + segment * 2);
      const delta = view.getInt16(deltas + segment * 2);
      const rangeOffset = view.getUint16(rangeOffsets + segment * 2);

      for (let code = start; code <= end && code !== 0xffff; code += 1) {
        let glyph: number;

        if (rangeOffset === 0) {
          glyph = (code + delta) & 0xffff;
        } else {
          const position = rangeOffsets + segment * 2 + rangeOffset + (code - start) * 2;

          if (position + 2 > view.byteLength) {
            continue;
          }

          const raw = view.getUint16(position);
          glyph = raw === 0 ? 0 : (raw + delta) & 0xffff;
        }

        if (glyph !== 0) {
          map.set(code, glyph);
        }
      }
    }

    return map;
  }

  return null;
}

/** Nome PostScript (nameID 6), sem espaços; null se a tabela não o traz. */
function readPostScriptName(bytes: Uint8Array, view: DataView, table: Table | undefined): string | null {
  if (table === undefined || table.length < 6) {
    return null;
  }

  const count = view.getUint16(table.offset + 2);
  const storage = table.offset + view.getUint16(table.offset + 4);

  for (let index = 0; index < count; index += 1) {
    const record = table.offset + 6 + index * 12;

    if (record + 12 > bytes.length || view.getUint16(record + 6) !== 6) {
      continue;
    }

    const platform = view.getUint16(record);
    const length = view.getUint16(record + 8);
    const offset = storage + view.getUint16(record + 10);
    let name = "";

    if (offset + length > bytes.length) {
      continue;
    }

    if (platform === 3 || platform === 0) {
      for (let position = 0; position + 1 < length; position += 2) {
        name += String.fromCharCode(view.getUint16(offset + position));
      }
    } else {
      for (let position = 0; position < length; position += 1) {
        name += String.fromCharCode(bytes[offset + position]!);
      }
    }

    const cleaned = name.replace(/[^A-Za-z0-9-]/g, "");

    if (cleaned !== "") {
      return cleaned;
    }
  }

  return null;
}

function checksum(data: Uint8Array): number {
  let sum = 0;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const whole = data.length & ~3;

  for (let offset = 0; offset < whole; offset += 4) {
    sum = (sum + view.getUint32(offset)) >>> 0;
  }

  if (whole < data.length) {
    let last = 0;

    for (let offset = whole; offset < whole + 4; offset += 1) {
      last = (last << 8) | (offset < data.length ? data[offset]! : 0);
    }

    sum = (sum + (last >>> 0)) >>> 0;
  }

  return sum;
}

/** Monta o arquivo TrueType com o diretório de tabelas, preenchimento de 4 bytes e o `checkSumAdjustment` do `head`. */
function assembleFont(tables: ReadonlyArray<readonly [string, Uint8Array]>): Uint8Array {
  const sorted = [...tables].sort((left, right) => (left[0] < right[0] ? -1 : 1));
  const directory = 12 + sorted.length * 16;
  let total = directory;

  for (const [, data] of sorted) {
    total += (data.length + 3) & ~3;
  }

  const output = new Uint8Array(total);
  const view = new DataView(output.buffer);
  const entrySelector = Math.floor(Math.log2(sorted.length));
  const searchRange = 2 ** entrySelector * 16;

  view.setUint32(0, TAG_TRUE_TYPE);
  view.setUint16(4, sorted.length);
  view.setUint16(6, searchRange);
  view.setUint16(8, entrySelector);
  view.setUint16(10, sorted.length * 16 - searchRange);

  let offset = directory;
  let headOffset = -1;

  sorted.forEach(([tag, data], index) => {
    const entry = 12 + index * 16;

    for (let position = 0; position < 4; position += 1) {
      output[entry + position] = tag.charCodeAt(position);
    }

    view.setUint32(entry + 4, checksum(data));
    view.setUint32(entry + 8, offset);
    view.setUint32(entry + 12, data.length);
    output.set(data, offset);

    if (tag === "head") {
      headOffset = offset;
    }

    offset += (data.length + 3) & ~3;
  });

  if (headOffset >= 0) {
    view.setUint32(headOffset + 8, (0xb1b0afba - checksum(output)) >>> 0);
  }

  return output;
}

/**
 * CMap `ToUnicode` do PDF: do número do glifo (2 bytes, como o texto do PDF o grava) para o caractere, para a cópia
 * e a busca de texto funcionarem. Pontos acima do plano básico saem como par substituto UTF-16.
 */
export function buildToUnicodeCMap(glyphToCodePoint: ReadonlyMap<number, number>): string {
  const hex16 = (value: number) => value.toString(16).padStart(4, "0");
  const utf16 = (codePoint: number) => {
    if (codePoint <= 0xffff) {
      return hex16(codePoint);
    }

    const reduced = codePoint - 0x10000;
    return hex16(0xd800 + (reduced >> 10)) + hex16(0xdc00 + (reduced & 0x3ff));
  };
  const entries = [...glyphToCodePoint].filter(([glyph]) => glyph > 0).sort((left, right) => left[0] - right[0]);
  const blocks: string[] = [];

  for (let start = 0; start < entries.length; start += 100) {
    const chunk = entries.slice(start, start + 100);
    blocks.push(`${chunk.length} beginbfchar\n${chunk.map(([glyph, code]) => `<${hex16(glyph)}> <${utf16(code)}>`).join("\n")}\nendbfchar`);
  }

  return [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def",
    "/CMapType 2 def",
    "1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange",
    ...blocks,
    "endcmap",
    "CMapName currentdict /CMap defineresource pop",
    "end",
    "end"
  ].join("\n");
}
