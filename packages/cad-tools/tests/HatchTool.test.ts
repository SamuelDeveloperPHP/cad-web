import { createEmptyDocument, type CadEntity, type HatchEntity } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import { HatchTool, findNearestEntityId } from "../src";
import { createKeyboardEvent, createMockToolContext, createPointerEvent } from "./testContext";

const square: CadEntity = { id: "r1", layerId: "layer_0", type: "rectangle", x: 0, y: 0, width: 100, height: 100 };
const hole: CadEntity = { id: "c1", layerId: "layer_0", type: "circle", center: { x: 50, y: 50 }, radius: 20 };

function documentWith(...entities: CadEntity[]) {
  return { ...createEmptyDocument("hatch_tool"), entities };
}

function created(context: ReturnType<typeof createMockToolContext>, index = 0): HatchEntity {
  const command = context.commands[index];

  if (command === undefined) {
    throw new Error("no command");
  }

  return command.execute(context.document).entities.at(-1) as HatchEntity;
}

describe("HatchTool", () => {
  it("cria a hachura clicando dentro da região, com a ilha detectada e o padrão padrão", () => {
    const tool = new HatchTool();
    const context = createMockToolContext({ document: documentWith(square, hole) });

    tool.activate(context);
    const result = tool.onPointerDown(createPointerEvent({ x: 5, y: 5 }), context);

    expect(result.type).toBe("command");
    const entity = created(context, 0);
    expect(entity).toMatchObject({ type: "hatch", fill: "pattern", pattern: { name: "ANSI31", scale: 1, angle: 0 } });
    expect(entity.loops).toHaveLength(2);
    expect(entity.islands).toBeUndefined();
  });

  it("clique fora de região fechada devolve erro e não cria nada", () => {
    const tool = new HatchTool();
    const context = createMockToolContext({ document: documentWith(square) });

    tool.activate(context);
    const result = tool.onPointerDown(createPointerEvent({ x: 500, y: 500 }), context);

    expect(result.type).toBe("error");
    expect(context.commands).toHaveLength(0);
  });

  it("opções digitadas mudam preenchimento, escala, ângulo e ilhas", () => {
    const tool = new HatchTool();
    const context = createMockToolContext({ document: documentWith(square) });

    tool.activate(context);
    expect(tool.claimsCommandInput("scale 2")).toBe(true);
    tool.onCommandInput("pattern brick", context);
    tool.onCommandInput("scale 2,5", context);
    tool.onCommandInput("angle 45", context);
    tool.onCommandInput("islands outer", context);
    tool.onPointerDown(createPointerEvent({ x: 5, y: 5 }), context);

    expect(created(context)).toMatchObject({ fill: "pattern", pattern: { name: "BRICK", scale: 2.5, angle: 45 }, islands: "outer" });

    tool.onCommandInput("solid", context);
    tool.onPointerDown(createPointerEvent({ x: 5, y: 5 }), context);
    const solid = created(context, 1);
    expect(solid.fill).toBe("solid");
    expect(solid.pattern).toBeUndefined();
  });

  it("rejeita padrão desconhecido, escala inválida e comando solto", () => {
    const tool = new HatchTool();
    const context = createMockToolContext({ document: documentWith(square) });

    tool.activate(context);
    expect(tool.onCommandInput("pattern xyz", context).type).toBe("error");
    expect(tool.onCommandInput("scale 0", context).type).toBe("error");
    expect(tool.onCommandInput("angle abc", context).type).toBe("error");
    expect(tool.onCommandInput("islands foo", context).type).toBe("error");
  });

  it("modo Select objects: escolhe as curvas e o Enter cria o laço", () => {
    const lines: CadEntity[] = [
      { id: "a", layerId: "layer_0", type: "line", start: { x: 0, y: 0 }, end: { x: 40, y: 0 } },
      { id: "b", layerId: "layer_0", type: "line", start: { x: 40, y: 0 }, end: { x: 40, y: 40 } },
      { id: "c", layerId: "layer_0", type: "line", start: { x: 40, y: 40 }, end: { x: 0, y: 40 } },
      { id: "d", layerId: "layer_0", type: "line", start: { x: 0, y: 40 }, end: { x: 0, y: 0 } }
    ];
    const tool = new HatchTool();
    const context = createMockToolContext({ document: documentWith(...lines) });

    tool.activate(context);
    tool.onCommandInput("s", context);
    tool.onPointerDown(createPointerEvent({ x: 20, y: 0 }), context);
    tool.onPointerDown(createPointerEvent({ x: 40, y: 20 }), context);
    tool.onPointerDown(createPointerEvent({ x: 20, y: 40 }), context);
    tool.onPointerDown(createPointerEvent({ x: 0, y: 20 }), context);
    expect(context.selection.entityIds).toHaveLength(4);

    const result = tool.onKeyDown(createKeyboardEvent("Enter"), context);

    expect(result.type).toBe("command");
    expect(created(context).loops[0]!.points).toHaveLength(4);
  });

  it("curvas abertas escolhidas dão erro com a contagem", () => {
    const tool = new HatchTool();
    const context = createMockToolContext({ document: documentWith({ id: "a", layerId: "layer_0", type: "line", start: { x: 0, y: 0 }, end: { x: 40, y: 0 } }) });

    tool.activate(context);
    tool.onCommandInput("s", context);
    tool.onPointerDown(createPointerEvent({ x: 20, y: 0 }), context);

    expect(tool.onCommandInput("", context).type).toBe("error");
  });

  it("abre a janela de configurações e usa o que foi confirmado; cancelar na abertura encerra a ferramenta", () => {
    const tool = new HatchTool();
    let request: Parameters<NonNullable<ReturnType<typeof createMockToolContext>["requestHatchSettings"]>>[0] | null = null;
    const context = { ...createMockToolContext({ document: documentWith(square) }), requestHatchSettings: (value: typeof request) => { request = value; } } as unknown as ReturnType<typeof createMockToolContext>;

    tool.activate(context);
    expect(request).not.toBeNull();
    request!.onConfirm({ fill: "solid", pattern: "ANSI31", scale: 1, angle: 0, islands: "ignore" });
    expect(tool.getSettings()).toMatchObject({ fill: "solid", islands: "ignore" });

    const second = new HatchTool();
    const other = { ...createMockToolContext(), requestHatchSettings: (value: typeof request) => { request = value; } } as unknown as ReturnType<typeof createMockToolContext>;
    second.activate(other);
    request!.onCancel();
    expect(other.messages).toContain("cancelCurrentTool");
  });

  it("a hachura é apanhada pelo clique dentro da região e pelo contorno", () => {
    const hatch: HatchEntity = { id: "h1", layerId: "layer_0", type: "hatch", loops: [{ points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }] }], fill: "pattern", pattern: { name: "ANSI31", scale: 1, angle: 0 } };
    const document = documentWith(hatch);

    expect(findNearestEntityId(document, { worldPoint: { x: 50, y: 50 }, toleranceWorld: 1 })).toBe("h1");
    expect(findNearestEntityId(document, { worldPoint: { x: 100.5, y: 50 }, toleranceWorld: 1 })).toBe("h1");
    expect(findNearestEntityId(document, { worldPoint: { x: 300, y: 50 }, toleranceWorld: 1 })).toBeNull();
  });
});

import { ExplodeTool } from "../src";

describe("Explode de hachura", () => {
  const loops = [{ points: [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 30 }, { x: 0, y: 30 }] }];

  it("o padrão vira linhas e a hachura sólida vira contornos fechados", () => {
    const pattern: HatchEntity = { id: "hp", layerId: "layer_0", type: "hatch", loops, fill: "pattern", pattern: { name: "ANSI31", scale: 1, angle: 0 }, color: "#ff0000" };
    const solid: HatchEntity = { id: "hs", layerId: "layer_0", type: "hatch", loops, fill: "solid" };

    for (const [hatch, type] of [[pattern, "line"], [solid, "polyline"]] as const) {
      const tool = new ExplodeTool();
      const context = createMockToolContext({ document: documentWith(hatch), selection: { entityIds: [hatch.id] } });

      // Com seleção, a ferramenta explode ao ser ativada.
      tool.activate(context);
      const next = context.commands[0]!.execute(context.document);

      expect(next.entities.some((entity) => entity.id === hatch.id)).toBe(false);
      expect(next.entities.length).toBeGreaterThan(0);
      expect(next.entities.every((entity) => entity.type === type)).toBe(true);
    }
  });
});
