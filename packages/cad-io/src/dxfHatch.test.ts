import { describe, expect, it } from "vitest";
import type { HatchEntity } from "@cad-web/cad-core";
import { flattenHatchLoop, polygonSignedArea } from "@cad-web/cad-geometry";
import { parseDxfDocumentWithReport } from "./index";

type Pair = readonly [number, string | number];

function dxf(...pairs: ReadonlyArray<Pair>): string {
  const all: ReadonlyArray<Pair> = [
    [0, "SECTION"], [2, "HEADER"], [9, "$INSUNITS"], [70, 4], [0, "ENDSEC"],
    [0, "SECTION"], [2, "ENTITIES"], ...pairs, [0, "ENDSEC"]
  ];
  return `${all.map(([code, value]) => `${String(code).padStart(3, " ")}\n${value}`).join("\n")}\n  0\nEOF\n`;
}

const area = (hatch: HatchEntity, index = 0) => Math.abs(polygonSignedArea(flattenHatchLoop(hatch.loops[index]!)));

// Cabeçalho + um laço de polyline quadrado 10×10.
const squarePath: ReadonlyArray<Pair> = [
  [91, 1],
  [92, 7], [72, 0], [73, 1], [93, 4], [10, 0], [20, 0], [10, 10], [20, 0], [10, 10], [20, 10], [10, 0], [20, 10],
  [97, 0]
];

describe("HATCH do DXF", () => {
  it("hachura sólida com laço de polyline", () => {
    const { document, report } = parseDxfDocumentWithReport(dxf(
      [0, "HATCH"], [8, "0"], [2, "SOLID"], [70, 1], [71, 0], ...squarePath, [75, 0], [76, 1], [98, 0]
    ));
    const hatch = document.entities[0] as HatchEntity;

    expect(hatch).toMatchObject({ type: "hatch", fill: "solid" });
    expect(hatch.pattern).toBeUndefined();
    expect(area(hatch)).toBeCloseTo(100, 6);
    // Y invertido: o quadrado fica acima do eixo X na tela (Y negativo no documento).
    expect(Math.min(...hatch.loops[0]!.points.map((point) => point.y))).toBeCloseTo(-10, 6);
    expect(report.warnings.join(" ")).not.toContain("contorno");
  });

  it("padrão ANSI31 com escala e ângulo reconhecidos na biblioteca", () => {
    // Linhas já multiplicadas por 2 (escala): 45°, espaçamento 6.35.
    const { document } = parseDxfDocumentWithReport(dxf(
      [0, "HATCH"], [8, "0"], [2, "ANSI31"], [70, 0], [71, 0], ...squarePath,
      [75, 0], [76, 1], [52, 0], [41, 2], [77, 0], [78, 1],
      [53, 45], [43, 0], [44, 0], [45, -4.4900], [46, 4.4900], [79, 0],
      [98, 0]
    ));
    const hatch = document.entities[0] as HatchEntity;

    // offset (−4.49, 4.49) = espaçamento 6.35 em linha de 45°: coincide com ANSI31 × 2.
    expect(hatch.fill).toBe("pattern");
    expect(hatch.pattern).toMatchObject({ name: "ANSI31", scale: 2, angle: 0 });
    expect(hatch.pattern!.families).toBeUndefined();
  });

  it("padrão girado e escalado: o ângulo sai do cabeçalho", () => {
    const cos = Math.cos(Math.PI / 6);
    const sin = Math.sin(Math.PI / 6);
    // LINE (0°, offset 0/3.175) girado 30° e escala 1: linha a 30° e deslocamento girado (no quadro do desenho).
    const { document } = parseDxfDocumentWithReport(dxf(
      [0, "HATCH"], [8, "0"], [2, "LINE"], [70, 0], [71, 0], ...squarePath,
      [75, 0], [76, 1], [52, 30], [41, 1], [77, 0], [78, 1],
      [53, 30], [43, 0], [44, 0], [45, -3.175 * sin], [46, 3.175 * cos], [79, 0],
      [98, 0]
    ));
    expect((document.entities[0] as HatchEntity).pattern).toMatchObject({ name: "LINE", scale: 1, angle: 30 });
  });

  it("padrão desconhecido guarda as linhas do arquivo como famílias", () => {
    const { document } = parseDxfDocumentWithReport(dxf(
      [0, "HATCH"], [8, "0"], [2, "MEUPADRAO"], [70, 0], [71, 0], ...squarePath,
      [75, 0], [76, 1], [52, 0], [41, 1], [77, 0], [78, 1],
      [53, 10], [43, 1], [44, 2], [45, 0], [46, 5], [79, 2], [49, 3], [49, -1],
      [98, 0]
    ));
    const hatch = document.entities[0] as HatchEntity;

    expect(hatch.pattern).toMatchObject({ name: "MEUPADRAO", scale: 1, angle: 0 });
    const family = hatch.pattern!.families![0]!;
    expect(family).toMatchObject({ angle: 10, origin: { x: 1, y: 2 }, dashes: [3, -1] });
    // O deslocamento do arquivo (0, 5) está girado 10°: no quadro da linha sobra o espaçamento de 5 entre as paralelas.
    expect(family.offset.y).toBeCloseTo(5 * Math.cos((10 * Math.PI) / 180), 9);
    expect(family.offset.x).toBeCloseTo(5 * Math.sin((10 * Math.PI) / 180), 9);
  });

  it("estilo das ilhas e ilha de polyline", () => {
    const hole: ReadonlyArray<Pair> = [[92, 7], [72, 0], [73, 1], [93, 4], [10, 3], [20, 3], [10, 6], [20, 3], [10, 6], [20, 6], [10, 3], [20, 6], [97, 0]];
    const { document } = parseDxfDocumentWithReport(dxf(
      [0, "HATCH"], [8, "0"], [2, "SOLID"], [70, 1], [71, 0],
      [91, 2],
      [92, 7], [72, 0], [73, 1], [93, 4], [10, 0], [20, 0], [10, 10], [20, 0], [10, 10], [20, 10], [10, 0], [20, 10], [97, 0],
      ...hole,
      [75, 1], [76, 1], [98, 0]
    ));
    const hatch = document.entities[0] as HatchEntity;

    expect(hatch.loops).toHaveLength(2);
    expect(hatch.islands).toBe("outer");
  });

  it("bulge do laço de polyline inverte o sinal com o Y e dá um círculo exato", () => {
    const { document } = parseDxfDocumentWithReport(dxf(
      [0, "HATCH"], [8, "0"], [2, "SOLID"], [70, 1], [71, 0],
      [91, 1],
      [92, 7], [72, 1], [73, 1], [93, 2], [10, 0], [20, 0], [42, 1], [10, 10], [20, 0], [42, 1],
      [97, 0], [75, 0], [76, 1], [98, 0]
    ));
    const hatch = document.entities[0] as HatchEntity;

    expect(hatch.loops[0]!.bulges).toEqual([-1, -1]);
    expect(area(hatch)).toBeCloseTo(Math.PI * 25, 0);
  });

  it("laço de arestas (linhas + arco) vira um laço com bulge exato", () => {
    // Meio-círculo: arco de 0 a 180° (anti-horário) fechado pela corda.
    const { document } = parseDxfDocumentWithReport(dxf(
      [0, "HATCH"], [8, "0"], [2, "SOLID"], [70, 1], [71, 0],
      [91, 1],
      [92, 1], [93, 2],
      [72, 2], [10, 0], [20, 0], [40, 10], [50, 0], [51, 180], [73, 1],
      [72, 1], [10, -10], [20, 0], [11, 10], [21, 0],
      [97, 0], [75, 0], [76, 1], [98, 0]
    ));
    const hatch = document.entities[0] as HatchEntity;

    expect(hatch.loops).toHaveLength(1);
    expect(hatch.loops[0]!.bulges!.some((bulge) => Math.abs(Math.abs(bulge) - 1) < 1e-6)).toBe(true);
    expect(area(hatch)).toBeCloseTo((Math.PI * 100) / 2, 0);
  });

  it("círculo completo (arco 0–360) e elipse inteira viram laços", () => {
    const { document } = parseDxfDocumentWithReport(dxf(
      [0, "HATCH"], [8, "0"], [2, "SOLID"], [70, 1], [71, 0],
      [91, 2],
      [92, 1], [93, 1], [72, 2], [10, 0], [20, 0], [40, 10], [50, 0], [51, 360], [73, 1], [97, 0],
      [92, 1], [93, 1], [72, 3], [10, 0], [20, 0], [11, 4], [21, 0], [40, 0.5], [50, 0], [51, 360], [73, 1], [97, 0],
      [75, 0], [76, 1], [98, 0]
    ));
    const hatch = document.entities[0] as HatchEntity;

    expect(hatch.loops).toHaveLength(2);
    expect(area(hatch, 0)).toBeCloseTo(Math.PI * 100, 0);
    expect(area(hatch, 1)).toBeCloseTo(Math.PI * 4 * 2, 0);
  });

  it("aresta de spline é amostrada no laço", () => {
    // Spline de grau 1 (poligonal) com 4 pontos de controle fechando o quadrado, mais o retorno por uma linha.
    const { document } = parseDxfDocumentWithReport(dxf(
      [0, "HATCH"], [8, "0"], [2, "SOLID"], [70, 1], [71, 0],
      [91, 1],
      [92, 1], [93, 2],
      [72, 4], [94, 1], [73, 0], [74, 0], [95, 5], [96, 3],
      [40, 0], [40, 0], [40, 1], [40, 2], [40, 2],
      [10, 0], [20, 0], [10, 10], [20, 0], [10, 10], [20, 10],
      [72, 1], [10, 10], [20, 10], [11, 0], [21, 0],
      [97, 0], [75, 0], [76, 1], [98, 0]
    ));
    const hatch = document.entities[0] as HatchEntity;

    expect(hatch.loops).toHaveLength(1);
    expect(area(hatch)).toBeCloseTo(50, 3);
  });

  it("spline sem contagem de ajuste e com objetos de origem (330) não perde o padrão do HATCH", () => {
    // Estrutura do DWG convertido: depois dos pontos de controle vem direto o 97 dos objetos de origem.
    const { document, report } = parseDxfDocumentWithReport(dxf(
      [0, "HATCH"], [8, "0"], [2, "ANGLE"], [70, 0], [71, 0],
      [91, 2],
      [92, 20], [93, 2],
      [72, 1], [10, 0], [20, 0], [11, 10], [21, 0],
      [72, 4], [94, 1], [73, 0], [74, 0], [95, 5], [96, 3],
      [40, 0], [40, 0], [40, 1], [40, 2], [40, 2],
      [10, 10], [20, 0], [10, 10], [20, 10], [10, 0], [20, 0],
      [97, 2], [330, "AA"], [330, "AB"],
      [92, 7], [72, 0], [73, 1], [93, 4], [10, 2], [20, 2], [10, 4], [20, 2], [10, 4], [20, 4], [10, 2], [20, 4],
      [97, 1], [330, "AC"],
      [75, 0], [76, 1], [52, 0], [41, 1], [77, 0], [78, 2],
      [53, 0], [43, 0], [44, 0], [45, 0], [46, 1], [79, 2], [49, 1], [49, -0.5],
      [53, 90], [43, 0], [44, 0], [45, 0], [46, 1], [79, 0],
      [47, 0.01], [98, 0]
    ));
    const hatch = document.entities[0] as HatchEntity;

    expect(hatch.type).toBe("hatch");
    expect(hatch.loops).toHaveLength(2);
    expect(hatch.pattern?.name).toBe("ANGLE");
    expect(hatch.pattern?.families).toHaveLength(2);
    expect(report.warnings.join(" ")).not.toContain("Padrão de HATCH indisponível");
  });

  it("spline com pontos de ajuste (97 + 11/21) continua lendo os pontos", () => {
    const { document } = parseDxfDocumentWithReport(dxf(
      [0, "HATCH"], [8, "0"], [2, "SOLID"], [70, 1], [71, 0],
      [91, 1],
      [92, 1], [93, 2],
      [72, 4], [94, 3], [73, 0], [74, 0], [95, 8], [96, 4],
      [40, 0], [40, 0], [40, 0], [40, 0], [40, 1], [40, 1], [40, 1], [40, 1],
      [10, 0], [20, 0], [10, 3], [20, 4], [10, 7], [20, 4], [10, 10], [20, 0],
      [97, 2], [11, 0], [21, 0], [11, 10], [21, 0],
      [72, 1], [10, 10], [20, 0], [11, 0], [21, 0],
      [97, 0], [75, 0], [76, 1], [98, 0]
    ));
    const hatch = document.entities[0] as HatchEntity;

    expect(hatch.loops).toHaveLength(1);
    expect(area(hatch)).toBeGreaterThan(10);
  });

  it("converte as unidades do arquivo (metros → mm) nos laços e no padrão próprio", () => {
    const text = dxf(
      [0, "HATCH"], [8, "0"], [2, "XX"], [70, 0], [71, 0], ...squarePath,
      [75, 0], [76, 1], [52, 0], [41, 1], [77, 0], [78, 1],
      [53, 0], [43, 0], [44, 0], [45, 0], [46, 0.5], [79, 0],
      [98, 0]
    ).replace(" 70\n4\n", " 70\n6\n");
    const hatch = parseDxfDocumentWithReport(text).document.entities[0] as HatchEntity;

    expect(area(hatch)).toBeCloseTo(100 * 1e6, -2);
    expect(hatch.pattern!.families![0]!.offset.y).toBeCloseTo(500, 6);
  });

  it("sem contorno é ignorado e contado", () => {
    const { document, report } = parseDxfDocumentWithReport(dxf([0, "HATCH"], [8, "0"], [2, "SOLID"], [70, 1]));

    expect(document.entities).toHaveLength(0);
    expect(report.skipped["HATCH (sem contorno)"]).toBe(1);
  });
});

describe("espessura de linha (370) na importação", () => {
  const withLayer = (layerWeight: number, entityPairs: ReadonlyArray<Pair>) => parseDxfDocumentWithReport(
    [
      "  0\nSECTION\n  2\nTABLES\n  0\nTABLE\n  2\nLAYER\n  0\nLAYER\n  2\nPESADA\n 70\n0\n 62\n7\n  6\nContinuous\n370\n" + layerWeight + "\n  0\nENDTAB\n  0\nENDSEC\n",
      "  0\nSECTION\n  2\nENTITIES\n",
      ...entityPairs.map(([code, value]) => `${String(code).padStart(3, " ")}\n${value}\n`),
      "  0\nENDSEC\n  0\nEOF\n"
    ].join("")
  ).document;

  it("guarda a espessura na camada, usa a própria quando difere e trata o padrão como 0,25 mm", () => {
    const document = withLayer(70, [
      [0, "LINE"], [8, "PESADA"], [10, 0], [20, 0], [11, 1], [21, 0],
      [0, "LINE"], [8, "PESADA"], [370, 35], [10, 0], [20, 0], [11, 2], [21, 0],
      [0, "LINE"], [8, "PESADA"], [370, -3], [10, 0], [20, 0], [11, 3], [21, 0]
    ]);

    expect(document.layers.find((layer) => layer.name === "PESADA")?.lineThickness).toBe(2.8);
    expect(document.entities.map((entity) => entity.lineThickness)).toEqual([undefined, 1.4, 1]);
  });
});
