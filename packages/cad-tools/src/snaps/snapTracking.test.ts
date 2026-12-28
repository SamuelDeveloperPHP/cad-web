import { describe, expect, it } from "vitest";
import { createEmptyDocument, type CadDocument } from "@cad-web/cad-core";
import { DEFAULT_SNAP_SETTINGS } from "@cad-web/cad-geometry";
import type { ToolContext } from "../contracts/ToolContext";
import { ObjectSnapService } from "./ObjectSnapService";

const document: CadDocument = { ...createEmptyDocument("d"), entities: [{ id: "h", layerId: "layer_0", type: "line", start: { x: 0, y: 0 }, end: { x: 100, y: 0 } }] };
const context = { document, viewport: { origin: { x: 0, y: 0 }, scale: 1 } } as unknown as ToolContext;
const at = (x: number, y: number) => ({ worldPoint: { x, y }, screenPoint: { x, y }, button: 0, shiftKey: false, ctrlKey: false, altKey: false }) as never;

describe("memória do rastreamento no serviço de snap", () => {
  it("passar pela ponta permite a extensão depois, até o rastreamento ser limpo", () => {
    const service = new ObjectSnapService(DEFAULT_SNAP_SETTINGS);

    expect(service.findSnap(at(150, 2), context)?.snapped).toBe(false);

    const tip = service.findSnap(at(100, 1), context);
    expect(tip?.candidate?.type).toBe("endpoint");
    expect(tip?.acquired).toEqual([{ x: 100, y: 0 }]);

    const extended = service.findSnap(at(150, 2), context);
    expect(extended?.candidate?.type).toBe("extension");
    expect(extended?.point).toEqual({ x: 150, y: 0 });

    service.resetTracking();
    expect(service.findSnap(at(150, 2), context)?.snapped).toBe(false);
  });
});
