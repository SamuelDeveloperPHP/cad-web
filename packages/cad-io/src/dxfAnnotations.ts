import { annotationAnchors, annotationPrimitives, type AnnotationEntity, type BlockDefinition, type CadDocument, type CadEntity } from "@cad-web/cad-core";
import { DXF_ANNOTATION_BLOCK_PREFIX, isEmbeddedKind, rememberEmbeddedAnnotation } from "./dxfAnnotationData";

// Nome-base do bloco gerado para cada tipo de anotação. A chamada múltipla e a tabela em grade levam o objeto
// editável nos dados estendidos da inserção (ver dxfAnnotationData).
const BLOCK_PREFIXES: Readonly<Record<AnnotationEntity["kind"], string>> = {
  level: "CADWEB_COTA",
  slope: "CADWEB_DECLIVIDADE",
  table: "CADWEB_TABELA",
  multileader: `${DXF_ANNOTATION_BLOCK_PREFIX}CHAMADA`,
  gridTable: `${DXF_ANNOTATION_BLOCK_PREFIX}TABELA`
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
  const counters: Record<AnnotationEntity["kind"], number> = { level: 0, slope: 0, table: 0, multileader: 0, gridTable: 0 };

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

      const definition: BlockDefinition = { name, basePoint: anchor, entities: annotationPrimitives(entity, { ...document, blocks: definitions }) };

      if (isEmbeddedKind(entity.kind)) rememberEmbeddedAnnotation(definition, entity);

      generated.push(definition);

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

  // As entidades dos layouts (em mm de papel) também: os blocos gerados ficam na lista comum de definições.
  let changedLayouts = false;
  const layouts = (document.layouts ?? []).map((layout) => {
    const next = replace(layout.entities);

    if (next === layout.entities) {
      return layout;
    }

    changedLayouts = true;
    return { ...layout, entities: next };
  });

  if (entities === document.entities && !changedDefinitions && !changedLayouts) {
    return document;
  }

  return { ...document, entities, ...(changedLayouts ? { layouts } : {}), blocks: [...replacedDefinitions, ...generated] };
}
