import type { DimensionEntity } from "@cad-web/cad-core";
import { describe, expect, it } from "vitest";
import { buildDimensionExport } from "./dxfDimension";
import { parseDxfDocumentWithReport } from "./index";

// Monta um DXF mínimo (mm) com as tabelas e os blocos dados; cada grupo é "código\nvalor".
function dxf(options: { dimStyles?: string; entities: string; blocks?: string }): string {
  const tables = options.dimStyles === undefined ? "" : `0\nSECTION\n2\nTABLES\n0\nTABLE\n2\nDIMSTYLE\n${options.dimStyles}0\nENDTAB\n0\nENDSEC\n`;
  const blocks = options.blocks === undefined ? "" : `0\nSECTION\n2\nBLOCKS\n${options.blocks}0\nENDSEC\n`;
  return `0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n${tables}${blocks}0\nSECTION\n2\nENTITIES\n${options.entities}0\nENDSEC\n0\nEOF\n`;
}

const standardStyle = "0\nDIMSTYLE\n2\nISO-25\n70\n0\n40\n2\n41\n2.5\n42\n0.625\n44\n1.25\n140\n2.5\n271\n1\n3\n<> mm\n176\n1\n178\n3\n";

function dimension(body: string, text = ""): string {
  return `0\nDIMENSION\n8\n0\n2\n*D1\n3\nISO-25\n${body}1\n${text}\n`;
}

function only(source: string): { dimension: DimensionEntity; result: ReturnType<typeof parseDxfDocumentWithReport> } {
  const result = parseDxfDocumentWithReport(source);
  return { dimension: result.document.entities[0] as DimensionEntity, result };
}

describe("importação de DIMENSION nativa", () => {
  it("cota linear vira cota editável com os pontos de definição (Y para baixo)", () => {
    const { dimension: entity } = only(dxf({ dimStyles: standardStyle, entities: dimension("10\n0\n20\n20\n30\n0\n11\n50\n21\n20\n31\n0\n70\n0\n13\n0\n23\n0\n33\n0\n14\n100\n24\n0\n34\n0\n50\n0\n") }));

    expect(entity.type).toBe("dimension");
    expect(entity.dimensionType).toBe("linear");
    expect(entity.definition).toMatchObject({ firstPoint: { x: 0, y: 0 }, secondPoint: { x: 100, y: 0 }, dimensionLinePoint: { x: 0, y: -20 }, orientation: "horizontal" });
  });

  it("DIMSTYLE: DIMSCALE multiplica os tamanhos, DIMTXT é a altura das maiúsculas, cores e sufixo vêm junto", () => {
    const scaled = standardStyle.replace("40\n2\n", "40\n2\n");
    const { dimension: entity, result } = only(dxf({ dimStyles: scaled, entities: dimension("10\n0\n20\n20\n11\n50\n21\n20\n70\n1\n13\n0\n23\n0\n14\n30\n24\n40\n") }));
    const style = result.document.dimensionStyles.find((candidate) => candidate.name === "ISO-25")!;

    expect(entity.dimensionStyleId).toBe(style.id);
    expect(style.arrowSize).toBeCloseTo(5, 6);
    expect(style.extensionOffset).toBeCloseTo(1.25, 6);
    expect(style.extensionOvershoot).toBeCloseTo(2.5, 6);
    expect(style.textHeight).toBeCloseTo(5 / 0.716, 4);
    expect(style.precision).toBe(1);
    expect(style.unitSuffix).toBe(" mm");
    expect(style.lineColor).toBeDefined();
    expect(style.textColor).toBeDefined();
    // 30,40 → 50 mm medido pelo kernel, com a precisão e o sufixo do estilo.
    expect(buildDimensionExport(result.document, entity)!.text.content).toBe("50.0 mm");
  });

  it("sobrescritas da própria cota (DSTYLE) viram styleOverride", () => {
    const body = "10\n0\n20\n20\n11\n50\n21\n20\n70\n1\n13\n0\n23\n0\n14\n30\n24\n40\n1001\nACAD\n1000\nDSTYLE\n1002\n{\n1070\n140\n1040\n5\n1070\n41\n1040\n4\n1070\n271\n1070\n3\n1002\n}\n";
    const { dimension: entity } = only(dxf({ dimStyles: standardStyle, entities: dimension(body) }));

    expect(entity.styleOverride).toMatchObject({ arrowSize: 4, precision: 3 });
    expect(entity.styleOverride?.textHeight).toBeCloseTo(5 / 0.716, 4);
  });

  it("raio, diâmetro e angular por três pontos e por duas linhas", () => {
    const radius = only(dxf({ entities: dimension("10\n10\n20\n10\n11\n30\n21\n10\n70\n4\n15\n15\n25\n10\n40\n0\n") })).dimension;
    const diameter = only(dxf({ entities: dimension("10\n5\n20\n10\n11\n10\n21\n-20\n70\n3\n15\n15\n25\n10\n40\n0\n") })).dimension;
    const threePoints = only(dxf({ entities: dimension("10\n20\n20\n20\n11\n10\n21\n10\n70\n5\n13\n50\n23\n0\n14\n0\n24\n50\n15\n0\n25\n0\n") })).dimension;
    const twoLines = only(dxf({ entities: dimension("10\n0\n20\n50\n11\n10\n21\n10\n70\n2\n13\n0\n23\n0\n14\n50\n24\n0\n15\n0\n25\n0\n16\n20\n26\n20\n") })).dimension;

    expect(radius.definition).toMatchObject({ center: { x: 10, y: -10 }, radius: 5, leaderEndPoint: { x: 30, y: -10 } });
    expect(diameter.dimensionType).toBe("diameter");
    expect(diameter.definition).toMatchObject({ center: { x: 10, y: -10 }, radius: 5 });
    expect(threePoints.definition).toMatchObject({ vertex: { x: 0, y: 0 }, firstPoint: { x: 50, y: 0 }, secondPoint: { x: 0, y: -50 }, arcPoint: { x: 20, y: -20 } });
    expect(twoLines.dimensionType).toBe("angular");
    expect((twoLines.definition as { vertex: { x: number; y: number } }).vertex.x).toBeCloseTo(0, 6);
  });

  it("texto fixo: '<>' vira valor medido e o texto igual ao medido volta a ser calculado", () => {
    const body = "10\n0\n20\n20\n11\n50\n21\n20\n70\n1\n13\n0\n23\n0\n14\n30\n24\n40\n";
    const fixed = only(dxf({ entities: dimension(body, "VÃO <> livre") })).dimension;
    const automatic = only(dxf({ entities: dimension(body, "<>") })).dimension;

    expect(fixed.textOverride).toMatch(/^VÃO .+ livre$/);
    expect(fixed.textOverride).not.toContain("<>");
    expect(automatic.textOverride).toBeUndefined();
  });

  it("cota que o CAD-WEB não representa (ordenada) segue como o desenho do bloco anônimo", () => {
    const block = "0\nBLOCK\n8\n0\n2\n*D1\n70\n1\n10\n0\n20\n0\n0\nLINE\n8\n0\n10\n0\n20\n0\n11\n10\n21\n0\n0\nENDBLK\n";
    const { result } = only(dxf({ blocks: block, entities: dimension("10\n0\n20\n0\n11\n5\n21\n5\n70\n6\n13\n0\n23\n0\n14\n10\n24\n10\n") }));

    expect(result.document.entities[0]!.type).toBe("block");
    expect(result.document.blocks).toHaveLength(1);
    expect(result.report.skipped["DIMENSION (entrou como desenho, não editável)"]).toBe(1);
  });
});

// Cota linear de 100 unidades, com o nome de estilo dado.
function linear(style: string): string {
  return `0\nDIMENSION\n8\n0\n2\n*D1\n3\n${style}\n10\n0\n20\n20\n30\n0\n11\n50\n21\n20\n31\n0\n70\n0\n13\n0\n23\n0\n33\n0\n14\n100\n24\n0\n34\n0\n50\n0\n1\n\n`;
}

// Arquivo sem $INSUNITS e sem tabela DIMSTYLE, como um R12: as variáveis de cota ficam no cabeçalho.
function headerOnly(variables: ReadonlyArray<readonly [string, number, string]>, entities: string): string {
  const header = variables.map(([name, code, value]) => `9\n${name}\n${code}\n${value}\n`).join("");
  return `0\nSECTION\n2\nHEADER\n${header}0\nENDSEC\n0\nSECTION\n2\nENTITIES\n${entities}0\nENDSEC\n0\nEOF\n`;
}

describe("fator de escala das cotas (DIMLFAC)", () => {
  const styleWithFactor = "0\nDIMSTYLE\n2\nSTANDARD\n70\n0\n140\n2.5\n144\n100\n271\n2\n";

  it("o valor mostrado é o medido vezes o DIMLFAC", () => {
    const { dimension: entity, result } = only(dxf({ dimStyles: styleWithFactor, entities: linear("STANDARD") }));
    const style = result.document.dimensionStyles.find((candidate) => candidate.id === (entity.dimensionStyleId ?? result.document.activeDimensionStyleId));

    expect(style?.linearFactor).toBeCloseTo(100, 9);
    expect(buildDimensionExport(result.document, entity)?.text.content).toContain("10000.00");
  });

  it("arquivo em metros mostra o valor do AutoCAD na unidade de exibição", () => {
    const source = dxf({ dimStyles: styleWithFactor, entities: linear("STANDARD") }).replace("$INSUNITS\n70\n4", "$INSUNITS\n70\n6");
    const { dimension: entity, result } = only(source);

    expect(result.document.displayUnit).toBe("m");
    expect(buildDimensionExport(result.document, entity)?.text.content).toContain("10000.00");
  });

  it("DIMLFAC 1 ou negativo (só no espaço de papel) não altera o valor", () => {
    for (const factor of ["1", "-50"]) {
      const { result } = only(dxf({ dimStyles: styleWithFactor.replace("144\n100", `144\n${factor}`), entities: linear("STANDARD") }));
      expect(result.document.dimensionStyles.every((style) => style.linearFactor === undefined)).toBe(true);
    }
  });
});

describe("cotas definidas só no cabeçalho (R12)", () => {
  const variables = [
    ["$DIMTXT", 40, "0.2"],
    ["$DIMTSZ", 40, "0.06"],
    ["$DIMASZ", 40, "0.18"],
    ["$DIMEXO", 40, "0.5"],
    ["$DIMEXE", 40, "0.18"],
    ["$DIMLFAC", 40, "100"],
    ["$DIMSCALE", 40, "1"],
    ["$LUPREC", 70, "3"]
  ] as const;

  it("tamanho, marca, precisão e fator vêm do cabeçalho", () => {
    const result = parseDxfDocumentWithReport(headerOnly(variables, linear("STANDARD")), { unitlessUnit: "m" });
    const entity = result.document.entities[0] as DimensionEntity;
    const style = result.document.dimensionStyles.find((candidate) => candidate.id === (entity.dimensionStyleId ?? result.document.activeDimensionStyleId));

    expect(style).toMatchObject({ arrowType: "tick", precision: 3, linearFactor: 100 });
    expect(style?.arrowSize).toBeCloseTo(120, 9);
    expect(style?.extensionOffset).toBeCloseTo(500, 9);
    expect(style?.textHeight).toBeGreaterThan(200);
    expect(buildDimensionExport(result.document, entity)?.text.content).toContain("10000.000");
  });

  it("a tabela DIMSTYLE, quando existe, prevalece sobre o cabeçalho", () => {
    const source = dxf({ dimStyles: standardStyle, entities: dimension("10\n0\n20\n20\n30\n0\n11\n50\n21\n20\n31\n0\n70\n0\n13\n0\n23\n0\n33\n0\n14\n100\n24\n0\n34\n0\n50\n0\n") })
      .replace("$INSUNITS\n70\n4\n", "$INSUNITS\n70\n4\n9\n$DIMTXT\n40\n9\n9\n$DIMLFAC\n40\n100\n");
    const { result } = only(source);

    expect(result.document.dimensionStyles.every((style) => style.linearFactor === undefined)).toBe(true);
  });
});

describe("unidade de arquivos sem $INSUNITS", () => {
  const line = "0\nLINE\n8\n0\n10\n0\n20\n0\n11\n3\n21\n0\n";

  it("vale a unidade indicada por quem importa", () => {
    const result = parseDxfDocumentWithReport(headerOnly([], line), { unitlessUnit: "m" });

    expect(result.document.entities[0]).toMatchObject({ end: { x: 3000, y: 0 } });
    expect(result.document.displayUnit).toBe("m");
    expect(result.report).toMatchObject({ unitDeclared: false, sourceUnit: "meters", scaleToMillimeters: 1000 });
    expect(result.report.warnings.join(" ")).toContain("unidade escolhida: metros");
  });

  it("sem indicação valem milímetros, e o relatório avisa que o arquivo não declara", () => {
    const result = parseDxfDocumentWithReport(headerOnly([], line));

    expect(result.report).toMatchObject({ unitDeclared: false, scaleToMillimeters: 1 });
  });

  it("a unidade declarada no arquivo não é substituída", () => {
    const result = parseDxfDocumentWithReport(dxf({ entities: line }), { unitlessUnit: "m" });

    expect(result.document.entities[0]).toMatchObject({ end: { x: 3, y: 0 } });
    expect(result.report.unitDeclared).toBe(true);
  });
});

describe("unidade imposta na importação", () => {
  const source = dxf({ dimStyles: standardStyle, entities: "0\nLINE\n8\n0\n10\n0\n20\n0\n11\n230\n21\n0\n" }).replace("$INSUNITS\n70\n4", "$INSUNITS\n70\n1");

  it("substitui a unidade declarada e relata a do arquivo", () => {
    const declared = parseDxfDocumentWithReport(source);
    const forced = parseDxfDocumentWithReport(source, { forcedUnit: "mm" });

    expect(declared.document.entities[0]).toMatchObject({ end: { x: 230 * 25.4 } });
    expect(forced.document.entities[0]).toMatchObject({ end: { x: 230 } });
    expect(forced.report).toMatchObject({ sourceUnit: "millimeters", scaleToMillimeters: 1, unitDeclared: true, declaredUnit: "inches" });
    expect(forced.report.warnings).toContain("O arquivo declara polegadas; unidade escolhida: milímetros.");
    expect(declared.report.warnings.join(" ")).not.toContain("escolhida");
  });

  it("não relata troca quando a unidade escolhida é a declarada", () => {
    expect(parseDxfDocumentWithReport(source, { forcedUnit: "in" }).report.warnings.join(" ")).not.toContain("escolhida");
  });
});

describe("estilo de cota corrente ($DIMSTYLE)", () => {
  it("uma cota nova nasce no estilo corrente do arquivo; sem ele, no Standard", () => {
    const table = `${standardStyle}`;
    const withHeader = dxf({ dimStyles: table, entities: "" }).replace("0\nENDSEC\n", "9\n$DIMSTYLE\n2\nISO-25\n0\nENDSEC\n");
    const { document } = parseDxfDocumentWithReport(withHeader);

    expect(document.dimensionStyles.find((style) => style.id === document.activeDimensionStyleId)?.name).toBe("ISO-25");
    expect(parseDxfDocumentWithReport(dxf({ dimStyles: table, entities: "" })).document.activeDimensionStyleId).toBe("dimstyle_standard");
  });
});
