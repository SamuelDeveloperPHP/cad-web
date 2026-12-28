import { HATCH_PATTERNS, type HatchFamily, type Point2D } from "@cad-web/cad-geometry";
import { isValidNurbs, sampleNurbs } from "./dxfNurbs";

/**
 * Leitura do HATCH do DXF (no quadro do arquivo: Y para cima, unidades do arquivo). O módulo só interpreta os grupos
 * e devolve laços, preenchimento e linhas do padrão; a conversão para o documento (Y invertido, unidades) é do
 * importador.
 */

export type DxfHatchVertex = Readonly<{ x: number; y: number; bulge: number }>;

export type DxfHatchEdge =
  | Readonly<{ kind: "line"; from: Point2D; to: Point2D }>
  // Arco ou círculo (amostrado em pontos já na ordem do percurso, com o centro e o raio para guardar o bulge exato).
  | Readonly<{ kind: "arc"; center: Point2D; radius: number; points: ReadonlyArray<Point2D> }>
  // Arco de elipse e spline chegam amostrados.
  | Readonly<{ kind: "curve"; points: ReadonlyArray<Point2D> }>;

export type DxfHatchLoop =
  | Readonly<{ kind: "polyline"; vertices: ReadonlyArray<DxfHatchVertex>; closed: boolean }>
  | Readonly<{ kind: "edges"; edges: ReadonlyArray<DxfHatchEdge> }>;

export type DxfPatternLine = Readonly<{
  angle: number;
  base: Point2D;
  offset: Point2D;
  dashes: ReadonlyArray<number>;
}>;

export type DxfHatchData = Readonly<{
  name: string;
  solid: boolean;
  // 0 normal, 1 externo, 2 ignorar.
  style: 0 | 1 | 2;
  angle: number;
  scale: number;
  lines: ReadonlyArray<DxfPatternLine>;
  loops: ReadonlyArray<DxfHatchLoop>;
  // Há aresta que não pôde ser lida (o contorno que a contém foi descartado).
  unsupported: number;
}>;

const RAD = Math.PI / 180;

class Cursor {
  private index: number;

  constructor(private readonly codes: ReadonlyArray<number>, private readonly values: ReadonlyArray<string>, start: number) {
    this.index = start;
  }

  get position(): number {
    return this.index;
  }

  get done(): boolean {
    return this.index >= this.codes.length;
  }

  peek(): number | undefined {
    return this.codes[this.index];
  }

  // Código do grupo `offset` posições à frente do atual (0 = o próximo a ser lido).
  peekAt(offset: number): number | undefined {
    return this.codes[this.index + offset];
  }

  // Avança até o próximo grupo com o código; NaN quando não há mais.
  read(code: number): number {
    while (this.index < this.codes.length && this.codes[this.index] !== code) {
      this.index += 1;
    }

    if (this.index >= this.codes.length) {
      return Number.NaN;
    }

    const value = Number(this.values[this.index]!.trim());
    this.index += 1;
    return value;
  }

  // Lê o código só se for o próximo grupo (campos opcionais, como o bulge de um vértice).
  readNext(code: number, fallback: number): number {
    if (this.codes[this.index] !== code) {
      return fallback;
    }

    const value = Number(this.values[this.index]!.trim());
    this.index += 1;
    return Number.isFinite(value) ? value : fallback;
  }
}

function sampleArc(center: Point2D, radius: number, startDeg: number, endDeg: number, counterClockwise: boolean): ReadonlyArray<Point2D> {
  let sweep = counterClockwise ? endDeg - startDeg : startDeg - endDeg;

  // O arco completo chega como 0→360 ou com ângulos iguais.
  while (sweep <= 1e-9) {
    sweep += 360;
  }

  while (sweep > 360 + 1e-9) {
    sweep -= 360;
  }

  const steps = Math.max(2, Math.ceil(sweep / 5));
  const direction = counterClockwise ? 1 : -1;

  return Array.from({ length: steps + 1 }, (_unused, index) => {
    const angle = (startDeg + direction * (sweep * index) / steps) * RAD;
    return { x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius };
  });
}

function sampleEllipse(center: Point2D, major: Point2D, ratio: number, startDeg: number, endDeg: number, counterClockwise: boolean): ReadonlyArray<Point2D> {
  let sweep = counterClockwise ? endDeg - startDeg : startDeg - endDeg;

  while (sweep <= 1e-9) {
    sweep += 360;
  }

  while (sweep > 360 + 1e-9) {
    sweep -= 360;
  }

  const steps = Math.max(8, Math.ceil(sweep / 4));
  const direction = counterClockwise ? 1 : -1;
  const minor = { x: -major.y * ratio, y: major.x * ratio };

  return Array.from({ length: steps + 1 }, (_unused, index) => {
    const angle = (startDeg + direction * (sweep * index) / steps) * RAD;
    return {
      x: center.x + major.x * Math.cos(angle) + minor.x * Math.sin(angle),
      y: center.y + major.y * Math.cos(angle) + minor.y * Math.sin(angle)
    };
  });
}

function readSplineEdge(cursor: Cursor): DxfHatchEdge | null {
  const degree = Math.round(cursor.read(94));
  const rational = cursor.read(73) !== 0;
  cursor.read(74);
  const knotCount = Math.round(cursor.read(95));
  const controlCount = Math.round(cursor.read(96));
  const knots = Array.from({ length: Number.isFinite(knotCount) ? knotCount : 0 }, () => cursor.read(40));
  const controlPoints: Point2D[] = [];
  const weights: number[] = [];

  for (let index = 0; index < (Number.isFinite(controlCount) ? controlCount : 0); index += 1) {
    const x = cursor.read(10);
    const y = cursor.read(20);
    controlPoints.push({ x, y });
    weights.push(rational ? cursor.readNext(42, 1) : 1);
  }

  // O grupo 97 depois dos pontos de controle é a quantidade de pontos de ajuste, mas alguns gravadores (como o do
  // DWG convertido) não o escrevem e o 97 seguinte já é a quantidade de objetos de origem do contorno (seguida de
  // grupos 330). Só é de ajuste quando vem acompanhado dos pontos (11/21) ou de outro 97 (ajuste vazio).
  const fitCount = cursor.peek() === 97 && (cursor.peekAt(1) === 11 || cursor.peekAt(1) === 97) ? Math.round(cursor.read(97)) : 0;
  const fit: Point2D[] = [];

  for (let index = 0; index < fitCount; index += 1) {
    fit.push({ x: cursor.read(11), y: cursor.read(21) });
  }

  const curve = { degree, knots, controlPoints, weights };

  if (controlPoints.length > 0 && isValidNurbs(curve)) {
    return { kind: "curve", points: sampleNurbs(curve, 16) };
  }

  return fit.length >= 2 ? { kind: "curve", points: fit } : null;
}

function readEdges(cursor: Cursor): { edges: DxfHatchEdge[]; unsupported: number } {
  const count = Math.round(cursor.read(93));
  const edges: DxfHatchEdge[] = [];
  let unsupported = 0;

  for (let edge = 0; edge < (Number.isFinite(count) ? count : 0) && !cursor.done; edge += 1) {
    const type = cursor.read(72);

    if (type === 1) {
      const [x1, y1, x2, y2] = [cursor.read(10), cursor.read(20), cursor.read(11), cursor.read(21)];
      edges.push({ kind: "line", from: { x: x1, y: y1 }, to: { x: x2, y: y2 } });
    } else if (type === 2) {
      const [cx, cy, radius, start, end] = [cursor.read(10), cursor.read(20), cursor.read(40), cursor.read(50), cursor.read(51)];
      const counterClockwise = cursor.readNext(73, 1) !== 0;
      edges.push({ kind: "arc", center: { x: cx, y: cy }, radius, points: sampleArc({ x: cx, y: cy }, radius, start, end, counterClockwise) });
    } else if (type === 3) {
      const [cx, cy, mx, my, ratio, start, end] = [cursor.read(10), cursor.read(20), cursor.read(11), cursor.read(21), cursor.read(40), cursor.read(50), cursor.read(51)];
      const counterClockwise = cursor.readNext(73, 1) !== 0;
      edges.push({ kind: "curve", points: sampleEllipse({ x: cx, y: cy }, { x: mx, y: my }, Math.min(1, ratio), start, end, counterClockwise) });
    } else if (type === 4) {
      const spline = readSplineEdge(cursor);

      if (spline === null) {
        unsupported += 1;
      } else {
        edges.push(spline);
      }
    } else {
      // Tipo desconhecido: não dá para saber onde a aresta termina.
      return { edges, unsupported: unsupported + 1 };
    }
  }

  return { edges, unsupported };
}

/** Interpreta os grupos de um registro HATCH; null quando não há contorno algum. */
export function parseDxfHatch(codes: ReadonlyArray<number>, values: ReadonlyArray<string>): DxfHatchData | null {
  const first = codes.indexOf(91);

  if (first === -1) {
    return null;
  }

  const name = (values[codes.indexOf(2)] ?? "").trim();
  const solid = Number((values[codes.indexOf(70)] ?? "0").trim()) === 1;
  const cursor = new Cursor(codes, values, first);
  const pathCount = Math.round(cursor.read(91));
  const loops: DxfHatchLoop[] = [];
  let unsupported = 0;

  for (let path = 0; path < (Number.isFinite(pathCount) ? pathCount : 0) && !cursor.done; path += 1) {
    const flag = cursor.read(92);

    if (!Number.isFinite(flag)) {
      break;
    }

    if ((flag & 2) !== 0) {
      const hasBulge = cursor.read(72) !== 0;
      const closed = cursor.readNext(73, 1) !== 0;
      const count = Math.round(cursor.read(93));
      const vertices: DxfHatchVertex[] = [];

      for (let index = 0; index < (Number.isFinite(count) ? count : 0); index += 1) {
        const x = cursor.read(10);
        const y = cursor.read(20);
        vertices.push({ x, y, bulge: hasBulge ? cursor.readNext(42, 0) : 0 });
      }

      loops.push({ kind: "polyline", vertices, closed });
    } else {
      const result = readEdges(cursor);
      unsupported += result.unsupported;

      if (result.edges.length > 0 && result.unsupported === 0) {
        loops.push({ kind: "edges", edges: result.edges });
      }
    }

    // Grupos 97 e 330: objetos de origem e referências do contorno, sem uso aqui.
    const sources = cursor.peek() === 97 ? Math.round(cursor.read(97)) : 0;

    for (let index = 0; index < sources; index += 1) {
      cursor.readNext(330, 0);
    }
  }

  // Estilo, tipo e definição do padrão vêm depois dos contornos.
  const style = Math.round(cursor.read(75));
  cursor.read(76);
  const angle = cursor.readNext(52, 0);
  const scale = cursor.readNext(41, 1);
  cursor.readNext(77, 0);
  const lineCount = cursor.peek() === 78 ? Math.round(cursor.read(78)) : 0;
  const lines: DxfPatternLine[] = [];

  for (let index = 0; index < lineCount; index += 1) {
    const lineAngle = cursor.read(53);
    const base = { x: cursor.read(43), y: cursor.read(44) };
    const offset = { x: cursor.read(45), y: cursor.read(46) };
    const dashCount = Math.round(cursor.read(79));
    const dashes = Array.from({ length: Number.isFinite(dashCount) ? dashCount : 0 }, () => cursor.read(49));

    if ([lineAngle, base.x, base.y, offset.x, offset.y, ...dashes].every(Number.isFinite)) {
      lines.push({ angle: lineAngle, base, offset, dashes });
    }
  }

  return {
    name,
    solid: solid || name.toUpperCase() === "SOLID",
    style: style === 1 ? 1 : style === 2 ? 2 : 0,
    angle: Number.isFinite(angle) ? angle : 0,
    scale: Number.isFinite(scale) && scale > 0 ? scale : 1,
    lines,
    loops,
    unsupported
  };
}

// ------------------------------------------------------------------------------------------------
// Padrão: biblioteca × definição própria
// ------------------------------------------------------------------------------------------------

function rotate(point: Point2D, degrees: number): Point2D {
  const cos = Math.cos(degrees * RAD);
  const sin = Math.sin(degrees * RAD);
  return { x: point.x * cos - point.y * sin, y: point.x * sin + point.y * cos };
}

function close(a: number, b: number, tolerance: number): boolean {
  return Math.abs(a - b) <= tolerance;
}

function normalizeDegrees(value: number, period: number): number {
  const result = value % period;
  return result < 0 ? result + period : result;
}

// No arquivo o deslocamento (45/46) vem no quadro do desenho, já girado pelo ângulo da linha; o núcleo o guarda no quadro
// da própria linha (x ao longo dela, y entre linhas paralelas).
function lineFrameOffset(line: DxfPatternLine): Point2D {
  return rotate(line.offset, -line.angle);
}

function linesMatch(library: ReadonlyArray<HatchFamily>, lines: ReadonlyArray<DxfPatternLine>, scale: number, angle: number, unit: number): boolean {
  if (library.length !== lines.length || !(scale > 0)) {
    return false;
  }

  const tolerance = 1e-3 * scale;

  return library.every((family, index) => {
    const line = lines[index]!;
    const offset = lineFrameOffset(line);
    const origin = rotate({ x: family.origin.x * scale, y: family.origin.y * scale }, angle);
    const period = family.dashes.length === 0 ? 180 : 360;
    const angleDiff = Math.abs(normalizeDegrees(family.angle + angle, period) - normalizeDegrees(line.angle, period));

    return (
      (angleDiff < 1e-3 || period - angleDiff < 1e-3)
      && close(origin.x, line.base.x * unit, tolerance * 4)
      && close(origin.y, line.base.y * unit, tolerance * 4)
      && close(family.offset.x * scale, offset.x * unit, tolerance * 4)
      && close(family.offset.y * scale, offset.y * unit, tolerance * 4)
      && family.dashes.length === line.dashes.length
      && family.dashes.every((dash, dashIndex) => close(dash * scale, line.dashes[dashIndex]! * unit, tolerance * 4))
    );
  });
}

export type ImportedHatchPattern = Readonly<{
  name: string;
  scale: number;
  angle: number;
  families?: ReadonlyArray<HatchFamily>;
}>;

/**
 * Padrão do documento a partir das linhas do arquivo (já multiplicadas por escala e ângulo). Quando elas reproduzem um
 * padrão da biblioteca, vira o nome com a escala e o ângulo reais (editáveis); senão, guarda as linhas como estão.
 * `unit` converte as unidades do arquivo em milímetros.
 */
export function importHatchPattern(data: DxfHatchData, unit: number): ImportedHatchPattern | null {
  const library = HATCH_PATTERNS.find((pattern) => pattern.name.toUpperCase() === data.name.toUpperCase());

  if (data.lines.length === 0) {
    // Só o nome: usa a biblioteca com a escala e o ângulo do cabeçalho.
    return library === undefined ? null : { name: library.name, scale: data.scale * unit, angle: data.angle };
  }

  if (library !== undefined && library.families.length === data.lines.length) {
    const first = library.families[0]!;
    const line = data.lines[0]!;
    const derivedScale = first.offset.y !== 0 ? Math.abs((lineFrameOffset(line).y * unit) / first.offset.y) : Number.NaN;
    const derivedAngle = line.angle - first.angle;
    const scales = [data.scale * unit, derivedScale].filter((value) => Number.isFinite(value) && value > 0);
    const angles = [data.angle, derivedAngle];

    for (const scale of scales) {
      for (const angle of angles) {
        if (linesMatch(library.families, data.lines, scale, angle, unit)) {
          return { name: library.name, scale, angle: normalizeDegrees(angle + 180, 360) - 180 };
        }
      }
    }
  }

  return {
    name: data.name === "" ? "CUSTOM" : data.name,
    scale: 1,
    angle: 0,
    families: data.lines.map((line) => ({
      angle: line.angle,
      origin: { x: line.base.x * unit, y: line.base.y * unit },
      offset: { x: lineFrameOffset(line).x * unit, y: lineFrameOffset(line).y * unit },
      dashes: line.dashes.map((dash) => dash * unit)
    }))
  };
}
