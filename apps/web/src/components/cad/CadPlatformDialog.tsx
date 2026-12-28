import {
  RemovePlatformCommand,
  SavePlatformCommand,
  createPlatform,
  findPlatformByOutline,
  regionPolygon,
  validatePlatform,
  type CadPlatform,
  type PlatformElevation,
  type PlatformPlan,
  type PlatformSlopeSettings
} from "@cad-web/cad-core";
import { convertUnit } from "@cad-web/cad-geometry";
import { serializePlatformToCsv } from "@cad-web/cad-io";
import { useMemo, useState } from "react";
import { downloadBlob } from "../../services/dxfExportService";
import type { CadStore } from "../../state/useCadStore";
import { Modal } from "./CadBlockPanel";
import { CadComputeProgress } from "./CadComputeProgress";
import { NumberField } from "./CadNumberField";
import { BreaklineLayerPicker, TerrainLayerPicker } from "./CadTerrainLayerPicker";
import { ScaleSelect } from "./CadTemplateDialog";
import { useComputeJob } from "./useComputeJob";

/**
 * Plataforma de terraplanagem: contorno (polilinha fechada ou retângulo selecionado), cota de projeto, taludes de
 * corte e aterro com bermas e o terreno escolhido por camadas. O cálculo, o desenho e o desfazer são do kernel
 * (cad-core / cad-geometry); a janela só reúne as escolhas, mostra o resultado e grava a definição no desenho.
 */

const NEW = "";

const fixed = (value: number, decimals = 2): string => value.toFixed(decimals).replace(".", ",");

type Mode = PlatformElevation["mode"];

type Form = Readonly<{
  id: string;
  name: string;
  outline: ReadonlyArray<{ x: number; y: number }>;
  mode: Mode;
  elevation: number | undefined;
  percent: number | undefined;
  direction: number | undefined;
  // Vértices (números a partir de 1) e cotas dos três pontos.
  vertices: ReadonlyArray<number | undefined>;
  vertexElevations: ReadonlyArray<number | undefined>;
  cutRatio: number | undefined;
  cutBenchEvery: number | undefined;
  cutBenchWidth: number | undefined;
  fillRatio: number | undefined;
  fillBenchEvery: number | undefined;
  fillBenchWidth: number | undefined;
  maxReach: number | undefined;
  resolution: number | undefined;
  fillFactor: number | undefined;
  layerIds: string[] | undefined;
  breaklineLayerIds: string[] | undefined;
  contourInterval: number | undefined;
  ticks: boolean;
  tickSpacing: number | undefined;
  benches: boolean;
  table: boolean;
  plotScale: number;
}>;

const newId = (): string => `plat_${crypto.randomUUID().slice(0, 8)}`;

function formFrom(platform: CadPlatform, unit: CadStore["document"]["units"]): Form {
  const elevation = platform.elevation;
  const textHeight = platform.drawing.textHeight;

  return {
    id: platform.id,
    name: platform.name,
    outline: platform.outline,
    mode: elevation.mode,
    elevation: elevation.mode === "points" ? undefined : elevation.elevation,
    percent: elevation.mode === "tilt" ? elevation.percent : 2,
    direction: elevation.mode === "tilt" ? elevation.direction : 0,
    vertices: elevation.mode === "points" ? elevation.points.map((point) => point.vertex + 1) : [1, 2, 3],
    vertexElevations: elevation.mode === "points" ? elevation.points.map((point) => point.elevation) : [undefined, undefined, undefined],
    cutRatio: platform.cut.ratio,
    cutBenchEvery: platform.cut.benchEvery,
    cutBenchWidth: platform.cut.benchWidth,
    fillRatio: platform.fill.ratio,
    fillBenchEvery: platform.fill.benchEvery,
    fillBenchWidth: platform.fill.benchWidth,
    maxReach: platform.maxReach,
    resolution: platform.resolution,
    fillFactor: platform.fillFactor,
    layerIds: platform.surface.layerIds === undefined ? undefined : [...platform.surface.layerIds],
    breaklineLayerIds: platform.surface.breaklineLayerIds === undefined ? undefined : [...platform.surface.breaklineLayerIds],
    contourInterval: platform.drawing.contourInterval,
    ticks: platform.drawing.ticks,
    tickSpacing: platform.drawing.tickSpacing,
    benches: platform.drawing.benches,
    table: platform.drawing.table,
    plotScale: textHeight === undefined ? 500 : Math.max(1, Math.round(convertUnit(textHeight, unit, "mm") / 2.5))
  };
}

const slopeFrom = (ratio: number | undefined, every: number | undefined, width: number | undefined): PlatformSlopeSettings => ({
  ratio: ratio ?? Number.NaN,
  ...(every !== undefined ? { benchEvery: every } : {}),
  ...(width !== undefined ? { benchWidth: width } : {})
});

/** Monta a plataforma a partir do formulário; devolve a mensagem quando falta algo. */
function platformFrom(form: Form, unit: CadStore["document"]["units"]): CadPlatform | string {
  let elevation: PlatformElevation;

  if (form.mode === "flat") {
    if (form.elevation === undefined) return "Informe a cota de projeto.";

    elevation = { mode: "flat", elevation: form.elevation };
  } else if (form.mode === "tilt") {
    if (form.elevation === undefined || form.percent === undefined || form.direction === undefined) return "Informe a cota no primeiro vértice, a declividade e a direção.";

    elevation = { mode: "tilt", elevation: form.elevation, percent: form.percent, direction: form.direction };
  } else {
    if (form.vertices.some((vertex) => vertex === undefined) || form.vertexElevations.some((value) => value === undefined)) return "Informe os três vértices e a cota de cada um.";

    elevation = { mode: "points", points: form.vertices.map((vertex, index) => ({ vertex: vertex! - 1, elevation: form.vertexElevations[index]! })) };
  }

  if (form.maxReach === undefined || form.resolution === undefined || form.tickSpacing === undefined || form.contourInterval === undefined) return "Preencha o alcance, a resolução, o espaço dos traços e a equidistância das curvas.";

  const base = createPlatform(form.id, form.name.trim(), form.outline);

  return {
    ...base,
    elevation,
    cut: slopeFrom(form.cutRatio, form.cutBenchEvery, form.cutBenchWidth),
    fill: slopeFrom(form.fillRatio, form.fillBenchEvery, form.fillBenchWidth),
    maxReach: form.maxReach,
    resolution: form.resolution,
    surface: {
      ...(form.layerIds !== undefined ? { layerIds: form.layerIds } : {}),
      ...(form.breaklineLayerIds !== undefined ? { breaklineLayerIds: form.breaklineLayerIds } : {})
    },
    ...(form.fillFactor !== undefined ? { fillFactor: form.fillFactor } : {}),
    drawing: {
      contourInterval: form.contourInterval,
      ticks: form.ticks,
      tickSpacing: form.tickSpacing,
      benches: form.benches,
      table: form.table,
      textHeight: convertUnit(2.5 * form.plotScale, "mm", unit)
    }
  };
}

export function CadPlatformDialog({ cad, onClose }: { cad: CadStore; onClose(): void }) {
  const document = cad.modelDocument;
  const unit = document.units;
  const platforms = document.platforms ?? [];
  // O contorno é o primeiro objeto selecionado que forma um polígono (polilinha com 3 ou mais pontos ou retângulo).
  const selectedOutline = useMemo(() => {
    for (const entity of document.entities) {
      if (!cad.selectedEntityIds.includes(entity.id)) continue;

      const polygon = regionPolygon(entity);

      if (polygon !== null) return polygon;
    }

    return null;
  }, [cad.selectedEntityIds, document]);

  const blank = (): Form => ({
    ...formFrom(createPlatform(newId(), `Plataforma ${platforms.length + 1}`, selectedOutline ?? []), unit),
    outline: selectedOutline ?? [],
    resolution: 0.5
  });

  // Abre a plataforma do contorno selecionado; sem seleção, a primeira do desenho; com outro contorno, uma nova.
  const [form, setForm] = useState<Form>(() => {
    const ofOutline = selectedOutline === null ? undefined : findPlatformByOutline(platforms, selectedOutline);

    if (ofOutline !== undefined) return formFrom(ofOutline, unit);

    return platforms.length > 0 && selectedOutline === null ? formFrom(platforms[0]!, unit) : blank();
  });
  // A malha de cálculo e o volume rodam no Worker (com andamento e Cancelar), sem congelar o editor.
  const job = useComputeJob();
  const busy = job.busy;
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<PlatformPlan | null>(null);
  const [drawn, setDrawn] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);

  const exists = platforms.some((platform) => platform.id === form.id);
  const update = (patch: Partial<Form>): void => {
    setForm((current) => ({ ...current, ...patch }));
    setPlan(null);
    setDrawn(false);
    setSaved(null);
    setError(null);
  };
  const withIndex = <T,>(list: ReadonlyArray<T | undefined>, index: number, value: T | undefined): Array<T | undefined> => list.map((item, position) => (position === index ? value : item));

  const choose = (id: string): void => {
    const found = platforms.find((platform) => platform.id === id);

    setForm(found === undefined ? blank() : formFrom(found, unit));
    setPlan(null);
    setDrawn(false);
    setSaved(null);
    setError(null);
  };

  const build = (): CadPlatform | null => {
    const platform = platformFrom(form, unit);

    if (typeof platform === "string") {
      setError(platform);
      return null;
    }

    const validation = validatePlatform(platform);

    if (validation.errors.length > 0) {
      setError(validation.errors[0]!);
      return null;
    }

    return platform;
  };

  const calculate = async (): Promise<void> => {
    const platform = build();

    if (platform === null) return;

    setError(null);
    setDrawn(false);
    setSaved(null);

    try {
      const result = await job.run({ kind: "platform", document, platform });

      // Cancelado (ou trocado por outro cálculo): nada a mostrar.
      if (result === null) return;

      setPlan(result);

      if (result.report === null) setError(result.warnings[0] ?? "Não foi possível calcular a plataforma.");
    } catch (planError) {
      setError(planError instanceof Error ? planError.message : "Não foi possível calcular a plataforma.");
    }
  };

  const draw = (): void => {
    const platform = build();

    if (platform === null || plan === null || plan.report === null) return;

    cad.executeCommand(new SavePlatformCommand(platform, plan));
    setDrawn(true);
    setSaved("Plataforma gravada e desenhada (um único desfazer).");
  };

  const saveDefinition = (): void => {
    const platform = build();

    if (platform === null) return;

    cad.executeCommand(new SavePlatformCommand(platform));
    setSaved("Definição gravada no desenho (sem redesenhar).");
  };

  const remove = (): void => {
    if (!exists) return;

    cad.executeCommand(new RemovePlatformCommand(form.id));
    setForm(blank());
    setPlan(null);
    setDrawn(false);
    setSaved("Plataforma removida do desenho (desfazer traz de volta).");
  };

  const download = (): void => {
    if (plan === null || plan.report === null) return;

    downloadBlob(new Blob([serializePlatformToCsv(plan.report)], { type: "text/csv;charset=utf-8" }), "plataforma-volumes.csv");
  };

  const report = plan?.report ?? null;

  return (
    <Modal
      title="Plataforma de terraplanagem"
      className="cad-template-modal"
      onCancel={onClose}
      onSubmit={() => void calculate()}
      actions={(
        <>
          <button type="button" className="cad-cloud-btn" onClick={onClose}>Fechar</button>
          <button type="submit" className="cad-cloud-btn primary" disabled={busy || form.outline.length < 3}>{busy ? "Calculando…" : "Calcular"}</button>
        </>
      )}
    >
      <div className="cad-template-detail">
        <p className="cad-template-hint">
          A plataforma é o polígono na cota de projeto; os taludes de corte (acima da plataforma) e de aterro (abaixo) sobem ou descem até encontrar o terreno. O volume é a diferença exata entre o terreno e a superfície final.
        </p>

        <div className="cad-modal-grid">
          <label className="cad-modal-field">
            <span>Plataforma</span>
            <select className="cad-cloud-input" aria-label="Plataforma" value={exists ? form.id : NEW} onChange={(event) => choose(event.target.value)}>
              <option value={NEW}>Nova plataforma</option>
              {platforms.map((platform) => <option key={platform.id} value={platform.id}>{platform.name}</option>)}
            </select>
          </label>
          <label className="cad-modal-field">
            <span>Nome</span>
            <input className="cad-cloud-input" aria-label="Nome da plataforma" value={form.name} onChange={(event) => update({ name: event.target.value })} />
          </label>
        </div>

        <div className="cad-template-check" data-testid="platform-outline">
          {form.outline.length >= 3 ? `Contorno com ${form.outline.length} vértices.` : "Sem contorno: selecione uma polilinha fechada ou um retângulo antes de abrir esta janela, ou use o botão ao lado."}{" "}
          <button type="button" className="cad-cloud-btn" disabled={selectedOutline === null} onClick={() => selectedOutline !== null && update({ outline: selectedOutline })}>
            Usar o objeto selecionado
          </button>
        </div>

        <div className="cad-modal-grid">
          <label className="cad-modal-field">
            <span>Cota de projeto</span>
            <select className="cad-cloud-input" aria-label="Modo da cota" value={form.mode} onChange={(event) => update({ mode: event.target.value as Mode })}>
              <option value="flat">Horizontal (uma cota)</option>
              <option value="tilt">Inclinada (declividade e direção)</option>
              <option value="points">Plano por três vértices</option>
            </select>
          </label>
        </div>

        {form.mode === "flat" && (
          <div className="cad-modal-grid">
            <NumberField label="Cota da plataforma (m)" value={form.elevation} onChange={(value) => update({ elevation: value })} />
          </div>
        )}
        {form.mode === "tilt" && (
          <div className="cad-modal-grid">
            <NumberField label="Cota no primeiro vértice (m)" value={form.elevation} onChange={(value) => update({ elevation: value })} />
            <NumberField label="Declividade (%)" value={form.percent} onChange={(value) => update({ percent: value })} />
            <NumberField label="Direção da subida (graus, 0° = Leste, anti-horário)" value={form.direction} onChange={(value) => update({ direction: value })} />
          </div>
        )}
        {form.mode === "points" && (
          <div className="cad-modal-grid">
            {[0, 1, 2].map((index) => (
              <div key={index} className="cad-modal-grid">
                <NumberField label={`Vértice ${index + 1} do plano (nº do vértice do contorno)`} value={form.vertices[index]} onChange={(value) => update({ vertices: withIndex(form.vertices, index, value) })} />
                <NumberField label={`Cota do vértice ${index + 1} do plano (m)`} value={form.vertexElevations[index]} onChange={(value) => update({ vertexElevations: withIndex(form.vertexElevations, index, value) })} />
              </div>
            ))}
          </div>
        )}

        <fieldset className="cad-template-options" aria-label="Taludes">
          <legend>Taludes (horizontal : 1 vertical)</legend>
          <div className="cad-modal-grid">
            <NumberField label="Corte — razão H:V" value={form.cutRatio} onChange={(value) => update({ cutRatio: value })} />
            <NumberField label="Corte — altura entre bermas (m)" value={form.cutBenchEvery} optional onChange={(value) => update({ cutBenchEvery: value })} />
            <NumberField label="Corte — largura da berma (m)" value={form.cutBenchWidth} optional onChange={(value) => update({ cutBenchWidth: value })} />
          </div>
          <div className="cad-modal-grid">
            <NumberField label="Aterro — razão H:V" value={form.fillRatio} onChange={(value) => update({ fillRatio: value })} />
            <NumberField label="Aterro — altura entre bermas (m)" value={form.fillBenchEvery} optional onChange={(value) => update({ fillBenchEvery: value })} />
            <NumberField label="Aterro — largura da berma (m)" value={form.fillBenchWidth} optional onChange={(value) => update({ fillBenchWidth: value })} />
          </div>
        </fieldset>

        <div className="cad-modal-grid">
          <NumberField label="Alcance máximo dos taludes (m)" value={form.maxReach} onChange={(value) => update({ maxReach: value })} />
          <NumberField label="Resolução da malha (m)" value={form.resolution} onChange={(value) => update({ resolution: value })} />
          <NumberField label="Fator de aterro (opcional)" value={form.fillFactor} optional onChange={(value) => update({ fillFactor: value })} />
        </div>

        <TerrainLayerPicker document={document} value={form.layerIds} onChange={(next) => update({ layerIds: next })} legend="Camadas do terreno" hint="Nenhuma marcada: o terreno usa os pontos de todas as camadas." />
        <BreaklineLayerPicker document={document} value={form.breaklineLayerIds} onChange={(next) => update({ breaklineLayerIds: next })} legend="Linhas de quebra do terreno" />

        <fieldset className="cad-template-options" aria-label="Desenho">
          <legend>Desenho do resultado</legend>
          <div className="cad-modal-grid">
            <NumberField label="Equidistância das curvas da plataforma (m, 0 = sem curvas)" value={form.contourInterval} onChange={(value) => update({ contourInterval: value })} />
            <NumberField label="Espaço entre traços de talude (m)" value={form.tickSpacing} onChange={(value) => update({ tickSpacing: value })} />
            <label className="cad-modal-field">
              <span>Escala do texto</span>
              <ScaleSelect label="Escala do texto" value={form.plotScale} onChange={(value) => update({ plotScale: value })} />
            </label>
          </div>
          <label className="cad-template-check">
            <input type="checkbox" aria-label="Traços de talude" checked={form.ticks} onChange={(event) => update({ ticks: event.target.checked })} /> Traços de talude
          </label>
          <label className="cad-template-check">
            <input type="checkbox" aria-label="Linhas das bermas" checked={form.benches} onChange={(event) => update({ benches: event.target.checked })} /> Linhas das bermas
          </label>
          <label className="cad-template-check">
            <input type="checkbox" aria-label="Quadro de volumes" checked={form.table} onChange={(event) => update({ table: event.target.checked })} /> Quadro de volumes
          </label>
        </fieldset>

        {report !== null && plan !== null && (
          <div role="status" data-testid="platform-result">
            <table className="cad-alignment-table">
              <tbody>
                <tr><td>Área da plataforma</td><td>{fixed(report.area)} m²</td><td>Cota de projeto</td><td>{report.minElevation === report.maxElevation ? `${fixed(report.minElevation)} m` : `${fixed(report.minElevation)} a ${fixed(report.maxElevation)} m`}</td></tr>
                <tr><td>Corte total</td><td>{fixed(report.total.cut)} m³</td><td>Aterro total</td><td>{fixed(report.total.fill)} m³</td></tr>
                <tr><td>Corte na plataforma</td><td>{fixed(report.platform.cut)} m³</td><td>Aterro na plataforma</td><td>{fixed(report.platform.fill)} m³</td></tr>
                <tr><td>Corte nos taludes</td><td>{fixed(report.slopeCut)} m³</td><td>Aterro nos taludes</td><td>{fixed(report.slopeFill)} m³</td></tr>
                <tr><td>Altura máxima de corte</td><td>{fixed(report.maxCutHeight)} m</td><td>Altura máxima de aterro</td><td>{fixed(report.maxFillHeight)} m</td></tr>
                <tr><td>Saldo (aterro − corte)</td><td>{fixed(report.total.net)} m³</td><td>{report.balance >= 0 ? "Sobra de material" : "Falta de material"}</td><td>{fixed(Math.abs(report.balance))} m³</td></tr>
              </tbody>
            </table>
            {plan.warnings.map((warning) => <p key={warning} className="cad-template-hint cad-terrain-warning" role="alert">{warning}</p>)}
            <div className="cad-template-modes">
              <button type="button" className="cad-cloud-btn primary" disabled={drawn} onClick={draw}>{drawn ? "Desenhado" : exists ? "Atualizar o desenho" : "Salvar e desenhar"}</button>
              <button type="button" className="cad-cloud-btn" onClick={download}>CSV dos volumes</button>
            </div>
          </div>
        )}

        <div className="cad-template-modes">
          <button type="button" className="cad-cloud-btn" onClick={saveDefinition} disabled={busy || form.outline.length < 3}>Salvar sem desenhar</button>
          <button type="button" className="cad-cloud-btn" onClick={remove} disabled={!exists}>Remover plataforma</button>
        </div>

        {saved !== null && <p className="cad-template-hint" role="status">{saved}</p>}
        {busy && <CadComputeProgress progress={job.progress} label="Calculando a plataforma…" onCancel={job.cancel} />}
        {error !== null && <div className="cad-cloud-error" role="alert">{error}</div>}
      </div>
    </Modal>
  );
}
