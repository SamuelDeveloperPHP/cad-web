import { addSheetToDocument, createEmptyDocument, type CadDocument } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import { parseDxfDocument } from "./dxf";
import { serializeCadDocumentToDxfModern } from "./dxfExportModern";
import { serializeSheetIndexToCsv } from "./sheetIndex";

function twoSheets(): CadDocument {
  let document = createEmptyDocument("d");
  document = addSheetToDocument(document, { id: "b", format: "A3", orientation: "landscape", position: { x: 1000, y: 0 }, numbering: false, fields: { TITULO: "=Corte", DESENHO: "E-02", ESCALA: "1:50" } }).document;
  document = addSheetToDocument(document, { id: "a", format: "A1", orientation: "portrait", position: { x: 0, y: 0 }, fields: { TITULO: "Planta; térreo", REVISAO: "B" }, numbering: { drawingPrefix: "ARQ-" } }).document;
  return document;
}

describe("lista de folhas em CSV", () => {
  it("numera pela ordem de leitura, escapa e usa vírgula decimal", () => {
    const csv = serializeSheetIndexToCsv(twoSheets(), { drawingPrefix: "ARQ-" });
    const lines = csv.replace("\uFEFF", "").trim().split("\r\n");

    expect(lines[0]).toBe("Nº;Folha;Desenho nº;Título;Formato;Orientação;Escala;Revisão;Responsável técnico;CREA/CAU;ART/RRT;X;Y");
    expect(lines[1]).toBe('1;1/2;ARQ-01;"Planta; térreo";A1;Retrato;;B;;;;0;0');
    expect(lines[2]).toContain("2;2/2;ARQ-02;'=Corte;A3;Paisagem;1:50");
    expect(csv.startsWith("\uFEFF")).toBe(true);
  });

  it("desenho sem folhas só tem o cabeçalho", () => {
    expect(serializeSheetIndexToCsv(createEmptyDocument("d")).trim().split("\r\n")).toHaveLength(1);
  });

  it("a folha com marcas de dobra e a numeração sobrevivem ao DXF R2018", () => {
    let document = createEmptyDocument("d");
    document = addSheetToDocument(document, { id: "f", format: "A2", orientation: "landscape", plotScale: 50, fold: { vertical: 185, horizontal: 297, corner: 25 }, fields: { TITULO: "Cortes" } }).document;
    const back = parseDxfDocument(serializeCadDocumentToDxfModern(document, { version: "R2018" }));
    const reference = back.entities.find((entity) => entity.type === "block");

    expect(back.blocks?.map((block) => block.name)).toContain("FOLHA_A2_H_D185X297C25_L2");
    expect(reference?.type === "block" && reference.attributes?.FOLHA?.value).toBe("1/1");
    // A diagonal do canto fica tracejada no DXF.
    expect(back.blocks?.[0]?.entities.some((entity) => entity.type === "line" && entity.lineType === "dashed")).toBe(true);
  });
});
