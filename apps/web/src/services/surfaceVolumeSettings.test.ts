import { describe, expect, it } from "vitest";
import { DEFAULT_SURFACE_VOLUME_SETTINGS, SURFACE_VOLUME_STORAGE_KEY, loadSurfaceVolumeSettings, saveSurfaceVolumeSettings } from "./surfaceVolumeSettings";

function memoryStorage(initial?: string) {
  const data = new Map<string, string>(initial === undefined ? [] : [[SURFACE_VOLUME_STORAGE_KEY, initial]]);

  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) };
}

describe("preferências do volume entre superfícies", () => {
  it("devolve o padrão sem nada guardado ou com JSON quebrado", () => {
    expect(loadSurfaceVolumeSettings(memoryStorage())).toEqual(DEFAULT_SURFACE_VOLUME_SETTINGS);
    expect(loadSurfaceVolumeSettings(memoryStorage("{quebrado"))).toEqual(DEFAULT_SURFACE_VOLUME_SETTINGS);
    expect(loadSurfaceVolumeSettings(null)).toEqual(DEFAULT_SURFACE_VOLUME_SETTINGS);
  });

  it("guarda e relê, descartando campos inválidos", () => {
    const storage = memoryStorage();
    const settings = { ...DEFAULT_SURFACE_VOLUME_SETTINGS, isopachInterval: 1, plotScale: 250, drawTable: false, baseBreaklines: true };

    saveSurfaceVolumeSettings(settings, storage);
    expect(loadSurfaceVolumeSettings(storage)).toEqual(settings);

    const dirty = memoryStorage(JSON.stringify({ isopachInterval: -3, plotScale: 0, drawTable: "sim", replace: false }));

    expect(loadSurfaceVolumeSettings(dirty)).toEqual({ ...DEFAULT_SURFACE_VOLUME_SETTINGS, replace: false });
  });
});
