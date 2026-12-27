import { describe, expect, it } from "vitest";
import { guessSurveyColumns, parseSurveyPoints, serializeSurveyPointsToCsv } from "./surveyPoints";

describe("parseSurveyPoints", () => {
  it("lê ponto, N, E, Z, descrição separados por vírgula com ponto decimal", () => {
    const result = parseSurveyPoints("1,7394010.5,333005.25,751.3,MEIO-FIO\n2,7394020.5,333015.25,752.1,POSTE\n");

    expect(result.delimiter).toBe(",");
    expect(result.decimal).toBe(".");
    expect(result.columns).toEqual(["name", "northing", "easting", "elevation", "code"]);
    expect(result.points).toEqual([
      { name: "1", northing: 7394010.5, easting: 333005.25, elevation: 751.3, code: "MEIO-FIO" },
      { name: "2", northing: 7394020.5, easting: 333015.25, elevation: 752.1, code: "POSTE" }
    ]);
    expect(result.skippedCount).toBe(0);
  });

  it("detecta ponto e vírgula com vírgula decimal e cabeçalho com acentos", () => {
    const result = parseSurveyPoints("Ponto;Norte;Leste;Cota;Descrição\nP1;7394010,5;333005,25;751,3;CERCA\nP2;7394020,5;333015,25;752,1;CERCA\n");

    expect(result.delimiter).toBe(";");
    expect(result.decimal).toBe(",");
    expect(result.header).toContain("Ponto");
    expect(result.points[0]).toEqual({ name: "P1", northing: 7394010.5, easting: 333005.25, elevation: 751.3, code: "CERCA" });
    expect(result.points).toHaveLength(2);
  });

  it("aceita tabulação e espaços (com vírgula decimal) sem cabeçalho", () => {
    const tab = parseSurveyPoints("333005.25\t7394010.5\t751.3\n333015.25\t7394020.5\t752.1\n");

    expect(tab.delimiter).toBe("\t");
    // Leste (6 dígitos) menor que Norte (7 dígitos): E, N, Z.
    expect(tab.columns).toEqual(["easting", "northing", "elevation"]);
    expect(tab.points[0]).toEqual({ easting: 333005.25, northing: 7394010.5, elevation: 751.3 });

    const spaces = parseSurveyPoints("12 7394010,5 333005,25 751,3\n13 7394020,5 333015,25 752,1\n14 7394030,5 333025,25 753,0\n");

    expect(spaces.delimiter).toBe(" ");
    expect(spaces.decimal).toBe(",");
    expect(spaces.points).toHaveLength(3);
    expect(spaces.points[0]).toMatchObject({ name: "12", northing: 7394010.5, easting: 333005.25, elevation: 751.3 });
  });

  it("respeita a ordem de colunas e o separador forçados", () => {
    const result = parseSurveyPoints("100;200;300\n110;210;310\n", { columns: ["easting", "northing", "elevation"], delimiter: ";" });

    expect(result.points[1]).toEqual({ easting: 110, northing: 210, elevation: 310 });
  });

  it("registra as linhas inválidas sem parar, e ignora comentários e linhas vazias", () => {
    const result = parseSurveyPoints("# levantamento\n1,100,200,10\n\n2,abc,200,10\n3,100,200\n4,100,210,11\n");

    expect(result.points).toHaveLength(2);
    expect(result.skippedCount).toBe(2);
    expect(result.skipped.map((entry) => entry.line)).toEqual([4, 5]);
    expect(result.skipped[0]!.reason).toContain("não é um número");
    expect(result.skipped[1]!.reason).toContain("Faltam colunas");
  });

  it("aceita BOM, aspas e fim de linha do Windows", () => {
    const result = parseSurveyPoints("\uFEFFPonto;N;E;Z\r\n\"A;1\";100;200;10\r\n");

    expect(result.points).toEqual([{ name: "A;1", northing: 100, easting: 200, elevation: 10 }]);
    expect(result.header).toContain("Ponto");
  });

  it("não quebra com texto vazio ou sem colunas obrigatórias", () => {
    expect(parseSurveyPoints("").points).toEqual([]);
    expect(parseSurveyPoints("a;b;c\n", { columns: ["name", "code", "skip"], delimiter: ";", skipRows: 0 }).skippedCount).toBe(1);
  });

  it("lê 100 mil linhas rapidamente", () => {
    const lines = Array.from({ length: 100_000 }, (_, i) => `${i},${7394000 + i},${333000 + i},${700 + (i % 50)},X`);
    const started = performance.now();
    const result = parseSurveyPoints(lines.join("\n"));

    expect(result.points).toHaveLength(100_000);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe("guessSurveyColumns", () => {
  it("escolhe N,E quando o primeiro valor é bem maior (hemisfério sul)", () => {
    expect(guessSurveyColumns([["7394010", "333005", "10"]], ".")).toEqual(["northing", "easting", "elevation"]);
  });
});

describe("serializeSurveyPointsToCsv", () => {
  const points = [
    { name: "P1", easting: 333005.25, northing: 7394010.5, elevation: 751.3, code: "CERCA" },
    { easting: 333015.25, northing: 7394020.5, elevation: 752.1 }
  ];

  it("grava ponto e vírgula e vírgula decimal por padrão, e volta pelo leitor", () => {
    const text = serializeSurveyPointsToCsv(points);

    expect(text.split("\r\n")[0]).toBe("Ponto;N;E;Z;Descricao");
    expect(text).toContain("P1;7394010,500;333005,250;751,300;CERCA");
    expect(text).toContain("2;7394020,500;333015,250;752,100;");

    const back = parseSurveyPoints(text);

    expect(back.points).toHaveLength(2);
    expect(back.points[0]).toMatchObject({ name: "P1", northing: 7394010.5, easting: 333005.25, elevation: 751.3, code: "CERCA" });
  });

  it("aceita vírgula como separador, sem cabeçalho e colunas à escolha", () => {
    const text = serializeSurveyPointsToCsv(points, { delimiter: ",", header: false, columns: ["easting", "northing", "elevation"], decimals: 1 });

    expect(text).toBe("333005.3,7394010.5,751.3\r\n333015.3,7394020.5,752.1\r\n");
  });
});
