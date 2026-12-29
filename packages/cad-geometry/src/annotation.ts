/**
 * Anotações de nível e inclinação: cota de elevação, declividade e tabela de coordenadas.
 * Tudo aqui é cálculo e desenho puros: valores, textos e formas (linhas, polígonos, círculos e textos) em
 * coordenadas do mundo (Y para baixo). Quem decide cor, camada e exportação é o cad-core.
 */

import { TEXT_CHAR_WIDTH_RATIO, type TextHorizontalAlign, type TextVerticalAlign } from "./text";
import type { Point2D } from "./types";

export type AnnotationShape =
  | Readonly<{ kind: "line"; start: Point2D; end: Point2D }>
  // `color` e `fill` (hexadecimal) só existem quando a forma não usa a cor da entidade (célula de tabela com fundo, por exemplo).
  | Readonly<{ kind: "polygon"; points: ReadonlyArray<Point2D>; filled: boolean; color?: string }>
  // Linha aberta com vários vértices (linha de chamada com quebras, curva suavizada).
  | Readonly<{ kind: "path"; points: ReadonlyArray<Point2D> }>
  | Readonly<{ kind: "circle"; center: Point2D; radius: number }>
  | Readonly<{
      kind: "text";
      position: Point2D;
      content: string;
      height: number;
      rotation: number;
      horizontalAlign: TextHorizontalAlign;
      verticalAlign: TextVerticalAlign;
      color?: string;
      bold?: boolean;
      // Distância entre as linhas em múltiplos da altura; ausente = a padrão do texto.
      lineSpacing?: number;
    }>;

const EPSILON = 1e-9;

// ------------------------------------------------------------------------------------------------
// Formatação
// ------------------------------------------------------------------------------------------------

/** Número com vírgula decimal; um valor que arredonda para zero não leva sinal de menos. */
export function formatDecimal(value: number, decimals: number): string {
  const places = Math.min(8, Math.max(0, Math.trunc(decimals)));
  const text = value.toFixed(places);

  return (Number(text) === 0 ? text.replace("-", "") : text).replace(".", ",");
}

/** Cota de nível como nos desenhos (NBR 6492): +12,35, -1,20 e ±0,00. */
export function formatLevel(value: number, decimals: number): string {
  const text = formatDecimal(value, decimals);

  if (Number(text.replace(",", ".")) === 0) {
    return `±${text}`;
  }

  return value > 0 ? `+${text}` : text;
}

/** "percent": 2,00%; "ratio": talude V:H, como 1:1,50; "degrees": ângulo com a horizontal. */
export type SlopeFormat = "percent" | "ratio" | "degrees";

/** Declividade (desnível ÷ distância horizontal) como texto. Com `signed`, sobe é "+" e desce é "-". */
export function formatSlope(rise: number, format: SlopeFormat, decimals: number, signed = false): string {
  const magnitude = Math.abs(rise);
  const value = format === "percent" ? magnitude * 100 : format === "degrees" ? (Math.atan(magnitude) * 180) / Math.PI : magnitude;
  const flat = Number(value.toFixed(format === "ratio" ? 8 : decimals)) === 0;
  const sign = !signed || flat ? "" : rise > 0 ? "+" : "-";

  if (format === "degrees") {
    return `${sign}${formatDecimal(value, decimals)}°`;
  }

  if (format === "ratio") {
    // Trecho plano não tem relação V:H.
    return flat ? "0%" : `${sign}1:${formatDecimal(1 / magnitude, decimals)}`;
  }

  return `${sign}${formatDecimal(value, decimals)}%`;
}

/** Azimute em graus (0 a 360, do Norte no sentido horário) entre duas coordenadas E/N; null quando coincidem. */
export function azimuthDegrees(from: Readonly<{ easting: number; northing: number }>, to: Readonly<{ easting: number; northing: number }>): number | null {
  const east = to.easting - from.easting;
  const north = to.northing - from.northing;

  if (Math.hypot(east, north) < EPSILON) {
    return null;
  }

  const degrees = (Math.atan2(east, north) * 180) / Math.PI;

  return degrees < 0 ? degrees + 360 : degrees;
}

/** Graus decimais → 123°45'06". */
export function formatDegreesMinutesSeconds(degrees: number): string {
  const total = ((Math.round(degrees * 3600) % 1_296_000) + 1_296_000) % 1_296_000;
  const d = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;

  return `${d}°${String(m).padStart(2, "0")}'${String(s).padStart(2, "0")}"`;
}

// ------------------------------------------------------------------------------------------------
// Valores
// ------------------------------------------------------------------------------------------------

/** Referência vertical de um corte ou elevação: a cota de uma altura Y do desenho. */
export type LevelReference = Readonly<{
  y: number;
  // Cota (m) na altura y.
  elevation: number;
  // Metros de cota por unidade do desenho na vertical (já descontado o exagero vertical).
  metersPerUnit: number;
}>;

/** Cota de um ponto pela referência: acima dela (Y menor) a cota cresce. */
export function elevationFromReference(reference: LevelReference, point: Point2D): number {
  return reference.elevation + (reference.y - point.y) * reference.metersPerUnit;
}

/** Declividade em planta: desnível (m) sobre a distância horizontal; null com os dois pontos no mesmo lugar. */
export function slopeInPlan(start: Point2D, end: Point2D, startElevation: number, endElevation: number, metersPerUnit: number): number | null {
  const run = Math.hypot(end.x - start.x, end.y - start.y) * metersPerUnit;

  return run > EPSILON ? (endElevation - startElevation) / run : null;
}

/** Declividade desenhada num perfil ou corte (vertical = Y, com exagero); null num trecho vertical. */
export function slopeInView(start: Point2D, end: Point2D, verticalExaggeration: number): number | null {
  const run = Math.abs(end.x - start.x);

  return run > EPSILON && verticalExaggeration > 0 ? (start.y - end.y) / verticalExaggeration / run : null;
}

// ------------------------------------------------------------------------------------------------
// Desenho
// ------------------------------------------------------------------------------------------------

// Largura folgada de um texto, para linhas de chamada e células (a estimativa fica aquém em algumas fontes).
const textWidth = (content: string, height: number): number => content.length * height * TEXT_CHAR_WIDTH_RATIO * 1.08;

const line = (start: Point2D, end: Point2D): AnnotationShape => ({ kind: "line", start, end });

const text = (
  position: Point2D,
  content: string,
  height: number,
  horizontalAlign: TextHorizontalAlign,
  verticalAlign: TextVerticalAlign,
  rotation = 0
): AnnotationShape => ({ kind: "text", position, content, height, rotation, horizontalAlign, verticalAlign });

/** Símbolo da cota: "plan" (alvo, em planta) ou "section" (triângulo, em corte e vista). */
export type LevelSymbol = "plan" | "section";

export type LevelMarkShapeInput = Readonly<{
  symbol: LevelSymbol;
  position: Point2D;
  // Onde o texto começa; o lado (esquerda ou direita do ponto) decide para onde ele corre.
  textPoint: Point2D;
  textHeight: number;
  value: string;
  label?: string;
}>;

/** Posição padrão do texto de uma cota recém-criada. */
export function defaultLevelTextPoint(symbol: LevelSymbol, position: Point2D, textHeight: number): Point2D {
  return symbol === "plan"
    ? { x: position.x + textHeight * 1.6, y: position.y - textHeight * 1.6 }
    : { x: position.x + textHeight * 0.7, y: position.y - textHeight * 0.8 };
}

export function levelMarkShapes(input: LevelMarkShapeInput): AnnotationShape[] {
  const { position: at, textPoint, textHeight: h, value, label } = input;
  const side = textPoint.x >= at.x ? 1 : -1;
  const align: TextHorizontalAlign = side > 0 ? "left" : "right";
  const width = Math.max(textWidth(value, h), label ? textWidth(label, h) : 0) + h * 0.4;
  const textX = textPoint.x + side * h * 0.2;

  if (input.symbol === "plan") {
    const r = h * 0.6;
    const shapes: AnnotationShape[] = [{ kind: "circle", center: at, radius: r }];
    // Dois quadrantes opostos preenchidos, como o alvo de nível em planta.
    for (const from of [-Math.PI / 2, Math.PI / 2]) {
      const arc = Array.from({ length: 7 }, (_, i) => {
        const angle = from + (i / 6) * (Math.PI / 2);
        return { x: at.x + Math.cos(angle) * r, y: at.y + Math.sin(angle) * r };
      });
      shapes.push({ kind: "polygon", points: [at, ...arc], filled: true });
    }
    shapes.push(line({ x: at.x - r * 1.5, y: at.y }, { x: at.x + r * 1.5, y: at.y }));
    shapes.push(line({ x: at.x, y: at.y - r * 1.5 }, { x: at.x, y: at.y + r * 1.5 }));

    const reach = Math.hypot(textPoint.x - at.x, textPoint.y - at.y);
    if (reach > r) {
      shapes.push(line({ x: at.x + ((textPoint.x - at.x) / reach) * r, y: at.y + ((textPoint.y - at.y) / reach) * r }, textPoint));
    }
    shapes.push(line(textPoint, { x: textPoint.x + side * width, y: textPoint.y }));
    shapes.push(text({ x: textX, y: textPoint.y - h * 0.25 }, value, h, align, "bottom"));
    if (label) shapes.push(text({ x: textX, y: textPoint.y + h * 0.25 }, label, h, align, "top"));

    return shapes;
  }

  const top = at.y - h * 0.8;
  const landing = Math.min(textPoint.y, top);
  const left = { x: at.x - h * 0.5, y: top };
  const right = { x: at.x + h * 0.5, y: top };
  const shapes: AnnotationShape[] = [
    { kind: "polygon", points: [at, left, right], filled: false },
    { kind: "polygon", points: [at, left, { x: at.x, y: top }], filled: true },
    // Linha do nível medido.
    line({ x: at.x - h, y: at.y }, { x: at.x + h, y: at.y })
  ];

  if (top - landing > EPSILON) shapes.push(line({ x: at.x, y: top }, { x: at.x, y: landing }));
  shapes.push(line({ x: top - landing > EPSILON ? at.x : at.x - side * h * 0.5, y: landing }, { x: textPoint.x + side * width, y: landing }));
  shapes.push(text({ x: textX, y: landing - h * 0.25 }, value, h, align, "bottom"));
  if (label) shapes.push(text({ x: textX, y: landing - h * 1.55 }, label, h, align, "bottom"));

  return shapes;
}

/** Ângulo de leitura de um texto ao longo de uma direção: nunca de cabeça para baixo. */
export function readableAngle(angle: number): number {
  const cos = Math.cos(angle);
  const upsideDown = cos < -EPSILON || (Math.abs(cos) <= EPSILON && Math.sin(angle) > 0);
  const result = upsideDown ? Math.atan2(-Math.sin(angle), -cos) : Math.atan2(Math.sin(angle), cos);

  return Math.abs(result) < 1e-12 ? 0 : result;
}

export type SlopeShapeInput = Readonly<{
  start: Point2D;
  end: Point2D;
  // Centro da seta; ausente = meio do trecho.
  labelPoint?: Point2D;
  textHeight: number;
  value: string;
  // A seta aponta do início para o fim (true) ou do fim para o início.
  towardsEnd: boolean;
  // Cotas escritas nos dois pontos medidos.
  startText?: string;
  endText?: string;
}>;

export function slopeMarkShapes(input: SlopeShapeInput): AnnotationShape[] {
  const { start, end, textHeight: h } = input;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy);
  const ux = length > EPSILON ? dx / length : 1;
  const uy = length > EPSILON ? dy / length : 0;
  const center = input.labelPoint ?? { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  const half = Math.max(textWidth(input.value, h) + h, h * 4) / 2;
  const direction = input.towardsEnd ? 1 : -1;
  const tip = { x: center.x + ux * half * direction, y: center.y + uy * half * direction };
  const tail = { x: center.x - ux * half * direction, y: center.y - uy * half * direction };
  const headLength = h * 0.9;
  const base = { x: tip.x - ux * headLength * direction, y: tip.y - uy * headLength * direction };
  const angle = readableAngle(Math.atan2(uy, ux));
  // "Acima" do texto no sentido de leitura (Y para baixo).
  const up = { x: Math.sin(angle), y: -Math.cos(angle) };
  const shapes: AnnotationShape[] = [
    line(tail, base),
    {
      kind: "polygon",
      points: [tip, { x: base.x - uy * h * 0.3, y: base.y + ux * h * 0.3 }, { x: base.x + uy * h * 0.3, y: base.y - ux * h * 0.3 }],
      filled: true
    },
    text({ x: center.x + up.x * h * 0.4, y: center.y + up.y * h * 0.4 }, input.value, h, "center", "bottom", angle)
  ];

  for (const [point, content] of [[start, input.startText], [end, input.endText]] as const) {
    if (content === undefined) continue;

    const arm = h * 0.3;
    shapes.push(line({ x: point.x - arm, y: point.y - arm }, { x: point.x + arm, y: point.y + arm }));
    shapes.push(line({ x: point.x - arm, y: point.y + arm }, { x: point.x + arm, y: point.y - arm }));
    shapes.push(text({ x: point.x, y: point.y + h * 0.5 }, content, h * 0.8, "center", "top"));
  }

  return shapes;
}

export type TableColumnShape = Readonly<{ header: string; align: TextHorizontalAlign }>;

export type TableShapeInput = Readonly<{
  // Canto superior esquerdo.
  position: Point2D;
  textHeight: number;
  title: string;
  columns: ReadonlyArray<TableColumnShape>;
  // Uma lista de células por linha, na ordem das colunas.
  rows: ReadonlyArray<ReadonlyArray<string>>;
  // Linhas por bloco: a tabela continua ao lado; 0 ou ausente = um bloco só.
  rowsPerBlock?: number;
  // Linhas corridas sob a tabela (área e perímetro).
  footer?: ReadonlyArray<string>;
}>;

export type TableShape = Readonly<{ shapes: AnnotationShape[]; width: number; height: number }>;

export function tableShapes(input: TableShapeInput): TableShape {
  const { position: at, textHeight: h, title, columns, rows } = input;
  const rowHeight = h * 1.8;
  const titleHeight = title === "" ? 0 : h * 2.4;
  const padding = h * 0.6;
  const footer = input.footer ?? [];
  const perBlock = input.rowsPerBlock !== undefined && input.rowsPerBlock > 0 ? Math.trunc(input.rowsPerBlock) : Math.max(rows.length, 1);
  const blocks = Math.max(1, Math.ceil(rows.length / perBlock));
  const widths = columns.map((column, index) =>
    rows.reduce((width, row) => Math.max(width, textWidth(row[index] ?? "", h)), textWidth(column.header, h)) + padding * 2
  );
  let blockWidth = widths.reduce((total, width) => total + width, 0);
  const blockGap = h;
  const minimum = Math.max(textWidth(title, h * 1.2), ...footer.map((item) => textWidth(item, h))) + padding * 2;
  let width = blocks * blockWidth + (blocks - 1) * blockGap;

  // O título (ou o rodapé) mais largo que as colunas alarga a última delas.
  if (width < minimum && widths.length > 0) {
    widths[widths.length - 1]! += (minimum - width) / blocks;
    blockWidth += (minimum - width) / blocks;
    width = minimum;
  }

  const shapes: AnnotationShape[] = [];
  const rect = (x: number, y: number, w: number, hh: number) =>
    shapes.push({ kind: "polygon", points: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + hh }, { x, y: y + hh }], filled: false });
  let top = at.y;

  if (titleHeight > 0) {
    rect(at.x, top, width, titleHeight);
    shapes.push(text({ x: at.x + width / 2, y: top + titleHeight / 2 }, title, h * 1.2, "center", "middle"));
    top += titleHeight;
  }

  let bodyBottom = top + rowHeight;

  for (let block = 0; block < blocks; block += 1) {
    const x = at.x + block * (blockWidth + blockGap);
    const slice = rows.slice(block * perBlock, (block + 1) * perBlock);
    const height = rowHeight * (slice.length + 1);
    bodyBottom = Math.max(bodyBottom, top + height);
    rect(x, top, blockWidth, height);

    for (let index = 1; index <= slice.length; index += 1) {
      shapes.push(line({ x, y: top + rowHeight * index }, { x: x + blockWidth, y: top + rowHeight * index }));
    }

    let cellX = x;

    columns.forEach((column, columnIndex) => {
      const cellWidth = widths[columnIndex]!;
      if (columnIndex > 0) shapes.push(line({ x: cellX, y: top }, { x: cellX, y: top + height }));
      shapes.push(text({ x: cellX + cellWidth / 2, y: top + rowHeight / 2 }, column.header, h, "center", "middle"));

      slice.forEach((row, rowIndex) => {
        const content = row[columnIndex] ?? "";
        if (content === "") return;

        const textX = column.align === "right" ? cellX + cellWidth - padding : column.align === "left" ? cellX + padding : cellX + cellWidth / 2;
        shapes.push(text({ x: textX, y: top + rowHeight * (rowIndex + 1.5) }, content, h, column.align, "middle"));
      });

      cellX += cellWidth;
    });
  }

  if (footer.length > 0) {
    const height = rowHeight * footer.length;
    rect(at.x, bodyBottom, width, height);
    footer.forEach((content, index) => shapes.push(text({ x: at.x + padding, y: bodyBottom + rowHeight * (index + 0.5) }, content, h, "left", "middle")));
    bodyBottom += height;
  }

  return { shapes, width, height: bodyBottom - at.y };
}
