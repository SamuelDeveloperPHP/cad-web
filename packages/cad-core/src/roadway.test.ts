import { describe, expect, it } from "vitest";
import {
  alignmentDrawnGroups,
  alignmentPathFromEntities,
  alignmentStations,
  analyzeAlignment,
  applyDocumentDelta,
  collectTerrainSource,
  CommandHistory,
  createAlignment,
  createEmptyDocument,
  diffDocumentDelta,
  formatStation,
  levelMarkElevation,
  MarkBreaklinesCommand,
  MoveEntitiesCommand,
  mergeDocuments,
  planAlignmentDrawing,
  planAnnotationRefresh,
  profileViewAt,
  profileViewMapping,
  RemoveAlignmentCommand,
  SaveAlignmentCommand,
  suggestGradeLine,
  withTerrainFollow,
  type CadAlignment,
  type CadDocument,
  type CadEntity,
  type LevelMarkEntity
} from "./index";

// Plano inclinado z = 100 + x/100 (x em metros), 200 m × 100 m, desenho em mm.
function terrain(): CadDocument {
  const base = createEmptyDocument("doc");
  const points: CadEntity[] = [];

  for (let i = 0; i <= 10; i++) {
    for (let j = 0; j <= 5; j++) {
      points.push({ id: `p${i}_${j}`, type: "point", layerId: base.activeLayerId, position: { x: i * 20000, y: j * 20000 }, elevation: 100 + (i * 20) / 100 });
    }
  }

  const axis: CadEntity = { id: "axis", type: "line", layerId: base.activeLayerId, start: { x: 10000, y: 50000 }, end: { x: 110000, y: 50000 } };

  return { ...base, entities: [...points, axis] };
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

describe("roadway", () => {
  it("lists and formats stations", () => {
    const document = terrain();

    expect(alignmentStations(document, alignmentFor(document))).toEqual([0, 20, 40, 60, 80, 100]);
    expect(formatStation(47.5, "stake", 20)).toBe("2+7,50");
    expect(formatStation(1247.5, "km", 20)).toBe("1+247,50");
    expect(formatStation(999.999, "km", 20)).toBe("1+000,00");
  });

  it("computes profile and sections over the surface", () => {
    const document = terrain();
    const analysis = analyzeAlignment(document, alignmentFor(document));

    expect(analysis.length).toBeCloseTo(100, 9);
    expect(analysis.rows[0]!.ground).toBeCloseTo(100.1, 9);
    expect(analysis.rows[5]!.ground).toBeCloseTo(101.1, 9);
    expect(analysis.rows[0]!.difference).toBeCloseTo(-0.9, 9);
    // Estaca 0: aterro de 0,9 m, talude 1:1 → (10 + 11,8) / 2 × 0,9.
    expect(analysis.sections[0]!.fillArea).toBeCloseTo(((10 + 11.8) / 2) * 0.9, 6);
    expect(analysis.sections[0]!.cutArea).toBeCloseTo(0, 6);
    expect(analysis.sections[5]!.cutArea).toBeCloseTo(((10 + 10.2) / 2) * 0.1, 6);
    expect(analysis.warnings).toEqual([]);
  });

  it("suggests a grade that follows the ground", () => {
    const document = terrain();
    const grade = suggestGradeLine(analyzeAlignment(document, alignmentFor(document), { sections: false }), 50, 40);

    expect(grade.map((piv) => piv.station)).toEqual([0, 50, 100]);
    expect(grade.map((piv) => piv.elevation)).toEqual([100.1, 100.6, 101.1]);
    expect(grade[1]!.curveLength).toBe(40);
  });

  it("uses breaklines, interpolating vertices without elevation", () => {
    const base = terrain();
    const ditch: CadEntity = { id: "bl", type: "polyline", layerId: base.activeLayerId, closed: false, points: [{ x: 0, y: 0 }, { x: 30000, y: 30000 }, { x: 60000, y: 60000 }] };
    const history = new CommandHistory({ ...base, entities: [...base.entities, ditch] });
    history.execute(new MarkBreaklinesCommand(["bl"]));
    const source = collectTerrainSource(history.currentDocument);

    expect(source.breaklines).toHaveLength(1);
    // Vértices das pontas sobre pontos (100,0 e 100,6); o do meio é interpolado.
    expect(source.breaklines![0]![1]!.z).toBeCloseTo(100.3, 9);
    history.undo();
    expect(collectTerrainSource(history.currentDocument).breaklines).toEqual([]);
  });

  it("saves the alignment with its drawings in one undo step and keeps a moved view", () => {
    const history = new CommandHistory(terrain());
    const alignment = alignmentFor(history.currentDocument);
    const drawing = planAlignmentDrawing(history.currentDocument, alignment, ["plan", "profile", "sections"]);
    history.execute(new SaveAlignmentCommand(alignment, drawing));
    const first = history.currentDocument;

    expect(first.alignments).toHaveLength(1);
    expect(alignmentDrawnGroups(first, "al1")).toEqual(["plan", "profile", "sections"]);
    expect(new Set(first.entities.map((entity) => entity.id)).size).toBe(first.entities.length);

    const mapping = profileViewMapping(first, first.alignments![0]!)!;
    const back = mapping.fromView(mapping.toView(40, 102));
    expect(back.station).toBeCloseTo(40, 9);
    expect(back.elevation).toBeCloseTo(102, 9);

    // Move a âncora do perfil e regenera: o desenho fica no lugar novo.
    const anchor = first.entities.find((entity) => entity.id === "al1:profile:anchor")!;
    if (anchor.type !== "line") throw new Error("anchor");
    const moved: CadDocument = { ...first, entities: first.entities.map((entity) => (entity === anchor ? { ...anchor, start: { x: 5, y: 7 } } : entity)) };
    expect(planAlignmentDrawing(moved, moved.alignments![0]!, ["profile"]).alignment.drawing.profileOrigin).toEqual({ x: 5, y: 7 });

    history.undo();
    expect(history.currentDocument.alignments).toBeUndefined();
    expect(history.currentDocument.entities).toHaveLength(terrain().entities.length);
    history.redo();
    history.execute(new RemoveAlignmentCommand("al1"));
    expect(history.currentDocument.entities).toHaveLength(terrain().entities.length);
    history.undo();
    expect(history.currentDocument.alignments).toHaveLength(1);
  });

  it("places a tall profile entirely below the survey", () => {
    const document = terrain();
    // Greide 30 m acima do terreno: com exagero 10 o perfil fica bem mais alto que o levantamento.
    const alignment = { ...alignmentFor(document), grade: [{ station: 0, elevation: 130, curveLength: 0 }, { station: 100, elevation: 130, curveLength: 0 }] };
    const entities = planAlignmentDrawing(document, alignment, ["profile"]).groups.profile!;
    const ys = entities.flatMap((entity) =>
      entity.type === "line" ? [entity.start.y, entity.end.y]
        : entity.type === "polyline" ? entity.points.map((point) => point.y)
          : entity.type === "text" ? [entity.position.y]
            : entity.type === "circle" ? [entity.center.y - entity.radius]
              : []
    );

    expect(Math.min(...ys)).toBeGreaterThan(100000);
  });

  it("travels in deltas and merges as a unit", () => {
    const base = terrain();
    const withAlignment: CadDocument = { ...base, alignments: [alignmentFor(base)] };
    const delta = diffDocumentDelta(base, withAlignment);

    expect(applyDocumentDelta(base, delta).alignments).toEqual(withAlignment.alignments);

    const renamed: CadDocument = { ...withAlignment, alignments: [{ ...withAlignment.alignments![0]!, name: "B" }] };
    const regraded: CadDocument = { ...withAlignment, alignments: [{ ...withAlignment.alignments![0]!, grade: [] }] };

    expect(mergeDocuments(withAlignment, renamed, withAlignment).merged!.alignments![0]!.name).toBe("B");
    expect(mergeDocuments(withAlignment, renamed, regraded).conflicts[0]!.kind).toBe("modified-both");
  });

  it("planAlignmentDrawing relata o andamento até montar os desenhos, sem mudar o resultado", () => {
    const document = terrain();
    const alignment = alignmentFor(document);
    const steps: Array<{ stage: string; fraction: number | null }> = [];
    const plain = planAlignmentDrawing(document, alignment, ["plan", "profile", "sections"]);
    const watched = planAlignmentDrawing(document, alignment, ["plan", "profile", "sections"], { progress: (stage, fraction) => steps.push({ stage, fraction }) });

    expect(watched).toEqual(plain);
    expect(steps.at(-1)?.stage).toBe("Montando os desenhos do alinhamento");

    const fractions = steps.map((step) => step.fraction as number);

    expect([...fractions].sort((a, b) => a - b)).toEqual(fractions);
    expect(Math.max(...fractions)).toBeLessThanOrEqual(1);
  });

  it("relata o andamento das seções, em ordem crescente, sem mudar o resultado", () => {
    const document = terrain();
    const alignment = alignmentFor(document);
    const steps: Array<{ stage: string; fraction: number | null }> = [];
    const plain = analyzeAlignment(document, alignment);
    const watched = analyzeAlignment(document, alignment, { progress: (stage, fraction) => steps.push({ stage, fraction }) });

    expect(watched).toEqual(plain);
    expect(steps.some((step) => step.stage.startsWith("Seções transversais"))).toBe(true);
    expect(steps.at(-1)?.stage).toBe("Calculando os volumes");

    const fractions = steps.map((step) => step.fraction as number);

    expect([...fractions].sort((a, b) => a - b)).toEqual(fractions);
    // Sem seções (só o perfil), não há etapa de seções nem de volumes.
    const profileOnly: string[] = [];

    analyzeAlignment(document, alignment, { sections: false, progress: (stage) => profileOnly.push(stage) });
    expect(profileOnly.some((stage) => stage.startsWith("Seções"))).toBe(false);
  });
});

describe("volumes pelas seções", () => {
  // Terreno plano na transversal, com 1% ao longo do eixo: a altura de aterro é h = 0,9 − estaca/100 e a área
  // da seção (plataforma de 10 m, talude 1:1) é 10h + h². A fórmula prismoidal é exata nessa função.
  const prismoidal = (extraStations: number[], method: "average" | "prismoidal") => {
    const document = terrain();
    const base = alignmentFor(document);

    return analyzeAlignment(document, { ...base, sections: { ...base.sections, extraStations }, earthwork: { method, homogenization: 1.25, swell: 30 } });
  };

  it("dá o volume exato pelo prismoidal quando há seção na passagem de aterro para corte", () => {
    const { earthwork, warnings } = prismoidal([90], "prismoidal");

    expect(earthwork!.totals.fill).toBeCloseTo(429.3, 6);
    expect(earthwork!.totals.cut).toBeCloseTo(100 * (0.05 + 0.001 / 3), 6);
    expect(earthwork!.totals.adjustedFill).toBeCloseTo(429.3 * 1.25, 6);
    expect(earthwork!.totals.borrow).toBeCloseTo(429.3 * 1.25 - earthwork!.totals.cut, 6);
    expect(earthwork!.totals.looseBorrow).toBeCloseTo(earthwork!.totals.borrow * 1.3, 6);
    expect(earthwork!.rows.map((row) => row.station)).toEqual([0, 20, 40, 60, 80, 90, 100]);
    expect(earthwork!.missingLength).toBe(0);
    expect(warnings).toEqual([]);
  });

  it("pela média das áreas fica acima numa curva convexa", () => {
    expect(prismoidal([90], "average").earthwork!.totals.fill).toBeGreaterThan(429.3);
  });

  it("avisa o trecho sem greide e não calcula sem as seções", () => {
    const document = terrain();
    const short = { ...alignmentFor(document), grade: [{ station: 0, elevation: 101, curveLength: 0 }, { station: 50, elevation: 101, curveLength: 0 }] };
    const analysis = analyzeAlignment(document, short);

    expect(analysis.earthwork!.missingLength).toBeCloseTo(60, 6);
    expect(analysis.warnings.some((warning) => warning.includes("sem volume"))).toBe(true);
    expect(analyzeAlignment(document, short, { sections: false }).earthwork).toBeNull();
  });

  it("desenha o quadro e o diagrama de massas e desfaz num passo", () => {
    const document = terrain();
    const drawing = planAlignmentDrawing(document, alignmentFor(document), ["volumes"]);
    const command = new SaveAlignmentCommand(drawing.alignment, drawing);
    const after = command.execute(document);
    const texts = after.entities.flatMap((entity) => (entity.type === "text" ? [entity.content] : []));

    expect(texts.some((text) => text.includes("VOLUMES DE CORTE E ATERRO"))).toBe(true);
    expect(texts.some((text) => text.includes("Empréstimo"))).toBe(true);
    expect(after.layers.some((layer) => layer.name === "VOLUME_MASSA")).toBe(true);
    expect(after.layers.some((layer) => layer.name === "PERFIL_TERRENO")).toBe(false);
    expect(after.alignments![0]!.drawing.volumesOrigin).toBeDefined();
    expect(command.undo(after)).toEqual(document);
  });
});

describe("cota vinculada ao perfil", () => {
  const drawn = (document: CadDocument, alignment: CadAlignment) => {
    const drawing = planAlignmentDrawing(document, alignment, ["profile"]);
    return new SaveAlignmentCommand(drawing.alignment, drawing);
  };

  it("é relida quando o perfil é redesenhado com outra base ou movido junto", () => {
    const base = terrain();
    const history = new CommandHistory(base);
    history.execute(drawn(base, alignmentFor(base)));
    const saved = history.currentDocument.alignments![0]!;
    const view = profileViewMapping(history.currentDocument, saved)!;
    const point = view.toView(50, 101);
    const found = profileViewAt(history.currentDocument, point)!;
    const mark: LevelMarkEntity = {
      id: "n", type: "annotation", kind: "level", layerId: base.activeLayerId, position: point, textPoint: point, textHeight: 100, symbol: "section", decimals: 2,
      value: { source: "reference", reference: found.reference, alignmentId: found.alignmentId }
    };
    const withMark = { ...history.currentDocument, entities: [...history.currentDocument.entities, mark] };
    const elevationOf = (document: CadDocument) => levelMarkElevation(document.entities.find((entity) => entity.id === "n") as LevelMarkEntity);

    expect(elevationOf(withMark)).toBeCloseTo(101, 6);

    // Um greide bem mais baixo muda a base do perfil: a cota passa a ser a do que está desenhado no ponto.
    const lower = { ...saved, grade: [{ station: 0, elevation: 80, curveLength: 0 }, { station: 100, elevation: 80, curveLength: 0 }] };
    const redraw = new CommandHistory(withMark);
    redraw.execute(withTerrainFollow(drawn(withMark, lower), withMark));
    const after = redraw.currentDocument;
    const expected = profileViewMapping(after, after.alignments![0]!)!.fromView(point).elevation;

    expect(expected).not.toBeCloseTo(101, 1);
    expect(elevationOf(after)).toBeCloseTo(expected, 6);
    expect(planAnnotationRefresh(after.entities, after).updated).toBe(0);
    redraw.undo();
    expect(elevationOf(redraw.currentDocument)).toBeCloseTo(101, 6);

    // Movendo o perfil junto com a cota, o valor não muda.
    const move = new MoveEntitiesCommand(withMark.entities.filter((entity) => entity.id === "n" || entity.id.startsWith("al1:profile:")).map((entity) => entity.id), { x: 500, y: 700 });
    const moving = new CommandHistory(withMark);
    moving.execute(withTerrainFollow(move, withMark));
    expect(elevationOf(moving.currentDocument)).toBeCloseTo(101, 6);
  });
});
