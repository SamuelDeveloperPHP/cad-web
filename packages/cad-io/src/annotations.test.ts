import { createEmptyDocument, type AnnotationEntity, type CadDocument } from "@cad-web/cad-core";
import { unzlibSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  createPlotPdf,
  parseCadDocument,
  parseDxfDocument,
  parseSvgDocument,
  serializeCadDocument,
  serializeCadDocumentToDxf,
  serializeCadDocumentToDxfModern,
  serializeCadDocumentToSvg,
  serializeCoordinateTableToCsv
} from "./index";

const level: AnnotationEntity = {
  id: "n1", type: "annotation", kind: "level", layerId: "layer_0", color: "#ff0000",
  position: { x: 0, y: 0 }, textPoint: { x: 40, y: -40 }, textHeight: 10, symbol: "section",
  value: { source: "manual", elevation: 12.5 }, decimals: 2, label: "PISO"
};
const slope: AnnotationEntity = {
  id: "d1", type: "annotation", kind: "slope", layerId: "layer_0",
  start: { x: 100, y: 0 }, end: { x: 300, y: 0 }, textHeight: 10, metersPerUnit: 0.001,
  value: { source: "manual", rise: -0.02 }, format: "percent", decimals: 2, prefix: "i = ", arrow: "downhill"
};
const table: AnnotationEntity = {
  id: "t1", type: "annotation", kind: "table", layerId: "layer_0",
  position: { x: 0, y: 100 }, textHeight: 10, title: "TABELA DE COORDENADAS",
  columns: ["point", "easting", "northing", "distance", "azimuth"],
  rows: [
    { label: "V1", easting: 500000, northing: 7400000 },
    { label: "V2", easting: 500100, northing: 7400000 },
    { label: "=V3", easting: 500100, northing: 7400050 }
  ],
  georeferenced: true, decimals: 3, closed: true,
  source: { type: "vertices", entityId: "poly", labelPrefix: "V", terrainElevation: false, labels: [{ id: "rotulo", at: { x: 0, y: 0 } }] }
};

const document: CadDocument = { ...createEmptyDocument("annotations"), entities: [level, slope, table] };

describe("anotações no JSON", () => {
  it("faz ida e volta exata", () => {
    expect(parseCadDocument(serializeCadDocument(document)).entities).toEqual(document.entities);
  });

  it("guarda as camadas do terreno das anotações e da tabela, e recusa as inválidas", () => {
    const layered: ReadonlyArray<AnnotationEntity> = [
      { ...level, id: "n2", value: { source: "terrain", elevation: 100, layerIds: ["antes"] } },
      { ...slope, id: "d2", value: { source: "terrain", startElevation: 1, endElevation: 2, layerIds: ["antes", "depois"] } },
      { ...table, id: "t2", source: { type: "vertices", entityId: "poly", labelPrefix: "V", terrainElevation: true, terrainLayerIds: ["antes"] } },
      { ...table, id: "t3", source: { type: "points", layerIds: ["antes"] } }
    ];

    expect(parseCadDocument(serializeCadDocument({ ...document, entities: layered })).entities).toEqual(layered);

    const broken: ReadonlyArray<unknown> = [
      { ...level, value: { source: "terrain", elevation: 1, layerIds: "antes" } },
      { ...slope, value: { source: "terrain", startElevation: 1, endElevation: 2, layerIds: [3] } },
      { ...table, source: { type: "vertices", entityId: "p", labelPrefix: "V", terrainElevation: true, terrainLayerIds: [1] } },
      { ...table, source: { type: "points", layerIds: "antes" } }
    ];

    for (const entity of broken) {
      expect(() => serializeCadDocument({ ...document, entities: [entity as AnnotationEntity] })).toThrow();
    }
  });

  it("recusa anotações incompletas", () => {
    const broken: ReadonlyArray<unknown> = [
      { ...level, kind: "outra" },
      { ...level, textHeight: 0 },
      { ...level, value: { source: "reference", reference: { y: 0, elevation: 1 } } },
      { ...slope, value: { source: "view", verticalExaggeration: 0 } },
      { ...slope, format: undefined },
      { ...table, columns: ["peso"] },
      { ...table, rows: [{ label: "1", easting: Number.NaN, northing: 0 }] },
      { ...table, rowsPerBlock: 1.5 },
      { ...table, source: { ...table.source, labels: [{ at: { x: 0, y: 0 } }] } },
      { ...table, decimals: 30 }
    ];

    for (const entity of broken) {
      expect(() => serializeCadDocument({ ...document, entities: [entity as AnnotationEntity] })).toThrow();
    }
  });
});

describe("anotações no SVG", () => {
  it("desenha os textos e faz ida e volta exata", () => {
    const svg = serializeCadDocumentToSvg(document);

    for (const text of ["+12,50", "PISO", "i = 2,00%", "TABELA DE COORDENADAS", "500100,000"]) {
      expect(svg).toContain(text);
    }

    expect(parseSvgDocument(svg).entities).toEqual(document.entities);
  });

  it("outros programas recebem o desenho sem o JSON", () => {
    const svg = serializeCadDocumentToSvg(document, { embedCadData: false });

    expect(svg).toContain('data-annotation-kind="level"');
    expect(parseSvgDocument(svg).entities.length).toBeGreaterThan(3);
  });
});

describe("anotações no DXF", () => {
  it.each([
    ["R12", serializeCadDocumentToDxf],
    ["R2000", (source: CadDocument) => serializeCadDocumentToDxfModern(source, { version: "R2000" })],
    ["R2018", (source: CadDocument) => serializeCadDocumentToDxfModern(source, { version: "R2018" })]
  ])("saem como blocos inseridos (%s)", (_version, serialize) => {
    const imported = parseDxfDocument(serialize(document));
    const references = imported.entities.filter((entity) => entity.type === "block");

    expect(references).toHaveLength(3);
    expect((imported.blocks ?? []).map((block) => block.name).sort()).toEqual(["CADWEB_COTA_1", "CADWEB_DECLIVIDADE_1", "CADWEB_TABELA_1"]);

    const contents = (imported.blocks ?? []).flatMap((block) => block.entities.flatMap((entity) => (entity.type === "text" ? [entity.content] : [])));

    expect(contents).toContain("+12,50");
    expect(contents).toContain("i = 2,00%");
    expect(contents).toContain("TABELA DE COORDENADAS");
  });

  it("mantém cheia a seta da declividade no formato moderno", () => {
    expect(serializeCadDocumentToDxfModern({ ...document, entities: [slope] })).toMatch(/\r?\nSOLID\r?\n/);
  });

  it("não sobrescreve um bloco do desenho com o mesmo nome e alcança anotações dentro de blocos", () => {
    const source: CadDocument = {
      ...document,
      blocks: [{ name: "CADWEB_COTA_1", basePoint: { x: 0, y: 0 }, entities: [level] }],
      entities: [{ id: "r", type: "block", layerId: "layer_0", blockName: "CADWEB_COTA_1", position: { x: 0, y: 0 } }, { ...level, id: "n2" }]
    };
    const imported = parseDxfDocument(serializeCadDocumentToDxf(source));

    expect((imported.blocks ?? []).map((block) => block.name).sort()).toEqual(["CADWEB_COTA_1", "CADWEB_COTA_2", "CADWEB_COTA_3"]);
  });
});

describe("anotações no PDF", () => {
  it("imprime os textos derivados", async () => {
    const result = (await createPlotPdf(document, { area: { kind: "extents" }, creationDate: new Date(0) }))!;
    const text = new TextDecoder("latin1").decode(result.bytes);
    const stream = /<< \/Length (\d+) \/Filter \/FlateDecode >>\nstream\n/.exec(text)!;
    const begin = stream.index + stream[0].length;
    const content = new TextDecoder("latin1").decode(unzlibSync(result.bytes.slice(begin, begin + Number(stream[1]))));

    // O PDF escreve os textos em hexadecimal.
    for (const written of ["+12,50", "PISO", "i = 2,00%", "TABELA DE COORDENADAS"]) {
      expect(content).toContain(`<${Array.from(written, (letter) => letter.charCodeAt(0).toString(16).padStart(2, "0")).join("")}>`);
    }
  });
});

describe("tabela de coordenadas em CSV", () => {
  it("sai com vírgula decimal, área, perímetro e sem fórmulas", () => {
    const csv = serializeCoordinateTableToCsv(table);
    const lines = csv.slice(1).trim().split("\r\n");

    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(lines[0]).toBe("Ponto;E (m);N (m);Distância (m);Azimute");
    expect(lines[1]).toBe("V1;500000,000;7400000,000;100,000;90°00'00\"".replace('90°00\'00"', '"90°00\'00"""'));
    expect(lines[3]?.startsWith("'=V3;")).toBe(true);
    expect(lines[4]).toBe("Área (m²);2500,000");
    expect(lines[5]).toBe("Perímetro (m);261,803");
  });
});
