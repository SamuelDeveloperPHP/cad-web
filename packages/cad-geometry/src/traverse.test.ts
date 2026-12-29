import { describe, expect, it } from "vitest";
import {
  azimuthToBearing,
  bearingToAzimuth,
  formatBearing,
  formatDms,
  formatSignedDms,
  nextAzimuth,
  normalizeAzimuth,
  parseAngle,
  parseBearing,
  shoelaceArea,
  signedAzimuthDifference,
  solveTraverse,
  traverseLegCount,
  type TraverseSolveInput
} from "./traverse";

const SECOND = 1 / 3600;

describe("ângulos em graus, minutos e segundos", () => {
  it("lê as formas digitadas", () => {
    expect(parseAngle("45")).toBe(45);
    expect(parseAngle("45,5")).toBe(45.5);
    expect(parseAngle("45.5056")).toBeCloseTo(45.5056, 10);
    expect(parseAngle("45°30'20\"")).toBeCloseTo(45 + 30 / 60 + 20 / 3600, 10);
    expect(parseAngle("45 30 20.5")).toBeCloseTo(45 + 30 / 60 + 20.5 / 3600, 10);
    expect(parseAngle("45-30-20")).toBeCloseTo(45 + 30 / 60 + 20 / 3600, 10);
    expect(parseAngle("45:30:20")).toBeCloseTo(45 + 30 / 60 + 20 / 3600, 10);
    expect(parseAngle("45d30m20s")).toBeCloseTo(45 + 30 / 60 + 20 / 3600, 10);
    expect(parseAngle("45º30’20”")).toBeCloseTo(45 + 30 / 60 + 20 / 3600, 10);
    expect(parseAngle("45°30'")).toBeCloseTo(45.5, 10);
    expect(parseAngle("0°00'05\"")).toBeCloseTo(5 * SECOND, 12);
    expect(parseAngle("  359 59 59,9 ")).toBeCloseTo(359 + 59 / 60 + 59.9 / 3600, 10);
  });

  it("recusa o que não é ângulo", () => {
    for (const text of ["", "  ", "abc", "-5", "45°61'", "45°30'61\"", "45°°30", "1,2,3"]) {
      expect(parseAngle(text), text).toBeNull();
    }
  });

  it("escreve com o arredondamento propagado", () => {
    expect(formatDms(45 + 30 / 60 + 20 / 3600)).toBe("45°30'20\"");
    expect(formatDms(0)).toBe("0°00'00\"");
    expect(formatDms(10 + 59 / 60 + 59.6 / 3600)).toBe("11°00'00\"");
    expect(formatDms(45 + 30 / 60 + 20.5 / 3600, 1)).toBe("45°30'20,5\"");
    expect(formatDms(45 + 30 / 60 + 5.25 / 3600, 2, ".")).toBe("45°30'05.25\"");
    expect(formatSignedDms(20 * SECOND)).toBe("+00°00'20\"");
    expect(formatSignedDms(-5 * SECOND)).toBe("-00°00'05\"");
    expect(formatSignedDms(0)).toBe("00°00'00\"");
  });

  it("normaliza azimutes e diferenças", () => {
    expect(normalizeAzimuth(370)).toBe(10);
    expect(normalizeAzimuth(-10)).toBe(350);
    expect(normalizeAzimuth(360)).toBe(0);
    expect(normalizeAzimuth(359.99999999999)).toBe(0);
    expect(signedAzimuthDifference(350)).toBe(-10);
    expect(signedAzimuthDifference(-350)).toBe(10);
    expect(signedAzimuthDifference(180)).toBe(180);
    expect(signedAzimuthDifference(0)).toBe(0);
  });
});

describe("rumos", () => {
  it("converte nos quatro quadrantes e nos eixos, nos dois sentidos", () => {
    const cases: Array<[number, string, number]> = [
      [45, "NE", 45],
      [135, "SE", 45],
      [225, "SW", 45],
      [315, "NW", 45],
      [0, "NE", 0],
      [90, "NE", 90],
      [180, "SE", 0],
      [270, "NW", 90]
    ];

    for (const [azimuth, quadrant, degrees] of cases) {
      const bearing = azimuthToBearing(azimuth);

      expect(bearing.quadrant).toBe(quadrant);
      expect(bearing.degrees).toBeCloseTo(degrees, 10);
      expect(bearingToAzimuth(bearing)).toBeCloseTo(azimuth, 10);
    }
  });

  it("lê as formas digitadas, em português e inglês", () => {
    const value = 45 + 30 / 60 + 20 / 3600;

    expect(parseBearing("N 45°30'20\" E")).toBeCloseTo(value, 10);
    expect(parseBearing("N45°30'20\"L")).toBeCloseTo(value, 10);
    expect(parseBearing("S 30 E")).toBeCloseTo(150, 10);
    expect(parseBearing("S30W")).toBeCloseTo(210, 10);
    expect(parseBearing("N 30 O")).toBeCloseTo(330, 10);
    expect(parseBearing("N 30 W")).toBeCloseTo(330, 10);
    expect(parseBearing("45°30'20\" NE")).toBeCloseTo(value, 10);
    expect(parseBearing("NE 45 30 20")).toBeCloseTo(value, 10);
    expect(parseBearing("n 10 e")).toBeCloseTo(10, 10);
    expect(parseBearing("N")).toBe(0);
    expect(parseBearing("L")).toBe(90);
    expect(parseBearing("S")).toBe(180);
    expect(parseBearing("O")).toBe(270);
    expect(parseBearing("N 0 E")).toBe(0);
  });

  it("recusa rumo inválido", () => {
    for (const text of ["", "N 91 E", "N 45", "45", "X 45 E", "E 45 N 3", "N 45 S"]) {
      expect(parseBearing(text), text).toBeNull();
    }
  });

  it("escreve o rumo em português por padrão", () => {
    expect(formatBearing(45 + 30 / 60 + 20 / 3600)).toBe("N 45°30'20\" L");
    expect(formatBearing(330)).toBe("N 30°00'00\" O");
    expect(formatBearing(330, 0, false)).toBe("N 30°00'00\" W");
    expect(formatBearing(150)).toBe("S 30°00'00\" L");
    expect(formatBearing(0)).toBe("N 0°00'00\" L");
    // A ida e a volta do texto devolvem o mesmo azimute.
    expect(parseBearing(formatBearing(217.123456, 2))).toBeCloseTo(217.123456, 4);
  });
});

describe("azimute do lado seguinte", () => {
  it("segue o tipo do ângulo", () => {
    // Caminhando para o Norte (0°) e virando para o Leste (90°): à direita medido da ré (180°) é 270°; à esquerda é 90°.
    expect(nextAzimuth(0, 270, "right")).toBeCloseTo(90, 10);
    expect(nextAzimuth(0, 90, "left")).toBeCloseTo(90, 10);
    expect(nextAzimuth(0, 90, "deflectionRight")).toBeCloseTo(90, 10);
    expect(nextAzimuth(0, 90, "deflectionLeft")).toBeCloseTo(270, 10);
  });
});

function rectangleDirections(): TraverseSolveInput {
  return {
    kind: "closed",
    entry: "direction",
    start: { northing: 7_395_000.123, easting: 330_000.456 },
    stations: 4,
    directions: [0, 90, 180, 270],
    distances: [50, 100, 50, 100],
    adjustment: "bowditch"
  };
}

describe("poligonal fechada por azimute e distância", () => {
  it("um retângulo perfeito fecha, tem a área e o perímetro exatos", () => {
    const solution = solveTraverse(rectangleDirections());

    expect(solution.warnings).toEqual([]);
    expect(solution.vertices).toHaveLength(4);
    expect(solution.vertices[1]!.northing).toBeCloseTo(7_395_050.123, 9);
    expect(solution.vertices[1]!.easting).toBeCloseTo(330_000.456, 9);
    expect(solution.vertices[2]!.easting).toBeCloseTo(330_100.456, 9);
    expect(solution.linearError!.total).toBeLessThan(1e-9);
    expect(solution.precisionRatio).toBe(Number.POSITIVE_INFINITY);
    expect(solution.area).toBeCloseTo(5000, 6);
    expect(solution.perimeter).toBeCloseTo(300, 9);
    expect(solution.orientation).toBe("clockwise");
    expect(solution.interiorAngles.every((angle) => Math.abs(angle - 90) < 1e-9)).toBe(true);
    expect(solution.angularError).toBeNull();
    expect(solution.legs.map((leg) => Math.round(leg.azimuth))).toEqual([0, 90, 180, 270]);
  });

  it("no sentido anti-horário a área é a mesma e o sentido vem certo", () => {
    const solution = solveTraverse({ ...rectangleDirections(), directions: [90, 0, 270, 180], distances: [100, 50, 100, 50] });

    expect(solution.orientation).toBe("counterclockwise");
    expect(solution.area).toBeCloseTo(5000, 6);
    expect(solution.interiorAngles.every((angle) => Math.abs(angle - 90) < 1e-9)).toBe(true);
  });


  it("regra da bússola: as correções somam o erro com sinal contrário, proporcionais às distâncias, e a poligonal fecha", () => {
    // O último lado mede 0,10 m a menos: as projeções somam 0,10 m a mais para Leste.
    const solution = solveTraverse({ ...rectangleDirections(), distances: [50, 100, 50, 99.9] });
    const error = solution.linearError!;
    const perimeter = 299.9;

    expect(error.northing).toBeCloseTo(0, 9);
    expect(error.easting).toBeCloseTo(0.1, 9);
    expect(error.total).toBeCloseTo(0.1, 9);
    expect(solution.precisionRatio).toBeCloseTo(perimeter / 0.1, 6);
    expect(solution.measuredPerimeter).toBeCloseTo(perimeter, 9);
    expect(solution.legs[0]!.correctionEasting).toBeCloseTo((-0.1 * 50) / perimeter, 9);
    expect(solution.legs[1]!.correctionEasting).toBeCloseTo((-0.1 * 100) / perimeter, 9);
    expect(solution.legs[3]!.correctionEasting).toBeCloseTo((-0.1 * 99.9) / perimeter, 9);
    expect(solution.legs.reduce((sum, leg) => sum + leg.correctionEasting, 0)).toBeCloseTo(-0.1, 9);
    // O polígono ajustado fecha: a soma das projeções finais é nula.
    expect(solution.legs.reduce((sum, leg) => sum + leg.adjustedDeltaNorthing, 0)).toBeCloseTo(0, 9);
    expect(solution.legs.reduce((sum, leg) => sum + leg.adjustedDeltaEasting, 0)).toBeCloseTo(0, 9);
    expect(solution.perimeter).toBeCloseTo(perimeter, 1);
    expect(solution.area).toBeGreaterThan(4990);
    expect(solution.area).toBeLessThan(5000);
  });

  it("regra do trânsito: cada projeção recebe a parte do seu módulo", () => {
    const solution = solveTraverse({ ...rectangleDirections(), adjustment: "transit", distances: [50, 100, 50, 99.9] });

    // Os lados Norte e Sul não têm projeção Leste: não recebem correção nela.
    expect(Math.abs(solution.legs[0]!.correctionEasting)).toBeLessThan(1e-9);
    expect(Math.abs(solution.legs[2]!.correctionEasting)).toBeLessThan(1e-9);
    expect(solution.legs[1]!.correctionEasting).toBeCloseTo((-0.1 * 100) / 199.9, 9);
    expect(solution.legs[3]!.correctionEasting).toBeCloseTo((-0.1 * 99.9) / 199.9, 9);
    expect(solution.legs.reduce((sum, leg) => sum + leg.adjustedDeltaEasting, 0)).toBeCloseTo(0, 9);
  });

  it("sem ajuste, avisa que não fecha e mantém o ponto de partida", () => {
    const solution = solveTraverse({ ...rectangleDirections(), adjustment: "none", distances: [50, 100, 50, 99.9] });

    expect(solution.warnings.some((warning) => warning.includes("não fecha"))).toBe(true);
    expect(solution.vertices[0]).toEqual({ northing: 7_395_000.123, easting: 330_000.456 });
    expect(solution.linearError!.total).toBeCloseTo(0.1, 9);
    expect(solution.legs.every((leg) => leg.correctionNorthing === 0 && leg.correctionEasting === 0)).toBe(true);
  });

  it("triângulo 3-4-5: 6 m² de área, 12 m de perímetro, sentido horário", () => {
    const solution = solveTraverse({
      kind: "closed",
      entry: "direction",
      start: { northing: 1000, easting: 2000 },
      stations: 3,
      directions: [0, (Math.atan2(4, -3) * 180) / Math.PI, 270],
      distances: [3, 5, 4],
      adjustment: "bowditch"
    });

    expect(solution.warnings).toEqual([]);
    expect(solution.area).toBeCloseTo(6, 9);
    expect(solution.perimeter).toBeCloseTo(12, 9);
    expect(solution.orientation).toBe("clockwise");
    expect(solution.interiorAngles.reduce((sum, angle) => sum + angle, 0)).toBeCloseTo(180, 9);
    expect(solution.interiorAngles[0]).toBeCloseTo(90, 9);
  });

  it("recusa dados incompletos com o motivo", () => {
    expect(solveTraverse({ ...rectangleDirections(), stations: 2 }).warnings[0]).toContain("3 vértices");
    expect(solveTraverse({ ...rectangleDirections(), distances: [50, 100, 50] }).warnings[0]).toContain("distância");
    expect(solveTraverse({ ...rectangleDirections(), distances: [50, 100, 0, 100] }).warnings[0]).toContain("distância");
    expect(solveTraverse({ ...rectangleDirections(), directions: [0, 90, 180] }).warnings[0]).toContain("azimute");
    expect(solveTraverse({ ...rectangleDirections(), start: { northing: Number.NaN, easting: 0 } }).warnings[0]).toContain("primeiro vértice");
    expect(solveTraverse({ ...rectangleDirections(), kind: "connected" }).warnings[0]).toContain("chegada");
    expect(solveTraverse({ ...rectangleDirections(), stations: 2 }).vertices).toEqual([]);
  });

  it("conta os lados de cada tipo de poligonal", () => {
    expect(traverseLegCount("closed", 5)).toBe(5);
    expect(traverseLegCount("open", 5)).toBe(4);
    expect(traverseLegCount("connected", 5)).toBe(4);
    expect(traverseLegCount("open", 1)).toBe(0);
  });
});

describe("área de Gauss", () => {
  it("é positiva no sentido anti-horário (Norte para cima)", () => {
    const counterclockwise = [
      { easting: 0, northing: 0 },
      { easting: 10, northing: 0 },
      { easting: 10, northing: 10 },
      { easting: 0, northing: 10 }
    ];

    expect(shoelaceArea(counterclockwise)).toBeCloseTo(100, 12);
    expect(shoelaceArea([...counterclockwise].reverse())).toBeCloseTo(-100, 12);
    expect(shoelaceArea(counterclockwise.slice(0, 2))).toBe(0);
  });

  it("não perde precisão com coordenadas UTM grandes", () => {
    const base = { northing: 7_395_000.5, easting: 330_000.25 };
    const square = [
      { northing: base.northing, easting: base.easting },
      { northing: base.northing, easting: base.easting + 10 },
      { northing: base.northing + 10, easting: base.easting + 10 },
      { northing: base.northing + 10, easting: base.easting }
    ];

    expect(Math.abs(shoelaceArea(square))).toBeCloseTo(100, 6);
  });
});

// Azimutes e distâncias de uma lista de vértices (E, N): serve para montar poligonais a partir de coordenadas conhecidas.
function legsOf(points: ReadonlyArray<readonly [number, number]>, closed: boolean): { directions: number[]; distances: number[] } {
  const directions: number[] = [];
  const distances: number[] = [];
  const count = closed ? points.length : points.length - 1;

  for (let index = 0; index < count; index += 1) {
    const [e1, n1] = points[index]!;
    const [e2, n2] = points[(index + 1) % points.length]!;

    directions.push(normalizeAzimuth((Math.atan2(e2 - e1, n2 - n1) * 180) / Math.PI));
    distances.push(Math.hypot(e2 - e1, n2 - n1));
  }

  return { directions, distances };
}

describe("poligonal por ângulos horizontais", () => {
  // Quadrado de 100 m percorrido no sentido anti-horário a partir do Norte: 0°, 270°, 180°, 90°.
  const square = (): TraverseSolveInput => ({
    kind: "closed",
    entry: "angle",
    angleType: "right",
    start: { northing: 5000, easting: 1000 },
    startAzimuth: 0,
    stations: 4,
    angles: [90, 90, 90, 90],
    distances: [100, 100, 100, 100],
    adjustment: "bowditch"
  });

  it("ângulos à direita de um quadrado anti-horário dão os azimutes 0, 270, 180 e 90", () => {
    const solution = solveTraverse(square());

    expect(solution.warnings).toEqual([]);
    expect(solution.angularError).toBeCloseTo(0, 9);
    expect(solution.legs.map((leg) => Math.round(leg.azimuth))).toEqual([0, 270, 180, 90]);
    expect(solution.area).toBeCloseTo(10_000, 6);
    expect(solution.orientation).toBe("counterclockwise");
    expect(solution.vertices[2]!.northing).toBeCloseTo(5100, 9);
    expect(solution.vertices[2]!.easting).toBeCloseTo(900, 9);
  });

  it("reparte o erro angular por igual e corrige os azimutes", () => {
    const input = square();
    const solution = solveTraverse({ ...input, angles: [90, 90 + 10 * SECOND, 90, 90 + 5 * SECOND], angularToleranceSeconds: 10 });

    expect(solution.angularError).toBeCloseTo(15 * SECOND, 9);
    expect(solution.angularCorrection).toBeCloseTo((-15 * SECOND) / 4, 9);
    expect(solution.angularTolerance).toBeCloseTo((10 * 2) * SECOND, 9);
    expect(solution.angularWithinTolerance).toBe(true);
    // Os ângulos corrigidos somam o valor teórico (n − 2)·180.
    expect(solution.angles.reduce((sum, angle) => sum + angle!.corrected, 0)).toBeCloseTo(360, 9);
    expect(solution.angles[1]!.correction).toBeCloseTo((-15 * SECOND) / 4, 9);
    // Repartir 15" entre os azimutes desloca os lados em poucos segundos: o fechamento linear sobra em milímetros (o ajuste linear o absorve).
    expect(solution.linearError!.total).toBeLessThan(0.005);
    expect(solution.precisionRatio!).toBeGreaterThan(50_000);
    expect(solution.legs[3]!.measuredAzimuth).toBeCloseTo(90 + 3.75 * SECOND, 9);
    expect(solution.legs.reduce((sum, leg) => sum + leg.adjustedDeltaNorthing, 0)).toBeCloseTo(0, 9);
  });

  it("avisa quando o erro angular passa da tolerância", () => {
    const input = square();
    const solution = solveTraverse({ ...input, angles: [90, 90 + 60 * SECOND, 90, 90], angularToleranceSeconds: 10 });

    expect(solution.angularWithinTolerance).toBe(false);
    expect(solution.warnings.some((warning) => warning.includes("erro angular"))).toBe(true);
  });

  it("ângulos à esquerda, deflexões à direita e à esquerda levam ao mesmo quadrado", () => {
    const left = solveTraverse({ ...square(), angleType: "left", angles: [270, 270, 270, 270] });

    expect(left.angularError).toBeCloseTo(0, 9);
    expect(left.legs.map((leg) => Math.round(leg.azimuth))).toEqual([0, 270, 180, 90]);

    // Deflexão à esquerda de 90° em cada vértice, no sentido anti-horário.
    const deflectionLeft = solveTraverse({ ...square(), angleType: "deflectionLeft", angles: [90, 90, 90, 90] });

    expect(deflectionLeft.angularError).toBeCloseTo(0, 9);
    expect(deflectionLeft.legs.map((leg) => Math.round(leg.azimuth))).toEqual([0, 270, 180, 90]);

    // Deflexão à direita no sentido horário.
    const deflectionRight = solveTraverse({ ...square(), angleType: "deflectionRight", angles: [90, 90, 90, 90] });

    expect(deflectionRight.legs.map((leg) => Math.round(leg.azimuth))).toEqual([0, 90, 180, 270]);
    expect(deflectionRight.orientation).toBe("clockwise");
    expect(deflectionRight.area).toBeCloseTo(10_000, 6);
  });

  it("exige o azimute inicial e os ângulos de todos os vértices", () => {
    const input = square();
    const { startAzimuth: _ignored, ...withoutAzimuth } = input;

    expect(solveTraverse(withoutAzimuth).warnings[0]).toContain("azimute do primeiro lado");
    expect(solveTraverse({ ...input, angles: [90, 90, 90] }).warnings[0]).toContain("ângulo");
  });
});

describe("poligonal ligada e aberta", () => {
  it("ligada: o ajuste leva o último vértice às coordenadas do ponto de chegada", () => {
    const solution = solveTraverse({
      kind: "connected",
      entry: "direction",
      start: { northing: 0, easting: 0 },
      end: { northing: 100, easting: 100 },
      stations: 3,
      directions: [0, 90],
      distances: [100.01, 100],
      adjustment: "bowditch"
    });

    expect(solution.linearError!.northing).toBeCloseTo(0.01, 9);
    expect(solution.linearError!.easting).toBeCloseTo(0, 9);
    expect(solution.precisionRatio).toBeCloseTo(200.01 / 0.01, 4);
    expect(solution.vertices[2]).toEqual({ northing: 100, easting: 100 });
    expect(solution.vertices[1]!.northing).toBeCloseTo(100.01 - (0.01 * 100.01) / 200.01, 9);
    expect(solution.area).toBeNull();
    expect(solution.perimeter).toBeNull();
  });

  it("ligada com ângulos: o azimute de chegada reparte o erro angular entre os vértices intermediários", () => {
    const solution = solveTraverse({
      kind: "connected",
      entry: "angle",
      angleType: "deflectionRight",
      start: { northing: 0, easting: 0 },
      startAzimuth: 0,
      end: { northing: 200, easting: 100, azimuth: 90 },
      stations: 4,
      // Dois vértices de passagem: giram 45° e 45° à direita, mais 20" de erro.
      angles: [0, 45 + 10 * SECOND, 45 + 10 * SECOND, 0],
      distances: [100, 100, 100],
      adjustment: "none",
      angularToleranceSeconds: 30
    });

    expect(solution.angularError).toBeCloseTo(20 * SECOND, 9);
    expect(solution.angularCorrection).toBeCloseTo((-10) * SECOND, 9);
    expect(solution.legs[2]!.measuredAzimuth).toBeCloseTo(90, 9);
    expect(solution.angularWithinTolerance).toBe(true);
  });

  it("ligada com ângulos sem azimute de chegada avisa que não há controle angular", () => {
    const solution = solveTraverse({
      kind: "connected",
      entry: "angle",
      angleType: "deflectionRight",
      start: { northing: 0, easting: 0 },
      startAzimuth: 0,
      end: { northing: 100, easting: 100 },
      stations: 3,
      angles: [0, 90, 0],
      distances: [100, 100],
      adjustment: "bowditch"
    });

    expect(solution.angularError).toBeNull();
    expect(solution.warnings.some((warning) => warning.includes("controle angular"))).toBe(true);
  });

  it("aberta: só soma as projeções, sem erro de fechamento, área ou aviso", () => {
    const solution = solveTraverse({
      kind: "open",
      entry: "direction",
      start: { northing: 10, easting: 20 },
      stations: 3,
      directions: [0, 90],
      distances: [30, 40],
      adjustment: "bowditch"
    });

    expect(solution.warnings).toEqual([]);
    expect(solution.linearError).toBeNull();
    expect(solution.precisionRatio).toBeNull();
    expect(solution.area).toBeNull();
    expect(solution.vertices).toHaveLength(3);
    expect(solution.vertices[2]!.northing).toBeCloseTo(40, 9);
    expect(solution.vertices[2]!.easting).toBeCloseTo(60, 9);
    expect(solution.measuredPerimeter).toBeCloseTo(70, 9);
  });

  it("aberta por ângulos não pede ângulo no primeiro nem no último vértice", () => {
    const solution = solveTraverse({
      kind: "open",
      entry: "angle",
      angleType: "deflectionRight",
      start: { northing: 0, easting: 0 },
      startAzimuth: 0,
      stations: 3,
      angles: [0, 90],
      distances: [10, 10],
      adjustment: "none"
    });

    expect(solution.warnings).toEqual([]);
    expect(solution.vertices[2]!.northing).toBeCloseTo(10, 9);
    expect(solution.vertices[2]!.easting).toBeCloseTo(10, 9);
  });
});

describe("tolerâncias e polígonos inválidos", () => {
  it("avisa quando a precisão linear é pior que a tolerância", () => {
    const base = { ...rectangleDirections(), distances: [50, 100, 50, 99.9] };

    expect(solveTraverse({ ...base, linearToleranceRatio: 2000 }).linearWithinTolerance).toBe(true);

    const rejected = solveTraverse({ ...base, linearToleranceRatio: 5000 });

    expect(rejected.linearWithinTolerance).toBe(false);
    expect(rejected.warnings.some((warning) => warning.includes("precisão"))).toBe(true);
    expect(solveTraverse(base).linearWithinTolerance).toBeNull();
  });

  it("avisa quando os lados se cruzam", () => {
    const { directions, distances } = legsOf(
      [
        [0, 0],
        [10, 10],
        [12, 0],
        [0, 10]
      ],
      true
    );
    const solution = solveTraverse({ kind: "closed", entry: "direction", start: { northing: 0, easting: 0 }, stations: 4, directions, distances, adjustment: "none" });

    expect(solution.warnings.some((warning) => warning.includes("se cruzam"))).toBe(true);
  });

  it("avisa quando os vértices estão alinhados", () => {
    const solution = solveTraverse({ kind: "closed", entry: "direction", start: { northing: 0, easting: 0 }, stations: 3, directions: [0, 0, 180], distances: [10, 10, 20], adjustment: "none" });

    expect(solution.area).toBeCloseTo(0, 9);
    expect(solution.warnings.some((warning) => warning.includes("não tem área"))).toBe(true);
  });

  it("reproduz um polígono irregular conhecido a partir das coordenadas dos vértices", () => {
    // Pentágono irregular (E, N): a área esperada vem da fórmula de Gauss sobre as coordenadas conhecidas.
    const points: Array<readonly [number, number]> = [
      [100, 100],
      [180, 90],
      [215, 150],
      [160, 210],
      [90, 170]
    ];
    const { directions, distances } = legsOf(points, true);
    const expected = Math.abs(shoelaceArea(points.map(([easting, northing]) => ({ easting, northing }))));
    const solution = solveTraverse({ kind: "closed", entry: "direction", start: { northing: 100, easting: 100 }, stations: 5, directions, distances, adjustment: "bowditch" });

    expect(solution.warnings).toEqual([]);
    expect(solution.linearError!.total).toBeLessThan(1e-9);
    expect(solution.area).toBeCloseTo(expected, 6);
    expect(solution.interiorAngles.reduce((sum, angle) => sum + angle, 0)).toBeCloseTo(540, 6);
    expect(solution.vertices[3]!.easting).toBeCloseTo(160, 9);
    expect(solution.vertices[3]!.northing).toBeCloseTo(210, 9);
  });
});
