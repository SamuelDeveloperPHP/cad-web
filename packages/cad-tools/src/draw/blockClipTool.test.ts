import { CommandHistory, createEmptyDocument, expandBlockReference, type BlockDefinition, type BlockReferenceEntity, type CadEntity } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import type { ToolContext } from "../contracts/ToolContext";
import type { ToolKeyboardEvent, ToolPointerEvent } from "../contracts/ToolEvent";
import { BlockClipTool } from "./BlockClipTool";

const DEFINITION: BlockDefinition = {
  name: "PLANTA",
  basePoint: { x: 0, y: 0 },
  entities: [
    { id: "a", type: "line", layerId: "layer_0", start: { x: 0, y: 0 }, end: { x: 100, y: 0 } },
    { id: "b", type: "line", layerId: "layer_0", start: { x: 0, y: 50 }, end: { x: 100, y: 50 } }
  ]
};

const REFERENCE: BlockReferenceEntity = { id: "ref", type: "block", layerId: "layer_0", blockName: "PLANTA", position: { x: 0, y: 0 } };

function setup(options: Readonly<{ entities?: ReadonlyArray<CadEntity>; blocks?: ReadonlyArray<BlockDefinition>; selected?: ReadonlyArray<string> }> = {}) {
  const base = createEmptyDocument("doc");
  const history = new CommandHistory({ ...base, blocks: options.blocks ?? [DEFINITION], entities: options.entities ?? [REFERENCE] });
  const messages: string[] = [];
  const context = {
    get document() {
      return history.currentDocument;
    },
    unitScale: 1,
    orthoMode: false,
    viewport: { origin: { x: 0, y: 0 }, scale: 1 },
    snapService: { findSnap: () => null },
    selection: { entityIds: options.selected ?? ["ref"] },
    executeCommand: (command: Parameters<CommandHistory["execute"]>[0]) => history.execute(command),
    showMessage: (message: string) => messages.push(message),
    setPreview: () => undefined,
    clearPreview: () => undefined,
    selectEntities: () => undefined
  } as unknown as ToolContext;

  return { history, context, messages };
}

const click = (x: number, y: number) => ({ button: "primary", worldPoint: { x, y }, screenPoint: { x, y } }) as ToolPointerEvent;
const escape = { key: "Escape", code: "Escape", repeat: false, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false } as ToolKeyboardEvent;

const referenceOf = (history: CommandHistory): BlockReferenceEntity => history.currentDocument.entities.find((entity) => entity.id === "ref") as BlockReferenceEntity;

describe("BlockClipTool", () => {
  it("recorte retangular de dois cantos: guarda o polígono nas coordenadas da definição e a expansão fica só com o que cai dentro", () => {
    const tool = new BlockClipTool();
    const { history, context } = setup();
    tool.activate(context);

    expect(tool.onPointerDown(click(20, -10), context).type).toBe("none");
    expect(tool.onPointerDown(click(60, 20), context).type).toBe("complete");
    expect(referenceOf(history).clip).toEqual([{ x: 20, y: -10 }, { x: 60, y: -10 }, { x: 60, y: 20 }, { x: 20, y: 20 }]);

    const shown = expandBlockReference(history.currentDocument.blocks, referenceOf(history));

    // Só a linha de baixo atravessa o retângulo: sobra o trecho de x = 20 a 60.
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ type: "line", start: { x: 20, y: 0 }, end: { x: 60, y: 0 } });

    history.undo();
    expect(referenceOf(history).clip).toBeUndefined();
  });

  it("com a inserção girada e em escala, o contorno clicado no desenho é convertido para a definição", () => {
    const tool = new BlockClipTool();
    const rotated: BlockReferenceEntity = { ...REFERENCE, position: { x: 10, y: 10 }, rotation: Math.PI / 2, scaleX: 2, scaleY: 2 };
    const { history, context } = setup({ entities: [rotated] });
    tool.activate(context);

    // (10,10) é a origem da definição; girando 90° com escala 2, o eixo X da definição vai para +Y do desenho.
    tool.onCommandInput("p", context);
    tool.onPointerDown(click(10, 10), context);
    tool.onPointerDown(click(10, 210), context);
    tool.onPointerDown(click(-90, 210), context);
    const result = tool.onCommandInput("c", context);

    expect(result.type).toBe("complete");

    const clip = referenceOf(history).clip!;
    expect(clip).toHaveLength(3);
    expect(clip[0]!.x).toBeCloseTo(0, 9);
    expect(clip[0]!.y).toBeCloseTo(0, 9);
    expect(clip[1]!.x).toBeCloseTo(100, 9);
    expect(clip[1]!.y).toBeCloseTo(0, 9);
    expect(clip[2]!.x).toBeCloseTo(100, 9);
    expect(clip[2]!.y).toBeCloseTo(50, 9);
  });

  it("OFF mantém o contorno e mostra tudo; ON volta a recortar; E exclui", () => {
    const tool = new BlockClipTool();
    const clipped: BlockReferenceEntity = { ...REFERENCE, clip: [{ x: 0, y: -5 }, { x: 10, y: -5 }, { x: 10, y: 5 }, { x: 0, y: 5 }] };
    const { history, context, messages } = setup({ entities: [clipped] });

    tool.activate(context);
    tool.onCommandInput("off", context);
    expect(referenceOf(history)).toMatchObject({ clipOff: true });
    expect(referenceOf(history).clip).toHaveLength(4);
    expect(expandBlockReference(history.currentDocument.blocks, referenceOf(history))).toHaveLength(2);

    tool.activate(context);
    tool.onCommandInput("on", context);
    expect(referenceOf(history).clipOff).toBeUndefined();
    expect(expandBlockReference(history.currentDocument.blocks, referenceOf(history))).toHaveLength(1);

    tool.activate(context);
    tool.onCommandInput("e", context);
    expect(referenceOf(history).clip).toBeUndefined();

    tool.activate(context);
    tool.onCommandInput("e", context);
    expect(messages.at(-1)).toContain("não tem recorte");
  });

  it("G gera uma polilinha fechada com o contorno, no desenho, e mantém o recorte", () => {
    const tool = new BlockClipTool();
    const clipped: BlockReferenceEntity = { ...REFERENCE, position: { x: 5, y: 5 }, clip: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] };
    const { history, context } = setup({ entities: [clipped] });

    tool.activate(context);
    tool.onCommandInput("g", context);

    const polylines = history.currentDocument.entities.filter((entity) => entity.type === "polyline");
    expect(polylines).toHaveLength(1);
    expect(polylines[0]).toMatchObject({ closed: true, points: [{ x: 5, y: 5 }, { x: 15, y: 5 }, { x: 15, y: 15 }] });
    expect(referenceOf(history).clip).toHaveLength(3);
  });

  it("O usa uma polilinha fechada como contorno; contorno que se cruza é recusado", () => {
    const tool = new BlockClipTool();
    const outline: CadEntity = { id: "p", type: "polyline", layerId: "layer_0", closed: true, points: [{ x: 10, y: -10 }, { x: 40, y: -10 }, { x: 40, y: 10 }, { x: 10, y: 10 }] };
    const { history, context } = setup({ entities: [REFERENCE, outline] });

    tool.activate(context);
    tool.onCommandInput("o", context);
    // Sem objeto sob o cursor nada acontece; o contorno vem do clique sobre a polilinha.
    tool.onPointerDown(click(25, 10), context);
    expect(referenceOf(history).clip).toHaveLength(4);

    const crossing = new BlockClipTool();
    const second = setup();
    crossing.activate(second.context);
    crossing.onCommandInput("p", second.context);
    [click(0, 0), click(10, 10), click(10, 0), click(0, 10)].forEach((event) => crossing.onPointerDown(event, second.context));

    expect(crossing.onCommandInput("c", second.context).type).toBe("error");
    expect(referenceOf(second.history).clip).toBeUndefined();
  });

  it("referência sem conteúdo carregado (definição ausente) não é recortada", () => {
    const tool = new BlockClipTool();
    const { context, messages } = setup({ blocks: [] });

    tool.activate(context);

    expect(messages.at(-1)).toContain("não está carregada");
    expect(tool.onPointerDown(click(0, 0), context).type).toBe("none");
  });

  it("Esc descarta o contorno em andamento e depois encerra", () => {
    const tool = new BlockClipTool();
    const { history, context } = setup();

    tool.activate(context);
    tool.onPointerDown(click(0, 0), context);
    expect(tool.onKeyDown(escape, context).type).toBe("none");
    expect(tool.onKeyDown(escape, context).type).toBe("cancel");
    expect(referenceOf(history).clip).toBeUndefined();
  });

  it("reconhece as palavras de opção só depois de escolher a inserção", () => {
    const tool = new BlockClipTool();
    const { context } = setup({ selected: [] });

    tool.activate(context);
    expect(tool.claimsCommandInput("p")).toBe(false);

    const selected = setup();
    tool.activate(selected.context);
    expect(tool.claimsCommandInput("p")).toBe(true);
    expect(tool.claimsCommandInput("off")).toBe(true);
    expect(tool.claimsCommandInput("10,20")).toBe(false);
  });
});
