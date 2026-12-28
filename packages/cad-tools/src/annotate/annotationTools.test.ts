import { CommandHistory, createEmptyDocument, type CadDocument, type CadEntity } from "@cad-web/cad-core";
import { DEFAULT_SNAP_SETTINGS } from "@cad-web/cad-geometry";
import { describe, expect, it } from "vitest";
import type { CadTool } from "../contracts/CadTool";
import type { ToolContext } from "../contracts/ToolContext";
import type { ToolPointerEvent } from "../contracts/ToolEvent";
import { ExplodeTool } from "../modify/ExplodeTool";
import { ToolRegistry } from "../registry/ToolRegistry";
import { findNearestEntityId } from "../selection/hitTesting";
import { ObjectSnapService } from "../snaps/ObjectSnapService";
import { CoordinateTableTool } from "./CoordinateTableTool";
import { LevelMarkTool } from "./LevelMarkTool";
import { SlopeMarkTool } from "./SlopeMarkTool";

function setup(tool: CadTool, entities: ReadonlyArray<CadEntity> = [], selected: ReadonlyArray<string> = []) {
  const history = new CommandHistory({ ...createEmptyDocument("doc"), units: "m", entities });
  const messages: string[] = [];
  let cancelled = 0;
  const context = {
    get document() {
      return history.currentDocument;
    },
    units: "m",
    unitScale: 1,
    viewport: { origin: { x: 0, y: 0 }, scale: 100 },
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

const click = (x: number, y: number) => ({ button: "primary", worldPoint: { x, y }, screenPoint: { x: x * 100, y: y * 100 } }) as ToolPointerEvent;

const annotations = (document: CadDocument) => document.entities.flatMap((entity) => (entity.type === "annotation" ? [entity] : []));

const terrain: ReadonlyArray<CadEntity> = [
  { id: "p1", type: "point", layerId: "layer_0", position: { x: 0, y: 0 }, elevation: 100 },
  { id: "p2", type: "point", layerId: "layer_0", position: { x: 50, y: 0 }, elevation: 101 }
];

describe("LevelMarkTool", () => {
  it("reads the elevation from the terrain and creates the mark with undo", () => {
    const tool = new LevelMarkTool();
    const { history, context } = setup(tool, terrain);

    tool.onPointerDown(click(0, 0), context);
    tool.onCommandInput("", context);

    const [mark] = annotations(history.currentDocument);
    expect(mark).toMatchObject({ kind: "level", symbol: "plan", value: { source: "terrain", elevation: 100 }, position: { x: 0, y: 0 } });
    history.undo();
    expect(annotations(history.currentDocument)).toHaveLength(0);
  });

  it("reads only the chosen survey layers and stores the choice in the mark", () => {
    const layered: ReadonlyArray<CadEntity> = [
      { id: "a", type: "point", layerId: "antes", position: { x: 0, y: 0 }, elevation: 100 },
      { id: "d", type: "point", layerId: "depois", position: { x: 0, y: 0 }, elevation: 105 }
    ];
    const tool = new LevelMarkTool();
    const { history, context } = setup(tool, layered);
    const document = history.currentDocument;
    const withLayers = { ...document, layers: [...document.layers, { id: "antes", name: "ANTES", color: "#fff", visible: true, locked: false, order: 1 }, { id: "depois", name: "DEPOIS", color: "#fff", visible: true, locked: false, order: 2 }] };
    history.execute({ type: "t", description: "t", id: "t", execute: () => withLayers, undo: () => document });
    (context as { terrainLayerIds?: string[] }).terrainLayerIds = ["antes"];

    tool.onPointerDown(click(0, 0), context);
    tool.onCommandInput("", context);

    expect(annotations(history.currentDocument)[0]).toMatchObject({ value: { source: "terrain", elevation: 100, layerIds: ["antes"] } });
  });

  it("snaps a mark picked near a contour onto it, keeping its elevation", () => {
    const tool = new LevelMarkTool();
    const contour: CadEntity = { id: "c", type: "polyline", layerId: "layer_0", closed: false, elevation: 7, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }] };
    const { history, context } = setup(tool, [contour]);

    tool.onPointerDown(click(5, 0.05), context);
    tool.onCommandInput("", context);

    expect(annotations(history.currentDocument)[0]).toMatchObject({ position: { x: 5, y: 0 }, value: { source: "terrain", elevation: 7 } });
  });

  it("asks for the elevation where there is no terrain and accepts a comma", () => {
    const tool = new LevelMarkTool();
    const { history, context, messages } = setup(tool);

    tool.onPointerDown(click(10, 10), context);
    expect(messages.at(-1)).toContain("Sem terreno");
    expect(tool.claimsCommandInput("-2,35")).toBe(true);
    tool.onCommandInput("-2,35", context);
    tool.onPointerDown(click(20, 5), context);

    expect(annotations(history.currentDocument)[0]).toMatchObject({ value: { source: "manual", elevation: -2.35 }, textPoint: { x: 20, y: 5 } });
  });

  it("keeps the options and measures from a vertical reference", () => {
    const tool = new LevelMarkTool();
    const { history, context } = setup(tool);

    for (const input of ["corte", "casas 3", "descricao", "Topo da laje", "referencia"]) tool.onCommandInput(input, context);
    tool.onPointerDown(click(0, 0), context);
    tool.onCommandInput("10", context);
    tool.onPointerDown(click(2, -3), context);
    tool.onCommandInput("", context);

    expect(annotations(history.currentDocument)[0]).toMatchObject({
      symbol: "section",
      decimals: 3,
      label: "Topo da laje",
      value: { source: "reference", reference: { y: 0, elevation: 10, metersPerUnit: 1 } }
    });
  });

  it("refuses a locked active layer", () => {
    const tool = new LevelMarkTool();
    const history = setup(tool, terrain);
    const locked = {
      ...history.context,
      document: { ...history.history.currentDocument, layers: history.history.currentDocument.layers.map((layer) => ({ ...layer, locked: true })) }
    } as ToolContext;

    tool.onPointerDown(click(0, 0), locked);
    expect(tool.onCommandInput("", locked).type).toBe("error");
    expect(annotations(history.history.currentDocument)).toHaveLength(0);
  });
});

describe("SlopeMarkTool", () => {
  it("computes the slope between two terrain points", () => {
    const tool = new SlopeMarkTool();
    const { history, context, messages } = setup(tool, terrain);

    tool.onPointerDown(click(0, 0), context);
    tool.onPointerDown(click(50, 0), context);
    expect(messages.at(-1)).toContain("i = 2,00%");
    tool.onCommandInput("", context);

    expect(annotations(history.currentDocument)[0]).toMatchObject({ kind: "slope", value: { source: "terrain", startElevation: 100, endElevation: 101 }, metersPerUnit: 1 });
  });

  it("asks for the elevations without terrain", () => {
    const tool = new SlopeMarkTool();
    const { history, context } = setup(tool);

    tool.onPointerDown(click(0, 0), context);
    tool.onPointerDown(click(10, 0), context);
    tool.onCommandInput("5", context);
    tool.onCommandInput("4,5", context);
    tool.onPointerDown(click(5, 1), context);

    expect(annotations(history.currentDocument)[0]).toMatchObject({ value: { source: "points", startElevation: 5, endElevation: 4.5 }, labelPoint: { x: 5, y: 1 } });
  });

  it("accepts a typed percentage, falling towards the second point", () => {
    const tool = new SlopeMarkTool();
    const { history, context } = setup(tool);

    tool.onCommandInput("manual", context);
    tool.onPointerDown(click(0, 0), context);
    tool.onPointerDown(click(10, 0), context);
    tool.onCommandInput("2%", context);
    tool.onCommandInput("", context);

    expect(annotations(history.currentDocument)[0]).toMatchObject({ value: { source: "manual", rise: -0.02 }, arrow: "downhill" });
  });

  it("measures on a section with vertical exaggeration", () => {
    const tool = new SlopeMarkTool();
    const { history, context } = setup(tool);

    for (const input of ["vista", "talude", "exagero", "10"]) tool.onCommandInput(input, context);
    tool.onPointerDown(click(0, 0), context);
    expect(tool.onCommandInput("0,5", context).type).not.toBe("complete");
    tool.onPointerDown(click(10, -5), context);
    tool.onCommandInput("", context);

    expect(annotations(history.currentDocument)[0]).toMatchObject({ format: "ratio", value: { source: "view", verticalExaggeration: 10 } });
  });
});

describe("CoordinateTableTool", () => {
  it("lists the survey points and places the table once", () => {
    const tool = new CoordinateTableTool();
    const { history, context, cancelled } = setup(tool, terrain);

    tool.onPointerDown(click(100, 100), context);

    const [table] = annotations(history.currentDocument);
    expect(table).toMatchObject({ kind: "table", position: { x: 100, y: 100 } });
    expect(table?.kind === "table" ? table.rows : []).toHaveLength(2);
    expect(cancelled()).toBe(1);
    history.undo();
    expect(annotations(history.currentDocument)).toHaveLength(0);
  });

  it("writes the vertex labels in the same undo step", () => {
    const tool = new CoordinateTableTool();
    tool.presetTable({
      table: { title: "T", columns: ["point"], rows: [{ label: "V1", easting: 0, northing: 0 }], georeferenced: false, decimals: 3, closed: false },
      vertexLabels: { positions: [{ x: 1, y: 1 }], labels: ["V1"] }
    });
    // Sem origem em um objeto, não há o que vincular.
    const { history, context } = setup(tool);

    tool.onCommandInput("10,20", context);
    expect(history.currentDocument.entities.map((entity) => entity.type).sort()).toEqual(["annotation", "text"]);
    history.undo();
    expect(history.currentDocument.entities).toHaveLength(0);
  });

  it("links the vertex labels to the table", () => {
    const tool = new CoordinateTableTool();
    tool.presetTable({
      table: {
        title: "T", columns: ["point"], rows: [{ label: "V1", easting: 0, northing: 0 }], georeferenced: false, decimals: 3, closed: false,
        source: { type: "vertices", entityId: "poly", labelPrefix: "V", terrainElevation: false }
      },
      vertexLabels: { positions: [{ x: 1, y: 1 }], labels: ["V1"] }
    });
    const { history, context } = setup(tool);

    tool.onCommandInput("10,20", context);
    const [table, text] = history.currentDocument.entities;
    expect(table).toMatchObject({ source: { labels: [{ id: text!.id, at: { x: 1, y: 1 } }] } });
  });

  it("warns when there are no points", () => {
    const tool = new CoordinateTableTool();
    const { messages } = setup(tool);

    expect(messages.at(-1)).toContain("Não há pontos");
  });
});

describe("anotações no registro de ferramentas", () => {
  // O registro procura em minúsculas: o app ativa as ferramentas pelo id.
  it.each([new LevelMarkTool(), new SlopeMarkTool(), new CoordinateTableTool()])("acha $id pelo id", (tool) => {
    const registry = new ToolRegistry();
    registry.register(tool);

    expect(registry.resolve(tool.id)).toBe(tool);
  });
});

describe("anotações no editor", () => {
  const mark: CadEntity = { id: "m", type: "annotation", kind: "level", layerId: "layer_0", position: { x: 0, y: 0 }, textPoint: { x: 4, y: -4 }, textHeight: 1, symbol: "plan", value: { source: "manual", elevation: 1 }, decimals: 2 };
  const table: CadEntity = { id: "t", type: "annotation", kind: "table", layerId: "layer_0", position: { x: 100, y: 100 }, textHeight: 1, title: "T", columns: ["point"], rows: [{ label: "1", easting: 0, northing: 0 }], georeferenced: false, decimals: 3 };
  const document: CadDocument = { ...createEmptyDocument("doc"), entities: [mark, table] };

  it("is selectable by its drawing", () => {
    expect(findNearestEntityId(document, { worldPoint: { x: 0, y: 0 }, toleranceWorld: 0.5 })).toBe("m");
    expect(findNearestEntityId(document, { worldPoint: { x: 101, y: 101 }, toleranceWorld: 0.5 })).toBe("t");
    expect(findNearestEntityId(document, { worldPoint: { x: 50, y: 50 }, toleranceWorld: 0.5 })).toBeNull();
  });

  it("offers a node snap on the marked point", () => {
    const snap = new ObjectSnapService(DEFAULT_SNAP_SETTINGS).findSnap(click(0.02, 0.02), { document, viewport: { origin: { x: 0, y: 0 }, scale: 100 } } as ToolContext);

    expect(snap).toMatchObject({ snapped: true, point: { x: 0, y: 0 } });
  });

  it("explodes into lines and texts with one undo", () => {
    const { history } = setup(new ExplodeTool(), [mark], ["m"]);

    expect(annotations(history.currentDocument)).toHaveLength(0);
    expect(history.currentDocument.entities.some((entity) => entity.type === "text")).toBe(true);
    history.undo();
    expect(history.currentDocument.entities).toEqual([mark]);
  });
});
