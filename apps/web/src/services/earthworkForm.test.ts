import { describe, expect, it } from "vitest";
import { formatStationPairs, nextMaterialId, nextMaterialName, parseStationPairs } from "./earthworkForm";

describe("campos de pares estaca: valor", () => {
  it("lê vírgula decimal, ordena por estaca e ignora separadores sobrando", () => {
    expect(parseStationPairs("100: 2; 0: 1,5;\n50: 1,75;")).toEqual({
      pairs: [{ station: 0, value: 1.5 }, { station: 50, value: 1.75 }, { station: 100, value: 2 }],
      error: null
    });
    expect(parseStationPairs("   ")).toEqual({ pairs: [], error: null });
  });

  it("aponta o par com formato errado e a estaca repetida", () => {
    expect(parseStationPairs("10: 2; abc").error).toMatch(/abc/);
    expect(parseStationPairs("10: 2: 3").error).toMatch(/formato/);
    expect(parseStationPairs("10: 2; 10: 3").error).toMatch(/mais de uma vez/);
  });

  it("escreve de volta o que lê", () => {
    const pairs = parseStationPairs("0: 1,5; 100: 2").pairs;

    expect(formatStationPairs(pairs)).toBe("0: 1,5; 100: 2");
    expect(parseStationPairs(formatStationPairs(pairs)).pairs).toEqual(pairs);
  });

  it("sugere id e nome sem repetir os existentes", () => {
    expect(nextMaterialId([])).toBe("mat_1");
    expect(nextMaterialId([{ id: "mat_2", name: "A", reusable: true }])).toBe("mat_3");
    expect(nextMaterialName([])).toBe("Solo");
    expect(nextMaterialName([{ id: "mat_1", name: "Solo", reusable: true }])).toBe("Rocha");
    expect(nextMaterialName([{ id: "a", name: "Solo", reusable: true }, { id: "b", name: "Rocha", reusable: false }, { id: "c", name: "Rocha sã", reusable: false }])).toBe("Camada 4");
  });
});
