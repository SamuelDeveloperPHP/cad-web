import { describe, expect, it } from "vitest";
import {
  alignmentCurveTable,
  alignmentPathFromEntities,
  analyzeAlignment,
  createAlignment,
  createEmptyDocument,
  editAlignmentCurve,
  planAlignmentDrawing,
  SaveAlignmentCommand,
  suggestSuperelevation,
  type CadAlignment,
  type CadDocument,
  type CadEntity
} from "@cad-web/cad-core";
import { checkLiveDelta, parseCadDocument, parseSvgDocument, serializeCadDocument, serializeCadDocumentToSvg, serializeCurveTableToCsv, serializeSuperelevationToCsv } from "./index";

// Terreno plano e um eixo com um PI: duas retas com 60° de deflexão, com curva espiral–circular–espiral e superelevação.
function project(): { document: CadDocument; alignment: CadAlignment } {
  const base = createEmptyDocument("doc");
  const points: CadEntity[] = [];

  for (let i = 0; i <= 20; i++) {
    for (let j = 0; j <= 15; j++) {
      points.push({ id: `p${i}_${j}`, type: "point", layerId: base.activeLayerId, position: { x: i * 20000, y: j * 20000 }, elevation: 100 });
    }
  }

  const out = { x: 200000 + 150000 * Math.cos(Math.PI / 3), y: 100000 + 150000 * Math.sin(Math.PI / 3) };
  const axis: CadEntity = { id: "axis", type: "polyline", layerId: base.activeLayerId, closed: false, points: [{ x: 20000, y: 100000 }, { x: 200000, y: 100000 }, out] };
  const document: CadDocument = { ...base, entities: [...points, axis] };
  const path = alignmentPathFromEntities(document, ["axis"]);
  if ("error" in path) throw new Error(path.error);

  const plain: CadAlignment = {
    ...createAlignment("al1", "Eixo A", path.segments, path.sourceEntityIds),
    grade: [{ station: 0, elevation: 100, curveLength: 0 }, { station: 400, elevation: 100, curveLength: 0 }],
    template: { leftWidth: 5, rightWidth: 5, crossSlope: 2, cutSlope: 1, fillSlope: 1, benchHeight: 0, benchWidth: 0 }
  };
  const edited = editAlignmentCurve(document, plain, 0, { radius: 150, lsIn: 60, lsOut: 60 });
  if ("error" in edited) throw new Error(edited.error);

  const tables = suggestSuperelevation(document, edited.alignment, {
    pivot: "right",
    curves: [{ index: 0, superelevation: 6, widening: 0.6 }],
    runoff: 40,
    tangentShare: 0.7,
    wideningSides: "inner"
  });
  const alignment: CadAlignment = { ...edited.alignment, superelevation: tables.superelevation!, widening: tables.widening! };

  return { document: new SaveAlignmentCommand(alignment, planAlignmentDrawing(document, alignment, ["plan", "profile", "sections"])).execute(document), alignment };
}

describe("espirais e superelevação nos arquivos", () => {
  it("ida e volta pelo JSON e pelo SVG preserva espirais, superelevação e superlargura", () => {
    const { document } = project();
    const original = document.alignments![0]!;

    for (const reopened of [parseCadDocument(serializeCadDocument(document)), parseSvgDocument(serializeCadDocumentToSvg(document))]) {
      const alignment = reopened.alignments![0]!;

      expect(alignment.segments).toEqual(original.segments);
      expect(alignment.segments.map((segment) => segment.type)).toEqual(["line", "spiral", "arc", "spiral", "line"]);
      expect(alignment.superelevation).toEqual(original.superelevation);
      expect(alignment.widening).toEqual(original.widening);
    }
  });

  it("recusa espiral e tabelas com dados inválidos", () => {
    const { document } = project();
    const json = JSON.parse(serializeCadDocument(document));
    const mutate = (change: (alignment: Record<string, any>) => void): string => {
      const copy = JSON.parse(JSON.stringify(json));
      change(copy.alignments[0]);
      return JSON.stringify(copy);
    };

    expect(() => parseCadDocument(mutate((a) => (a.segments[1].length = 0)))).toThrow();
    expect(() => parseCadDocument(mutate((a) => (a.segments[1].heading = "x")))).toThrow();
    expect(() => parseCadDocument(mutate((a) => (a.superelevation.pivot = "topo")))).toThrow();
    expect(() => parseCadDocument(mutate((a) => (a.superelevation.points[0].left = null)))).toThrow();
    expect(() => parseCadDocument(mutate((a) => (a.widening[0].right = "1")))).toThrow();
    // Alinhamentos antigos, sem as tabelas, continuam válidos.
    expect(() => parseCadDocument(mutate((a) => (delete a.superelevation, delete a.widening)))).not.toThrow();
  });

  it("o canal ao vivo aceita o alinhamento com espiral e descarta o inválido", () => {
    const { document } = project();
    const alignment = document.alignments![0]!;
    const broken = { ...alignment, segments: [{ type: "spiral", start: { x: 0, y: 0 }, heading: 0, length: -1, startCurvature: 0, endCurvature: 0.01 }] };
    const good = checkLiveDelta({ collections: { alignments: { key: "id", insert: [alignment] } } });
    const bad = checkLiveDelta({ collections: { alignments: { key: "id", insert: [{ ...alignment, id: "al2" }, { ...broken, id: "al3" }] } } });

    expect(good.rejected).toBe(0);
    expect(bad.rejected).toBe(1);
    expect(JSON.stringify(bad.delta)).toContain("al2");
    expect(JSON.stringify(bad.delta)).not.toContain("al3");
  });

  it("exporta a tabela de curvas e a de superelevação em CSV", () => {
    const { document, alignment } = project();
    const curves = serializeCurveTableToCsv(alignment, alignmentCurveTable(document, alignment));
    const lines = curves.replace("\uFEFF", "").trim().split("\r\n");

    expect(lines[0]).toContain("Ls entrada (m)");
    expect(lines[1]).toContain("Espiral–circular–espiral");
    expect(lines[1]!.split(";")[3]).toBe("60,0000");
    expect(lines[1]!.split(";")[4]).toBe("150,000");
    expect(lines[1]!.split(";")[5]).toBe("60,000");

    const analysis = analyzeAlignment(document, alignment);
    const table = serializeSuperelevationToCsv(alignment, analysis).replace("\uFEFF", "").trim().split("\r\n");

    expect(table[0]).toContain("Inclinação esq. (%)");
    expect(table.length).toBe(analysis.platform.length + 1);
    // Na curva circular a pista gira 6 %: esquerda sobe, direita desce.
    expect(table.some((line) => line.includes(";-6,00;6,00;"))).toBe(true);
  });
});
