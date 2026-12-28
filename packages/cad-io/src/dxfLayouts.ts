import { VIEWPORT_STANDARD_SCALES, viewportOutlineIsValid, type ViewportEntity } from "@cad-web/cad-core";
import type { Point2D } from "@cad-web/cad-geometry";

/**
 * Layouts (espaço papel) na importação de DXF: os objetos LAYOUT (nome, ordem, papel e margens), a conversão do
 * VIEWPORT para a janela de layout e a conversão das coordenadas do papel (Y para cima, origem no canto inferior
 * esquerdo da área de plotagem) para o papel do documento (mm, Y para baixo, origem no canto superior esquerdo da folha).
 */

// O mínimo que estas funções pedem de um registro do arquivo (o DxfRecord do importador cumpre).
export type DxfRecordLike = Readonly<{
  type: string;
  codes: ReadonlyArray<number>;
  values: ReadonlyArray<string>;
  str(code: number): string | undefined;
  num(code: number, fallback: number): number;
  all(code: number): number[];
}>;

export type PaperLayoutInfo = Readonly<{
  handle: string;
  name: string;
  // Ordem da aba (grupo 71).
  tab: number;
  // Handle do registro de bloco (`*Paper_Space[N]`) do layout.
  record: string;
  // Tamanho do papel na orientação em que aparece, em mm.
  widthMm: number;
  heightMm: number;
  // mm por unidade do papel no arquivo (polegada = 25,4; milímetro = 1).
  unitMm: number;
  // Distância (mm) do canto inferior esquerdo da folha à origem do espaço papel (margem não imprimível).
  offsetX: number;
  offsetBottom: number;
}>;

const A3_LANDSCAPE = { widthMm: 420, heightMm: 297 } as const;

/** Valores (texto) de todos os grupos com o código dado, na ordem do arquivo. */
export function recordStrings(record: DxfRecordLike, code: number): string[] {
  const result: string[] = [];

  for (let index = 0; index < record.codes.length; index += 1) {
    if (record.codes[index] === code) {
      result.push(record.values[index]!.trim());
    }
  }

  return result;
}

// O nome do layout é o grupo 1 depois do marcador AcDbLayout (antes dele, o grupo 1 é o nome da página de plotagem).
function layoutName(record: DxfRecordLike): string {
  let marked = false;

  for (let index = 0; index < record.codes.length; index += 1) {
    if (record.codes[index] === 100 && record.values[index]!.trim() === "AcDbLayout") {
      marked = true;
    } else if (marked && record.codes[index] === 1) {
      return record.values[index]!.trim();
    }
  }

  return "";
}

/**
 * Layouts de papel do arquivo (os objetos LAYOUT que não são o modelo), na ordem das abas. A margem não imprimível gira
 * junto com a rotação da plotagem (grupo 73), e o papel aparece na orientação já girada.
 */
export function readPaperLayouts(objects: ReadonlyArray<DxfRecordLike>): PaperLayoutInfo[] {
  const layouts: PaperLayoutInfo[] = [];

  for (const record of objects) {
    // O bit 1024 dos sinalizadores de plotagem marca o layout do espaço modelo.
    if (record.type !== "LAYOUT" || (record.num(70, 0) & 1024) !== 0) {
      continue;
    }

    const handles = recordStrings(record, 330);
    const name = layoutName(record);

    // O último 330 é o registro de bloco do layout; o primeiro é o dicionário dono do objeto.
    if (handles.length < 2 || name === "") {
      continue;
    }

    const units = record.num(72, 1);
    const unitMm = units === 0 ? 25.4 : 1;
    const rotation = ((Math.round(record.num(73, 0)) % 4) + 4) % 4;
    const width = record.num(44, 0);
    const height = record.num(45, 0);
    const margins = { left: record.num(40, 0), bottom: record.num(41, 0), right: record.num(42, 0), top: record.num(43, 0) };
    // Margens (esquerda, baixo) vistas na orientação girada: o retângulo da plotagem gira anti-horário.
    const shown =
      rotation === 0 ? { left: margins.left, bottom: margins.bottom }
        : rotation === 1 ? { left: margins.top, bottom: margins.left }
          : rotation === 2 ? { left: margins.right, bottom: margins.top }
            : { left: margins.bottom, bottom: margins.right };
    const swap = rotation % 2 === 1;
    const widthMm = (swap ? height : width) * unitMm;
    const heightMm = (swap ? width : height) * unitMm;
    const valid = widthMm > 0 && heightMm > 0 && Number.isFinite(widthMm) && Number.isFinite(heightMm);

    layouts.push({
      handle: recordStrings(record, 5)[0] ?? "",
      name,
      tab: record.num(71, layouts.length + 1),
      record: handles[handles.length - 1]!.toUpperCase(),
      widthMm: valid ? widthMm : A3_LANDSCAPE.widthMm,
      heightMm: valid ? heightMm : A3_LANDSCAPE.heightMm,
      unitMm,
      offsetX: valid ? shown.left * unitMm : 0,
      offsetBottom: valid ? shown.bottom * unitMm : 0
    });
  }

  return layouts.sort((a, b) => a.tab - b.tab);
}

/** Ponto do espaço papel do arquivo para o papel do documento (mm, Y para baixo). */
export function paperPoint(paper: PaperLayoutInfo, x: number, y: number): Point2D {
  return { x: x * paper.unitMm + paper.offsetX, y: paper.heightMm - (y * paper.unitMm + paper.offsetBottom) };
}

export type ViewportInput = Readonly<{
  id: string;
  layerId: string;
  // false para janela na camada "Defpoints" (que o AutoCAD não plota): a moldura fica oculta.
  showFrame: boolean;
  frozenLayerIds: ReadonlyArray<string>;
  paper: PaperLayoutInfo;
  // mm por unidade do arquivo no espaço modelo.
  modelScale: number;
  // Contorno do recorte (entidade do grupo 340), em unidades do papel do arquivo.
  clip: ReadonlyArray<Point2D> | null;
}>;

export type ViewportResult =
  | Readonly<{ kind: "viewport"; viewport: ViewportEntity; clipRejected: boolean }>
  | Readonly<{ kind: "main" }>
  | Readonly<{ kind: "skip"; reason: string }>;

const TWO_PI = Math.PI * 2;

/**
 * VIEWPORT do papel → janela de layout. A janela principal (id 1, a área do papel mostrada na aba) não vira janela.
 * O giro da vista é positivo anti-horário no DXF (Y para cima) e vira o giro do documento (Y para baixo) com o sinal
 * trocado; o centro da vista é o alvo mais o centro (no sistema de exibição, desfeito o giro). Só vista de planta.
 */
export function viewportFromDxf(record: DxfRecordLike, input: ViewportInput): ViewportResult {
  if (Math.round(record.num(69, 2)) === 1) {
    return { kind: "main" };
  }

  const flags = Math.round(record.num(90, 0));

  if (record.num(68, 1) === 0 || (flags & 131072) !== 0) {
    return { kind: "skip", reason: "janelas de layout desligadas" };
  }

  if (Math.hypot(record.num(16, 0), record.num(26, 0)) > 1e-6 || record.num(36, 1) < 0) {
    return { kind: "skip", reason: "janelas de layout com vista que não é de planta" };
  }

  const { paper, modelScale } = input;
  const widthMm = record.num(40, 0) * paper.unitMm;
  const heightMm = record.num(41, 0) * paper.unitMm;
  const viewHeight = record.num(45, 0);

  if (!(widthMm > 0) || !(heightMm > 0) || !(viewHeight > 0) || !Number.isFinite(widthMm + heightMm + viewHeight)) {
    return { kind: "skip", reason: "janelas de layout com tamanho inválido" };
  }

  const twistRadians = (record.num(51, 0) * Math.PI) / 180;
  const undo = -twistRadians;
  const viewCenter = { x: record.num(12, 0), y: record.num(22, 0) };
  const modelFile = {
    x: record.num(17, 0) + viewCenter.x * Math.cos(undo) - viewCenter.y * Math.sin(undo),
    y: record.num(27, 0) + viewCenter.x * Math.sin(undo) + viewCenter.y * Math.cos(undo)
  };
  const paperCenter = paperPoint(paper, record.num(10, 0), record.num(20, 0));
  const exactScale = heightMm / (viewHeight * modelScale);
  const standard = VIEWPORT_STANDARD_SCALES.find((item) => Math.abs(item.ratio - exactScale) <= item.ratio * 1e-6);
  const scale = standard?.ratio ?? exactScale;
  const twist = ((((-twistRadians) % TWO_PI) + TWO_PI) % TWO_PI);
  const twisted = twist > 1e-9 && TWO_PI - twist > 1e-9;
  const outline = input.clip !== null && input.clip.length >= 3 ? input.clip.map((point) => paperPoint(paper, point.x, point.y)) : null;
  const clipRejected = outline !== null && !viewportOutlineIsValid(outline);
  const clip = outline !== null && !clipRejected ? outline : null;
  let x = paperCenter.x - widthMm / 2;
  let y = paperCenter.y - heightMm / 2;
  let width = widthMm;
  let height = heightMm;
  let anchor: Point2D | null = null;

  if (clip !== null) {
    const xs = clip.map((point) => point.x);
    const ys = clip.map((point) => point.y);
    x = Math.min(...xs);
    y = Math.min(...ys);
    width = Math.max(...xs) - x;
    height = Math.max(...ys) - y;
    // O centro do arquivo manda sobre o do contorno: o modelo aparece onde o AutoCAD o mostra.
    anchor = Math.hypot(paperCenter.x - (x + width / 2), paperCenter.y - (y + height / 2)) > 1e-6 ? paperCenter : null;
  }

  const modelCenter = { x: modelFile.x * modelScale, y: modelFile.y === 0 ? 0 : -modelFile.y * modelScale };

  return {
    kind: "viewport",
    clipRejected,
    viewport: {
      id: input.id,
      type: "viewport",
      layerId: input.layerId,
      x,
      y,
      width,
      height,
      center: modelCenter,
      scale,
      ...((flags & 16384) !== 0 ? { locked: true } : {}),
      ...(input.frozenLayerIds.length > 0 ? { frozenLayerIds: input.frozenLayerIds } : {}),
      ...(!input.showFrame ? { showFrame: false } : {}),
      ...(clip !== null ? { clip } : {}),
      ...(twisted ? { twist } : {}),
      ...(anchor !== null ? { anchor } : {})
    }
  };
}

/** Polígono do contorno de recorte: polilinha (vértices), polilinha 2D antiga ou círculo (64 lados). */
export function clipBoundaryPoints(record: DxfRecordLike, children: ReadonlyArray<DxfRecordLike>): Point2D[] | null {
  if (record.type === "LWPOLYLINE") {
    const xs = record.all(10);
    const ys = record.all(20);
    return xs.length >= 3 && xs.length === ys.length ? xs.map((value, index) => ({ x: value, y: ys[index]! })) : null;
  }

  if (record.type === "POLYLINE") {
    const points = children.filter((child) => child.type === "VERTEX").map((child) => ({ x: child.num(10, 0), y: child.num(20, 0) }));
    return points.length >= 3 ? points : null;
  }

  if (record.type === "CIRCLE") {
    const radius = record.num(40, 0);
    const center = { x: record.num(10, 0), y: record.num(20, 0) };
    return radius > 0 ? Array.from({ length: 64 }, (_, index) => ({ x: center.x + radius * Math.cos((index / 64) * TWO_PI), y: center.y + radius * Math.sin((index / 64) * TWO_PI) })) : null;
  }

  return null;
}
