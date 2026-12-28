/**
 * Preferências do volume entre superfícies, lembradas no navegador (não vão para o desenho): equidistância das
 * curvas de espessura, escala do texto e as caixas de seleção. As camadas escolhidas não são lembradas porque
 * cada desenho tem as suas.
 */

export type SurfaceVolumeSettings = Readonly<{
  isopachInterval: number;
  plotScale: number;
  drawTable: boolean;
  replace: boolean;
  baseBreaklines: boolean;
  compareBreaklines: boolean;
}>;

export const SURFACE_VOLUME_STORAGE_KEY = "cad-web:surface-volume";

export const DEFAULT_SURFACE_VOLUME_SETTINGS: SurfaceVolumeSettings = {
  isopachInterval: 0.5,
  plotScale: 500,
  drawTable: true,
  replace: true,
  baseBreaklines: false,
  compareBreaklines: false
};

/** Lê as preferências guardadas; valor ausente, quebrado ou fora da faixa volta ao padrão. */
export function loadSurfaceVolumeSettings(storage: Pick<Storage, "getItem"> | null = typeof localStorage === "undefined" ? null : localStorage): SurfaceVolumeSettings {
  try {
    const raw = storage?.getItem(SURFACE_VOLUME_STORAGE_KEY);
    const parsed: unknown = raw === null || raw === undefined ? null : JSON.parse(raw);

    if (typeof parsed !== "object" || parsed === null) return DEFAULT_SURFACE_VOLUME_SETTINGS;

    const value = parsed as Record<string, unknown>;
    const positive = (candidate: unknown, fallback: number): number => (typeof candidate === "number" && Number.isFinite(candidate) && candidate >= 0 ? candidate : fallback);
    const flag = (candidate: unknown, fallback: boolean): boolean => (typeof candidate === "boolean" ? candidate : fallback);
    const scale = positive(value.plotScale, DEFAULT_SURFACE_VOLUME_SETTINGS.plotScale);

    return {
      isopachInterval: positive(value.isopachInterval, DEFAULT_SURFACE_VOLUME_SETTINGS.isopachInterval),
      plotScale: scale > 0 ? scale : DEFAULT_SURFACE_VOLUME_SETTINGS.plotScale,
      drawTable: flag(value.drawTable, DEFAULT_SURFACE_VOLUME_SETTINGS.drawTable),
      replace: flag(value.replace, DEFAULT_SURFACE_VOLUME_SETTINGS.replace),
      baseBreaklines: flag(value.baseBreaklines, DEFAULT_SURFACE_VOLUME_SETTINGS.baseBreaklines),
      compareBreaklines: flag(value.compareBreaklines, DEFAULT_SURFACE_VOLUME_SETTINGS.compareBreaklines)
    };
  } catch {
    return DEFAULT_SURFACE_VOLUME_SETTINGS;
  }
}

export function saveSurfaceVolumeSettings(settings: SurfaceVolumeSettings, storage: Pick<Storage, "setItem"> | null = typeof localStorage === "undefined" ? null : localStorage): void {
  try {
    storage?.setItem(SURFACE_VOLUME_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Armazenamento cheio ou bloqueado: as preferências só deixam de ser lembradas.
  }
}
