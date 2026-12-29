import { describe, expect, it } from "vitest";
import { createEmptyDocument, expandBlockReference, type BlockDefinition, type BlockReferenceEntity, type CadDocument, type CadEntity, type CadXrefDefinition } from "@cad-web/cad-core";
import { parseDxfDocumentWithReport, serializeCadDocumentToDxfModern } from "./index";

const group = (code: number, value: string | number): string => `${code}\n${value}`;

type Options = Readonly<{ layers?: string[]; blocks?: string[]; entities?: string[]; objects?: string[] }>;

function dxf(options: Options = {}): string {
  return [
    group(0, "SECTION"), group(2, "HEADER"), group(9, "$ACADVER"), group(1, "AC1021"), group(9, "$INSUNITS"), group(70, 4), group(0, "ENDSEC"),
    group(0, "SECTION"), group(2, "TABLES"), group(0, "TABLE"), group(2, "LAYER"), group(70, 1),
    group(0, "LAYER"), group(2, "0"), group(70, 0), group(62, 7), group(6, "CONTINUOUS"),
    ...(options.layers ?? []),
    group(0, "ENDTAB"), group(0, "ENDSEC"),
    group(0, "SECTION"), group(2, "BLOCKS"), ...(options.blocks ?? []), group(0, "ENDSEC"),
    group(0, "SECTION"), group(2, "ENTITIES"), ...(options.entities ?? []), group(0, "ENDSEC"),
    group(0, "SECTION"), group(2, "OBJECTS"), ...(options.objects ?? []), group(0, "ENDSEC"),
    group(0, "EOF")
  ].join("\n") + "\n";
}

const layer = (name: string, flags: number, color = 7): string => [group(0, "LAYER"), group(2, name), group(70, flags), group(62, color), group(6, "CONTINUOUS")].join("\n");
const xrefBlock = (name: string, path: string, flags = 4): string => [group(0, "BLOCK"), group(8, "0"), group(2, name), group(70, flags), group(10, 0), group(20, 0), group(30, 0), group(3, name), group(1, path), group(0, "ENDBLK"), group(8, "0")].join("\n");
const line = (x1: number, y1: number, x2: number, y2: number): string => [group(0, "LINE"), group(8, "0"), group(10, x1), group(20, y1), group(30, 0), group(11, x2), group(21, y2), group(31, 0)].join("\n");
const plainBlock = (name: string, entities: string[]): string => [group(0, "BLOCK"), group(8, "0"), group(2, name), group(70, 0), group(10, 0), group(20, 0), group(30, 0), group(3, name), ...entities, group(0, "ENDBLK"), group(8, "0")].join("\n");
const insert = (name: string, x: number, y: number, extension?: string): string => [group(0, "INSERT"), group(5, "I1"), ...(extension !== undefined ? [group(102, "{ACAD_XDICTIONARY"), group(360, extension), group(102, "}")] : []), group(8, "0"), group(2, name), group(10, x), group(20, y), group(30, 0)].join("\n");
const dictionary = (handle: string, entries: ReadonlyArray<readonly [string, string]>): string => [group(0, "DICTIONARY"), group(5, handle), group(100, "AcDbDictionary"), ...entries.flatMap(([name, target]) => [group(3, name), group(360, target)])].join("\n");
const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
const spatialFilter = (handle: string, points: ReadonlyArray<readonly [number, number]>, inverse: number[] = identity, forward: number[] = identity): string =>
  [group(0, "SPATIAL_FILTER"), group(5, handle), group(100, "AcDbFilter"), group(100, "AcDbSpatialFilter"), group(70, points.length), ...points.flatMap(([x, y]) => [group(10, x), group(20, y)]), group(210, 0), group(220, 0), group(230, 1), group(11, 0), group(21, 0), group(31, 0), group(71, 1), group(72, 0), group(73, 0), ...[...inverse, ...forward].map((value) => group(40, value))].join("\n");

const clipObjects = (points: ReadonlyArray<readonly [number, number]>, inverse?: number[], forward?: number[]): string[] => [
  dictionary("D1", [["ACAD_FILTER", "D2"]]),
  dictionary("D2", [["SPATIAL", "F1"]]),
  spatialFilter("F1", points, inverse, forward)
];

describe("importação de referências externas (XREF)", () => {
  const document = (): CadDocument => parseDxfDocumentWithReport(dxf({
    layers: [layer("Estrutura|Paredes", 16 | 1, 1), layer("Estrutura|Vigas", 16, 3), layer("Soltas", 0)],
    blocks: [xrefBlock("Estrutura", "C:\\obras\\Estrutura.dxf"), xrefBlock("Hidraulica", "hidr.dxf", 12)],
    entities: [insert("Estrutura", 100, 200), line(0, 0, 10, 0)]
  })).document;

  it("cria uma referência por bloco XREF com o caminho e o nome do arquivo", () => {
    const { xrefs } = document();

    expect(xrefs).toHaveLength(2);
    expect(xrefs![0]).toMatchObject({ name: "Estrutura", source: { kind: "file", fileName: "Estrutura.dxf", path: "C:\\obras\\Estrutura.dxf" } });
    expect(xrefs![0]!.overlay).toBeUndefined();
    expect(xrefs![1]).toMatchObject({ name: "Hidraulica", source: { kind: "file", fileName: "hidr.dxf" }, overlay: true });
  });

  it("mantém a inserção e não cria bloco para a referência", () => {
    const imported = document();

    expect(imported.blocks ?? []).toHaveLength(0);
    expect(imported.entities.filter((entity) => entity.type === "block")).toHaveLength(1);
  });

  it("não traz as camadas dependentes; o que estava desligado vira mudança da camada", () => {
    const imported = document();

    expect(imported.layers.map((item) => item.name)).toEqual(["0", "Soltas"]);
    expect(imported.xrefs![0]!.layerOverrides).toEqual({ layer_paredes: { visible: false } });
  });

  it("o resumo conta as referências e avisa que o arquivo precisa ser fornecido", () => {
    const { report } = parseDxfDocumentWithReport(dxf({ blocks: [xrefBlock("Estrutura", "e.dxf")], entities: [insert("Estrutura", 0, 0)] }));

    expect(report.xrefs).toBe(1);
    expect(report.warnings.some((warning) => warning.includes("referência"))).toBe(true);
  });
});

describe("importação do recorte (XCLIP)", () => {
  const blocks = [plainBlock("Torre", [line(0, 0, 20, 0), line(0, 5, 20, 5), line(0, 10, 20, 10)])];

  it("lê o retângulo de dois pontos e recorta a inserção", () => {
    const { document, report } = parseDxfDocumentWithReport(dxf({ blocks, entities: [insert("Torre", 100, 100, "D1")], objects: clipObjects([[0, 0], [10, 6]]) }));
    const reference = document.entities.find((entity): entity is BlockReferenceEntity => entity.type === "block")!;

    expect(reference.clip).toHaveLength(4);
    expect(report.clippedInserts).toBe(1);
    expect(expandBlockReference(document.blocks, reference)).toHaveLength(2);
  });

  it("lê o polígono e aplica as matrizes (inversa da inserção e do recorte para o desenho)", () => {
    // A inserção está em (100, 100); o recorte foi guardado no desenho (WCS): inversa = translação −(100, 100).
    const inverse = [1, 0, 0, 0, 1, 0, 0, 0, 1, -100, -100, 0];
    const { document } = parseDxfDocumentWithReport(dxf({ blocks, entities: [insert("Torre", 100, 100, "D1")], objects: clipObjects([[100, 100], [110, 100], [110, 106], [100, 106]], inverse) }));
    const reference = document.entities.find((entity): entity is BlockReferenceEntity => entity.type === "block")!;

    expect(expandBlockReference(document.blocks, reference)).toHaveLength(2);
    const xs = reference.clip!.map((point) => point.x);

    expect(Math.min(...xs)).toBeCloseTo(0, 6);
    expect(Math.max(...xs)).toBeCloseTo(10, 6);
  });

  it("recorte que esvaziaria o bloco é lido de outro jeito ou descartado, com aviso", () => {
    // Matrizes que mandam o recorte para muito longe do bloco; sem elas (leitura alternativa) o recorte serve.
    const far = [1, 0, 0, 0, 1, 0, 0, 0, 1, 5000, 5000, 0];
    const { document, report } = parseDxfDocumentWithReport(dxf({ blocks, entities: [insert("Torre", 100, 100, "D1")], objects: clipObjects([[0, 0], [10, 6]], far) }));
    const reference = document.entities.find((entity): entity is BlockReferenceEntity => entity.type === "block")!;

    expect(expandBlockReference(document.blocks, reference).length).toBeGreaterThan(0);
    expect(report.clippedInserts).toBe(1);

    // Longe nas duas leituras: sem recorte e com aviso.
    const lost = parseDxfDocumentWithReport(dxf({ blocks, entities: [insert("Torre", 100, 100, "D1")], objects: clipObjects([[900, 900], [910, 906]], far) }));
    const lostReference = lost.document.entities.find((entity): entity is BlockReferenceEntity => entity.type === "block")!;

    expect(lostReference.clip).toBeUndefined();
    expect(lost.report.warnings.some((warning) => warning.includes("recorte"))).toBe(true);
  });

  it("inserção sem filtro ou com dicionário quebrado segue sem recorte", () => {
    const { document } = parseDxfDocumentWithReport(dxf({ blocks, entities: [insert("Torre", 0, 0, "D9")], objects: clipObjects([[0, 0], [10, 6]]) }));

    expect((document.entities[0] as BlockReferenceEntity).clip).toBeUndefined();
  });
});

function clippedDocument(): CadDocument {
  const definition: BlockDefinition = {
    name: "Torre",
    basePoint: { x: 0, y: 0 },
    entities: [0, 5, 10].map((y, index): CadEntity => ({ id: `l${index}`, type: "line", layerId: "layer_0", start: { x: 0, y: y }, end: { x: 20, y: y } }))
  };
  const reference: BlockReferenceEntity = { id: "r1", type: "block", layerId: "layer_0", blockName: "Torre", position: { x: 100, y: 200 }, rotation: 0.3, scaleX: 2, scaleY: 2, clip: [{ x: -1, y: -1 }, { x: 10, y: -1 }, { x: 10, y: 6 }, { x: -1, y: 6 }] };
  const xref: CadXrefDefinition = { id: "x1", name: "Estrutura", source: { kind: "file", fileName: "estrutura.dxf", path: "C:\\obras\\estrutura.dxf" } };
  const xrefReference: BlockReferenceEntity = { id: "r2", type: "block", layerId: "layer_0", blockName: "Estrutura", position: { x: 5, y: 6 } };

  return { ...createEmptyDocument("doc"), units: "mm", blocks: [definition], xrefs: [xref], entities: [reference, xrefReference] };
}

describe("exportação de referências e recortes", () => {
  it("grava o bloco XREF (flag 4 e o caminho) e a inserção que o usa", () => {
    const text = serializeCadDocumentToDxfModern(clippedDocument());

    expect(text).toMatch(/\n2\r?\nEstrutura\r?\n70\r?\n4\r?\n/);
    expect(text).toContain("C:\\obras\\estrutura.dxf");
  });

  it("a referência de sobreposição leva a flag 12", () => {
    const document = clippedDocument();
    const text = serializeCadDocumentToDxfModern({ ...document, xrefs: [{ ...document.xrefs![0]!, overlay: true }] });

    expect(text).toMatch(/\n2\r?\nEstrutura\r?\n70\r?\n12\r?\n/);
  });

  it("grava o recorte como SPATIAL_FILTER ligado à inserção pelo dicionário de extensão", () => {
    const text = serializeCadDocumentToDxfModern(clippedDocument());

    expect(text).toContain("SPATIAL_FILTER");
    expect(text).toContain("ACAD_FILTER");
    expect(text).toContain("{ACAD_XDICTIONARY");
    // O retângulo vai com dois cantos.
    expect(text).toMatch(/AcDbSpatialFilter\r?\n70\r?\n2\r?\n/);
  });

  it("sem recorte (ou desligado) não grava filtro nem classe", () => {
    const document = clippedDocument();
    const off = serializeCadDocumentToDxfModern({ ...document, entities: document.entities.map((entity) => (entity.type === "block" && entity.id === "r1" ? { ...entity, clipOff: true } : entity)) });

    expect(off).not.toContain("SPATIAL_FILTER");
    expect(off).not.toContain("AcDbSpatialFilter");
  });

  it("ida e volta: o DXF exportado volta com as referências e o recorte que mostra o mesmo desenho", () => {
    const original = clippedDocument();
    const { document: imported, report } = parseDxfDocumentWithReport(serializeCadDocumentToDxfModern(original));

    expect(imported.xrefs).toHaveLength(1);
    expect(imported.xrefs![0]).toMatchObject({ name: "Estrutura", source: { kind: "file", fileName: "estrutura.dxf" } });
    expect(report.clippedInserts).toBe(1);

    const before = expandBlockReference(original.blocks, original.entities[0] as BlockReferenceEntity);
    const after = expandBlockReference(imported.blocks, imported.entities.find((entity): entity is BlockReferenceEntity => entity.type === "block" && entity.blockName === "Torre")!);

    expect(after).toHaveLength(before.length);
    expect(before.length).toBe(2);

    for (const [index, entity] of before.entries()) {
      const other = after[index]!;

      if (entity.type === "line" && other.type === "line") {
        expect(other.start.x).toBeCloseTo(entity.start.x, 4);
        expect(other.start.y).toBeCloseTo(entity.start.y, 4);
        expect(other.end.x).toBeCloseTo(entity.end.x, 4);
        expect(other.end.y).toBeCloseTo(entity.end.y, 4);
      }
    }
  });
});
