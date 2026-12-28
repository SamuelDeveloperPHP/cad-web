import {
  GenerateSurfaceVolumeCommand,
  surveyPointLayers,
  type SurfaceVolumePlan,
  type SurfaceSource
} from "@cad-web/cad-core";
import { convertUnit } from "@cad-web/cad-geometry";
import { serializeSurfaceVolumeToCsv } from "@cad-web/cad-io";
import { useMemo, useState } from "react";
import { downloadBlob } from "../../services/dxfExportService";
import { loadSurfaceVolumeSettings, saveSurfaceVolumeSettings } from "../../services/surfaceVolumeSettings";
import type { CadStore } from "../../state/useCadStore";
import { Modal } from "./CadBlockPanel";
import { CadComputeProgress } from "./CadComputeProgress";
import { NumberField } from "./CadNumberField";
import { BreaklineLayerPicker } from "./CadTerrainLayerPicker";
import { ScaleSelect } from "./CadTemplateDialog";
import { useComputeJob } from "./useComputeJob";

/**
 * Volume entre duas superfícies (terreno × terreno, terreno × plataforma): a pessoa escolhe as duas
 * superfícies pelas camadas de pontos com cota, a área (opcional, uma polilinha fechada ou um retângulo
 * selecionado) e a equidistância das curvas de espessura. O cálculo, o desenho e o desfazer são do kernel
 * (cad-core / cad-geometry); a janela só reúne as escolhas e mostra o resultado.
 */

const ALL = "";

const fixed = (value: number, decimals = 2): string => value.toFixed(decimals).replace(".", ",");

const sourceFor = (layer: string, breaklines: boolean, breaklineLayerIds: ReadonlyArray<string> | undefined): SurfaceSource => ({
  layerIds: layer === ALL ? [] : [layer],
  breaklines,
  ...(breaklines && breaklineLayerIds !== undefined ? { breaklineLayerIds } : {})
});

export function CadSurfaceVolumeDialog({ cad, onClose }: { cad: CadStore; onClose(): void }) {
  const document = cad.modelDocument;
  const layers = useMemo(() => surveyPointLayers(document), [document]);
  const saved = useMemo(() => loadSurfaceVolumeSettings(), []);
  // A área é a primeira polilinha com 3 ou mais pontos ou o primeiro retângulo selecionado.
  const region = useMemo(() => document.entities.find((entity) => cad.selectedEntityIds.includes(entity.id) && ((entity.type === "polyline" && entity.points.length >= 3) || entity.type === "rectangle")), [cad.selectedEntityIds, document]);

  const [baseLayer, setBaseLayer] = useState(layers[0]?.id ?? ALL);
  const [compareLayer, setCompareLayer] = useState(layers[1]?.id ?? layers[0]?.id ?? ALL);
  const [baseBreaklines, setBaseBreaklines] = useState(saved.baseBreaklines);
  const [compareBreaklines, setCompareBreaklines] = useState(saved.compareBreaklines);
  // Camadas das linhas de quebra de cada superfície; ausente = só a LINHAS_QUEBRA.
  const [baseBreaklineLayers, setBaseBreaklineLayers] = useState<string[] | undefined>(undefined);
  const [compareBreaklineLayers, setCompareBreaklineLayers] = useState<string[] | undefined>(undefined);
  const [useRegion, setUseRegion] = useState(region !== undefined);
  const [interval, setInterval] = useState<number | undefined>(saved.isopachInterval);
  const [plotScale, setPlotScale] = useState(saved.plotScale);
  const [drawTable, setDrawTable] = useState(saved.drawTable);
  const [replace, setReplace] = useState(saved.replace);
  // As duas malhas e a sobreposição rodam no Worker (com andamento e Cancelar), sem congelar o editor.
  const job = useComputeJob();
  const busy = job.busy;
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<SurfaceVolumePlan | null>(null);
  const [drawn, setDrawn] = useState(false);

  const nameOf = (layer: string): string => (layer === ALL ? "Todos os pontos" : layers.find((item) => item.id === layer)?.name ?? layer);
  const changed = (): void => {
    setPlan(null);
    setDrawn(false);
    setError(null);
  };

  const calculate = async (): Promise<void> => {
    if (interval === undefined || interval < 0) {
      setError("A equidistância das curvas de espessura deve ser zero (sem curvas) ou maior.");
      return;
    }

    const sameBreaklines = baseBreaklines === compareBreaklines && (!baseBreaklines || [...(baseBreaklineLayers ?? [])].sort().join("|") === [...(compareBreaklineLayers ?? [])].sort().join("|"));

    if (baseLayer === compareLayer && sameBreaklines) {
      setError("Escolha duas superfícies diferentes: com a mesma camada e as mesmas linhas de quebra o volume é zero.");
      return;
    }

    setError(null);
    setDrawn(false);

    try {
      const result = await job.run({
        kind: "surfaceVolume",
        document,
        request: {
          base: sourceFor(baseLayer, baseBreaklines, baseBreaklineLayers),
          compare: sourceFor(compareLayer, compareBreaklines, compareBreaklineLayers),
          baseName: nameOf(baseLayer),
          compareName: nameOf(compareLayer),
          ...(useRegion && region !== undefined ? { regionEntityId: region.id } : {}),
          isopachInterval: interval,
          drawTable,
          textHeight: convertUnit(2.5 * plotScale, "mm", document.units),
          idPrefix: `sv_${crypto.randomUUID().slice(0, 8)}`
        }
      });

      // Cancelado (ou trocado por outro cálculo): nada a mostrar.
      if (result === null) {
        return;
      }

      setPlan(result);
      saveSurfaceVolumeSettings({ isopachInterval: interval, plotScale, drawTable, replace, baseBreaklines, compareBreaklines });

      if (result.report === null) setError(result.warnings[0] ?? "Não foi possível calcular o volume.");
    } catch (planError) {
      setError(planError instanceof Error ? planError.message : "Não foi possível calcular o volume.");
    }
  };

  const draw = (): void => {
    if (plan === null || plan.report === null) return;

    cad.executeCommand(new GenerateSurfaceVolumeCommand(plan, replace));
    setDrawn(true);
  };

  const download = (): void => {
    if (plan?.report === null || plan === null) return;

    downloadBlob(new Blob([serializeSurfaceVolumeToCsv(plan.report)], { type: "text/csv;charset=utf-8" }), "volume-entre-superficies.csv");
  };

  const report = plan?.report ?? null;

  return (
    <Modal
      title="Volume entre superfícies"
      className="cad-template-modal"
      onCancel={onClose}
      onSubmit={() => void calculate()}
      actions={(
        <>
          <button type="button" className="cad-cloud-btn" onClick={onClose}>Fechar</button>
          <button type="submit" className="cad-cloud-btn primary" disabled={busy || layers.length === 0}>{busy ? "Calculando…" : "Calcular"}</button>
        </>
      )}
    >
      <div className="cad-template-detail">
        {layers.length === 0 ? (
          <p className="cad-template-hint">O desenho não tem pontos com cota. Importe os levantamentos (aba Topografia → Importar) em camadas diferentes: um levantamento por camada.</p>
        ) : (
          <>
            <p className="cad-template-hint">
              Cada superfície é o conjunto de pontos com cota de uma camada. O volume é a diferença exata entre as duas malhas triangulares: corte onde a referência está acima da comparada e aterro onde está abaixo.
            </p>
            <div className="cad-modal-grid">
              <label className="cad-modal-field">
                <span>Superfície de referência (antes)</span>
                <select className="cad-cloud-input" aria-label="Superfície de referência" value={baseLayer} onChange={(event) => { setBaseLayer(event.target.value); changed(); }}>
                  <option value={ALL}>Todos os pontos</option>
                  {layers.map((layer) => <option key={layer.id} value={layer.id}>{layer.name} ({layer.count})</option>)}
                </select>
              </label>
              <label className="cad-modal-field">
                <span>Superfície comparada (depois)</span>
                <select className="cad-cloud-input" aria-label="Superfície comparada" value={compareLayer} onChange={(event) => { setCompareLayer(event.target.value); changed(); }}>
                  <option value={ALL}>Todos os pontos</option>
                  {layers.map((layer) => <option key={layer.id} value={layer.id}>{layer.name} ({layer.count})</option>)}
                </select>
              </label>
            </div>
            {(baseLayer === ALL || compareLayer === ALL) && layers.length > 1 && (
              <p className="cad-template-hint cad-terrain-warning" role="alert">
                {baseLayer === ALL && compareLayer === ALL
                  ? "As duas superfícies usam os pontos de todas as camadas juntos: escolha a camada de cada levantamento."
                  : `A superfície "Todos os pontos" mistura os pontos de ${layers.length} camadas: escolha a camada do levantamento.`}
              </p>
            )}
            <label className="cad-template-check">
              <input type="checkbox" aria-label="Linhas de quebra na referência" checked={baseBreaklines} onChange={(event) => { setBaseBreaklines(event.target.checked); changed(); }} /> Linhas de quebra do desenho na referência
            </label>
            {baseBreaklines && (
              <BreaklineLayerPicker document={document} value={baseBreaklineLayers} legend="Linhas de quebra da referência" onChange={(next) => { setBaseBreaklineLayers(next); changed(); }} />
            )}
            <label className="cad-template-check">
              <input type="checkbox" aria-label="Linhas de quebra na comparada" checked={compareBreaklines} onChange={(event) => { setCompareBreaklines(event.target.checked); changed(); }} /> Linhas de quebra do desenho na comparada
            </label>
            {compareBreaklines && (
              <BreaklineLayerPicker document={document} value={compareBreaklineLayers} legend="Linhas de quebra da comparada" onChange={(next) => { setCompareBreaklineLayers(next); changed(); }} />
            )}
            <label className="cad-template-check">
              <input type="checkbox" aria-label="Limitar à área selecionada" disabled={region === undefined} checked={useRegion && region !== undefined} onChange={(event) => { setUseRegion(event.target.checked); changed(); }} />{" "}
              {region === undefined ? "Limitar a uma área (selecione uma polilinha fechada ou um retângulo antes de abrir)" : "Limitar à polilinha ou ao retângulo selecionado"}
            </label>
            <div className="cad-modal-grid">
              <NumberField label="Equidistância das curvas de espessura (m, 0 = sem curvas)" value={interval} onChange={(value) => { setInterval(value); changed(); }} />
              <label className="cad-modal-field">
                <span>Escala do texto</span>
                <ScaleSelect label="Escala do texto" value={plotScale} onChange={(value) => { setPlotScale(value); changed(); }} />
              </label>
            </div>
            <label className="cad-template-check">
              <input type="checkbox" aria-label="Desenhar o quadro" checked={drawTable} onChange={(event) => { setDrawTable(event.target.checked); changed(); }} /> Desenhar o quadro de volumes
            </label>
            <label className="cad-template-check">
              <input type="checkbox" aria-label="Substituir o desenho anterior" checked={replace} onChange={(event) => setReplace(event.target.checked)} /> Substituir o desenho anterior deste volume
            </label>
          </>
        )}

        {report !== null && plan !== null && (
          <div role="status" data-testid="surface-volume-result">
            <table className="cad-alignment-table">
              <tbody>
                <tr><td>Área comparada</td><td>{fixed(report.result.area)} m²</td><td>Em corte / em aterro</td><td>{fixed(report.result.cutArea)} / {fixed(report.result.fillArea)} m²</td></tr>
                <tr><td>Corte</td><td>{fixed(report.result.cut)} m³</td><td>Espessura máxima de corte</td><td>{fixed(report.result.maxCut)} m</td></tr>
                <tr><td>Aterro</td><td>{fixed(report.result.fill)} m³</td><td>Espessura máxima de aterro</td><td>{fixed(report.result.maxFill)} m</td></tr>
                <tr><td>Saldo (aterro − corte)</td><td colSpan={3}>{fixed(report.result.net)} m³</td></tr>
              </tbody>
            </table>
            {plan.warnings.map((warning) => <p key={warning} className="cad-template-hint">{warning}</p>)}
            <div className="cad-template-modes">
              <button type="button" className="cad-cloud-btn primary" disabled={drawn} onClick={draw}>{drawn ? "Desenhado (um único desfazer)" : "Desenhar no projeto"}</button>
              <button type="button" className="cad-cloud-btn" onClick={download}>CSV do volume</button>
            </div>
          </div>
        )}

        {busy && <CadComputeProgress progress={job.progress} label="Calculando as superfícies…" onCancel={job.cancel} />}
        {error !== null && <div className="cad-cloud-error" role="alert">{error}</div>}
      </div>
    </Modal>
  );
}
