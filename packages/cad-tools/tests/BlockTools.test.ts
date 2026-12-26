import { createEmptyDocument, expandBlockReference, type BlockDefinition, type BlockReferenceEntity, type CadDocument, type CadEntity } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import { AttributeDefinitionTool, BlockBasePointTool, BlockTool, ExplodeTool, InsertTool, SelectTool, ToolRegistry, type AttributeDefinitionRequest, type AttributeValuesRequest } from "../src";
import { createKeyboardEvent, createMockToolContext, createPointerEvent } from "./testContext";

const LINE_A: CadEntity = { id: "a", layerId: "layer_0", type: "line", start: { x: 10, y: 10 }, end: { x: 20, y: 10 } };
const LINE_B: CadEntity = { id: "b", layerId: "layer_0", type: "line", start: { x: 20, y: 10 }, end: { x: 20, y: 20 } };
const DIMENSION: CadEntity = {
  id: "d", layerId: "layer_0", type: "dimension", dimensionType: "linear",
  definition: { firstPoint: { x: 0, y: 0 }, secondPoint: { x: 5, y: 0 }, dimensionLinePoint: { x: 0, y: 3 }, orientation: "auto" }
};

function documentWith(entities: ReadonlyArray<CadEntity>, blocks?: ReadonlyArray<BlockDefinition>): CadDocument {
  return { ...createEmptyDocument("doc_block_tools"), entities, ...(blocks !== undefined ? { blocks } : {}) };
}

describe("BlockTool", () => {
  function create(entities: ReadonlyArray<CadEntity>, selected: ReadonlyArray<string>, existing?: ReadonlyArray<BlockDefinition>) {
    const document = documentWith(entities, existing);
    const context = createMockToolContext({ document, selection: { entityIds: [...selected] } });
    const tool = new BlockTool();
    tool.activate(context);
    return { document, context, tool };
  }

  it("creates the definition from the selection and swaps it for a reference in one command", () => {
    const { document, context, tool } = create([LINE_A, LINE_B], ["a", "b"]);

    expect(tool.acceptsFreeText()).toBe(false);
    tool.onPointerDown(createPointerEvent({ x: 10, y: 10 }), context);
    // O nome é texto livre: pode coincidir com aliases de comandos.
    expect(tool.acceptsFreeText()).toBe(true);
    const result = tool.onCommandInput("line", context);

    expect(result.type).toBe("command");
    const next = context.commands[0]!.execute(document);
    expect(next.blocks).toEqual([{ name: "line", basePoint: { x: 10, y: 10 }, entities: [LINE_A, LINE_B] }]);
    expect(next.entities).toHaveLength(1);
    expect(next.entities[0]).toMatchObject({ type: "block", blockName: "line", layerId: "layer_0", position: { x: 10, y: 10 } });
    // A aparência não muda: a geometria expandida é a original.
    const expanded = expandBlockReference(next.blocks, next.entities[0] as BlockReferenceEntity);
    expect(expanded.map((entity) => (entity as any).start)).toEqual([{ x: 10, y: 10 }, { x: 20, y: 10 }]);
    expect(context.commands[0]!.undo(next).entities).toEqual(document.entities);
    expect(context.selection.entityIds).toEqual([(next.entities[0] as CadEntity).id]);
  });

  it("accepts a typed base point in the working unit with Y up", () => {
    const { context, tool } = create([LINE_A], ["a"]);

    tool.onCommandInput("1,2", context);
    tool.onCommandInput("Valve", context);

    expect((context.commands[0] as any).definition.basePoint).toEqual({ x: 1, y: -2 });
  });

  it("rejects empty and duplicated names (case-insensitive) without creating anything", () => {
    const existing: BlockDefinition[] = [{ name: "Valve", basePoint: { x: 0, y: 0 }, entities: [] }];
    const { context, tool } = create([LINE_A], ["a"], existing);

    tool.onPointerDown(createPointerEvent({ x: 0, y: 0 }), context);
    expect(tool.onCommandInput("  ", context).type).toBe("error");
    expect(tool.onCommandInput("valve", context).type).toBe("error");
    expect(context.messages.at(-1)).toContain("already exists");
    expect(context.commands).toHaveLength(0);
  });

  it("needs a selection, accepts dimensions and cancels with Esc", () => {
    const empty = create([LINE_A], []);
    expect(empty.context.messages.at(-1)).toContain("Select objects first");
    expect(empty.tool.onPointerDown(createPointerEvent({ x: 0, y: 0 }), empty.context).type).toBe("none");

    const mixed = create([LINE_A, DIMENSION], ["a", "d"]);
    mixed.tool.onPointerDown(createPointerEvent({ x: 0, y: 0 }), mixed.context);
    mixed.tool.onCommandInput("only_line", mixed.context);
    expect((mixed.context.commands[0] as any).definition.entities).toEqual([LINE_A, DIMENSION]);
    expect(mixed.tool.onKeyDown(createKeyboardEvent("Escape"), mixed.context).type).toBe("cancel");
  });
});

describe("InsertTool", () => {
  const BLOCKS: BlockDefinition[] = [
    { name: "Valve", basePoint: { x: 0, y: 0 }, entities: [{ id: "v", layerId: "layer_0", type: "line", start: { x: 0, y: 0 }, end: { x: 10, y: 0 } }] }
  ];

  function start() {
    const document = documentWith([], BLOCKS);
    const context = createMockToolContext({ document });
    const tool = new InsertTool();
    tool.activate(context);
    return { document, context, tool };
  }

  it("explains when the drawing has no blocks", () => {
    const context = createMockToolContext({ document: documentWith([]) });
    new InsertTool().activate(context);

    expect(context.messages.at(-1)).toContain("No blocks");
  });

  it("claims the block name, previews at the cursor and inserts repeatedly until Esc", () => {
    const { document, context, tool } = start();

    expect(tool.claimsCommandInput("valve")).toBe(true);
    expect(tool.onCommandInput("nope", context).type).toBe("error");
    tool.onCommandInput("valve", context);
    expect(context.messages.at(-1)).toContain('"Valve"');

    const moved = tool.onPointerMove(createPointerEvent({ x: 5, y: 7 }), context);
    expect(moved.type).toBe("preview");
    expect((context.previews.at(-1) as any).entities[0]).toMatchObject({ type: "block", blockName: "Valve", position: { x: 5, y: 7 } });

    tool.onPointerDown(createPointerEvent({ x: 5, y: 7 }), context);
    tool.onPointerDown(createPointerEvent({ x: 30, y: 7 }), context);
    let current = document;
    for (const command of context.commands) current = command.execute(current);
    expect(current.entities.map((entity) => (entity as BlockReferenceEntity).position)).toEqual([{ x: 5, y: 7 }, { x: 30, y: 7 }]);
    expect(current.entities.every((entity) => entity.layerId === document.activeLayerId)).toBe(true);
    expect(tool.onKeyDown(createKeyboardEvent("Escape"), context).type).toBe("cancel");
  });

  it("applies scale and rotation options (AutoCAD angle convention) and typed points with Y up", () => {
    const { document, context, tool } = start();

    tool.onCommandInput("Valve", context);
    expect(tool.claimsCommandInput("s=2")).toBe(true);
    expect(tool.claimsCommandInput("sx 3")).toBe(true);
    expect(tool.claimsCommandInput("line")).toBe(false);
    tool.onCommandInput("s=2", context);
    tool.onCommandInput("sy=-1", context);
    tool.onCommandInput("r=90", context);
    expect(tool.onCommandInput("s=0", context).type).toBe("error");
    tool.onCommandInput("10,20", context);

    const inserted = context.commands[0]!.execute(document).entities[0] as BlockReferenceEntity;
    expect(inserted).toMatchObject({ position: { x: 10, y: -20 }, scaleX: 2, scaleY: -1 });
    // 90° anti-horário na tela: rotação do mundo −π/2.
    expect(inserted.rotation).toBeCloseTo(-Math.PI / 2, 12);
  });

  it("starts directly on the preset block from the blocks panel", () => {
    const document = documentWith([], BLOCKS);
    const context = createMockToolContext({ document });
    const tool = new InsertTool();

    tool.presetBlock("Valve");
    tool.activate(context);

    expect(context.messages.at(-1)).toContain('"Valve"');
    // O preset vale uma vez: a próxima ativação volta a pedir o nome.
    tool.activate(context);
    expect(context.messages.at(-1)).toContain("Enter the block name");
  });

  it("reports how many blocks were inserted when the tool is left (once), for the library to clean up", () => {
    const document = documentWith([], BLOCKS);
    const context = createMockToolContext({ document });
    const reports: number[] = [];
    const tool = new InsertTool();

    tool.presetBlock("Valve", (placed) => reports.push(placed));
    tool.activate(context);
    tool.onPointerDown(createPointerEvent({ x: 1, y: 1 }), context);
    tool.onPointerDown(createPointerEvent({ x: 2, y: 2 }), context);
    tool.onKeyDown(createKeyboardEvent("Escape"), context);
    tool.deactivate(context);
    expect(reports).toEqual([2]);

    // Cancelar sem inserir nada informa zero.
    tool.presetBlock("Valve", (placed) => reports.push(placed));
    tool.activate(context);
    tool.deactivate(context);
    expect(reports).toEqual([2, 0]);
  });
});

describe("ExplodeTool with blocks", () => {
  it("explodes one level and keeps nested blocks as references", () => {
    const inner: BlockDefinition = { name: "inner", basePoint: { x: 0, y: 0 }, entities: [{ id: "i", layerId: "layer_0", type: "line", start: { x: 0, y: 0 }, end: { x: 1, y: 0 } }] };
    const outer: BlockDefinition = {
      name: "outer",
      basePoint: { x: 0, y: 0 },
      entities: [
        { id: "o", layerId: "layer_0", type: "line", start: { x: 0, y: 0 }, end: { x: 0, y: 4 } },
        { id: "n", layerId: "layer_0", type: "block", blockName: "inner", position: { x: 2, y: 0 }, scaleX: 3 }
      ]
    };
    const reference: BlockReferenceEntity = { id: "r", layerId: "layer_0", type: "block", blockName: "outer", position: { x: 100, y: 100 }, scaleX: 2, scaleY: 2 };
    const document = documentWith([reference], [inner, outer]);
    const context = createMockToolContext({ document, selection: { entityIds: ["r"] } });

    new ExplodeTool().activate(context);

    const next = context.commands[0]!.execute(document);
    expect(next.entities).toHaveLength(2);
    expect(next.entities.find((entity) => entity.type === "line")).toMatchObject({ start: { x: 100, y: 100 }, end: { x: 100, y: 108 } });
    expect(next.entities.find((entity) => entity.type === "block")).toMatchObject({ blockName: "inner", position: { x: 104, y: 100 }, scaleX: 6, scaleY: 2 });
    expect(next.blocks).toHaveLength(2);
    expect(context.commands[0]!.undo(next).entities).toEqual([reference]);
  });
});

describe("block editor tools", () => {
  const blocks: BlockDefinition[] = [
    { name: "nut", basePoint: { x: 0, y: 0 }, entities: [LINE_A] },
    { name: "washer", basePoint: { x: 0, y: 0 }, entities: [LINE_B] }
  ];
  const editing = { name: "nut", forbiddenBlockNames: new Set(["nut"]) };

  it("does not offer the block being edited to INSERT", () => {
    const context = { ...createMockToolContext({ document: documentWith([], blocks) }), blockEdit: editing };
    const tool = new InsertTool();
    tool.activate(context);

    expect(tool.onCommandInput("nut", context).type).toBe("error");
    expect(tool.onCommandInput("washer", context).type).not.toBe("error");
  });

  it("is found by the id the app uses to activate it", () => {
    const registry = new ToolRegistry();
    registry.register(new BlockBasePointTool());

    expect(registry.resolve("blockBase")?.id).toBe("blockBase");
  });

  it("changes the base point from a click or typed x,y", () => {
    const document = documentWith([LINE_A], blocks);
    const base = createMockToolContext({ document });
    const context = { ...base, blockEdit: editing };
    const tool = new BlockBasePointTool();
    tool.activate(context);
    tool.onPointerDown(createPointerEvent({ x: 3, y: 4 }), context);
    tool.onCommandInput("1,2", context);

    expect(base.commands.map((command) => command.execute(document).blocks![0]!.basePoint)).toEqual([{ x: 3, y: 4 }, { x: 1, y: -2 }]);
  });
});

describe("block attributes in the tools", () => {
  const attdef = (id: string, tag: string, extra: Record<string, unknown> = {}): CadEntity => ({
    id, layerId: "layer_0", type: "text", position: { x: 0, y: 10 }, content: tag, height: 4,
    attribute: { tag, defaultValue: `${tag}?`, ...extra }
  });
  const PUMP: BlockDefinition = {
    name: "pump",
    basePoint: { x: 0, y: 0 },
    entities: [
      { id: "body", layerId: "layer_0", type: "line", start: { x: 0, y: 0 }, end: { x: 10, y: 0 } },
      attdef("a1", "TAG", { prompt: "Identificação", verify: true }),
      attdef("a2", "PRESET", { preset: true }),
      attdef("a3", "FIXED", { constant: true })
    ]
  };

  function withRequests(document: CadDocument, selection: ReadonlyArray<string> = []) {
    const base = createMockToolContext({ document, selection: { entityIds: [...selection] } });
    const values: AttributeValuesRequest[] = [];
    const definitions: AttributeDefinitionRequest[] = [];
    const context = Object.assign(base, {
      requestAttributeValues: (request: AttributeValuesRequest) => values.push(request),
      requestAttributeDefinition: (request: AttributeDefinitionRequest) => definitions.push(request)
    });
    return { context, values, definitions };
  }

  it("asks for the values before inserting, skipping constant and preset attributes", () => {
    const { context, values } = withRequests(documentWith([], [PUMP]));
    const tool = new InsertTool();
    tool.activate(context);
    tool.onCommandInput("pump", context);
    tool.onPointerDown(createPointerEvent({ x: 5, y: 5 }), context);

    expect(context.commands).toHaveLength(0);
    expect(values[0]!.fields).toEqual([{ tag: "TAG", prompt: "Identificação", defaultValue: "TAG?", verify: true }]);
    values[0]!.onConfirm({ TAG: "B-1" });
    expect((context.commands[0] as any).entity.attributes).toEqual({ TAG: { value: "B-1" }, PRESET: { value: "PRESET?" } });

    tool.onPointerDown(createPointerEvent({ x: 9, y: 9 }), context);
    values[1]!.onCancel();
    expect(context.commands).toHaveLength(1);
  });

  it("uses the defaults when there is no attribute window", () => {
    const context = createMockToolContext({ document: documentWith([], [PUMP]) });
    const tool = new InsertTool();
    tool.activate(context);
    tool.onCommandInput("pump", context);
    tool.onPointerDown(createPointerEvent({ x: 5, y: 5 }), context);

    expect((context.commands[0] as any).entity.attributes).toEqual({ TAG: { value: "TAG?" }, PRESET: { value: "PRESET?" } });
  });

  it("creates a block with attributes in a single command, asking for the values", () => {
    const entities = [attdef("a1", "TAG")];
    const { context, values } = withRequests(documentWith(entities), ["a1"]);
    const tool = new BlockTool();
    tool.activate(context);
    tool.onPointerDown(createPointerEvent({ x: 0, y: 0 }), context);
    tool.onCommandInput("marker", context);
    values[0]!.onConfirm({ TAG: "M1" });

    expect(context.commands).toHaveLength(1);
    const next = context.commands[0]!.execute(context.document);
    expect((next.entities[0] as BlockReferenceEntity).attributes).toEqual({ TAG: { value: "M1" } });
  });

  it("refuses to create a block with repeated tags", () => {
    const { context } = withRequests(documentWith([attdef("a1", "TAG"), attdef("a2", "TAG")]), ["a1", "a2"]);
    const tool = new BlockTool();
    tool.activate(context);

    expect(context.messages.at(-1)).toContain('tag "TAG"');
    expect(tool.onPointerDown(createPointerEvent({ x: 0, y: 0 }), context).type).toBe("none");
  });

  it("defines attributes and stacks the next one below with Enter", () => {
    const { context, definitions } = withRequests(documentWith([]));
    const tool = new AttributeDefinitionTool();
    tool.activate(context);
    definitions[0]!.onConfirm({ attribute: { tag: "TAG", defaultValue: "" }, height: 5, horizontalAlign: "center" });
    tool.onPointerDown(createPointerEvent({ x: 1, y: 2 }), context);

    expect((context.commands[0] as any).entity).toMatchObject({ type: "text", content: "TAG", position: { x: 1, y: 2 }, height: 5, horizontalAlign: "center", attribute: { tag: "TAG" } });

    tool.onKeyDown(createKeyboardEvent("Enter"), context);
    definitions[1]!.onConfirm({ attribute: { tag: "MODEL", defaultValue: "x" }, height: 5 });
    tool.onCommandInput("", context);
    const below = (context.commands[1] as any).entity;
    expect(below.position.x).toBeCloseTo(1, 9);
    expect(below.position.y).toBeGreaterThan(2);
  });

  it("bursts inserts into texts with the values and leaves other objects alone", () => {
    const reference: BlockReferenceEntity = { id: "r", layerId: "layer_0", type: "block", blockName: "pump", position: { x: 0, y: 0 }, attributes: { TAG: { value: "B-7" } } };
    const context = createMockToolContext({ document: documentWith([reference, LINE_A], [PUMP]), selection: { entityIds: ["r", "a"] } });
    new ExplodeTool("burst").activate(context);
    const next = context.commands[0]!.execute(context.document);

    expect(next.entities.filter((entity) => entity.type === "text").map((entity) => (entity as any).content)).toEqual(["B-7", "PRESET?", "FIXED?"]);
    expect(next.entities.map((entity) => entity.id)).toContain("a");
  });

  it("moves only the attribute text when its grip is dragged", () => {
    const reference: BlockReferenceEntity = { id: "r", layerId: "layer_0", type: "block", blockName: "pump", position: { x: 100, y: 100 }, attributes: { TAG: { value: "B-7" } } };
    const context = createMockToolContext({ document: documentWith([reference], [PUMP]), selection: { entityIds: ["r"] }, viewport: { origin: { x: 0, y: 0 }, scale: 1 } });
    const tool = new SelectTool();
    tool.activate(context);
    tool.onPointerDown(createPointerEvent({ x: 100, y: 110 }), context);
    tool.onPointerUp(createPointerEvent({ x: 130, y: 140 }), context);
    const next = context.commands[0]!.execute(context.document);
    const moved = next.entities[0] as BlockReferenceEntity;

    expect(moved.position).toEqual({ x: 100, y: 100 });
    expect(moved.attributes!.TAG).toEqual({ value: "B-7", position: { x: 30, y: 40 } });
  });
});
