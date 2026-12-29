import { describe, expect, it } from "vitest";
import {
  hasDogleg,
  multiLeaderAttachPoint,
  multiLeaderConnection,
  multiLeaderLeaderShapes,
  multiLeaderReattachOffsets,
  multiLeaderRootSide,
  multiLeaderShapes,
  multiLeaderTextBox,
  smoothLeaderPath,
  type MultiLeaderRootShape,
  type MultiLeaderTextShape
} from "./multileader";

const text: MultiLeaderTextShape = {
  content: "FURO Ø10",
  position: { x: 100, y: 50 },
  height: 5,
  align: "left",
  gap: 2,
  leftAttachment: 1,
  rightAttachment: 1
};

// Apoio de 8 unidades para a direita, terminando exatamente na ligação esquerda do texto.
const root = (): MultiLeaderRootShape => {
  const attach = multiLeaderAttachPoint(text, "left");

  return { joint: { x: attach.x - 8, y: attach.y }, dogleg: { x: 8, y: 0 }, lines: [[{ x: 60, y: 90 }]] };
};

describe("multiLeaderTextBox", () => {
  it("o texto desce a partir do ponto de inserção", () => {
    const box = multiLeaderTextBox(text);

    expect(box.minX).toBeCloseTo(0, 9);
    expect(box.maxX).toBeGreaterThan(20);
    expect(box.maxY).toBeCloseTo(0, 9);
    expect(box.minY).toBeCloseTo(-5, 9);
  });

  it("várias linhas aumentam a altura da caixa", () => {
    const one = multiLeaderTextBox(text);
    const three = multiLeaderTextBox({ ...text, content: "A\nB\nC" });

    expect(three.height).toBeGreaterThan(one.height + 2 * 5);
  });

  it("o alinhamento à direita leva a caixa para a esquerda do ponto de inserção", () => {
    const box = multiLeaderTextBox({ ...text, align: "right" });

    expect(box.maxX).toBeCloseTo(0, 9);
    expect(box.minX).toBeLessThan(-20);
  });
});

describe("multiLeaderAttachPoint", () => {
  it("o lado esquerdo fica antes do texto, com a folga, na metade da primeira linha", () => {
    const point = multiLeaderAttachPoint(text, "left");

    expect(point.x).toBeCloseTo(98, 9);
    // O texto desce a partir do ponto de inserção (Y cresce para baixo no mundo).
    expect(point.y).toBeCloseTo(50 + 2.5, 9);
  });

  it("o lado direito fica depois do texto", () => {
    const box = multiLeaderTextBox(text);
    const point = multiLeaderAttachPoint(text, "right");

    expect(point.x).toBeCloseTo(100 + box.maxX + 2, 9);
  });

  it("cada tipo de ligação encosta numa altura diferente", () => {
    const multi = { ...text, content: "A\nB\nC" };
    const ys = [0, 1, 2, 3, 4, 7].map((attachment) => multiLeaderAttachPoint({ ...multi, leftAttachment: attachment as 0 }, "left").y);

    // 0 topo, 1 meio da primeira, 2 meio do texto, 3 meio da última, 4 base da última, 7 base da primeira
    expect(ys[0]).toBeLessThan(ys[1]!);
    expect(ys[1]).toBeLessThan(ys[2]!);
    expect(ys[2]).toBeLessThan(ys[3]!);
    expect(ys[3]).toBeLessThan(ys[4]!);
    expect(ys[5]).toBeGreaterThan(ys[1]!);
    expect(ys[5]).toBeLessThan(ys[3]!);
  });

  it("o texto girado leva o ponto de ligação junto", () => {
    const rotated = multiLeaderAttachPoint({ ...text, rotation: Math.PI / 2 }, "left");

    // 90° no mundo com Y para baixo: a leitura desce; a ligação esquerda fica acima do ponto de inserção.
    expect(rotated.x).toBeGreaterThan(text.position.x - 8);
    expect(rotated.y).toBeLessThan(text.position.y);
  });

  it("a moldura circular liga na borda do círculo", () => {
    const framed = { ...text, content: "1", frame: "circle" as const, leftAttachment: 2 as const, align: "center" as const };
    const box = multiLeaderTextBox(framed);
    const point = multiLeaderAttachPoint(framed, "left");

    expect(Math.hypot(point.x - (100 + box.circle.x), point.y - (50 - box.circle.y))).toBeCloseTo(box.circle.radius, 6);
  });
});

describe("raízes e apoios", () => {
  it("o ponto de ligação é a junção mais o apoio", () => {
    expect(multiLeaderConnection({ joint: { x: 1, y: 2 }, dogleg: { x: 3, y: 0 } })).toEqual({ x: 4, y: 2 });
    expect(multiLeaderConnection({ joint: { x: 1, y: 2 } })).toEqual({ x: 1, y: 2 });
    expect(hasDogleg({ x: 0, y: 0 })).toBe(false);
    expect(hasDogleg(undefined)).toBe(false);
  });

  it("o lado vem do sentido do apoio", () => {
    const box = multiLeaderTextBox(text);

    expect(multiLeaderRootSide(root(), text, box)).toBe("left");
    expect(multiLeaderRootSide({ joint: { x: 200, y: 50 }, dogleg: { x: -8, y: 0 }, lines: [[]] }, text, box)).toBe("right");
    // Sem apoio: pela posição da junção em relação ao centro do texto.
    expect(multiLeaderRootSide({ joint: { x: 0, y: 0 }, lines: [[]] }, text, box)).toBe("left");
    expect(multiLeaderRootSide({ joint: { x: 400, y: 0 }, lines: [[]] }, text, box)).toBe("right");
  });

  it("o reencaixe devolve zero quando o apoio já termina no texto e o deslocamento quando não", () => {
    expect(multiLeaderReattachOffsets([root()], text)[0]!.x).toBeCloseTo(0, 9);
    expect(multiLeaderReattachOffsets([root()], text)[0]!.y).toBeCloseTo(0, 9);

    const moved = { ...text, position: { x: 100, y: 70 } };
    const offsets = multiLeaderReattachOffsets([root()], moved);

    expect(offsets[0]!.x).toBeCloseTo(0, 9);
    expect(offsets[0]!.y).toBeCloseTo(20, 9);
  });
});

describe("multiLeaderShapes", () => {
  const base = { roots: [root()], lineType: "straight" as const, arrowType: "arrow" as const, arrowSize: 4, text };

  it("desenha seta cheia, linha, apoio e texto", () => {
    const shapes = multiLeaderShapes(base);

    expect(shapes.filter((shape) => shape.kind === "polygon" && shape.filled)).toHaveLength(1);
    expect(shapes.filter((shape) => shape.kind === "line")).toHaveLength(2);
    expect(shapes.filter((shape) => shape.kind === "text")).toHaveLength(1);
  });

  it("a linha começa na base da seta, não na ponta", () => {
    const shapes = multiLeaderLeaderShapes(base);
    const line = shapes.find((shape) => shape.kind === "line")!;

    if (line.kind !== "line") throw new Error("linha esperada");

    expect(Math.hypot(line.start.x - 60, line.start.y - 90)).toBeCloseTo(4, 6);
  });

  it("sem seta (none) a linha parte da ponta", () => {
    const line = multiLeaderLeaderShapes({ ...base, arrowType: "none" }).find((shape) => shape.kind === "line")!;

    if (line.kind !== "line") throw new Error("linha esperada");

    expect(line.start).toEqual({ x: 60, y: 90 });
  });

  it("seta aberta, tique e ponto geram formas próprias", () => {
    const open = multiLeaderLeaderShapes({ ...base, arrowType: "open" });
    const tick = multiLeaderLeaderShapes({ ...base, arrowType: "tick" });
    const dot = multiLeaderLeaderShapes({ ...base, arrowType: "dot" });

    expect(open.filter((shape) => shape.kind === "line")).toHaveLength(4);
    expect(tick.filter((shape) => shape.kind === "line")).toHaveLength(3);
    expect(dot.filter((shape) => shape.kind === "polygon")).toHaveLength(1);
  });

  it("a seta some quando o primeiro trecho é menor que ela", () => {
    const short: MultiLeaderRootShape = { joint: { x: 62, y: 90 }, dogleg: { x: 8, y: 0 }, lines: [[{ x: 60, y: 90 }]] };

    expect(multiLeaderLeaderShapes({ ...base, roots: [short] }).some((shape) => shape.kind === "polygon")).toBe(false);
  });

  it("várias linhas da mesma raiz dividem um apoio só", () => {
    const two: MultiLeaderRootShape = { ...root(), lines: [[{ x: 60, y: 90 }], [{ x: 70, y: 10 }]] };
    const shapes = multiLeaderLeaderShapes({ ...base, roots: [two] });

    expect(shapes.filter((shape) => shape.kind === "polygon")).toHaveLength(2);
    // Duas linhas de chamada e um só apoio.
    expect(shapes.filter((shape) => shape.kind === "line")).toHaveLength(3);
  });

  it("vértices intermediários formam uma linha aberta", () => {
    const bent: MultiLeaderRootShape = { ...root(), lines: [[{ x: 60, y: 90 }, { x: 70, y: 80 }]] };
    const shapes = multiLeaderLeaderShapes({ ...base, arrowType: "none", roots: [bent] });

    expect(shapes.some((shape) => shape.kind === "path" && shape.points.length === 3)).toBe(true);
  });

  it("linha suave vira uma curva com muitos pontos e inclui o apoio", () => {
    const bent: MultiLeaderRootShape = { ...root(), lines: [[{ x: 60, y: 90 }, { x: 70, y: 80 }]] };
    const shapes = multiLeaderLeaderShapes({ ...base, arrowType: "none", lineType: "spline", roots: [bent] });
    const path = shapes.find((shape) => shape.kind === "path");

    expect(path?.kind === "path" && path.points.length).toBeGreaterThan(10);
    expect(smoothLeaderPath([{ x: 0, y: 0 }, { x: 1, y: 1 }])).toHaveLength(2);
  });

  it("linha invisível não desenha as linhas, mas o texto continua", () => {
    const shapes = multiLeaderShapes({ ...base, lineType: "none" });

    expect(shapes.every((shape) => shape.kind === "text")).toBe(true);
  });

  it("moldura retangular e sublinhado", () => {
    const framed = multiLeaderShapes({ ...base, text: { ...text, frame: "rectangle" } });

    expect(framed.some((shape) => shape.kind === "polygon" && !shape.filled && shape.points.length === 4)).toBe(true);

    const underlined = multiLeaderShapes({ ...base, text: { ...text, leftAttachment: 6 } });
    // Mais uma linha: o sublinhado atravessando o texto.
    expect(underlined.filter((shape) => shape.kind === "line").length).toBe(3);
  });

  it("sem conteúdo desenha só as linhas", () => {
    const { text: _text, ...withoutText } = base;

    expect(multiLeaderShapes(withoutText).some((shape) => shape.kind === "text")).toBe(false);
  });
});
