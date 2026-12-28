import { DEFAULT_SNAP_SETTINGS, type SnapSettings } from "@cad-web/cad-geometry";

export const CAD_SNAP_SETTINGS_STORAGE_KEY = "cad-web.snapSettings";

export function loadStoredSnapSettings(): SnapSettings {
  try {
    const rawValue = localStorage.getItem(CAD_SNAP_SETTINGS_STORAGE_KEY);

    if (rawValue === null) {
      return DEFAULT_SNAP_SETTINGS;
    }

    return normalizeSnapSettings(JSON.parse(rawValue));
  } catch {
    return DEFAULT_SNAP_SETTINGS;
  }
}

export function storeSnapSettings(settings: SnapSettings): void {
  localStorage.setItem(CAD_SNAP_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
}

function normalizeSnapSettings(value: unknown): SnapSettings {
  if (!isObject(value)) {
    return DEFAULT_SNAP_SETTINGS;
  }

  const candidate = value as Partial<Record<keyof SnapSettings, unknown>>;

  return {
    enabled: typeof candidate.enabled === "boolean" ? candidate.enabled : DEFAULT_SNAP_SETTINGS.enabled,
    endpoint: typeof candidate.endpoint === "boolean" ? candidate.endpoint : DEFAULT_SNAP_SETTINGS.endpoint,
    insertion: typeof candidate.insertion === "boolean" ? candidate.insertion : DEFAULT_SNAP_SETTINGS.insertion,
    node: typeof candidate.node === "boolean" ? candidate.node : DEFAULT_SNAP_SETTINGS.node,
    midpoint: typeof candidate.midpoint === "boolean" ? candidate.midpoint : DEFAULT_SNAP_SETTINGS.midpoint,
    center: typeof candidate.center === "boolean" ? candidate.center : DEFAULT_SNAP_SETTINGS.center,
    quadrant: typeof candidate.quadrant === "boolean" ? candidate.quadrant : DEFAULT_SNAP_SETTINGS.quadrant,
    intersection: typeof candidate.intersection === "boolean" ? candidate.intersection : DEFAULT_SNAP_SETTINGS.intersection,
    perpendicular: typeof candidate.perpendicular === "boolean" ? candidate.perpendicular : DEFAULT_SNAP_SETTINGS.perpendicular,
    tangent: typeof candidate.tangent === "boolean" ? candidate.tangent : DEFAULT_SNAP_SETTINGS.tangent,
    nearest: typeof candidate.nearest === "boolean" ? candidate.nearest : DEFAULT_SNAP_SETTINGS.nearest,
    apparent: typeof candidate.apparent === "boolean" ? candidate.apparent : DEFAULT_SNAP_SETTINGS.apparent,
    extension: typeof candidate.extension === "boolean" ? candidate.extension : DEFAULT_SNAP_SETTINGS.extension,
    parallel: typeof candidate.parallel === "boolean" ? candidate.parallel : DEFAULT_SNAP_SETTINGS.parallel,
    tolerancePx:
      typeof candidate.tolerancePx === "number" && Number.isFinite(candidate.tolerancePx)
        ? candidate.tolerancePx
        : DEFAULT_SNAP_SETTINGS.tolerancePx
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
