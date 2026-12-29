import { describe, expect, it } from "vitest";
import {
  CommandHistory,
  RemoveTraverseCommand,
  SaveTraverseCommand,
  applyDocumentDelta,
  centralMeridianText,
  createEmptyDocument,
  createTraverse,
  datumDisplayName,
  defaultStationName,
  diffDocumentDelta,
  diffDocuments,
  formatBrNumber,
  formatLongDate,
  generateTraverseMemorial,
  mergeDocuments,
  modelToUtm,
  planTraverse,
  solveCadTraverse,
  traverseFromOutline,
  traverseOutlineOf,
  traverseRows,
  traverseSolveInput,
  validateTraverse,
  type CadDocument,
  type CadTraverse,
  type CoordinateTableEntity,
  type GeoReference,
  type PointEntity,
  type PolylineEntity,
  type TextEntity
} from "./index";

const SYSTEM = { datum: "SIRGAS2000", zone: 23, hemisphere: "S" } as const;

// Lote retangular de 50 × 100 m percorrido no sentido horário a partir do canto sudoeste.
function lot(patch: Partial<CadTraverse> = {}): CadTraverse {
  return {
    ...createTraverse("tr1", "Lote 12", SYSTEM),
    start: { northing: 7_395_000, easting: 330_000 },
    stations: [
      { name: "P1", azimuth: 0, distance: 50, neighbor: "Rua das Flores" },
      { name: "P2", azimuth: 90, distance: 100, neighbor: "Lote 13" },
      { name: "P3", azimuth: 180, distance: 50, neighbor: "Lote 21" },
      { name: "P4", azimuth: 270, distance: 100, neighbor: "Rua B" }
    ],
    ...patch
  };
}

function georeferenced(units: "mm" | "m" = "mm", reference: Partial<GeoReference> = {}): CadDocument {
  return { ...createEmptyDocument("doc"), units, georeference: { ...SYSTEM, originEasting: 330_000, originNorthing: 7_395_000, ...reference } };
}

describe("texto e formatação", () => {
  it("escreve números com milhar e vírgula", () => {
    expect(formatBrNumber(1234567.891, 2)).toBe("1.234.567,89");
    expect(formatBrNumber(5000, 2)).toBe("5.000,00");
    expect(formatBrNumber(0.5, 4)).toBe("0,5000");
    expect(formatBrNumber(999, 0)).toBe("999");
    expect(formatBrNumber(-1234.5, 1)).toBe("-1.234,5");
    expect(formatBrNumber(-0.001, 2)).toBe("0,00");
    expect(formatBrNumber(7_395_000.123, 3)).toBe("7.395.000,123");
  });

  it("escreve datas por extenso e deixa o resto como está", () => {
    expect(formatLongDate("2026-12-29")).toBe("29 de dezembro de 2026");
    expect(formatLongDate("2026-01-05")).toBe("5 de janeiro de 2026");
    expect(formatLongDate("Caxias do Sul, hoje")).toBe("Caxias do Sul, hoje");
    expect(formatLongDate("2026-13-01")).toBe("2026-13-01");
  });

  it("nomeia o datum e o meridiano central", () => {
    expect(datumDisplayName("SIRGAS2000")).toBe("SIRGAS 2000");
    expect(datumDisplayName("SAD69_96")).toBe("SAD 69");
    expect(centralMeridianText(23)).toBe("45°00'00\" W Gr");
    expect(centralMeridianText(22)).toBe("51°00'00\" W Gr");
    expect(defaultStationName(0)).toBe("P1");
  });
});

describe("definição da poligonal", () => {
  it("nasce fechada, por direção, com ajuste da bússola e três vértices", () => {
    const traverse = createTraverse("t", "Teste", SYSTEM);

    expect(traverse.kind).toBe("closed");
    expect(traverse.entry).toBe("direction");
    expect(traverse.adjustment).toBe("bowditch");
    expect(traverse.stations.map((station) => station.name)).toEqual(["P1", "P2", "P3"]);
    expect(validateTraverse(traverse).errors).toEqual([]);
  });

  it("valida a forma em português", () => {
    expect(validateTraverse(lot()).errors).toEqual([]);
    expect(validateTraverse(lot({ name: " " })).errors.join()).toContain("nome");
    expect(validateTraverse(lot({ stations: [{ name: "A" }, { name: "B" }] })).errors.join()).toContain("3 vértices");
    expect(validateTraverse(lot({ kind: "open", stations: [{ name: "A" }] })).errors.join()).toContain("2 vértices");
    expect(validateTraverse(lot({ stations: [{ name: "A" }, { name: "a" }, { name: "C" }] })).errors.join()).toContain("repetido");
    expect(validateTraverse(lot({ stations: [{ name: "A" }, { name: "" }, { name: "C" }] })).errors.join()).toContain("nome");
    expect(validateTraverse(lot({ stations: [{ name: "A", distance: -1 }, { name: "B" }, { name: "C" }] })).errors.join()).toContain("maior que zero");
    expect(validateTraverse(lot({ stations: [{ name: "A", azimuth: Number.NaN }, { name: "B" }, { name: "C" }] })).errors.join()).toContain("não é número");
    expect(validateTraverse(lot({ system: { ...SYSTEM, zone: 61 } })).errors.join()).toContain("fuso");
    expect(validateTraverse(lot({ angularToleranceSeconds: 0 })).errors.join()).toContain("tolerância angular");
    expect(validateTraverse(lot({ linearToleranceRatio: -1 })).errors.join()).toContain("tolerância linear");
    expect(validateTraverse(lot({ start: { northing: Number.NaN, easting: 0 } })).errors.join()).toContain("primeiro vértice");
    expect(validateTraverse(lot({ kind: "connected" })).warnings.join()).toContain("chegada");
  });

  it("medida que falta não é erro de forma, mas impede o cálculo", () => {
    const draft = lot({ stations: [{ name: "A" }, { name: "B" }, { name: "C" }] });

    expect(validateTraverse(draft).errors).toEqual([]);

    const plan = planTraverse(georeferenced(), draft);

    expect(plan.entities).toEqual([]);
    expect(plan.solution.vertices).toEqual([]);
    expect(plan.warnings.join()).toContain("distância");
  });

  it("monta a entrada do cálculo com NaN no que falta", () => {
    const input = traverseSolveInput(lot({ stations: [{ name: "A", azimuth: 10, distance: 5 }, { name: "B" }, { name: "C", distance: 3 }] }));

    expect(input.directions).toEqual([10, Number.NaN, Number.NaN]);
    expect(input.distances).toEqual([5, Number.NaN, 3]);
    expect(input.stations).toBe(3);
  });

  it("poligonal aberta e ligada têm um lado a menos que vértices", () => {
    const open = lot({ kind: "open", stations: [{ name: "A", azimuth: 0, distance: 10 }, { name: "B", azimuth: 90, distance: 20 }, { name: "C" }] });
    const solution = solveCadTraverse(open);

    expect(solution.legs).toHaveLength(2);
    expect(solution.vertices).toHaveLength(3);
  });
});

describe("cálculo e tabela de vértices", () => {
  it("devolve coordenadas, lados, confrontantes e ângulos internos", () => {
    const traverse = lot();
    const rows = traverseRows(traverse, solveCadTraverse(traverse));

    expect(rows.map((row) => row.name)).toEqual(["P1", "P2", "P3", "P4"]);
    expect(rows[1]!.northing).toBeCloseTo(7_395_050, 9);
    expect(rows[1]!.easting).toBeCloseTo(330_000, 9);
    expect(rows[0]!.toName).toBe("P2");
    expect(rows[3]!.toName).toBe("P1");
    expect(rows[0]!.distance).toBeCloseTo(50, 9);
    expect(rows[1]!.azimuth).toBeCloseTo(90, 9);
    expect(rows[0]!.neighbor).toBe("Rua das Flores");
    expect(rows[2]!.interiorAngle).toBeCloseTo(90, 9);
  });

  it("sem cálculo não há linhas", () => {
    expect(traverseRows(lot(), solveCadTraverse(lot({ stations: [{ name: "A" }, { name: "B" }, { name: "C" }] })))).toEqual([]);
  });
});

describe("memorial descritivo", () => {
  const settings = { property: "Lote 12 da Quadra B", owner: "Maria da Silva", location: "Rua A, Bairro Centro, Caxias do Sul/RS", registry: "Matrícula 12.345", author: "João Souza", council: "CREA-RS 123456", art: "ART 99887766", place: "Caxias do Sul", date: "2026-12-29" };

  it("descreve o perímetro lado a lado com confrontantes, azimute e distância", () => {
    const traverse = lot({ memorial: { ...lot().memorial, ...settings } });
    const memorial = generateTraverseMemorial(traverse, solveCadTraverse(traverse));

    expect(memorial).toContain("MEMORIAL DESCRITIVO");
    expect(memorial).toContain("Imóvel: Lote 12 da Quadra B");
    expect(memorial).toContain("Proprietário: Maria da Silva");
    expect(memorial).toContain("Matrícula/Transcrição: Matrícula 12.345");
    expect(memorial).toContain("Área: 5.000,00 m² (0,5000 ha)");
    expect(memorial).toContain("Perímetro: 300,00 m");
    expect(memorial).toContain("Inicia-se a descrição deste perímetro no vértice P1, de coordenadas N 7.395.000,00 m e E 330.000,00 m");
    expect(memorial).toContain("deste, segue confrontando com Rua das Flores, com azimute de 0°00'00\" e distância de 50,00 m, até o vértice P2, de coordenadas N 7.395.050,00 m e E 330.000,00 m");
    expect(memorial).toContain("segue confrontando com Lote 13, com azimute de 90°00'00\" e distância de 100,00 m, até o vértice P3");
    expect(memorial).toContain("até o vértice P1, de coordenadas N 7.395.000,00 m e E 330.000,00 m, ponto inicial da descrição deste perímetro.");
    expect(memorial).toContain("datum SIRGAS 2000");
    expect(memorial).toContain("fuso 23S");
    expect(memorial).toContain("meridiano central 45°00'00\" W Gr");
    expect(memorial).toContain("Caxias do Sul, 29 de dezembro de 2026.");
    expect(memorial).toContain("Responsável técnico:\nJoão Souza\nCREA-RS 123456 — ART 99887766");
  });

  it("escreve rumos, hectares e outras casas decimais quando pedido", () => {
    const traverse = lot({ stations: [{ name: "P1", azimuth: 45, distance: 10 }, { name: "P2", azimuth: 135, distance: 10 }, { name: "P3", azimuth: 270, distance: 14.142135623731 }], memorial: { ...lot().memorial, directions: "bearing", areaUnit: "ha", decimals: 3, secondDecimals: 1 } });
    const memorial = generateTraverseMemorial(traverse, solveCadTraverse(traverse));

    expect(memorial).toContain("rumo de N 45°00'00,0\" L");
    expect(memorial).toContain("rumo de S 45°00'00,0\" L");
    expect(memorial).toContain("rumo de N 90°00'00,0\" O");
    expect(memorial).toContain("Área: 0,0050 ha");
    expect(memorial).toContain("distância de 10,000 m");
  });

  it("lado sem confrontante não ganha o trecho 'confrontando com'", () => {
    const traverse = lot({ stations: lot().stations.map((station) => ({ name: station.name, ...(station.azimuth !== undefined ? { azimuth: station.azimuth } : {}), ...(station.distance !== undefined ? { distance: station.distance } : {}) })) });
    const memorial = generateTraverseMemorial(traverse, solveCadTraverse(traverse));

    expect(memorial).toContain("deste, segue, com azimute de 0°00'00\"");
    expect(memorial).not.toContain("confrontando");
  });

  it("poligonal aberta descreve a linha e a extensão, sem área", () => {
    const traverse = lot({ kind: "open", stations: [{ name: "E1", azimuth: 0, distance: 30 }, { name: "E2", azimuth: 90, distance: 40 }, { name: "E3" }] });
    const memorial = generateTraverseMemorial(traverse, solveCadTraverse(traverse));

    expect(memorial).toContain("MEMORIAL DESCRITIVO DE LINHA");
    expect(memorial).toContain("Extensão: 70,00 m");
    expect(memorial).not.toContain("Área:");
    expect(memorial).toContain("Inicia-se a descrição desta linha no vértice E1");
    expect(memorial).toContain("até o vértice E3, de coordenadas N 7.395.030,00 m e E 330.040,00 m, fim da descrição desta linha.");
  });

  it("deixa de fora o que não foi preenchido e o texto livre vem antes da assinatura", () => {
    const traverse = lot({ memorial: { ...lot().memorial, notes: "Terreno plano, sem benfeitorias." } });
    const memorial = generateTraverseMemorial(traverse, solveCadTraverse(traverse));

    expect(memorial).not.toContain("Proprietário:");
    expect(memorial).not.toContain("Responsável técnico");
    expect(memorial).toContain("Imóvel: Lote 12\n");
    expect(memorial.indexOf("Terreno plano, sem benfeitorias.")).toBeGreaterThan(memorial.indexOf("meridiano central"));
  });

  it("sem cálculo, sem memorial", () => {
    const draft = lot({ stations: [{ name: "A" }, { name: "B" }, { name: "C" }] });

    expect(generateTraverseMemorial(draft, solveCadTraverse(draft))).toBe("");
  });

  it("usa as coordenadas ajustadas (a poligonal que não fecha é corrigida antes de descrever)", () => {
    const traverse = lot({ stations: lot().stations.map((station, index) => (index === 3 ? { ...station, distance: 99.9 } : station)) });
    const memorial = generateTraverseMemorial(traverse, solveCadTraverse(traverse));

    // O último lado volta ao P1: as coordenadas finais são as do início.
    expect(memorial).toContain("até o vértice P1, de coordenadas N 7.395.000,00 m e E 330.000,00 m, ponto inicial");
  });
});

describe("desenho da poligonal", () => {
  it("cria polilinha, vértices, rótulos e quadro nas camadas da poligonal", () => {
    const document = georeferenced("mm");
    const plan = planTraverse(document, lot());

    expect(plan.warnings).toEqual([]);
    expect(plan.createdGeoReference).toBeNull();

    const polyline = plan.entities.find((entity): entity is PolylineEntity => entity.type === "polyline")!;
    const points = plan.entities.filter((entity): entity is PointEntity => entity.type === "point");
    const labels = plan.entities.filter((entity): entity is TextEntity => entity.type === "text");
    const table = plan.entities.find((entity): entity is CoordinateTableEntity => entity.type === "annotation")!;

    expect(polyline.closed).toBe(true);
    expect(polyline.points).toHaveLength(4);
    expect(points.map((point) => point.name)).toEqual(["P1", "P2", "P3", "P4"]);
    expect(labels).toHaveLength(4);
    expect(table.rows.map((row) => row.label)).toEqual(["P1", "P2", "P3", "P4"]);
    expect(table.closed).toBe(true);
    expect(plan.entities.every((entity) => entity.id.startsWith("tr1:"))).toBe(true);
    expect(new Set(plan.usedLayers)).toEqual(new Set(["layer_traverse", "layer_traverse_vertices", "layer_traverse_text", "layer_traverse_table"]));
  });

  it("posiciona os vértices pelas coordenadas UTM, na unidade do desenho", () => {
    for (const units of ["mm", "m"] as const) {
      const document = georeferenced(units);
      const plan = planTraverse(document, lot());
      const polyline = plan.entities.find((entity): entity is PolylineEntity => entity.type === "polyline")!;

      polyline.points.forEach((point, index) => {
        const utm = modelToUtm(document, point)!;

        expect(utm.northing).toBeCloseTo(plan.rows[index]!.northing, 6);
        expect(utm.easting).toBeCloseTo(plan.rows[index]!.easting, 6);
      });
    }

    // 50 m a Norte: 50 000 mm para cima (y negativo).
    const polyline = planTraverse(georeferenced("mm"), lot()).entities.find((entity): entity is PolylineEntity => entity.type === "polyline")!;

    expect(polyline.points[1]!.y).toBeCloseTo(-50_000, 6);
    expect(polyline.points[2]!.x).toBeCloseTo(100_000, 6);
  });

  it("os rótulos ficam legíveis, para fora do polígono e com azimute e distância", () => {
    const plan = planTraverse(georeferenced("mm"), lot());
    const labels = plan.entities.filter((entity): entity is TextEntity => entity.type === "text");

    for (const label of labels) {
      expect(Math.abs(label.rotation ?? 0)).toBeLessThanOrEqual(Math.PI / 2 + 1e-9);
      expect(label.content).toMatch(/m$/);
    }

    // O lote vai de (0, 0) a (100 000, −50 000) mm: cada rótulo fica do lado de fora do lado que descreve.
    const at = (azimuth: string): TextEntity => labels.find((label) => label.content.startsWith(`${azimuth}°`))!;

    expect(at("0").position.x).toBeLessThan(0);
    expect(at("90").position.y).toBeLessThan(-50_000);
    expect(at("180").position.x).toBeGreaterThan(100_000);
    expect(at("270").position.y).toBeGreaterThan(0);
    expect(labels[0]!.content).toBe("0°00'00\"\n50,00 m");
  });

  it("desenha só o que foi pedido", () => {
    const plan = planTraverse(georeferenced(), lot({ drawing: { polyline: true, vertices: false, labels: false, table: false } }));

    expect(plan.entities.map((entity) => entity.type)).toEqual(["polyline"]);
    expect(planTraverse(georeferenced(), lot({ drawing: { polyline: false, vertices: false, labels: false, table: false } })).entities).toEqual([]);
  });

  it("poligonal aberta é uma polilinha aberta e sem área no quadro", () => {
    const plan = planTraverse(georeferenced(), lot({ kind: "open", stations: [{ name: "E1", azimuth: 0, distance: 30 }, { name: "E2", azimuth: 90, distance: 40 }, { name: "E3" }] }));
    const polyline = plan.entities.find((entity): entity is PolylineEntity => entity.type === "polyline")!;
    const table = plan.entities.find((entity): entity is CoordinateTableEntity => entity.type === "annotation")!;

    expect(polyline.closed).toBe(false);
    expect(polyline.points).toHaveLength(3);
    expect(table.closed).toBe(false);
  });

  it("sem georreferência cria uma com o primeiro vértice na origem; sem querer, recusa", () => {
    const document = { ...createEmptyDocument("doc"), units: "mm" as const };
    const plan = planTraverse(document, lot());

    expect(plan.createdGeoReference).toEqual({ ...SYSTEM, originEasting: 330_000, originNorthing: 7_395_000 });
    expect(plan.warnings.join()).toContain("georreferência");

    const polyline = plan.entities.find((entity): entity is PolylineEntity => entity.type === "polyline")!;

    expect(polyline.points[0]).toEqual({ x: 0, y: 0 });

    const refused = planTraverse(document, lot(), { createGeoReference: false });

    expect(refused.entities).toEqual([]);
    expect(refused.createdGeoReference).toBeNull();
    expect(refused.warnings.join()).toContain("não está georreferenciado");
    // O cálculo e o memorial seguem valendo sem desenho.
    expect(refused.memorial).toContain("Área:");
  });

  it("converte para o sistema do desenho quando o datum é outro", () => {
    const sameSystem = planTraverse(georeferenced(), lot());
    const other = planTraverse(georeferenced(), lot({ system: { datum: "SAD69", zone: 23, hemisphere: "S" } }));
    const a = sameSystem.entities.find((entity): entity is PolylineEntity => entity.type === "polyline")!.points[0]!;
    const b = other.entities.find((entity): entity is PolylineEntity => entity.type === "polyline")!.points[0]!;
    const shiftMeters = Math.hypot(a.x - b.x, a.y - b.y) / 1000;

    // SAD 69 → SIRGAS 2000 desloca algumas dezenas de metros no Sul do Brasil.
    expect(shiftMeters).toBeGreaterThan(20);
    expect(shiftMeters).toBeLessThan(120);
    expect(other.warnings.join()).toContain("SAD 69");
    // O memorial continua no sistema da poligonal.
    expect(other.memorial).toContain("datum SAD 69");
    expect(other.memorial).toContain("N 7.395.000,00 m e E 330.000,00 m");
  });

  it("recusa definição inválida com as mensagens", () => {
    const plan = planTraverse(georeferenced(), lot({ name: "" }));

    expect(plan.entities).toEqual([]);
    expect(plan.warnings.join()).toContain("nome");
  });
});

describe("comandos", () => {
  it("Salvar grava a definição e o desenho num só desfazer, com a georreferência criada junto", () => {
    const document = { ...createEmptyDocument("doc"), units: "mm" as const };
    const history = new CommandHistory(document);
    const plan = planTraverse(history.currentDocument, lot());

    history.execute(new SaveTraverseCommand(lot(), plan));

    const saved = history.currentDocument;

    expect(saved.traverses).toHaveLength(1);
    expect(saved.georeference).toEqual(plan.createdGeoReference);
    expect(saved.entities.filter((entity) => entity.id.startsWith("tr1:"))).toHaveLength(plan.entities.length);
    expect(saved.layers.map((layer) => layer.name)).toEqual(expect.arrayContaining(["POLIGONAL", "POLIGONAL_VERTICES", "POLIGONAL_TEXTO", "POLIGONAL_QUADRO"]));
    expect(saved.entities.find((entity) => entity.type === "point")!.layerId).toBe("layer_traverse_vertices");

    history.undo();

    expect(history.currentDocument).toEqual(document);
    expect(history.currentDocument.georeference).toBeUndefined();
    expect(history.currentDocument.traverses).toBeUndefined();

    history.redo();

    expect(history.currentDocument.traverses).toHaveLength(1);
  });

  it("Salvar de novo substitui o desenho da mesma poligonal sem duplicar", () => {
    const document = georeferenced();
    const history = new CommandHistory(document);

    history.execute(new SaveTraverseCommand(lot(), planTraverse(history.currentDocument, lot())));

    const first = history.currentDocument.entities.length;
    const changed = lot({ stations: lot().stations.map((station, index) => (index === 1 ? { ...station, distance: 120 } : station)), adjustment: "none" });

    history.execute(new SaveTraverseCommand(changed, planTraverse(history.currentDocument, changed)));

    expect(history.currentDocument.traverses).toHaveLength(1);
    expect(history.currentDocument.entities.length).toBe(first);
    expect(history.currentDocument.traverses![0]!.stations[1]!.distance).toBe(120);
  });

  it("Salvar sem plano só grava a definição e preserva o desenho", () => {
    const document = georeferenced();
    const history = new CommandHistory(document);

    history.execute(new SaveTraverseCommand(lot(), planTraverse(history.currentDocument, lot())));

    const drawn = history.currentDocument.entities;

    history.execute(new SaveTraverseCommand(lot({ name: "Outro nome" }), null));

    expect(history.currentDocument.traverses![0]!.name).toBe("Outro nome");
    expect(history.currentDocument.entities).toEqual(drawn);
  });

  it("não mexe nas entidades que não são da poligonal", () => {
    const base = georeferenced();
    const document: CadDocument = { ...base, entities: [{ id: "x", type: "line", layerId: base.activeLayerId, start: { x: 0, y: 0 }, end: { x: 1, y: 1 } }] };
    const history = new CommandHistory(document);

    history.execute(new SaveTraverseCommand(lot(), planTraverse(document, lot())));
    history.execute(new RemoveTraverseCommand("tr1"));

    expect(history.currentDocument.entities).toEqual(document.entities);
    expect(history.currentDocument.traverses).toBeUndefined();

    history.undo();

    expect(history.currentDocument.traverses).toHaveLength(1);
    expect(history.currentDocument.entities.length).toBeGreaterThan(1);
  });

  it("Remover apaga a definição e o desenho e volta no desfazer", () => {
    const document = georeferenced();
    const history = new CommandHistory(document);

    history.execute(new SaveTraverseCommand(lot(), planTraverse(document, lot())));

    const saved = history.currentDocument;

    history.execute(new RemoveTraverseCommand("tr1"));

    expect(history.currentDocument.entities).toEqual([]);
    expect(history.currentDocument.traverses).toBeUndefined();

    history.undo();

    expect(history.currentDocument).toEqual(saved);
  });
});

describe("poligonal a partir do desenho", () => {
  it("lê um retângulo do desenho (mm) e devolve as medidas e a área em metros", () => {
    const document = georeferenced("mm");
    const outline = traverseOutlineOf({ id: "r", type: "rectangle", layerId: "layer_0", x: 0, y: -50_000, width: 100_000, height: 50_000 })!;
    const traverse = traverseFromOutline(document, outline.points, outline.closed, "tr2", "Do retângulo")!;
    const solution = solveCadTraverse(traverse);

    expect(traverse.kind).toBe("closed");
    expect(traverse.system).toEqual(SYSTEM);
    expect(traverse.stations).toHaveLength(4);
    expect(solution.warnings).toEqual([]);
    expect(solution.area).toBeCloseTo(5000, 6);
    expect(solution.perimeter).toBeCloseTo(300, 9);
    expect(traverse.start.easting).toBeCloseTo(330_000, 9);
    expect(traverse.start.northing).toBeCloseTo(7_395_000 + 50, 9);
  });

  it("polilinha fechada com o vértice repetido no fim não ganha um lado de comprimento zero", () => {
    const document = georeferenced("m");
    const points = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: -10 },
      { x: 0, y: 0 }
    ];
    const traverse = traverseFromOutline(document, points, true, "t", "Triângulo")!;

    expect(traverse.stations).toHaveLength(3);
    expect(solveCadTraverse(traverse).area).toBeCloseTo(50, 9);
  });

  it("polilinha aberta vira poligonal aberta e a ida e volta preserva as coordenadas", () => {
    const document = georeferenced("mm");
    const points = [
      { x: 0, y: 0 },
      { x: 30_000, y: -40_000 },
      { x: 90_000, y: -40_000 }
    ];
    const traverse = traverseFromOutline(document, points, false, "t", "Linha")!;
    const solution = solveCadTraverse(traverse);

    expect(traverse.kind).toBe("open");
    expect(traverse.stations).toHaveLength(3);
    expect(solution.vertices[2]!.easting).toBeCloseTo(330_090, 6);
    expect(solution.vertices[2]!.northing).toBeCloseTo(7_395_040, 6);
    expect(solution.legs[0]!.distance).toBeCloseTo(50, 9);
  });

  it("recusa sem georreferência, com poucos vértices ou vértices coincidentes", () => {
    const document = georeferenced();
    const bare = createEmptyDocument("d");

    expect(traverseFromOutline(bare, [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], true, "t", "n")).toBeNull();
    expect(traverseFromOutline(document, [{ x: 0, y: 0 }, { x: 1, y: 0 }], true, "t", "n")).toBeNull();
    expect(traverseFromOutline(document, [{ x: 0, y: 0 }], false, "t", "n")).toBeNull();
    expect(traverseFromOutline(document, [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 5, y: 5 }], false, "t", "n")).toBeNull();
    expect(traverseOutlineOf({ id: "c", type: "circle", layerId: "l", center: { x: 0, y: 0 }, radius: 1 })).toBeNull();
  });
});

describe("integração com o documento", () => {
  const base = georeferenced();
  const withTraverse: CadDocument = { ...base, traverses: [lot()] };

  it("o delta leva a poligonal inteira como uma unidade e aplica de volta", () => {
    const delta = diffDocumentDelta(base, withTraverse);

    expect(delta.collections?.traverses?.insert).toHaveLength(1);
    expect(applyDocumentDelta(base, delta).traverses).toEqual([lot()]);

    const changed: CadDocument = { ...base, traverses: [lot({ name: "Outro" })] };
    const update = diffDocumentDelta(withTraverse, changed);

    expect(update.collections?.traverses?.update).toHaveLength(1);
    expect(applyDocumentDelta(withTraverse, update).traverses![0]!.name).toBe("Outro");
    expect(applyDocumentDelta(withTraverse, diffDocumentDelta(withTraverse, base)).traverses ?? []).toEqual([]);
  });

  it("o diff conta poligonais acrescentadas, alteradas e removidas", () => {
    expect(diffDocuments(base, withTraverse).traverses.added).toHaveLength(1);
    expect(diffDocuments(withTraverse, base).traverses.removed).toHaveLength(1);
    expect(diffDocuments(withTraverse, { ...base, traverses: [lot({ name: "Outro" })] }).traverses.modified).toHaveLength(1);
    expect(diffDocuments(withTraverse, withTraverse).traverses).toEqual({ added: [], removed: [], modified: [] });
  });

  it("o merge junta poligonais de lados diferentes e acusa conflito na mesma", () => {
    const ours: CadDocument = { ...base, traverses: [lot({ id: "a", name: "A" })] };
    const theirs: CadDocument = { ...base, traverses: [lot({ id: "b", name: "B" })] };
    const merged = mergeDocuments(base, ours, theirs);

    expect(merged.conflicts).toEqual([]);
    expect(merged.merged!.traverses!.map((traverse) => traverse.id).sort()).toEqual(["a", "b"]);

    const start: CadDocument = { ...base, traverses: [lot()] };
    const left: CadDocument = { ...base, traverses: [lot({ name: "Esquerda" })] };
    const right: CadDocument = { ...base, traverses: [lot({ name: "Direita" })] };
    const conflict = mergeDocuments(start, left, right);

    expect(conflict.merged).toBeNull();
    expect(conflict.conflicts[0]!.kind).toBe("modified-both");
    expect(conflict.conflicts[0]!.traverse?.ours?.name).toBe("Esquerda");

    // Alterada só de um lado: fica a alteração; removida de um lado e intacta do outro: some.
    expect(mergeDocuments(start, left, start).merged!.traverses![0]!.name).toBe("Esquerda");
    expect(mergeDocuments(start, base, start).merged!.traverses).toBeUndefined();
    expect(mergeDocuments(start, base, left).conflicts[0]!.kind).toBe("modified-deleted");
  });
});
