import type { Point2D } from "@cad-web/cad-geometry";
import type { ImageEntity } from "@cad-web/cad-core";

// Leitura das entidades IMAGE e dos objetos IMAGEDEF do DXF. O DXF não guarda os pixels: só o caminho do arquivo de
// imagem (IMAGEDEF) e o quadro de cada inserção (IMAGE). Aqui fica a parte pura (sem o conversor): ler os grupos e
// converter o quadro do DXF (Y para cima, canto inferior esquerdo) para o da entidade (Y para baixo, canto superior
// esquerdo), com o recorte em pixels contados da esquerda e de cima.

/** Objeto IMAGEDEF: o arquivo de imagem. */
export type RawImageDefinition = Readonly<{
  handle: string;
  path: string;
  // Tamanho do arquivo em pixels (grupos 10 e 20), quando declarado.
  width: number | null;
  height: number | null;
}>;

/** Entidade IMAGE com os grupos já lidos (ainda em unidades e eixos do DXF). */
export type RawImage = Readonly<{
  definitionHandle: string;
  // Canto inferior esquerdo (grupo 10), vetor de um pixel ao longo da largura (11) e ao longo da altura (12).
  insertion: Point2D;
  u: Point2D;
  v: Point2D;
  // Quadro em pixels (13 e 23).
  width: number;
  height: number;
  flags: number;
  // Grupo 280: recorte ligado.
  clipState: number | null;
  // 1 = retangular (dois cantos opostos), 2 = poligonal.
  clipType: number;
  clipVertices: ReadonlyArray<Point2D>;
  brightness: number;
  contrast: number;
  fade: number;
}>;

const first = (codes: ArrayLike<number>, values: ReadonlyArray<string>, code: number): string | undefined => {
  for (let index = 0; index < codes.length; index += 1) {
    if (codes[index] === code) return values[index];
  }

  return undefined;
};

const numberOf = (text: string | undefined, fallback: number): number => {
  if (text === undefined) return fallback;
  const value = Number(text.trim());
  return Number.isFinite(value) ? value : fallback;
};

/** Normaliza o handle (maiúsculas, sem espaços) para comparar IMAGE × IMAGEDEF. */
export function normalizeHandle(value: string | undefined): string {
  return (value ?? "").trim().toUpperCase();
}

export function readImageDefinition(codes: ArrayLike<number>, values: ReadonlyArray<string>): RawImageDefinition | null {
  const path = first(codes, values, 1)?.trim() ?? "";
  const handle = normalizeHandle(first(codes, values, 5));

  if (path === "" || handle === "") {
    return null;
  }

  const width = numberOf(first(codes, values, 10), 0);
  const height = numberOf(first(codes, values, 20), 0);

  return { handle, path, width: width >= 1 ? Math.round(width) : null, height: height >= 1 ? Math.round(height) : null };
}

export function readImage(codes: ArrayLike<number>, values: ReadonlyArray<string>): RawImage | null {
  const width = numberOf(first(codes, values, 13), 0);
  const height = numberOf(first(codes, values, 23), 0);
  const clipVertices: Point2D[] = [];

  // Os vértices do recorte vêm em pares 14/24, na ordem do arquivo.
  for (let index = 0; index < codes.length; index += 1) {
    if (codes[index] === 14) {
      const next = codes[index + 1] === 24 ? numberOf(values[index + 1], 0) : 0;
      clipVertices.push({ x: numberOf(values[index], 0), y: next });
    }
  }

  const insertion = { x: numberOf(first(codes, values, 10), 0), y: numberOf(first(codes, values, 20), 0) };
  const u = { x: numberOf(first(codes, values, 11), 0), y: numberOf(first(codes, values, 21), 0) };
  const v = { x: numberOf(first(codes, values, 12), 0), y: numberOf(first(codes, values, 22), 0) };

  if (!(width >= 1) || !(height >= 1)) {
    return null;
  }

  const clipText = first(codes, values, 280);

  return {
    definitionHandle: normalizeHandle(first(codes, values, 340)),
    insertion,
    u,
    v,
    width,
    height,
    flags: numberOf(first(codes, values, 70), 3),
    clipState: clipText === undefined ? null : numberOf(clipText, 0),
    clipType: numberOf(first(codes, values, 71), 1),
    clipVertices,
    brightness: numberOf(first(codes, values, 281), 50),
    contrast: numberOf(first(codes, values, 282), 50),
    fade: numberOf(first(codes, values, 283), 0)
  };
}

const EPS = 1e-9;

/**
 * Recorte do DXF → polígono em pixels (da esquerda e de cima). No DXF o ponto (0, 0) do recorte é o centro do primeiro
 * pixel (o quadro inteiro vai de −0,5 a tamanho − 0,5) e as coordenadas contam de cima para baixo. Retorna null
 * quando o recorte está desligado, é inválido ou cobre o quadro inteiro.
 */
export function clipFromDxf(raw: RawImage): ReadonlyArray<Point2D> | null {
  const active = raw.clipState !== null ? raw.clipState === 1 : (raw.flags & 4) !== 0;

  if (!active || raw.clipVertices.length < 2) {
    return null;
  }

  const pixels = raw.clipVertices.map((point) => ({ x: point.x + 0.5, y: point.y + 0.5 }));
  let polygon: Point2D[];

  if (raw.clipType === 1 || pixels.length === 2) {
    const [a, b] = [pixels[0]!, pixels[1]!];
    const minX = Math.min(a.x, b.x);
    const maxX = Math.max(a.x, b.x);
    const minY = Math.min(a.y, b.y);
    const maxY = Math.max(a.y, b.y);

    polygon = [{ x: minX, y: minY }, { x: maxX, y: minY }, { x: maxX, y: maxY }, { x: minX, y: maxY }];
  } else {
    polygon = [...pixels];
    const head = polygon[0]!;
    const tail = polygon[polygon.length - 1]!;

    // O AutoCAD fecha o polígono repetindo o primeiro vértice.
    if (polygon.length > 3 && Math.abs(head.x - tail.x) < EPS && Math.abs(head.y - tail.y) < EPS) {
      polygon.pop();
    }
  }

  if (polygon.length < 3 || Math.abs(polygonArea(polygon)) < EPS) {
    return null;
  }

  // Cobrir o quadro inteiro é o mesmo que não ter recorte.
  if (polygon.length === 4) {
    const xs = polygon.map((point) => point.x);
    const ys = polygon.map((point) => point.y);

    if (Math.min(...xs) <= EPS && Math.min(...ys) <= EPS && Math.max(...xs) >= raw.width - EPS && Math.max(...ys) >= raw.height - EPS && Math.abs(Math.abs(polygonArea(polygon)) - raw.width * raw.height) < 1e-6 * raw.width * raw.height) {
      return null;
    }
  }

  return polygon;
}

function polygonArea(points: ReadonlyArray<Point2D>): number {
  let sum = 0;

  for (let index = 0; index < points.length; index += 1) {
    const a = points[index]!;
    const b = points[(index + 1) % points.length]!;
    sum += a.x * b.y - b.x * a.y;
  }

  return sum / 2;
}

/**
 * IMAGE → entidade. `toPoint` leva um ponto do DXF ao desenho (unidade e Y para baixo); `toVector` faz o mesmo com um
 * vetor (sem deslocamento). No DXF o pixel (px da esquerda, py de cima) fica em P + px·U + (H − py)·V; no desenho,
 * em origem + px·u + py·v, então a origem é o canto superior esquerdo P + H·V e v = −V.
 */
export function imageFromDxf(
  raw: RawImage,
  base: Pick<ImageEntity, "id" | "layerId" | "color" | "lineThickness" | "lineType">,
  imageId: string,
  toPoint: (x: number, y: number) => Point2D,
  toVector: (x: number, y: number) => Point2D
): ImageEntity | null {
  const topLeft = toPoint(raw.insertion.x + raw.height * raw.v.x, raw.insertion.y + raw.height * raw.v.y);
  const u = toVector(raw.u.x, raw.u.y);
  const v = toVector(-raw.v.x, -raw.v.y);

  if (Math.abs(u.x * v.y - u.y * v.x) < 1e-18) {
    return null;
  }

  const clip = clipFromDxf(raw);
  const level = (value: number, fallback: number): number | null => {
    const clamped = Math.min(100, Math.max(0, Math.round(value)));
    return clamped === fallback ? null : clamped;
  };
  const brightness = level(raw.brightness, 50);
  const contrast = level(raw.contrast, 50);
  const fade = level(raw.fade, 0);

  return {
    ...base,
    type: "image",
    imageId,
    origin: topLeft,
    u,
    v,
    width: Math.round(raw.width),
    height: Math.round(raw.height),
    ...(clip !== null ? { clip } : {}),
    ...(brightness !== null ? { brightness } : {}),
    ...(contrast !== null ? { contrast } : {}),
    ...(fade !== null ? { fade } : {})
  };
}
