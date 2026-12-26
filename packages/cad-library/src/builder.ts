import type { BlockDefinition, CadEntity } from "@cad-web/cad-core";
import { arcAnglesFromVisual, type Point2D } from "@cad-web/cad-geometry";

/**
 * Montador de símbolos. O desenhista escreve em coordenadas naturais (Y para CIMA, ângulos anti-horários, como no
 * AutoCAD) e o montador converte para o documento (Y para baixo). Todas as entidades ficam na camada "0", que
 * herda a camada da inserção; a cor fica vazia (também herdada), salvo quando pedida.
 */

type Style = Readonly<{ color?: string; thickness?: number; lineType?: "dashed" | "dotted" }>;

type TextOptions = Style & Readonly<{ align?: "left" | "center" | "right"; vertical?: "baseline" | "bottom" | "middle" | "top"; rotation?: number }>;

export type AttributeOptions = TextOptions & Readonly<{ invisible?: boolean; constant?: boolean; preset?: boolean; verify?: boolean }>;

const LAYER_ID = "layer_0";

function flip(x: number, y: number): Point2D {
  return { x, y: y === 0 ? 0 : -y };
}

export class SymbolBuilder {
  private readonly entities: CadEntity[] = [];
  private counter = 0;

  constructor(private readonly name: string, private readonly basePoint: Point2D = { x: 0, y: 0 }) {}

  private nextId(prefix: string): string {
    this.counter += 1;
    return `${this.name}:${prefix}${this.counter}`;
  }

  private style(options: Style | undefined): Record<string, unknown> {
    return {
      ...(options?.color !== undefined ? { color: options.color } : {}),
      ...(options?.thickness !== undefined && options.thickness !== 1 ? { lineThickness: options.thickness } : {}),
      ...(options?.lineType !== undefined ? { lineType: options.lineType } : {})
    };
  }

  line(x1: number, y1: number, x2: number, y2: number, options?: Style): this {
    this.entities.push({ id: this.nextId("l"), layerId: LAYER_ID, type: "line", start: flip(x1, y1), end: flip(x2, y2), ...this.style(options) } as CadEntity);
    return this;
  }

  // Sequência de segmentos soltos (várias linhas de uma vez).
  lines(points: ReadonlyArray<readonly [number, number]>, options?: Style): this {
    for (let index = 0; index + 1 < points.length; index += 1) {
      const [x1, y1] = points[index]!;
      const [x2, y2] = points[index + 1]!;
      this.line(x1, y1, x2, y2, options);
    }

    return this;
  }

  circle(cx: number, cy: number, radius: number, options?: Style): this {
    this.entities.push({ id: this.nextId("c"), layerId: LAYER_ID, type: "circle", center: flip(cx, cy), radius, ...this.style(options) } as CadEntity);
    return this;
  }

  // Elipse com semi-eixos rx (horizontal) e ry (vertical); o eixo maior fica sempre em radiusX, como o kernel exige.
  ellipse(cx: number, cy: number, rx: number, ry: number, options?: Style): this {
    const tall = ry > rx;
    this.entities.push({
      id: this.nextId("e"),
      layerId: LAYER_ID,
      type: "ellipse",
      center: flip(cx, cy),
      radiusX: tall ? ry : rx,
      radiusY: tall ? rx : ry,
      rotation: tall ? Math.PI / 2 : 0,
      ...this.style(options)
    } as CadEntity);
    return this;
  }

  // Arco no sentido anti-horário visual, de startDegrees a endDegrees.
  arc(cx: number, cy: number, radius: number, startDegrees: number, endDegrees: number, options?: Style): this {
    const angles = arcAnglesFromVisual(false, startDegrees, endDegrees);
    this.entities.push({
      id: this.nextId("a"),
      layerId: LAYER_ID,
      type: "arc",
      center: flip(cx, cy),
      radius,
      startAngle: angles.startAngle,
      endAngle: angles.endAngle,
      clockwise: false,
      ...this.style(options)
    } as CadEntity);
    return this;
  }

  polyline(points: ReadonlyArray<readonly [number, number]>, closed = false, options?: Style & Readonly<{ filled?: boolean }>): this {
    this.entities.push({
      id: this.nextId("p"),
      layerId: LAYER_ID,
      type: "polyline",
      points: points.map(([x, y]) => flip(x, y)),
      closed,
      ...(options?.filled === true ? { filled: true } : {}),
      ...this.style(options)
    } as CadEntity);
    return this;
  }

  // Retângulo alinhado aos eixos com o canto inferior esquerdo em (x, y).
  rect(x: number, y: number, width: number, height: number, options?: Style): this {
    return this.polyline([[x, y], [x + width, y], [x + width, y + height], [x, y + height]], true, options);
  }

  // Disco sólido (preenchimento da cor do desenho).
  disc(cx: number, cy: number, radius: number, options?: Style): this {
    const center = flip(cx, cy);
    this.entities.push({
      id: this.nextId("h"),
      layerId: LAYER_ID,
      type: "hatch",
      loops: [{ points: [{ x: center.x - radius, y: center.y }, { x: center.x + radius, y: center.y }], bulges: [1, 1] }],
      fill: "solid",
      ...this.style(options)
    } as CadEntity);
    return this;
  }

  // Polígono sólido.
  solid(points: ReadonlyArray<readonly [number, number]>, options?: Style): this {
    this.entities.push({
      id: this.nextId("h"),
      layerId: LAYER_ID,
      type: "hatch",
      loops: [{ points: points.map(([x, y]) => flip(x, y)) }],
      fill: "solid",
      ...this.style(options)
    } as CadEntity);
    return this;
  }

  text(content: string, x: number, y: number, height: number, options?: TextOptions): this {
    this.entities.push({ ...this.textEntity("t", content, x, y, height, options) } as CadEntity);
    return this;
  }

  // Atributo (ATTDEF): `tag` identifica o valor; o texto da definição mostra o identificador.
  attribute(tag: string, prompt: string, defaultValue: string, x: number, y: number, height: number, options?: AttributeOptions): this {
    this.entities.push({
      ...this.textEntity("att", tag, x, y, height, options),
      attribute: {
        tag,
        prompt,
        defaultValue,
        ...(options?.invisible === true ? { invisible: true } : {}),
        ...(options?.constant === true ? { constant: true } : {}),
        ...(options?.preset === true ? { preset: true } : {}),
        ...(options?.verify === true ? { verify: true } : {})
      }
    } as CadEntity);
    return this;
  }

  private textEntity(prefix: string, content: string, x: number, y: number, height: number, options: TextOptions | undefined) {
    const rotation = options?.rotation === undefined || options.rotation === 0 ? undefined : -(options.rotation * Math.PI) / 180;

    return {
      id: this.nextId(prefix),
      layerId: LAYER_ID,
      type: "text",
      position: flip(x, y),
      content,
      height,
      ...(rotation !== undefined ? { rotation } : {}),
      ...(options?.align !== undefined && options.align !== "left" ? { horizontalAlign: options.align } : {}),
      ...(options?.vertical !== undefined && options.vertical !== "baseline" ? { verticalAlign: options.vertical } : {}),
      ...this.style(options)
    };
  }

  // Insere outro bloco (aninhado) da biblioteca, com escala e rotação opcionais.
  reference(blockName: string, x: number, y: number, options?: Readonly<{ rotation?: number; scale?: number }>): this {
    const rotation = options?.rotation === undefined || options.rotation === 0 ? undefined : -(options.rotation * Math.PI) / 180;
    this.entities.push({
      id: this.nextId("b"),
      layerId: LAYER_ID,
      type: "block",
      blockName,
      position: flip(x, y),
      ...(rotation !== undefined ? { rotation } : {}),
      ...(options?.scale !== undefined && options.scale !== 1 ? { scaleX: options.scale, scaleY: options.scale } : {})
    } as CadEntity);
    return this;
  }

  build(): BlockDefinition {
    return { name: this.name, basePoint: flip(this.basePoint.x, this.basePoint.y), entities: this.entities };
  }
}

export function symbol(name: string, basePoint?: Point2D): SymbolBuilder {
  return new SymbolBuilder(name, basePoint);
}
