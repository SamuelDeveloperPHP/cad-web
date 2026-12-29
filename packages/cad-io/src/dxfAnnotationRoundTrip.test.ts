import { addMultiLeaderLine, createEmptyDocument, createGridTable, createMultiLeader, mergeGridTableCells, setGridTableCell, type CadDocument, type GridTableEntity, type MultiLeaderEntity } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import { parseDxfDocument, serializeCadDocumentToDxf, serializeCadDocumentToDxfModern } from "./index";

const table = (): GridTableEntity => {
  let entity = createGridTable({ id: "tab", layerId: "layer_0", position: { x: 1000, y: 2000 }, rows: 4, columns: 3, textHeight: 25, titleRow: true, headerRow: true });
  entity = setGridTableCell(entity, 0, 0, { text: "QUADRO DE ÁREAS" });
  entity = setGridTableCell(entity, 1, 0, { text: "Ambiente", bold: true });
  entity = setGridTableCell(entity, 2, 1, { text: "12,50 m²", align: "middleRight", fill: "#ffffcc", color: "#cc0000" });
  entity = setGridTableCell(entity, 3, 2, { text: "Linha 1\nLinha 2" });

  return mergeGridTableCells(entity, { row1: 3, col1: 0, row2: 3, col2: 1 })!;
};
const leader = (): MultiLeaderEntity => addMultiLeaderLine(createMultiLeader({ id: "ml", layerId: "layer_0", lines: [[{ x: 100, y: 100 }]], joint: { x: 400, y: 0 }, text: "Pilar P1\nVer detalhe", textHeight: 50 }), { x: 120, y: 300 });
const base = (): CadDocument => ({ ...createEmptyDocument("rt"), entities: [table(), leader()] });

const strip = (entity: unknown) => {
  const { id: _id, layerId: _layer, ...rest } = entity as Record<string, unknown>;

  return rest;
};

describe("chamada e tabela no DXF: ida e volta como objeto editável", () => {
  for (const [name, serialize] of [["R12", serializeCadDocumentToDxf], ["R2000", (d: CadDocument) => serializeCadDocumentToDxfModern(d, { version: "R2000" })], ["R2018", (d: CadDocument) => serializeCadDocumentToDxfModern(d, { version: "R2018" })]] as const) {
    it(`volta como objeto no ${name}`, () => {
      const document = base();
      const back = parseDxfDocument(serialize(document));
      const annotations = back.entities.filter((entity) => entity.type === "annotation");

      expect(annotations).toHaveLength(2);
      const gridTable = annotations.find((entity) => entity.type === "annotation" && entity.kind === "gridTable")!;
      const multi = annotations.find((entity) => entity.type === "annotation" && entity.kind === "multileader")!;
      const original = document.entities as ReadonlyArray<GridTableEntity | MultiLeaderEntity>;

      expect(JSON.parse(JSON.stringify(strip(gridTable)))).toMatchObject(JSON.parse(JSON.stringify(strip(original[0]))));
      expect(JSON.parse(JSON.stringify(strip(multi)))).toMatchObject(JSON.parse(JSON.stringify(strip(original[1]))));
      // Os blocos gerados saem do desenho.
      expect((back.blocks ?? []).filter((block) => block.name.startsWith("CADWEB_OBJ_"))).toHaveLength(0);
      expect(back.entities.some((entity) => entity.type === "block")).toBe(false);
    });
  }
});
