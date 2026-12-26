import { createEmptyDocument, createAttributeValues, entityBoundingBox, type BlockReferenceEntity } from "@cad-web/cad-core";
import type { LibraryBlock } from "@cad-web/cad-library";
import { resolveDependencies } from "@cad-web/cad-library";
import { renderDocument2D } from "@cad-web/cad-renderer";

const WIDTH = 240;
const HEIGHT = 180;
const PADDING = 14;
// O cache é por objeto: quando uma entrada é editada ou substituída, a miniatura antiga some junto.
const cache = new WeakMap<LibraryBlock, string>();

/**
 * Miniatura (data URL de PNG) de um bloco da biblioteca, desenhada pelo mesmo renderer do editor. O resultado fica
 * em cache por entrada; null quando o ambiente não tem canvas.
 */
export function libraryThumbnail(block: LibraryBlock): string | null {
  const cached = cache.get(block);

  if (cached !== undefined) {
    return cached;
  }

  if (typeof document === "undefined") {
    return null;
  }

  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const context = canvas.getContext("2d");

  if (context === null) {
    return null;
  }

  try {
    const blocks = [...resolveDependencies(block), block.definition];
    const reference: BlockReferenceEntity = {
      id: "thumbnail",
      layerId: "layer_0",
      type: "block",
      blockName: block.definition.name,
      position: { x: 0, y: 0 },
      // Os atributos aparecem com o valor padrão, como ficariam ao inserir.
      ...(createAttributeValues(block.definition) !== undefined ? { attributes: createAttributeValues(block.definition)! } : {})
    };
    const mini = { ...createEmptyDocument("thumbnail"), blocks, entities: [reference] };
    const box = entityBoundingBox(reference, blocks, mini);
    const width = Math.max(box.maxX - box.minX, 1e-6);
    const height = Math.max(box.maxY - box.minY, 1e-6);
    const scale = Math.min((WIDTH - 2 * PADDING) / width, (HEIGHT - 2 * PADDING) / height);
    const centerX = (box.minX + box.maxX) / 2;
    const centerY = (box.minY + box.maxY) / 2;

    renderDocument2D(context, mini, { scale, origin: { x: centerX - WIDTH / (2 * scale), y: centerY - HEIGHT / (2 * scale) } }, { strokeColor: "#d8dee6", lineWidth: 1.3 });

    const url = canvas.toDataURL("image/png");
    cache.set(block, url);
    return url;
  } catch {
    return null;
  }
}
