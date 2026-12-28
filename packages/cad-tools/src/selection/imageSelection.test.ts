import { createEmptyDocument, createImageEntity, type CadDocument, type CadImageDefinition, type ImageEntity } from "@cad-web/cad-core";
import { DEFAULT_SNAP_SETTINGS } from "@cad-web/cad-geometry";
import { describe, expect, it } from "vitest";
import type { ToolContext } from "../contracts/ToolContext";
import { ObjectSnapService } from "../snaps/ObjectSnapService";
import { findNearestEntityId } from "./hitTesting";

const definition: CadImageDefinition = { id: "img_1", name: "planta.png", hash: "ab".repeat(32), format: "png" };
// Frame de 200 × 100 unidades com o canto superior esquerdo em (100, 100) (Y para baixo): ocupa x 100..300, y 100..200.
const image: ImageEntity = createImageEntity({ id: "e1", layerId: "layer_0", imageId: "img_1", widthPixels: 100, heightPixels: 50, insertion: { x: 100, y: 200 }, width: 200 });
const withLine: CadDocument = {
  ...createEmptyDocument("d"),
  images: [definition],
  entities: [image, { id: "ln", layerId: "layer_0", type: "line", start: { x: 150, y: 150 }, end: { x: 250, y: 150 } }]
};
const alone: CadDocument = { ...withLine, entities: [image] };

describe("seleção de imagens", () => {
  it("o clique na moldura e dentro da imagem a seleciona", () => {
    expect(findNearestEntityId(alone, { worldPoint: { x: 100, y: 150 }, toleranceWorld: 3 })).toBe("e1");
    expect(findNearestEntityId(alone, { worldPoint: { x: 200, y: 140 }, toleranceWorld: 3 })).toBe("e1");
    expect(findNearestEntityId(alone, { worldPoint: { x: 400, y: 400 }, toleranceWorld: 3 })).toBeNull();
    expect(findNearestEntityId(alone, { worldPoint: { x: 99, y: 99 }, toleranceWorld: 3 })).toBe("e1");
  });

  it("uma linha desenhada sobre a imagem vence o clique dentro dela", () => {
    expect(findNearestEntityId(withLine, { worldPoint: { x: 200, y: 151 }, toleranceWorld: 3 })).toBe("ln");
    expect(findNearestEntityId(withLine, { worldPoint: { x: 200, y: 180 }, toleranceWorld: 3 })).toBe("e1");
  });

  it("imagem em camada oculta não é selecionada", () => {
    const hidden: CadDocument = { ...alone, layers: alone.layers.map((layer) => ({ ...layer, visible: false })) };

    expect(findNearestEntityId(hidden, { worldPoint: { x: 200, y: 140 }, toleranceWorld: 3 })).toBeNull();
  });
});

describe("snaps da imagem", () => {
  const context = { document: alone, viewport: { origin: { x: 0, y: 0 }, scale: 1 } } as unknown as ToolContext;
  const at = (x: number, y: number) => ({ worldPoint: { x, y }, screenPoint: { x, y }, button: 0, shiftKey: false, ctrlKey: false, altKey: false }) as never;

  it("oferece os cantos e os meios das arestas do quadro", () => {
    const service = new ObjectSnapService(DEFAULT_SNAP_SETTINGS);
    const corner = service.findSnap(at(299, 101), context);
    const middle = service.findSnap(at(201, 199), context);

    expect(corner?.candidate?.type).toBe("endpoint");
    expect(corner?.point).toEqual({ x: 300, y: 100 });
    expect(middle?.candidate?.type).toBe("midpoint");
    expect(middle?.point).toEqual({ x: 200, y: 200 });
  });
});
