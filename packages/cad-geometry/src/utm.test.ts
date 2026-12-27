import { describe, expect, it } from "vitest";
import { latLonToUtm, utmCentralMeridian, utmToLatLon, utmZoneForLongitude } from "./utm";

describe("UTM", () => {
  it("acha o fuso e o meridiano central", () => {
    expect(utmZoneForLongitude(-46.63)).toBe(23);
    expect(utmZoneForLongitude(2.29)).toBe(31);
    expect(utmZoneForLongitude(-180)).toBe(1);
    expect(utmZoneForLongitude(179.9)).toBe(60);
    expect(utmCentralMeridian(23)).toBe(-45);
  });

  it("converte para valores conhecidos (WGS 84)", () => {
    // Torre Eiffel: 48.8584° N, 2.2945° E → 31N; valores conferidos com a série de Snyder (USGS PP1395).
    const eiffel = latLonToUtm({ latitude: 48.8584, longitude: 2.2945 }, "WGS84");

    expect(eiffel.zone).toBe(31);
    expect(eiffel.hemisphere).toBe("N");
    expect(eiffel.easting).toBeCloseTo(448252.0, 1);
    expect(eiffel.northing).toBeCloseTo(5411954.91, 1);
  });

  it("no meridiano central a longitude fica em 500 000 m e o hemisfério sul soma 10 000 000 m", () => {
    const point = latLonToUtm({ latitude: -23.5, longitude: -45 }, "SIRGAS2000");

    expect(point.zone).toBe(23);
    expect(point.hemisphere).toBe("S");
    expect(point.easting).toBeCloseTo(500000, 6);
    // Arco meridiano de 23,5° vezes k0 ≈ 2 600 km; o sul parte de 10 000 km.
    expect(point.northing).toBeGreaterThan(7.3e6);
    expect(point.northing).toBeLessThan(7.5e6);
  });

  it("ida e volta mantém a posição (< 1 mm) em vários pontos do Brasil", () => {
    for (const [latitude, longitude] of [[-23.5505, -46.6333], [-3.119, -60.0217], [-30.0346, -51.2177], [5.2, -60.7], [-33.7, -53.4]] as const) {
      const utm = latLonToUtm({ latitude, longitude }, "SIRGAS2000");
      const back = utmToLatLon(utm, "SIRGAS2000");

      expect(back.latitude).toBeCloseTo(latitude, 9);
      expect(back.longitude).toBeCloseTo(longitude, 9);
    }
  });

  it("aceita um fuso forçado (pontos fora do fuso natural)", () => {
    const natural = latLonToUtm({ latitude: -20, longitude: -48.5 }, "SIRGAS2000");
    const forced = latLonToUtm({ latitude: -20, longitude: -48.5 }, "SIRGAS2000", 23);

    expect(natural.zone).toBe(22);
    expect(forced.zone).toBe(23);
    expect(utmToLatLon(forced).longitude).toBeCloseTo(-48.5, 9);
  });
});
