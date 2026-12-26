import { createEmptyDocument, expandBlockReference, type ArcEntity, type CadDocument, type CadEntity, type DimensionEntity, type Point2D } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import { buildDimensionExport } from "./dxfDimension";
import { decodeDxfBytes, encodeDxfBytes, parseDxfDocument, serializeCadDocumentToDxf, serializeCadDocumentToSvg } from "./index";

const EMPTY_DXF = "0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n";

function roundTrip(entities: ReadonlyArray<CadEntity>): CadDocument {
  const base = parseDxfDocument(EMPTY_DXF);
  const doc: CadDocument = { ...base, entities };
  return parseDxfDocument(serializeCadDocumentToDxf(doc));
}

function near(point: Point2D, x: number, y: number, digits = 6): void {
  expect(point.x).toBeCloseTo(x, digits);
  expect(point.y).toBeCloseTo(y, digits);
}

// Amostra pontos ao longo do arco na mesma convencao do renderer
// (context.arc(cx,cy,r,start,end,!clockwise)): anticlockwise=false => angulo crescente.
function arcPoints(arc: ArcEntity, n: number): ReadonlyArray<Point2D> {
  const increasing = arc.clockwise;
  let sweep = arc.endAngle - arc.startAngle;
  if (increasing) {
    while (sweep <= 0) sweep += Math.PI * 2;
  } else {
    while (sweep >= 0) sweep -= Math.PI * 2;
  }
  const points: Point2D[] = [];
  for (let i = 0; i <= n; i += 1) {
    const a = arc.startAngle + sweep * (i / n);
    points.push({ x: arc.center.x + arc.radius * Math.cos(a), y: arc.center.y + arc.radius * Math.sin(a) });
  }
  return points;
}

function sortPoints(points: ReadonlyArray<Point2D>): ReadonlyArray<Point2D> {
  return [...points].sort((a, b) => a.x - b.x || a.y - b.y);
}

describe("serializeCadDocumentToDxf (round-trip)", () => {
  it("preserva linha, circulo e texto com Y invertido", () => {
    const doc = roundTrip([
      { id: "l1", layerId: "0", type: "line", start: { x: 1, y: 2 }, end: { x: 4, y: 6 } },
      { id: "c1", layerId: "0", type: "circle", center: { x: 5, y: -3 }, radius: 3 },
      { id: "t1", layerId: "0", type: "text", position: { x: 2, y: 7 }, content: "ABC", height: 2.5 }
    ]);

    const line = doc.entities.find((e) => e.type === "line");
    expect(line).toBeDefined();
    if (line?.type === "line") {
      near(line.start, 1, 2);
      near(line.end, 4, 6);
    }

    const circle = doc.entities.find((e) => e.type === "circle");
    expect(circle).toBeDefined();
    if (circle?.type === "circle") {
      near(circle.center, 5, -3);
      expect(circle.radius).toBeCloseTo(3, 6);
    }

    const text = doc.entities.find((e) => e.type === "text");
    expect(text).toBeDefined();
    if (text?.type === "text") {
      expect(text.content).toBe("ABC");
      near(text.position, 2, 7, 4);
      expect(text.height).toBeCloseTo(2.5, 6);
    }
  });

  it("preserva a geometria do arco (horario e anti-horario)", () => {
    for (const clockwise of [false, true]) {
      const original: ArcEntity = {
        id: "a1",
        layerId: "0",
        type: "arc",
        center: { x: 2, y: -1 },
        radius: 5,
        startAngle: 0.3,
        endAngle: 1.9,
        clockwise
      };
      const doc = roundTrip([original]);
      const arc = doc.entities.find((e) => e.type === "arc");
      expect(arc).toBeDefined();
      if (arc?.type === "arc") {
        expect(arc.center.x).toBeCloseTo(2, 6);
        expect(arc.center.y).toBeCloseTo(-1, 6);
        expect(arc.radius).toBeCloseTo(5, 6);
        // Os conjuntos de pontos amostrados devem coincidir (independe da direcao/parametrizacao).
        const a = sortPoints(arcPoints(original, 16));
        const b = sortPoints(arcPoints(arc, 16));
        expect(b.length).toBe(a.length);
        for (let i = 0; i < a.length; i += 1) {
          near(b[i]!, a[i]!.x, a[i]!.y, 5);
        }
      }
    }
  });

  it("exporta retangulo e polyline como POLYLINE fechada/aberta", () => {
    const doc = roundTrip([
      { id: "r1", layerId: "0", type: "rectangle", x: 0, y: 0, width: 10, height: 4 },
      { id: "p1", layerId: "0", type: "polyline", points: [{ x: 0, y: 0 }, { x: 3, y: 1 }, { x: 6, y: -2 }], closed: false }
    ]);

    const polylines = doc.entities.filter((e) => e.type === "polyline");
    expect(polylines.length).toBe(2);

    const open = polylines.find((e) => e.type === "polyline" && !e.closed);
    expect(open).toBeDefined();
    if (open?.type === "polyline") {
      expect(open.points.length).toBe(3);
      near(open.points[0]!, 0, 0);
      near(open.points[2]!, 6, -2);
    }

    const closed = polylines.find((e) => e.type === "polyline" && e.closed);
    expect(closed).toBeDefined();
    if (closed?.type === "polyline") {
      expect(closed.points.length).toBe(4);
      const xs = sortPoints(closed.points);
      near(xs[0]!, 0, 0);
      near(xs[3]!, 10, 4);
    }
  });
});

const baseDocument = (entities: ReadonlyArray<CadEntity>): CadDocument => ({ ...parseDxfDocument(EMPTY_DXF), entities });

function dimension(dimensionType: DimensionEntity["dimensionType"], definition: DimensionEntity["definition"], extra: Partial<DimensionEntity> = {}): DimensionEntity {
  return { id: `dim_${dimensionType}`, layerId: "0", type: "dimension", dimensionType, definition, ...extra };
}

// Le os pares codigo/valor de cada registro do tipo pedido.
function records(dxf: string, type: string): ReadonlyArray<Map<number, string>> {
  const lines = dxf.split("\n");
  const found: Map<number, string>[] = [];
  let current: Map<number, string> | null = null;
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i]);
    const value = lines[i + 1]!;
    if (code === 0) {
      current = value === type ? new Map() : null;
      if (current !== null) found.push(current);
    } else if (current !== null) {
      current.set(code, value);
    }
  }
  return found;
}

const linear = dimension("linear", { firstPoint: { x: 0, y: 0 }, secondPoint: { x: 100, y: 0 }, dimensionLinePoint: { x: 50, y: -20 }, orientation: "auto" });
const vertical = dimension("linear", { firstPoint: { x: 0, y: 0 }, secondPoint: { x: 30, y: 40 }, dimensionLinePoint: { x: 60, y: 20 }, orientation: "vertical" });
const aligned = dimension("aligned", { firstPoint: { x: 0, y: 0 }, secondPoint: { x: 30, y: 40 }, dimensionLinePoint: { x: 40, y: 0 } });
const radius = dimension("radius", { center: { x: 10, y: 10 }, radius: 5, leaderEndPoint: { x: 30, y: 10 } });
const diameter = dimension("diameter", { center: { x: 10, y: 10 }, radius: 5, leaderEndPoint: { x: 10, y: -20 } });
const angular = dimension("angular", { vertex: { x: 0, y: 0 }, firstPoint: { x: 50, y: 0 }, secondPoint: { x: 0, y: 50 }, arcPoint: { x: 20, y: 20 } });

describe("serializeCadDocumentToDxf (cotas)", () => {
  it("grava uma DIMENSION por cota, cada uma com o seu bloco anonimo e tipo", () => {
    const dxf = serializeCadDocumentToDxf(baseDocument([linear, vertical, aligned, radius, diameter, angular]));
    const dimensions = records(dxf, "DIMENSION");

    expect(dimensions.map((r) => r.get(2))).toEqual(["*D1", "*D2", "*D3", "*D4", "*D5", "*D6"]);
    expect(records(dxf, "BLOCK").map((r) => r.get(2))).toEqual(["*D1", "*D2", "*D3", "*D4", "*D5", "*D6"]);
    expect(dimensions.map((r) => r.get(70))).toEqual(["0", "0", "1", "132", "131", "5"]);
    // Linear: origens das extensoes, linha de cota junto a segunda (Y invertido) e orientacao.
    expect([13, 23, 14, 24, 10, 20, 50].map((c) => dimensions[0]!.get(c))).toEqual(["0", "0", "100", "0", "100", "20", "0"]);
    expect(dimensions[1]!.get(50)).toBe("90");
    // Raio: centro e ponto sobre o circulo. Diametro: os dois extremos da corda.
    expect([10, 20, 15, 25].map((c) => dimensions[3]!.get(c))).toEqual(["10", "-10", "15", "-10"]);
    expect([15, 25, 10, 20].map((c) => dimensions[4]!.get(c))).toEqual(["10", "-15", "10", "-5"]);
    // Sem sobrescrita a medida fica a cargo do CAD de destino.
    expect(dimensions.every((r) => r.get(1) === undefined)).toBe(true);
  });

  it("reimporta cada cota como cota editável, com os mesmos pontos e o mesmo desenho", () => {
    const original = baseDocument([linear, vertical, aligned, radius, diameter, angular]);
    const imported = parseDxfDocument(serializeCadDocumentToDxf(original));

    expect(imported.entities.every((entity) => entity.type === "dimension")).toBe(true);
    expect(imported.entities).toHaveLength(6);
    // Os blocos anônimos (*Dn) deixam de existir: a cota é redesenhada pelo kernel.
    expect(imported.blocks ?? []).toHaveLength(0);

    imported.entities.forEach((entity, index) => {
      const source = original.entities[index] as DimensionEntity;
      const back = entity as DimensionEntity;
      expect(back.dimensionType).toBe(source.dimensionType);

      // O ponto da linha de cota volta como o início dela (qualquer ponto da linha vale): o desenho é que precisa coincidir.
      for (const [key, value] of Object.entries(source.definition).filter(([name]) => name !== "dimensionLinePoint")) {
        const found = (back.definition as Record<string, unknown>)[key];

        if (typeof value === "object" && value !== null) {
          near(found as Point2D, (value as Point2D).x, (value as Point2D).y, 5);
        } else if (typeof value === "number") {
          expect(found as number).toBeCloseTo(value, 5);
        }
      }

      const before = buildDimensionExport(original, source)!;
      const after = buildDimensionExport(imported, back)!;
      expect(after.text.content).toBe(before.text.content);
      expect(JSON.stringify(after.primitives, (_, v) => (typeof v === "number" ? Math.round(v * 1e4) / 1e4 + 0 : v))).toBe(
        JSON.stringify(before.primitives, (_, v) => (typeof v === "number" ? Math.round(v * 1e4) / 1e4 + 0 : v))
      );
      near(after.textPosition, before.textPosition.x, before.textPosition.y, 4);
    });
  });

  it("guarda o texto digitado e o estilo da cota, e usa o valor medido quando o texto é o calculado", () => {
    const override = dimension("aligned", aligned.definition, { textOverride: "Vão <> livre" });
    const imported = parseDxfDocument(serializeCadDocumentToDxf(baseDocument([override, linear])));
    const [first, second] = imported.entities as DimensionEntity[];

    expect(first!.textOverride).toBe("Vão 50.00 mm livre");
    expect(second!.textOverride).toBeUndefined();
    // O estilo "Standard" do arquivo mantém o tamanho do texto da tela (12), apesar do DIMTXT ser a altura das maiúsculas.
    expect(imported.dimensionStyles.find((style) => style.id === "dimstyle_standard")?.textHeight).toBeCloseTo(12, 5);
  });

  it("usa os codigos %%c e %%d, mantem os acentos e grava o estilo", () => {
    const override = dimension("aligned", aligned.definition, { textOverride: "Vão <> livre ≥" });
    const dxf = serializeCadDocumentToDxf(baseDocument([diameter, angular, override]));
    const texts = records(dxf, "TEXT").map((r) => r.get(1));

    expect(texts).toEqual(["%%c 10.00 mm", "90.00%%d", "Vão <> livre \\U+2265"]);
    expect(records(dxf, "DIMENSION")[2]!.get(1)).toBe("Vão <> livre \\U+2265");
    expect(records(dxf, "DIMSTYLE")).toHaveLength(1);
    // Altura das maiusculas equivalente ao corpo 12 da tela, na mesma fonte.
    expect(records(dxf, "DIMSTYLE")[0]!.get(140)).toBe("8.592");
    expect(records(dxf, "TEXT").map((r) => [r.get(40), r.get(7)])).toContainEqual(["8.592", "CADWEB_ARIAL"]);
    expect(records(dxf, "STYLE")[0]!.get(3)).toBe("arial.ttf");
    // Gravado em ANSI_1252, o arquivo volta com os acentos pela leitura normal do importador.
    expect(dxf).toContain("$DWGCODEPAGE\n3\nANSI_1252");
    const bytes = encodeDxfBytes(dxf);
    expect(bytes).toHaveLength(dxf.length);
    expect(decodeDxfBytes(bytes)).toBe(dxf);
  });
});

describe("serializeCadDocumentToDxf (texto, camadas e cores)", () => {
  it("leva as cores do estilo de cota para as linhas e para o texto", () => {
    const colored = dimension("aligned", aligned.definition, { styleOverride: { lineColor: "#ff0000", textColor: "#ffff00" } });
    const dxf = serializeCadDocumentToDxf(baseDocument([colored]));

    expect(records(dxf, "LINE").every((r) => r.get(62) === "1")).toBe(true);
    expect(records(dxf, "TEXT")[0]!.get(62)).toBe("2");
    expect(records(dxf, "DIMENSION")[0]!.get(62)).toBe("1");
    expect([176, 177, 178].map((c) => records(dxf, "DIMSTYLE")[0]!.get(c))).toEqual(["1", "1", "2"]);
  });

  it("mantem a altura do texto ao exportar, reimportar e exportar de novo", () => {
    const first = serializeCadDocumentToDxf(baseDocument([linear, { id: "t", layerId: "0", type: "text", position: { x: 0, y: 0 }, content: "A", height: 12 }]));
    const second = serializeCadDocumentToDxf(parseDxfDocument(first));
    const heights = (dxf: string) => records(dxf, "TEXT").map((r) => r.get(40));

    expect(heights(second).sort()).toEqual(heights(first).sort());
  });

  it("declara todo estilo de texto usado, tambem o de dentro de blocos", () => {
    const text: CadEntity = { id: "t", layerId: "0", type: "text", position: { x: 0, y: 0 }, content: "A", height: 5, fontFamily: "Courier New" };
    const dxf = serializeCadDocumentToDxf({
      ...baseDocument([{ id: "b", layerId: "0", type: "block", blockName: "CARIMBO", position: { x: 0, y: 0 } }]),
      blocks: [{ name: "CARIMBO", basePoint: { x: 0, y: 0 }, entities: [text] }]
    });

    expect(records(dxf, "STYLE").map((r) => [r.get(2), r.get(3)])).toEqual([["CADWEB_COURIER_NEW", "cour.ttf"]]);
    expect(records(dxf, "TEXT")[0]!.get(7)).toBe("CADWEB_COURIER_NEW");
  });

  it("respeita o alinhamento e gira as linhas seguintes para o lado certo", () => {
    const dxf = serializeCadDocumentToDxf(
      baseDocument([
        { id: "c", layerId: "0", type: "text", position: { x: 100, y: 0 }, content: "meio", height: 10, horizontalAlign: "center" },
        { id: "r", layerId: "0", type: "text", position: { x: 0, y: 0 }, content: "A\r\nB", height: 10, rotation: Math.PI / 2 }
      ])
    );
    const texts = records(dxf, "TEXT");

    expect([72, 11, 21].map((c) => texts[0]!.get(c))).toEqual(["1", "100", "0"]);
    expect(texts.slice(1).map((r) => r.get(1))).toEqual(["A", "B"]);
    // Girado 90 graus no mundo, a linha seguinte fica a esquerda (x negativo), 1,4 altura adiante.
    expect(Number(texts[2]!.get(10))).toBeCloseTo(-14, 6);
  });

  it("preserva camadas ocultas e travadas e nao funde nomes com acento", () => {
    const layer = (id: string, name: string, extra: Partial<CadDocument["layers"][number]> = {}) =>
      ({ id, name, color: "#ff0000", visible: true, locked: false, order: 0, ...extra });
    const doc = parseDxfDocument(
      serializeCadDocumentToDxf({
        ...baseDocument([]),
        layers: [layer("a", "Elétrica", { visible: false }), layer("b", "Eletrica", { locked: true })]
      })
    );
    const byName = new Map(doc.layers.map((item) => [item.name, item]));

    expect(byName.get("Eletrica")?.visible).toBe(false);
    expect(byName.get("Eletrica_2")?.locked).toBe(true);
  });
});

describe("serializeCadDocumentToDxf (cotas dentro de blocos)", () => {
  const doc = (): CadDocument => ({
    ...baseDocument([{ id: "b", layerId: "0", type: "block", blockName: "CHAPA", position: { x: 0, y: 0 }, scaleX: 2, scaleY: 2 }]),
    blocks: [{ name: "CHAPA", basePoint: { x: 0, y: 0 }, entities: [dimension("linear", linear.type === "dimension" ? linear.definition : ({} as never), { styleOverride: { arrowType: "arrow" } })] }]
  });

  it("exporta o desenho da cota com as setas preenchidas e o valor da definicao", () => {
    const dxf = serializeCadDocumentToDxf(doc());

    expect(records(dxf, "SOLID")).toHaveLength(2);
    expect(records(dxf, "TEXT").map((r) => [r.get(1), r.get(7)])).toEqual([[expect.stringContaining("mm"), "CADWEB_ARIAL"]]);
    expect(records(dxf, "STYLE").map((r) => r.get(2))).toEqual(["CADWEB_ARIAL"]);
  });

  it("preenche as setas tambem no SVG", () => {
    // No SVG cada camada vira um grupo: a entidade precisa estar numa camada do desenho.
    const drawing = doc();
    const svg = serializeCadDocumentToSvg({ ...drawing, entities: drawing.entities.map((entity) => ({ ...entity, layerId: drawing.layers[0]!.id })) });
    expect(svg.match(/<polygon [^>]*fill="currentColor"/g)).toHaveLength(2);
  });
});

describe("hachura no DXF R12", () => {
  it("sai como contornos fechados e linhas do padrão (o R12 não tem HATCH)", () => {
    const hatch = {
      id: "h", layerId: "layer_0", type: "hatch", fill: "pattern",
      loops: [{ points: [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 30 }, { x: 0, y: 30 }] }],
      pattern: { name: "ANSI31", scale: 1, angle: 0 }
    } as CadEntity;
    const text = serializeCadDocumentToDxf({ ...createEmptyDocument("r12h"), entities: [hatch] });
    const back = parseDxfDocument(text);

    expect(text).not.toContain("HATCH");
    expect(back.entities.filter((entity) => entity.type === "polyline")).toHaveLength(1);
    expect(back.entities.filter((entity) => entity.type === "line").length).toBeGreaterThan(5);
  });
});

describe("fidelidade do texto no DXF R12", () => {
  it("largura, inclinação e sublinhado voltam", () => {
    const doc = roundTrip([{ id: "t", layerId: "layer_0", type: "text", position: { x: 0, y: 0 }, content: "Olá", height: 4, widthFactor: 0.7, oblique: 10, underline: true } as CadEntity]);

    expect(doc.entities[0]).toMatchObject({ widthFactor: 0.7, oblique: 10, underline: true, content: "Olá" });
  });
});
