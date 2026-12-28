import type { CadDocument, CadEntity, CadLayer } from "./index";
import type { CommandRejection } from "./entityLocks";

// Permissões por disciplina. Cada projeto define disciplinas (um nome e as suas camadas, com "*" valendo qualquer
// trecho) e quem pode alterá-las; camadas fora de qualquer disciplina continuam livres. Aqui fica a regra pura:
// comparando o documento antes e depois, o que uma pessoa restrita mudou em camadas que não são dela. O servidor
// (apps/api) tem a mesma regra sobre JSON e os dois são conferidos por test-vectors/discipline-restrictions.json.

export type DisciplineRule = Readonly<{ name: string; layers: ReadonlyArray<string> }>;

export type LayerRestrictions = Readonly<{
  // Disciplinas que a pessoa NÃO pode alterar.
  blocked: ReadonlyArray<DisciplineRule>;
  // Camadas das disciplinas que ela pode: valem mais que o bloqueio de outra disciplina com a mesma camada.
  allowed: ReadonlyArray<string>;
}>;

export const NO_LAYER_RESTRICTIONS: LayerRestrictions = Object.freeze({ blocked: [], allowed: [] });

export type LayerViolation = Readonly<{ layer: string; discipline: string }>;

export function hasLayerRestrictions(restrictions: LayerRestrictions): boolean {
  return restrictions.blocked.length > 0;
}

// Nome de camada contra um padrão, sem diferenciar maiúsculas; "*" vale qualquer trecho (inclusive vazio).
export function layerNameMatches(pattern: string, name: string): boolean {
  const parts = pattern.trim().toLowerCase().split("*");
  const text = name.trim().toLowerCase();

  if (parts.length === 1) {
    return parts[0] === text;
  }

  const first = parts[0]!;
  const last = parts[parts.length - 1]!;

  if (text.length < first.length + last.length || !text.startsWith(first) || !text.endsWith(last)) {
    return false;
  }

  let from = first.length;
  const limit = text.length - last.length;

  for (const part of parts.slice(1, -1)) {
    const found = text.indexOf(part, from);

    if (found < 0 || found + part.length > limit) {
      return false;
    }

    from = found + part.length;
  }

  return true;
}

// A disciplina que impede alterar a camada, ou null quando ela é livre para a pessoa.
export function restrictingDiscipline(restrictions: LayerRestrictions, layerName: string): string | null {
  if (restrictions.allowed.some((pattern) => layerNameMatches(pattern, layerName))) {
    return null;
  }

  return restrictions.blocked.find((rule) => rule.layers.some((pattern) => layerNameMatches(pattern, layerName)))?.name ?? null;
}

// Ids das camadas do documento que a pessoa não pode alterar, com a disciplina de cada uma.
export function restrictedLayerIds(document: CadDocument, restrictions: LayerRestrictions): ReadonlyMap<string, LayerViolation> {
  const found = new Map<string, LayerViolation>();

  if (!hasLayerRestrictions(restrictions)) {
    return found;
  }

  for (const layer of document.layers) {
    const discipline = restrictingDiscipline(restrictions, layer.name);

    if (discipline !== null) {
      found.set(layer.id, { layer: layer.name, discipline });
    }
  }

  return found;
}

function allEntities(document: CadDocument): ReadonlyArray<CadEntity> {
  return (document.layouts ?? []).reduce<ReadonlyArray<CadEntity>>(
    (list, layout) => (layout.entities.length === 0 ? list : list.concat(layout.entities)),
    document.entities
  );
}

// Dos ids informados (do modelo ou dos layouts), os que estão em camadas que a pessoa não pode alterar.
export function restrictedEntityIds(document: CadDocument, restrictions: LayerRestrictions, ids: ReadonlyArray<string>): string[] {
  const layers = restrictedLayerIds(document, restrictions);

  if (layers.size === 0 || ids.length === 0) {
    return [];
  }

  const wanted = new Set(ids);
  return allEntities(document).filter((entity) => wanted.has(entity.id) && layers.has(entity.layerId)).map((entity) => entity.id);
}

// Igualdade de conteúdo, sem depender da ordem das chaves (o banco reordena o JSON).
function sameContent(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }

  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) {
    return false;
  }

  if (Array.isArray(a)) {
    return a.length === (b as unknown[]).length && a.every((item, index) => sameContent(item, (b as unknown[])[index]));
  }

  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);

  return [...keys].every((key) => sameContent(left[key], right[key]));
}

// Entidades que entraram, saíram ou mudaram entre duas listas, como pares antes/depois.
function changedEntities(before: ReadonlyArray<CadEntity>, after: ReadonlyArray<CadEntity>): ReadonlyArray<readonly [CadEntity | undefined, CadEntity | undefined]> {
  if (before === after) {
    return [];
  }

  // Referência presente dos dois lados está intacta: sobra pouco para comparar por id.
  const kept = new Set(before);
  const added = new Map<string, CadEntity>();

  for (const entity of after) {
    if (!kept.delete(entity)) {
      added.set(entity.id, entity);
    }
  }

  const changes: Array<readonly [CadEntity | undefined, CadEntity | undefined]> = [];

  for (const entity of kept) {
    const next = added.get(entity.id);
    added.delete(entity.id);

    if (next === undefined || !sameContent(entity, next)) {
      changes.push([entity, next]);
    }
  }

  for (const entity of added.values()) {
    changes.push([undefined, entity]);
  }

  return changes;
}

// Campos da camada que não mudam o conteúdo dela: ligar, desligar, travar e reordenar ficam livres.
function layerContent(layer: CadLayer): Record<string, unknown> {
  const { visible: _visible, locked: _locked, order: _order, ...content } = layer;
  return content;
}

// Visita os blocos usados pelas entidades (e os aninhados neles).
function usedBlockEntities(document: CadDocument, entities: ReadonlyArray<CadEntity>): { names: Set<string>; entities: CadEntity[] } {
  const names = new Set<string>();
  const found: CadEntity[] = [];
  const queue = [...entities];
  const definitions = new Map((document.blocks ?? []).map((block) => [block.name, block]));

  for (let index = 0; index < queue.length; index += 1) {
    const entity = queue[index]!;

    if (entity.type === "block" && !names.has(entity.blockName)) {
      names.add(entity.blockName);

      for (const inner of definitions.get(entity.blockName)?.entities ?? []) {
        queue.push(inner);
        found.push(inner);
      }
    }
  }

  return { names, entities: found };
}

/** O que a mudança de `before` para `after` altera em camadas que a pessoa não pode alterar (uma vez por camada). */
export function findDisciplineViolations(before: CadDocument, after: CadDocument, restrictions: LayerRestrictions): LayerViolation[] {
  if (!hasLayerRestrictions(restrictions) || before === after) {
    return [];
  }

  const previousLayers = restrictedLayerIds(before, restrictions);
  const nextLayers = restrictedLayerIds(after, restrictions);
  const violations = new Map<string, LayerViolation>();
  const report = (violation: LayerViolation | undefined) => {
    if (violation !== undefined) {
      violations.set(violation.layer.toLowerCase(), violation);
    }
  };
  const reportChanges = (previous: ReadonlyArray<CadEntity>, next: ReadonlyArray<CadEntity>) => {
    for (const [old, current] of changedEntities(previous, next)) {
      report(old === undefined ? undefined : previousLayers.get(old.layerId));
      report(current === undefined ? undefined : nextLayers.get(current.layerId));
    }
  };

  // Camadas de outras disciplinas: não mudam nem somem; e nenhuma camada nova (ou renomeada) entra nelas.
  if (before.layers !== after.layers) {
    const current = new Map(after.layers.map((layer) => [layer.id, layer]));

    for (const layer of before.layers) {
      const next = current.get(layer.id);

      if (previousLayers.has(layer.id) && (next === undefined || !sameContent(layerContent(layer), layerContent(next)))) {
        report(previousLayers.get(layer.id));
      }
    }

    for (const [id, violation] of nextLayers) {
      if (!previousLayers.has(id)) {
        report(violation);
      }
    }
  }

  // Objetos do modelo e dos layouts.
  if (before.entities !== after.entities || before.layouts !== after.layouts) {
    reportChanges(allEntities(before), allEntities(after));
  }

  const blocksChanged = before.blocks !== after.blocks;
  const stylesChanged = before.dimensionStyles !== after.dimensionStyles;

  if ((!blocksChanged && !stylesChanged) || (previousLayers.size === 0 && nextLayers.size === 0)) {
    return [...violations.values()];
  }

  // O que os objetos das outras disciplinas usam: blocos (inclusive aninhados) e estilos de cota.
  const owned = allEntities(before).filter((entity) => previousLayers.has(entity.layerId));
  const usage = new Map<string, LayerViolation>();
  const styleUsage = new Map<string, LayerViolation>();

  for (const entity of owned) {
    const violation = previousLayers.get(entity.layerId)!;
    const used = usedBlockEntities(before, [entity]);

    used.names.forEach((name) => usage.set(name, violation));

    for (const item of [entity, ...used.entities]) {
      if (item.type === "dimension") {
        styleUsage.set(item.dimensionStyleId ?? "dimstyle_standard", violation);
      }
    }
  }

  if (blocksChanged) {
    const previous = new Map((before.blocks ?? []).map((block) => [block.name, block]));
    const next = new Map((after.blocks ?? []).map((block) => [block.name, block]));

    for (const name of new Set([...previous.keys(), ...next.keys()])) {
      const old = previous.get(name);
      const current = next.get(name);

      if (old !== undefined && current !== undefined && sameContent(old, current)) {
        continue;
      }

      // Redefinir ou apagar um bloco muda os desenhos das outras disciplinas que o usam.
      if (old !== undefined) {
        report(usage.get(name));
      }

      reportChanges(old?.entities ?? [], current?.entities ?? []);
    }
  }

  if (stylesChanged) {
    const current = new Map(after.dimensionStyles.map((style) => [style.id, style]));

    for (const style of before.dimensionStyles) {
      const next = current.get(style.id);

      if (next === undefined || !sameContent(style, next)) {
        report(styleUsage.get(style.id));
      }
    }
  }

  return [...violations.values()];
}

// A disciplina alheia que usa o bloco (direta ou indiretamente): quem abre o editor de blocos é avisado antes.
export function restrictedBlockUsage(document: CadDocument, restrictions: LayerRestrictions, name: string): LayerViolation | null {
  const layers = restrictedLayerIds(document, restrictions);

  if (layers.size === 0) {
    return null;
  }

  for (const entity of allEntities(document)) {
    const violation = layers.get(entity.layerId);

    if (violation !== undefined && usedBlockEntities(document, [entity]).names.has(name)) {
      return violation;
    }
  }

  return null;
}

export function describeLayerViolations(violations: ReadonlyArray<LayerViolation>): string {
  const [first] = violations;

  if (first === undefined) {
    return "";
  }

  return violations.length === 1
    ? `A camada "${first.layer}" é da disciplina ${first.discipline}: você pode ver, mas não alterar.`
    : `Camadas de outras disciplinas (${violations.map((violation) => violation.layer).join(", ")}): você pode ver, mas não alterar.`;
}

// Guarda para o CommandHistory, no mesmo formato do guarda de bloqueios.
export function createDisciplineGuard(getRestrictions: () => LayerRestrictions): (before: CadDocument, after: CadDocument) => CommandRejection | null {
  return (before, after) => {
    const violations = findDisciplineViolations(before, after, getRestrictions());
    return violations.length === 0 ? null : { message: describeLayerViolations(violations), ids: [] };
  };
}
