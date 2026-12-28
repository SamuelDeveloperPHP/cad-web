import { alignmentPathFromEntities, createAlignment, createEmptyDocument, createPlatform, type CadAlignment, type CadDocument, type CadEntity, type CadLayer } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import { runComputeJob, type ComputeRequest } from "./computeJobs";

// Terreno de 200 m × 100 m (desenho em mm), pontos a cada 20 m, plano inclinado, com um eixo reto.
function terrain(): CadDocument {
  const base = createEmptyDocument("doc");
  const layers: CadLayer[] = [...base.layers, { id: "terreno", name: "LEV", color: "#fff", visible: true, locked: false, order: 1 }];
  const entities: CadEntity[] = [];

  for (let i = -2; i <= 12; i++) {
    for (let j = -2; j <= 7; j++) {
      entities.push({ id: `p${i}_${j}`, type: "point", layerId: "terreno", position: { x: i * 20000, y: j * 20000 }, elevation: 100 + (i * 20) / 100 });
    }
  }

  entities.push({ id: "axis", type: "line", layerId: base.activeLayerId, start: { x: 10000, y: 50000 }, end: { x: 110000, y: 50000 } });

  return { ...base, layers, entities };
}

function alignmentFor(document: CadDocument): CadAlignment {
  const path = alignmentPathFromEntities(document, ["axis"]);

  if ("error" in path) throw new Error(path.error);

  return {
    ...createAlignment("al1", "Eixo A", path.segments, path.sourceEntityIds),
    grade: [
      { station: 0, elevation: 101, curveLength: 0 },
      { station: 100, elevation: 101, curveLength: 0 }
    ],
    template: { leftWidth: 5, rightWidth: 5, crossSlope: 0, cutSlope: 1, fillSlope: 1, benchHeight: 0, benchWidth: 0 },
    sections: { leftSwath: 20, rightSwath: 20, atJoints: true, extraStations: [] }
  };
}

const none = (): void => undefined;

describe("trabalhos de cálculo (Worker e fallback)", () => {
  const document = terrain();
  const requests: ReadonlyArray<ComputeRequest> = [
    { kind: "surveyParse", text: "P1;333000;7394000;10\nP2;333010;7394010;11\nP3;333020;7394000;12", options: { delimiter: ";" } },
    { kind: "surveyImport", document: createEmptyDocument("x"), points: [{ easting: 333000, northing: 7394000, elevation: 10 }], options: { idPrefix: "pt_" } },
    {
      kind: "contours",
      document,
      terrain: {},
      options: { interval: 0.5, majorEvery: 5, smoothing: "spline", simplifyTolerance: 0, labels: { enabled: true, textHeight: 250, spacing: 8000, decimals: 1, onlyMajor: false }, drawTin: true, idPrefix: "ct_" }
    },
    {
      kind: "surfaceVolume",
      document,
      request: { base: { layerIds: ["terreno"], breaklines: false }, compare: { layerIds: ["terreno"], breaklines: false }, baseName: "A", compareName: "B", isopachInterval: 0.1, drawTable: true, idPrefix: "sv" }
    },
    { kind: "platform", document, platform: { ...createPlatform("plat", "Galpão", [{ x: 40000, y: 20000 }, { x: 80000, y: 20000 }, { x: 80000, y: 50000 }, { x: 40000, y: 50000 }]), elevation: { mode: "flat", elevation: 101 }, resolution: 1 } },
    { kind: "alignment", document, alignment: alignmentFor(document) },
    { kind: "alignmentDrawing", document, alignment: alignmentFor(document), groups: ["plan", "profile", "sections", "volumes"] }
  ];

  it.each(requests.map((request) => [request.kind, request] as const))("%s: o pedido e o resultado atravessam o structuredClone (como no postMessage do Worker)", (_kind, request) => {
    // O pedido vai para o Worker e o resultado volta: nenhum dos dois pode ter função ou classe.
    const sent = structuredClone(request);
    const result = runComputeJob(sent, none);
    const received = structuredClone(result);

    expect(received).toEqual(result);
  });

  it("o resultado não depende de quem acompanha o andamento", () => {
    const request = requests.find((candidate) => candidate.kind === "alignment")!;
    const stages: string[] = [];

    expect(runComputeJob(request, (stage) => stages.push(stage))).toEqual(runComputeJob(request, none));
    expect(stages.length).toBeGreaterThan(3);
  });
});
