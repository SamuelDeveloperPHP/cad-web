import type { GeoReferenceSystem, SurveyConversionReport } from "@cad-web/cad-core";
import { GEODETIC_DATUMS, TRANSLATION_ACCURACY_METERS, describeDatumTransform, type GeodeticDatum } from "@cad-web/cad-geometry";
import { useState } from "react";
import { addDatumGrid, datumsWithGrid, removeDatumGrid, useDatumGrids, type DatumGridEntry } from "../../services/datumGrids";

/**
 * Peças comuns das janelas que trocam de datum ou de fuso (converter a georreferência, importar e exportar pontos):
 * o texto do sistema, o método usado (translações ou grade NTv2) e o carregamento da grade `.gsb` de cada datum.
 * A conversão em si é do kernel (cad-geometry / cad-core); aqui só se mostram as escolhas e os avisos.
 */

/** Datum, fuso e hemisfério; o fuso fica como texto para a pessoa poder digitar. */
export function DatumFields({ datum, zone, hemisphere, onChange }: {
  datum: GeodeticDatum;
  zone: string;
  hemisphere: "N" | "S";
  onChange(next: Readonly<{ datum: GeodeticDatum; zone: string; hemisphere: "N" | "S" }>): void;
}) {
  return (
    <div className="cad-modal-grid">
      <label className="cad-modal-field">
        <span>Datum</span>
        <select className="cad-cloud-input" aria-label="Datum" value={datum} onChange={(event) => onChange({ datum: event.target.value as GeodeticDatum, zone, hemisphere })}>
          {(Object.keys(GEODETIC_DATUMS) as GeodeticDatum[]).map((key) => <option key={key} value={key}>{GEODETIC_DATUMS[key].label}</option>)}
        </select>
      </label>
      <label className="cad-modal-field">
        <span>Fuso UTM (1–60)</span>
        <input className="cad-cloud-input" type="number" min={1} max={60} aria-label="Fuso UTM" value={zone} onChange={(event) => onChange({ datum, zone: event.target.value, hemisphere })} />
      </label>
      <label className="cad-modal-field">
        <span>Hemisfério</span>
        <select className="cad-cloud-input" aria-label="Hemisfério" value={hemisphere} onChange={(event) => onChange({ datum, zone, hemisphere: event.target.value as "N" | "S" })}>
          <option value="S">Sul</option>
          <option value="N">Norte</option>
        </select>
      </label>
    </div>
  );
}

/** "SIRGAS 2000 · fuso 23S". */
export function systemLabel(system: GeoReferenceSystem): string {
  return `${GEODETIC_DATUMS[system.datum].label} · fuso ${system.zone}${system.hemisphere}`;
}

const NUMBER = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });

function formatSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${NUMBER.format(bytes / (1024 * 1024))} MB` : `${NUMBER.format(bytes / 1024)} KB`;
}

function coverage(entry: DatumGridEntry): string {
  const { south, north, west, east } = entry.extent;

  return `latitude ${NUMBER.format(south)}° a ${NUMBER.format(north)}°, longitude ${NUMBER.format(west)}° a ${NUMBER.format(east)}°`;
}

/** Grade NTv2 de um datum: situação, carregar (.gsb) e remover. Não mostra nada para datum que não usa grade. */
export function DatumGridControl({ datum }: { datum: GeodeticDatum }) {
  const { entries } = useDatumGrids();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!datumsWithGrid().includes(datum)) {
    return null;
  }

  const entry = entries.find((candidate) => candidate.datum === datum);
  const label = GEODETIC_DATUMS[datum].label;

  const choose = async (file: File | undefined): Promise<void> => {
    if (file === undefined) {
      return;
    }

    setBusy(true);
    setError(null);

    try {
      await addDatumGrid(datum, file);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Não foi possível ler a grade.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="cad-template-hint" data-testid={`datum-grid-${datum}`}>
      {entry !== undefined ? (
        <>
          <strong>Grade NTv2 de {label}:</strong> {entry.fileName} ({formatSize(entry.size)}, {entry.subgrids} subgrade{entry.subgrids === 1 ? "" : "s"}) — cobre {coverage(entry)}. Fora dela valem as três translações.{" "}
          <button type="button" className="cad-cloud-btn" onClick={() => void removeDatumGrid(datum)}>Remover grade</button>
        </>
      ) : (
        <>
          <strong>{label}:</strong> sem grade NTv2 — valem as três translações (precisão de cerca de {TRANSLATION_ACCURACY_METERS} m). Para mais exatidão, carregue a grade do IBGE (.gsb):{" "}
          <input type="file" accept=".gsb" aria-label={`Grade NTv2 de ${label}`} disabled={busy} onChange={(event) => { void choose(event.target.files?.[0]); event.target.value = ""; }} />
        </>
      )}
      {error !== null && <div className="cad-cloud-error" role="alert">{error}</div>}
    </div>
  );
}

/** Como a conversão entre os dois sistemas é feita e, com a prévia, o quanto ela desloca os pontos. */
export function DatumTransformNote({ from, to, preview }: { from: GeoReferenceSystem; to: GeoReferenceSystem; preview?: SurveyConversionReport | null }) {
  const description = describeDatumTransform(from.datum, to.datum);
  const zoneChange = from.zone !== to.zone || from.hemisphere !== to.hemisphere;
  const grids = [from.datum, to.datum].filter((datum, index, all) => all.indexOf(datum) === index);

  return (
    <div data-testid="datum-transform-note">
      <div className="cad-template-hint" role="status">
        <strong>{systemLabel(from)}</strong> → <strong>{systemLabel(to)}</strong>.{" "}
        {description.identity
          ? "SIRGAS 2000 e WGS 84 coincidem neste cálculo: o datum não desloca os pontos."
          : `Datum: três translações geocêntricas (precisão de cerca de ${TRANSLATION_ACCURACY_METERS} m), ou a grade NTv2 carregada abaixo, onde ela cobrir.`}
        {zoneChange ? " Mudar de fuso refaz a projeção: o norte da quadrícula gira e a escala muda." : ""}
        {preview !== undefined && preview !== null && preview.points > 0 && (
          <>
            {" "}
            {preview.method === "identity" ? "" : `Deslocamento de datum de até ${NUMBER.format(preview.maxShiftMeters)} m.`}
            {preview.gridMisses > 0 ? ` ${preview.gridMisses} de ${preview.points} amostras estão fora da grade NTv2 e usam as translações.` : ""}
          </>
        )}
      </div>
      {grids.map((datum) => <DatumGridControl key={datum} datum={datum} />)}
    </div>
  );
}
