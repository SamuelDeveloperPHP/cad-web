import { rotationMatrix, scaleMatrix, reflectionMatrix, transformPoint, type Point2D } from "@cad-web/cad-geometry";
import { describe, expect, it } from "vitest";
import {
  AddBlockDefinitionsCommand,
  CommandHistory,
  CreateBlockCommand,
  DeleteBlockDefinitionCommand,
  DeleteLayerCommand,
  RedefineBlockCommand,
  SetBlockBasePointCommand,
  blockNamesContaining,
  blockRedefinitionProblem,
  createBlockEditDocument,
  dimensionPrimitives,
  explodeBlockReference,
  transformDimensionByMatrix,
  type DimensionEntity,
  blockIsReferenced,
  createEmptyDocument,
  decomposeBlockLinear,
  entityBoundingBox,
  expandBlockReference,
  getDocumentSpatialIndex,
  mirrorEntity,
  moveEntity,
  rotateEntity,
  scaleEntity,
  stretchEntity,
  transformEntityByMatrix,
  type BlockDefinition,
  type BlockReferenceEntity,
  type CadDocument,
  type CadEntity,
  type LineEntity,
  ReorderBlockAttributesCommand,
  SetAttributeDisplayCommand,
  attributeDefinitions,
  attributeInDrawing,
  attributeValueFromDrawing,
  SyncBlockAttributesCommand,
  createAttributeValues,
  normalizeAttributeTag,
  pointInBlockDefinition,
  referenceAttributes,
  type TextEntity
} from "./index";

const line = (id: string, start: Point2D, end: Point2D, layerId = "layer_0"): LineEntity => ({ id, layerId, type: "line", start, end });

const VALVE: BlockDefinition = {
  name: "valve",
  basePoint: { x: 10, y: 10 },
  entities: [line("l1", { x: 10, y: 10 }, { x: 20, y: 10 }), line("l2", { x: 20, y: 10 }, { x: 20, y: 20 }, "pipes")]
};

const reference = (extra: Partial<BlockReferenceEntity> = {}): BlockReferenceEntity => ({
  id: "r1",
  layerId: "equipment",
  type: "block",
  blockName: "valve",
  position: { x: 100, y: 50 },
  ...extra
});

function endpoints(entities: ReadonlyArray<CadEntity>): Point2D[] {
  return entities.flatMap((entity) => (entity.type === "line" ? [entity.start, entity.end] : []));
}

function expectPoints(actual: ReadonlyArray<Point2D>, expected: ReadonlyArray<Point2D>): void {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((point, index) => {
    expect(point.x).toBeCloseTo(expected[index]!.x, 9);
    expect(point.y).toBeCloseTo(expected[index]!.y, 9);
  });
}

describe("expandBlockReference", () => {
  it("moves the base point to the position and keeps the layer rules", () => {
    const expanded = expandBlockReference([VALVE], reference());

    expectPoints(endpoints(expanded), [{ x: 100, y: 50 }, { x: 110, y: 50 }, { x: 110, y: 50 }, { x: 110, y: 60 }]);
    // Camada "0" herda a da referência; as demais mantêm a própria.
    expect(expanded.map((entity) => entity.layerId)).toEqual(["equipment", "pipes"]);
    expect(expanded.map((entity) => entity.id)).toEqual(["r1~l1", "r1~l2"]);
  });

  it("applies rotation and scales (including a mirroring negative scale) around the base point", () => {
    const rotated = expandBlockReference([VALVE], reference({ rotation: Math.PI / 2, scaleX: 2 }));
    // (20,10) − base = (10,0) → escala 2 → (20,0) → gira 90° (mundo, Y para baixo) → (0,20).
    expectPoints(endpoints(rotated).slice(0, 2), [{ x: 100, y: 50 }, { x: 100, y: 70 }]);

    const mirrored = expandBlockReference([VALVE], reference({ scaleX: -1 }));
    expectPoints(endpoints(mirrored).slice(0, 2), [{ x: 100, y: 50 }, { x: 90, y: 50 }]);
  });

  it("expands nested blocks by composing matrices and cuts cycles", () => {
    const outer: BlockDefinition = {
      name: "outer",
      basePoint: { x: 0, y: 0 },
      entities: [{ id: "inner_ref", layerId: "layer_0", type: "block", blockName: "valve", position: { x: 5, y: 0 }, scaleX: 2, scaleY: 2 }]
    };
    const expanded = expandBlockReference([VALVE, outer], { ...reference({ blockName: "outer", position: { x: 0, y: 0 } }), layerId: "layer_0" });

    expectPoints(endpoints(expanded).slice(0, 2), [{ x: 5, y: 0 }, { x: 25, y: 0 }]);
    expect(expanded[0]!.id).toBe("r1~inner_ref~l1");

    const loop: BlockDefinition = {
      name: "loop",
      basePoint: { x: 0, y: 0 },
      entities: [line("a", { x: 0, y: 0 }, { x: 1, y: 0 }), { id: "self", layerId: "layer_0", type: "block", blockName: "loop", position: { x: 0, y: 0 } }]
    };
    expect(expandBlockReference([loop], reference({ blockName: "loop" }))).toHaveLength(1);
    expect(expandBlockReference([], reference())).toEqual([]);
  });

  it("caches the expansion per reference and definition", () => {
    const ref = reference();
    const blocks = [VALVE];
    expect(expandBlockReference(blocks, ref)).toBe(expandBlockReference(blocks, ref));
    expect(expandBlockReference([{ ...VALVE }], ref)).not.toBe(expandBlockReference(blocks, ref));
  });
});

describe("transformEntityByMatrix", () => {
  it("keeps circles under similarity and turns them into ellipses under non-uniform scale", () => {
    const circle: CadEntity = { id: "c", layerId: "layer_0", type: "circle", center: { x: 1, y: 1 }, radius: 2 };

    expect(transformEntityByMatrix(circle, scaleMatrix(3))).toMatchObject({ type: "circle", center: { x: 3, y: 3 }, radius: 6 });
    const ellipse = transformEntityByMatrix(circle, scaleMatrix(3, 1)) as any;
    expect(ellipse).toMatchObject({ type: "ellipse", id: "c" });
    expect(ellipse.radiusX).toBeCloseTo(6, 9);
    expect(ellipse.radiusY).toBeCloseTo(2, 9);
  });

  it("keeps arcs as arcs under reflection with the same image points", () => {
    const arc: CadEntity = { id: "a", layerId: "layer_0", type: "arc", center: { x: 0, y: 0 }, radius: 5, startAngle: 0, endAngle: Math.PI / 2, clockwise: true };
    const matrix = reflectionMatrix({ x: 0, y: 0 }, { x: 1, y: 0 });
    const mirrored = transformEntityByMatrix(arc, matrix) as any;
    const endpointsOf = (entity: any) => {
      const point = (angle: number) => ({ x: entity.center.x + entity.radius * Math.cos(angle), y: entity.center.y + entity.radius * Math.sin(angle) });
      return [point(entity.startAngle), point(entity.endAngle)];
    };
    const [from, to] = endpointsOf(mirrored);
    const expected = [transformPoint({ x: 5, y: 0 }, matrix), transformPoint({ x: 0, y: 5 }, matrix)];

    // As pontas da imagem são as imagens das pontas (em qualquer ordem), e o arco continua o menor trecho de 90°.
    const sameSet = (a: Point2D, b: Point2D) => Math.hypot(a.x - b.x, a.y - b.y) < 1e-9;
    expect((sameSet(from!, expected[0]!) && sameSet(to!, expected[1]!)) || (sameSet(from!, expected[1]!) && sameSet(to!, expected[0]!))).toBe(true);
  });

  it("turns an arc into an elliptical arc under non-uniform scale", () => {
    const arc: CadEntity = { id: "a", layerId: "layer_0", type: "arc", center: { x: 0, y: 0 }, radius: 5, startAngle: 0, endAngle: Math.PI / 2, clockwise: true };
    const result = transformEntityByMatrix(arc, scaleMatrix(2, 1)) as any;

    expect(result.type).toBe("ellipse");
    expect(result.radiusX).toBeCloseTo(10, 9);
    expect(result.radiusY).toBeCloseTo(5, 9);
    expect(Math.abs(result.endAngle - result.startAngle)).toBeCloseTo(Math.PI / 2, 9);
  });

  it("keeps rectangles under rotation and reflection and falls back to a polyline when sheared", () => {
    const rectangle: CadEntity = { id: "r", layerId: "layer_0", type: "rectangle", x: 0, y: 0, width: 10, height: 4 };

    expect(transformEntityByMatrix(rectangle, rotationMatrix(Math.PI / 2))).toMatchObject({ type: "rectangle", width: 10, height: 4 });
    const reflected = transformEntityByMatrix(rectangle, reflectionMatrix({ x: 0, y: 0 }, { x: 1, y: 0 })) as any;
    expect(reflected).toMatchObject({ type: "rectangle", x: 0, y: -4, width: 10, height: 4 });
    const sheared = transformEntityByMatrix(rectangle, { a: 1, b: 0, c: 1, d: 1, e: 0, f: 0 });
    expect(sheared).toMatchObject({ type: "polyline", closed: true });
  });

  it("ignores dimensions", () => {
    const dimension: CadEntity = {
      id: "d", layerId: "layer_0", type: "dimension", dimensionType: "linear",
      definition: { firstPoint: { x: 0, y: 0 }, secondPoint: { x: 1, y: 0 }, dimensionLinePoint: { x: 0, y: 1 }, orientation: "auto" }
    };
    expect(transformEntityByMatrix(dimension, scaleMatrix(2))).toBeNull();
  });
});

describe("block reference transforms", () => {
  const blocks = [VALVE];
  const base = reference({ rotation: 0.3, scaleX: 1.5, scaleY: 1.5 });
  const expandedPoints = (ref: BlockReferenceEntity) => endpoints(expandBlockReference(blocks, ref));

  it("moves, rotates and scales the reference like its expanded geometry", () => {
    const original = expandedPoints(base);

    expectPoints(expandedPoints(moveEntity(base, { x: 7, y: -3 }) as BlockReferenceEntity), original.map((p) => ({ x: p.x + 7, y: p.y - 3 })));
    const pivot = { x: 30, y: 20 };
    const rotation = rotationMatrix(1, pivot);
    expectPoints(expandedPoints(rotateEntity(base, pivot, 1) as BlockReferenceEntity), original.map((p) => transformPoint(p, rotation)));
    const scaling = scaleMatrix(2, 2, pivot);
    expectPoints(expandedPoints(scaleEntity(base, pivot, 2) as BlockReferenceEntity), original.map((p) => transformPoint(p, scaling)));
  });

  it("mirrors the reference like its expanded geometry, even with non-uniform scale", () => {
    const axisStart = { x: 0, y: 20 };
    const axisEnd = { x: 10, y: 35 };
    const matrix = reflectionMatrix(axisStart, axisEnd);
    const mirrored = mirrorEntity(base, axisStart, axisEnd) as BlockReferenceEntity;

    expectPoints(expandedPoints(mirrored), expandedPoints(base).map((p) => transformPoint(p, matrix)));
    // Reflexão e rotação comutam (com sinal): o espelho de uma escala não uniforme girada continua representável.
    const skewed = reference({ rotation: 0.4, scaleX: 3, scaleY: 1 });
    expectPoints(expandedPoints(mirrorEntity(skewed, axisStart, axisEnd) as BlockReferenceEntity), expandedPoints(skewed).map((p) => transformPoint(p, matrix)));
    // Só um cisalhamento (que nenhuma operação do CAD produz sobre uma referência) não é decomponível.
    expect(decomposeBlockLinear({ a: 1, b: 0, c: 1, d: 1 })).toBeNull();
  });

  it("stretches only when the insertion point is inside the window", () => {
    const window = { minX: 90, minY: 40, maxX: 110, maxY: 60 };

    expect(stretchEntity(base, window, { x: 5, y: 0 })).toMatchObject({ position: { x: 105, y: 50 } });
    expect(stretchEntity(base, { minX: 0, minY: 0, maxX: 10, maxY: 10 }, { x: 5, y: 0 })).toBe(base);
  });
});

describe("block bounds and spatial index", () => {
  it("uses the expanded geometry for the bounding box and the spatial index", () => {
    const document: CadDocument = { ...createEmptyDocument("doc_blocks"), blocks: [VALVE], entities: [reference()] };

    expect(entityBoundingBox(document.entities[0]!, document.blocks)).toEqual({ minX: 100, minY: 50, maxX: 110, maxY: 60 });
    expect(getDocumentSpatialIndex(document).query({ minX: 105, minY: 55, maxX: 106, maxY: 56 })).toHaveLength(1);
    expect(getDocumentSpatialIndex(document).query({ minX: 0, minY: 0, maxX: 10, maxY: 10 })).toHaveLength(0);
  });

  it("keeps a selectable minimal box when the definition is missing", () => {
    const box = entityBoundingBox(reference({ blockName: "missing" }), []);
    expect(box.minX).toBeLessThan(100);
    expect(box.maxX).toBeGreaterThan(100);
  });
});

describe("block commands", () => {
  const a = line("a", { x: 0, y: 0 }, { x: 1, y: 0 });
  const b = line("b", { x: 5, y: 5 }, { x: 6, y: 5 });
  const c = line("c", { x: 9, y: 9 }, { x: 9, y: 10 });
  const document: CadDocument = { ...createEmptyDocument("doc_create_block"), entities: [a, b, c] };

  it("replaces the sources by a reference in one step and restores everything on undo", () => {
    const definition: BlockDefinition = { name: "pair", basePoint: { x: 0, y: 0 }, entities: [a, c] };
    const ref = reference({ id: "ref_pair", blockName: "pair", position: { x: 0, y: 0 } });
    const command = new CreateBlockCommand(definition, ["a", "c"], ref);

    const next = command.execute(document);
    expect(next.blocks).toEqual([definition]);
    expect(next.entities.map((entity) => entity.id)).toEqual(["ref_pair", "b"]);
    const undone = command.undo(next);
    expect(undone.entities).toEqual(document.entities);
    expect(undone.blocks).toEqual([]);
    // Redo: a mesma instância refaz o resultado.
    expect(command.execute(undone).entities.map((entity) => entity.id)).toEqual(["ref_pair", "b"]);
  });

  it("adds definitions in one step, keeps the ones that already exist and undoes only what it added", () => {
    const existing: BlockDefinition = { name: "existing", basePoint: { x: 0, y: 0 }, entities: [a] };
    const fresh: BlockDefinition = { name: "fresh", basePoint: { x: 1, y: 1 }, entities: [b] };
    const changed: BlockDefinition = { ...existing, entities: [c] };
    const base: CadDocument = { ...document, blocks: [existing] };
    const command = new AddBlockDefinitionsCommand([changed, fresh, fresh]);
    const next = command.execute(base);

    // O nome repetido (na lista ou no desenho) não é sobrescrito nem duplicado.
    expect(next.blocks).toEqual([existing, fresh]);
    expect(command.undo(next).blocks).toEqual([existing]);
    expect(new AddBlockDefinitionsCommand([existing]).execute(base)).toBe(base);
    // Sem definições novas, o undo não mexe no desenho.
    const noop = new AddBlockDefinitionsCommand([existing]);
    expect(noop.undo(noop.execute(base))).toBe(base);
  });

  it("deletes a definition and restores it at the same position", () => {
    const other: BlockDefinition = { name: "other", basePoint: { x: 0, y: 0 }, entities: [] };
    const withBlocks: CadDocument = { ...document, blocks: [VALVE, other], entities: [reference()] };
    const command = new DeleteBlockDefinitionCommand(VALVE);

    expect(command.execute(withBlocks).blocks).toEqual([other]);
    expect(command.undo(command.execute(withBlocks)).blocks).toEqual([VALVE, other]);
    expect(blockIsReferenced(withBlocks, "valve")).toBe(true);
    expect(blockIsReferenced(withBlocks, "other")).toBe(false);
  });
});

const DIM: DimensionEntity = {
  id: "d1", layerId: "layer_0", type: "dimension", dimensionType: "linear",
  definition: { firstPoint: { x: 0, y: 0 }, secondPoint: { x: 100, y: 0 }, dimensionLinePoint: { x: 50, y: -10 }, orientation: "horizontal" }
};

describe("dimensions inside blocks", () => {
  const blocks: BlockDefinition[] = [{ name: "plate", basePoint: { x: 0, y: 0 }, entities: [DIM] }];
  const insert = (extra: Partial<BlockReferenceEntity> = {}) => reference({ blockName: "plate", position: { x: 0, y: 0 }, ...extra });
  const textOf = (entities: ReadonlyArray<CadEntity>) => entities.find((entity) => entity.type === "text") as Extract<CadEntity, { type: "text" }>;

  it("draws the dimension and keeps the value measured in the definition when scaled", () => {
    const text = textOf(expandBlockReference(blocks, insert({ scaleX: 2, scaleY: 2 })));

    expect(text.content).toBe("100.00 mm");
    expect(text.height).toBeCloseTo(24, 9);
    expect(text.position.x).toBeCloseTo(100, 9);
  });

  it("keeps the text readable in mirrored and turned insertions", () => {
    for (const extra of [{ scaleX: -1 }, { rotation: Math.PI }]) {
      expect(Math.cos(textOf(expandBlockReference(blocks, insert(extra))).rotation ?? 0)).toBeCloseTo(1, 9);
    }
  });

  it("follows the dimension style of the drawing, also when it changes", () => {
    const document = createEmptyDocument("d");
    const reference_ = insert();
    const taller = { ...document, dimensionStyles: document.dimensionStyles.map((style) => ({ ...style, textHeight: 30 })) };

    expect(textOf(expandBlockReference(blocks, reference_, document)).height).toBe(12);
    expect(textOf(expandBlockReference(blocks, reference_, taller)).height).toBe(30);
    expect(entityBoundingBox(reference_, blocks, taller).minY).toBeLessThan(entityBoundingBox(reference_, blocks, document).minY);
  });

  it("fills arrows and dots and breaks the line at the text", () => {
    const arrows = dimensionPrimitives({ ...DIM, styleOverride: { arrowType: "arrow" } });
    expect(arrows.filter((part) => part.type === "polyline" && part.filled === true)).toHaveLength(2);
    // Duas linhas de extensão e a linha de cota em dois trechos.
    expect(arrows.filter((part) => part.type === "line")).toHaveLength(4);
    const dots = dimensionPrimitives({ ...DIM, styleOverride: { arrowType: "dot" } });
    expect(dots.filter((part) => part.type === "polyline" && part.filled === true)).toHaveLength(2);
  });

  it("explodes every dimension type to the same drawing in turned and mirrored insertions", () => {
    const at = (x: number, y: number) => ({ x, y });
    const dimension = (id: string, dimensionType: DimensionEntity["dimensionType"], definition: unknown): DimensionEntity =>
      // Com setas: o traço inclinado (tick) é sempre "/" numa cota solta e gira junto com o desenho do bloco.
      ({ id, layerId: "layer_0", type: "dimension", dimensionType, definition: definition as DimensionEntity["definition"], styleOverride: { arrowType: "arrow" } });
    const all = [
      dimension("l", "linear", { firstPoint: at(0, 0), secondPoint: at(70, 20), dimensionLinePoint: at(35, -20), orientation: "horizontal" }),
      dimension("a", "aligned", { firstPoint: at(100, 20), secondPoint: at(160, -10), dimensionLinePoint: at(120, -30) }),
      dimension("r", "radius", { center: at(220, 0), radius: 20, leaderEndPoint: at(250, -30) }),
      dimension("d", "diameter", { center: at(310, 0), radius: 20, leaderEndPoint: at(340, -30) }),
      dimension("g", "angular", { vertex: at(390, 20), firstPoint: at(450, 20), secondPoint: at(420, -30), arcPoint: at(430, 0) })
    ];
    // Só pontos das linhas e a posição do texto, arredondados e sem depender da ordem.
    const drawing = (entities: ReadonlyArray<CadEntity>) => entities.flatMap((entity) => {
      const points = entity.type === "line" ? [entity.start, entity.end] : entity.type === "text" ? [entity.position] : [];
      return points.map((point) => `${entity.type} ${(point.x + 0).toFixed(4)} ${(point.y + 0).toFixed(4)}`.replace(/-0\.0000/g, "0.0000"));
    }).sort();
    const library: BlockDefinition[] = [{ name: "dims", basePoint: at(0, 0), entities: all }];

    for (const extra of [{ rotation: Math.PI / 2 }, { rotation: Math.PI }, { scaleX: -1 }, { scaleY: -1 }]) {
      const inserted = reference({ blockName: "dims", position: at(10, 5), ...extra });
      const exploded = explodeBlockReference(library, inserted, (source) => source.id) as DimensionEntity[];

      expect(exploded.map((entity) => entity.type)).toEqual(all.map(() => "dimension"));
      expect(drawing(exploded.flatMap((entity) => dimensionPrimitives(entity)))).toEqual(drawing(expandBlockReference(library, inserted)));
    }
  });

  it("explodes back to a real dimension when the insertion allows it", () => {
    const [scaled] = explodeBlockReference(blocks, insert({ scaleX: 3, scaleY: 3, rotation: Math.PI / 2 }), () => "x") as DimensionEntity[];
    expect(scaled).toMatchObject({ type: "dimension", dimensionType: "linear", definition: { orientation: "vertical" } });
    expect((scaled!.definition as any).secondPoint.y).toBeCloseTo(300, 9);

    expect(transformDimensionByMatrix(DIM, rotationMatrix(Math.PI / 6))).toMatchObject({ dimensionType: "aligned" });
    const stretched = explodeBlockReference(blocks, insert({ scaleX: 2 }), () => "x");
    expect(stretched.every((entity) => entity.type !== "dimension")).toBe(true);
    expect(new Set(stretched.map((entity) => entity.id)).size).toBe(stretched.length);
  });
});

describe("block editing", () => {
  const nut: BlockDefinition = { name: "nut", basePoint: { x: 0, y: 0 }, entities: [line("n", { x: 0, y: 0 }, { x: 1, y: 0 })] };
  const bolt: BlockDefinition = {
    name: "bolt", basePoint: { x: 0, y: 0 },
    entities: [{ id: "in", layerId: "layer_0", type: "block", blockName: "nut", position: { x: 0, y: 0 } }]
  };
  const insertBolt = reference({ blockName: "bolt", position: { x: 0, y: 0 }, layerId: "layer_0" });
  const drawing = (): CadDocument => ({ ...createEmptyDocument("doc"), blocks: [nut, bolt], entities: [insertBolt] });
  const lengths = (document: CadDocument) =>
    expandBlockReference(document.blocks, insertBolt, document).map((entity) => (entity as LineEntity).end.x);

  it("saves a nested block and every insertion follows, with a single undo", () => {
    const history = new CommandHistory(drawing());
    expect(lengths(history.currentDocument)).toEqual([1]);

    const edit = createBlockEditDocument(history.currentDocument, "nut")!;
    history.execute(new RedefineBlockCommand("nut", { ...edit, entities: [line("n", { x: 0, y: 0 }, { x: 7, y: 0 })] }));

    expect(lengths(history.currentDocument)).toEqual([7]);
    expect(history.currentDocument.entities).toEqual([insertBolt]);
    expect(history.undo().blocks).toEqual([nut, bolt]);
    expect(lengths(history.currentDocument)).toEqual([1]);
  });

  it("changes the base point as an editor step", () => {
    const editor = new CommandHistory(createBlockEditDocument(drawing(), "nut")!);
    editor.execute(new SetBlockBasePointCommand("nut", { x: 1, y: 0 }));
    const saved = new RedefineBlockCommand("nut", editor.currentDocument).execute(drawing());

    expect(lengths(saved)).toEqual([0]);
    expect(editor.undo().blocks![0]!.basePoint).toEqual({ x: 0, y: 0 });
  });

  it("keeps layers from the session and moves orphans of a deleted one to layer 0", () => {
    const layer = { id: "aux", name: "Aux", color: "#ff0000", visible: true, locked: false, order: 1 };
    const base = drawing();
    const before: CadDocument = { ...base, layers: [...base.layers, layer], entities: [{ ...insertBolt, layerId: "aux" }] };
    const edit = new DeleteLayerCommand("aux").execute(createBlockEditDocument(before, "nut")!);
    const saved = new RedefineBlockCommand("nut", edit).execute(before);

    expect(saved.layers.map((item) => item.id)).toEqual(["layer_0"]);
    expect(saved.entities[0]!.layerId).toBe("layer_0");
  });

  it("refuses an empty block and cycles", () => {
    const edit = createBlockEditDocument(drawing(), "nut")!;
    const self: CadEntity = { id: "s", layerId: "layer_0", type: "block", blockName: "bolt", position: { x: 0, y: 0 } };

    expect([...blockNamesContaining(edit.blocks, "nut")].sort()).toEqual(["bolt", "nut"]);
    expect(blockRedefinitionProblem({ ...edit, entities: [] }, "nut")).toBe("empty");
    expect(blockRedefinitionProblem({ ...edit, entities: [self] }, "nut")).toBe("cycle");
    expect(blockRedefinitionProblem(edit, "nut")).toBeNull();
  });
});

describe("block attributes", () => {
  const attdef = (id: string, tag: string, extra: Partial<TextEntity["attribute"]> = {}, position: Point2D = { x: 10, y: 0 }): TextEntity => ({
    id,
    layerId: "layer_0",
    type: "text",
    position,
    content: tag,
    height: 4,
    attribute: { tag, defaultValue: `${tag}-default`, ...extra }
  });
  const PUMP: BlockDefinition = {
    name: "pump",
    basePoint: { x: 0, y: 0 },
    entities: [
      line("body", { x: 0, y: 0 }, { x: 10, y: 0 }),
      attdef("a1", "TAG"),
      attdef("a2", "MODEL", { invisible: true }, { x: 10, y: 6 }),
      attdef("a3", "MAKER", { constant: true, defaultValue: "ACME" }, { x: 10, y: 12 })
    ]
  };
  const insert = (extra: Partial<BlockReferenceEntity> = {}): BlockReferenceEntity => ({
    id: "p1",
    layerId: "equipment",
    type: "block",
    blockName: "pump",
    position: { x: 100, y: 100 },
    attributes: createAttributeValues(PUMP, { TAG: "B-101", MODEL: "X2" })!,
    ...extra
  });
  const texts = (entities: ReadonlyArray<CadEntity>) => entities.filter((entity): entity is TextEntity => entity.type === "text");
  const documentWith = (...entities: CadEntity[]): CadDocument => ({ ...createEmptyDocument(), blocks: [PUMP], entities });

  it("shows the values of the insert, following ATTDISP", () => {
    expect(texts(expandBlockReference([PUMP], insert())).map((text) => text.content)).toEqual(["B-101", "ACME"]);
    expect(texts(expandBlockReference([PUMP], insert(), { attributeDisplay: "on" })).map((text) => text.content)).toEqual(["B-101", "X2", "ACME"]);
    expect(texts(expandBlockReference([PUMP], insert(), { attributeDisplay: "off" }))).toEqual([]);

    const [tag] = texts(expandBlockReference([PUMP], insert()));
    expect(tag!.position).toEqual({ x: 110, y: 100 });
    expect(tag!.layerId).toBe("equipment");
    expect(tag!.attribute).toBeUndefined();
  });

  it("stores values only for non-constant attributes and falls back to the default", () => {
    expect(createAttributeValues(PUMP)).toEqual({ TAG: { value: "TAG-default" }, MODEL: { value: "MODEL-default" } });
    const bare = insert();
    const { attributes: _attributes, ...without } = bare;
    expect(referenceAttributes([PUMP], without).map((entry) => entry.value)).toEqual(["TAG-default", "MODEL-default", "ACME"]);
  });

  it("applies the overrides of the insert in definition coordinates", () => {
    const reference = insert({
      rotation: Math.PI / 2,
      scaleX: 2,
      scaleY: 2,
      attributes: { TAG: { value: "B-7", position: { x: 0, y: 5 }, height: 3, color: "#ff0000", layerId: "notes" }, MODEL: { invisible: false, value: "M" } }
    });
    const [tag, model] = texts(expandBlockReference([PUMP], reference));

    expect(tag).toMatchObject({ content: "B-7", height: 6, color: "#ff0000", layerId: "notes" });
    expectPoints([tag!.position], [{ x: 90, y: 100 }]);
    expect(model!.content).toBe("M");
  });

  it("finds definition coordinates back from a drawing point", () => {
    const reference = insert({ rotation: 0.7, scaleX: -1.5, scaleY: 2 });
    const [tag] = texts(expandBlockReference([PUMP], reference));
    expectPoints([pointInBlockDefinition(reference, PUMP, tag!.position)], [{ x: 10, y: 0 }]);
  });

  it("keeps mirrored attributes readable in the mirrored region", () => {
    // Espelho no eixo vertical: a leitura continua da esquerda para a direita e a âncora passa à direita.
    const [horizontal] = texts(expandBlockReference([PUMP], insert({ scaleX: -1 })));
    expect(horizontal!.rotation ?? 0).toBeCloseTo(0, 9);
    expect(horizontal!.horizontalAlign).toBe("right");

    // Espelho no eixo horizontal: o texto passa a pender da linha de base.
    const [vertical] = texts(expandBlockReference([PUMP], insert({ scaleY: -1 })));
    expect(vertical!.rotation ?? 0).toBeCloseTo(0, 9);
    expect(vertical!.verticalAlign).toBe("top");
  });

  it("explodes to the definitions and bursts to the values", () => {
    const exploded = explodeBlockReference([PUMP], insert(), (_source, index) => `e${index}`);
    expect(texts(exploded).map((text) => [text.content, text.attribute?.tag])).toEqual([["TAG", "TAG"], ["MODEL", "MODEL"], ["MAKER", "MAKER"]]);

    const burst = explodeBlockReference([PUMP], insert(), (_source, index) => `b${index}`, undefined, "value");
    expect(texts(burst).map((text) => [text.content, text.attribute])).toEqual([["B-101", undefined], ["ACME", undefined]]);
  });

  it("keeps values when the block is redefined, following renamed tags", () => {
    const document = documentWith(insert());
    const edit = createBlockEditDocument(document, "pump")!;
    const renamed = { ...edit, entities: edit.entities.map((entity) => (entity.id === "a1" ? attdef("a1", "CODE") : entity)) };
    const history = new CommandHistory(document);
    const saved = history.execute(new RedefineBlockCommand("pump", renamed));
    const reference = saved.entities[0] as BlockReferenceEntity;

    expect(reference.attributes).toEqual({ MODEL: { value: "X2" }, CODE: { value: "B-101" } });
    expect(history.undo()).toEqual(document);
  });

  it("refuses a definition with a repeated tag", () => {
    const edit = createBlockEditDocument(documentWith(insert()), "pump")!;
    expect(blockRedefinitionProblem({ ...edit, entities: [...edit.entities, attdef("a4", "TAG")] }, "pump")).toBe("duplicate-tag");
    expect(normalizeAttributeTag("  tag do equipamento ")).toBe("TAG_DO_EQUIPAMENTO");
  });

  it("synchronizes overrides away, keeping values, with undo", () => {
    const document = documentWith(insert({ attributes: { TAG: { value: "B-9", position: { x: 1, y: 1 } }, OLD: { value: "gone" } } }));
    const history = new CommandHistory(document);
    const synced = history.execute(new SyncBlockAttributesCommand("pump"));

    expect((synced.entities[0] as BlockReferenceEntity).attributes).toEqual({ TAG: { value: "B-9" }, MODEL: { value: "MODEL-default" } });
    expect(history.undo()).toEqual(document);
  });

  it("reorders attribute definitions in place", () => {
    const document = documentWith(insert());
    const history = new CommandHistory(document);
    const reordered = history.execute(new ReorderBlockAttributesCommand("pump", ["MAKER", "TAG", "MODEL"]));

    expect(reordered.blocks![0]!.entities.map((entity) => entity.id)).toEqual(["body", "a3", "a1", "a2"]);
    expect(history.undo()).toEqual(document);
  });

  it("changes ATTDISP with undo and refreshes cached geometry", () => {
    const document = documentWith(insert());
    const history = new CommandHistory(document);
    const before = getDocumentSpatialIndex(document);
    const off = history.execute(new SetAttributeDisplayCommand("off"));

    expect(off.attributeDisplay).toBe("off");
    expect(getDocumentSpatialIndex(off)).not.toBe(before);
    expect(history.undo()).toEqual(document);
  });

  it("moves attribute overrides off a deleted layer, with undo", () => {
    const base = documentWith(insert({ attributes: { TAG: { value: "1", layerId: "notes" } } }));
    const document: CadDocument = { ...base, layers: [...base.layers, { id: "notes", name: "Notes", color: "#fff", visible: true, locked: false, order: 1 }] };
    const history = new CommandHistory(document);
    const deleted = history.execute(new DeleteLayerCommand("notes"));

    expect((deleted.entities[0] as BlockReferenceEntity).attributes).toEqual({ TAG: { value: "1" } });
    expect(history.undo()).toEqual(document);
  });

  it("carries the values through move, mirror and nested inserts", () => {
    const moved = moveEntity(insert(), { x: 5, y: 5 }) as BlockReferenceEntity;
    const mirrored = mirrorEntity(insert(), { x: 0, y: 0 }, { x: 0, y: 1 }) as BlockReferenceEntity;
    expect(moved.attributes!.TAG!.value).toBe("B-101");
    expect(mirrored.attributes!.TAG!.value).toBe("B-101");

    const skid: BlockDefinition = { name: "skid", basePoint: { x: 0, y: 0 }, entities: [insert({ id: "inner", position: { x: 0, y: 0 } })] };
    const outer: BlockReferenceEntity = { id: "o", layerId: "layer_0", type: "block", blockName: "skid", position: { x: 1, y: 1 } };
    expect(texts(expandBlockReference([PUMP, skid], outer)).map((text) => text.content)).toEqual(["B-101", "ACME"]);
  });

  it("stores height, rotation and justification typed as seen in the drawing", () => {
    const definition = attributeDefinitions([{
      id: "a", layerId: "layer_0", type: "text", position: { x: 0, y: 0 }, content: "TAG", height: 2,
      attribute: { tag: "TAG", defaultValue: "x" }
    }])[0]!;
    const block: BlockDefinition = { name: "b", basePoint: { x: 0, y: 0 }, entities: [definition] };

    // Inserções giradas, com escalas diferentes em X e Y e espelhadas.
    for (const [scaleX, scaleY, turn] of [[2, 2, 0.4], [3, 1.5, 1.1], [-2, 2, -0.3], [1, -2, 2.5]] as const) {
      const reference: BlockReferenceEntity = { id: "r", layerId: "layer_0", type: "block", blockName: "b", position: { x: 5, y: 7 }, rotation: turn, scaleX, scaleY };
      const stored = attributeValueFromDrawing(reference, block, definition, { value: "v" }, { height: 8, rotation: -0.25, horizontalAlign: "right" });
      const placed = attributeInDrawing({ ...reference, attributes: { TAG: stored } }, block, definition);

      expect(placed.height).toBeCloseTo(8, 9);
      expect(placed.rotation).toBeCloseTo(-0.25, 9);
      expect(placed.horizontalAlign).toBe("right");
      expect(stored.value).toBe("v");
    }
  });
});
