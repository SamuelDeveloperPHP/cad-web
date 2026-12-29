import { describe, expect, it } from "vitest";
import { parseTraverseTable } from "./index";

describe("planilha da poligonal", () => {
  it("lê tabulação, ignora o cabeçalho e aceita graus, minutos e segundos e rumos", () => {
    const text = "Vértice\tAzimute\tDistância\tConfrontante\nP1\t45°30'20\"\t50,25\tRua A\nP2\tS 30 E\t100\t\nP3\t270\t12.5\tLote 4";
    const { stations, errors } = parseTraverseTable(text, "direction");

    expect(errors).toEqual([]);
    expect(stations).toHaveLength(3);
    expect(stations[0]).toEqual({ name: "P1", azimuth: 45 + 30 / 60 + 20 / 3600, distance: 50.25, neighbor: "Rua A" });
    expect(stations[1]).toEqual({ name: "P2", azimuth: 150, distance: 100 });
    expect(stations[2]).toEqual({ name: "P3", azimuth: 270, distance: 12.5, neighbor: "Lote 4" });
  });

  it("aceita ponto e vírgula com vírgula decimal e vírgula com ponto decimal", () => {
    expect(parseTraverseTable("P1;10,5;20,25", "direction").stations[0]).toEqual({ name: "P1", azimuth: 10.5, distance: 20.25 });
    expect(parseTraverseTable("P1,10.5,20.25", "direction").stations[0]).toEqual({ name: "P1", azimuth: 10.5, distance: 20.25 });
  });

  it("na entrada por ângulos a segunda coluna é o ângulo", () => {
    const { stations, errors } = parseTraverseTable("A;90°00'10\";100\nB;89.9;100\nC;;", "angle");

    expect(errors).toEqual([]);
    expect(stations[0]!.angle).toBeCloseTo(90 + 10 / 3600, 12);
    expect(stations[1]!.angle).toBe(89.9);
    expect(stations[2]).toEqual({ name: "C" });
    expect(stations[0]!.azimuth).toBeUndefined();
  });

  it("vértice sem nome ganha o nome padrão e a última linha pode ter só o nome", () => {
    const { stations } = parseTraverseTable(";10;5\n;20;6\nFIM;;", "direction");

    expect(stations.map((station) => station.name)).toEqual(["P1", "P2", "FIM"]);
    expect(stations[2]).toEqual({ name: "FIM" });
  });

  it("aponta a linha com problema em português", () => {
    // A primeira linha só é cabeçalho quando a direção e a distância não são números.
    expect(parseTraverseTable("Vértice;Azimute;Distância\nP2;10;10", "direction").errors).toEqual([]);
    expect(parseTraverseTable("P1;abc;10\nP2;10;10", "direction").errors).toEqual(['Linha 1: azimute ou rumo "abc" não é válido.']);

    const result = parseTraverseTable("P1;10;10\nP2;xyz;10\nP3;20;zero\nP4;20;-3\nP5;400;5", "direction");

    expect(result.errors).toEqual([
      'Linha 2: azimute ou rumo "xyz" não é válido.',
      'Linha 3: distância "zero" não é um número.',
      "Linha 4: a distância precisa ser maior que zero.",
      "Linha 5: azimute ou rumo fora do intervalo (0° a 360°)."
    ]);
    expect(result.stations.map((station) => station.name)).toEqual(["P1"]);
    expect(parseTraverseTable("A;0;5", "angle").errors[0]).toContain("fora do intervalo");
  });

  it("recusa planilha vazia ou sem separador", () => {
    expect(parseTraverseTable("", "direction").errors[0]).toContain("vazia");
    expect(parseTraverseTable("P1 10 20", "direction").errors[0]).toContain("Separe as colunas");
  });

  it("entende aspas e a marca de ordem de bytes", () => {
    const { stations } = parseTraverseTable('\uFEFF"P1";"10";"5";"Rua; Direita"', "direction");

    expect(stations[0]).toEqual({ name: "P1", azimuth: 10, distance: 5, neighbor: "Rua; Direita" });
  });
});
