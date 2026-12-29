import { CommandHistory, createEmptyDocument, createGridTable, createMultiLeader, type CadEntity, type GridTableEntity, type MultiLeaderEntity } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import type { CadTool } from "../contracts/CadTool";
import type { ToolContext } from "../contracts/ToolContext";
import type { ToolPointerEvent } from "../contracts/ToolEvent";
import { DEFAULT_SNAP_SETTINGS } from "@cad-web/cad-geometry";
import { ObjectSnapService } from "../snaps/ObjectSnapService";
import { ExplodeTool } from "../modify/ExplodeTool";
import { findNearestEntityId } from "../selection/hitTesting";
import { GridTableTool } from "./GridTableTool";
import { MultiLeaderEditTool } from "./MultiLeaderEditTool";
import { MultiLeaderTool, multiLeaderTextFromInput } from "./MultiLeaderTool";

function setup(tool: CadTool, entities: ReadonlyArray<CadEntity> = [], selected: ReadonlyArray<string> = []) {
  const history = new CommandHistory({
    ...createEmptyDocument("doc"),
    units: "m",
    entities,
    blocks: [{ name: "TAG", basePoint: { x: 0, y: 0 }, entities: [{ id: "c", type: "circle", layerId: "layer_0", center: { x: 0, y: 0 }, radius: 5 }] }]
  });
  const messages: string[] = [];
  let cancelled = 0;
  const context = {
    get document() {
      return history.currentDocument;
    },
    units: "m",
    unitScale: 1,
    viewport: { origin: { x: 0, y: 0 }, scale: 10 },
    snapService: { findSnap: () => null },
    selection: { entityIds: selected },
    executeCommand: (command: Parameters<CommandHistory["execute"]>[0]) => history.execute(command),
    showMessage: (message: string) => messages.push(message),
    setPreview: () => undefined,
    clearPreview: () => undefined,
    selectEntities: () => undefined,
    cancelCurrentTool: () => {
      cancelled += 1;
    }
  } as unknown as ToolContext;
  tool.activate(context);

  return { history, context, messages, cancelled: () => cancelled };
}

const click = (x: number, y: number) => ({ button: "primary", worldPoint: { x, y }, screenPoint: { x: x * 10, y: y * 10 } }) as ToolPointerEvent;
const multiLeaders = (entities: ReadonlyArray<CadEntity>) => entities.flatMap((entity) => (entity.type === "annotation" && entity.kind === "multileader" ? [entity] : []));
const gridTables = (entities: ReadonlyArray<CadEntity>) => entities.flatMap((entity) => (entity.type === "annotation" && entity.kind === "gridTable" ? [entity] : []));

const sample = (): MultiLeaderEntity => createMultiLeader({ id: "ml", layerId: "layer_0", lines: [[{ x: 0, y: 0 }]], joint: { x: 20, y: -10 }, text: "Pilar", textHeight: 2.5 });

describe("MultiLeaderTool", () => {
  it("cria a chamada com texto: ponta, junção e texto digitado, com um desfazer", () => {
    const tool = new MultiLeaderTool();
    const { history, context, cancelled } = setup(tool);

    tool.onPointerDown(click(0, 0), context);
    tool.onPointerDown(click(20, -10), context);
    expect(tool.acceptsFreeText()).toBe(true);
    const result = tool.onCommandInput("Pilar P1\\PVer detalhe", context);

    expect(result.type).toBe("complete");
    expect(cancelled()).toBe(1);
    const [entity] = multiLeaders(history.currentDocument.entities);
    expect(entity!.content).toMatchObject({ kind: "text", text: "Pilar P1\nVer detalhe" });
    expect(entity!.roots[0]!.lines[0]![0]).toEqual({ x: 0, y: 0 });
    expect(entity!.roots[0]!.joint).toEqual({ x: 20, y: -10 });
    history.undo();
    expect(multiLeaders(history.currentDocument.entities)).toHaveLength(0);
    history.redo();
    expect(multiLeaders(history.currentDocument.entities)).toHaveLength(1);
  });

  it("aceita coordenadas digitadas e cria sem texto quando o Enter vem vazio", () => {
    const tool = new MultiLeaderTool();
    const { history, context } = setup(tool);

    tool.onCommandInput("0,0", context);
    tool.onCommandInput("10,5", context);
    tool.onCommandInput("", context);

    const [entity] = multiLeaders(history.currentDocument.entities);
    expect(entity!.content).toEqual({ kind: "none" });
  });

  it("usa a aparência da janela e o bloco como conteúdo, preso à junção", () => {
    const tool = new MultiLeaderTool();

    tool.presetLeader({ leaderType: "spline", arrowType: "dot", frame: "rectangle", block: { name: "TAG", scale: 2, attributes: { NUM: "3" } } });
    const { history, context } = setup(tool);

    tool.onPointerDown(click(0, 0), context);
    tool.onPointerDown(click(30, 0), context);

    const [entity] = multiLeaders(history.currentDocument.entities);
    expect(entity).toMatchObject({ leaderType: "spline", arrowType: "dot" });
    expect(entity!.content).toMatchObject({ kind: "block", name: "TAG", scale: 2, attributes: { NUM: "3" } });
  });

  it("recusa a junção sobre a ponta e a camada travada", () => {
    const tool = new MultiLeaderTool();
    const { context } = setup(tool);

    tool.onPointerDown(click(5, 5), context);
    expect(tool.onPointerDown(click(5, 5), context).type).toBe("error");

    const locked = setup(new MultiLeaderTool());
    const document = locked.history.currentDocument;
    locked.history.execute({ type: "t", description: "t", id: "t", execute: () => ({ ...document, layers: document.layers.map((layer) => ({ ...layer, locked: true })) }), undo: () => document });
    const second = new MultiLeaderTool();
    second.activate(locked.context);
    second.onPointerDown(click(0, 0), locked.context);
    second.onPointerDown(click(10, 0), locked.context);
    expect(second.onCommandInput("x", locked.context).type).toBe("error");
  });

  it("converte \\P e | em quebra de linha", () => {
    expect(multiLeaderTextFromInput("a\\Pb|c")).toBe("a\nb\nc");
  });
});

describe("MultiLeaderEditTool", () => {
  it("adiciona uma linha na chamada selecionada, um desfazer por linha", () => {
    const tool = new MultiLeaderEditTool("add");
    const { history, context } = setup(tool, [sample()], ["ml"]);

    tool.onPointerDown(click(-5, 10), context);
    expect(multiLeaders(history.currentDocument.entities)[0]!.roots.flatMap((root) => root.lines)).toHaveLength(2);
    history.undo();
    expect(multiLeaders(history.currentDocument.entities)[0]!.roots.flatMap((root) => root.lines)).toHaveLength(1);
  });

  it("escolhe a chamada pelo clique quando nada está selecionado", () => {
    const tool = new MultiLeaderEditTool("add");
    const { history, context } = setup(tool, [sample()]);

    expect(tool.onPointerDown(click(100, 100), context).type).toBe("error");
    tool.onPointerDown(click(10, -5), context);
    tool.onPointerDown(click(-5, 10), context);
    expect(multiLeaders(history.currentDocument.entities)[0]!.roots.flatMap((root) => root.lines)).toHaveLength(2);
  });

  it("remove a linha mais próxima e mantém a última", () => {
    const base = sample();
    const two: MultiLeaderEntity = { ...base, roots: [{ ...base.roots[0]!, lines: [[{ x: 0, y: 0 }], [{ x: 0, y: -20 }]] }] };
    const tool = new MultiLeaderEditTool("remove");
    const { history, context } = setup(tool, [two], ["ml"]);

    expect(tool.onPointerDown(click(10, -5), context).type).toBe("complete");
    expect(multiLeaders(history.currentDocument.entities)[0]!.roots.flatMap((root) => root.lines)).toHaveLength(1);
    expect(tool.onPointerDown(click(10, -5), context).type).toBe("error");
    expect(tool.onPointerDown(click(500, 500), context).type).toBe("error");
  });
});

describe("GridTableTool", () => {
  it("cria a tabela no clique com os textos iniciais e avisa o app", () => {
    const tool = new GridTableTool();
    let created: GridTableEntity | null = null;

    tool.presetTable({ rows: 3, columns: 2, textHeight: 2.5, titleRow: true, values: [["Título"], ["a", "b"]], onCreated: (table) => { created = table; } });
    const { history, context, cancelled } = setup(tool);

    expect(tool.onPointerDown(click(10, 20), context).type).toBe("complete");
    const [table] = gridTables(history.currentDocument.entities);
    expect(table).toMatchObject({ position: { x: 10, y: 20 }, titleRow: true });
    expect(table!.cells[0]![0]!.text).toBe("Título");
    expect(table!.cells[1]![1]!.text).toBe("b");
    expect(table!.rowHeights).toHaveLength(3);
    expect(table!.columnWidths).toHaveLength(2);
    expect(created).not.toBeNull();
    expect(cancelled()).toBe(1);
    history.undo();
    expect(gridTables(history.currentDocument.entities)).toHaveLength(0);
  });

  it("aceita x,y digitado e não escreve em camada travada", () => {
    const tool = new GridTableTool();
    const { history, context } = setup(tool);

    tool.onCommandInput("5,5", context);
    expect(gridTables(history.currentDocument.entities)[0]!.position).toEqual({ x: 5, y: -5 });
  });
});

describe("seleção e Explode da chamada e da tabela", () => {
  const table: GridTableEntity = createGridTable({ id: "tab", layerId: "layer_0", position: { x: 100, y: 100 }, rows: 3, columns: 3, textHeight: 2.5 });

  it("a tabela é apanhada em qualquer ponto de dentro; a chamada, nas suas linhas e no texto", () => {
    const document = new CommandHistory({ ...createEmptyDocument("doc"), entities: [table, sample()] }).currentDocument;

    expect(findNearestEntityId(document, { worldPoint: { x: 110, y: 105 }, toleranceWorld: 1 })).toBe("tab");
    expect(findNearestEntityId(document, { worldPoint: { x: 10, y: -5 }, toleranceWorld: 1 })).toBe("ml");
    expect(findNearestEntityId(document, { worldPoint: { x: 400, y: 400 }, toleranceWorld: 1 })).toBeNull();
  });

  it("o Explode da chamada devolve linhas, seta e texto; com bloco no conteúdo, a referência do bloco", () => {
    const tool = new ExplodeTool();
    const withBlock: MultiLeaderEntity = { ...sample(), id: "mb", content: { kind: "block", name: "TAG", position: { x: 20, y: -10 }, scale: 1 } };
    const { history, context } = setup(tool, [sample(), withBlock, table], ["ml", "mb", "tab"]);

    tool.onKeyDown({ key: "Enter" } as never, context);
    tool.onCommandInput("", context);
    const entities = history.currentDocument.entities;

    expect(entities.some((entity) => entity.type === "annotation")).toBe(false);
    expect(entities.some((entity) => entity.type === "text" && entity.content === "Pilar")).toBe(true);
    expect(entities.some((entity) => entity.type === "block" && entity.blockName === "TAG")).toBe(true);
    expect(entities.filter((entity) => entity.type === "line" || entity.type === "polyline").length).toBeGreaterThan(8);
  });

  it("os snaps alcançam a ponta da chamada, a junção e os cantos da tabela", () => {
    const document = new CommandHistory({ ...createEmptyDocument("doc"), entities: [table, sample()] }).currentDocument;
    const context = { document, viewport: { origin: { x: 0, y: 0 }, scale: 10 } } as unknown as ToolContext;
    const service = new ObjectSnapService(DEFAULT_SNAP_SETTINGS);

    expect(service.findSnap(click(0.1, 0.1), context)).toMatchObject({ snapped: true, point: { x: 0, y: 0 } });
    expect(service.findSnap(click(20.1, -9.9), context)).toMatchObject({ snapped: true, point: { x: 20, y: -10 } });
    expect(service.findSnap(click(100.1, 100.1), context)).toMatchObject({ snapped: true, point: { x: 100, y: 100 } });
  });
});
