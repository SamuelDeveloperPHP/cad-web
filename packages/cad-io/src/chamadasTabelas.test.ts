import {
  addMultiLeaderLine,
  createEmptyDocument,
  createGridTable,
  createMultiLeader,
  mergeGridTableCells,
  setGridTableCell,
  type CadDocument,
  type CadEntity,
  type GridTableEntity,
  type MultiLeaderEntity
} from "@cad-web/cad-core";
import { unzlibSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  checkLiveDelta,
  createPlotPdf,
  parseCadDocument,
  parseGridTableCsv,
  parseSvgDocument,
  serializeCadDocument,
  serializeCadDocumentToSvg,
  serializeGridTableToCsv
} from "./index";

const table = (): GridTableEntity => {
  let entity = createGridTable({ id: "tab", layerId: "layer_0", position: { x: 100, y: 200 }, rows: 4, columns: 3, textHeight: 25, titleRow: true, headerRow: true, color: "#336699" });
  entity = setGridTableCell(entity, 0, 0, { text: "QUADRO DE ÁREAS" });
  entity = setGridTableCell(entity, 1, 0, { text: "Ambiente", bold: true });
  entity = setGridTableCell(entity, 2, 1, { text: "12,50", align: "middleRight", fill: "#ffffcc", color: "#cc0000", textHeight: 30 });
  entity = setGridTableCell(entity, 3, 2, { text: "Linha 1\nLinha \"2\"" });

  return mergeGridTableCells(entity, { row1: 3, col1: 0, row2: 3, col2: 1 })!;
};
const leader = (): MultiLeaderEntity =>
  addMultiLeaderLine(createMultiLeader({ id: "ml", layerId: "layer_0", lines: [[{ x: 100, y: 100 }]], joint: { x: 400, y: 0 }, text: "Pilar P1\nVer detalhe", textHeight: 50 }), { x: 120, y: 300 });
const blockLeader = (): MultiLeaderEntity => ({
  ...leader(),
  id: "mlb",
  leaderType: "spline",
  content: { kind: "block", name: "TAG", position: { x: 450, y: -20 }, scale: 2, attributes: { NUM: "7" } }
});
const document = (): CadDocument => ({
  ...createEmptyDocument("ct"),
  blocks: [{ name: "TAG", basePoint: { x: 0, y: 0 }, entities: [{ id: "c", type: "circle", layerId: "layer_0", center: { x: 0, y: 0 }, radius: 10 }] }],
  entities: [table(), leader(), blockLeader()]
});

describe("chamadas múltiplas e tabelas no JSON", () => {
  it("fazem ida e volta exata", () => {
    const source = document();

    expect(parseCadDocument(serializeCadDocument(source)).entities).toEqual(source.entities);
  });

  it("recusam entidades inválidas", () => {
    const broken: ReadonlyArray<unknown> = [
      { ...table(), columnWidths: [10, -5, 10] },
      { ...table(), rowHeights: [10] },
      { ...table(), cells: [[{ text: 5 }]] },
      { ...table(), merges: [{ row: 0, col: 0, rowSpan: 0, colSpan: 1 }] },
      { ...table(), marginX: -1 },
      { ...table(), data: { textHeight: 0, align: "topLeft", bold: false } },
      { ...table(), data: { textHeight: 10, align: "centro", bold: false } },
      { ...leader(), roots: [] },
      { ...leader(), roots: [{ joint: { x: 0, y: 0 }, lines: [] }] },
      { ...leader(), leaderType: "curva" },
      { ...leader(), leftAttachment: 12 },
      { ...leader(), arrowSize: -1 },
      { ...leader(), content: { kind: "text", text: 1, position: { x: 0, y: 0 }, height: 5, align: "left" } },
      { ...leader(), content: { kind: "block", name: "", position: { x: 0, y: 0 }, scale: 1 } }
    ];

    for (const entity of broken) {
      const text = JSON.stringify({ ...JSON.parse(serializeCadDocument(createEmptyDocument("x"))), entities: [entity] });

      expect(() => parseCadDocument(text)).toThrow();
    }
  });
});

describe("chamadas múltiplas e tabelas no canal ao vivo", () => {
  it("aceitam entidades válidas e descartam as inválidas", () => {
    const good = [table(), leader()] as unknown as CadEntity[];
    const bad = [{ ...table(), id: "ruim", columnWidths: [] }, { ...leader(), id: "ruim2", roots: [] }] as unknown as CadEntity[];
    const checked = checkLiveDelta({ collections: { entities: { key: "id" as const, insert: [...good, ...bad], update: [] } } });

    expect(checked.rejected).toBe(2);
    expect(checked.delta.collections?.entities?.insert?.map((item) => item.id)).toEqual(["tab", "ml"]);
  });
});

describe("chamadas múltiplas e tabelas no SVG", () => {
  it("saem com os textos, as cores e fazem ida e volta como objeto", () => {
    const source = document();
    const svg = serializeCadDocumentToSvg(source);

    expect(svg).toContain("QUADRO DE ÁREAS");
    expect(svg).toContain("Pilar P1");
    expect(svg).toContain("#cc0000");
    expect(svg).toContain("#ffffcc");
    expect(parseSvgDocument(svg).entities.filter((entity) => entity.type === "annotation")).toEqual(source.entities);
  });
});

describe("chamadas múltiplas e tabelas no PDF", () => {
  it("imprimem os textos, inclusive o bloco do conteúdo", async () => {
    const result = (await createPlotPdf(document(), { area: { kind: "extents" }, creationDate: new Date(0) }))!;
    const text = new TextDecoder("latin1").decode(result.bytes);
    const stream = /<< \/Length (\d+) \/Filter \/FlateDecode >>\nstream\n/.exec(text)!;
    const begin = stream.index + stream[0].length;
    const content = new TextDecoder("latin1").decode(unzlibSync(result.bytes.slice(begin, begin + Number(stream[1]))));

    for (const written of ["Pilar P1", "Ver detalhe", "Ambiente", "12,50"]) {
      expect(content).toContain(`<${Array.from(written, (letter) => letter.charCodeAt(0).toString(16).padStart(2, "0")).join("")}>`);
    }
  });
});

describe("tabela em CSV", () => {
  it("sai com ponto e vírgula, aspas e as linhas da tabela", () => {
    const csv = serializeGridTableToCsv(table());
    const lines = csv.slice(1).split("\r\n");

    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(lines[0]).toBe("QUADRO DE ÁREAS;;");
    expect(lines[1]).toBe("Ambiente;;");
    expect(lines[2]).toBe(";12,50;");
    expect(lines[3]).toBe(';;"Linha 1\nLinha ""2"""'.replace("\n", "\n"));
  });

  it("volta pelo leitor, inclusive com linhas dentro da célula e fórmulas protegidas", () => {
    const withFormula = setGridTableCell(table(), 2, 0, { text: "=SOMA(A1)" });
    const csv = serializeGridTableToCsv(withFormula);

    expect(csv).toContain("'=SOMA(A1)");
    expect(parseGridTableCsv(csv).map((row) => row.map((item) => item))).toEqual(withFormula.cells.map((row) => row.map((item) => item.text)));
  });

  it("lê planilha colada (tabulação) e completa as linhas curtas", () => {
    expect(parseGridTableCsv("a\tb\tc\n1\t2\n\n")).toEqual([["a", "b", "c"], ["1", "2", ""]]);
    expect(parseGridTableCsv("a,b\r\n\"x,y\",z")).toEqual([["a", "b"], ["x,y", "z"]]);
    expect(parseGridTableCsv("")).toEqual([]);
  });

  it("detecta o separador em todas as linhas: um título sem separador no começo não esconde o das demais", () => {
    expect(parseGridTableCsv("QUADRO\nTipo;Largura\nJ1;1,20")).toEqual([["QUADRO", ""], ["Tipo", "Largura"], ["J1", "1,20"]]);
    // Vírgula só separa quando todas as linhas têm o mesmo número delas; texto corrido com vírgulas fica numa célula.
    expect(parseGridTableCsv("Obra X, lote 3\nRevisão A")).toEqual([["Obra X, lote 3"], ["Revisão A"]]);
    expect(parseGridTableCsv("a,b\nc,d")).toEqual([["a", "b"], ["c", "d"]]);
  });
});
