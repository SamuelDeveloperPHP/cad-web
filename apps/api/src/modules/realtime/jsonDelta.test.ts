import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DeltaError,
  applyJsonCollectionDelta,
  applyJsonDocumentDelta,
  documentDeltaSchema,
  touchedEntityIds,
  validateDeltaItems,
  type JsonDocumentDelta,
  type JsonItem,
} from './jsonDelta.js';

interface Vector {
  name: string;
  before: JsonItem;
  delta: JsonDocumentDelta;
  after: JsonItem;
}

// Mesmos vetores usados pelos testes do kernel (packages/cad-core/test-vectors): as duas implementacoes
// do delta precisam chegar ao mesmo documento.
const vectors = JSON.parse(
  readFileSync(new URL('../../../../../packages/cad-core/test-vectors/document-delta.json', import.meta.url), 'utf8'),
) as Vector[];

describe('delta em JSON puro: conformidade com o kernel', () => {
  it('tem vetores suficientes', () => {
    expect(vectors.length).toBeGreaterThan(100);
  });

  it('aplica todos os vetores do kernel e passa pelo esquema de validacao', () => {
    for (const vector of vectors) {
      const parsed = documentDeltaSchema.safeParse(vector.delta);
      expect(parsed.success, vector.name).toBe(true);
      validateDeltaItems(vector.delta);
      expect(applyJsonDocumentDelta(vector.before, vector.delta), vector.name).toEqual(vector.after);
    }
  });
});

const line = (id: string): JsonItem => ({ id, type: 'line' });
const ids = (items: JsonItem[]): unknown[] => items.map((entry) => entry.id);

describe('applyJsonCollectionDelta', () => {
  it('nao altera a lista de entrada e devolve a mesma referencia quando nada muda', () => {
    const base = [line('a'), line('b')];
    expect(applyJsonCollectionDelta(base, { key: 'id' })).toBe(base);
    expect(applyJsonCollectionDelta(base, { key: 'id', remove: ['zzz'] })).toBe(base);
    const next = applyJsonCollectionDelta(base, { key: 'id', remove: ['a'], insert: [line('c')] });
    expect(ids(next)).toEqual(['b', 'c']);
    expect(ids(base)).toEqual(['a', 'b']);
  });

  it('ignora update de chave ausente e nao duplica insert de chave existente', () => {
    const base = [line('a')];
    expect(applyJsonCollectionDelta(base, { key: 'id', update: [{ id: 'x', type: 'circle' }] })).toBe(base);
    const next = applyJsonCollectionDelta(base, { key: 'id', insert: [{ id: 'a', type: 'circle' }] });
    expect(next).toEqual([{ id: 'a', type: 'circle' }]);
  });

  it('corrida com ancora inexistente vai para o fim', () => {
    const next = applyJsonCollectionDelta([line('a')], { key: 'id', insert: [line('n1'), line('n2')], after: { n1: 'sumiu' } });
    expect(ids(next)).toEqual(['a', 'n1', 'n2']);
  });
});

describe('validacao do delta recebido', () => {
  it('rejeita colecoes, campos e chaves fora do contrato', () => {
    for (const bad of [
      { collections: { segredo: { key: 'id' } } },
      { collections: { entities: { key: 'outra' } } },
      { fields: { __proto__x: 1 } },
      { fields: { entities: [] } },
      { fields: { id: 'novo' } },
      { fields: { activeLayerId: 'x' } },
      { removeFields: ['constructor'] },
      { extra: true },
      { collections: { layers: { key: 'id', nested: { a: { texto: { key: 'id' } } } } } },
    ]) {
      expect(documentDeltaSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('aceita campos normais e delta vazio', () => {
    expect(documentDeltaSchema.safeParse({}).success).toBe(true);
    expect(documentDeltaSchema.safeParse({ fields: { attributeDisplay: 'off', georeference: { zone: 23 } }, removeFields: ['georeference'] }).success).toBe(true);
  });

  it('item sem chave valida, chave repetida e chave de colecao errada viram DeltaError', () => {
    const check = (delta: JsonDocumentDelta): void => validateDeltaItems(delta);
    expect(() => check({ collections: { entities: { key: 'id', insert: [{ type: 'line' }] } } })).toThrow(DeltaError);
    expect(() => check({ collections: { entities: { key: 'id', update: [{ id: 5 }] } } })).toThrow(DeltaError);
    expect(() => check({ collections: { entities: { key: 'id', insert: [line('a'), line('a')] } } })).toThrow(DeltaError);
    expect(() => check({ collections: { blocks: { key: 'id' } } })).toThrow(DeltaError);
    expect(() => check({ collections: { entities: { key: 'id', nested: { x: { entities: { key: 'id' } } } } } })).toThrow(DeltaError);
    expect(() => check({ collections: { entities: { key: 'id', update: [line('a')] } } })).not.toThrow();
  });

  it('nao deixa o __proto__ de um campo ou de um item poluir objetos', () => {
    const delta = JSON.parse('{"fields":{"attributeDisplay":"off"},"collections":{"entities":{"key":"id","insert":[{"id":"a","__proto__":{"polluted":true}}]}}}') as JsonDocumentDelta;
    const result = applyJsonDocumentDelta({ entities: [] }, delta);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(ids(result.entities as JsonItem[])).toEqual(['a']);
  });
});

describe('touchedEntityIds', () => {
  it('reune ids do modelo, dos layouts e das entidades de layouts removidos', () => {
    const document: JsonItem = { layouts: [{ id: 'L1', entities: [line('p1'), line('p2')] }, { id: 'L2', entities: [line('q1')] }] };
    const delta: JsonDocumentDelta = {
      collections: {
        entities: { key: 'id', remove: ['m1'], update: [line('m2')], insert: [line('m3')] },
        layouts: { key: 'id', remove: ['L1'], nested: { L2: { entities: { key: 'id', update: [line('q1')] } } } },
      },
    };
    expect([...touchedEntityIds(document, delta)].sort()).toEqual(['m1', 'm2', 'm3', 'p1', 'p2', 'q1']);
  });
});
