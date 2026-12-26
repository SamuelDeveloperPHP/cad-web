import { createEmptyDocument, expandBlockReference, type BlockDefinition, type BlockReferenceEntity, type CadDocument, type CadEntity, type TextEntity } from "@cad-web/cad-core";
import { textLayout } from "@cad-web/cad-geometry";
import { describe, expect, it } from "vitest";
import { CadIoValidationError, parseCadDocument, parseDxfDocument, parseSvgDocument, serializeBlockAttributesToCsv, serializeCadDocument, serializeCadDocumentToDxf, serializeCadDocumentToSvg } from "./index";

const VALVE: BlockDefinition = {
  name: "valve",
  basePoint: { x: 0, y: 0 },
  entities: [
    { id: "body", layerId: "layer_0", type: "rectangle", x: -5, y: -3, width: 10, height: 6 },
    { id: "stem", layerId: "layer_0", type: "line", start: { x: 0, y: -3 }, end: { x: 0, y: -9 } }
  ]
};

function documentWithBlock(): CadDocument {
  return {
    ...createEmptyDocument("doc_blocks_io"),
    blocks: [VALVE],
    entities: [
      { id: "ref_1", layerId: "layer_0", type: "block", blockName: "valve", position: { x: 50, y: 20 }, rotation: Math.PI / 2, scaleX: 2, scaleY: 2, color: "#ff0000" },
      { id: "line_1", layerId: "layer_0", type: "line", start: { x: 0, y: 0 }, end: { x: 10, y: 0 } }
    ]
  };
}

describe("blocks in JSON", () => {
  it("round-trips definitions and references and omits the field when there are no blocks", () => {
    const document = documentWithBlock();

    expect(parseCadDocument(serializeCadDocument(document))).toEqual(document);
    expect(serializeCadDocument(createEmptyDocument("doc_without_blocks"))).not.toContain('"blocks"');
    expect(parseCadDocument(serializeCadDocument(createEmptyDocument("doc_without_blocks"))).blocks).toBeUndefined();
  });

  it("rejects duplicated names, invalid block entities and zero scale", () => {
    const document = documentWithBlock();

    expect(() => serializeCadDocument({ ...document, blocks: [VALVE, VALVE] })).toThrow(CadIoValidationError);
    expect(() => serializeCadDocument({ ...document, blocks: [{ ...VALVE, entities: [{ id: "x", layerId: "layer_0", type: "hatch" } as any] }] })).toThrow("$.blocks[0].entities[0].type");
    expect(() => serializeCadDocument({ ...document, entities: [{ ...document.entities[0]!, scaleX: 0 } as any] })).toThrow("Block scale must not be zero");
  });
});

describe("blocks in SVG", () => {
  it("exports a group with the expanded geometry and round-trips the reference exactly", () => {
    const document = documentWithBlock();
    const svg = serializeCadDocumentToSvg(document);

    expect(svg).toContain('data-block-name="valve"');
    // 2 entidades do bloco expandidas + a linha solta.
    expect((svg.match(/<(rect|polygon|path|polyline|line)\b/g) ?? []).length).toBeGreaterThanOrEqual(3);

    const imported = parseSvgDocument(svg);
    expect(imported.blocks).toEqual([VALVE]);
    expect(imported.entities.find((entity) => entity.id === "ref_1")).toEqual(document.entities[0]);
    // O desenho do grupo não é importado de novo como entidades soltas.
    expect(imported.entities).toHaveLength(2);
  });

  it("exports plain geometry without CAD data when embedCadData is false", () => {
    const svg = serializeCadDocumentToSvg(documentWithBlock(), { embedCadData: false });

    expect(svg).not.toContain("data-cad-entity");
    expect(svg).toContain('data-block-name="valve"');
  });
});

describe("block attributes in JSON and SVG", () => {
  const TAG: CadDocument["entities"][number] = {
    id: "att_tag",
    layerId: "layer_0",
    type: "text",
    position: { x: 0, y: 8 },
    content: "TAG",
    height: 4,
    attribute: { tag: "TAG", prompt: "Identificação", defaultValue: "", verify: true, multiline: true }
  };

  function documentWithAttributes(): CadDocument {
    return {
      ...createEmptyDocument("doc_attributes"),
      blocks: [{ ...VALVE, entities: [...VALVE.entities, TAG] }],
      attributeDisplay: "on",
      entities: [
        {
          id: "ref_1",
          layerId: "layer_0",
          type: "block",
          blockName: "valve",
          position: { x: 50, y: 20 },
          attributes: { TAG: { value: "V-101\nreserva", position: { x: 1, y: 9 }, height: 6, rotation: 0.5, color: "#00ff00", layerId: "layer_0", invisible: true } }
        },
        { ...TAG, id: "loose", position: { x: 100, y: 100 } }
      ]
    };
  }

  it("round-trips definitions, values, overrides and the display mode", () => {
    const document = documentWithAttributes();

    expect(parseCadDocument(serializeCadDocument(document))).toEqual(document);
    expect(parseSvgDocument(serializeCadDocumentToSvg(document))).toEqual(document);
    expect(serializeCadDocumentToSvg(document)).toContain("V-101");
  });

  it("rejects malformed attributes", () => {
    const base = JSON.parse(serializeCadDocument(documentWithAttributes())) as { entities: Array<Record<string, unknown>>; attributeDisplay: string };
    const broken = (change: (copy: typeof base) => void) => {
      const copy = structuredClone(base);
      change(copy);
      return () => parseCadDocument(JSON.stringify(copy));
    };

    expect(broken((copy) => { copy.entities[1]!.attribute = { tag: "A B", defaultValue: "" }; })).toThrow(CadIoValidationError);
    expect(broken((copy) => { copy.entities[1]!.attribute = { tag: "A" }; })).toThrow(CadIoValidationError);
    expect(broken((copy) => { copy.entities[0]!.attributes = { TAG: { value: 3 } }; })).toThrow(CadIoValidationError);
    expect(broken((copy) => { copy.entities[0]!.attributes = { TAG: { height: -1 } }; })).toThrow(CadIoValidationError);
    expect(broken((copy) => { copy.attributeDisplay = "sometimes"; })).toThrow(CadIoValidationError);
  });
});

describe("blocks and attributes in DXF", () => {
  const attdef = (id: string, tag: string, y: number, extra: Partial<NonNullable<TextEntity["attribute"]>> = {}): TextEntity => ({
    id,
    layerId: "layer_0",
    type: "text",
    position: { x: 2, y },
    content: tag,
    height: 4,
    attribute: { tag, defaultValue: `${tag}?`, ...extra }
  });
  const PUMP: BlockDefinition = {
    name: "PUMP",
    basePoint: { x: 1, y: 2 },
    entities: [
      { id: "body", layerId: "layer_0", type: "line", start: { x: 1, y: 2 }, end: { x: 11, y: 2 } },
      attdef("a1", "TAG", 8, { prompt: "Identificação" }),
      attdef("a2", "MODEL", 14, { invisible: true, verify: true, preset: true }),
      attdef("a3", "MAKER", 20, { constant: true, defaultValue: "ACME" })
    ]
  };

  const ref = (id: string, extra: Partial<BlockReferenceEntity> = {}): BlockReferenceEntity => ({
    id,
    layerId: "layer_0",
    type: "block",
    blockName: "PUMP",
    position: { x: 100, y: 60 },
    attributes: { TAG: { value: "B-101 Ø" }, MODEL: { value: "X2" } },
    ...extra
  });

  function source(): CadDocument {
    return {
      ...createEmptyDocument("doc_dxf_attributes"),
      blocks: [PUMP],
      entities: [
        ref("plain"),
        ref("turned", { position: { x: 200, y: 60 }, rotation: 0.6, scaleX: 2, scaleY: 2 }),
        ref("mirroredX", { position: { x: 300, y: 60 }, scaleX: -1 }),
        ref("mirroredY", { position: { x: 400, y: 60 }, scaleY: -1 }),
        ref("adjusted", { position: { x: 500, y: 60 }, rotation: 0.3, attributes: { TAG: { value: "B-9", position: { x: 6, y: -3 }, height: 7, rotation: 0.4, horizontalAlign: "center", color: "#ff0000", invisible: false }, MODEL: { value: "", invisible: false } } }),
        ref("mirroredAdjusted", { position: { x: 600, y: 60 }, scaleX: -1, rotation: 0.2, attributes: { TAG: { value: "B-10", position: { x: 6, y: -3 }, rotation: 0.4 }, MODEL: { value: "M" } } })
      ]
    };
  }

  // O que se vê de cada inserção: os textos com conteúdo, origem da linha de base, altura e ângulo.
  const seen = (document: CadDocument) => document.entities.map((entity: CadEntity) => expandBlockReference(document.blocks, entity as BlockReferenceEntity, { ...document, attributeDisplay: "on" })
    .filter((child): child is TextEntity => child.type === "text")
    .map((text) => {
      const origin = textLayout(text).lines[0]!.origin;
      return { content: text.content, values: [origin.x, origin.y, text.height, text.rotation ?? 0] };
    }));

  it("writes native blocks with ATTDEF, ATTRIB and SEQEND", () => {
    const dxf = serializeCadDocumentToDxf({ ...source(), attributeDisplay: "on" });

    expect(dxf.match(/^INSERT$/gm)).toHaveLength(6);
    expect(dxf.match(/^ATTDEF$/gm)).toHaveLength(3);
    expect(dxf.match(/^ATTRIB$/gm)).toHaveLength(12);
    expect(dxf.match(/^SEQEND$/gm)).toHaveLength(6);
    expect(dxf).toContain("$ATTMODE\n70\n2\n");
    expect(dxf).toContain("0\nBLOCK\n8\n0\n2\nPUMP\n70\n2\n");
    expect(dxf).toContain("B-101 %%c");
  });

  it("comes back with the same definitions, values and placement", () => {
    const document = source();
    const reimported = parseDxfDocument(serializeCadDocumentToDxf(document));
    const block = reimported.blocks!.find((candidate) => candidate.name === "PUMP")!;

    expect(block.entities.filter((entity) => entity.type === "text").map((entity) => (entity as TextEntity).attribute)).toEqual([
      { tag: "TAG", defaultValue: "TAG?", prompt: "Identificação" },
      { tag: "MODEL", defaultValue: "MODEL?", invisible: true, verify: true, preset: true },
      { tag: "MAKER", defaultValue: "ACME", constant: true }
    ]);
    expect((reimported.entities[0] as BlockReferenceEntity).attributes).toEqual({ TAG: { value: "B-101 Ø" }, MODEL: { value: "X2" } });

    const before = seen(document);
    const after = seen(reimported);
    expect(after.map((texts) => texts.map((text) => text.content))).toEqual(before.map((texts) => texts.map((text) => text.content)));
    before.forEach((texts, index) => texts.forEach((text, textIndex) => {
      text.values.forEach((value, valueIndex) => expect(after[index]![textIndex]!.values[valueIndex], `${document.entities[index]!.id} ${text.content} ${valueIndex}`).toBeCloseTo(value, 4));
    }));
  });

  it("keeps multiline values on one line, nested inserts and the display mode", () => {
    const skid: BlockDefinition = { name: "SKID", basePoint: { x: 0, y: 0 }, entities: [ref("inner", { position: { x: 0, y: 0 }, attributes: { TAG: { value: "um\ndois" }, MODEL: { value: "n" } } })] };
    const document: CadDocument = {
      ...createEmptyDocument("doc_nested"),
      attributeDisplay: "off",
      blocks: [PUMP, skid],
      entities: [{ id: "s", layerId: "layer_0", type: "block", blockName: "SKID", position: { x: 5, y: 5 } }, { ...attdef("loose", "LOOSE", 40), position: { x: 0, y: 40 } }]
    };
    const reimported = parseDxfDocument(serializeCadDocumentToDxf(document));
    const inner = reimported.blocks!.find((candidate) => candidate.name === "SKID")!.entities[0] as BlockReferenceEntity;

    expect(reimported.attributeDisplay).toBe("off");
    expect(inner.attributes).toEqual({ TAG: { value: "um dois" }, MODEL: { value: "n" } });
    expect((reimported.entities[1] as TextEntity).attribute).toMatchObject({ tag: "LOOSE", defaultValue: "LOOSE?" });
  });

  it("renames repeated tags and keeps unknown ATTRIB visible as text", () => {
    const dxf = serializeCadDocumentToDxf({
      ...createEmptyDocument("doc_duplicates"),
      blocks: [{ ...PUMP, entities: [attdef("a1", "TAG", 8), attdef("a2", "TAG2", 14)] }],
      entities: [ref("r", { attributes: { TAG: { value: "um" }, TAG2: { value: "dois" } } })]
    }).replace(/\n2\nTAG2\n/g, "\n2\nTAG\n");
    const reimported = parseDxfDocument(dxf);

    expect((reimported.entities[0] as BlockReferenceEntity).attributes).toEqual({ TAG: { value: "um" }, TAG_2: { value: "dois" } });

    const orphan = parseDxfDocument(dxf.replace("ATTRIB\n8\n", "ATTRIB\n8\n").replace("\n1\num\n2\nTAG\n", "\n1\num\n2\nOUTRO\n"));
    expect(orphan.entities.map((entity) => entity.type)).toEqual(["block", "text"]);
    expect((orphan.entities[1] as TextEntity).content).toBe("um");
  });
});

describe("block attribute list in CSV", () => {
  it("lists one row per insert with Y up, escaping separators and formulas", () => {
    const document: CadDocument = {
      ...createEmptyDocument("doc_csv"),
      blocks: [{
        name: "bomba",
        basePoint: { x: 0, y: 0 },
        entities: [{ id: "a", layerId: "layer_0", type: "text", position: { x: 0, y: 0 }, content: "TAG", height: 2, attribute: { tag: "TAG", defaultValue: "B-00" } }]
      }],
      entities: [
        { id: "r1", layerId: "layer_0", type: "block", blockName: "bomba", position: { x: 10.5, y: -20 }, attributes: { TAG: { value: "=1+1" } } },
        { id: "r2", layerId: "layer_0", type: "block", blockName: "bomba", position: { x: 0, y: 0 }, attributes: { TAG: { value: 'a;"b"' } } },
        { id: "r3", layerId: "layer_0", type: "block", blockName: "bomba", position: { x: 1, y: 3 }, attributes: { TAG: { value: "-5,2" } } }
      ]
    };
    const lines = serializeBlockAttributesToCsv(document).split("\r\n");

    expect(lines[0]).toBe("\uFEFFBloco;Camada;X;Y;TAG");
    expect(lines.slice(1, 4)).toEqual(["bomba;Layer 0;10,5;20;'=1+1", 'bomba;Layer 0;0;0;"a;""b"""', "bomba;Layer 0;1;-3;-5,2"]);
  });
});
