import { createEmptyDocument, entityBoundingBox, type BlockDefinition, type BlockReferenceEntity, type CadDocument } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import {
  BLOCK_LIBRARY_FORMAT,
  BUILT_IN_LIBRARIES,
  addImportedLibrary,
  saveBlockIntoLibrary,
  blockLibraryFileName,
  BlockLibraryError,
  LIBRARY_DISCIPLINES,
  createBlockLibrary,
  libraryBlockFromDocument,
  libraryCategories,
  libraryEntries,
  parseBlockLibrary,
  planLibraryImport,
  resolveDependencies,
  searchLibrary,
  serializeBlockLibrary,
  symbol,
  validateBlockLibrary,
  withLibraryBlock,
  withoutLibraryBlock,
  type LibraryBlock
} from "./index";

function reference(blockName: string): BlockReferenceEntity {
  return { id: "ref", layerId: "layer_0", type: "block", blockName, position: { x: 0, y: 0 } };
}

function block(id: string, builder = symbol(id.toUpperCase()).line(0, 0, 10, 10), extra: Partial<LibraryBlock> = {}): LibraryBlock {
  return { id, title: id, category: "Teste", tags: [], definition: builder.build(), ...extra };
}

describe("montador de símbolos", () => {
  it("escreve em Y para cima e grava no documento em Y para baixo", () => {
    const definition = symbol("S").line(0, 0, 10, 20).text("A", 5, 5, 3).build();
    const [line, text] = definition.entities as [{ start: { y: number }; end: { y: number } }, { position: { y: number } }];

    expect(line.start.y).toBe(0);
    expect(line.end.y).toBe(-20);
    expect(text.position.y).toBe(-5);
  });

  it("arcos seguem os ângulos visuais anti-horários e elipses altas mantêm o eixo maior em radiusX", () => {
    const definition = symbol("S").arc(0, 0, 10, 0, 90).ellipse(0, 0, 3, 8).build();
    const [arc, ellipse] = definition.entities as [{ type: string; clockwise: boolean; startAngle: number; endAngle: number }, { radiusX: number; radiusY: number; rotation: number }];

    expect(arc.clockwise).toBe(false);
    // 0° → 90° visual vira 0 → −π/2 no mundo (Y para baixo).
    expect(arc.startAngle).toBeCloseTo(0, 9);
    expect(arc.endAngle).toBeCloseTo(-Math.PI / 2, 9);
    expect(ellipse.radiusX).toBe(8);
    expect(ellipse.radiusY).toBe(3);
    expect(Math.abs(ellipse.rotation)).toBeCloseTo(Math.PI / 2, 9);
  });

  it("atributos entram como texto com o identificador", () => {
    const definition = symbol("S").attribute("TAG", "Pergunta", "padrão", 0, 0, 4, { invisible: true }).build();

    expect(definition.entities[0]).toMatchObject({ type: "text", content: "TAG", attribute: { tag: "TAG", prompt: "Pergunta", defaultValue: "padrão", invisible: true } });
  });
});

describe("catálogo embutido", () => {
  const entries = libraryEntries(BUILT_IN_LIBRARIES);

  it("tem uma biblioteca por disciplina técnica e todas passam na validação", () => {
    expect(BUILT_IN_LIBRARIES.map((library) => library.discipline)).toEqual(["eletrica", "hidraulica", "mecanica", "civil"]);
    BUILT_IN_LIBRARIES.forEach((library) => expect(() => validateBlockLibrary(library)).not.toThrow());
    expect(entries.length).toBeGreaterThanOrEqual(100);
  });

  it("nomes de bloco e ids são únicos no catálogo inteiro", () => {
    const names = entries.map((entry) => entry.block.definition.name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
    BUILT_IN_LIBRARIES.forEach((library) => expect(new Set(library.blocks.map((item) => item.id)).size).toBe(library.blocks.length));
  });

  it("cada bloco tem geometria finita, não vazia e de tamanho plausível", () => {
    for (const { block: item } of entries) {
      const dependencies = resolveDependencies(item);
      const blocks = [...dependencies, item.definition];
      const box = entityBoundingBox(reference(item.definition.name), blocks);

      expect(item.definition.entities.length, item.id).toBeGreaterThan(0);
      for (const value of [box.minX, box.minY, box.maxX, box.maxY]) {
        expect(Number.isFinite(value), item.id).toBe(true);
      }
      const size = Math.max(box.maxX - box.minX, box.maxY - box.minY);
      expect(size, item.id).toBeGreaterThan(5);
      expect(size, item.id).toBeLessThan(10_000);
    }
  });

  it("textos de atributo têm identificador único dentro de cada bloco", () => {
    for (const { block: item } of entries) {
      const tags = item.definition.entities.flatMap((entity) => (entity.type === "text" && entity.attribute !== undefined ? [entity.attribute.tag] : []));
      expect(new Set(tags).size, item.id).toBe(tags.length);
    }
  });

  it("os prefixos de nome correspondem à disciplina", () => {
    const prefix = { eletrica: "ELE-", hidraulica: "HID-", mecanica: "MEC-", civil: "CIV-" } as const;

    for (const library of BUILT_IN_LIBRARIES) {
      library.blocks.forEach((item) => expect(item.definition.name.startsWith(prefix[library.discipline as keyof typeof prefix]), item.id).toBe(true));
    }
  });

  it("todas as disciplinas conhecidas têm rótulo", () => {
    expect(LIBRARY_DISCIPLINES.map((discipline) => discipline.id)).toEqual(["eletrica", "hidraulica", "mecanica", "civil", "geral"]);
  });
});

describe("arquivo de biblioteca (JSON)", () => {
  it("ida e volta mantém tudo, inclusive o catálogo embutido", () => {
    for (const library of BUILT_IN_LIBRARIES) {
      expect(parseBlockLibrary(serializeBlockLibrary(library))).toEqual(JSON.parse(JSON.stringify(library)));
    }
  });

  it("recusa arquivo de outro formato, versão futura e JSON inválido", () => {
    expect(() => parseBlockLibrary("{ não é json")).toThrow(BlockLibraryError);
    expect(() => validateBlockLibrary({ format: "outro" })).toThrow(/Not a CAD-WEB block library/);
    const library = createBlockLibrary({ id: "x", name: "X", discipline: "geral" });
    expect(() => validateBlockLibrary({ ...library, formatVersion: 99 })).toThrow(/Unsupported library version/);
    expect(() => validateBlockLibrary({ ...library, discipline: "culinaria" })).toThrow(/Unknown discipline/);
  });

  it("recusa ids e nomes repetidos, entidades inválidas e aninhados ausentes ou cíclicos", () => {
    const base = createBlockLibrary({ id: "x", name: "X", discipline: "geral" });
    const a = block("a");
    const duplicateId = { ...base, blocks: [a, { ...block("a", symbol("OUTRO").line(0, 0, 1, 1)) }] };
    const duplicateName = { ...base, blocks: [a, block("b", symbol("A").line(0, 0, 1, 1))] };
    const brokenEntity = { ...base, blocks: [{ ...a, definition: { ...a.definition, entities: [{ id: "q", layerId: "layer_0", type: "line", start: { x: 0, y: 0 }, end: { x: Number.NaN, y: 1 } }] } }] };
    const missing = { ...base, blocks: [block("m", symbol("M").reference("FALTA", 0, 0))] };
    const cycleA = symbol("CA").reference("CB", 0, 0).line(0, 0, 1, 1).build();
    const cycleB = symbol("CB").reference("CA", 0, 0).line(0, 0, 1, 1).build();
    const cyclic = { ...base, blocks: [block("c", symbol("CA").reference("CB", 0, 0), { dependencies: [cycleA, cycleB].slice(1) })] };

    expect(() => validateBlockLibrary(duplicateId)).toThrow(/Duplicate block id/);
    expect(() => validateBlockLibrary(duplicateName)).toThrow(/Duplicate block name/);
    expect(() => validateBlockLibrary(JSON.parse(JSON.stringify(brokenEntity)))).toThrow(BlockLibraryError);
    expect(() => validateBlockLibrary(missing)).toThrow(/not in dependencies/);
    expect(() => validateBlockLibrary(cyclic)).toThrow(/references itself/);
  });

  it("resolve dependências transitivas das mais profundas para as mais rasas", () => {
    const leaf = symbol("LEAF").line(0, 0, 1, 1).build();
    const middle = symbol("MIDDLE").reference("LEAF", 0, 0).build();
    const top = block("top", symbol("TOP").reference("MIDDLE", 0, 0).reference("LEAF", 5, 5), { dependencies: [middle, leaf] });

    expect(resolveDependencies(top).map((definition) => definition.name)).toEqual(["LEAF", "MIDDLE"]);
  });

  it("monta a entrada de biblioteca a partir de um bloco do desenho, levando os aninhados", () => {
    const leaf: BlockDefinition = symbol("LEAF").line(0, 0, 1, 1).build();
    const top: BlockDefinition = symbol("TOP").reference("LEAF", 0, 0).build();
    const unrelated: BlockDefinition = symbol("OUTRO").line(0, 0, 2, 2).build();
    const document: CadDocument = { ...createEmptyDocument("d"), blocks: [unrelated, top, leaf] };
    const entry = libraryBlockFromDocument(document, "TOP", { category: "Meus blocos", title: "Topo", tags: ["a"] })!;

    expect(entry.id).toBe("top");
    expect(entry.dependencies?.map((definition) => definition.name)).toEqual(["LEAF"]);
    expect(libraryBlockFromDocument(document, "NÃO EXISTE", { category: "x" })).toBeNull();

    const library = withLibraryBlock(createBlockLibrary({ id: "u", name: "U", discipline: "geral" }), entry);
    expect(validateBlockLibrary(library).blocks).toHaveLength(1);
    expect(withLibraryBlock(library, { ...entry, title: "Novo" }).blocks[0]!.title).toBe("Novo");
    expect(withoutLibraryBlock(library, "top").blocks).toHaveLength(0);
  });
});

describe("busca", () => {
  it("ignora acentos e maiúsculas, exige todas as palavras e ordena por relevância", () => {
    const results = searchLibrary(BUILT_IN_LIBRARIES, { query: "valvula gaveta" });

    expect(results[0]!.block.id).toBe("valvula-gaveta");
    expect(searchLibrary(BUILT_IN_LIBRARIES, { query: "VÁLVULA" }).length).toBeGreaterThanOrEqual(4);
    expect(searchLibrary(BUILT_IN_LIBRARIES, { query: "valvula inexistente" })).toHaveLength(0);
    // Por etiqueta (tag) e por descrição.
    expect(searchLibrary(BUILT_IN_LIBRARIES, { query: "three-way" }).map((entry) => entry.block.id)).toContain("interruptor-paralelo");
    expect(searchLibrary(BUILT_IN_LIBRARIES, { query: "cavalete" }).map((entry) => entry.block.id)).toContain("hidrometro");
  });

  it("filtra por disciplina, biblioteca e categoria e lista as categorias", () => {
    const mecanica = searchLibrary(BUILT_IN_LIBRARIES, { discipline: "mecanica" });

    expect(mecanica.every((entry) => entry.library.discipline === "mecanica")).toBe(true);
    expect(searchLibrary(BUILT_IN_LIBRARIES, { discipline: "todas" })).toHaveLength(libraryEntries(BUILT_IN_LIBRARIES).length);
    expect(searchLibrary(BUILT_IN_LIBRARIES, { libraryId: "cad-web.civil", category: "Portas e janelas" }).every((entry) => entry.block.category === "Portas e janelas")).toBe(true);
    expect(libraryCategories(BUILT_IN_LIBRARIES, "civil")).toContain("Portas e janelas");
    expect(libraryCategories(BUILT_IN_LIBRARIES, "civil")).not.toContain("Fixadores");
  });
});

describe("plano de importação", () => {
  const leaf = symbol("LEAF").line(0, 0, 1, 1).build();
  const top = block("top", symbol("TOP").reference("LEAF", 0, 0), { dependencies: [leaf] });

  it("desenho vazio: acrescenta tudo, aninhados primeiro, sem renomear", () => {
    const plan = planLibraryImport(undefined, top);

    expect(plan.add.map((definition) => definition.name)).toEqual(["LEAF", "TOP"]);
    expect(plan).toMatchObject({ blockName: "TOP", renamed: [], reused: [], conflict: false });
  });

  it("definições idênticas já no desenho são reaproveitadas", () => {
    const plan = planLibraryImport([leaf], top);

    expect(plan.add.map((definition) => definition.name)).toEqual(["TOP"]);
    expect(plan.reused).toEqual(["LEAF"]);
    expect(plan.conflict).toBe(false);
  });

  it("conflito: renomeia (NOME_2) e corrige a referência aninhada", () => {
    const other: BlockDefinition = { name: "LEAF", basePoint: { x: 0, y: 0 }, entities: [] };
    const plan = planLibraryImport([other, { name: "TOP", basePoint: { x: 0, y: 0 }, entities: [] }], top);

    expect(plan.conflict).toBe(true);
    expect(plan.renamed).toEqual([{ from: "LEAF", to: "LEAF_2" }, { from: "TOP", to: "TOP_2" }]);
    expect(plan.blockName).toBe("TOP_2");
    const added = plan.add.find((definition) => definition.name === "TOP_2")!;
    expect(added.entities[0]).toMatchObject({ type: "block", blockName: "LEAF_2" });
    // O nome novo também escapa de nomes já usados.
    const crowded = planLibraryImport([other, { ...other, name: "LEAF_2" }], top);
    expect(crowded.renamed[0]).toEqual({ from: "LEAF", to: "LEAF_3" });
  });

  it("estratégia reuse: mantém as definições do desenho e aponta para elas", () => {
    const other: BlockDefinition = { name: "TOP", basePoint: { x: 0, y: 0 }, entities: [] };
    const plan = planLibraryImport([other], top, "reuse");

    expect(plan.blockName).toBe("TOP");
    expect(plan.conflict).toBe(true);
    expect(plan.add.map((definition) => definition.name)).toEqual(["LEAF"]);
    expect(plan.reused).toEqual(["TOP"]);
  });
});

describe("bibliotecas do usuário", () => {
  const imported = withLibraryBlock(createBlockLibrary({ id: "empresa", name: "Empresa", discipline: "eletrica" }), block("a"));

  it("importa uma biblioteca nova sem alterá-la", () => {
    const result = addImportedLibrary([], imported, ["cad-web.civil"]);

    expect(result.libraries).toEqual([imported]);
    expect(result).toMatchObject({ library: imported, replaced: false });
  });

  it("id igual ao de uma embutida vira cópia com id novo, e o mesmo id do usuário substitui ou copia conforme o pedido", () => {
    const clash = addImportedLibrary([], { ...imported, id: "cad-web.civil" }, ["cad-web.civil"], "replace");
    expect(clash.library.id).toBe("cad-web.civil-2");
    expect(clash.library.name).toBe("Empresa (cópia)");
    expect(clash.replaced).toBe(false);

    const updated = { ...imported, version: "2.0.0" };
    const replaced = addImportedLibrary([imported], updated, [], "replace");
    expect(replaced.libraries).toEqual([updated]);
    expect(replaced.replaced).toBe(true);

    const copy = addImportedLibrary([imported], updated, [], "copy");
    expect(copy.libraries.map((library) => library.id)).toEqual(["empresa", "empresa-2"]);
    expect(addImportedLibrary(copy.libraries, updated, [], "copy").library.id).toBe("empresa-3");
  });

  it("gera um nome de arquivo seguro", () => {
    expect(blockLibraryFileName({ ...imported, name: "Símbolos — Hidráulica / 2025" })).toBe("simbolos-hidraulica-2025.cadlib.json");
  });
});

describe("guardar um bloco do desenho na biblioteca", () => {
  const drawing = { ...createEmptyDocument("d"), blocks: [symbol("VALV").line(0, 0, 10, 0).build()] };
  const details = { title: "Válvula de teste", description: "", category: "Válvulas", tags: ["valvula"] };
  const empty = createBlockLibrary({ id: "minha", name: "Minha", discipline: "hidraulica" });

  it("cria a entrada com id derivado do título e evita repetir ids", () => {
    const first = saveBlockIntoLibrary(empty, drawing, "VALV", details);
    expect("error" in first).toBe(false);

    if ("error" in first) return;

    expect(first.block).toMatchObject({ id: "valvula-de-teste", title: "Válvula de teste", category: "Válvulas" });

    // Outro bloco do desenho com o mesmo título ganha um id novo.
    const other = { ...drawing, blocks: [...drawing.blocks!, symbol("OUTRA").line(0, 0, 5, 5).build()] };
    const second = saveBlockIntoLibrary(first.library, other, "OUTRA", details);

    expect("error" in second ? second.error : second.block.id).toBe("valvula-de-teste-2");
  });

  it("guardar o mesmo bloco de novo atualiza a entrada em vez de duplicar", () => {
    const first = saveBlockIntoLibrary(empty, drawing, "VALV", details);

    if ("error" in first) throw new Error(first.error);

    const again = saveBlockIntoLibrary(first.library, drawing, "VALV", { ...details, title: "Novo título" });

    if ("error" in again) throw new Error(again.error);

    expect(again.library.blocks).toHaveLength(1);
    expect(again.library.blocks[0]).toMatchObject({ id: "valvula-de-teste", title: "Novo título" });
  });

  it("recusa um bloco que não existe no desenho", () => {
    expect(saveBlockIntoLibrary(empty, drawing, "NADA", details)).toMatchObject({ error: expect.stringContaining("NADA") });
  });
});
