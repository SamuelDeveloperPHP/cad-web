import { describe, expect, it } from "vitest";
import { polygonArea } from "@cad-web/cad-geometry";
import {
  CommandHistory,
  createEmptyDocument,
  expandBlockReference,
  explodeBlockReference,
  type ArcEntity,
  type BlockDefinition,
  type BlockReferenceEntity,
  type CadDocument,
  type CadEntity,
  type HatchEntity,
  type ImageEntity,
  type PolylineEntity
} from "./index";
import { blockPointToWorld, clipEntitiesToPolygon, clipRectangle, isUsableClip, SetBlockClipCommand, worldOutlineToBlockClip, worldToBlockPoint } from "./blockClip";
import { hatchArea } from "./hatchEntity";
import { entityBoundingBox } from "./spatial";

const square = clipRectangle({ x: 0, y: 0 }, { x: 10, y: 10 });
// Em "L": o quadrado de 10 menos o canto superior direito.
const lShape = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }, { x: 5, y: 5 }, { x: 5, y: 10 }, { x: 0, y: 10 }];

function line(id: string, x1: number, y1: number, x2: number, y2: number): CadEntity {
  return { id, type: "line", layerId: "layer_0", start: { x: x1, y: y1 }, end: { x: x2, y: y2 } };
}

function hatch(id: string, loops: HatchEntity["loops"], islands?: HatchEntity["islands"]): HatchEntity {
  return { id, type: "hatch", layerId: "layer_0", loops, fill: "solid", ...(islands !== undefined ? { islands } : {}) };
}

function box(x1: number, y1: number, x2: number, y2: number) {
  return { points: [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }] };
}

function clipped(entity: CadEntity, polygon = square): CadEntity[] {
  return clipEntitiesToPolygon([entity], polygon);
}

describe("recorte das entidades expandidas", () => {
  it("corta a linha na borda e mantém o id quando sobra um pedaço", () => {
    const [piece, ...rest] = clipped(line("l1", -5, 5, 15, 5));

    expect(rest).toHaveLength(0);
    expect(piece).toMatchObject({ id: "l1", type: "line", start: { x: 0, y: 5 }, end: { x: 10, y: 5 } });
    expect(clipped(line("l2", 1, 1, 9, 9))[0]).toMatchObject({ id: "l2", start: { x: 1, y: 1 } });
    expect(clipped(line("l3", 20, 20, 30, 30))).toEqual([]);
  });

  it("divide em pedaços numerados quando o polígono côncavo corta a linha mais de uma vez", () => {
    // Em "U": a linha y = 6 passa pelos dois braços e some no vão.
    const u = [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }, { x: 6, y: 9 }, { x: 6, y: 3 }, { x: 3, y: 3 }, { x: 3, y: 9 }, { x: 0, y: 9 }];
    const pieces = clipped(line("l1", -1, 6, 10, 6), u);

    expect(pieces.map((piece) => piece.id)).toEqual(["l1~c0", "l1~c1"]);
  });

  it("recorta polilinhas e retângulos em traços e mantém o que está inteiro dentro", () => {
    const poly: PolylineEntity = { id: "p1", type: "polyline", layerId: "layer_0", points: [{ x: -5, y: 2 }, { x: 5, y: 2 }, { x: 5, y: 20 }], closed: false };
    const [piece] = clipped(poly);

    expect(piece).toMatchObject({ type: "polyline", points: [{ x: 0, y: 2 }, { x: 5, y: 2 }, { x: 5, y: 10 }] });

    const inside = { id: "r1", type: "rectangle", layerId: "layer_0", x: 2, y: 2, width: 3, height: 3 } as const;
    expect(clipped(inside)[0]).toBe(inside);

    const crossing = { id: "r2", type: "rectangle", layerId: "layer_0", x: 5, y: 5, width: 10, height: 10 } as const;
    const traces = clipped(crossing);

    expect(traces.every((trace) => trace.type === "polyline")).toBe(true);
    // O canto dentro do recorte é um "L" de dois lados (5..10), um traço só.
    expect(traces).toHaveLength(1);
    expect((traces[0] as PolylineEntity).points).toHaveLength(3);
  });

  it("mantém o círculo inteiro e corta os que passam da borda em arcos exatos", () => {
    const inside = { id: "c1", type: "circle", layerId: "layer_0", center: { x: 5, y: 5 }, radius: 2 } as const;
    expect(clipped(inside)[0]).toBe(inside);

    // Centro na borda direita: sobra a metade esquerda.
    const half = { id: "c2", type: "circle", layerId: "layer_0", center: { x: 10, y: 5 }, radius: 5 } as const;
    const arcs = clipped(half) as ArcEntity[];
    const swept = arcs.reduce((sum, arc) => sum + (arc.clockwise ? (arc.endAngle - arc.startAngle + 4 * Math.PI) % (2 * Math.PI) : (arc.startAngle - arc.endAngle + 4 * Math.PI) % (2 * Math.PI)), 0);

    expect(arcs.every((arc) => arc.type === "arc" && arc.radius === 5)).toBe(true);
    expect(swept).toBeCloseTo(Math.PI, 6);
  });

  it("une as pontas de um círculo cortado na emenda do ângulo zero", () => {
    // Centro em (0, 5): sobra a metade direita, que passa pelo ângulo 0 (emenda do círculo).
    const circle = { id: "c1", type: "circle", layerId: "layer_0", center: { x: 0, y: 5 }, radius: 5 } as const;

    expect(clipped(circle)).toHaveLength(1);
  });

  it("corta arcos nos dois sentidos", () => {
    const counter: ArcEntity = { id: "a1", type: "arc", layerId: "layer_0", center: { x: 10, y: 5 }, radius: 5, startAngle: Math.PI * 1.5, endAngle: Math.PI * 0.5, clockwise: false };
    const clock: ArcEntity = { ...counter, id: "a2", startAngle: Math.PI * 0.5, endAngle: Math.PI * 1.5, clockwise: true };

    // Os dois arcos são a metade esquerda do círculo (passam por 180°), toda dentro do recorte (x ≤ 10).
    for (const arc of [counter, clock]) {
      expect(clipped(arc)[0]).toBe(arc);
    }

    // O arco da metade direita só encosta no polígono: nada sobra.
    expect(clipped({ ...counter, id: "a3", startAngle: Math.PI * 0.5, endAngle: Math.PI * 1.5 })).toEqual([]);

    // Com raio 7 centrado no quadrado, a borda corta o arco: sobram pedaços, todos dentro.
    for (const arc of [{ ...counter, center: { x: 5, y: 5 }, radius: 7 }, { ...clock, center: { x: 5, y: 5 }, radius: 7 }]) {
      const pieces = clipped(arc) as ArcEntity[];

      expect(pieces.length).toBeGreaterThanOrEqual(1);
      const midpoints = pieces.map((piece) => {
        const mid = ((piece.clockwise ? piece.startAngle + ((piece.endAngle - piece.startAngle + 4 * Math.PI) % (2 * Math.PI)) / 2 : piece.startAngle - ((piece.startAngle - piece.endAngle + 4 * Math.PI) % (2 * Math.PI)) / 2));

        return { x: piece.center.x + piece.radius * Math.cos(mid), y: piece.center.y + piece.radius * Math.sin(mid) };
      });

      expect(midpoints.every((point) => point.x >= -1e-9 && point.x <= 10 + 1e-9 && point.y >= -1e-9 && point.y <= 10 + 1e-9)).toBe(true);
    }
  });

  it("elipse e spline: inteiras dentro ficam como estão; cortadas viram polilinhas", () => {
    const ellipse = { id: "e1", type: "ellipse", layerId: "layer_0", center: { x: 5, y: 5 }, radiusX: 3, radiusY: 2, rotation: 0 } as const;
    expect(clipped(ellipse)[0]).toBe(ellipse);

    const big = { ...ellipse, id: "e2", center: { x: 10, y: 5 }, radiusX: 6 } as const;
    const pieces = clipped(big);

    expect(pieces.length).toBeGreaterThanOrEqual(1);
    expect(pieces.every((piece) => piece.type === "polyline")).toBe(true);

    const spline = { id: "s1", type: "spline", layerId: "layer_0", controlPoints: [{ x: 1, y: 1 }, { x: 3, y: 5 }, { x: 6, y: 5 }, { x: 9, y: 1 }], closed: false } as const;
    expect(clipped(spline)[0]).toBe(spline);
    expect(clipped({ ...spline, id: "s2", controlPoints: [{ x: -5, y: 1 }, { x: 0, y: 5 }, { x: 10, y: 5 }, { x: 15, y: 1 }] })[0]).toMatchObject({ type: "polyline" });
  });

  it("ponto fica se está dentro; texto fica inteiro pelo centro da caixa", () => {
    expect(clipped({ id: "pt1", type: "point", layerId: "layer_0", position: { x: 5, y: 5 } })).toHaveLength(1);
    expect(clipped({ id: "pt2", type: "point", layerId: "layer_0", position: { x: 15, y: 5 } })).toHaveLength(0);
    expect(clipped({ id: "t1", type: "text", layerId: "layer_0", position: { x: 2, y: 5 }, content: "AB", height: 1 })).toHaveLength(1);
    expect(clipped({ id: "t2", type: "text", layerId: "layer_0", position: { x: 20, y: 5 }, content: "AB", height: 1 })).toHaveLength(0);
  });

  it("hachura: a região preenchida é a interseção, com ilhas", () => {
    // Quadrado de 20 com um furo de 4 no meio; o recorte pega o quadrado 0..10 (inclui um quarto do furo).
    const withIsland = hatch("h1", [box(0, 0, 20, 20), box(8, 8, 12, 12)]);
    const [piece] = clipped(withIsland) as HatchEntity[];

    // 100 (quadrado recortado) − 4 (o quarto do furo que cai dentro: 2 × 2).
    expect(hatchArea(piece!)).toBeCloseTo(96, 6);

    // Totalmente dentro: a mesma hachura volta.
    const small = hatch("h2", [box(1, 1, 4, 4)]);
    expect(clipped(small)[0]).toBe(small);
    expect(clipped(hatch("h3", [box(20, 20, 30, 30)]))).toEqual([]);
  });

  it("hachura num recorte côncavo soma a área exata (sem desfazer ilhas)", () => {
    const [piece] = clipped(hatch("h1", [box(-5, -5, 15, 15)]), lShape) as HatchEntity[];

    expect(hatchArea(piece!)).toBeCloseTo(75, 6);
  });

  it("hachura com estilo de ilhas 'ignore' preenche por cima do furo", () => {
    const [piece] = clipped(hatch("h1", [box(0, 0, 20, 20), box(2, 2, 4, 4)], "ignore")) as HatchEntity[];

    expect(hatchArea(piece!)).toBeCloseTo(100, 6);
  });

  it("imagem: o recorte da imagem é cruzado com o polígono, em pixels", () => {
    const image: ImageEntity = { id: "i1", type: "image", layerId: "layer_0", imageId: "img", origin: { x: 5, y: 0 }, u: { x: 0.1, y: 0 }, v: { x: 0, y: 0.1 }, width: 100, height: 100 };
    const [piece] = clipped(image) as ImageEntity[];

    // A imagem vai de x 5 a 15; o recorte deixa x 5..10, ou seja, os pixels 0..50.
    expect(piece!.clip).toBeDefined();
    const xs = piece!.clip!.map((point) => point.x);

    expect(Math.min(...xs)).toBeCloseTo(0, 6);
    expect(Math.max(...xs)).toBeCloseTo(50, 6);
    expect(clipped({ ...image, id: "i2", origin: { x: 50, y: 50 } })).toEqual([]);
    expect(clipped({ ...image, id: "i3", origin: { x: 1, y: 1 }, u: { x: 0.01, y: 0 }, v: { x: 0, y: 0.01 } })[0]).toMatchObject({ id: "i3" });
  });

  it("polígono inválido não recorta", () => {
    expect(isUsableClip(undefined)).toBe(false);
    expect(isUsableClip([{ x: 0, y: 0 }, { x: 1, y: 1 }])).toBe(false);
    expect(isUsableClip([{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }])).toBe(false);
    expect(isUsableClip(square)).toBe(true);
  });
});

function documentWith(definition: BlockDefinition, reference: BlockReferenceEntity): CadDocument {
  return { ...createEmptyDocument("recorte"), units: "mm", blocks: [definition], entities: [reference] };
}

const tower: BlockDefinition = {
  name: "Torre",
  basePoint: { x: 0, y: 0 },
  entities: [line("a", 0, 0, 20, 0), line("b", 0, 5, 20, 5), line("c", 0, 10, 20, 10)]
};

describe("recorte numa inserção de bloco", () => {
  it("expande só o que o recorte deixa, acompanhando posição, rotação e escala", () => {
    // O recorte (nas coordenadas da definição) pega x entre 0 e 10 e y entre 0 e 6: as duas primeiras linhas, cortadas.
    const clip = clipRectangle({ x: 0, y: 0 }, { x: 10, y: 6 });
    const plain = expandBlockReference([tower], { id: "r", type: "block", layerId: "layer_0", blockName: "Torre", position: { x: 100, y: 100 } });
    const reference: BlockReferenceEntity = { id: "r", type: "block", layerId: "layer_0", blockName: "Torre", position: { x: 100, y: 100 }, scaleX: 2, scaleY: 2, clip };
    const expanded = expandBlockReference([tower], reference);

    expect(plain).toHaveLength(3);
    expect(expanded).toHaveLength(2);
    expect(expanded[0]).toMatchObject({ type: "line", start: { x: 100, y: 100 }, end: { x: 120, y: 100 } });
    expect(expanded[1]).toMatchObject({ start: { x: 100, y: 110 }, end: { x: 120, y: 110 } });
  });

  it("o recorte desligado mostra a inserção inteira e ligar de novo recorta", () => {
    const clip = clipRectangle({ x: 0, y: 0 }, { x: 10, y: 6 });
    const base: BlockReferenceEntity = { id: "r", type: "block", layerId: "layer_0", blockName: "Torre", position: { x: 0, y: 0 }, clip };

    expect(expandBlockReference([tower], base)).toHaveLength(2);
    expect(expandBlockReference([tower], { ...base, clipOff: true })).toHaveLength(3);
  });

  it("recorta também os blocos aninhados", () => {
    const outer: BlockDefinition = { name: "Fora", basePoint: { x: 0, y: 0 }, entities: [{ id: "n", type: "block", layerId: "layer_0", blockName: "Torre", position: { x: 0, y: 0 } }] };
    const reference: BlockReferenceEntity = { id: "r", type: "block", layerId: "layer_0", blockName: "Fora", position: { x: 0, y: 0 }, clip: clipRectangle({ x: 0, y: 0 }, { x: 10, y: 6 }) };

    expect(expandBlockReference([outer, tower], reference)).toHaveLength(2);
  });

  it("o recorte de uma inserção aninhada vale só para ela", () => {
    const outer: BlockDefinition = {
      name: "Fora",
      basePoint: { x: 0, y: 0 },
      entities: [
        { id: "n", type: "block", layerId: "layer_0", blockName: "Torre", position: { x: 0, y: 0 }, clip: clipRectangle({ x: 0, y: 0 }, { x: 10, y: 6 }) },
        line("solta", 0, 50, 20, 50)
      ]
    };
    const reference: BlockReferenceEntity = { id: "r", type: "block", layerId: "layer_0", blockName: "Fora", position: { x: 0, y: 0 } };

    expect(expandBlockReference([outer, tower], reference)).toHaveLength(3);
  });

  it("a caixa do bloco só cobre o que o recorte mostra", () => {
    const reference: BlockReferenceEntity = { id: "r", type: "block", layerId: "layer_0", blockName: "Torre", position: { x: 0, y: 0 }, clip: clipRectangle({ x: 0, y: 0 }, { x: 10, y: 6 }) };
    const box = entityBoundingBox(reference, [tower]);

    expect(box.maxX).toBeCloseTo(10, 6);
    expect(box.maxY).toBeCloseTo(5, 6);
  });

  it("o Explode devolve só o que o recorte deixa aparecer", () => {
    const reference: BlockReferenceEntity = { id: "r", type: "block", layerId: "layer_0", blockName: "Torre", position: { x: 0, y: 0 }, clip: clipRectangle({ x: 0, y: 0 }, { x: 10, y: 6 }) };
    const exploded = explodeBlockReference([tower], reference, (_source, index) => `novo_${index}`);

    expect(exploded.map((entity) => entity.id)).toEqual(["novo_0", "novo_1"]);
  });
});

describe("comando de recorte", () => {
  it("define, desliga, liga e apaga o recorte, e desfaz cada passo", () => {
    const reference: BlockReferenceEntity = { id: "r", type: "block", layerId: "layer_0", blockName: "Torre", position: { x: 0, y: 0 } };
    const history = new CommandHistory(documentWith(tower, reference));
    const read = () => history.currentDocument.entities[0] as BlockReferenceEntity;

    history.execute(new SetBlockClipCommand("r", { clip: square }));
    expect(read().clip).toEqual(square);
    expect(read().clipOff).toBeUndefined();

    history.execute(new SetBlockClipCommand("r", { off: true }));
    expect(read().clipOff).toBe(true);
    expect(read().clip).toEqual(square);

    history.execute(new SetBlockClipCommand("r", { off: false }));
    expect(read().clipOff).toBeUndefined();

    history.execute(new SetBlockClipCommand("r", { clip: null }));
    expect(read().clip).toBeUndefined();

    history.undo();
    expect(read().clip).toEqual(square);
    history.undo();
    history.undo();
    expect(read().clipOff).toBeUndefined();
    history.undo();
    expect(read().clip).toBeUndefined();
    expect(polygonArea(square)).toBe(100);
  });

  it("ignora entidade que não existe ou não é bloco", () => {
    const document = documentWith(tower, { id: "r", type: "block", layerId: "layer_0", blockName: "Torre", position: { x: 0, y: 0 } });
    const command = new SetBlockClipCommand("nada", { clip: square });

    expect(command.execute(document)).toBe(document);
  });
});

describe("conversão entre o desenho e as coordenadas da definição", () => {
  const definition: BlockDefinition = { name: "B", basePoint: { x: 2, y: 3 }, entities: [] };
  const reference = (extra: Partial<BlockReferenceEntity>): BlockReferenceEntity => ({ id: "ref", type: "block", layerId: "layer_0", blockName: "B", position: { x: 100, y: 50 }, ...extra });

  it("o ponto base da definição cai na posição da inserção", () => {
    const local = worldToBlockPoint(reference({}), definition, { x: 100, y: 50 })!;

    expect(local.x).toBeCloseTo(2, 9);
    expect(local.y).toBeCloseTo(3, 9);
  });

  it("ida e volta com giro, escalas diferentes e reflexão", () => {
    const placed = reference({ rotation: Math.PI / 5, scaleX: 2, scaleY: -0.5 });

    for (const point of [{ x: 0, y: 0 }, { x: 10, y: -4 }, { x: -3.5, y: 7.25 }]) {
      const world = blockPointToWorld(placed, definition, point);
      const back = worldToBlockPoint(placed, definition, world)!;

      expect(back.x).toBeCloseTo(point.x, 9);
      expect(back.y).toBeCloseTo(point.y, 9);
    }
  });

  it("concorda com a expansão do bloco (o ponto da definição vai para o mesmo lugar)", () => {
    const placed = reference({ rotation: 1, scaleX: 1.5, scaleY: 1.5 });
    const marker: CadEntity = { id: "m", type: "line", layerId: "layer_0", start: { x: 4, y: 6 }, end: { x: 8, y: 6 } };
    const doc: CadDocument = { ...createEmptyDocument("d"), blocks: [{ ...definition, entities: [marker] }], entities: [placed] };
    const expanded = expandBlockReference(doc.blocks, placed);
    const start = (expanded[0] as { start: { x: number; y: number } }).start;
    const world = blockPointToWorld(placed, definition, { x: 4, y: 6 });

    expect(start.x).toBeCloseTo(world.x, 9);
    expect(start.y).toBeCloseTo(world.y, 9);
  });

  it("escala zero não converte", () => {
    expect(worldToBlockPoint(reference({ scaleX: 0 }), definition, { x: 1, y: 1 })).toBeNull();
    expect(worldOutlineToBlockClip(reference({ scaleY: 0 }), definition, [{ x: 0, y: 0 }])).toBeNull();
  });

  it("converte um contorno inteiro", () => {
    const placed = reference({ scaleX: 2, scaleY: 2 });
    const outline = worldOutlineToBlockClip(placed, definition, [{ x: 100, y: 50 }, { x: 110, y: 50 }, { x: 110, y: 60 }])!;

    expect(outline).toHaveLength(3);
    expect(outline[1]!.x).toBeCloseTo(7, 9);
    expect(outline[2]!.y).toBeCloseTo(8, 9);
  });
});
