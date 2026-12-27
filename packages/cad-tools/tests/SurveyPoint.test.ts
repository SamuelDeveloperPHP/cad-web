import { createEmptyDocument, type CadDocument, type PointEntity } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import { SelectTool } from "../src";
import { ObjectSnapService } from "../src/snaps/ObjectSnapService";
import { createMockToolContext, createPointerEvent } from "./testContext";

function documentWithPoints(): CadDocument {
  const points: PointEntity[] = [
    { id: "pt_a", layerId: "layer_0", type: "point", position: { x: 10, y: 10 }, elevation: 5 },
    { id: "pt_b", layerId: "layer_0", type: "point", position: { x: 50, y: 50 }, elevation: 7 }
  ];

  return { ...createEmptyDocument("topo"), entities: points };
}

describe("ponto topográfico nas ferramentas", () => {
  it("o Select apanha o ponto perto do clique e nada longe dele", () => {
    const tool = new SelectTool();
    const context = createMockToolContext({ document: documentWithPoints() });

    tool.onPointerDown(createPointerEvent({ x: 10.2, y: 9.9 }), context);
    tool.onPointerUp(createPointerEvent({ x: 10.2, y: 9.9 }), context);
    expect(context.selection.entityIds).toEqual(["pt_a"]);

    tool.onPointerDown(createPointerEvent({ x: 30, y: 30 }), context);
    tool.onPointerUp(createPointerEvent({ x: 30, y: 30 }), context);
    expect(context.selection.entityIds).toEqual([]);
  });

  it("a janela de seleção pega os pontos dentro dela", () => {
    const tool = new SelectTool();
    const context = createMockToolContext({ document: documentWithPoints() });

    tool.onPointerDown(createPointerEvent({ x: 0, y: 0 }), context);
    tool.onPointerMove(createPointerEvent({ x: 60, y: 60 }), context);
    tool.onPointerUp(createPointerEvent({ x: 60, y: 60 }), context);
    expect([...context.selection.entityIds].sort()).toEqual(["pt_a", "pt_b"]);
  });

  it("o snap Node cola no ponto do desenho", () => {
    const context = createMockToolContext({ document: documentWithPoints(), viewport: { origin: { x: 0, y: 0 }, scale: 1 } });
    const service = new ObjectSnapService({ enabled: true, tolerancePx: 10, node: true } as never);
    const result = service.findSnap(createPointerEvent({ x: 52, y: 49 }), context);

    expect(result?.snapped).toBe(true);
    expect(result?.point).toEqual({ x: 50, y: 50 });
    expect(result?.candidate?.type).toBe("node");
  });
});
