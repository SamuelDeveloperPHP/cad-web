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
  serializeSurfaceVolumeToCsv,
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

  it("keeps curvature, materials and haul settings and rejects invalid ones", () => {
    const document = project();
    const earthwork = {
      method: "prismoidal" as const,
      homogenization: 1.25,
      swell: 20,
      curvature: true,
      materials: [
        { id: "solo", name: "Solo", reusable: true },
        { id: "rocha", name: "Rocha", reusable: false, swell: 40, homogenization: 1.1, boundary: { kind: "depth" as const, points: [{ station: 0, value: 1.5 }, { station: 100, value: 2 }] } }
      ],
      haul: { freeHaul: 50, wasteDistance: 800, borrowDistance: 1200, maxHaul: 400, levels: [{ from: 0, ordinate: 0 }] }
    };
    const alignment = { ...document.alignments![0]!, earthwork, sections: { ...document.alignments![0]!.sections, maxSwath: 150, terrainExtension: "flat" as const } };

    expect(parseCadDocument(serializeCadDocument({ ...document, alignments: [alignment] })).alignments![0]).toEqual(alignment);

    const broken = (patch: object) => serializeCadDocument({ ...document, alignments: [{ ...alignment, earthwork: { ...earthwork, ...patch } }] });

    expect(() => broken({ curvature: "sim" })).toThrow(/earthwork.curvature/);
    expect(() => broken({ materials: [{ id: "a", name: " ", reusable: true }] })).toThrow(/name/);
    expect(() => broken({ materials: [{ id: "a", name: "A", reusable: true, boundary: { kind: "depth", points: [{ station: 0, value: -1 }] } }] })).toThrow(/value/);
    expect(() => broken({ haul: { ...earthwork.haul, freeHaul: -1 } })).toThrow(/freeHaul/);
    expect(() => serializeCadDocument({ ...document, alignments: [{ ...alignment, sections: { ...alignment.sections, terrainExtension: "x" as never } }] })).toThrow(/terrainExtension/);
  });

  it("keeps the terrain layers of the alignment and rejects invalid ones", () => {
    const document = project();
    const alignment = { ...document.alignments![0]!, surface: { ...document.alignments![0]!.surface, layerIds: ["layer_antes"], breaklineLayerIds: ["layer_breaklines", "outra"] } };

    expect(parseCadDocument(serializeCadDocument({ ...document, alignments: [alignment] })).alignments![0]).toEqual(alignment);
    expect(parseSvgDocument(serializeCadDocumentToSvg({ ...document, alignments: [alignment] })).alignments![0]).toEqual(alignment);
    // Alinhamento antigo, sem camadas, continua válido e igual.
    expect(parseCadDocument(serializeCadDocument(document)).alignments![0]!.surface.layerIds).toBeUndefined();

    expect(() => serializeCadDocument({ ...document, alignments: [{ ...alignment, surface: { layerIds: "antes" as never } }] })).toThrow(/surface.layerIds/);
    expect(() => serializeCadDocument({ ...document, alignments: [{ ...alignment, surface: { breaklineLayerIds: [1] as never } }] })).toThrow(/surface.breaklineLayerIds/);
  });

  it("writes materials, curvature and haul to the earthwork spreadsheet", () => {
    const document = project();
    const earthwork = {
      method: "average" as const,
      homogenization: 1.25,
      swell: 10,
      curvature: true,
      materials: [
        { id: "solo", name: "Solo", reusable: true },
        { id: "rocha", name: "Rocha", reusable: false, swell: 30, boundary: { kind: "depth" as const, points: [{ station: 0, value: 0.5 }] } }
      ],
      haul: { freeHaul: 30, wasteDistance: 500, borrowDistance: 700, maxHaul: 0 }
    };
    const alignment = { ...document.alignments![0]!, earthwork };
    const analysis = analyzeAlignment(document, alignment);
    const text = serializeEarthworkToCsv(alignment, analysis);
    const lines = text.split("\r\n");

    expect(lines[0]).toContain("Corte Solo (m³);Corte Rocha (m³);Correção de curvatura no corte (m³)");
    expect(lines).toContain("Materiais;Aproveitável;Homogeneização;Empolamento (%);Corte (m³);Corte solto (m³)");
    expect(lines.some((line) => line.startsWith("Rocha;não;"))).toBe(true);
    expect(lines).toContain("Distribuição do transporte (diagrama de massas)");
    expect(lines).toContain("Transporte livre (m);30,00");
    expect(lines.some((line) => line.startsWith("Momento total de transporte (m³·m);"))).toBe(true);
    // Mesmo número de colunas em todas as linhas de estaca.
    const widths = new Set(lines.slice(1, 1 + analysis.earthwork!.rows.length).map((line) => line.split(";").length));

    expect(widths.size).toBe(1);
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

describe("volume entre superfícies em CSV", () => {
  it("escreve o resultado em planilha e neutraliza fórmulas nos nomes", () => {
    const text = serializeSurfaceVolumeToCsv({
      baseName: "=Antes",
      compareName: "Depois; final",
      basePoints: 25,
      comparePoints: 30,
      region: true,
      isopachInterval: 0.5,
      result: { area: 100, cutArea: 40, fillArea: 60, cut: 12.5, fill: 25, net: 12.5, maxCut: 0.3, maxFill: 0.6, pieces: 8 }
    });
    const lines = text.split("\r\n");

    expect(text.startsWith("\uFEFF")).toBe(true);
    expect(lines).toContain("Superfície de referência;'=Antes;25 pontos");
    expect(lines).toContain('Superfície comparada;"Depois; final";30 pontos');
    expect(lines).toContain("Limite;área escolhida");
    expect(lines).toContain("Aterro — comparada acima da referência (m³);25,00");
    expect(lines).toContain("Saldo aterro − corte (m³);12,50");
  });
});
