import { describe, expect, it } from "vitest";
import {
  annotationPrimitives,
  CommandHistory,
  coordinateRows,
  coordinateTableContents,
  createEmptyDocument,
  createTerrainSampler,
  CreateEntityCommand,
  defaultAnnotationTextHeight,
  entityBoundingBox,
  explodeBlockReference,
  expandBlockReference,
  levelMarkElevation,
  MoveEntitiesCommand,
  moveEntity,
  mirrorEntity,
  planAnnotationRefresh,
  RefreshAnnotationsCommand,
  rotateEntity,
  scaleEntity,
  slopeMarkRise,
  slopeMarkText,
  stretchEntity,
  translateDocumentToUtm,
  vertexLabelTexts,
  withTerrainFollow,
  type CadDocument,
  type CadEntity,
  type CoordinateTableEntity,
  type LevelMarkEntity,
  type PointEntity,
  type SlopeMarkEntity
} from "./index";

const point = (id: string, x: number, y: number, elevation: number, name?: string): PointEntity => ({
  id,
  type: "point",
  layerId: "layer_0",
  position: { x, y },
  elevation,
  ...(name !== undefined ? { name } : {})
});

// Plano inclinado: cota = 10 + x/10000 (mm) → 2 % ... 100 mm a cada 1000 m não; ver os valores abaixo.
const terrain = (): CadDocument => ({
  ...createEmptyDocument("t"),
  units: "m",
  entities: [point("p1", 0, 0, 10, "P1"), point("p2", 100, 0, 12, "P2"), point("p3", 0, -100, 10, "P10"), point("p4", 100, -100, 12, "P3")]
});

const level = (overrides: Partial<LevelMarkEntity> = {}): LevelMarkEntity => ({
  id: "l1",
  type: "annotation",
  kind: "level",
  layerId: "layer_0",
  position: { x: 50, y: -50 },
  textPoint: { x: 54, y: -54 },
  textHeight: 2,
  symbol: "plan",
  value: { source: "terrain", elevation: 11 },
  decimals: 2,
  ...overrides
});

const slope = (overrides: Partial<SlopeMarkEntity> = {}): SlopeMarkEntity => ({
  id: "s1",
  type: "annotation",
  kind: "slope",
  layerId: "layer_0",
  start: { x: 0, y: -50 },
  end: { x: 100, y: -50 },
  textHeight: 2,
  metersPerUnit: 1,
  value: { source: "terrain", startElevation: 10, endElevation: 12 },
  format: "percent",
  decimals: 2,
  prefix: "i = ",
  arrow: "downhill",
  ...overrides
});

describe("terreno", () => {
  it("lê a cota do ponto, da curva de nível e da superfície, nessa ordem", () => {
    const base = terrain();
    const document: CadDocument = {
      ...base,
      entities: [...base.entities, { id: "c", type: "polyline", layerId: "layer_0", points: [{ x: 20, y: 0 }, { x: 20, y: -100 }], closed: false, elevation: 99 }]
    };
    const sampler = createTerrainSampler(document);

    expect(sampler.elevationAt({ x: 100, y: 0 })).toMatchObject({ elevation: 12, from: "point" });
    expect(sampler.elevationAt({ x: 20, y: -30 })).toMatchObject({ elevation: 99, from: "contour" });
    expect(sampler.elevationAt({ x: 50, y: -50 })?.from).toBe("surface");
    expect(sampler.elevationAt({ x: 50, y: -50 })?.elevation).toBeCloseTo(11, 9);
    expect(sampler.elevationAt({ x: 500, y: 0 })).toBeNull();
    // Com tolerância maior, um clique perto da curva apanha a curva.
    expect(sampler.elevationAt({ x: 21, y: -30 }, 2)?.from).toBe("contour");
  });

  it("relê o terreno quando a anotação é movida, num único desfazer", () => {
    const history = new CommandHistory({ ...terrain(), entities: [...terrain().entities, level()] });
    const command = withTerrainFollow(new MoveEntitiesCommand(["l1"], { x: 25, y: 0 }), history.currentDocument);

    history.execute(command);
    const moved = history.currentDocument.entities.find((entity) => entity.id === "l1") as LevelMarkEntity;
    expect(moved.position.x).toBe(75);
    expect(levelMarkElevation(moved)).toBeCloseTo(11.5, 9);

    history.undo();
    const restored = history.currentDocument.entities.find((entity) => entity.id === "l1") as LevelMarkEntity;
    expect(restored.position.x).toBe(50);
    expect(levelMarkElevation(restored)).toBeCloseTo(11, 9);

    history.redo();
    expect(levelMarkElevation(history.currentDocument.entities.find((entity) => entity.id === "l1") as LevelMarkEntity)).toBeCloseTo(11.5, 9);
  });

  it("devolve o próprio comando quando nada ligado ao terreno é afetado", () => {
    const manual = level({ value: { source: "manual", elevation: 1 } });
    const document = { ...terrain(), entities: [...terrain().entities, manual] };
    const command = new MoveEntitiesCommand(["l1"], { x: 1, y: 0 });

    expect(withTerrainFollow(command, document)).toBe(command);
    const create = new CreateEntityCommand({ id: "n", type: "line", layerId: "layer_0", start: { x: 0, y: 0 }, end: { x: 1, y: 1 } });
    expect(withTerrainFollow(create, { ...terrain(), entities: [...terrain().entities, level()] })).toBe(create);
  });

  it("atualiza cotas e declividades depois que os pontos mudam, inclusive em layouts", () => {
    const changed: CadDocument = {
      ...terrain(),
      entities: [...terrain().entities.map((entity) => (entity.type === "point" && entity.id === "p2" ? { ...entity, elevation: 14 } : entity)), level(), slope(), level({ id: "fora", position: { x: 900, y: 0 } })]
    };
    const plan = planAnnotationRefresh(changed.entities, changed);

    expect(plan.checked).toBe(3);
    expect(plan.missing).toBe(1);
    expect(plan.entities.map((entity) => entity.id)).toEqual(["l1", "s1"]);

    const history = new CommandHistory(changed);
    history.execute(new RefreshAnnotationsCommand(plan.entities));
    expect(slopeMarkText(history.currentDocument.entities.find((entity) => entity.id === "s1") as SlopeMarkEntity)).not.toBe("i = 2,00%");
    history.undo();
    expect(history.currentDocument.entities.find((entity) => entity.id === "s1")).toBe(changed.entities.find((entity) => entity.id === "s1"));
  });
});

describe("rótulos de vértice da tabela", () => {
  const square: CadEntity = { id: "q", type: "polyline", layerId: "layer_0", closed: true, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }] };

  const withTable = (): CadDocument => {
    const source = { type: "vertices" as const, entityId: "q", labelPrefix: "V", terrainElevation: false };
    const data = coordinateRows({ ...terrain(), entities: [square] }, source)!;
    const texts = vertexLabelTexts(data.positions, data.rows.map((row) => row.label), 1, "layer_0", (index) => `t${index + 1}`);
    const table: CoordinateTableEntity = {
      id: "t", type: "annotation", kind: "table", layerId: "layer_0", position: { x: 0, y: 0 }, textHeight: 1, title: "V",
      columns: ["point"], rows: data.rows, georeferenced: false, decimals: 2, closed: true,
      source: { ...source, labels: texts.map((text, index) => ({ id: text.id, at: data.positions[index]! })) }
    };

    return { ...terrain(), entities: [square, table, ...texts] };
  };
  const reshape = (document: CadDocument, points: ReadonlyArray<{ x: number; y: number }>): CadDocument => ({
    ...document,
    entities: document.entities.map((entity) => (entity.id === "q" ? ({ ...entity, points } as CadEntity) : entity))
  });
  const textAt = (document: CadDocument, id: string) => {
    const entity = document.entities.find((candidate) => candidate.id === id);
    return entity?.type === "text" ? entity.position : null;
  };

  it("não mexe em nada sem mudança, nem no rótulo ajustado à mão", () => {
    const document = withTable();
    const adjusted = { ...document, entities: document.entities.map((entity) => (entity.id === "t1" ? ({ ...entity, position: { x: -5, y: -5 } } as CadEntity) : entity)) };

    expect(planAnnotationRefresh(adjusted.entities, adjusted)).toMatchObject({ entities: [], added: [], removed: [], updated: 0 });
  });

  it("leva o rótulo do vértice movido, cria o do vértice novo e desfaz tudo de uma vez", () => {
    const changed = reshape(withTable(), [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 10 }, { x: 5, y: 15 }, { x: 0, y: 10 }]);
    const plan = planAnnotationRefresh(changed.entities, changed);
    const history = new CommandHistory(changed);
    history.execute(new RefreshAnnotationsCommand(plan.entities, plan.added, plan.removed));
    const after = history.currentDocument;

    expect(plan.updated).toBe(1);
    expect(textAt(after, "t1")).toEqual(textAt(changed, "t1"));
    expect(textAt(after, "t3")!.x).toBeGreaterThan(20);
    expect(plan.added).toHaveLength(1);
    expect(after.entities).toHaveLength(changed.entities.length + 1);
    expect(planAnnotationRefresh(after.entities, after).updated).toBe(0);
    history.undo();
    expect(history.currentDocument.entities).toEqual(changed.entities);
  });

  it("remove o rótulo do vértice que saiu e o devolve no desfazer; apagado continua apagado", () => {
    const changed = reshape(withTable(), [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }]);
    const plan = planAnnotationRefresh(changed.entities, changed);
    const history = new CommandHistory(changed);
    history.execute(new RefreshAnnotationsCommand(plan.entities, plan.added, plan.removed));

    expect(plan.removed).toEqual(["t4"]);
    expect(textAt(history.currentDocument, "t4")).toBeNull();
    history.undo();
    expect(history.currentDocument.entities).toEqual(changed.entities);

    const erased = reshape(withTable(), [{ x: 0, y: 0 }, { x: 12, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]);
    const without = { ...erased, entities: erased.entities.filter((entity) => entity.id !== "t2") };
    expect(planAnnotationRefresh(without.entities, without).added).toEqual([]);
  });
});

describe("valores e transformações", () => {
  it("escreve a declividade com a seta para onde desce", () => {
    expect(slopeMarkRise(slope())).toBeCloseTo(0.02, 12);
    expect(slopeMarkText(slope())).toBe("i = 2,00%");
    expect(slopeMarkText(slope({ arrow: "forward" }))).toBe("i = +2,00%");
    expect(slopeMarkText(slope({ value: { source: "manual", rise: -0.5 }, format: "ratio", prefix: "" }))).toBe("1:2,00");
  });

  it("a cota de corte acompanha a altura e a de terreno não muda sozinha ao mover", () => {
    const reference = level({ value: { source: "reference", reference: { y: -50, elevation: 3, metersPerUnit: 1 } } });

    expect(levelMarkElevation(reference)).toBe(3);
    expect(levelMarkElevation(moveEntity(reference, { x: 10, y: -2 }) as LevelMarkEntity)).toBe(5);
    expect(levelMarkElevation(moveEntity(level(), { x: 10, y: -2 }) as LevelMarkEntity)).toBe(11);
  });

  it("gira, escala, espelha e estica", () => {
    const rotated = rotateEntity(level(), { x: 0, y: 0 }, Math.PI / 2) as LevelMarkEntity;
    // O texto mantém a posição em relação ao ponto.
    expect(rotated.textPoint.x - rotated.position.x).toBeCloseTo(4, 9);
    expect(rotated.textPoint.y - rotated.position.y).toBeCloseTo(-4, 9);

    const scaled = scaleEntity(slope(), { x: 0, y: -50 }, 2) as SlopeMarkEntity;
    expect(scaled.end.x).toBe(200);
    expect(scaled.textHeight).toBe(4);

    const mirrored = mirrorEntity(level(), { x: 0, y: 0 }, { x: 0, y: 1 }) as LevelMarkEntity;
    expect(mirrored.position.x).toBeCloseTo(-50, 9);
    expect(mirrored.textPoint.x).toBeLessThan(mirrored.position.x);

    const textOnly = stretchEntity(level(), { minX: 53, minY: -55, maxX: 55, maxY: -53 }, { x: 5, y: 0 }) as LevelMarkEntity;
    expect(textOnly.position).toEqual({ x: 50, y: -50 });
    expect(textOnly.textPoint).toEqual({ x: 59, y: -54 });
  });

  it("tem desenho e envoltório derivados", () => {
    const primitives = annotationPrimitives(level());

    expect(primitives.some((part) => part.type === "text" && part.content === "+11,00")).toBe(true);
    expect(primitives.every((part) => part.id === "l1")).toBe(true);
    const box = entityBoundingBox(level());
    expect(box.minX).toBeLessThan(50);
    expect(box.maxX).toBeGreaterThan(54);
  });

  it("dentro de um bloco é desenhada com o valor da definição, e explode volta a anotação", () => {
    const definition = level({ position: { x: 0, y: 0 }, textPoint: { x: 4, y: -4 }, value: { source: "reference", reference: { y: 0, elevation: 3, metersPerUnit: 1 } } });
    const blocks = [{ name: "B", basePoint: { x: 0, y: 0 }, entities: [definition] as CadEntity[] }];
    const reference = { id: "r", type: "block" as const, layerId: "layer_0", blockName: "B", position: { x: 10, y: -7 }, scaleX: 2, scaleY: 2 };
    const expanded = expandBlockReference(blocks, reference);

    expect(expanded.some((part) => part.type === "text" && part.content === "+3,00")).toBe(true);
    const exploded = explodeBlockReference(blocks, reference, () => "novo");
    expect(exploded).toHaveLength(1);
    expect(exploded[0]!.type).toBe("annotation");
    expect(levelMarkElevation(exploded[0] as LevelMarkEntity)).toBeCloseTo(3, 12);
    // Escala diferente em X e Y vira o desenho.
    expect(explodeBlockReference(blocks, { ...reference, scaleY: 3 }, () => "novo").length).toBeGreaterThan(3);
  });

  it("a exportação em UTM não muda o valor das cotas de corte", () => {
    const reference = level({ value: { source: "reference", reference: { y: -50, elevation: 3, metersPerUnit: 1 } } });
    const document: CadDocument = { ...terrain(), georeference: { datum: "SIRGAS2000", zone: 23, hemisphere: "S", originEasting: 300000, originNorthing: 7400000 }, entities: [reference] };

    expect(levelMarkElevation(translateDocumentToUtm(document).entities[0] as LevelMarkEntity)).toBeCloseTo(3, 9);
  });

  it("sugere 1,5 m de texto em desenho de topografia e o do estilo de cota nos demais", () => {
    expect(defaultAnnotationTextHeight(terrain())).toBe(1.5);
    expect(defaultAnnotationTextHeight(createEmptyDocument("x"))).toBe(12);
  });
});

describe("tabela de coordenadas", () => {
  it("lista os pontos em ordem natural, com E/N quando há georreferência", () => {
    const local = coordinateRows(terrain(), { type: "points" })!;

    expect(local.rows.map((row) => row.label)).toEqual(["P1", "P2", "P3", "P10"]);
    expect(local.georeferenced).toBe(false);
    // Y para cima, em metros.
    expect(local.rows[3]).toMatchObject({ easting: 0, northing: 100, elevation: 10 });

    const referenced = coordinateRows({ ...terrain(), georeference: { datum: "SIRGAS2000", zone: 23, hemisphere: "S", originEasting: 300000, originNorthing: 7400000 } }, { type: "points", entityIds: ["p2"] })!;
    expect(referenced.rows).toEqual([{ label: "P2", easting: 300100, northing: 7400000, elevation: 12 }]);
  });

  it("dá distâncias, azimutes, área e perímetro de um polígono", () => {
    const base = terrain();
    const document: CadDocument = {
      ...base,
      entities: [...base.entities, { id: "lote", type: "polyline", layerId: "layer_0", points: [{ x: 0, y: 0 }, { x: 0, y: -40 }, { x: 30, y: -40 }, { x: 30, y: 0 }], closed: true }]
    };
    const data = coordinateRows(document, { type: "vertices", entityId: "lote", labelPrefix: "V", terrainElevation: true })!;
    const contents = coordinateTableContents({ columns: ["point", "distance", "azimuth", "elevation"], rows: data.rows, georeferenced: false, decimals: 2, closed: data.closed });

    expect(contents.area).toBeCloseTo(1200, 6);
    expect(contents.perimeter).toBeCloseTo(140, 9);
    expect(contents.rows[0]).toEqual(["V1", "40,00", "0°00'00\"", "10,00"]);
    expect(contents.rows[3]![2]).toBe("270°00'00\"");
    expect(coordinateRows(document, { type: "vertices", entityId: "sumiu", labelPrefix: "V", terrainElevation: false })).toBeNull();
  });

  it("atualiza as linhas quando os pontos de origem mudam", () => {
    const data = coordinateRows(terrain(), { type: "points" })!;
    const table: CoordinateTableEntity = { id: "t", type: "annotation", kind: "table", layerId: "layer_0", position: { x: 0, y: 0 }, textHeight: 2, title: "PONTOS", columns: ["point", "elevation"], rows: data.rows, georeferenced: false, decimals: 2, closed: false, source: { type: "points" } };
    const document = { ...terrain(), entities: [...terrain().entities, table] };

    expect(planAnnotationRefresh(document.entities, document).entities).toEqual([]);
    const more = { ...document, entities: [...document.entities, point("p5", 5, 5, 7, "P4")] };
    const plan = planAnnotationRefresh(more.entities, more);
    expect((plan.entities[0] as CoordinateTableEntity).rows).toHaveLength(5);
  });
});
