import { createEmptyDocument, type BlockReferenceEntity, type CadDocument, type CadEntity, type CadLayer } from "@cad-web/cad-core";
import { serializeCadDocumentToDxf, serializeCadDocumentToDxfModern } from "@cad-web/cad-io";
import { describe, expect, it } from "vitest";
import { convertDwgInputs, detectDiscipline,
  extractLibraryBlocks,
  formatMigrationReport,
  migrateDxfFiles,
  normalizeMigrationPath,
  parseBlockLibrary,
  prettifyName,
  resolveDependencies,
  sanitizeBlockName,
  serializeBlockLibrary,
  symbol,
  validateBlockLibrary,
  type BlockLibrary } from "./index";

const layer = (id: string, name: string, color: string, extra: Partial<CadLayer> = {}): CadLayer => ({ id, name, color, visible: true, locked: false, order: 1, ...extra });

// DXF de uma prancha de símbolos: cada símbolo é um bloco do desenho.
function sheet(blocks: ReadonlyArray<ReturnType<ReturnType<typeof symbol>["build"]>>, extra: Partial<CadDocument> = {}): string {
  const base = createEmptyDocument("sheet");
  const document: CadDocument = {
    ...base,
    blocks,
    entities: blocks.map((block, index) => ({ id: `r${index}`, layerId: "layer_0", type: "block", blockName: block.name, position: { x: index * 100, y: 0 } }) as BlockReferenceEntity),
    ...extra
  };
  return serializeCadDocumentToDxf(document);
}

// DXF de um símbolo só, desenhado no espaço modelo.
function single(entities: ReadonlyArray<CadEntity>, extra: Partial<CadDocument> = {}): string {
  return serializeCadDocumentToDxf({ ...createEmptyDocument("single"), entities, ...extra });
}

const line = (id: string, layerId = "layer_0", x2 = 10): CadEntity => ({ id, layerId, type: "line", start: { x: 0, y: 0 }, end: { x: x2, y: -10 } }) as CadEntity;

describe("nomes e disciplinas", () => {
  it("normaliza caminhos e nomes", () => {
    expect(normalizeMigrationPath(".\\Eletrica\\\\Tomadas/a.dxf")).toBe("Eletrica/Tomadas/a.dxf");
    expect(prettifyName("tomada_2P__10A")).toBe("tomada 2P 10A");
    expect(sanitizeBlockName('a<b>:"c"/d?')).toBe("a_b___c__d_");
    expect(sanitizeBlockName("   ")).toBe("Bloco");
  });

  it("deduz a disciplina pelas pastas, as de cima valendo mais, e cai em geral", () => {
    expect(detectDiscipline("Elétrica/Tomadas/x.dxf")).toBe("eletrica");
    expect(detectDiscipline("Instalações Hidráulicas/Registros")).toBe("hidraulica");
    expect(detectDiscipline("Parafusos e fixadores/m8.dxf")).toBe("mecanica");
    expect(detectDiscipline("Arquitetura/Portas/p1.dxf")).toBe("civil");
    expect(detectDiscipline("Misc/x.dxf")).toBe("geral");
    expect(detectDiscipline("Elétrica/Bombas/x.dxf")).toBe("eletrica");
  });
});

describe("extração de um DXF", () => {
  it("lê uma prancha de blocos e leva as definições aninhadas", () => {
    const inner = symbol("INNER").circle(0, 0, 2).build();
    const outer = symbol("OUTER").line(0, 0, 10, 0).reference("INNER", 5, 5).build();
    const result = extractLibraryBlocks(sheet([inner, outer]), "prancha.dxf");

    expect(result.mode).toBe("blocks");
    expect(result.blocks.map((entry) => entry.extracted.definition.name).sort()).toEqual(["INNER", "OUTER"]);
    const outerEntry = result.blocks.find((entry) => entry.extracted.definition.name === "OUTER")!;
    expect(outerEntry.extracted.dependencies.map((definition) => definition.name)).toEqual(["INNER"]);
  });

  it("trata um arquivo sem blocos como um símbolo só, com o nome do arquivo", () => {
    const result = extractLibraryBlocks(single([line("a"), line("b", "layer_0", 20)]), "Tomada_2P-10A.dxf");

    expect(result.mode).toBe("file");
    expect(result.blocks).toHaveLength(1);
    expect(result.blocks[0]!.extracted.definition.name).toBe("Tomada 2P-10A");
    expect(result.blocks[0]!.extracted.definition.entities).toHaveLength(2);
  });

  it("o modo file trata a prancha inteira como um símbolo; o modo blocks ignora o que está solto", () => {
    const part = symbol("P").line(0, 0, 5, 5).build();
    const dxf = sheet([part]);

    expect(extractLibraryBlocks(dxf, "x.dxf", { mode: "file" }).blocks[0]!.extracted.definition.name).toBe("x");
    expect(extractLibraryBlocks(dxf, "x.dxf", { mode: "blocks" }).blocks).toHaveLength(1);
  });

  it("avisa quando o arquivo tem blocos e também objetos soltos", () => {
    const part = symbol("P").line(0, 0, 5, 5).build();
    const dxf = sheet([part], { entities: [line("solto"), { id: "r", layerId: "layer_0", type: "block", blockName: "P", position: { x: 0, y: 0 } } as BlockReferenceEntity] });
    const result = extractLibraryBlocks(dxf, "x.dxf");

    expect(result.warnings.some((warning) => warning.includes("soltos no espaço modelo"))).toBe(true);
  });

  it("troca a camada pela herança e grava a cor que a camada dava", () => {
    const red = layer("layer_red", "VERMELHO", "#ff0000");
    const white = layer("layer_white", "BRANCO", "#ffffff");
    const entities = [line("a", "layer_red"), line("b", "layer_white"), { ...line("c", "layer_red"), color: "#00ff00" } as CadEntity];
    const [block] = extractLibraryBlocks(single(entities, { layers: [...createEmptyDocument("x").layers, red, white] }), "s.dxf").blocks;
    const colors = block!.extracted.definition.entities.map((entity) => ({ layer: entity.layerId, color: entity.color }));

    expect(colors.every((entry) => entry.layer === "layer_0")).toBe(true);
    expect(colors.map((entry) => entry.color?.toLowerCase())).toEqual(["#ff0000", undefined, "#00ff00"]);
  });

  it("grava o tipo e a espessura de linha que a camada dava (a biblioteca não leva camadas)", () => {
    const eixo = layer("layer_eixo", "EIXO", "#00ffff", { lineType: "center", lineThickness: 2 });
    const entities = [line("a", "layer_eixo"), { ...line("b", "layer_eixo"), lineType: "solid", lineThickness: 1 } as CadEntity];
    // O R12 não tem espessura de linha: o teste usa o DXF moderno.
    const dxf = serializeCadDocumentToDxfModern({ ...createEmptyDocument("single"), entities, layers: [...createEmptyDocument("x").layers, eixo] }, { version: "R2018" });
    const [block] = extractLibraryBlocks(dxf, "s.dxf").blocks;
    const styles = block!.extracted.definition.entities.map((entity) => [entity.lineType, entity.lineThickness]);

    expect(styles).toEqual([["center", 2], ["solid", 1]]);
  });

  it("não migra o que está em camada oculta", () => {
    const hidden = layer("layer_h", "OCULTA", "#ff0000", { visible: false });
    const result = extractLibraryBlocks(single([line("a"), line("b", "layer_h")], { layers: [...createEmptyDocument("x").layers, hidden] }), "s.dxf");

    expect(result.blocks[0]!.extracted.definition.entities).toHaveLength(1);
    expect(result.warnings.join(" ")).toContain("camada oculta");
  });

  it("cotas dentro de um bloco viram linhas e texto, na camada herdada", () => {
    const dim = { id: "d", layerId: "layer_0", type: "dimension", dimensionType: "linear", definition: { firstPoint: { x: 0, y: 0 }, secondPoint: { x: 100, y: 0 }, dimensionLinePoint: { x: 50, y: -20 }, orientation: "auto" } } as unknown as CadEntity;
    const part = { name: "COTADO", basePoint: { x: 0, y: 0 }, entities: [line("l"), dim] };
    const result = extractLibraryBlocks(sheet([part]), "c.dxf");
    const types = result.blocks[0]!.extracted.definition.entities.map((entity) => entity.type);

    expect(types).not.toContain("dimension");
    expect(types.length).toBeGreaterThan(1);
  });

  it("ids saem estáveis e iguais para o mesmo símbolo vindo de arquivos diferentes", () => {
    const a = extractLibraryBlocks(single([line("a"), line("b", "layer_0", 20)]), "s.dxf").blocks[0]!.extracted.definition;
    const b = extractLibraryBlocks(single([line("zzz"), line("yyy", "layer_0", 20)]), "s.dxf").blocks[0]!.extracted.definition;

    expect(a).toEqual(b);
    expect(a.entities.map((entity) => entity.id)).toEqual(["s:1", "s:2"]);
  });

  it("aplica a unidade assumida só a arquivo sem unidade, em geometria e ponto base", () => {
    const dxf = single([line("a", "layer_0", 2)]).replace(/\$INSUNITS\s*\r?\n\s*70\s*\r?\n\s*\d+/, "");
    const meters = extractLibraryBlocks(dxf, "s.dxf", { assumeUnit: "m" });
    const [entity] = meters.blocks[0]!.extracted.definition.entities as [{ end: { x: number } }];

    expect(entity.end.x).toBeCloseTo(2000, 6);
    expect(meters.warnings.some((warning) => warning.includes("assumido em m"))).toBe(true);
    // Arquivo com unidade declarada não é reescalado.
    const declared = extractLibraryBlocks(single([line("a", "layer_0", 2)], { units: "mm" }), "s.dxf", { assumeUnit: "m" });
    expect((declared.blocks[0]!.extracted.definition.entities[0] as { end: { x: number } }).end.x).toBeCloseTo(2, 6);
  });

  it("impõe a unidade pedida mesmo quando o arquivo declara outra", () => {
    const dxf = single([line("a", "layer_0", 2)], { units: "mm" });
    const forced = extractLibraryBlocks(dxf, "s.dxf", { forceUnit: "m", assumeUnit: "cm" });
    const [entity] = forced.blocks[0]!.extracted.definition.entities as [{ end: { x: number } }];

    expect(entity.end.x).toBeCloseTo(2000, 6);
    expect(forced.warnings).toContain("O arquivo declara milímetros; unidade escolhida: metros.");
  });

  it("lê o ponto de inserção ($INSBASE) como ponto base de um símbolo de arquivo", () => {
    const dxf = single([line("a")]).replace("$INSUNITS", "$INSBASE\n 10\n5.0\n 20\n3.0\n 30\n0.0\n  9\n$INSUNITS");
    const base = extractLibraryBlocks(dxf, "s.dxf").blocks[0]!.extracted.definition.basePoint;

    expect(base.x).toBeCloseTo(5, 6);
    expect(base.y).toBeCloseTo(-3, 6);
  });

  it("os formatos clássico e moderno do DXF dão o mesmo resultado", () => {
    const part = symbol("P").line(0, 0, 5, 5).circle(2, 2, 1).build();
    const document: CadDocument = { ...createEmptyDocument("m"), blocks: [part], entities: [{ id: "r", layerId: "layer_0", type: "block", blockName: "P", position: { x: 0, y: 0 } } as BlockReferenceEntity] };
    const classic = extractLibraryBlocks(serializeCadDocumentToDxf(document), "x.dxf").blocks[0]!.extracted.definition;
    const modern = extractLibraryBlocks(serializeCadDocumentToDxfModern(document, { version: "R2018" }), "x.dxf").blocks[0]!.extracted.definition;

    expect(modern.entities.map((entity) => entity.type)).toEqual(classic.entities.map((entity) => entity.type));
  });
});

describe("migração em lote", () => {
  const eletrica = (name: string, content = single([line("a")])) => ({ path: `Elétrica/Tomadas/${name}.dxf`, content });

  it("uma biblioteca por pasta de primeiro nível, categoria pelas subpastas e disciplina deduzida", () => {
    const result = migrateDxfFiles([
      eletrica("tomada_2p"),
      { path: "Elétrica/Iluminação/lampada.dxf", content: single([line("a", "layer_0", 7)]) },
      { path: "Hidráulica/registro.dxf", content: single([line("a", "layer_0", 9)]) },
      { path: "solto.dxf", content: single([line("a", "layer_0", 11)]) }
    ]);

    expect(result.libraries.map((library) => [library.name, library.discipline, library.blocks.length])).toEqual([
      ["Biblioteca migrada", "geral", 1],
      ["Elétrica", "eletrica", 2],
      ["Hidráulica", "hidraulica", 1]
    ].sort((a, b) => result.libraries.findIndex((l) => l.name === a[0]) - result.libraries.findIndex((l) => l.name === b[0])));
    expect(result.libraries.every((library) => library.id.startsWith("migrada."))).toBe(true);
    const electric = result.libraries.find((library) => library.name === "Elétrica")!;
    expect(electric.blocks.map((block) => block.category).sort()).toEqual(["Iluminação", "Tomadas"]);
    expect(electric.blocks.find((block) => block.title === "tomada 2p")!.tags).toEqual(expect.arrayContaining(["tomadas", "tomada"]));
    expect(electric.blocks[0]!.description).toContain("Migrado de Elétrica/");
  });

  it("agrupamento single junta tudo numa biblioteca com o nome e a disciplina pedidos", () => {
    const result = migrateDxfFiles([eletrica("a"), { path: "Hidráulica/b.dxf", content: single([line("a", "layer_0", 4)]) }], { grouping: "single", libraryName: "Acervo", discipline: "mecanica" });

    expect(result.libraries).toHaveLength(1);
    expect(result.libraries[0]).toMatchObject({ name: "Acervo", discipline: "mecanica" });
    expect(result.libraries[0]!.blocks).toHaveLength(2);
  });

  it("prancha com vários símbolos usa o nome do arquivo como categoria", () => {
    const a = symbol("A").line(0, 0, 1, 1).build();
    const b = symbol("B").line(0, 0, 2, 2).build();
    const result = migrateDxfFiles([{ path: "Elétrica/Símbolos/prancha_norma.dxf", content: sheet([a, b]) }]);

    expect(result.libraries[0]!.blocks.map((block) => block.category)).toEqual(["Símbolos · prancha norma", "Símbolos · prancha norma"]);
  });

  it("descarta o mesmo símbolo repetido em outro arquivo e renomeia nome igual com conteúdo diferente", () => {
    const same = symbol("TOMADA").line(0, 0, 5, 5).build();
    const other = symbol("TOMADA").line(0, 0, 9, 9).build();
    const result = migrateDxfFiles([
      { path: "Elétrica/a.dxf", content: sheet([same]) },
      { path: "Elétrica/b.dxf", content: sheet([same]) },
      { path: "Elétrica/c.dxf", content: sheet([other]) }
    ]);

    const names = result.libraries[0]!.blocks.map((block) => block.definition.name).sort();
    expect(names).toEqual(["TOMADA", "TOMADA_2"]);
    expect(result.report.totals).toMatchObject({ duplicates: 1, renamed: 1, blocks: 2 });
  });

  it("DWG vira pendência de conversão, outros arquivos são ignorados e o erro de um não derruba o lote", () => {
    const result = migrateDxfFiles([
      { path: "Elétrica/a.dwg", content: new Uint8Array([65, 67, 49, 48, 51, 50]) },
      { path: "Elétrica/leiame.txt", content: "oi" },
      { path: "Elétrica/quebrado.dxf", content: "isto não é um dxf" },
      { path: "Elétrica/vazio.dxf", content: single([]) },
      eletrica("ok")
    ]);
    const byPath = new Map(result.report.files.map((file) => [file.path, file]));

    expect(byPath.get("Elétrica/a.dwg")!.status).toBe("needs-conversion");
    expect(byPath.get("Elétrica/leiame.txt")!.status).toBe("ignored");
    expect(byPath.get("Elétrica/quebrado.dxf")!.status).toBe("failed");
    expect(byPath.get("Elétrica/vazio.dxf")!.status).toBe("empty");
    expect(byPath.get("Elétrica/Tomadas/ok.dxf")!.status).toBe("migrated");
    expect(result.report.totals).toMatchObject({ files: 5, migrated: 1, failed: 1, empty: 1, needsConversion: 1, ignored: 1, blocks: 1 });
    expect(formatMigrationReport(result.report)).toContain("[converter] Elétrica/a.dwg");
  });

  it("as bibliotecas geradas são válidas, sobrevivem ao JSON e resolvem os blocos aninhados", () => {
    const inner = symbol("INNER").circle(0, 0, 2).build();
    const outer = symbol("OUTER").line(0, 0, 10, 0).reference("INNER", 5, 5).build();
    const result = migrateDxfFiles([{ path: "Mecânica/prancha.dxf", content: sheet([inner, outer]) }]);
    const library = parseBlockLibrary(serializeBlockLibrary(result.libraries[0]!));

    expect(validateBlockLibrary(library)).toBeTruthy();
    expect(library.discipline).toBe("mecanica");
    const outerBlock = library.blocks.find((block) => block.definition.name === "OUTER")!;
    expect(resolveDependencies(outerBlock).map((definition) => definition.name)).toEqual(["INNER"]);
  });

  it("atributos do bloco são preservados e marcados com a tag atributos", () => {
    const withAttribute = symbol("QUADRO").rect(0, 0, 10, 10).attribute("CIRCUITO", "Circuito", "1", 1, 1, 2).build();
    const result = migrateDxfFiles([{ path: "Elétrica/q.dxf", content: sheet([withAttribute]) }]);
    const block = result.libraries[0]!.blocks[0]!;

    expect(block.tags).toContain("atributos");
    expect(block.definition.entities.some((entity) => entity.type === "text" && entity.attribute?.tag === "CIRCUITO")).toBe(true);
  });

  it("o resultado é determinístico e independe da ordem de entrada", () => {
    const files = [eletrica("b"), eletrica("a", single([line("a", "layer_0", 3)]))];
    const first = migrateDxfFiles(files);
    const second = migrateDxfFiles([...files].reverse());

    expect(JSON.stringify(first.libraries)).toBe(JSON.stringify(second.libraries));
  });

  it("divide em partes uma biblioteca acima do limite de blocos", () => {
    // Usa blocos mínimos para manter o teste rápido: 5001 símbolos numa só pasta.
    const blocks = Array.from({ length: 5001 }, (_, index) => symbol(`B${index}`).line(0, 0, index + 1, 1).build());
    const result = migrateDxfFiles([{ path: "Civil/muitos.dxf", content: sheet(blocks) }]);

    expect(result.libraries.map((library) => library.blocks.length)).toEqual([5000, 1]);
    expect(result.libraries.map((library) => library.name)).toEqual(["Civil (parte 1)", "Civil (parte 2)"]);
    expect(new Set(result.libraries.map((library: BlockLibrary) => library.id)).size).toBe(2);
  }, 120_000);
});

describe("DWG na migração", () => {
  const dwg = new Uint8Array([65, 67, 49, 48, 51, 50]);

  it("o DWG é convertido pelo leitor injetado e mantém o nome no relatório", async () => {
    const inputs = await convertDwgInputs([{ path: "Elétrica/tomada.dwg", content: dwg }], async () => new TextEncoder().encode(single(symbol("T").line(0, 0, 5, 0).build().entities)));
    const result = migrateDxfFiles(inputs);

    expect(result.report.files[0]).toMatchObject({ path: "Elétrica/tomada.dwg", status: "migrated" });
  });

  it("com um DXF de mesmo nome ao lado, o DWG não é convertido; uma falha vira erro do arquivo", async () => {
    let calls = 0;
    const inputs = await convertDwgInputs(
      [{ path: "a/x.dwg", content: dwg }, { path: "a/x.dxf", content: single([]) }, { path: "a/y.dwg", content: dwg }],
      async () => {
        calls += 1;
        throw new Error("arquivo danificado");
      }
    );
    const result = migrateDxfFiles(inputs);

    expect(calls).toBe(1);
    expect(inputs.map((input) => input.path)).toEqual(["a/x.dxf", "a/y.dwg"]);
    expect(result.report.files.find((file) => file.path === "a/y.dwg")).toMatchObject({ status: "failed", message: "arquivo danificado" });
  });
});
