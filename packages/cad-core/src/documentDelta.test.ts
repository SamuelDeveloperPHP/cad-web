import { describe, expect, it } from "vitest";
import {
  applyCollectionDelta,
  applyDocumentDelta,
  createEmptyDocument,
  deltaTouchedEntityIds,
  diffCollection,
  diffDocumentDelta,
  footprintOfDelta,
  isEmptyDocumentDelta,
  jsonEqual,
  mergeFootprints,
  restrictDeltaToFootprint,
  splitDocumentDelta,
  type CadDocument,
  type CadEntity,
  type CadLayout,
  type DeltaItem
} from "./index";

function line(id: string, x = 0): CadEntity {
  return { id, type: "line", layerId: "layer_0", start: { x, y: 0 }, end: { x: x + 10, y: 0 } } as unknown as CadEntity;
}

function doc(ids: string[], extra: Partial<CadDocument> = {}): CadDocument {
  return { ...createEmptyDocument("d"), entities: ids.map((id) => line(id)), ...extra } as CadDocument;
}

function ids(document: CadDocument): string[] {
  return document.entities.map((entity) => entity.id);
}

// Aplica o delta e confere que o resultado é idêntico (inclusive na ordem) ao documento de destino.
function roundTrip(previous: CadDocument, next: CadDocument): void {
  const delta = diffDocumentDelta(previous, next);
  expect(applyDocumentDelta(previous, delta)).toEqual(next);
  // E depois de passar pela rede (JSON).
  const wire = JSON.parse(JSON.stringify(delta)) as typeof delta;
  expect(applyDocumentDelta(previous, wire)).toEqual(next);
}

describe("jsonEqual", () => {
  it("compara estruturas e ignora propriedades undefined", () => {
    expect(jsonEqual({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
    expect(jsonEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(jsonEqual({ a: 1 }, { a: 2 })).toBe(false);
    expect(jsonEqual([1, 2], [1, 2, 3])).toBe(false);
    expect(jsonEqual(null, {})).toBe(false);
    expect(jsonEqual(NaN, NaN)).toBe(true);
  });
});

describe("diffDocumentDelta / applyDocumentDelta", () => {
  it("devolve delta vazio para documentos iguais e para a mesma referência", () => {
    const a = doc(["a", "b"]);
    expect(isEmptyDocumentDelta(diffDocumentDelta(a, a))).toBe(true);
    expect(isEmptyDocumentDelta(diffDocumentDelta(a, { ...a, entities: [...a.entities] }))).toBe(true);
    // Objetos recriados com o mesmo conteúdo não geram alteração.
    expect(isEmptyDocumentDelta(diffDocumentDelta(a, { ...a, entities: a.entities.map((e) => ({ ...e })) }))).toBe(true);
    expect(applyDocumentDelta(a, {})).toBe(a);
  });

  it("modificação no lugar leva só as entidades alteradas", () => {
    const a = doc(["a", "b", "c"]);
    const b = { ...a, entities: [a.entities[0]!, line("b", 99), a.entities[2]!] } as CadDocument;
    const delta = diffDocumentDelta(a, b);

    expect(delta.collections?.entities?.update?.map((item) => item.id)).toEqual(["b"]);
    expect(delta.collections?.entities?.insert).toBeUndefined();
    expect(delta.collections?.entities?.remove).toBeUndefined();
    roundTrip(a, b);
  });

  it("adição ao fim, remoção e substituição de várias entidades", () => {
    const a = doc(["a", "b", "c", "d"]);
    roundTrip(a, doc(["a", "b", "c", "d", "e", "f"]));
    roundTrip(a, doc(["b", "d"]));
    roundTrip(a, doc([]));
    roundTrip(doc([]), a);
    roundTrip(a, doc(["x", "b", "y", "d", "z"]));
  });

  it("insere no meio e no início, mantendo a ordem", () => {
    const a = doc(["a", "b", "c"]);
    roundTrip(a, doc(["a", "n1", "n2", "b", "c"]));
    roundTrip(a, doc(["n1", "a", "b", "c"]));
    roundTrip(a, doc(["a", "n1", "b", "n2", "c", "n3"]));
  });

  it("reordenações viram remoção + reinserção e reproduzem a ordem", () => {
    const a = doc(["a", "b", "c", "d", "e"]);
    roundTrip(a, doc(["e", "d", "c", "b", "a"]));
    roundTrip(a, doc(["a", "c", "b", "d", "e"]));
    roundTrip(a, doc(["b", "c", "d", "e", "a"]));
    // Reordenar junto com remover, adicionar e modificar.
    const modified = { ...doc(["c", "n", "a", "e"]), entities: [line("c", 5), line("n"), line("a"), line("e")] } as CadDocument;
    roundTrip(a, modified);
  });

  it("teste aleatório de ida e volta (ordem inclusa)", () => {
    let seed = 12345;
    const random = (): number => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };

    for (let round = 0; round < 300; round += 1) {
      const size = Math.floor(random() * 12);
      const pool = Array.from({ length: 20 }, (_, index) => `e${index}`);
      const pick = (count: number): string[] => {
        const copy = [...pool].sort(() => random() - 0.5);
        return copy.slice(0, count);
      };
      const previous = doc(pick(size));
      const nextIds = pick(Math.floor(random() * 14));
      const next = {
        ...previous,
        entities: nextIds.map((id) => {
          const old = previous.entities.find((entity) => entity.id === id);
          return old !== undefined && random() < 0.6 ? old : line(id, Math.floor(random() * 5));
        })
      } as CadDocument;
      roundTrip(previous, next);
    }
  });

  it("camadas, estilos de cota e blocos (chave name)", () => {
    const a = doc(["a"], {
      blocks: [{ name: "B1", basePoint: { x: 0, y: 0 }, entities: [line("b1")] }]
    });
    const layer = { id: "L2", name: "Elétrica", color: "#fff", visible: true, locked: false, order: 1 };
    const b = {
      ...a,
      layers: [...a.layers, layer],
      blocks: [{ name: "B2", basePoint: { x: 0, y: 0 }, entities: [line("b2")] }, ...(a.blocks ?? [])]
    } as CadDocument;

    roundTrip(a, b);
    roundTrip(b, a);
    expect(diffDocumentDelta(a, b).collections?.blocks?.key).toBe("name");
  });

  it("campos simples e remoção de campos opcionais", () => {
    const a = doc(["a"]);
    const georeference = { datum: "SIRGAS2000", zone: 23, hemisphere: "S", originEasting: 1, originNorthing: 2 };
    const b = { ...a, georeference, attributeDisplay: "off" } as unknown as CadDocument;

    roundTrip(a, b);
    roundTrip(b, a);
    expect(diffDocumentDelta(b, a).removeFields).toEqual(expect.arrayContaining(["georeference", "attributeDisplay"]));
  });

  it("campos de sessão excluídos não entram no delta", () => {
    const a = doc(["a"]);
    const b = { ...a, activeLayerId: "outra", displayUnit: "cm" } as CadDocument;
    const delta = diffDocumentDelta(a, b, { excludeFields: ["activeLayerId", "displayUnit"] });

    expect(isEmptyDocumentDelta(delta)).toBe(true);
    expect(diffDocumentDelta(a, b).fields).toEqual({ activeLayerId: "outra", displayUnit: "cm" });
  });

  it("atualização de chave inexistente é ignorada (a remoção vence)", () => {
    const base = doc(["a", "b"]);
    const updated = applyCollectionDelta(base.entities as unknown as DeltaItem[], { key: "id", update: [line("zzz", 5) as unknown as DeltaItem] });

    expect(updated).toBe(base.entities);
  });

  it("inserção de chave que já existe não duplica", () => {
    const base = doc(["a", "b"]);
    const result = applyCollectionDelta(base.entities as unknown as DeltaItem[], { key: "id", insert: [line("a", 7) as unknown as DeltaItem] });

    expect(result.map((item) => item.id)).toEqual(["a", "b"]);
    expect((result[0] as unknown as { start: { x: number } }).start.x).toBe(7);
  });

  it("âncora que não existe leva a corrida para o fim", () => {
    const base = doc(["a", "b"]);
    const result = applyCollectionDelta(base.entities as unknown as DeltaItem[], {
      key: "id",
      insert: [line("n1") as unknown as DeltaItem, line("n2") as unknown as DeltaItem],
      after: { n1: "sumiu" }
    });

    expect(result.map((item) => item.id)).toEqual(["a", "b", "n1", "n2"]);
  });

  it("não altera os objetos de entrada e preserva referências intactas", () => {
    const a = doc(["a", "b", "c"]);
    const frozen = JSON.stringify(a);
    const b = { ...a, entities: [a.entities[0]!, line("b", 9), a.entities[2]!, line("d")] } as CadDocument;
    const result = applyDocumentDelta(a, diffDocumentDelta(a, b));

    expect(JSON.stringify(a)).toBe(frozen);
    expect(result.entities[0]).toBe(a.entities[0]);
    expect(result.entities[2]).toBe(a.entities[2]);
  });
});

describe("layouts", () => {
  const paper = { size: "A3", orientation: "landscape", width: 420, height: 297 } as unknown as CadLayout["paper"];
  const layout = (id: string, entities: CadEntity[], name = id): CadLayout => ({ id, name, paper, entities });

  it("mudança só nas entidades do layout vai em sub-delta e preserva o resto", () => {
    const a = doc(["m1"], { layouts: [layout("L1", [line("p1"), line("p2")])] });
    const b = { ...a, layouts: [layout("L1", [line("p1"), line("p2", 40), line("p3")])] } as CadDocument;
    const delta = diffDocumentDelta(a, b);

    expect(delta.collections?.layouts?.update).toBeUndefined();
    expect(delta.collections?.layouts?.nested?.L1?.entities?.update?.map((item) => item.id)).toEqual(["p2"]);
    expect([...deltaTouchedEntityIds(delta)].sort()).toEqual(["p2", "p3"]);
    roundTrip(a, b);
  });

  it("mudança no nome sem tocar nas entidades não leva as entidades", () => {
    const a = doc([], { layouts: [layout("L1", [line("p1")])] });
    const b = { ...a, layouts: [layout("L1", a.layouts![0]!.entities as CadEntity[], "Renomeado")] } as CadDocument;
    const delta = diffDocumentDelta(a, b);

    expect(delta.collections?.layouts?.update?.[0]).not.toHaveProperty("entities");
    roundTrip(a, b);
  });

  it("layout adicionado leva as entidades; removido e reordenado voltam inteiros", () => {
    const a = doc([], { layouts: [layout("L1", [line("p1")]), layout("L2", [line("q1")])] });

    roundTrip(a, { ...a, layouts: [...a.layouts!, layout("L3", [line("r1")])] } as CadDocument);
    roundTrip(a, { ...a, layouts: [a.layouts![0]!] } as CadDocument);
    roundTrip(a, { ...a, layouts: [a.layouts![1]!, a.layouts![0]!] } as CadDocument);
    roundTrip(a, { ...a, layouts: [] } as CadDocument);
  });
});

describe("deltaTouchedEntityIds", () => {
  it("reúne ids criados, alterados e removidos", () => {
    const a = doc(["a", "b", "c"]);
    const b = { ...a, entities: [line("a", 3), line("c"), line("n")] } as CadDocument;

    expect([...deltaTouchedEntityIds(diffDocumentDelta(a, b))].sort()).toEqual(["a", "b", "n"].sort());
  });
});

describe("footprint", () => {
  it("restringe um delta ao que o comando tocou", () => {
    const base = doc(["a", "b", "c"]);
    const afterCommand = { ...base, entities: [line("a", 1), base.entities[1]!, base.entities[2]!] } as CadDocument;
    const footprint = footprintOfDelta(diffDocumentDelta(base, afterCommand));

    // Depois, outra pessoa mexe em "b"; o desfazer bruto devolveria um retrato antigo de tudo.
    const current = { ...afterCommand, entities: [afterCommand.entities[0]!, line("b", 50), afterCommand.entities[2]!] } as CadDocument;
    const rawUndo = base;
    const restricted = restrictDeltaToFootprint(diffDocumentDelta(current, rawUndo), footprint);
    const result = applyDocumentDelta(current, restricted);

    expect((result.entities[0] as unknown as { start: { x: number } }).start.x).toBe(0);
    expect(result.entities[1]).toBe(current.entities[1]);
  });

  it("união de pegadas e campos", () => {
    const a = footprintOfDelta(diffDocumentDelta(doc(["a"]), doc(["a", "b"])));
    const b = footprintOfDelta(diffDocumentDelta(doc(["a"]), { ...doc(["a"]), georeference: undefined, units: "cm" } as CadDocument));
    const merged = mergeFootprints(a, b);

    expect(merged.collections.get("entities")?.has("b")).toBe(true);
    expect(merged.fields.has("units")).toBe(true);
  });
});

describe("splitDocumentDelta", () => {
  it("pedaços aplicados em sequência dão o mesmo resultado, em corridas no meio e no fim", () => {
    const a = doc(Array.from({ length: 40 }, (_, index) => `e${index}`));
    const insertedMiddle = Array.from({ length: 30 }, (_, index) => line(`m${index}`));
    const insertedTail = Array.from({ length: 30 }, (_, index) => line(`t${index}`));
    const next = {
      ...a,
      entities: [
        ...a.entities.slice(0, 10),
        ...insertedMiddle,
        ...a.entities.slice(10, 20).filter((entity) => entity.id !== "e12"),
        line("e15", 77),
        ...a.entities.slice(20),
        ...insertedTail
      ]
    } as CadDocument;
    // e15 foi duplicado acima: mantém só a versão alterada.
    const deduped = { ...next, entities: next.entities.filter((entity, index, all) => all.findIndex((other) => other.id === entity.id) === index || (entity as unknown as { start: { x: number } }).start.x === 77) } as CadDocument;
    const target = { ...deduped, entities: deduped.entities.filter((entity, index, all) => all.findLastIndex((other) => other.id === entity.id) === index) } as CadDocument;

    const delta = diffDocumentDelta(a, target);
    const chunks = splitDocumentDelta(delta, 600);

    expect(chunks.length).toBeGreaterThan(3);
    let current = a;
    for (const chunk of chunks) {
      current = applyDocumentDelta(current, JSON.parse(JSON.stringify(chunk)) as typeof chunk);
    }
    expect(current).toEqual(target);
    expect(ids(current)).toEqual(ids(target));
  });

  it("delta pequeno continua num único pedaço; campos e remoções vão junto", () => {
    const a = doc(["a", "b"]);
    const b = { ...doc(["a"]), georeference: { datum: "WGS84", zone: 22, hemisphere: "N", originEasting: 0, originNorthing: 0 } } as unknown as CadDocument;
    const chunks = splitDocumentDelta(diffDocumentDelta(a, b), 100_000);

    expect(chunks).toHaveLength(1);
    expect(applyDocumentDelta(a, chunks[0]!)).toEqual(b);
  });

  it("um item maior que o limite vai sozinho", () => {
    const big = { ...line("big"), note: "x".repeat(5000) } as CadEntity;
    const a = doc([]);
    const b = { ...a, entities: [big, line("s")] } as CadDocument;
    const chunks = splitDocumentDelta(diffDocumentDelta(a, b), 1000);
    let current = a;
    chunks.forEach((chunk) => {
      current = applyDocumentDelta(current, chunk);
    });

    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(current).toEqual(b);
  });

  it("delta vazio não gera pedaços", () => {
    expect(splitDocumentDelta({}, 1000)).toEqual([]);
  });
});

describe("diffCollection", () => {
  it("é nulo quando a referência é a mesma", () => {
    const items = [line("a")] as unknown as DeltaItem[];
    expect(diffCollection(items, items, "id")).toBeNull();
    expect(diffCollection(undefined, undefined, "id")).toBeNull();
  });

  it("acréscimo no fim (mesmos objetos antes) vira só inserção, sem âncoras", () => {
    const before = [line("a"), line("b")] as unknown as DeltaItem[];
    const after = [...before, line("c") as unknown as DeltaItem, line("d") as unknown as DeltaItem];

    expect(diffCollection(before, after, "id")).toEqual({ key: "id", insert: [after[2], after[3]] });
  });

  it("acréscimo no fim com um item de antes trocado segue pelo caminho geral e reproduz o resultado", () => {
    const before = [line("a"), line("b")];
    const changed = [line("a"), line("b", 5), line("c")];

    roundTrip({ ...doc([]), entities: before }, { ...doc([]), entities: changed });
  });
});
