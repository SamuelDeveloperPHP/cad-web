import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyDocumentDelta, diffDocumentDelta, splitDocumentDelta, type CadDocument } from "./index";

// Vetores de conformância do delta de documento. O servidor (apps/api) aplica o mesmo formato sobre JSON puro
// com implementação própria; os dois lados são conferidos com este arquivo. Para regenerar depois de mudar a
// semântica de propósito: UPDATE_VECTORS=1 npx vitest run src/documentDelta.vectors.test.ts

const FILE = new URL("../test-vectors/document-delta.json", import.meta.url);

type Item = Record<string, unknown>;
interface Vector {
  name: string;
  before: Record<string, unknown>;
  delta: unknown;
  after: Record<string, unknown>;
}

function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

const entity = (id: string, x = 0): Item => ({ id, type: "line", layerId: "layer_0", start: { x, y: 0 }, end: { x: x + 5, y: 1 } });
const paper = { size: "A3", width: 420, height: 297 };

function baseDocument(entities: Item[], extra: Item = {}): Record<string, unknown> {
  return {
    schemaVersion: "1",
    id: "d",
    units: "mm",
    entities,
    layers: [{ id: "layer_0", name: "0", color: "#fff", visible: true, locked: false, order: 0 }],
    activeLayerId: "layer_0",
    dimensionStyles: [],
    activeDimensionStyleId: "std",
    ...extra
  };
}

function generate(): Vector[] {
  const vectors: Vector[] = [];
  const add = (name: string, before: Record<string, unknown>, after: Record<string, unknown>, chunk?: number): void => {
    const delta = diffDocumentDelta(before as unknown as CadDocument, after as unknown as CadDocument, { excludeFields: ["activeLayerId", "activeDimensionStyleId", "displayUnit"] });
    vectors.push({ name, before, delta, after });

    if (chunk !== undefined) {
      splitDocumentDelta(delta, chunk).forEach((part, index) => {
        let current = before as unknown as CadDocument;
        splitDocumentDelta(delta, chunk).slice(0, index).forEach((previous) => {
          current = applyDocumentDelta(current, previous);
        });
        vectors.push({ name: `${name} (pedaço ${index})`, before: current as unknown as Record<string, unknown>, delta: part, after: applyDocumentDelta(current, part) as unknown as Record<string, unknown> });
      });
    }
  };

  const random = seeded(2026);
  const pool = Array.from({ length: 24 }, (_, index) => `e${index}`);

  for (let round = 0; round < 150; round += 1) {
    const shuffled = [...pool].sort(() => random() - 0.5);
    const previous = shuffled.slice(0, Math.floor(random() * 14)).map((id) => entity(id));
    const nextIds = [...pool].sort(() => random() - 0.5).slice(0, Math.floor(random() * 16));
    const next = nextIds.map((id) => previous.find((old) => old.id === id && random() < 0.6) ?? entity(id, Math.floor(random() * 9)));
    add(`aleatório ${round}`, baseDocument(previous), baseDocument(next));
  }

  const big = Array.from({ length: 30 }, (_, index) => entity(`g${index}`));
  add("corridas no meio e no fim em pedaços", baseDocument(big), baseDocument([...big.slice(0, 10), ...Array.from({ length: 12 }, (_, i) => entity(`m${i}`)), ...big.slice(10), ...Array.from({ length: 12 }, (_, i) => entity(`t${i}`))]), 700);

  const layout = (id: string, entities: Item[], name = id): Item => ({ id, name, paper, entities });
  const withLayouts = (layouts: Item[]): Record<string, unknown> => baseDocument([entity("m1")], { layouts });
  add("layout: entidades alteradas", withLayouts([layout("L1", [entity("p1"), entity("p2")])]), withLayouts([layout("L1", [entity("p1"), entity("p2", 9), entity("p3")])]));
  add("layout: renomeado", withLayouts([layout("L1", [entity("p1")])]), withLayouts([layout("L1", [entity("p1")], "Novo")]));
  add("layout: adicionado, reordenado e removido", withLayouts([layout("L1", [entity("p1")]), layout("L2", [entity("q1")])]), withLayouts([layout("L2", [entity("q1")]), layout("L3", [entity("r1")])]));

  const block = (name: string, entities: Item[]): Item => ({ name, basePoint: { x: 0, y: 0 }, entities });
  add("blocos (chave name)", baseDocument([], { blocks: [block("A", [entity("a1")]), block("B", [entity("b1")])] }), baseDocument([], { blocks: [block("B", [entity("b1")]), block("C", [entity("c1")])] }));

  const geo = { datum: "SIRGAS2000", zone: 23, hemisphere: "S", originEasting: 1, originNorthing: 2 };
  add("campos simples", baseDocument([entity("a")]), baseDocument([entity("a")], { georeference: geo, attributeDisplay: "off" }));
  add("campos removidos", baseDocument([entity("a")], { georeference: geo }), baseDocument([entity("a")]));
  add("camadas", baseDocument([]), { ...baseDocument([]), layers: [{ id: "layer_0", name: "0", color: "#fff", visible: true, locked: false, order: 0 }, { id: "L2", name: "Elétrica", color: "#0f0", visible: true, locked: false, order: 1 }] });

  const alignment = (id: string, name = id): Item => ({ id, name, startStation: 0, stationInterval: 20 });
  const withAlignments = (alignments: Item[]): Record<string, unknown> => baseDocument([entity("a")], { alignments });
  add("alinhamentos: altera, remove e insere", withAlignments([alignment("al1"), alignment("al2")]), withAlignments([alignment("al1", "Eixo A"), alignment("al3")]));
  add("alinhamentos: primeiro do desenho", baseDocument([entity("a")]), withAlignments([alignment("al1")]));

  const platform = (id: string, name = id): Item => ({ id, name, outline: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 3 }], maxReach: 100 });
  const withPlatforms = (platforms: Item[]): Record<string, unknown> => baseDocument([entity("a")], { platforms });
  add("plataformas: altera, remove e insere", withPlatforms([platform("pl1"), platform("pl2")]), withPlatforms([platform("pl1", "Pátio"), platform("pl3")]));
  add("plataformas: primeira do desenho", baseDocument([entity("a")]), withPlatforms([platform("pl1")]));

  const traverse = (id: string, name = id): Item => ({ id, name, kind: "closed", stations: [{ name: "P1", azimuth: 0, distance: 10 }, { name: "P2", azimuth: 90, distance: 10 }, { name: "P3" }] });
  const withTraverses = (traverses: Item[]): Record<string, unknown> => baseDocument([entity("a")], { traverses });
  add("poligonais: altera, remove e insere", withTraverses([traverse("tr1"), traverse("tr2")]), withTraverses([traverse("tr1", "Lote 12"), traverse("tr3")]));
  add("poligonais: primeira do desenho", baseDocument([entity("a")]), withTraverses([traverse("tr1")]));

  const imageFile = (id: string, extra: Item = {}): Item => ({ id, name: `${id}.png`, ...extra });
  const withImages = (images: Item[]): Record<string, unknown> => baseDocument([entity("a")], { images });
  add("imagens: fornece o arquivo, remove e insere", withImages([imageFile("im1"), imageFile("im2")]), withImages([imageFile("im1", { hash: "f".repeat(64), format: "png", bytes: 10 }), imageFile("im3")]));
  add("imagens: primeira do desenho", baseDocument([entity("a")]), withImages([imageFile("im1")]));

  const xrefDefinition = (id: string, extra: Item = {}): Item => ({ id, name: id.toUpperCase(), source: { kind: "cloud", drawingId: "d1", name: "Estrutura" }, ...extra });
  const withXrefs = (xrefs: Item[]): Record<string, unknown> => baseDocument([entity("a")], { xrefs });
  add("referências externas: altera, remove e insere", withXrefs([xrefDefinition("x1"), xrefDefinition("x2")]), withXrefs([xrefDefinition("x1", { overlay: true, layerOverrides: { layer_a: { visible: false } } }), xrefDefinition("x3", { source: { kind: "file", fileName: "a.dxf" } })]));
  add("referências externas: primeira do desenho", baseDocument([entity("a")]), withXrefs([xrefDefinition("x1")]));

  return vectors;
}

describe("vetores do delta de documento", () => {
  it("reproduzem o documento de destino e batem com o arquivo compartilhado com o servidor", () => {
    const vectors = JSON.parse(JSON.stringify(generate())) as Vector[];

    for (const vector of vectors) {
      expect(applyDocumentDelta(vector.before as unknown as CadDocument, vector.delta as never), vector.name).toEqual(vector.after);
    }

    if (process.env.UPDATE_VECTORS === "1" || !existsSync(FILE)) {
      writeFileSync(FILE, `${JSON.stringify(vectors)}\n`);
    }

    expect(JSON.parse(readFileSync(FILE, "utf8"))).toEqual(vectors);
  });
});
