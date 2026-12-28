import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { findDisciplineViolations, type LayerRestrictions } from './layerRules.js';

// Mesmos vetores usados pelos testes do kernel (packages/cad-core/test-vectors): as duas implementacoes
// da regra de disciplinas precisam concordar.
const vectors = JSON.parse(
  readFileSync(new URL('../../../../../packages/cad-core/test-vectors/discipline-restrictions.json', import.meta.url), 'utf8'),
) as {
  before: Record<string, unknown>;
  cases: Array<{ name: string; restrictions: LayerRestrictions; after: Record<string, unknown>; violations: string[] }>;
};

/** Devolve o mesmo JSON com as chaves em outra ordem (como o `jsonb` faz). */
function reorder(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reorder);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).reverse().map(([key, inner]) => [key, reorder(inner)]));
}

describe('regra de disciplinas sobre JSON', () => {
  for (const item of vectors.cases) {
    it(item.name, () => {
      const found = (after: Record<string, unknown>) =>
        findDisciplineViolations(vectors.before, after, item.restrictions)
          .map((violation) => violation.layer)
          .sort();

      expect(found(item.after)).toEqual([...item.violations].sort());
      expect(found(reorder(item.after) as Record<string, unknown>)).toEqual([...item.violations].sort());
    });
  }
});
