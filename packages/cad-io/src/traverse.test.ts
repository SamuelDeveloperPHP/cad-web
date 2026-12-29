import { describe, expect, it } from "vitest";
import { createEmptyDocument, createTraverse, solveCadTraverse, type CadDocument, type CadTraverse } from "@cad-web/cad-core";
import { checkLiveDelta, liveDocumentFromWire, parseCadDocument, parseSvgDocument, serializeCadDocument, serializeCadDocumentToSvg, serializeTraverseToCsv } from "./index";

const traverse: CadTraverse = {
  ...createTraverse("tr1", "Lote 12", { datum: "SIRGAS2000", zone: 23, hemisphere: "S" }),
  start: { northing: 7_395_000.123, easting: 330_000.456 },
  stations: [
    { name: "P1", azimuth: 0, distance: 50, neighbor: "Rua das Flores" },
    { name: "P2", azimuth: 90, distance: 100 },
    { name: "P3", azimuth: 180, distance: 50 },
    { name: "P4", azimuth: 270, distance: 99.9 }
  ],
  linearToleranceRatio: 2000,
  memorial: { ...createTraverse("x", "x", { datum: "SIRGAS2000", zone: 23, hemisphere: "S" }).memorial, owner: "Maria da Silva", date: "2026-12-29", notes: "Linha 1\nLinha 2" },
  drawing: { polyline: true, vertices: true, labels: false, table: true, textHeight: 250, tableOrigin: { x: 1000, y: 2000 } }
};

const withTraverse = (): CadDocument => ({ ...createEmptyDocument("doc"), traverses: [traverse] });

// Troca um campo da poligonal por um valor inválido, para conferir o que a validação recusa.
const broken = (patch: Record<string, unknown>): unknown => ({ ...traverse, ...patch });

describe("poligonais nos arquivos", () => {
  it("ida e volta pelo JSON e pelo SVG, sem o campo quando não há poligonal", () => {
    const document = withTraverse();

    expect(parseCadDocument(serializeCadDocument(document)).traverses).toEqual(document.traverses);
    expect(parseSvgDocument(serializeCadDocumentToSvg(document)).traverses).toEqual(document.traverses);
    expect(parseCadDocument(serializeCadDocument(createEmptyDocument("doc"))).traverses).toBeUndefined();
    expect(serializeCadDocument(createEmptyDocument("doc"))).not.toContain("traverses");
  });

  it("aceita o rascunho com medidas faltando", () => {
    const draft: CadDocument = { ...createEmptyDocument("doc"), traverses: [{ ...traverse, stations: [{ name: "A" }, { name: "B" }, { name: "C" }] }] };

    expect(parseCadDocument(serializeCadDocument(draft)).traverses).toEqual(draft.traverses);
  });

  it("recusa poligonal inválida no JSON, com o caminho do campo", () => {
    const parse = (value: unknown): string => {
      try {
        parseCadDocument(JSON.stringify({ ...JSON.parse(serializeCadDocument(createEmptyDocument("doc"))), traverses: [value] }));
        return "aceitou";
      } catch (error) {
        return (error as { path?: string }).path ?? String(error);
      }
    };

    expect(parse(traverse)).toBe("aceitou");
    expect(parse(broken({ kind: "cercada" }))).toBe("$.traverses[0].kind");
    expect(parse(broken({ entry: "x" }))).toBe("$.traverses[0].entry");
    expect(parse(broken({ angleType: "x" }))).toBe("$.traverses[0].angleType");
    expect(parse(broken({ adjustment: "x" }))).toBe("$.traverses[0].adjustment");
    expect(parse(broken({ system: { datum: "SIRGAS2000", zone: 99, hemisphere: "S" } }))).toBe("$.traverses[0].system");
    expect(parse(broken({ system: { datum: "xx", zone: 23, hemisphere: "S" } }))).toBe("$.traverses[0].system");
    expect(parse(broken({ start: { northing: "a", easting: 1 } }))).toBe("$.traverses[0].start.northing");
    expect(parse(broken({ stations: [{ name: "A", distance: "10" }] }))).toBe("$.traverses[0].stations[0].distance");
    expect(parse(broken({ stations: [{ azimuth: 1 }] }))).toBe("$.traverses[0].stations[0].name");
    expect(parse(broken({ linearToleranceRatio: 0 }))).toBe("$.traverses[0].linearToleranceRatio");
    expect(parse(broken({ memorial: { ...traverse.memorial, decimals: 9 } }))).toBe("$.traverses[0].memorial.decimals");
    expect(parse(broken({ memorial: { ...traverse.memorial, directions: "x" } }))).toBe("$.traverses[0].memorial.directions");
    expect(parse(broken({ drawing: { ...traverse.drawing, table: "sim" } }))).toBe("$.traverses[0].drawing.table");
    expect(parse(broken({ end: { northing: 1 } }))).toBe("$.traverses[0].end.easting");
    expect(parse([traverse, traverse])).not.toBe("aceitou");
  });

  it("o SVG editado à mão descarta a poligonal inválida em vez de falhar", () => {
    const svg = serializeCadDocumentToSvg(withTraverse());
    const marker = "data-cad-document=\"";
    const damaged = svg.includes(marker) ? svg.replace(/"kind":"closed"/g, "&quot;kind&quot;:&quot;x&quot;") : svg;

    expect(() => parseSvgDocument(damaged)).not.toThrow();
  });

  it("o canal ao vivo descarta a poligonal inválida e deixa passar a boa", () => {
    expect(checkLiveDelta({ collections: { traverses: { key: "id", insert: [traverse, broken({ kind: "x" })] } } }).rejected).toBe(1);
    expect(checkLiveDelta({ collections: { traverses: { key: "id", insert: [traverse] } } }).rejected).toBe(0);
  });

  it("o documento ao vivo do servidor traz as poligonais", () => {
    const json = JSON.parse(serializeCadDocument(withTraverse())) as unknown;

    expect(liveDocumentFromWire(json).traverses).toEqual([traverse]);
  });
});

describe("planilha da poligonal", () => {
  it("escreve resumo, vértices, planilha de cálculo e neutraliza fórmulas", () => {
    const text = serializeTraverseToCsv({ ...traverse, name: "=Lote" }, solveCadTraverse(traverse));
    const lines = text.split("\r\n");

    expect(text.startsWith("\uFEFF")).toBe(true);
    expect(lines[0]).toBe("\uFEFFPoligonal;'=Lote");
    expect(lines).toContain("Tipo;Fechada");
    expect(lines).toContain("Sistema;SIRGAS 2000 - fuso 23S");
    expect(lines).toContain("Ajuste;Regra da bússola (Bowditch)");
    expect(lines.find((line) => line.startsWith("Erro linear total (m);"))).toBe("Erro linear total (m);0,1000");
    expect(lines.find((line) => line.startsWith("Precisão;"))).toBe("Precisão;1:2999");
    expect(lines.find((line) => line.startsWith("Área (m²);"))).toMatch(/^Área \(m²\);4\.?99\d,\d\d$|^Área \(m²\);49\d\d,\d\d$/);
    expect(lines.some((line) => line.startsWith("Aviso;"))).toBe(false);
    expect(lines).toContain("Vértice;N (m);E (m);Lado até;Azimute;Distância (m);Ângulo interno;Confrontante");
    // O azimute e o ângulo interno da tabela de vértices são os ajustados; a planilha de cálculo guarda o medido.
    expect(lines.find((line) => line.startsWith("P1;"))).toMatch(/^P1;7395000,12;330000,46;P2;359°58'51";50,00;90°01'09";Rua das Flores$/);
    expect(lines.find((line) => line.startsWith("P1-P2;"))).toMatch(/^P1-P2;0°00'00";50,00;50,0000;0,0000;0,0000;-0,0167;50,0000;-0,0167;50,00$/);
    expect(lines.some((line) => line.startsWith("P4-P1;"))).toBe(true);
    expect(lines).toContain("Lado;Azimute;Distância medida (m);ΔN (m);ΔE (m);Correção N (m);Correção E (m);ΔN ajustado (m);ΔE ajustado (m);Distância ajustada (m)");
    expect(lines.some((line) => line === "Ângulos;;;")).toBe(false);
  });

  it("leva o aviso de tolerância e a seção de ângulos na entrada por ângulos", () => {
    const byAngle: CadTraverse = {
      ...traverse,
      entry: "angle",
      angleType: "right",
      startAzimuth: 0,
      angularToleranceSeconds: 1,
      stations: [
        { name: "A", angle: 90, distance: 100 },
        { name: "B", angle: 90, distance: 100 },
        { name: "C", angle: 90 + 10 / 3600, distance: 100 },
        { name: "D", angle: 90, distance: 100 }
      ]
    };
    const text = serializeTraverseToCsv(byAngle, solveCadTraverse(byAngle));
    const lines = text.split("\r\n");

    expect(lines.some((line) => line.startsWith("Erro angular;+00°00'10\""))).toBe(true);
    expect(lines.some((line) => line.startsWith("Aviso;"))).toBe(true);
    expect(lines).toContain("Vértice;Ângulo medido;Correção;Ângulo corrigido");
    expect(lines.find((line) => line.startsWith("C;90°00'10\""))).toContain("-00°00'02\"");
  });

  it("rumos e a poligonal aberta (sem erro linear nem área)", () => {
    const open: CadTraverse = { ...traverse, kind: "open", memorial: { ...traverse.memorial, directions: "bearing" }, stations: [{ name: "E1", azimuth: 45, distance: 10 }, { name: "E2", azimuth: 135, distance: 10 }, { name: "E3" }] };
    const lines = serializeTraverseToCsv(open, solveCadTraverse(open)).split("\r\n");

    expect(lines.some((line) => line.startsWith("Erro linear"))).toBe(false);
    expect(lines.some((line) => line.startsWith("Área"))).toBe(false);
    expect(lines).toContain("Vértice;N (m);E (m);Lado até;Rumo;Distância (m);Ângulo interno;Confrontante");
    expect(lines.find((line) => line.startsWith("E1;"))).toContain("N 45°00'00\" L");
    expect(lines.find((line) => line.startsWith("E3;"))).toMatch(/^E3;[\d,]+;[\d,]+;;;;;$/);
  });
});
