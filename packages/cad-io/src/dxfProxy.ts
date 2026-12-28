/**
 * Gráficos de objetos "proxy" (ACAD_PROXY_ENTITY): objetos de outros programas — paredes, portas e janelas do AutoCAD
 * Architecture, por exemplo — que o AutoCAD grava junto com o desenho pronto deles, num bloco binário (grupo 310).
 * Este módulo decodifica esse bloco em primitivas planas (em coordenadas do DXF, com o Y para cima); o Z é
 * descartado. O formato segue a documentação pública do ezdxf (proxygraphic).
 */

export type ProxyPoint = Readonly<{ x: number; y: number }>;

// Cor de uma primitiva: índice ACI (0 = do bloco, 256 = da camada) ou cor verdadeira "#rrggbb".
export type ProxyColor = number | string;

type ProxyTraits = Readonly<{ color: ProxyColor; layer: number | null }>;

export type ProxyPrimitive = ProxyTraits &
  (
    | Readonly<{ kind: "path"; points: ReadonlyArray<ProxyPoint>; bulges?: ReadonlyArray<number>; closed: boolean; filled: boolean }>
    | Readonly<{ kind: "circle"; center: ProxyPoint; radius: number; filled: boolean }>
    // Arco anti-horário de `start` até `start + sweep` (radianos, sweep > 0).
    | Readonly<{ kind: "arc"; center: ProxyPoint; radius: number; start: number; sweep: number }>
    | Readonly<{ kind: "text"; position: ProxyPoint; height: number; rotation: number; widthFactor: number; oblique: number; content: string }>
  );

export type ProxyGraphic = Readonly<{
  primitives: ReadonlyArray<ProxyPrimitive>;
  // Comandos de tipo desconhecido ou malformados, ignorados.
  unsupported: number;
}>;

type Vec3 = readonly [number, number, number];

const TWO_PI = Math.PI * 2;
const MAX_PRIMITIVES = 100_000;
const CURVE_SEGMENTS = 48;

const COMMAND = {
  extents: 1, circle: 2, circle3p: 3, arc: 4, arc3p: 5, polyline: 6, polygon: 7, mesh: 8, shell: 9, text: 10, text2: 11,
  xline: 12, ray: 13, color: 14, layer: 16, linetype: 18, marker: 19, fill: 20, trueColor: 22, lineweight: 23, ltscale: 24,
  thickness: 25, plotStyle: 26, pushClip: 27, popClip: 28, pushMatrix: 29, pushMatrix2: 30, popMatrix: 31, polylineNormals: 32,
  lwpolyline: 33, material: 34, mapper: 35, unicodeText: 36, unknown37: 37, unicodeText2: 38
} as const;

// Estados que não mudam o desenho 2D: ignorados sem contar como falha.
const IGNORED: ReadonlySet<number> = new Set([
  COMMAND.extents, COMMAND.xline, COMMAND.ray, COMMAND.linetype, COMMAND.marker, COMMAND.lineweight, COMMAND.ltscale,
  COMMAND.thickness, COMMAND.plotStyle, COMMAND.pushClip, COMMAND.popClip, COMMAND.material, COMMAND.mapper, COMMAND.unknown37
]);

// Leitor sequencial de um comando; os alinhamentos de texto contam a partir do início dos dados.
class Reader {
  private offset = 0;

  constructor(private readonly view: DataView) {}

  uint32(): number {
    const value = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return value;
  }

  int32(): number {
    const value = this.view.getInt32(this.offset, true);
    this.offset += 4;
    return value;
  }

  float(): number {
    const value = this.view.getFloat64(this.offset, true);
    this.offset += 8;
    return value;
  }

  vec(): Vec3 {
    return [this.float(), this.float(), this.float()];
  }

  // Texto terminado em zero (1 ou 2 bytes por caractere), completado até múltiplo de 4.
  text(unicode: boolean): string {
    const step = unicode ? 2 : 1;
    const codes: number[] = [];

    while (this.offset + step <= this.view.byteLength) {
      const code = unicode ? this.view.getUint16(this.offset, true) : this.view.getUint8(this.offset);
      this.offset += step;

      if (code === 0) {
        break;
      }

      codes.push(code);
    }

    this.offset = Math.ceil(this.offset / 4) * 4;

    if (unicode) {
      return String.fromCharCode(...codes);
    }

    const bytes = Uint8Array.from(codes);

    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return String.fromCharCode(...codes);
    }
  }
}

// Leitor de bits (mais significativo primeiro) das polilinhas compactas.
class BitReader {
  private position = 0;

  constructor(private readonly bytes: Uint8Array) {}

  private bits(count: number): number {
    let value = 0;

    for (let index = 0; index < count; index += 1) {
      const byte = this.bytes[this.position >> 3];

      if (byte === undefined) {
        throw new RangeError("Proxy bit stream ended early");
      }

      value = value * 2 + ((byte >> (7 - (this.position & 7))) & 1);
      this.position += 1;
    }

    return value;
  }

  private raw(count: number): Uint8Array {
    return Uint8Array.from({ length: count }, () => this.bits(8));
  }

  uint32(): number {
    return new DataView(this.raw(4).buffer).getUint32(0, true);
  }

  double(): number {
    return new DataView(this.raw(8).buffer).getFloat64(0, true);
  }

  bitShort(): number {
    const code = this.bits(2);

    if (code === 0) {
      return new DataView(this.raw(2).buffer).getInt16(0, true);
    }

    return code === 1 ? this.bits(8) : code === 2 ? 0 : 256;
  }

  bitLong(): number {
    const code = this.bits(2);

    if (code === 0) {
      return new DataView(this.raw(4).buffer).getInt32(0, true);
    }

    return code === 1 ? this.bits(8) : code === 2 ? 0 : 256;
  }

  bitDouble(): number {
    const code = this.bits(2);
    return code === 0 ? this.double() : code === 1 ? 1 : 0;
  }

  // Double que reaproveita bytes do valor anterior.
  defaultDouble(previous: number): number {
    const code = this.bits(2);

    if (code === 0) {
      return previous;
    }

    if (code === 3) {
      return this.double();
    }

    const bytes = new Uint8Array(8);
    const view = new DataView(bytes.buffer);
    view.setFloat64(0, previous, true);

    if (code === 1) {
      bytes.set(this.raw(4), 0);
    } else {
      bytes.set(this.raw(2), 4);
      bytes.set(this.raw(4), 0);
    }

    return view.getFloat64(0, true);
  }
}

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scaled = (a: Vec3, factor: number): Vec3 => [a[0] * factor, a[1] * factor, a[2] * factor];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => {
  const length = Math.hypot(a[0], a[1], a[2]);
  return length > 0 ? scaled(a, 1 / length) : [1, 0, 0];
};

// Matriz 4×4 em ordem de linhas, com a translação na última coluna.
function transformPoint(matrix: ReadonlyArray<number> | undefined, point: Vec3): Vec3 {
  if (matrix === undefined) {
    return point;
  }

  const row = (index: number) => matrix[index]! * point[0] + matrix[index + 1]! * point[1] + matrix[index + 2]! * point[2] + matrix[index + 3]!;
  return [row(0), row(4), row(8)];
}

function transformVector(matrix: ReadonlyArray<number> | undefined, vector: Vec3): Vec3 {
  return matrix === undefined ? vector : sub(transformPoint(matrix, vector), transformPoint(matrix, [0, 0, 0]));
}

// Centro do círculo que passa por três pontos (no plano XY); null se forem colineares.
function circumcenter(a: Vec3, b: Vec3, c: Vec3): ProxyPoint | null {
  const bx = b[0] - a[0];
  const by = b[1] - a[1];
  const cx = c[0] - a[0];
  const cy = c[1] - a[1];
  const d = 2 * (bx * cy - by * cx);

  if (Math.abs(d) < 1e-12 * Math.max(1, bx * bx + by * by + cx * cx + cy * cy)) {
    return null;
  }

  return { x: a[0] + (cy * (bx * bx + by * by) - by * (cx * cx + cy * cy)) / d, y: a[1] + (bx * (cx * cx + cy * cy) - cx * (bx * bx + by * by)) / d };
}

function normalizeAngle(angle: number): number {
  const value = angle % TWO_PI;
  return value < 0 ? value + TWO_PI : value;
}

class Decoder {
  readonly primitives: ProxyPrimitive[] = [];
  unsupported = 0;
  private color: ProxyColor = 256;
  private layer: number | null = null;
  private filled = false;
  private readonly matrices: number[][] = [];

  constructor(private readonly atLeast2010: boolean) {}

  private get matrix(): number[] | undefined {
    return this.matrices[this.matrices.length - 1];
  }

  private get traits(): ProxyTraits {
    return { color: this.color, layer: this.layer };
  }

  private project(point: Vec3): ProxyPoint {
    const [x, y] = transformPoint(this.matrix, point);
    return { x, y };
  }

  private push(primitive: ProxyPrimitive): void {
    if (this.primitives.length < MAX_PRIMITIVES) {
      this.primitives.push(primitive);
    }

    // O preenchimento vale só para a próxima figura.
    this.filled = false;
  }

  private path(points: ReadonlyArray<ProxyPoint>, closed: boolean, filled = false, bulges?: ReadonlyArray<number>): void {
    this.push({ ...this.traits, kind: "path", points, closed, filled, ...(bulges !== undefined ? { bulges } : {}) });
  }

  // Arco (ou círculo, com sweep = 2π) de eixos `u` e `v` = normal × u: vira primitiva exata se continuar circular no
  // plano XY, ou uma polilinha se ficar inclinado.
  private curve(center: Vec3, radius: number, u: Vec3, v: Vec3, sweep: number, full: boolean): void {
    const c = transformPoint(this.matrix, center);
    const a = transformVector(this.matrix, scaled(u, radius));
    const b = transformVector(this.matrix, scaled(v, radius));
    const ra = Math.hypot(a[0], a[1]);
    const rb = Math.hypot(b[0], b[1]);
    const circular = ra > 0 && Math.abs(ra - rb) <= 1e-6 * ra && Math.abs(a[0] * b[0] + a[1] * b[1]) <= 1e-6 * ra * rb;

    if (circular && full) {
      this.push({ ...this.traits, kind: "circle", center: { x: c[0], y: c[1] }, radius: ra, filled: this.filled });
      return;
    }

    if (circular) {
      const from = Math.atan2(a[1], a[0]);
      // Sentido no plano: o sinal do produto vetorial dos eixos; horário troca o início pelo fim.
      const counterClockwise = a[0] * b[1] - a[1] * b[0] > 0 === sweep > 0;
      const length = Math.abs(sweep);
      this.push({ ...this.traits, kind: "arc", center: { x: c[0], y: c[1] }, radius: ra, start: normalizeAngle(counterClockwise ? from : from - length), sweep: length });
      return;
    }

    const segments = Math.max(2, Math.ceil((CURVE_SEGMENTS * Math.abs(sweep)) / TWO_PI));
    const points = Array.from({ length: segments + (full ? 0 : 1) }, (_, index) => {
      const t = (sweep * index) / segments;
      return { x: c[0] + a[0] * Math.cos(t) + b[0] * Math.sin(t), y: c[1] + a[1] * Math.cos(t) + b[1] * Math.sin(t) };
    });
    this.path(points, full);
  }

  private planarCurve(center: ProxyPoint, z: number, radius: number, start: number, sweep: number, full: boolean): void {
    const u: Vec3 = [Math.cos(start), Math.sin(start), 0];
    this.curve([center.x, center.y, z], radius, u, [-u[1], u[0], 0], sweep, full);
  }

  // Faces de malhas e cascas: só as arestas, sem repetir as que coincidem na projeção.
  private faces(vertices: ReadonlyArray<Vec3>, faces: ReadonlyArray<ReadonlyArray<number>>): void {
    const points = vertices.map((vertex) => this.project(vertex));
    const seen = new Set<string>();
    const key = (p: ProxyPoint) => `${p.x.toFixed(4)},${p.y.toFixed(4)}`;

    for (const face of faces) {
      face.forEach((index, position) => {
        const from = points[index];
        const to = points[face[(position + 1) % face.length]!];

        if (from === undefined || to === undefined) {
          return;
        }

        const a = key(from);
        const b = key(to);
        const id = a < b ? `${a}|${b}` : `${b}|${a}`;

        if (a !== b && !seen.has(id)) {
          seen.add(id);
          this.path([from, to], false);
        }
      });
    }
  }

  private lwpolyline(payload: Uint8Array): void {
    const bits = new BitReader(payload);
    bits.uint32();
    const flag = bits.bitShort();

    if ((flag & 4) !== 0) bits.bitDouble();
    const elevation = (flag & 8) !== 0 ? bits.bitDouble() : 0;
    if ((flag & 2) !== 0) bits.bitDouble();

    if ((flag & 1) !== 0) {
      bits.bitDouble();
      bits.bitDouble();
      bits.bitDouble();
    }

    const count = bits.bitLong();

    if (count <= 0 || count > MAX_PRIMITIVES) {
      return;
    }

    const bulgeCount = (flag & 16) !== 0 ? bits.bitLong() : 0;

    if (this.atLeast2010) {
      if ((flag & 1024) !== 0) bits.bitLong();
      if ((flag & 32) !== 0) bits.bitLong();
    }

    let x = bits.double();
    let y = bits.double();
    const points: ProxyPoint[] = [this.project([x, y, elevation])];

    for (let index = 1; index < count; index += 1) {
      x = bits.defaultDouble(x);
      y = bits.defaultDouble(y);
      points.push(this.project([x, y, elevation]));
    }

    const bulges = Array.from({ length: Math.min(bulgeCount, count) }, () => bits.bitDouble());
    this.path(points, (flag & 512) !== 0, this.filled, bulges.some((bulge) => bulge !== 0) ? points.map((_, index) => bulges[index] ?? 0) : undefined);
  }

  private text(reader: Reader, extended: boolean, unicode: boolean): void {
    const insert = reader.vec();
    reader.vec();
    const direction = transformVector(this.matrix, reader.vec());
    let height: number;
    let widthFactor: number;
    let oblique: number;
    let content: string;

    if (extended) {
      content = reader.text(unicode);
      reader.int32();
      reader.int32();
      height = reader.float();
      widthFactor = reader.float();
      oblique = reader.float();
    } else {
      height = reader.float();
      widthFactor = reader.float();
      oblique = reader.float();
      content = reader.text(unicode);
    }

    const size = Math.hypot(...transformVector(this.matrix, [0, height, 0]));

    if (content !== "" && size > 0) {
      this.push({
        ...this.traits,
        kind: "text",
        position: this.project(insert),
        height: size,
        rotation: Math.atan2(direction[1], direction[0]),
        widthFactor: widthFactor > 0 ? widthFactor : 1,
        oblique: (oblique * 180) / Math.PI,
        content
      });
    }
  }

  command(type: number, data: DataView, payload: Uint8Array): void {
    const reader = new Reader(data);

    switch (type) {
      case COMMAND.color: {
        const value = reader.uint32();
        this.color = value > 256 ? 256 : value;
        return;
      }
      case COMMAND.trueColor: {
        const value = reader.uint32();
        const method = value >>> 24;
        // 0xC2: RGB; 0xC3: índice ACI; 0xC1: do bloco; o resto, da camada.
        this.color = method === 0xc2 ? `#${(value & 0xffffff).toString(16).padStart(6, "0")}` : method === 0xc3 ? value & 0xff : method === 0xc1 ? 0 : 256;
        return;
      }
      case COMMAND.layer:
        this.layer = reader.uint32();
        return;
      case COMMAND.fill:
        this.filled = reader.uint32() !== 0;
        return;
      case COMMAND.pushMatrix:
      case COMMAND.pushMatrix2:
        this.matrices.push(Array.from({ length: 16 }, () => reader.float()));
        return;
      case COMMAND.popMatrix:
        this.matrices.pop();
        return;
      case COMMAND.circle: {
        const center = reader.vec();
        const radius = reader.float();
        const normal = unit(reader.vec());
        const u = unit(cross(Math.abs(normal[2]) > 0.9 ? [0, 1, 0] : [0, 0, 1], normal));
        this.curve(center, radius, u, cross(normal, u), TWO_PI, true);
        return;
      }
      case COMMAND.arc: {
        const center = reader.vec();
        const radius = reader.float();
        const normal = unit(reader.vec());
        const u = unit(reader.vec());
        const sweep = reader.float();
        this.curve(center, radius, u, cross(normal, u), sweep, Math.abs(sweep) >= TWO_PI - 1e-9);
        return;
      }
      case COMMAND.circle3p:
      case COMMAND.arc3p: {
        const [p1, p2, p3] = [reader.vec(), reader.vec(), reader.vec()];
        const center = circumcenter(p1, p2, p3);

        if (center === null) {
          this.path([this.project(p1), this.project(p3)], false);
          return;
        }

        const radius = Math.hypot(p1[0] - center.x, p1[1] - center.y);
        const angle = (p: Vec3) => Math.atan2(p[1] - center.y, p[0] - center.x);

        if (type === COMMAND.circle3p) {
          this.planarCurve(center, p1[2], radius, 0, TWO_PI, true);
          return;
        }

        const start = angle(p1);
        const middle = normalizeAngle(angle(p2) - start);
        const end = normalizeAngle(angle(p3) - start);
        // Anti-horário se o ponto do meio vem antes do fim; senão o arco segue no sentido horário.
        this.planarCurve(center, p1[2], radius, start, middle <= end ? end : end - TWO_PI, false);
        return;
      }
      case COMMAND.polyline:
      case COMMAND.polygon:
      case COMMAND.polylineNormals: {
        const count = reader.uint32();

        if (count > data.byteLength / 24) {
          this.unsupported += 1;
          return;
        }

        const points = Array.from({ length: count }, () => this.project(reader.vec()));
        const polygon = type === COMMAND.polygon;

        if (points.length >= 2) {
          this.path(points, polygon, polygon && this.filled);
        }

        return;
      }
      case COMMAND.shell: {
        const vertexCount = reader.int32();

        if (vertexCount < 0 || vertexCount > data.byteLength / 24) {
          this.unsupported += 1;
          return;
        }

        const vertices = Array.from({ length: vertexCount }, () => reader.vec());
        const entries = reader.int32();
        const faces: number[][] = [];

        for (let read = 0; read < entries; ) {
          const size = Math.abs(reader.int32());
          faces.push(Array.from({ length: size }, () => reader.int32()));
          read += size + 1;
        }

        this.faces(vertices, faces);
        return;
      }
      case COMMAND.mesh: {
        const rows = reader.uint32();
        const columns = reader.uint32();

        if (rows * columns > data.byteLength / 24) {
          this.unsupported += 1;
          return;
        }

        const vertices = Array.from({ length: rows * columns }, () => reader.vec());
        const faces: number[][] = [];

        for (let row = 0; row + 1 < rows; row += 1) {
          for (let column = 0; column + 1 < columns; column += 1) {
            const first = row * columns + column;
            faces.push([first, first + 1, first + columns + 1, first + columns]);
          }
        }

        this.faces(vertices, faces);
        return;
      }
      case COMMAND.lwpolyline:
        this.lwpolyline(payload);
        return;
      case COMMAND.text:
        this.text(reader, false, false);
        return;
      case COMMAND.text2:
        this.text(reader, true, false);
        return;
      case COMMAND.unicodeText:
        this.text(reader, false, true);
        return;
      case COMMAND.unicodeText2:
        this.text(reader, true, true);
        return;
      default:
        if (!IGNORED.has(type)) {
          this.unsupported += 1;
        }
    }
  }
}

/**
 * Decodifica o bloco: cabeçalho de 8 bytes (tamanho e quantidade) seguido de comandos [tamanho, tipo, dados]. Um
 * comando danificado é contado e pulado; `atLeast2010` muda o formato das polilinhas compactas.
 */
export function decodeProxyGraphic(data: Uint8Array, atLeast2010 = false): ProxyGraphic {
  const decoder = new Decoder(atLeast2010);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let offset = 8;

  while (offset + 8 <= data.byteLength) {
    const size = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);

    if (size < 8 || offset + size > data.byteLength) {
      decoder.unsupported += 1;
      break;
    }

    try {
      decoder.command(type, new DataView(data.buffer, data.byteOffset + offset + 8, size - 8), data.subarray(offset + 8, offset + size));
    } catch (error) {
      if (!(error instanceof RangeError)) {
        throw error;
      }

      decoder.unsupported += 1;
    }

    offset += size;
  }

  return { primitives: decoder.primitives, unsupported: decoder.unsupported };
}

/** Bytes dos gráficos de um registro ACAD_PROXY_ENTITY: o grupo 92 (ou 160) diz o tamanho e os 310 seguintes os trazem. */
export function readProxyGraphicData(codes: ReadonlyArray<number>, values: ReadonlyArray<string>): Uint8Array | null {
  const at = codes.findIndex((code) => code === 92 || code === 160);
  const size = at === -1 ? 0 : Number(values[at]!.trim());

  if (!(size > 8) || size > 64 * 1024 * 1024) {
    return null;
  }

  const data = new Uint8Array(size);
  let filled = 0;

  for (let index = at + 1; index < codes.length && filled < size; index += 1) {
    if (codes[index] !== 310) {
      break;
    }

    const hex = values[index]!.trim();

    for (let position = 0; position + 1 < hex.length && filled < size; position += 2) {
      data[filled] = Number.parseInt(hex.slice(position, position + 2), 16);
      filled += 1;
    }
  }

  return filled === size ? data : null;
}
