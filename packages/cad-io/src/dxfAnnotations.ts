import { annotationAnchors, annotationPrimitives, type AnnotationEntity, type BlockDefinition, type CadDocument, type CadEntity } from "@cad-web/cad-core";

// Nome-base do bloco gerado para cada tipo de anotação.
const BLOCK_PREFIXES: Readonly<Record<AnnotationEntity["kind"], string>> = {
  level: "CADWEB_COTA",
  slope: "CADWEB_DECLIVIDADE",
  table: "CADWEB_TABELA"
};

/**
 * O DXF não tem cota de nível, declividade nem tabela de coordenadas: cada anotação vira um bloco com o desenho
 * derivado, inserido no ponto anotado (no CAD de destino ela se move como um objeto só). Vale também para as
 * anotações dentro de definições de bloco. Sem anotações, devolve o próprio documento.
 */
export function annotationsAsBlocks(document: CadDocument): CadDocument {
  const definitions = document.blocks ?? [];
  const used = new Set(definitions.map((block) => block.name.toUpperCase()));
  const generated: BlockDefinition[] = [];
  const counters: Record<AnnotationEntity["kind"], number> = { level: 0, slope: 0, table: 0 };

  const nextName = (kind: AnnotationEntity["kind"]): string => {
    let name: string;

    do {
      counters[kind] += 1;
      name = `${BLOCK_PREFIXES[kind]}_${counters[kind]}`;
    } while (used.has(name.toUpperCase()));

    used.add(name.toUpperCase());
    return name;
  };

  const replace = (entities: ReadonlyArray<CadEntity>): ReadonlyArray<CadEntity> => {
    if (!entities.some((entity) => entity.type === "annotation")) {
      return entities;
    }

    return entities.map((entity): CadEntity => {
      if (entity.type !== "annotation") {
        return entity;
      }

      const name = nextName(entity.kind);
      const anchor = annotationAnchors(entity)[0]!;

      generated.push({ name, basePoint: anchor, entities: annotationPrimitives(entity) });

      return { id: entity.id, layerId: entity.layerId, type: "block", blockName: name, position: anchor };
    });
  };

  const entities = replace(document.entities);
  let changedDefinitions = false;
  const replacedDefinitions = definitions.map((block) => {
    const next = replace(block.entities);

    if (next === block.entities) {
      return block;
    }

    changedDefinitions = true;
    return { ...block, entities: next };
  });

  if (entities === document.entities && !changedDefinitions) {
    return document;
  }

  return { ...document, entities, blocks: [...replacedDefinitions, ...generated] };
}
