import { buildDimensionExport } from "./dxfDimension";
import {
  createEmptyDocument,
  expandBlockReference,
  type BlockReferenceEntity,
  type CadDocument,
  type CadEntity
} from "@cad-web/cad-core";
import { evaluateBezierChain, nearestOnBezierChain } from "@cad-web/cad-geometry";
import { describe, expect, it } from "vitest";
import { lineweightToThickness, thicknessToLineweight } from "./dxfLineweight";
import { createDxfExport, parseDxfDocument, parseDxfDocumentWithReport, serializeCadDocumentToDxfModern } from "./index";

const near = (value: number, expected: number, digits = 6) => expect(value).toBeCloseTo(expected, digits);

function documentWith(entities: ReadonlyArray<CadEntity>, extra: Partial<CadDocument> = {}): CadDocument {
  return { ...createEmptyDocument("export_test"), ...extra, entities };
}

type Pair = readonly [number, string];

// Lê o DXF gerado como pares (código, valor), para checar a estrutura sem passar pelo importador.
function pairsOf(text: string): ReadonlyArray<Pair> {
  const lines = text.split(/\r\n/);
  const result: Pair[] = [];

  for (let index = 0; index + 1 < lines.length; index += 2) {
    result.push([Number(lines[index]!.trim()), lines[index + 1]!]);
  }

  return result;
}

function roundTrip(entities: ReadonlyArray<CadEntity>, extra: Partial<CadDocument> = {}, options: Parameters<typeof serializeCadDocumentToDxfModern>[1] = {}) {
  const document = documentWith(entities, extra);
  const text = serializeCadDocumentToDxfModern(document, options);
  return { text, ...parseDxfDocumentWithReport(text) };
}

const line = (id: string, x1: number, y1: number, x2: number, y2: number, extra: Partial<CadEntity> = {}): CadEntity =>
  ({ id, layerId: "layer_0", type: "line", start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, ...extra }) as CadEntity;

describe("estrutura do arquivo DXF exportado", () => {
  it("grava as seções na ordem, termina em EOF e usa CRLF", () => {
    const text = serializeCadDocumentToDxfModern(documentWith([line("a", 0, 0, 10, 0)]));
    const pairs = pairsOf(text);
    const names = pairs.filter(([code], index) => code === 2 && pairs[index - 1]?.[1] === "SECTION").map(([, value]) => value);

    expect(text.endsWith(`0\r\nEOF\r\n`)).toBe(true);
    expect(names.indexOf("HEADER")).toBeLessThan(names.indexOf("CLASSES"));
    expect(names.indexOf("CLASSES")).toBeLessThan(names.indexOf("TABLES"));
    expect(names.indexOf("TABLES")).toBeLessThan(names.indexOf("BLOCKS"));
    expect(names.indexOf("BLOCKS")).toBeLessThan(names.indexOf("ENTITIES"));
    expect(names.indexOf("ENTITIES")).toBeLessThan(names.indexOf("OBJECTS"));
  });

  it("declara a versão pedida (R2018 por padrão, R2000 opcional)", () => {
    const document = documentWith([line("a", 0, 0, 1, 1)]);

    expect(serializeCadDocumentToDxfModern(document)).toContain("$ACADVER\r\n  1\r\nAC1032".replace("  1", "1"));
    expect(serializeCadDocumentToDxfModern(document, { version: "R2000" })).toContain("AC1015");
  });

  it("não repete handles e deixa o $HANDSEED acima do maior handle", () => {
    const entities: CadEntity[] = Array.from({ length: 50 }, (_unused, index) => line(`l${index}`, index, 0, index, 10));
    const pairs = pairsOf(serializeCadDocumentToDxfModern(documentWith(entities)));
    const handles = pairs.filter(([code]) => code === 5 || code === 105).map(([, value]) => value.trim());
    const seedIndex = pairs.findIndex(([code, value]) => code === 9 && value === "$HANDSEED");
    const seed = parseInt(pairs[seedIndex + 1]![1], 16);

    // O HEADER traz o $HANDSEED, que não é um handle de objeto.
    const objectHandles = handles.filter((_handle, index) => index !== handles.indexOf(pairs[seedIndex + 1]![1].trim()));
    expect(new Set(objectHandles).size).toBe(objectHandles.length);
    expect(Math.max(...objectHandles.map((handle) => parseInt(handle, 16)))).toBeLessThan(seed);
  });

  it("cada entidade do espaço modelo aponta (330) o registro *Model_Space", () => {
    const pairs = pairsOf(serializeCadDocumentToDxfModern(documentWith([line("a", 0, 0, 1, 1), line("b", 1, 1, 2, 2)])));
    const recordIndex = pairs.findIndex(([code, value], index) => code === 0 && value === "BLOCK_RECORD" && pairs[index + 5]?.[1] === "*Model_Space");
    const modelHandle = pairs[recordIndex + 1]![1];
    const start = pairs.findIndex(([code, value]) => code === 2 && value === "ENTITIES");
    const end = pairs.findIndex(([code, value], index) => index > start && code === 0 && value === "ENDSEC");
    // Depois das entidades do modelo vêm as do espaço papel (a janela principal do layout), com outro dono.
    const paperStart = pairs.findIndex(([code, value], index) => index > start && code === 0 && value === "VIEWPORT");
    const owners = pairs.slice(start, Math.min(end, paperStart === -1 ? end : paperStart)).filter(([code]) => code === 330).map(([, value]) => value);

    expect(recordIndex).toBeGreaterThan(-1);
    expect(owners).toEqual([modelHandle, modelHandle]);
  });

  it("grava a unidade de trabalho como $INSUNITS e divide a geometria por ela", () => {
    const { document, text } = roundTrip([line("a", 0, 0, 5000, 2000)], { displayUnit: "m" });

    expect(text).toContain("$INSUNITS");
    expect(pairsOf(text).find(([code, value], index, all) => code === 70 && all[index - 1]?.[1] === "$INSUNITS" && value === "6")).toBeDefined();
    // Reimportado: volta para mm e a unidade de trabalho continua em metros.
    const imported = document.entities[0] as Extract<CadEntity, { type: "line" }>;
    near(imported.end.x, 5000);
    near(imported.end.y, 2000);
    expect(document.displayUnit).toBe("m");
    // No arquivo, 5000 mm = 5 m.
    expect(text).toContain("\r\n5.0\r\n");
  });

  it("aceita escolher a unidade de saída", () => {
    const text = serializeCadDocumentToDxfModern(documentWith([line("a", 0, 0, 1000, 0)]), { unit: "cm" });
    const imported = parseDxfDocument(text).entities[0] as Extract<CadEntity, { type: "line" }>;

    near(imported.end.x, 1000);
    expect(pairsOf(text).some(([code, value]) => code === 11 && value === "100.0")).toBe(true);
  });
});

describe("ida e volta das entidades", () => {
  it("linha, círculo e arco, com Y para cima e ângulos visuais", () => {
    const { document, report } = roundTrip([
      line("l", 1, 2, 4, 6),
      { id: "c", layerId: "layer_0", type: "circle", center: { x: 5, y: -5 }, radius: 3 },
      // Arco horário no mundo de 0 a 90°: visualmente de 270° a 360° (abaixo e à direita do centro).
      { id: "a", layerId: "layer_0", type: "arc", center: { x: 0, y: 0 }, radius: 10, startAngle: 0, endAngle: Math.PI / 2, clockwise: true }
    ]);

    expect(report.entities).toBe(3);
    const [lineEntity, circle, arc] = document.entities as [Extract<CadEntity, { type: "line" }>, Extract<CadEntity, { type: "circle" }>, Extract<CadEntity, { type: "arc" }>];
    near(lineEntity.start.x, 1); near(lineEntity.start.y, 2); near(lineEntity.end.x, 4); near(lineEntity.end.y, 6);
    near(circle.center.x, 5); near(circle.center.y, -5); near(circle.radius, 3);
    near(arc.radius, 10);
    // Mesmo trecho do arco: o ponto médio do arco reimportado cai em 45° abaixo/à direita (Y do mundo para baixo).
    const mid = (a: typeof arc) => {
      const sweep = a.clockwise ? ((a.endAngle - a.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) : -(((a.startAngle - a.endAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI));
      const angle = a.startAngle + sweep / 2;
      return { x: a.center.x + a.radius * Math.cos(angle), y: a.center.y + a.radius * Math.sin(angle) };
    };
    near(mid(arc).x, 10 * Math.cos(Math.PI / 4), 5);
    near(mid(arc).y, 10 * Math.sin(Math.PI / 4), 5);
  });

  it("arco de 360° vira círculo", () => {
    const { document } = roundTrip([{ id: "a", layerId: "layer_0", type: "arc", center: { x: 0, y: 0 }, radius: 4, startAngle: 1, endAngle: 1 + 2 * Math.PI, clockwise: false }]);
    expect(document.entities[0]!.type).toBe("circle");
  });

  it("elipse inteira, de eixo maior horizontal ou vertical, e arco de elipse", () => {
    const { document } = roundTrip([
      { id: "e1", layerId: "layer_0", type: "ellipse", center: { x: 10, y: 20 }, radiusX: 8, radiusY: 3, rotation: 0.3 },
      { id: "e2", layerId: "layer_0", type: "ellipse", center: { x: 10, y: 20 }, radiusX: 3, radiusY: 8, rotation: 0.3 },
      { id: "e3", layerId: "layer_0", type: "ellipse", center: { x: 0, y: 0 }, radiusX: 6, radiusY: 2, rotation: -0.4, startAngle: 0.5, endAngle: 2.2 },
      { id: "e4", layerId: "layer_0", type: "ellipse", center: { x: 0, y: 0 }, radiusX: 2, radiusY: 6, rotation: -0.4, startAngle: 0.5, endAngle: 2.2 }
    ]);
    const [full, swappedFull, arc, swappedArc] = document.entities as Array<Extract<CadEntity, { type: "ellipse" }>>;
    const pointAt = (e: typeof full, t: number) => {
      const lx = e.radiusX * Math.cos(t);
      const ly = e.radiusY * Math.sin(t);
      return { x: e.center.x + lx * Math.cos(e.rotation) - ly * Math.sin(e.rotation), y: e.center.y + lx * Math.sin(e.rotation) + ly * Math.cos(e.rotation) };
    };
    const original = (cx: number, cy: number, rx: number, ry: number, rotation: number, t: number) => {
      const lx = rx * Math.cos(t);
      const ly = ry * Math.sin(t);
      return { x: cx + lx * Math.cos(rotation) - ly * Math.sin(rotation), y: cy + lx * Math.sin(rotation) + ly * Math.cos(rotation) };
    };
    const onCurve = (e: typeof full, p: { x: number; y: number }) => {
      // Distância algébrica ao contorno no referencial da elipse.
      const dx = p.x - e.center.x;
      const dy = p.y - e.center.y;
      const lx = dx * Math.cos(e.rotation) + dy * Math.sin(e.rotation);
      const ly = -dx * Math.sin(e.rotation) + dy * Math.cos(e.rotation);
      return (lx / e.radiusX) ** 2 + (ly / e.radiusY) ** 2;
    };

    expect(full!.startAngle).toBeUndefined();
    // Pontos do original continuam sobre a elipse reimportada (que pode ter girado 90° e trocado os eixos).
    for (const t of [0, 0.7, 2, 4]) {
      near(onCurve(full!, original(10, 20, 8, 3, 0.3, t)), 1, 6);
      near(onCurve(swappedFull!, original(10, 20, 3, 8, 0.3, t)), 1, 6);
    }

    // Extremos do arco: os pontos nos parâmetros inicial e final coincidem (a menos da ordem das pontas).
    const ends = (e: typeof arc) => [pointAt(e, e.startAngle!), pointAt(e, e.endAngle!)];
    const expectEnds = (e: typeof arc, rx: number, ry: number) => {
      const expected = [original(0, 0, rx, ry, -0.4, 0.5), original(0, 0, rx, ry, -0.4, 2.2)];
      const got = ends(e);
      const matches = expected.every((point) => got.some((other) => Math.hypot(other.x - point.x, other.y - point.y) < 1e-6));
      expect(matches).toBe(true);
      // O ponto médio do arco original continua sobre o arco reimportado.
      const middle = original(0, 0, rx, ry, -0.4, 1.35);
      near(onCurve(e, middle), 1, 6);
    };
    expectEnds(arc!, 6, 2);
    expectEnds(swappedArc!, 2, 6);
  });

  it("polyline aberta e fechada, e retângulo girado", () => {
    const { document } = roundTrip([
      { id: "p", layerId: "layer_0", type: "polyline", points: [{ x: 0, y: 0 }, { x: 10, y: -5 }, { x: 20, y: 8 }], closed: false },
      { id: "q", layerId: "layer_0", type: "polyline", points: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }], closed: true },
      { id: "r", layerId: "layer_0", type: "rectangle", x: 10, y: 10, width: 6, height: 2, rotation: Math.PI / 2 }
    ]);
    const [open, closed, rectangle] = document.entities as Array<Extract<CadEntity, { type: "polyline" }>>;

    expect(open!.closed).toBe(false);
    expect(open!.points).toHaveLength(3);
    near(open!.points[1]!.x, 10); near(open!.points[1]!.y, -5);
    expect(closed!.closed).toBe(true);
    // Retângulo em (10,10) girado 90° (mundo): largura vai para baixo, altura para a esquerda.
    expect(rectangle!.closed).toBe(true);
    const expected = [[10, 10], [10, 16], [8, 16], [8, 10]];
    rectangle!.points.forEach((point, index) => { near(point.x, expected[index]![0]!, 6); near(point.y, expected[index]![1]!, 6); });
  });

  it("spline: a curva reimportada coincide com a cadeia de Béziers original", () => {
    const control = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 12 }, { x: 30, y: 12 }, { x: 40, y: 12 }, { x: 50, y: 0 }, { x: 60, y: 0 }];
    const { document } = roundTrip([{ id: "s", layerId: "layer_0", type: "spline", closed: false, controlPoints: control }]);
    const imported = document.entities[0] as Extract<CadEntity, { type: "spline" }>;

    expect(imported.type).toBe("spline");
    for (let u = 0; u <= 2; u += 0.25) {
      const point = evaluateBezierChain(control, u);
      expect(nearestOnBezierChain(imported.controlPoints, point).distance).toBeLessThan(0.05);
    }
  });

  it("spline fechada continua fechada", () => {
    const control = [{ x: 0, y: 0 }, { x: 10, y: -10 }, { x: 20, y: -10 }, { x: 30, y: 0 }, { x: 20, y: 10 }, { x: 10, y: 10 }, { x: 0, y: 0 }];
    const { document } = roundTrip([{ id: "s", layerId: "layer_0", type: "spline", closed: true, controlPoints: control }]);

    expect((document.entities[0] as Extract<CadEntity, { type: "spline" }>).closed).toBe(true);
  });

  it("texto de uma linha: altura, rotação, alinhamento e acentos", () => {
    const { document } = roundTrip([
      { id: "t", layerId: "layer_0", type: "text", position: { x: 5, y: 7 }, content: "Pilar P1 — 50% ø", height: 4, rotation: 0.5, horizontalAlign: "center", verticalAlign: "middle" }
    ]);
    const text = document.entities[0] as Extract<CadEntity, { type: "text" }>;

    expect(text.content).toBe("Pilar P1 — 50% ø");
    near(text.height, 4);
    // O importador não normaliza o ângulo: 0,5 rad e 0,5 − 2π são a mesma direção.
    near(Math.cos(text.rotation ?? 0), Math.cos(0.5), 6);
    near(Math.sin(text.rotation ?? 0), Math.sin(0.5), 6);
    expect(text.horizontalAlign).toBe("center");
    expect(text.verticalAlign).toBe("middle");
    near(text.position.x, 5); near(text.position.y, 7);
  });

  it("texto de várias linhas vira MTEXT e volta com as quebras", () => {
    const { document, text } = roundTrip([
      { id: "t", layerId: "layer_0", type: "text", position: { x: 0, y: 0 }, content: "Linha 1\nLinha {2}\\fim", height: 3, verticalAlign: "top" }
    ]);
    const imported = document.entities[0] as Extract<CadEntity, { type: "text" }>;

    expect(pairsOf(text).some(([code, value]) => code === 0 && value === "MTEXT")).toBe(true);
    expect(imported.content).toBe("Linha 1\nLinha {2}\\fim");
    expect(imported.verticalAlign).toBe("top");
  });

  it("o arquivo leva a altura das maiúsculas e o espaçamento entre linhas volta igual", () => {
    const { document, text } = roundTrip([
      { id: "a", layerId: "layer_0", type: "text", position: { x: 0, y: 0 }, content: "uma", height: 10 },
      { id: "b", layerId: "layer_0", type: "text", position: { x: 0, y: 40 }, content: "um\ndois", height: 10, lineSpacing: 1.2 },
      { id: "c", layerId: "layer_0", type: "text", position: { x: 0, y: 80 }, content: "um\ndois", height: 10 }
    ]);
    const pairs = pairsOf(text);
    const heights = pairs.flatMap(([code, value], index) => code === 0 && (value === "TEXT" || value === "MTEXT") ? [Number(pairs.slice(index + 1).find(([next]) => next === 40)![1])] : []);
    const imported = document.entities as ReadonlyArray<Extract<CadEntity, { type: "text" }>>;

    expect(heights).toHaveLength(3);
    heights.forEach((value) => expect(value).toBeCloseTo(7.16));
    imported.forEach((entity) => near(entity.height, 10));
    near(imported[1]!.lineSpacing!, 1.2);
    near(imported[2]!.lineSpacing!, 1.4);
  });

  it("a altura do texto do estilo de cota não cresce na ida e volta", () => {
    const { document } = roundTrip([{ id: "t", layerId: "layer_0", type: "text", position: { x: 0, y: 0 }, content: "A", height: 2 }]);
    const again = parseDxfDocument(serializeCadDocumentToDxfModern(document));

    for (const style of again.dimensionStyles) {
      near(style.textHeight, document.dimensionStyles.find((candidate) => candidate.name === style.name)!.textHeight);
    }
  });

  it("texto longo é dividido em pedaços de até 250 caracteres", () => {
    const content = `${"abcdefghij".repeat(60)}\nfim`;
    const { document, text } = roundTrip([{ id: "t", layerId: "layer_0", type: "text", position: { x: 0, y: 0 }, content, height: 2 }]);

    expect(pairsOf(text).filter(([code]) => code === 3).every(([, value]) => value.length <= 250)).toBe(true);
    expect((document.entities[0] as Extract<CadEntity, { type: "text" }>).content).toBe(content);
  });

  it("cor ACI exata, cor verdadeira e tipos de linha", () => {
    const { document } = roundTrip([
      line("a", 0, 0, 1, 0, { color: "#ff0000" }),
      line("b", 0, 1, 1, 1, { color: "#123456" }),
      line("c", 0, 2, 1, 2, { lineType: "dashed" }),
      line("d", 0, 3, 1, 3, { lineType: "dotted" })
    ]);
    const colors = document.entities.map((entity) => entity.color);
    const types = document.entities.map((entity) => entity.lineType);

    expect(colors).toEqual(["#ff0000", "#123456", undefined, undefined]);
    expect(types).toEqual([undefined, undefined, "dashed", "dotted"]);
  });
});

describe("camadas", () => {
  it("preserva nome, cor, visibilidade e bloqueio; layer_0 vira a camada 0", () => {
    const base = createEmptyDocument("x");
    const { document } = roundTrip(
      [line("a", 0, 0, 1, 1), line("b", 0, 0, 1, 1, { layerId: "estr" } as Partial<CadEntity>)],
      {
        layers: [
          ...base.layers,
          { id: "estr", name: "Estrutura", color: "#ff8800", visible: true, locked: true, order: 1 },
          { id: "off", name: "Oculta", color: "#00ff00", visible: false, locked: false, order: 2 }
        ]
      }
    );
    const byName = new Map(document.layers.map((layer) => [layer.name, layer]));

    expect(byName.has("0")).toBe(true);
    expect(byName.get("Estrutura")).toMatchObject({ locked: true, visible: true });
    expect(byName.get("Oculta")).toMatchObject({ visible: false });
    expect(byName.get("Estrutura")!.color).toBe("#ff8800");
    const layerOfEntity = (index: number) => document.layers.find((layer) => layer.id === document.entities[index]!.layerId)!.name;
    expect(layerOfEntity(0)).toBe("0");
    expect(layerOfEntity(1)).toBe("Estrutura");
  });

  it("sanitiza nomes inválidos e resolve duplicados", () => {
    const base = createEmptyDocument("x");
    const { document } = roundTrip([], {
      layers: [
        ...base.layers,
        { id: "a", name: "Eixo<1>/A", color: "#ffffff", visible: true, locked: false, order: 1 },
        { id: "b", name: "eixo_1__a", color: "#ffffff", visible: true, locked: false, order: 2 }
      ]
    });
    const names = document.layers.map((layer) => layer.name);

    expect(names).not.toContain("Eixo<1>/A");
    expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(names.length);
  });

  it("R2000: o arquivo é só ASCII; nomes perdem o acento e os textos usam \\U+", () => {
    const base = createEmptyDocument("x");
    const document = documentWith(
      [
        { id: "t", layerId: "pav", type: "text", position: { x: 0, y: 0 }, content: "Pavimento São João", height: 2 } as CadEntity
      ],
      { layers: [...base.layers, { id: "pav", name: "Pavimento São", color: "#ffffff", visible: true, locked: false, order: 1 }] }
    );
    const text = serializeCadDocumentToDxfModern(document, { version: "R2000" });

    // eslint-disable-next-line no-control-regex
    expect(/^[\x00-\x7f]*$/.test(text)).toBe(true);
    expect(text).toContain("\\U+00E3");
    expect(text).toContain("Pavimento Sao");
    const imported = parseDxfDocument(text);
    expect((imported.entities[0] as Extract<CadEntity, { type: "text" }>).content).toBe("Pavimento São João");
  });

  it("R2018: mantém UTF-8 nos nomes de camada", () => {
    const base = createEmptyDocument("x");
    const document = documentWith([], { layers: [...base.layers, { id: "pav", name: "Pavimento São", color: "#ffffff", visible: true, locked: false, order: 1 }] });
    const text = serializeCadDocumentToDxfModern(document);

    expect(text).toContain("Pavimento São");
    expect(parseDxfDocument(new TextEncoder().encode(text)).layers.map((layer) => layer.name)).toContain("Pavimento São");
  });
});

describe("blocos", () => {
  const pillar = {
    name: "Pilar",
    basePoint: { x: 5, y: 5 },
    entities: [
      { id: "b1", layerId: "layer_0", type: "rectangle", x: 0, y: 0, width: 10, height: 10 },
      { id: "b2", layerId: "layer_0", type: "line", start: { x: 0, y: 0 }, end: { x: 10, y: 10 } }
    ] as CadEntity[]
  };

  it("exporta definições e referências com posição, rotação e escalas (inclusive espelhada)", () => {
    const reference: BlockReferenceEntity = { id: "r", layerId: "layer_0", type: "block", blockName: "Pilar", position: { x: 100, y: 50 }, rotation: 0.5, scaleX: 2, scaleY: -1.5 };
    const document = documentWith([reference], { blocks: [pillar] });
    const text = serializeCadDocumentToDxfModern(document);
    const imported = parseDxfDocument(text);
    const original = expandBlockReference(document.blocks, reference);
    const result = expandBlockReference(imported.blocks, imported.entities[0] as BlockReferenceEntity);

    expect(imported.blocks).toHaveLength(1);
    expect(result).toHaveLength(original.length);
    // A geometria expandida coincide: cada segmento da linha do bloco cai no mesmo lugar.
    const originalLine = original.find((entity) => entity.type === "line") as Extract<CadEntity, { type: "line" }>;
    const importedLine = result.find((entity) => entity.type === "line") as Extract<CadEntity, { type: "line" }>;
    near(importedLine.start.x, originalLine.start.x, 6); near(importedLine.start.y, originalLine.start.y, 6);
    near(importedLine.end.x, originalLine.end.x, 6); near(importedLine.end.y, originalLine.end.y, 6);
  });

  it("blocos aninhados e nomes inválidos", () => {
    const outer = { name: "Conjunto/1", basePoint: { x: 0, y: 0 }, entities: [{ id: "i", layerId: "layer_0", type: "block", blockName: "Pilar", position: { x: 0, y: 0 } }] as CadEntity[] };
    const document = documentWith([{ id: "r", layerId: "layer_0", type: "block", blockName: "Conjunto/1", position: { x: 1, y: 1 } }], { blocks: [pillar, outer] });
    const imported = parseDxfDocument(serializeCadDocumentToDxfModern(document));

    expect(imported.blocks!.map((block) => block.name).sort()).toEqual(["Conjunto_1", "Pilar"]);
    expect((imported.entities[0] as BlockReferenceEntity).blockName).toBe("Conjunto_1");
  });

  it("descarta referência a bloco inexistente e referência recursiva", () => {
    const a = { name: "A", basePoint: { x: 0, y: 0 }, entities: [{ id: "x", layerId: "layer_0", type: "block", blockName: "B", position: { x: 0, y: 0 } }] as CadEntity[] };
    const b = { name: "B", basePoint: { x: 0, y: 0 }, entities: [{ id: "y", layerId: "layer_0", type: "block", blockName: "A", position: { x: 0, y: 0 } }, line("ok", 0, 0, 1, 1)] as CadEntity[] };
    const document = documentWith([{ id: "r", layerId: "layer_0", type: "block", blockName: "Nada", position: { x: 0, y: 0 } }, line("l", 0, 0, 5, 5)], { blocks: [a, b] });
    const exporter = createDxfExport(document);
    const text = Array.from(exporter.chunks).join("");
    const report = exporter.report();

    expect(report.skipped["block (block not defined)"]).toBe(1);
    expect(report.skipped["block (recursive block)"]).toBe(2);
    expect(report.warnings.some((warning) => warning.includes("Recursive"))).toBe(true);
    expect(parseDxfDocument(text).entities).toHaveLength(1);
  });
});

describe("atributos de bloco", () => {
  const definitionEntity = (id: string, tag: string, extra: Record<string, unknown> = {}, attribute: Record<string, unknown> = {}): CadEntity =>
    ({
      id,
      layerId: "layer_0",
      type: "text",
      content: tag,
      position: { x: 0, y: 10 },
      height: 4,
      attribute: { tag, defaultValue: `padrão ${tag}`, prompt: `Informe ${tag}`, ...attribute },
      ...extra
    }) as CadEntity;
  const withAttributes = (): CadDocument =>
    documentWith(
      [
        {
          id: "ref",
          layerId: "layer_0",
          type: "block",
          blockName: "tag",
          position: { x: 100, y: 50 },
          rotation: Math.PI / 6,
          attributes: { NOME: { value: "Bomba 1" }, FIXO: { value: "ignorado" } }
        } as BlockReferenceEntity
      ],
      {
        attributeDisplay: "on",
        blocks: [
          {
            name: "tag",
            basePoint: { x: 0, y: 0 },
            entities: [
              line("moldura", 0, 0, 20, 0),
              definitionEntity("a1", "NOME", {}, { invisible: false }),
              definitionEntity("a2", "FIXO", { position: { x: 0, y: 20 } }, { constant: true, defaultValue: "fixo" })
            ]
          }
        ]
      }
    );

  it("grava ATTDEF no bloco, ATTRIB só para os não constantes e fecha com SEQEND", () => {
    const text = serializeCadDocumentToDxfModern(withAttributes());
    const types = pairsOf(text).filter(([code]) => code === 0).map(([, value]) => value);

    expect(types.filter((type) => type === "ATTDEF")).toHaveLength(2);
    expect(types.filter((type) => type === "ATTRIB")).toHaveLength(1);
    expect(types.filter((type) => type === "SEQEND")).toHaveLength(1);
    expect(types.indexOf("INSERT")).toBeLessThan(types.indexOf("ATTRIB"));
    expect(types.indexOf("ATTRIB")).toBeLessThan(types.indexOf("SEQEND"));
    // $ATTMODE 2 = mostrar todos.
    const pairs = pairsOf(text);
    expect(pairs[pairs.findIndex(([code, value]) => code === 9 && value === "$ATTMODE") + 1]).toEqual([70, "2"]);
  });

  it("o ATTRIB e o SEQEND pertencem à inserção e os handles não se repetem", () => {
    const pairs = pairsOf(serializeCadDocumentToDxfModern(withAttributes()));
    const insert = pairs.findIndex(([code, value], index) => code === 0 && value === "INSERT" && pairs[index + 1]?.[0] === 5);
    const insertHandle = pairs[insert + 1]![1];
    const owners = (type: string) => {
      const index = pairs.findIndex(([code, value]) => code === 0 && value === type);
      return pairs[index + 2]![1];
    };

    expect(owners("ATTRIB")).toBe(insertHandle);
    expect(owners("SEQEND")).toBe(insertHandle);
    const handles = pairs.filter(([code]) => code === 5).map(([, value]) => value);
    const seedIndex = pairs.findIndex(([code, value]) => code === 9 && value === "$HANDSEED");
    const seed = parseInt(pairs[seedIndex + 1]![1], 16);
    expect(Math.max(...handles.filter((handle) => handle !== pairs[seedIndex + 1]![1]).map((handle) => parseInt(handle, 16)))).toBeLessThan(seed);
  });

  it("a ida e volta mantém definições, valor, posição e modos de cada atributo", () => {
    const { document: imported } = roundTrip(withAttributes().entities, withAttributes());
    const definitions = imported.blocks?.[0]?.entities.filter((entity) => entity.type === "text" && entity.attribute !== undefined) ?? [];
    const reference = imported.entities.find((entity) => entity.type === "block") as BlockReferenceEntity;

    expect(definitions.map((entity) => (entity as { attribute: { tag: string } }).attribute.tag)).toEqual(["NOME", "FIXO"]);
    expect((definitions[1] as { attribute: { constant?: boolean } }).attribute.constant).toBe(true);
    expect((definitions[0] as { attribute: { prompt?: string } }).attribute.prompt).toBe("Informe NOME");
    expect(reference.attributes?.NOME?.value).toBe("Bomba 1");
    expect(reference.attributes?.FIXO).toBeUndefined();
  });

  it("modo invisível, verificar e predefinido vão nos flags do grupo 70", () => {
    const document = withAttributes();
    const block = document.blocks![0]!;
    const entities = block.entities.map((entity, index) =>
      index === 1 ? definitionEntity("a1", "NOME", {}, { invisible: true, verify: true, preset: true }) : entity
    );
    const text = serializeCadDocumentToDxfModern({ ...document, blocks: [{ ...block, entities }] });
    const pairs = pairsOf(text);
    const attdef = pairs.findIndex(([code, value]) => code === 0 && value === "ATTDEF");
    const flags = pairs.slice(attdef).find(([code]) => code === 70)![1];

    expect(Number(flags)).toBe(1 | 4 | 8);
  });
});

describe("cotas", () => {
  const dimensions = (): CadEntity[] => [
    { id: "d1", layerId: "layer_0", type: "dimension", dimensionType: "linear", definition: { firstPoint: { x: 0, y: 0 }, secondPoint: { x: 100, y: 0 }, dimensionLinePoint: { x: 50, y: -20 }, orientation: "horizontal" } },
    { id: "d2", layerId: "layer_0", type: "dimension", dimensionType: "linear", definition: { firstPoint: { x: 0, y: 0 }, secondPoint: { x: 0, y: 80 }, dimensionLinePoint: { x: -20, y: 40 }, orientation: "vertical" } },
    { id: "d3", layerId: "layer_0", type: "dimension", dimensionType: "aligned", definition: { firstPoint: { x: 0, y: 0 }, secondPoint: { x: 100, y: 50 }, dimensionLinePoint: { x: 40, y: 60 } } },
    { id: "d4", layerId: "layer_0", type: "dimension", dimensionType: "radius", definition: { center: { x: 50, y: 50 }, radius: 20, leaderEndPoint: { x: 80, y: 80 } } },
    { id: "d5", layerId: "layer_0", type: "dimension", dimensionType: "diameter", definition: { center: { x: 50, y: 50 }, radius: 20, leaderEndPoint: { x: 80, y: 20 } } },
    { id: "d6", layerId: "layer_0", type: "dimension", dimensionType: "angular", definition: { vertex: { x: 0, y: 0 }, firstPoint: { x: 50, y: 0 }, secondPoint: { x: 0, y: -50 }, arcPoint: { x: 30, y: -30 } } }
  ] as CadEntity[];

  it("modo nativo: DIMENSION com bloco anônimo *D e DIMSTYLE", () => {
    const text = serializeCadDocumentToDxfModern(documentWith(dimensions()));
    const pairs = pairsOf(text);
    const types = pairs.filter(([code, value], index) => code === 0 && value === "DIMENSION" && pairs[index + 1]![0] === 5).length;
    const blocks = pairs.filter(([code, value]) => code === 2 && /^\*D\d+$/.test(value));

    expect(types).toBe(6);
    // Cada bloco anônimo aparece no registro, no BLOCK e na cota.
    expect(new Set(blocks.map(([, value]) => value)).size).toBe(6);
    expect(blocks.length).toBe(6 * 3);
    expect(pairs.some(([code, value]) => code === 2 && value === "Standard") && pairs.some(([code, value]) => code === 0 && value === "DIMSTYLE")).toBe(true);
  });

  it("modo nativo: reimporta como cotas editáveis com a mesma geometria e o mesmo texto", () => {
    const original = documentWith(dimensions());
    const { document } = roundTrip(dimensions());

    expect(document.entities).toHaveLength(6);
    expect(document.entities.every((entity) => entity.type === "dimension")).toBe(true);
    expect(document.blocks ?? []).toHaveLength(0);
    const texts = document.entities.map((entity) => buildDimensionExport(document, entity as Extract<CadEntity, { type: "dimension" }>)!.text.content);

    expect(texts).toContain("100.00 mm");
    expect(texts).toContain("80.00 mm");
    expect(texts).toContain("90.00°");
    // A linha da cota horizontal fica a 20 mm do lado de fora (Y do mundo −20).
    const horizontal = buildDimensionExport(document, document.entities[0] as Extract<CadEntity, { type: "dimension" }>)!;
    const dimLine = horizontal.primitives.find((primitive) => primitive.kind === "line" && Math.abs(primitive.a.y + 20) < 1e-6 && Math.abs(primitive.b.x - 100) < 1e-6);
    expect(dimLine).toBeDefined();
    document.entities.forEach((entity, index) => {
      const before = buildDimensionExport(original, original.entities[index] as Extract<CadEntity, { type: "dimension" }>)!;
      const after = buildDimensionExport(document, entity as Extract<CadEntity, { type: "dimension" }>)!;
      expect(after.primitives).toHaveLength(before.primitives.length);
    });
  });

  it("modo exploded: nenhuma DIMENSION, só linhas, setas e texto soltos", () => {
    const { text, document } = roundTrip(dimensions(), {}, { dimensions: "exploded" });

    expect(pairsOf(text).some(([code, value]) => code === 0 && value === "DIMENSION")).toBe(false);
    expect(document.entities.some((entity) => entity.type === "line")).toBe(true);
    expect(document.entities.some((entity) => entity.type === "text")).toBe(true);
    expect(document.blocks).toBeUndefined();
  });

  it("cota com texto digitado e setas cheias", () => {
    const base = createEmptyDocument("x");
    const style = { ...base.dimensionStyles[0]!, arrowType: "arrow" as const };
    const dimension = { ...dimensions()[0]!, textOverride: "VÃO 1" } as CadEntity;
    const document = documentWith([dimension], { dimensionStyles: [style] });
    const text = serializeCadDocumentToDxfModern(document);

    expect(pairsOf(text).some(([code, value]) => code === 0 && value === "SOLID")).toBe(true);
    const imported = parseDxfDocument(text);
    const back = imported.entities[0] as Extract<CadEntity, { type: "dimension" }>;
    expect(back.type).toBe("dimension");
    expect(back.textOverride).toBe("VÃO 1");
    // As setas cheias vêm do estilo da cota (DIMTSZ = 0).
    expect(buildDimensionExport(imported, back)!.arrowType).toBe("arrow");
  });
});

describe("robustez e relatório", () => {
  it("descarta geometria inválida e conta no relatório", () => {
    const exporter = createDxfExport(documentWith([
      line("ok", 0, 0, 1, 1),
      { id: "c0", layerId: "layer_0", type: "circle", center: { x: 0, y: 0 }, radius: 0 },
      { id: "p1", layerId: "layer_0", type: "polyline", points: [{ x: 0, y: 0 }], closed: false },
      { id: "t", layerId: "layer_0", type: "text", position: { x: 0, y: 0 }, content: "   ", height: 2 },
      { id: "sp", layerId: "layer_0", type: "spline", closed: false, controlPoints: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }
    ] as CadEntity[]));
    const text = Array.from(exporter.chunks).join("");
    const report = exporter.report();

    expect(report.entities).toBe(1);
    expect(Object.values(report.skipped).reduce((total, count) => total + count, 0)).toBe(4);
    expect(parseDxfDocument(text).entities).toHaveLength(1);
  });

  it("uma cota malformada é descartada e contada, sem derrubar o arquivo", () => {
    const broken = { id: "d_bad", layerId: "layer_0", type: "dimension", dimensionType: "linear", definition: {} } as unknown as CadEntity;
    const document = documentWith([line("ok", 0, 0, 5, 5), broken]);
    const exported = createDxfExport(document, {});
    const text = [...exported.chunks].join("");

    expect(text.endsWith("EOF\r\n")).toBe(true);
    expect(exported.report().entities).toBe(1);
    expect(Object.keys(exported.report().skipped).some((reason) => reason.startsWith("dimension"))).toBe(true);
  });

  it("grava a espessura de linha como lineweight (370) e a lê de volta", () => {
    const { text, document } = roundTrip([
      line("a", 0, 0, 1, 1, { lineThickness: 2 }),
      line("b", 0, 0, 2, 2, { lineThickness: 1.4 }),
      line("c", 0, 0, 3, 3)
    ]);
    const weights = pairsOf(text).filter(([code]) => code === 370).map(([, value]) => value.trim());

    // As entidades 2 → 0,50 mm e 1,4 → 0,35 mm; a camada "0" mantém o padrão (-3).
    expect(weights).toContain("50");
    expect(weights).toContain("35");
    expect((document.entities[0] as CadEntity).lineThickness).toBe(2);
    expect((document.entities[1] as CadEntity).lineThickness).toBe(1.4);
    expect((document.entities[2] as CadEntity).lineThickness).toBeUndefined();
  });

  it("espessura fora da tabela padrão vai para o valor do AutoCAD mais próximo", () => {
    expect(thicknessToLineweight(3)).toBe(70);
    expect(thicknessToLineweight(0.2)).toBe(5);
    expect(lineweightToThickness(25)).toBeNull();
    expect(lineweightToThickness(0)).toBe(0.5);
    expect(lineweightToThickness(-1)).toBeNull();
  });

  it("documento vazio gera um DXF válido", () => {
    const { document } = roundTrip([]);
    expect(document.entities).toHaveLength(0);
  });

  it("exporta 60 mil entidades em pedaços, rápido e com ida e volta completa", () => {
    const entities: CadEntity[] = Array.from({ length: 60_000 }, (_unused, index) => line(`l${index}`, (index % 300) * 10, Math.floor(index / 300) * 10, (index % 300) * 10 + 7, Math.floor(index / 300) * 10 + 3));
    const document = documentWith(entities);
    const started = performance.now();
    const exporter = createDxfExport(document);
    const chunks = Array.from(exporter.chunks);
    const elapsed = performance.now() - started;

    expect(chunks.length).toBeGreaterThan(10);
    expect(Math.max(...chunks.map((chunk) => chunk.length))).toBeLessThan(200_000);
    expect(elapsed).toBeLessThan(5000);
    expect(exporter.report().entities).toBe(60_000);
    expect(parseDxfDocument(chunks.join("")).entities).toHaveLength(60_000);
  });
});
