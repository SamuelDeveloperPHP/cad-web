import { describe, expect, it } from "vitest";
import {
  azimuthDegrees,
  elevationFromReference,
  formatDecimal,
  formatDegreesMinutesSeconds,
  formatLevel,
  formatSlope,
  levelMarkShapes,
  readableAngle,
  slopeInPlan,
  slopeInView,
  slopeMarkShapes,
  tableShapes,
  type AnnotationShape
} from "./annotation";

const texts = (shapes: ReadonlyArray<AnnotationShape>) => shapes.flatMap((shape) => (shape.kind === "text" ? [shape] : []));

describe("formatação de cotas e declividades", () => {
  it("usa vírgula e os sinais de nível", () => {
    expect(formatLevel(12.345, 2)).toBe("+12,35");
    expect(formatLevel(-1.2, 2)).toBe("-1,20");
    expect(formatLevel(0, 2)).toBe("±0,00");
    // Arredonda para zero: não sai "-0,00".
    expect(formatLevel(-0.001, 2)).toBe("±0,00");
    expect(formatDecimal(-0.0001, 3)).toBe("0,000");
  });

  it("escreve a declividade em porcentagem, V:H e graus", () => {
    expect(formatSlope(0.02, "percent", 2)).toBe("2,00%");
    expect(formatSlope(-0.015, "percent", 2)).toBe("1,50%");
    expect(formatSlope(-0.015, "percent", 2, true)).toBe("-1,50%");
    expect(formatSlope(0.015, "percent", 1, true)).toBe("+1,5%");
    expect(formatSlope(1 / 1.5, "ratio", 2)).toBe("1:1,50");
    expect(formatSlope(1, "degrees", 1)).toBe("45,0°");
    expect(formatSlope(0, "ratio", 2)).toBe("0%");
    expect(formatSlope(0.00001, "percent", 2, true)).toBe("0,00%");
  });

  it("calcula azimutes do Norte no sentido horário", () => {
    const origin = { easting: 100, northing: 200 };
    expect(azimuthDegrees(origin, { easting: 100, northing: 210 })).toBe(0);
    expect(azimuthDegrees(origin, { easting: 110, northing: 200 })).toBe(90);
    expect(azimuthDegrees(origin, { easting: 100, northing: 190 })).toBe(180);
    expect(azimuthDegrees(origin, { easting: 90, northing: 200 })).toBe(270);
    expect(azimuthDegrees(origin, origin)).toBeNull();
    expect(formatDegreesMinutesSeconds(123.7517)).toBe('123°45\'06"');
    expect(formatDegreesMinutesSeconds(359.99999)).toBe('0°00\'00"');
  });
});

describe("valores", () => {
  it("lê a cota pela referência vertical, com exagero já descontado", () => {
    // 1 unidade do desenho (mm) = 0,0001 m de cota: exagero de 10 vezes.
    const reference = { y: 100, elevation: 50, metersPerUnit: 0.0001 };
    expect(elevationFromReference(reference, { x: 0, y: -900 })).toBeCloseTo(50.1, 12);
    expect(elevationFromReference(reference, { x: 0, y: 1100 })).toBeCloseTo(49.9, 12);
  });

  it("calcula a declividade em planta e na vista", () => {
    expect(slopeInPlan({ x: 0, y: 0 }, { x: 30, y: 40 }, 10, 11, 1)).toBeCloseTo(0.02, 12);
    expect(slopeInPlan({ x: 1, y: 1 }, { x: 1, y: 1 }, 10, 11, 1)).toBeNull();
    // Sobe 20 unidades no desenho em 100 de extensão, com exagero 10: 2%.
    expect(slopeInView({ x: 0, y: 0 }, { x: 100, y: -20 }, 10)).toBeCloseTo(0.02, 12);
    expect(slopeInView({ x: 100, y: -20 }, { x: 0, y: 0 }, 10)).toBeCloseTo(-0.02, 12);
    expect(slopeInView({ x: 0, y: 0 }, { x: 0, y: 5 }, 1)).toBeNull();
  });
});

describe("desenho das anotações", () => {
  it("põe o texto da cota do lado do ponto de texto", () => {
    const base = { symbol: "plan" as const, position: { x: 0, y: 0 }, textHeight: 10, value: "+1,00", label: "PISO" };
    const right = texts(levelMarkShapes({ ...base, textPoint: { x: 20, y: -20 } }));
    const left = texts(levelMarkShapes({ ...base, textPoint: { x: -20, y: -20 } }));

    expect(right.map((item) => item.content)).toEqual(["+1,00", "PISO"]);
    expect(right[0]!.horizontalAlign).toBe("left");
    expect(left[0]!.horizontalAlign).toBe("right");
  });

  it("desenha o símbolo de corte com o vértice do triângulo no ponto cotado", () => {
    const shapes = levelMarkShapes({ symbol: "section", position: { x: 5, y: 7 }, textPoint: { x: 12, y: -1 }, textHeight: 10, value: "±0,00" });
    const triangle = shapes.find((shape) => shape.kind === "polygon");

    expect(triangle?.kind === "polygon" && triangle.points[0]).toEqual({ x: 5, y: 7 });
  });

  it("mantém o texto da declividade legível nos quatro sentidos", () => {
    expect(readableAngle(Math.PI)).toBe(0);
    expect(readableAngle(Math.PI / 2)).toBeCloseTo(-Math.PI / 2, 12);
    expect(readableAngle(-Math.PI / 2)).toBeCloseTo(-Math.PI / 2, 12);

    const shapes = slopeMarkShapes({ start: { x: 100, y: 0 }, end: { x: 0, y: 0 }, textHeight: 10, value: "2,00%", towardsEnd: true, startText: "1,00" });
    const value = texts(shapes)[0]!;
    const head = shapes.find((shape) => shape.kind === "polygon")!;

    expect(value.rotation).toBe(0);
    // Acima da seta e centrado no trecho.
    expect(value.position).toEqual({ x: 50, y: -4 });
    // A ponta aponta para o fim (à esquerda).
    expect(head.kind === "polygon" && head.points[0]!.x).toBeLessThan(50);
    expect(texts(shapes).map((item) => item.content)).toEqual(["2,00%", "1,00"]);
  });

  it("monta a tabela em blocos lado a lado, com rodapé", () => {
    const columns = [{ header: "Ponto", align: "center" as const }, { header: "E (m)", align: "right" as const }];
    const rows = [["P1", "1,00"], ["P2", "2,00"], ["P3", "3,00"]];
    const single = tableShapes({ position: { x: 0, y: 0 }, textHeight: 10, title: "PONTOS", columns, rows });
    const split = tableShapes({ position: { x: 0, y: 0 }, textHeight: 10, title: "PONTOS", columns, rows, rowsPerBlock: 2, footer: ["Área: 1,00 m²"] });

    expect(single.height).toBeCloseTo(24 + 18 * 4, 9);
    expect(split.height).toBeCloseTo(24 + 18 * 3 + 18, 9);
    expect(split.width).toBeGreaterThan(single.width);
    // Os cabeçalhos se repetem em cada bloco.
    expect(texts(split.shapes).filter((item) => item.content === "Ponto")).toHaveLength(2);
    expect(texts(split.shapes).map((item) => item.content)).toContain("Área: 1,00 m²");
  });
});
