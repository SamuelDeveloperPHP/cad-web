import { CommandHistory, createAlignment, createEmptyDocument, planAlignmentDrawing, profileViewMapping, SaveAlignmentCommand, type CadDocument, type CadEntity } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import type { ToolContext } from "../contracts/ToolContext";
import { GradeLineTool } from "./GradeLineTool";

function setup() {
  const base = createEmptyDocument("doc");
  const points: CadEntity[] = [];

  for (let i = 0; i <= 4; i++) {
    for (let j = 0; j <= 2; j++) {
      points.push({ id: `p${i}_${j}`, type: "point", layerId: base.activeLayerId, position: { x: i * 25000, y: j * 25000 }, elevation: 100 });
    }
  }

  const document: CadDocument = { ...base, entities: points };
  const alignment = createAlignment("al1", "A", [{ type: "line", start: { x: 0, y: 25000 }, end: { x: 100000, y: 25000 } }], []);
  const history = new CommandHistory(document);
  history.execute(new SaveAlignmentCommand(alignment, planAlignmentDrawing(document, alignment, ["profile"])));
  const context = {
    get document() {
      return history.currentDocument;
    },
    executeCommand: (command: Parameters<CommandHistory["execute"]>[0]) => history.execute(command),
    showMessage: () => undefined,
    setPreview: () => undefined,
    clearPreview: () => undefined
  } as unknown as ToolContext;
  const tool = new GradeLineTool();
  tool.presetAlignment("al1");
  tool.activate(context);

  return { history, context, tool };
}

describe("GradeLineTool", () => {
  it("builds the grade line from clicks and typed values, redrawing the profile", () => {
    const { history, context, tool } = setup();
    const mapping = profileViewMapping(history.currentDocument, history.currentDocument.alignments![0]!)!;

    tool.onPointerDown({ worldPoint: mapping.toView(1, 101) } as never, context);
    tool.onCommandInput("100,103.5", context);
    expect(tool.onCommandInput("100,104", context).type).toBe("error");
    expect(tool.onCommandInput("", context).type).toBe("complete");

    // O clique a 1 m do início gruda na estaca inicial.
    expect(history.currentDocument.alignments![0]!.grade).toEqual([
      { station: 0, elevation: 101, curveLength: 0 },
      { station: 100, elevation: 103.5, curveLength: 0 }
    ]);
    expect(history.currentDocument.entities.some((entity) => entity.type === "polyline" && entity.layerId === "layer_profile_grade")).toBe(true);
    history.undo();
    expect(history.currentDocument.alignments![0]!.grade).toEqual([]);
  });

  it("needs two points", () => {
    const { context, tool } = setup();

    tool.onCommandInput("10,101", context);
    expect(tool.onCommandInput("", context).type).toBe("error");
  });
});
