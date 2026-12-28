import { CommandHistory, createEmptyDocument, isClippedViewport, viewportContainsPaperPoint, viewportModelToPaper, type CadDocument, type CadEntity, type ViewportEntity } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import type { ToolContext } from "../contracts/ToolContext";
import { ViewportTool } from "./ViewportTool";

function setup(entities: ReadonlyArray<CadEntity> = [], selected: ReadonlyArray<string> = []) {
  const base = createEmptyDocument("doc");
  const document: CadDocument = { ...base, entities };
  const history = new CommandHistory(document);
  const messages: string[] = [];
  const context = {
    get document() {
      return history.currentDocument;
    },
    unitScale: 1,
    selection: { entityIds: selected },
    layout: { id: "layout_1", modelBounds: { minX: 0, minY: 0, maxX: 10000, maxY: 5000 }, modelUnits: "mm" },
    executeCommand: (command: Parameters<CommandHistory["execute"]>[0]) => history.execute(command),
    showMessage: (message: string) => messages.push(message),
    setPreview: () => undefined,
    clearPreview: () => undefined
  } as unknown as ToolContext;
  const tool = new ViewportTool();
  tool.activate(context);

  return { history, context, tool, messages };
}

const viewports = (history: CommandHistory): ViewportEntity[] => history.currentDocument.entities.filter((entity): entity is ViewportEntity => entity.type === "viewport");

describe("ViewportTool poligonal e por objeto", () => {
  it("cria a janela poligonal pelos pontos digitados e fecha com Enter", () => {
    const { history, context, tool } = setup();

    expect(tool.onCommandInput("p", context).type).toBe("none");
    tool.onCommandInput("0,0", context);
    tool.onCommandInput("100,0", context);
    expect(tool.onCommandInput("c", context).type).toBe("error");
    tool.onCommandInput("50,-80", context);
    expect(tool.onCommandInput("c", context).type).toBe("command");

    const [viewport] = viewports(history);

    expect(isClippedViewport(viewport!)).toBe(true);
    expect(viewport!.clip).toHaveLength(3);
    expect(viewport).toMatchObject({ x: 0, width: 100, height: 80 });
    // O modelo (10 m × 5 m) cabe inteiro no contorno na maior escala padrão.
    expect(viewport!.scale).toBeGreaterThan(0);
    history.undo();
    expect(viewports(history)).toHaveLength(0);
  });

  it("recusa contorno que se cruza e pede ao menos três pontos", () => {
    const { history, context, tool } = setup();

    tool.onCommandInput("p", context);
    tool.onCommandInput("0,0", context);
    tool.onCommandInput("100,100", context);
    expect(tool.onCommandInput("c", context).type).toBe("error");
    tool.onCommandInput("100,0", context);
    tool.onCommandInput("0,100", context);
    expect(tool.onCommandInput("c", context).type).toBe("error");
    expect(viewports(history)).toHaveLength(0);
  });

  it("converte a polilinha fechada selecionada em janela e mantém a polilinha", () => {
    const polyline: CadEntity = { id: "p1", type: "polyline", layerId: "layer_0", closed: true, points: [{ x: 10, y: 10 }, { x: 110, y: 10 }, { x: 110, y: 70 }, { x: 60, y: 90 }, { x: 10, y: 70 }] };
    const { history, context, tool } = setup([polyline], ["p1"]);

    expect(tool.onCommandInput("o", context).type).toBe("command");
    expect(viewports(history)[0]!.clip).toHaveLength(5);
    expect(history.currentDocument.entities.some((entity) => entity.id === "p1")).toBe(true);
  });

  it("sem objeto adequado selecionado, o modo objeto explica", () => {
    const { context, tool } = setup();
    const result = tool.onCommandInput("o", context);

    expect(result).toMatchObject({ type: "error" });
  });

  it("o retângulo por dois cantos continua sem recorte", () => {
    const { history, context, tool } = setup();

    tool.onCommandInput("10,10", context);
    expect(tool.onCommandInput("200,120", context).type).toBe("command");
    expect(isClippedViewport(viewports(history)[0]!)).toBe(false);
  });

  it("reivindica só as opções da Janela (P, O e, no contorno, C), sem tomar os comandos de outras ferramentas", () => {
    const { context, tool } = setup();

    expect(tool.claimsCommandInput("p")).toBe(true);
    expect(tool.claimsCommandInput("o")).toBe(true);
    expect(tool.claimsCommandInput("c")).toBe(false);
    expect(tool.claimsCommandInput("zoom")).toBe(false);

    tool.onCommandInput("p", context);
    expect(tool.claimsCommandInput("c")).toBe(true);
    expect(tool.claimsCommandInput("p")).toBe(false);

    // Depois do primeiro canto do retângulo as opções P e O não valem mais (p seria um comando comum).
    const second = setup();
    second.tool.onCommandInput("10,10", second.context);
    expect(second.tool.claimsCommandInput("p")).toBe(false);
  });

  it("na janela poligonal o modelo inteiro cabe dentro do contorno, não só na caixa dele", () => {
    const { history, context, tool } = setup();

    tool.onCommandInput("p", context);
    tool.onCommandInput("0,0", context);
    tool.onCommandInput("200,0", context);
    tool.onCommandInput("100,-100", context);
    tool.onCommandInput("c", context);

    const viewport = viewports(history)[0]!;

    // As quatro pontas do modelo (10 m × 5 m) caem dentro do triângulo, e a âncora fica no centro da caixa.
    for (const corner of [{ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 5000 }, { x: 0, y: 5000 }]) {
      expect(viewportContainsPaperPoint(viewport, viewportModelToPaper(viewport, "mm", corner))).toBe(true);
    }
    expect(viewport.anchor).toEqual({ x: 100, y: 50 });
  });
});
