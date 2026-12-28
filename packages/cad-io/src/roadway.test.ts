import { describe, expect, it } from "vitest";
import {
  analyzeAlignment,
  createAlignment,
  createEmptyDocument,
  planAlignmentDrawing,
  SaveAlignmentCommand,
  type CadDocument,
  type CadEntity
} from "@cad-web/cad-core";
import {
  checkLiveDelta,
  parseCadDocument,
  serializeCadDocument,
  serializeCadDocumentToDxf,
  serializeCadDocumentToSvg,
  serializeEarthworkToCsv,
  serializeProfileToCsv,
  serializeSectionAreasToCsv,
  serializeSectionPointsToCsv,
  parseSvgDocument
} from "./index";
import { serializeCadDocumentToDxfModern } from "./dxfExportModern";

function project(): CadDocument {
  const base = createEmptyDocument("doc");
  const points: CadEntity[] = [];

  for (let i = 0; i <= 4; i++) {
    for (let j = 0; j <= 2; j++) {
      points.push({ id: `p${i}_${j}`, type: "point", layerId: base.activeLayerId, position: { x: i * 25000, y: j * 25000 }, elevation: 100 + i });
    }
  }

  const document: CadDocument = { ...base, entities: points };
  const alignment = {
    ...createAlignment("al1", "=Eixo", [{ type: "line" as const, start: { x: 0, y: 25000 }, end: { x: 100000, y: 25000 } }], []),
    grade: [
      { station: 0, elevation: 101, curveLength: 0 },
      { station: 100, elevation: 103, curveLength: 0 }
    ]
  };

  return new SaveAlignmentCommand(alignment, planAlignmentDrawing(document, alignment, ["plan", "profile", "sections"])).execute(document);
}

describe("roadway files", () => {
  it("round-trips the alignment through JSON and SVG", () => {
    const document = project();
    const json = parseCadDocument(serializeCadDocument(document));

    expect(json.alignments).toEqual(document.alignments);
    expect(json.entities).toHaveLength(document.entities.length);
    expect(parseSvgDocument(serializeCadDocumentToSvg(document)).alignments).toEqual(document.alignments);
  });

  it("rejects a broken alignment and discards it from live deltas", () => {
    const document = project();
    const broken = { ...document.alignments![0]!, stationInterval: 0 };

    expect(() => serializeCadDocument({ ...document, alignments: [broken] })).toThrow(/stationInterval/);
    expect(checkLiveDelta({ collections: { alignments: { key: "id", insert: [broken] } } }).rejected).toBe(1);
  });

  it("exports the drawings to DXF", () => {
    const document = project();

    for (const dxf of [serializeCadDocumentToDxf(document), serializeCadDocumentToDxfModern(document)]) {
      expect(dxf).toContain("PERFIL_TERRENO");
      expect(dxf).toContain("SECAO_PROJETO");
      expect(dxf).toContain("PERFIL LONGITUDINAL");
    }
  });

  it("keeps the volume settings and rejects invalid ones", () => {
    const document = project();
    const earthwork = { method: "prismoidal" as const, homogenization: 1.3, swell: 25 };
    const alignment = { ...document.alignments![0]!, earthwork, drawing: { ...document.alignments![0]!.drawing, volumesOrigin: { x: 1, y: 2 } } };

    expect(parseCadDocument(serializeCadDocument({ ...document, alignments: [alignment] })).alignments![0]).toEqual(alignment);
    expect(() => serializeCadDocument({ ...document, alignments: [{ ...alignment, earthwork: { ...earthwork, homogenization: 0 } }] })).toThrow(/earthwork.homogenization/);
  });

  it("writes the earthwork spreadsheet with totals", () => {
    const document = project();
    const alignment = { ...document.alignments![0]!, earthwork: { method: "average" as const, homogenization: 1.25, swell: 0 } };
    const analysis = analyzeAlignment(document, alignment);
    const lines = serializeEarthworkToCsv(alignment, analysis).split("\r\n");
    const { totals } = analysis.earthwork!;

    expect(lines[1]).toMatch(/^'=Eixo;0\+0,00;0,000;/);
    expect(lines).toContain(`Volume de corte (m³);${totals.cut.toFixed(2).replace(".", ",")}`);
    expect(lines).toContain("Fator de homogeneização;1,25");
    expect(serializeEarthworkToCsv(alignment, analyzeAlignment(document, alignment, { sections: false })).split("\r\n")).toHaveLength(2);
  });

  it("writes spreadsheet reports and neutralizes formulas", () => {
    const document = project();
    const alignment = document.alignments![0]!;
    const analysis = analyzeAlignment(document, alignment);
    const profile = serializeProfileToCsv(alignment, analysis);

    expect(profile.split("\r\n")[1]).toBe("'=Eixo;0+0,00;0,000;100,000;101,000;-1,000");
    expect(serializeSectionAreasToCsv(alignment, analysis).split("\r\n").length).toBe(analysis.sections.length + 2);
    expect(serializeSectionPointsToCsv(alignment, analysis)).toContain(";projeto;");
  });
});
