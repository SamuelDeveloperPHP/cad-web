import { beforeEach, describe, expect, it } from "vitest";
import { addDatumGrid, createMemoryDatumGridBackend, currentDatumGrids, datumsWithGrid, loadDatumGrids, removeDatumGrid, setDatumGridBackend, DATUM_GRID_MAX_BYTES } from "./datumGrids";

// Grade NTv2 mínima (1 subgrade 2 × 2) escrita à mão, no formato lido pelo parseNtv2.
function tinyGrid(): ArrayBuffer {
  const bytes = new Uint8Array(11 * 16 + 11 * 16 + 4 * 16);
  const view = new DataView(bytes.buffer);
  const label = (offset: number, text: string): void => {
    for (let index = 0; index < text.length; index++) {
      bytes[offset + index] = text.charCodeAt(index);
    }
  };
  const int = (record: number, name: string, value: number): void => {
    label(record * 16, name);
    view.setInt32(record * 16 + 8, value, true);
  };
  const text = (record: number, name: string, value: string): void => {
    label(record * 16, name);
    label(record * 16 + 8, value);
  };
  const double = (base: number, record: number, name: string, value: number): void => {
    label(base + record * 16, name);
    view.setFloat64(base + record * 16 + 8, value, true);
  };

  int(0, "NUM_OREC", 11);
  int(1, "NUM_SREC", 11);
  int(2, "NUM_FILE", 1);
  text(3, "GS_TYPE", "SECONDS");
  text(4, "VERSION", "NTv2.0");
  text(5, "SYSTEM_F", "SAD69");
  text(6, "SYSTEM_T", "SIRGAS");
  double(0, 7, "MAJOR_F", 6378160);
  double(0, 8, "MINOR_F", 6356774.719);
  double(0, 9, "MAJOR_T", 6378137);
  double(0, 10, "MINOR_T", 6356752.314);

  const sub = 11 * 16;

  text(11, "SUB_NAME", "SP");
  label(sub + 16, "PARENT  NONE");
  text(13, "CREATED", "20260101");
  text(14, "UPDATED", "20260101");
  double(sub, 4, "S_LAT", -24 * 3600);
  double(sub, 5, "N_LAT", -23 * 3600);
  double(sub, 6, "E_LONG", 46 * 3600);
  double(sub, 7, "W_LONG", 47 * 3600);
  double(sub, 8, "LAT_INC", 3600);
  double(sub, 9, "LONG_INC", 3600);
  label(sub + 10 * 16, "GS_COUNT");
  view.setInt32(sub + 10 * 16 + 8, 4, true);

  for (let node = 0; node < 4; node++) {
    const at = sub + 11 * 16 + node * 16;

    view.setFloat32(at, 2, true);
    view.setFloat32(at + 4, 1, true);
  }

  return bytes.buffer;
}

const file = (name: string, bytes: ArrayBuffer, size = bytes.byteLength) => ({ name, size, arrayBuffer: async () => bytes });

describe("grades NTv2 do navegador", () => {
  beforeEach(() => setDatumGridBackend(createMemoryDatumGridBackend()));

  it("só aceita grade para os data que têm translações para SIRGAS 2000", () => {
    expect(datumsWithGrid()).toEqual(expect.arrayContaining(["SAD69", "SAD69_96", "CORREGO_ALEGRE"]));
    expect(datumsWithGrid()).not.toContain("SIRGAS2000");
    expect(datumsWithGrid()).not.toContain("WGS84");
  });

  it("guarda, descreve, relê do armazenamento e remove", async () => {
    const entry = await addDatumGrid("SAD69", file("sad69.gsb", tinyGrid()));

    expect(entry).toMatchObject({ datum: "SAD69", fileName: "sad69.gsb", subgrids: 1, nodes: 4, systemFrom: "SAD69" });
    expect(entry.extent.south).toBeCloseTo(-24, 9);
    expect(entry.extent.east).toBeCloseTo(-46, 9);
    expect(currentDatumGrids().SAD69).toBeDefined();

    // Outro leitor, mesmo armazenamento: a grade volta.
    const backend = createMemoryDatumGridBackend();

    setDatumGridBackend(backend);
    await backend.put({ datum: "CORREGO_ALEGRE", fileName: "ca.gsb", savedAt: "2026-01-01T00:00:00.000Z", bytes: tinyGrid() });
    await backend.put({ datum: "SAD69_96", fileName: "ruim.gsb", savedAt: "2026-01-01T00:00:00.000Z", bytes: new ArrayBuffer(10) });
    await loadDatumGrids();
    expect(Object.keys(currentDatumGrids())).toEqual(["CORREGO_ALEGRE"]);

    await removeDatumGrid("CORREGO_ALEGRE");
    expect(Object.keys(currentDatumGrids())).toEqual([]);
    expect(await backend.list()).toHaveLength(1);
  });

  it("recusa datum sem grade, arquivo que não é NTv2 e arquivo grande demais, com mensagem em português", async () => {
    await expect(addDatumGrid("SIRGAS2000", file("x.gsb", tinyGrid()))).rejects.toThrow(/datum de referência/);
    await expect(addDatumGrid("SAD69", file("x.gsb", new ArrayBuffer(4096)))).rejects.toThrow(/NTv2/);
    await expect(addDatumGrid("SAD69", file("x.gsb", tinyGrid(), DATUM_GRID_MAX_BYTES + 1))).rejects.toThrow(/grande demais/);
    expect(Object.keys(currentDatumGrids())).toEqual([]);
  });

  it("trocar a grade do mesmo datum substitui a anterior", async () => {
    await addDatumGrid("SAD69", file("a.gsb", tinyGrid()));
    await addDatumGrid("SAD69", file("b.gsb", tinyGrid()));
    await loadDatumGrids();

    const backend = createMemoryDatumGridBackend();

    setDatumGridBackend(backend);
    await addDatumGrid("SAD69", file("a.gsb", tinyGrid()));
    await addDatumGrid("SAD69", file("b.gsb", tinyGrid()));
    expect((await backend.list()).map((stored) => stored.fileName)).toEqual(["b.gsb"]);
  });
});
