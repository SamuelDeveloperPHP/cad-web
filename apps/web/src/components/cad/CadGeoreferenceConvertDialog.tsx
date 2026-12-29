import {
  createGeoReferenceConversionCommand,
  isValidGeoReference,
  planGeoReferenceConversion,
  systemOfGeoReference,
  type GeoReference,
  type GeoReferenceSystem
} from "@cad-web/cad-core";
import { GEODETIC_DATUMS, type GeodeticDatum } from "@cad-web/cad-geometry";
import { useMemo, useState } from "react";
import { useDatumGrids } from "../../services/datumGrids";
import type { CadStore } from "../../state/useCadStore";
import { Modal } from "./CadBlockPanel";
import { DatumFields, DatumTransformNote, systemLabel } from "./CadDatumControls";

/**
 * Converter a georreferência do desenho para outro datum e/ou fuso UTM. As entidades não se movem: o kernel calcula
 * a nova origem E/N (e, se o fuso mudar, o giro e a escala da quadrícula) e grava tudo com um único desfazer.
 * Esta janela só escolhe o sistema de destino e mostra o plano que o kernel devolveu.
 */

const NUMBER = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 3 });
const FIXED = (digits: number) => new Intl.NumberFormat("pt-BR", { minimumFractionDigits: digits, maximumFractionDigits: digits });

function formatMeters(value: number): string {
  return value >= 1 ? `${FIXED(3).format(value)} m` : `${FIXED(1).format(value * 100)} cm`;
}

/** Giro em graus e em segundos de arco (o giro de convergência entre fusos é da ordem de 1°). */
function formatRotation(radians: number): string {
  const degrees = (radians * 180) / Math.PI;

  return Math.abs(degrees) < 1e-9 ? "sem giro" : `${FIXED(5).format(degrees)}° (${FIXED(1).format(degrees * 3600)}″)`;
}

function formatScale(factor: number): string {
  const ppm = (factor - 1) * 1e6;

  return Math.abs(ppm) < 1e-3 ? "sem mudança" : `${FIXED(1).format(ppm)} ppm (fator ${FIXED(8).format(factor)})`;
}

export function CadGeoreferenceConvertDialog({ cad, onClose }: { cad: CadStore; onClose(): void }) {
  const document = cad.modelDocument;
  const current = document.georeference;
  const { grids } = useDatumGrids();
  const initial: GeoReferenceSystem = current !== undefined ? systemOfGeoReference(current) : { datum: "SIRGAS2000", zone: 23, hemisphere: "S" };
  const [datum, setDatum] = useState<GeodeticDatum>("SIRGAS2000");
  const [zone, setZone] = useState(String(initial.zone));
  const [hemisphere, setHemisphere] = useState<"N" | "S">(initial.hemisphere);
  const [error, setError] = useState<string | null>(null);

  const target = useMemo<GeoReferenceSystem | null>(() => {
    const candidate: GeoReference = { datum, zone: Math.round(Number(zone)), hemisphere, originEasting: 0, originNorthing: 0 };

    return isValidGeoReference(candidate) ? { datum: candidate.datum, zone: candidate.zone, hemisphere: candidate.hemisphere } : null;
  }, [datum, hemisphere, zone]);
  // O plano é do kernel; a janela só o mostra. Refeito quando o destino, o desenho ou as grades mudam.
  const plan = useMemo(() => (target === null ? null : planGeoReferenceConversion(document, target, { grids })), [document, grids, target]);

  if (current === undefined) {
    return (
      <Modal
        title="Converter datum ou fuso"
        className="cad-template-modal"
        onCancel={onClose}
        onSubmit={onClose}
        actions={<button type="submit" className="cad-cloud-btn primary">Fechar</button>}
      >
        <div className="cad-template-hint" role="status">O desenho ainda não tem georreferência. Defina-a em Topografia → Georref. antes de converter.</div>
      </Modal>
    );
  }

  const submit = () => {
    if (plan === null) {
      setError(target === null ? "Informe um fuso de 1 a 60." : "O desenho já está nesse datum e fuso: escolha outro destino.");
      return;
    }

    cad.executeCommand(createGeoReferenceConversionCommand(document, plan));
    onClose();
  };

  return (
    <Modal
      title="Converter datum ou fuso"
      className="cad-template-modal"
      onCancel={onClose}
      onSubmit={submit}
      actions={(
        <>
          <button type="button" className="cad-cloud-btn" onClick={onClose}>Cancelar</button>
          <button type="submit" className="cad-cloud-btn primary" disabled={plan === null}>Converter</button>
        </>
      )}
    >
      <div className="cad-template-detail">
        <div className="cad-template-hint" data-testid="convert-current">Sistema atual do desenho: <strong>{systemLabel(systemOfGeoReference(current))}</strong>.</div>
        <fieldset className="cad-template-options">
          <legend>Converter para</legend>
          <DatumFields datum={datum} zone={zone} hemisphere={hemisphere} onChange={(next) => { setDatum(next.datum); setZone(next.zone); setHemisphere(next.hemisphere); setError(null); }} />
        </fieldset>

        {target !== null && <DatumTransformNote from={systemOfGeoReference(current)} to={target} />}

        {plan !== null && (
          <div className="cad-template-hint" role="status" data-testid="convert-plan">
            <strong>{plan.kind === "translation" ? "Só a origem muda." : "A origem, o giro e a escala da quadrícula mudam."}</strong>{" "}
            Nova origem do ponto 0,0: E {FIXED(3).format(plan.to.originEasting)} · N {FIXED(3).format(plan.to.originNorthing)} (antes: E {FIXED(3).format(plan.from.originEasting)} · N {FIXED(3).format(plan.from.originNorthing)}).
            {plan.kind === "similarity" && (
              <>
                <br />Giro somado à quadrícula: {formatRotation(plan.rotationChange)} · escala: {formatScale(plan.scaleChange)}.
              </>
            )}
            <br />Diferença máxima para a conversão ponto a ponto até {NUMBER.format(plan.checkedRadius)} m do centro do desenho: {formatMeters(plan.maxDeviation)}
            {plan.kind === "similarity" && plan.translationOnlyDeviation > plan.maxDeviation ? ` (só com a origem seriam ${formatMeters(plan.translationOnlyDeviation)})` : ""}.
            <br />As entidades não se movem; as tabelas de coordenadas são relidas e tudo se desfaz com um Ctrl+Z.
          </div>
        )}
        {plan !== null && plan.warnings.map((warning) => <div key={warning} className="cad-cloud-error" role="alert">{warning}</div>)}
        {plan === null && target !== null && <div className="cad-template-hint" role="status">O desenho já está neste datum e fuso.</div>}
        {target === null && <div className="cad-cloud-error" role="alert">Informe um fuso de 1 a 60.</div>}
        {error !== null && <div className="cad-cloud-error" role="alert">{error}</div>}
        <div className="cad-template-hint">
          Os pontos e as entidades continuam onde estão no desenho (a mesma posição na Terra); o que muda é o sistema em que o E/N delas é lido e exportado.
          Para trazer um arquivo de outro datum ou fuso com os pontos convertidos ponto a ponto, use Importar e escolha o sistema do arquivo.
          O destino padrão é {GEODETIC_DATUMS.SIRGAS2000.label}, o sistema oficial no Brasil.
        </div>
      </div>
    </Modal>
  );
}
