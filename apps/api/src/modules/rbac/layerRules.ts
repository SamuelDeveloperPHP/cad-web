/**
 * Permissoes por disciplina sobre o documento em JSON. O servidor nao importa o kernel: esta e a mesma regra de
 * `packages/cad-core/src/disciplines.ts`, escrita sobre JSON puro, e as duas sao conferidas com os mesmos vetores
 * (`packages/cad-core/test-vectors/discipline-restrictions.json`). Puro (sem rede nem banco).
 */

export interface DisciplineRule {
  name: string;
  layers: string[];
}

export interface LayerRestrictions {
  /** Disciplinas que a pessoa nao pode alterar. */
  blocked: DisciplineRule[];
  /** Camadas das disciplinas que ela pode: valem mais que o bloqueio de outra com a mesma camada. */
  allowed: string[];
}

export interface LayerViolation {
  layer: string;
  discipline: string;
}

export const NO_LAYER_RESTRICTIONS: LayerRestrictions = { blocked: [], allowed: [] };

export const hasLayerRestrictions = (restrictions: LayerRestrictions): boolean => restrictions.blocked.length > 0;

type Item = Record<string, unknown>;

const isItem = (value: unknown): value is Item => typeof value === 'object' && value !== null && !Array.isArray(value);
const itemsOf = (value: unknown): Item[] => (Array.isArray(value) ? (value.filter(isItem) as Item[]) : []);
const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Nome de camada contra um padrao, sem diferenciar maiusculas; `*` vale qualquer trecho. */
export function layerNameMatches(pattern: string, name: string): boolean {
  const parts = pattern.trim().toLowerCase().split('*');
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

export function restrictingDiscipline(restrictions: LayerRestrictions, layerName: string): string | null {
  if (restrictions.allowed.some((pattern) => layerNameMatches(pattern, layerName))) {
    return null;
  }
  return (
    restrictions.blocked.find((rule) => rule.layers.some((pattern) => layerNameMatches(pattern, layerName)))?.name ?? null
  );
}

function restrictedLayerIds(document: Item, restrictions: LayerRestrictions): Map<string, LayerViolation> {
  const found = new Map<string, LayerViolation>();
  for (const layer of itemsOf(document.layers)) {
    const discipline = restrictingDiscipline(restrictions, textOf(layer.name));
    if (discipline !== null) {
      found.set(textOf(layer.id), { layer: textOf(layer.name), discipline });
    }
  }
  return found;
}

function allEntities(document: Item): Item[] {
  let list = itemsOf(document.entities);
  for (const layout of itemsOf(document.layouts)) {
    const entities = itemsOf(layout.entities);
    if (entities.length > 0) {
      list = list.concat(entities);
    }
  }
  return list;
}

/** Dos ids informados, os que estao em camadas que a pessoa nao pode alterar. */
export function restrictedEntityIds(document: Item, restrictions: LayerRestrictions, ids: readonly string[]): Set<string> {
  const found = new Set<string>();
  if (!hasLayerRestrictions(restrictions)) {
    return found;
  }
  const layers = restrictedLayerIds(document, restrictions);
  const wanted = new Set(ids);
  for (const entity of allEntities(document)) {
    if (wanted.has(textOf(entity.id)) && layers.has(textOf(entity.layerId))) {
      found.add(textOf(entity.id));
    }
  }
  return found;
}

/** Igualdade de conteudo sem depender da ordem das chaves (o `jsonb` reordena). */
function sameContent(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) {
    return false;
  }
  if (Array.isArray(a)) {
    return a.length === (b as unknown[]).length && a.every((value, index) => sameContent(value, (b as unknown[])[index]));
  }
  const left = a as Item;
  const right = b as Item;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].every((key) => sameContent(left[key], right[key]));
}

/** Entidades que entraram, sairam ou mudaram, como pares antes/depois. */
function changedEntities(before: Item[], after: Item[]): Array<[Item | undefined, Item | undefined]> {
  // Referencia presente dos dois lados esta intacta: sobra pouco para comparar por id.
  const kept = new Set(before);
  const added = new Map<string, Item>();
  for (const entity of after) {
    if (!kept.delete(entity)) {
      added.set(textOf(entity.id), entity);
    }
  }
  const changes: Array<[Item | undefined, Item | undefined]> = [];
  for (const entity of kept) {
    const next = added.get(textOf(entity.id));
    added.delete(textOf(entity.id));
    if (next === undefined || !sameContent(entity, next)) {
      changes.push([entity, next]);
    }
  }
  for (const entity of added.values()) {
    changes.push([undefined, entity]);
  }
  return changes;
}

/** Ligar, desligar, travar e reordenar uma camada nao muda o conteudo dela. */
function layerContent(layer: Item): Item {
  const { visible: _visible, locked: _locked, order: _order, ...content } = layer;
  return content;
}

/** Blocos usados pelas entidades (e os aninhados) e o que eles contem. */
function usedBlocks(document: Item, entities: Item[]): { names: Set<string>; entities: Item[] } {
  const definitions = new Map(itemsOf(document.blocks).map((block) => [textOf(block.name), block]));
  const names = new Set<string>();
  const found: Item[] = [];
  const queue = [...entities];
  for (let index = 0; index < queue.length; index += 1) {
    const entity = queue[index]!;
    const name = textOf(entity.blockName);
    if (entity.type === 'block' && !names.has(name)) {
      names.add(name);
      for (const inner of itemsOf(definitions.get(name)?.entities)) {
        queue.push(inner);
        found.push(inner);
      }
    }
  }
  return { names, entities: found };
}

/** O que a mudanca altera em camadas que a pessoa nao pode alterar (uma vez por camada). */
export function findDisciplineViolations(before: Item, after: Item, restrictions: LayerRestrictions): LayerViolation[] {
  if (!hasLayerRestrictions(restrictions) || before === after) {
    return [];
  }
  const previousLayers = restrictedLayerIds(before, restrictions);
  const nextLayers = restrictedLayerIds(after, restrictions);
  const violations = new Map<string, LayerViolation>();
  const report = (violation: LayerViolation | undefined): void => {
    if (violation !== undefined) {
      violations.set(violation.layer.toLowerCase(), violation);
    }
  };
  const reportChanges = (previous: Item[], next: Item[]): void => {
    for (const [old, current] of changedEntities(previous, next)) {
      report(old === undefined ? undefined : previousLayers.get(textOf(old.layerId)));
      report(current === undefined ? undefined : nextLayers.get(textOf(current.layerId)));
    }
  };

  // Camadas de outras disciplinas: nao mudam nem somem; e nenhuma camada nova (ou renomeada) entra nelas.
  if (before.layers !== after.layers) {
    const current = new Map(itemsOf(after.layers).map((layer) => [textOf(layer.id), layer]));
    for (const layer of itemsOf(before.layers)) {
      const id = textOf(layer.id);
      const next = current.get(id);
      if (previousLayers.has(id) && (next === undefined || !sameContent(layerContent(layer), layerContent(next)))) {
        report(previousLayers.get(id));
      }
    }
    for (const [id, violation] of nextLayers) {
      if (!previousLayers.has(id)) {
        report(violation);
      }
    }
  }

  if (before.entities !== after.entities || before.layouts !== after.layouts) {
    reportChanges(allEntities(before), allEntities(after));
  }

  const blocksChanged = before.blocks !== after.blocks;
  const stylesChanged = before.dimensionStyles !== after.dimensionStyles;
  if ((!blocksChanged && !stylesChanged) || (previousLayers.size === 0 && nextLayers.size === 0)) {
    return [...violations.values()];
  }

  // O que os objetos das outras disciplinas usam: blocos (inclusive aninhados) e estilos de cota.
  const usage = new Map<string, LayerViolation>();
  const styleUsage = new Map<string, LayerViolation>();
  for (const entity of allEntities(before)) {
    const violation = previousLayers.get(textOf(entity.layerId));
    if (violation === undefined) {
      continue;
    }
    const used = usedBlocks(before, [entity]);
    used.names.forEach((name) => usage.set(name, violation));
    for (const item of [entity, ...used.entities]) {
      if (item.type === 'dimension') {
        styleUsage.set(textOf(item.dimensionStyleId) || 'dimstyle_standard', violation);
      }
    }
  }

  if (blocksChanged) {
    const previous = new Map(itemsOf(before.blocks).map((block) => [textOf(block.name), block]));
    const next = new Map(itemsOf(after.blocks).map((block) => [textOf(block.name), block]));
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
      reportChanges(itemsOf(old?.entities), itemsOf(current?.entities));
    }
  }

  if (stylesChanged) {
    const current = new Map(itemsOf(after.dimensionStyles).map((style) => [textOf(style.id), style]));
    for (const style of itemsOf(before.dimensionStyles)) {
      const next = current.get(textOf(style.id));
      if (next === undefined || !sameContent(style, next)) {
        report(styleUsage.get(textOf(style.id)));
      }
    }
  }

  return [...violations.values()];
}

export function describeLayerViolations(violations: readonly LayerViolation[]): string {
  const [first] = violations;
  if (first === undefined) {
    return '';
  }
  return violations.length === 1
    ? `A camada "${first.layer}" é da disciplina ${first.discipline}: você pode ver, mas não alterar.`
    : `Camadas de outras disciplinas (${violations.map((violation) => violation.layer).join(', ')}): você pode ver, mas não alterar.`;
}
