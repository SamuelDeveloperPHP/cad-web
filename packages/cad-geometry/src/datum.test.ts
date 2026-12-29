import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DATUM_TRANSLATIONS_TO_SIRGAS2000,
  describeDatumTransform,
  geocentricToGeodetic,
  geodeticToGeocentric,
  isSameDatumSystem,
  transformGeodetic,
  transformUtm,
  utmSimilarityAt
} from "./datum";
import { GEODETIC_DATUMS, GEODETIC_DATUM_IDS, isGeodeticDatum, latLonToUtm, utmToLatLon, type GeodeticDatum } from "./utm";
import { parseNtv2, type Ntv2Grid } from "./ntv2";

// Vetores gerados com o PROJ (pyproj 3.8.0 / PROJ 9.8.1): ver a seção de testes de docs/MVP 6.1.1 — Datums.md.
type Vectors = {
  generator: { pyproj: string; proj: string };
  datums: Record<string, { epsg: number; ellipsoid: string; shiftToSirgas2000: [number, number, number] | null }>;
  geodetic: Array<{ place: string; datum: GeodeticDatum; in: [number, number]; toSirgas: [number, number]; fromSirgas: [number, number] }>;
  utm: Array<{ place: string; datum: GeodeticDatum; zone: number; hemisphere: "N" | "S"; latitude: number; longitude: number; easting: number; northing: number }>;
  utmToUtm: Array<{
    place: string;
    from: { datum: GeodeticDatum; zone: number; hemisphere: "N" | "S"; easting: number; northing: number };
    to: { datum: GeodeticDatum; zone: number; hemisphere: "N" | "S"; easting: number; northing: number };
  }>;
};

const vectors = JSON.parse(readFileSync(new URL("../test-vectors/datums-proj.json", import.meta.url), "utf8")) as Vectors;

describe("tabela de data", () => {
  it("traz os cinco data com o elipsoide e o código EPSG certos", () => {
    expect(GEODETIC_DATUM_IDS).toEqual(["SIRGAS2000", "WGS84", "SAD69", "SAD69_96", "CORREGO_ALEGRE"]);
    expect(GEODETIC_DATUMS.CORREGO_ALEGRE).toMatchObject({ a: 6378388, invF: 297, epsg: 4225 });
    expect(GEODETIC_DATUMS.SAD69_96.epsg).toBe(5527);
    expect(isGeodeticDatum("SAD69")).toBe(true);
    expect(isGeodeticDatum("NAD27")).toBe(false);
    expect(isGeodeticDatum("toString")).toBe(false);
    expect(isGeodeticDatum(undefined)).toBe(false);
  });

  it("os parâmetros do código são os do PROJ que geraram os vetores", () => {
    for (const [name, info] of Object.entries(vectors.datums)) {
      const datum = name as GeodeticDatum;
      const translations = DATUM_TRANSLATIONS_TO_SIRGAS2000[datum];

      expect(GEODETIC_DATUMS[datum].epsg).toBe(info.epsg);
      expect(translations ?? null).toEqual(info.shiftToSirgas2000);
    }
  });
});

describe("geocêntrica", () => {
  it("ida e volta fica abaixo de 1e-12 grau em todo o Brasil", () => {
    for (const [latitude, longitude] of [[-33.7, -53.4], [-23.55, -46.63], [0, -51], [4.9, -60.1], [-3.85, -32.4], [-8.2, -73.9]] as const) {
      for (const datum of GEODETIC_DATUM_IDS) {
        const [x, y, z] = geodeticToGeocentric({ latitude, longitude }, GEODETIC_DATUMS[datum]);
        const back = geocentricToGeodetic(x, y, z, GEODETIC_DATUMS[datum]);

        expect(Math.abs(back.latitude - latitude)).toBeLessThan(1e-12);
        expect(Math.abs(back.longitude - longitude)).toBeLessThan(1e-12);
      }
    }
  });
});

describe("projeção UTM contra o PROJ", () => {
  it("latitude/longitude → UTM bate com o PROJ (< 0,1 mm) em todos os data, fusos naturais e forçados", () => {
    expect(vectors.utm.length).toBeGreaterThan(200);

    for (const vector of vectors.utm) {
      const utm = latLonToUtm({ latitude: vector.latitude, longitude: vector.longitude }, vector.datum, vector.zone);

      expect(utm.hemisphere).toBe(vector.hemisphere);
      expect(Math.abs(utm.easting - vector.easting), `${vector.place} ${vector.datum} fuso ${vector.zone}: E`).toBeLessThan(1e-4);
      expect(Math.abs(utm.northing - vector.northing), `${vector.place} ${vector.datum} fuso ${vector.zone}: N`).toBeLessThan(1e-4);
    }
  });

  it("UTM → latitude/longitude volta ao ponto de origem (< 1e-9 grau)", () => {
    for (const vector of vectors.utm) {
      const back = utmToLatLon({ zone: vector.zone, hemisphere: vector.hemisphere, easting: vector.easting, northing: vector.northing }, vector.datum);

      expect(Math.abs(back.latitude - vector.latitude)).toBeLessThan(1e-9);
      expect(Math.abs(back.longitude - vector.longitude)).toBeLessThan(1e-9);
    }
  });

  it("hemisfério forçado mantém a convenção sul para pontos ao norte do Equador", () => {
    const north = latLonToUtm({ latitude: 0.5, longitude: -51 }, "SIRGAS2000", 22);
    const forced = latLonToUtm({ latitude: 0.5, longitude: -51 }, "SIRGAS2000", 22, "S");

    expect(north.hemisphere).toBe("N");
    expect(forced.hemisphere).toBe("S");
    expect(forced.northing - north.northing).toBeCloseTo(10_000_000, 6);
    expect(forced.easting).toBeCloseTo(north.easting, 9);
    expect(utmToLatLon(forced).latitude).toBeCloseTo(0.5, 10);
  });
});

describe("troca de datum contra o PROJ", () => {
  it("cada datum ↔ SIRGAS 2000 bate com o PROJ (< 1e-10 grau, 0,01 mm)", () => {
    for (const vector of vectors.geodetic) {
      const point = { latitude: vector.in[0], longitude: vector.in[1] };
      const to = transformGeodetic(point, vector.datum, "SIRGAS2000");
      const from = transformGeodetic(point, "SIRGAS2000", vector.datum);
      const label = `${vector.place} ${vector.datum}`;

      expect(Math.abs(to.latitude - vector.toSirgas[0]), `${label} → SIRGAS lat`).toBeLessThan(1e-10);
      expect(Math.abs(to.longitude - vector.toSirgas[1]), `${label} → SIRGAS lon`).toBeLessThan(1e-10);
      expect(Math.abs(from.latitude - vector.fromSirgas[0]), `SIRGAS → ${label} lat`).toBeLessThan(1e-10);
      expect(Math.abs(from.longitude - vector.fromSirgas[1]), `SIRGAS → ${label} lon`).toBeLessThan(1e-10);
    }
  });

  it("UTM → UTM completo (datum e fuso) bate com o PROJ em menos de 1 mm", () => {
    expect(vectors.utmToUtm.length).toBeGreaterThan(300);

    for (const vector of vectors.utmToUtm) {
      const result = transformUtm(
        { zone: vector.from.zone, hemisphere: vector.from.hemisphere, easting: vector.from.easting, northing: vector.from.northing },
        vector.from.datum,
        vector.to.datum,
        { zone: vector.to.zone }
      );
      const label = `${vector.place} ${vector.from.datum}→${vector.to.datum} fuso ${vector.from.zone}→${vector.to.zone}`;

      expect(result.zone).toBe(vector.to.zone);
      expect(result.hemisphere).toBe(vector.to.hemisphere);
      expect(Math.abs(result.easting - vector.to.easting), `${label}: E`).toBeLessThan(1e-3);
      expect(Math.abs(result.northing - vector.to.northing), `${label}: N`).toBeLessThan(1e-3);
    }
  });

  it("a ida e a volta devolvem a coordenada original (< 1 mm: a altura elipsoidal descartada em cada passo, como no PROJ, deixa décimos de mm)", () => {
    for (const vector of vectors.utmToUtm) {
      const source = { zone: vector.from.zone, hemisphere: vector.from.hemisphere, easting: vector.from.easting, northing: vector.from.northing };
      const there = transformUtm(source, vector.from.datum, vector.to.datum, { zone: vector.to.zone });
      const back = transformUtm(there, vector.to.datum, vector.from.datum, { zone: source.zone, hemisphere: source.hemisphere });

      expect(Math.abs(back.easting - source.easting)).toBeLessThan(1e-3);
      expect(Math.abs(back.northing - source.northing)).toBeLessThan(1e-3);
    }
  });

  it("SIRGAS 2000 e WGS 84 são o mesmo sistema; os outros pares passam pelo SIRGAS 2000", () => {
    expect(isSameDatumSystem("SIRGAS2000", "WGS84")).toBe(true);
    expect(isSameDatumSystem("SAD69", "SAD69")).toBe(true);
    expect(isSameDatumSystem("SAD69", "SAD69_96")).toBe(false);
    expect(isSameDatumSystem("SAD69", "WGS84")).toBe(false);

    const direct = transformGeodetic({ latitude: -23.5, longitude: -46.6 }, "SAD69", "CORREGO_ALEGRE");
    const sirgas = transformGeodetic({ latitude: -23.5, longitude: -46.6 }, "SAD69", "SIRGAS2000");
    const viaSirgas = transformGeodetic(sirgas, "SIRGAS2000", "CORREGO_ALEGRE");

    expect(direct.latitude).toBeCloseTo(viaSirgas.latitude, 12);
    expect(direct.longitude).toBeCloseTo(viaSirgas.longitude, 12);
    expect(direct.method).toBe("translations");
    expect(transformGeodetic({ latitude: -23.5, longitude: -46.6 }, "SIRGAS2000", "WGS84").method).toBe("identity");
  });

  it("a mudança de SAD 69 para SIRGAS 2000 é da ordem de 60 a 70 m no sudeste", () => {
    const sad = latLonToUtm({ latitude: -23.55, longitude: -46.63 }, "SAD69");
    const sirgas = transformUtm(sad, "SAD69", "SIRGAS2000");

    expect(sirgas.zone).toBe(sad.zone);
    // Um deslocamento no plano de 60–70 m, conhecido do SAD 69 → SIRGAS 2000 no Sudeste.
    expect(Math.hypot(sirgas.easting - sad.easting, sirgas.northing - sad.northing)).toBeGreaterThan(55);
    expect(Math.hypot(sirgas.easting - sad.easting, sirgas.northing - sad.northing)).toBeLessThan(75);
  });
});

describe("semelhança local (rotação e escala)", () => {
  it("só trocar de datum no mesmo fuso desloca: rotação e escala ficam em 1e-5", () => {
    const similarity = utmSimilarityAt({ zone: 23, hemisphere: "S", easting: 333000, northing: 7395000 }, "SAD69", "SIRGAS2000");

    expect(Math.abs(similarity.rotation)).toBeLessThan(1e-5);
    expect(Math.abs(similarity.scale - 1)).toBeLessThan(1e-4);
    expect(similarity.shear).toBeLessThan(1e-7);
    expect(similarity.target.zone).toBe(23);
  });

  it("trocar de fuso gira o norte da quadrícula pela diferença de convergência e muda a escala", () => {
    // Ponto a 3° do meridiano central do fuso 22 (−51°) e a 3° do fuso 23 (−45°): longitude −48° vale nos dois lados.
    const source = latLonToUtm({ latitude: -20, longitude: -47.9 }, "SIRGAS2000", 22);
    const similarity = utmSimilarityAt(source, "SIRGAS2000", "SIRGAS2000", { zone: 23 });
    // Convergência γ ≈ Δλ·sen φ: fuso 22 → (−47,9 − (−51))·sen(−20°) ≈ −1,06°; fuso 23 → (−47,9 − (−45))·sen(−20°) ≈ +0,99°.
    // O rumo de quadrícula é o azimute verdadeiro menos γ; ao passar do fuso 22 para o 23 o norte gira γ23 − γ22 (≈ +2,05°, anti-horário).
    const gamma22 = (-47.9 + 51) * Math.sin((-20 * Math.PI) / 180);
    const gamma23 = (-47.9 + 45) * Math.sin((-20 * Math.PI) / 180);
    const expected = (gamma23 - gamma22) * (Math.PI / 180);

    expect(similarity.rotation).toBeCloseTo(expected, 3);
    expect(similarity.scale).toBeGreaterThan(0.9995);
    expect(similarity.scale).toBeLessThan(1.0015);
    expect(similarity.shear).toBeLessThan(1e-9);
  });

  it("a semelhança reproduz a conversão exata a poucos milímetros num raio de 1 km", () => {
    const source = { zone: 22 as const, hemisphere: "S" as const, easting: 790000, northing: 7790000 };
    const similarity = utmSimilarityAt(source, "SAD69", "SIRGAS2000", { zone: 23 });
    const cos = Math.cos(similarity.rotation) * similarity.scale;
    const sin = Math.sin(similarity.rotation) * similarity.scale;

    for (const [de, dn] of [[1000, 0], [-1000, 0], [0, 1000], [0, -1000], [700, 700], [-700, 700]] as const) {
      const exact = transformUtm({ ...source, easting: source.easting + de, northing: source.northing + dn }, "SAD69", "SIRGAS2000", { zone: 23, hemisphere: "S" });
      const approx = { easting: similarity.target.easting + cos * de - sin * dn, northing: similarity.target.northing + sin * de + cos * dn };

      expect(Math.hypot(approx.easting - exact.easting, approx.northing - exact.northing)).toBeLessThan(0.01);
    }
  });
});

describe("descrição da troca de datum", () => {
  it("lista os passos e a precisão nominal", () => {
    expect(describeDatumTransform("SIRGAS2000", "WGS84")).toEqual({ identity: true, steps: [] });
    const sad = describeDatumTransform("SAD69", "SIRGAS2000");

    expect(sad.identity).toBe(false);
    expect(sad.steps).toEqual([{ from: "SAD69", to: "SIRGAS2000", translations: [-67.35, 3.88, -38.22], accuracyMeters: 5 }]);
    expect(describeDatumTransform("SAD69", "CORREGO_ALEGRE").steps).toHaveLength(2);
    expect(describeDatumTransform("SIRGAS2000", "CORREGO_ALEGRE").steps[0]!.translations).toEqual([206.05, -168.28, 3.82]);
  });
});

// ------------------------------------------------------------------------------------------------
// Grades NTv2: arquivos sintéticos lidos pelo PROJ (hgridshift) e pelo leitor daqui
// ------------------------------------------------------------------------------------------------

type GridVector = { name: string; base64: string; cases: Array<{ in: [number, number]; forward: [number, number] | null; inverse: [number, number] | null }> };

const gridVectors = JSON.parse(readFileSync(new URL("../test-vectors/ntv2-proj.json", import.meta.url), "utf8")) as GridVector[];

const bytesOf = (base64: string): Uint8Array => new Uint8Array(Buffer.from(base64, "base64"));

describe("grade NTv2", () => {
  it("lê o cabeçalho e as subgrades (little e big endian)", () => {
    const little = parseNtv2(bytesOf(gridVectors[0]!.base64));
    const big = parseNtv2(bytesOf(gridVectors[1]!.base64));

    expect(little.version).toBe("NTv2.0");
    expect(little.systemFrom).toBe("SAD69");
    // O cabeçalho NTv2 guarda 8 caracteres por campo.
    expect(little.systemTo).toBe("SIRGAS20");
    expect(little.subgrids).toHaveLength(1);
    expect(little.subgrids[0]).toMatchObject({ name: "BRASIL", parent: "NONE", south: -26, north: -20, west: -50, east: -44, rows: 7, cols: 7 });
    expect(little.nodes).toBe(49);
    expect(Array.from(big.subgrids[0]!.latShift)).toEqual(Array.from(little.subgrids[0]!.latShift));
    expect(Array.from(big.subgrids[0]!.lonShift)).toEqual(Array.from(little.subgrids[0]!.lonShift));
    expect(parseNtv2(bytesOf(gridVectors[2]!.base64)).subgrids.map((subgrid) => subgrid.name)).toEqual(["PAI", "FILHO"]);
  });

  for (const vector of gridVectors) {
    it(`a interpolação e o inverso coincidem com o hgridshift do PROJ (${vector.name})`, () => {
      const grid = parseNtv2(bytesOf(vector.base64));
      const sirgas: DatumGridCase = { SAD69: grid };

      for (const testCase of vector.cases) {
        const point = { latitude: testCase.in[0], longitude: testCase.in[1] };
        const forward = transformGeodetic(point, "SAD69", "SIRGAS2000", sirgas);
        const inverse = transformGeodetic(point, "SIRGAS2000", "SAD69", sirgas);
        const label = `${vector.name} ${testCase.in.join(",")}`;

        if (testCase.forward === null) {
          // Fora da grade o PROJ não responde; aqui valem as três translações e o aviso de que a grade não cobriu.
          expect(forward.gridMiss, label).toBe(true);
          expect(forward.method, label).toBe("translations");
        } else {
          expect(forward.method, label).toBe("grid");
          expect(Math.abs(forward.latitude - testCase.forward[0]), `${label} lat`).toBeLessThan(2e-10);
          expect(Math.abs(forward.longitude - testCase.forward[1]), `${label} lon`).toBeLessThan(2e-10);
        }

        if (testCase.inverse !== null) {
          expect(inverse.method, label).toBe("grid");
          expect(Math.abs(inverse.latitude - testCase.inverse[0]), `${label} inv lat`).toBeLessThan(2e-10);
          expect(Math.abs(inverse.longitude - testCase.inverse[1]), `${label} inv lon`).toBeLessThan(2e-10);
        }
      }
    });
  }

  it("escolhe a subgrade mais fina e volta à mais grossa fora dela", () => {
    const grid = parseNtv2(bytesOf(gridVectors[2]!.base64));
    const withGrid = { SAD69: grid };
    const inChild = transformGeodetic({ latitude: -23.5, longitude: -46.5 }, "SAD69", "SIRGAS2000", withGrid);
    const outChild = transformGeodetic({ latitude: -22.9, longitude: -46.5 }, "SAD69", "SIRGAS2000", withGrid);
    const asParent = parseNtv2(bytesOf(gridVectors[2]!.base64));
    const parentOnly: Ntv2Grid = { ...asParent, subgrids: [asParent.subgrids[0]!] };
    const sameInParent = transformGeodetic({ latitude: -23.5, longitude: -46.5 }, "SAD69", "SIRGAS2000", { SAD69: parentOnly });

    expect(inChild.method).toBe("grid");
    expect(outChild.method).toBe("grid");
    // O filho tem outro campo de deslocamentos: o resultado muda de verdade quando a subgrade fina entra.
    expect(Math.abs(inChild.latitude - sameInParent.latitude)).toBeGreaterThan(1e-5);
  });

  it("grade ausente para um dos data cai nas translações, sem aviso", () => {
    const result = transformGeodetic({ latitude: -23, longitude: -47 }, "SAD69", "SIRGAS2000", {});

    expect(result).toMatchObject({ method: "translations", gridMiss: false });
  });

  it("recusa arquivos que não são grade NTv2, truncados ou em outra unidade", () => {
    const valid = bytesOf(gridVectors[0]!.base64);

    expect(() => parseNtv2(new Uint8Array(10))).toThrow(/pequeno demais/);
    expect(() => parseNtv2(new TextEncoder().encode("x".repeat(400)))).toThrow(/não é uma grade NTv2/);
    expect(() => parseNtv2(valid.slice(0, valid.length - 400))).toThrow(/truncada/);
    expect(() => parseNtv2(valid.slice(0, 300))).toThrow(/truncada/);

    const minutes = valid.slice();
    minutes.set(new TextEncoder().encode("MINUTES "), 3 * 16 + 8);

    expect(() => parseNtv2(minutes)).toThrow(/segundos de arco/);

    const corrupt = valid.slice();
    // O número de nós da subgrade deixa de bater com os limites.
    new DataView(corrupt.buffer).setInt32(11 * 16 + 10 * 16 + 8, 50, true);

    expect(() => parseNtv2(corrupt)).toThrow(/nós/);
  });
});

type DatumGridCase = Partial<Record<GeodeticDatum, Ntv2Grid>>;
