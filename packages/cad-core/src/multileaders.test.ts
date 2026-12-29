import { describe, expect, it } from "vitest";
import { multiLeaderConnection } from "@cad-web/cad-geometry";
import {
  addMultiLeaderLine,
  annotationAnchors,
  annotationPrimitives,
  createEmptyDocument,
  createMultiLeader,
  entityBoundingBox,
  explodeBlockReference,
  mirrorEntity,
  moveEntity,
  nearestMultiLeaderLine,
  removeMultiLeaderLine,
  rotateEntity,
  scaleEntity,
  setMultiLeaderText,
  stretchEntity,
  type BlockDefinition,
  type BlockReferenceEntity,
  type CadEntity,
  type MultiLeaderEntity
} from "./index";

const leader = (overrides: Partial<Parameters<typeof createMultiLeader>[0]> = {}): MultiLeaderEntity =>
  createMultiLeader({
    id: "ml1",
    layerId: "layer_0",
    lines: [[{ x: 0, y: 0 }]],
    joint: { x: 20, y: -10 },
    text: "Pilar P1",
    textHeight: 2.5,
    ...overrides
  });

describe("chamada múltipla (MLEADER)", () => {
  it("cria a chamada com o texto preso ao fim do apoio", () => {
    const entity = leader();
    const root = entity.roots[0]!;
    const connection = multiLeaderConnection(root);

    expect(entity.kind).toBe("multileader");
    expect(root.dogleg).toEqual({ x: 5, y: 0 });
    expect(connection).toEqual({ x: 25, y: -10 });
    expect(entity.content.kind).toBe("text");

    // O texto parte de uma posição à direita da ponta de ligação (folga entre o apoio e o texto).
    if (entity.content.kind === "text") {
      expect(entity.content.position.x).toBeGreaterThanOrEqual(connection.x);
      expect(entity.content.align).toBe("left");
    }
  });

  it("vira a chamada para a esquerda quando o apoio sai para a esquerda da ponta", () => {
    const entity = leader({ lines: [[{ x: 0, y: 0 }]], joint: { x: -20, y: -10 } });

    expect(entity.roots[0]!.dogleg).toEqual({ x: -5, y: 0 });

    if (entity.content.kind === "text") {
      expect(entity.content.align).toBe("right");
      expect(entity.content.position.x).toBeLessThanOrEqual(-25);
    }
  });

  it("não cria apoio quando o comprimento é zero", () => {
    const entity = leader({ doglegLength: 0 });

    expect(entity.roots[0]!.dogleg).toBeUndefined();
  });

  it("desenha linhas, seta e texto como entidades simples com o id da chamada", () => {
    const parts = annotationPrimitives(leader());

    expect(parts.length).toBeGreaterThan(2);
    expect(parts.some((part) => part.type === "text" && part.content === "Pilar P1")).toBe(true);
    expect(parts.some((part) => part.type === "line" || part.type === "polyline")).toBe(true);
    // A seta é preenchida.
    expect(parts.some((part) => part.type === "polyline" && part.filled === true)).toBe(true);
    expect(parts.every((part) => part.layerId === "layer_0")).toBe(true);
  });

  it("guarda a cor própria do texto e o negrito na forma de texto", () => {
    const entity = leader();
    const colored: MultiLeaderEntity = entity.content.kind === "text"
      ? { ...entity, content: { ...entity.content, color: "#ff0000", bold: true } }
      : entity;
    const text = annotationPrimitives(colored).find((part) => part.type === "text");

    expect(text).toMatchObject({ color: "#ff0000", bold: true });
  });

  it("troca o texto e mantém as pontas e o apoio no lugar", () => {
    const entity = leader();
    const next = setMultiLeaderText(entity, "Viga V2\nFixar");

    expect(next.roots[0]!.lines).toEqual(entity.roots[0]!.lines);
    expect(next.roots[0]!.joint).toEqual(entity.roots[0]!.joint);

    if (next.content.kind === "text") expect(next.content.text).toBe("Viga V2\nFixar");
  });

  it("cria o conteúdo ao trocar o texto de uma chamada sem conteúdo", () => {
    const empty: MultiLeaderEntity = { ...leader(), content: { kind: "none" } };
    const next = setMultiLeaderText(empty, "Nota", 3);

    expect(next.content.kind).toBe("text");

    if (next.content.kind === "text") expect(next.content.height).toBe(3);
  });

  it("acrescenta uma linha à raiz do mesmo lado e uma raiz nova do outro lado", () => {
    const entity = leader();
    const sameSide = addMultiLeaderLine(entity, { x: 2, y: 6 });

    expect(sameSide.roots).toHaveLength(1);
    expect(sameSide.roots[0]!.lines).toHaveLength(2);

    // A ponta à direita do texto exige uma raiz própria, com o apoio saindo da lateral direita.
    const otherSide = addMultiLeaderLine(entity, { x: 80, y: 0 });

    expect(otherSide.roots).toHaveLength(2);
    expect(otherSide.roots[1]!.lines).toEqual([[{ x: 80, y: 0 }]]);
    expect(otherSide.roots[1]!.dogleg!.x).toBeLessThan(0);
  });

  it("remove linhas, descarta a raiz vazia e protege a última linha", () => {
    const two = addMultiLeaderLine(leader(), { x: 2, y: 6 });
    const one = removeMultiLeaderLine(two, 0, 1);

    expect(one).not.toBeNull();
    expect(one!.roots[0]!.lines).toHaveLength(1);
    expect(removeMultiLeaderLine(one!, 0, 0)).toBeNull();

    const sides = addMultiLeaderLine(leader(), { x: 80, y: 0 });
    const removed = removeMultiLeaderLine(sides, 1, 0);

    expect(removed!.roots).toHaveLength(1);
    expect(removeMultiLeaderLine(sides, 5, 0)).toBeNull();
  });

  it("acha a linha de chamada mais próxima de um ponto", () => {
    const entity = addMultiLeaderLine(leader(), { x: 2, y: 6 });
    const near = nearestMultiLeaderLine(entity, { x: 2.1, y: 5.9 });

    expect(near).toMatchObject({ rootIndex: 0, lineIndex: 1 });
    expect(near!.distance).toBeLessThan(0.5);
  });

  it("move por inteiro", () => {
    const entity = leader();
    const moved = moveEntity(entity, { x: 10, y: 5 }) as MultiLeaderEntity;

    expect(moved.roots[0]!.lines[0]![0]).toEqual({ x: 10, y: 5 });
    expect(moved.roots[0]!.joint).toEqual({ x: 30, y: -5 });

    if (entity.content.kind === "text" && moved.content.kind === "text") {
      expect(moved.content.position).toEqual({ x: entity.content.position.x + 10, y: entity.content.position.y + 5 });
    }
  });

  it("gira e escala com as medidas acompanhando e o texto em pé", () => {
    const entity = leader();
    const scaled = scaleEntity(entity, { x: 0, y: 0 }, 2) as MultiLeaderEntity;

    expect(scaled.arrowSize).toBeCloseTo(entity.arrowSize * 2, 9);
    expect(scaled.gap).toBeCloseTo(entity.gap * 2, 9);
    expect(scaled.roots[0]!.joint).toEqual({ x: 40, y: -20 });

    if (scaled.content.kind === "text") {
      expect(scaled.content.height).toBeCloseTo(5, 9);
      expect(scaled.content.rotation ?? 0).toBeCloseTo(0, 9);
    }

    const rotated = rotateEntity(entity, { x: 0, y: 0 }, Math.PI / 2) as MultiLeaderEntity;

    // A junção (20, -10) gira 90° em torno da origem; o apoio acompanha.
    expect(rotated.roots[0]!.joint.x).toBeCloseTo(10, 6);
    expect(rotated.roots[0]!.joint.y).toBeCloseTo(20, 6);

    if (rotated.content.kind === "text") expect(rotated.content.rotation ?? 0).toBeCloseTo(0, 9);
  });

  it("espelha mantendo o texto legível e do lado em que o apoio termina", () => {
    const entity = leader();
    const mirrored = mirrorEntity(entity, { x: 0, y: -100 }, { x: 0, y: 100 }) as MultiLeaderEntity;

    expect(mirrored.roots[0]!.joint.x).toBeCloseTo(-20, 9);
    expect(mirrored.roots[0]!.dogleg!.x).toBeCloseTo(-5, 9);
    expect(entity.content.kind === "text" && mirrored.content.kind === "text" && mirrored.content.rotation).toBeFalsy();
  });

  it("estica: a ponta na janela anda sozinha e o texto na janela leva as junções", () => {
    const entity = leader();
    const tipOnly = stretchEntity(entity, { minX: -1, minY: -1, maxX: 1, maxY: 1 }, { x: 0, y: 4 }) as MultiLeaderEntity;

    expect(tipOnly.roots[0]!.lines[0]![0]).toEqual({ x: 0, y: 4 });
    expect(tipOnly.roots[0]!.joint).toEqual(entity.roots[0]!.joint);

    const textWindow = { minX: 24, minY: -30, maxX: 200, maxY: 10 };
    const textOnly = stretchEntity(entity, textWindow, { x: 0, y: 10 }) as MultiLeaderEntity;

    expect(textOnly.roots[0]!.lines[0]![0]).toEqual({ x: 0, y: 0 });
    expect(textOnly.roots[0]!.joint).toEqual({ x: 20, y: 0 });
  });

  it("expõe a ponta, a junção, a ligação e o texto como pontos de referência", () => {
    const points = annotationAnchors(leader());

    expect(points).toContainEqual({ x: 0, y: 0 });
    expect(points).toContainEqual({ x: 20, y: -10 });
    expect(points).toContainEqual({ x: 25, y: -10 });
  });

  it("calcula a caixa pelo desenho derivado", () => {
    const box = entityBoundingBox(leader());

    expect(box.minX).toBeLessThanOrEqual(0);
    expect(box.maxX).toBeGreaterThan(25);
    expect(box.minY).toBeLessThan(-10);
    expect(box.maxY).toBeGreaterThanOrEqual(0);
  });

  it("serializa em JSON e volta igual", () => {
    const entity = addMultiLeaderLine(leader(), { x: 80, y: 0 });

    expect(JSON.parse(JSON.stringify(entity))).toEqual(entity);
  });

  describe("conteúdo em bloco", () => {
    const block: BlockDefinition = {
      name: "TAG",
      basePoint: { x: 0, y: 0 },
      entities: [{ id: "b1", type: "circle", layerId: "layer_0", center: { x: 0, y: 0 }, radius: 3 } as CadEntity]
    };
    const withBlock = (): MultiLeaderEntity => ({
      ...leader(),
      content: { kind: "block", name: "TAG", position: { x: 30, y: -10 }, scale: 2 }
    });

    it("sem as definições desenha só as linhas e a seta", () => {
      const parts = annotationPrimitives(withBlock());

      expect(parts.some((part) => part.type === "circle")).toBe(false);
    });

    it("com as definições desenha o bloco em escala e posição do conteúdo", () => {
      const parts = annotationPrimitives(withBlock(), { blocks: [block] });
      const circle = parts.find((part) => part.type === "circle");

      expect(circle).toBeDefined();

      if (circle?.type === "circle") {
        expect(circle.center).toEqual({ x: 30, y: -10 });
        expect(circle.radius).toBe(6);
      }
    });

    it("inclui o bloco na caixa quando as definições são dadas", () => {
      const entity = withBlock();
      const without = entityBoundingBox(entity);
      const withDefinitions = entityBoundingBox(entity, [block]);

      expect(withDefinitions.maxX).toBeGreaterThan(without.maxX);
    });

    it("dentro de uma definição de bloco a chamada aparece como entidades simples", () => {
      const holder: BlockDefinition = { name: "HOLDER", basePoint: { x: 0, y: 0 }, entities: [leader()] };
      const reference: BlockReferenceEntity = { id: "ref", type: "block", layerId: "layer_0", blockName: "HOLDER", position: { x: 100, y: 0 }, scaleX: 1, scaleY: 1 };
      const exploded = explodeBlockReference([holder, block], reference, (_, index) => `x${index}`, createEmptyDocument("d"));

      expect(exploded.length).toBeGreaterThan(0);
      expect(exploded.some((part) => part.type === "annotation" && part.kind === "multileader")).toBe(true);
    });
  });
});
