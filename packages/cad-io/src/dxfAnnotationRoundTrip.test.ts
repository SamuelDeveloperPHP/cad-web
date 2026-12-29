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

  it("a chamada num layout (mm de papel) volta como objeto no layout", () => {
    const paperLeader = createMultiLeader({ id: "pl", layerId: "layer_0", lines: [[{ x: 20, y: 20 }]], joint: { x: 60, y: 10 }, text: "Nota\nde papel", textHeight: 3.5 });
    const document: CadDocument = {
      ...createEmptyDocument("rt"),
      layouts: [{ id: "lay1", name: "Folha 1", paper: { widthMm: 420, heightMm: 297 }, entities: [paperLeader] }]
    };

    for (const options of [{ version: "R2000" as const }, { version: "R2018" as const }]) {
      const back = parseDxfDocument(serializeCadDocumentToDxfModern(document, options));
      const layout = (back.layouts ?? [])[0];

      expect(layout).toBeDefined();
      const restored = layout!.entities.find((entity) => entity.type === "annotation");

      expect(restored).toBeDefined();
      expect(JSON.parse(JSON.stringify(strip(restored)))).toMatchObject(JSON.parse(JSON.stringify(strip(paperLeader))));
    }
  });

  it("a inserção movida, girada e escalada no CAD de destino leva o objeto junto", () => {
    const original = leader();
    const text = serializeCadDocumentToDxfModern({ ...createEmptyDocument("rt"), entities: [original] }, { version: "R2018" });
    const lines = text.split("\n");
    const entitiesAt = lines.findIndex((line, index) => line.trim() === "ENTITIES" && lines[index - 1]?.trim() === "2");
    const insertAt = lines.findIndex((line, index) => index > entitiesAt && line.trim() === "INSERT" && lines[index - 1]?.trim() === "0");
    const set = (code: string, value: string): void => {
      for (let index = insertAt + 1; index < insertAt + 80; index += 2) {
        if (lines[index]?.trim() === code) {
          lines[index + 1] = value;
          return;
        }
      }

      throw new Error(`grupo ${code} não encontrado na inserção`);
    };
    const read = (code: string): number => {
      for (let index = insertAt + 1; index < insertAt + 80; index += 2) {
        if (lines[index]?.trim() === code) return Number(lines[index + 1]);
      }

      throw new Error(`grupo ${code} não encontrado na inserção`);
    };
    const x = read("10");
    set("10", String(x + 1000));
    set("41", "2");
    set("42", "2");
    set("43", "2");
    set("50", "90");
    const moved = parseDxfDocument(lines.join("\n"));
    const result = moved.entities.find((entity) => entity.type === "annotation");

    if (result?.type !== "annotation" || result.kind !== "multileader") throw new Error("esperada chamada");

    const anchor = original.roots[0]!.lines[0]![0]!;
    const joint = original.roots[0]!.joint;
    // A escala 2 dobra as distâncias ao ponto de âncora (ponta da primeira linha) e o tamanho da seta.
    const newAnchor = result.roots[0]!.lines[0]![0]!;
    const newJoint = result.roots[0]!.joint;

    expect(Math.hypot(newJoint.x - newAnchor.x, newJoint.y - newAnchor.y)).toBeCloseTo(2 * Math.hypot(joint.x - anchor.x, joint.y - anchor.y), 3);
    expect(result.arrowSize).toBeCloseTo(original.arrowSize * 2, 3);
    // Giro de 90° anti-horário na tela (Y para baixo): (dx, dy) → (dy, −dx) · 2.
    expect(newJoint.x - newAnchor.x).toBeCloseTo(2 * (joint.y - anchor.y), 3);
    expect(newJoint.y - newAnchor.y).toBeCloseTo(-2 * (joint.x - anchor.x), 3);
  });
});
