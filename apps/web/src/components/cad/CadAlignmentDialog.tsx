import {
  ALIGNMENT_DRAWING_GROUPS,
  DEFAULT_MAX_SWATH,
  RemoveAlignmentCommand,
  SaveAlignmentCommand,
  alignmentDrawnGroups,
  alignmentLengthMeters,
  alignmentPathFromEntities,
  collectTerrainSource,
  createAlignment,
  formatStation,
  suggestGradeLine,
  type AlignmentAnalysis,
  type AlignmentDrawingGroup,
  type CadAlignment
} from "@cad-web/cad-core";
import {
  DEFAULT_EARTHWORK,
  convertUnit,
  gradeElevationAt,
  reverseAlignment,
  validateEarthworkSettings,
  validateGradeLine,
  validateSectionTemplate,
  validateSuperelevation,
  validateWidening,
  type EarthworkResult,
  type EarthworkSettings,
  type GradePoint,
  type Point2D,
  type VolumeMethod
} from "@cad-web/cad-geometry";
import { serializeEarthworkToCsv, serializeProfileToCsv, serializeSectionAreasToCsv, serializeSectionPointsToCsv } from "@cad-web/cad-io";
import { useEffect, useMemo, useState } from "react";
import { downloadBlob } from "../../services/dxfExportService";
import type { CadStore } from "../../state/useCadStore";
import { Modal } from "./CadBlockPanel";
import { CadComputeProgress } from "./CadComputeProgress";
import { CurvesPanel, SuperelevationPanel } from "./CadAlignmentCurves";
import { useAlignmentAnalysis } from "./useAlignmentAnalysis";
import { useComputeJob } from "./useComputeJob";
import { EarthworkDetails, HaulPanel, MaterialsPanel } from "./CadEarthworkPanels";
import { NumberField, parseText, toText } from "./CadNumberField";
import { BreaklineLayerPicker, TerrainLayerPicker } from "./CadTerrainLayerPicker";
import { ScaleSelect } from "./CadTemplateDialog";

/**
 * Janela do alinhamento: traçado, superfície, greide, seção-tipo e desenhos, com o perfil, as áreas e os
 * volumes calculados. A janela só reúne as escolhas; estacas, perfil, seções, volumes e desenhos são do kernel.
 */

export type AlignmentTab = "path" | "curves" | "surface" | "grade" | "template" | "super" | "drawing" | "result" | "volumes";

const TABS: ReadonlyArray<readonly [AlignmentTab, string]> = [
  ["path", "Traçado"],
  ["curves", "Curvas"],
  ["surface", "Superfície"],
  ["grade", "Greide"],
  ["template", "Seção-tipo"],
  ["super", "Superelevação"],
  ["drawing", "Desenho"],
  ["result", "Resultado"],
  ["volumes", "Volumes"]
];

const GROUP_LABELS: Readonly<Record<AlignmentDrawingGroup, string>> = {
  plan: "Eixo estaqueado em planta",
  profile: "Perfil longitudinal",
  sections: "Seções transversais",
  volumes: "Quadro de volumes e diagrama de massas"
};

const meters = (value: number | null, decimals = 2): string => (value === null ? "—" : value.toFixed(decimals).replace(".", ","));

function newId(): string {
  return `al_${crypto.randomUUID().slice(0, 8)}`;
}

function nextName(alignments: ReadonlyArray<CadAlignment>): string {
  for (let n = alignments.length + 1; ; n++) {
    const name = `Eixo ${n}`;
    if (!alignments.some((alignment) => alignment.name === name)) return name;
  }
}

/** Alinhamento novo a partir do que está selecionado; null quando a seleção não forma um eixo. */
function alignmentFromSelection(cad: CadStore): { alignment: CadAlignment | null; error: string | null } {
  // Ordem de seleção: a primeira entidade define o sentido.
  const path = alignmentPathFromEntities(cad.modelDocument, cad.selectedEntityIds);

  if ("error" in path) return { alignment: null, error: path.error };

  return { alignment: createAlignment(newId(), nextName(cad.modelDocument.alignments ?? []), path.segments, path.sourceEntityIds), error: null };
}

/** Perfil em miniatura (só exibição). */
function ProfilePreview({ analysis, grade }: { analysis: AlignmentAnalysis; grade: ReadonlyArray<GradePoint> }) {
  const width = 900;
  const height = 220;
  const usable = validateGradeLine(grade) === null && grade.length >= 2;
  const design: Point2D[] = usable
    ? Array.from({ length: 241 }, (_, i) => analysis.startStation + (analysis.length * i) / 240).flatMap((station) => {
        const z = gradeElevationAt(grade, station);
        return z === null ? [] : [{ x: station, y: z }];
      })
    : [];
  const elevations = [...analysis.profile.flatMap((run) => run.map((sample) => sample.z)), ...design.map((point) => point.y)];

  if (elevations.length === 0) return null;

  const min = Math.min(...elevations) - 0.5;
  const max = Math.max(...elevations) + 0.5;
  const x = (station: number): number => ((station - analysis.startStation) / Math.max(analysis.length, 1e-9)) * width;
  const y = (z: number): number => height - ((z - min) / (max - min)) * height;

  return (
    <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label="Perfil do terreno e greide" style={{ width: "100%", height: 180, background: "#0b1220", borderRadius: 4 }}>
      {analysis.profile.map((run, index) => (
        <polyline key={index} points={run.map((sample) => `${x(sample.distance)},${y(sample.z)}`).join(" ")} fill="none" stroke="#c08457" strokeWidth={2} vectorEffect="non-scaling-stroke" />
      ))}
      {design.length > 1 && <polyline points={design.map((point) => `${x(point.x)},${y(point.y)}`).join(" ")} fill="none" stroke="#ef4444" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
    </svg>
  );
}

/** Diagrama de massas em miniatura (só exibição): acima do zero sobra corte, abaixo falta. */
function MassPreview({ earthwork }: { earthwork: EarthworkResult }) {
  const width = 900;
  const height = 160;
  const { rows } = earthwork;

  if (rows.length < 2) return null;

  const first = rows[0]!.station;
  const span = Math.max(rows[rows.length - 1]!.station - first, 1e-9);
  const max = Math.max(0, ...rows.map((row) => row.mass));
  const min = Math.min(0, ...rows.map((row) => row.mass));
  const range = Math.max(max - min, 1e-9);
  const x = (station: number): number => ((station - first) / span) * width;
  const y = (mass: number): number => 4 + ((max - mass) / range) * (height - 8);

  return (
    <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label="Diagrama de massas" style={{ width: "100%", height: 140, background: "#0b1220", borderRadius: 4 }}>
      <line x1={0} x2={width} y1={y(0)} y2={y(0)} stroke="#64748b" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      <polyline points={rows.map((row) => `${x(row.station)},${y(row.mass)}`).join(" ")} fill="none" stroke="#22d3ee" strokeWidth={2} vectorEffect="non-scaling-stroke" />
      {(earthwork.haul?.lobes ?? []).filter((lobe) => lobe.economic).map((lobe) => (
        <line key={`${lobe.from}-${lobe.to}`} x1={x(lobe.from)} x2={x(lobe.to)} y1={y(lobe.level)} y2={y(lobe.level)} stroke="#fbbf24" strokeWidth={1.5} strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
  );
}

export function CadAlignmentDialog({ cad, onClose, onDrawn, initialTab = "path" }: { cad: CadStore; onClose(): void; onDrawn(): void; initialTab?: AlignmentTab }) {
  const document = cad.modelDocument;
  const alignments = document.alignments ?? [];
  const selection = useMemo(() => alignmentFromSelection(cad), [cad.selectedEntityIds, document]);

  const [draft, setDraft] = useState<CadAlignment | null>(() => {
    // Seleção que é o traçado de um alinhamento abre esse alinhamento; outra seleção válida cria um novo.
    const owner = alignments.find((alignment) =>
      cad.selectedEntityIds.some((id) => id.startsWith(`${alignment.id}:`) || alignment.sourceEntityIds.includes(id))
    );

    return owner ?? selection.alignment ?? alignments[0] ?? null;
  });
  const [tab, setTab] = useState<AlignmentTab>(initialTab);
  const [error, setError] = useState<string | null>(null);
  // Salvar e desenhar, sugerir o greide e a análise rodam no Worker (com andamento e Cancelar).
  const saveJob = useComputeJob();
  const busy = saveJob.busy;
  const [outputs, setOutputs] = useState<ReadonlyArray<AlignmentDrawingGroup> | null>(null);
  const [suggestSpacing, setSuggestSpacing] = useState<number | undefined>(100);
  const [suggestCurve, setSuggestCurve] = useState<number | undefined>(40);
  const [extraText, setExtraText] = useState<string | null>(null);

  const saved = draft !== null && alignments.some((alignment) => alignment.id === draft.id);
  const drawn = draft === null ? [] : alignmentDrawnGroups(document, draft.id);
  const selectedOutputs = outputs ?? (drawn.length > 0 ? drawn : ALIGNMENT_DRAWING_GROUPS);
  const terrainSettings = draft?.surface;
  const source = useMemo(() => collectTerrainSource(document, undefined, terrainSettings), [document, terrainSettings]);
  const analysisState = useAlignmentAnalysis(document, draft, tab === "result" || tab === "volumes");
  const analysis = analysisState.analysis;

  const patch = (changes: Partial<CadAlignment>): void => {
    setError(null);
    setDraft((current) => (current === null ? current : { ...current, ...changes }));
  };
  const choose = (next: CadAlignment | null): void => {
    setDraft(next);
    setOutputs(null);
    setExtraText(null);
    setError(null);
  };

  const problem = (alignment: CadAlignment): string | null => {
    if (alignment.name.trim() === "") return "Dê um nome ao alinhamento.";
    if (!(alignment.stationInterval > 0)) return "O intervalo entre estacas deve ser maior que zero.";
    if (!(alignment.sections.leftSwath >= 0 && alignment.sections.rightSwath >= 0 && alignment.sections.leftSwath + alignment.sections.rightSwath > 0)) return "Informe a faixa levantada das seções.";
    const d = alignment.drawing;
    if (!(d.profileScale > 0 && d.sectionScale > 0 && d.verticalExaggeration > 0 && d.sectionColumns >= 1)) return "Escalas, exagero e colunas devem ser maiores que zero.";

    return (
      validateGradeLine(alignment.grade) ??
      validateSectionTemplate(alignment.template) ??
      (alignment.superelevation === undefined ? null : validateSuperelevation(alignment.superelevation)) ??
      (alignment.widening === undefined ? null : validateWidening(alignment.widening)) ??
      validateEarthworkSettings(alignment.earthwork ?? DEFAULT_EARTHWORK)
    );
  };

  /** Salva o alinhamento e refaz os desenhos marcados (os desmarcados são apagados); depois roda `after`. */
  const save = async (groups: ReadonlyArray<AlignmentDrawingGroup>, after: (alignment: CadAlignment) => void): Promise<void> => {
    if (draft === null) return;

    const invalid = problem(draft);

    if (invalid !== null) {
      setError(invalid);
      return;
    }

    setError(null);

    try {
      const drawing = await saveJob.run({ kind: "alignmentDrawing", document, alignment: { ...draft, name: draft.name.trim() }, groups });

      // Cancelado: nada é gravado e a janela continua aberta.
      if (drawing === null) return;

      cad.executeCommand(new SaveAlignmentCommand(drawing.alignment, drawing, drawn.filter((group) => !groups.includes(group))));
      after(drawing.alignment);
    } catch (planError) {
      setError(planError instanceof Error ? planError.message : "Não foi possível salvar o alinhamento.");
    }
  };

  const submit = (): void => {
    void save(selectedOutputs, () => {
      // O enquadramento só vale quando há desenho novo.
      if (selectedOutputs.some((group) => !drawn.includes(group))) onDrawn();
      onClose();
    });
  };

  const pickOnProfile = (): void => {
    const groups = selectedOutputs.includes("profile") ? selectedOutputs : [...selectedOutputs, "profile" as const];

    void save(groups, (alignment) => {
      cad.startGradeLine(alignment.id);
      onClose();
    });
  };

  const download = (kind: "profile" | "areas" | "points" | "volumes"): void => {
    if (draft === null || analysis === null) return;

    if (analysisState.stale) {
      setError("A análise está sendo recalculada com as últimas mudanças: aguarde o fim do cálculo para baixar o CSV.");
      return;
    }

    const serializers = { profile: serializeProfileToCsv, areas: serializeSectionAreasToCsv, points: serializeSectionPointsToCsv, volumes: serializeEarthworkToCsv };
    const names = { profile: "perfil", areas: "secoes-areas", points: "secoes-pontos", volumes: "volumes" };
    const safe = draft.name.replace(/[^\p{L}\p{N}_-]+/gu, "-");
    downloadBlob(new Blob([serializers[kind](draft, analysis)], { type: "text/csv;charset=utf-8" }), `${safe}-${names[kind]}.csv`);
  };

  const boundary = useMemo(() => {
    for (const entity of document.entities) {
      if (cad.selectedEntityIds.includes(entity.id) && entity.type === "polyline" && entity.closed && entity.points.length >= 3) {
        return entity.points;
      }
    }

    return null;
  }, [cad.selectedEntityIds, document]);

  if (draft === null) {
    return (
      <Modal title="Alinhamento" className="cad-template-modal" onCancel={onClose} onSubmit={onClose} actions={<button type="submit" className="cad-cloud-btn primary" data-autofocus>Fechar</button>}>
        <div className="cad-template-detail">
          <p>Nenhum alinhamento no desenho.</p>
          <p className="cad-template-hint">Selecione a polilinha (ou as linhas e arcos ligados) do eixo e abra esta janela de novo. A primeira entidade selecionada define o sentido.</p>
          {cad.selectedEntityIds.length > 0 && selection.error !== null && <div className="cad-cloud-error" role="alert">{selection.error}</div>}
        </div>
      </Modal>
    );
  }

  const length = alignmentLengthMeters(document, draft);
  const end = draft.startStation + length;
  const toDrawing = (value: number): number => convertUnit(value, "m", document.units);
  const fromDrawing = (value: number | undefined): number | undefined => (value === undefined ? undefined : convertUnit(value, document.units, "m"));
  const station = (value: number): string => formatStation(value, draft.stationFormat, draft.stationInterval);
  const setGrade = (index: number, changes: Partial<GradePoint>): void => patch({ grade: draft.grade.map((point, i) => (i === index ? { ...point, ...changes } : point)) });
  const setSurface = (changes: Partial<CadAlignment["surface"]>): void => {
    // Campo apagado sai do objeto (o JSON não guarda indefinidos).
    const surface = Object.fromEntries(Object.entries({ ...draft.surface, ...changes }).filter(([, value]) => value !== undefined)) as CadAlignment["surface"];
    patch({ surface });
  };
  const gradeError = validateGradeLine(draft.grade);
  const earthworkSettings = draft.earthwork ?? DEFAULT_EARTHWORK;
  const setEarthwork = (changes: Partial<EarthworkSettings>, remove: ReadonlyArray<keyof EarthworkSettings> = []): void => {
    const merged: Record<string, unknown> = { ...earthworkSettings, ...changes };

    for (const key of remove) delete merged[key];

    patch({ earthwork: merged as unknown as EarthworkSettings });
  };
  const toggleOutput = (group: AlignmentDrawingGroup, checked: boolean): void =>
    setOutputs(checked ? ALIGNMENT_DRAWING_GROUPS.filter((item) => item === group || selectedOutputs.includes(item)) : selectedOutputs.filter((item) => item !== group));
  const volumes = analysis?.earthwork ?? null;

  return (
    <Modal
      title="Alinhamento, perfil e seções"
      className="cad-template-modal"
      onCancel={onClose}
      onSubmit={submit}
      actions={(
        <>
          {saved && (
            <button
              type="button"
              className="cad-cloud-btn"
              disabled={busy}
              onClick={() => {
                if (window.confirm(`Excluir o alinhamento "${draft.name}" e os desenhos gerados por ele?`)) {
                  cad.executeCommand(new RemoveAlignmentCommand(draft.id));
                  onClose();
                }
              }}
            >
              Excluir
            </button>
          )}
          <button type="button" className="cad-cloud-btn" onClick={onClose}>Cancelar</button>
          <button type="submit" className="cad-cloud-btn primary" disabled={busy}>{busy ? "Gerando…" : "Salvar e desenhar"}</button>
        </>
      )}
    >
      <div className="cad-template-detail">
        <div className="cad-template-modes">
          <select
            className="cad-cloud-input"
            aria-label="Alinhamento"
            value={draft.id}
            onChange={(event) => choose(alignments.find((alignment) => alignment.id === event.target.value) ?? selection.alignment)}
          >
            {!saved && <option value={draft.id}>{draft.name} (novo)</option>}
            {alignments.map((alignment) => <option key={alignment.id} value={alignment.id}>{alignment.name}</option>)}
          </select>
          {saved && selection.alignment !== null && !draft.sourceEntityIds.some((id) => cad.selectedEntityIds.includes(id)) && (
            <button type="button" className="cad-cloud-btn" onClick={() => choose(selection.alignment)}>Novo da seleção</button>
          )}
        </div>

        <div className="cad-template-modes" role="tablist">
          {TABS.map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} className={`cad-cloud-btn ${tab === id ? "primary" : ""}`} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </div>

        {tab === "path" && (
          <div key={draft.id}>
            <div className="cad-modal-grid">
              <label className="cad-modal-field">
                <span>Nome</span>
                <input className="cad-cloud-input" aria-label="Nome do alinhamento" data-autofocus value={draft.name} onChange={(event) => patch({ name: event.target.value })} />
              </label>
              <NumberField label="Estaca inicial (m)" value={draft.startStation} onChange={(value) => patch({ startStation: value! })} />
              <NumberField label="Intervalo entre estacas (m)" value={draft.stationInterval} onChange={(value) => patch({ stationInterval: value! })} />
              <label className="cad-modal-field">
                <span>Formato das estacas</span>
                <select className="cad-cloud-input" aria-label="Formato das estacas" value={draft.stationFormat} onChange={(event) => patch({ stationFormat: event.target.value as CadAlignment["stationFormat"] })}>
                  <option value="stake">Estaca + metros (12+7,50)</option>
                  <option value="km">Quilômetro + metros (1+247,50)</option>
                </select>
              </label>
            </div>
            <p className="cad-template-hint">
              Comprimento {meters(length)} m, de {station(draft.startStation)} a {station(end)}; {draft.segments.filter((segment) => segment.type === "line").length} reta(s),{" "}
              {draft.segments.filter((segment) => segment.type === "arc").length} arco(s) e {draft.segments.filter((segment) => segment.type === "spiral").length} espiral(is) de transição.
            </p>
            <p className="cad-template-hint">"Atualizar pelo desenho original" volta ao traçado das entidades de origem e desfaz as espirais e curvas refeitas na aba Curvas.</p>
            <div className="cad-template-modes">
              <button type="button" className="cad-cloud-btn" onClick={() => patch({ segments: reverseAlignment(draft.segments) })}>Inverter sentido</button>
              <button
                type="button"
                className="cad-cloud-btn"
                disabled={draft.sourceEntityIds.length === 0}
                onClick={() => {
                  const path = alignmentPathFromEntities(document, draft.sourceEntityIds);
                  if ("error" in path) setError(path.error);
                  else patch({ segments: path.segments });
                }}
              >
                Atualizar pelo desenho original
              </button>
            </div>
          </div>
        )}

        {tab === "curves" && (
          <div key={draft.id}>
            <CurvesPanel document={document} draft={draft} onChange={(next) => { setError(null); setDraft(next); }} />
          </div>
        )}

        {tab === "super" && (
          <div key={draft.id}>
            <SuperelevationPanel document={document} draft={draft} onChange={(next) => { setError(null); setDraft(next); }} />
          </div>
        )}

        {tab === "surface" && (
          <div key={draft.id}>
            <p className="cad-template-hint">
              O terreno deste alinhamento tem {source.vertices.length} pontos com cota e {source.breaklines?.length ?? 0} linha(s) de quebra.
              {source.vertices.length < 3 ? " Importe pontos topográficos (aba Topografia) ou revise as camadas." : ""}
            </p>
            {(source.notes ?? []).map((note) => <p key={note} className="cad-template-hint cad-terrain-warning" role="alert">{note}</p>)}
            <TerrainLayerPicker document={document} value={draft.surface.layerIds} onChange={(layerIds) => setSurface({ layerIds: layerIds! })} />
            <BreaklineLayerPicker document={document} value={draft.surface.breaklineLayerIds} onChange={(breaklineLayerIds) => setSurface({ breaklineLayerIds: breaklineLayerIds! })} />
            <div className="cad-modal-grid">
              <NumberField optional label="Aresta máxima (m, vazio = sem limite)" value={fromDrawing(draft.surface.maxEdgeLength)} onChange={(value) => setSurface({ maxEdgeLength: value === undefined || value <= 0 ? undefined! : toDrawing(value) })} />
              <NumberField optional label="Ângulo mínimo (°, vazio = sem limite)" value={draft.surface.minAngleDegrees} onChange={(value) => setSurface({ minAngleDegrees: value === undefined || value <= 0 ? undefined! : value })} />
            </div>
            <div className="cad-template-modes">
              <button type="button" className="cad-cloud-btn" disabled={boundary === null} onClick={() => setSurface({ boundary: boundary! })}>Usar o contorno selecionado</button>
              <button type="button" className="cad-cloud-btn" disabled={draft.surface.boundary === undefined} onClick={() => setSurface({ boundary: undefined! })}>Remover contorno</button>
              <span className="cad-template-hint">{draft.surface.boundary === undefined ? "Sem contorno." : `Contorno com ${draft.surface.boundary.length} vértices.`}</span>
            </div>
          </div>
        )}

        {tab === "grade" && (
          <div key={draft.id}>
            <table className="cad-alignment-table">
              <thead>
                <tr><th>PIV</th><th>Estaca (m)</th><th>Cota (m)</th><th>Curva vertical L (m)</th><th /></tr>
              </thead>
              <tbody>
                {draft.grade.map((point, index) => (
                  <tr key={`${index}-${draft.grade.length}`}>
                    <td>{index + 1}</td>
                    <td><NumberField label={`Estaca do PIV ${index + 1}`} value={point.station} onChange={(value) => setGrade(index, { station: value! })} /></td>
                    <td><NumberField label={`Cota do PIV ${index + 1}`} value={point.elevation} onChange={(value) => setGrade(index, { elevation: value! })} /></td>
                    <td>
                      {index === 0 || index === draft.grade.length - 1
                        ? "—"
                        : <NumberField label={`Curva do PIV ${index + 1}`} value={point.curveLength} onChange={(value) => setGrade(index, { curveLength: value! })} />}
                    </td>
                    <td><button type="button" className="cad-cloud-btn" aria-label={`Remover PIV ${index + 1}`} onClick={() => patch({ grade: draft.grade.filter((_, i) => i !== index) })}>×</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {draft.grade.length === 0 && <p className="cad-template-hint">Sem greide: o perfil mostra só o terreno e as seções ficam sem projeto.</p>}
            {gradeError !== null && <div className="cad-cloud-error" role="alert">{gradeError}</div>}
            <div className="cad-template-modes">
              <button
                type="button"
                className="cad-cloud-btn"
                onClick={() => {
                  const last = draft.grade[draft.grade.length - 1];
                  const nextStation = last === undefined ? draft.startStation : last.station < end ? end : last.station + draft.stationInterval;
                  patch({ grade: [...draft.grade, { station: Number(nextStation.toFixed(2)), elevation: last?.elevation ?? 0, curveLength: 0 }] });
                }}
              >
                Adicionar PIV
              </button>
              <button type="button" className="cad-cloud-btn" disabled={busy} onClick={pickOnProfile}>Clicar os PIVs no perfil</button>
            </div>
            <fieldset className="cad-template-options">
              <legend>Sugerir pelo terreno (substitui o greide)</legend>
              <div className="cad-modal-grid">
                <NumberField label="Distância entre PIVs (m)" value={suggestSpacing} onChange={setSuggestSpacing} />
                <NumberField label="Curva vertical (m)" value={suggestCurve} onChange={setSuggestCurve} />
              </div>
              <button
                type="button"
                className="cad-cloud-btn"
                disabled={busy}
                onClick={() => {
                  setError(null);
                  // Só o perfil do eixo entra no cálculo (sem seções): a triangulação do terreno é o que pesa.
                  void saveJob.run({ kind: "alignment", document, alignment: draft, options: { sections: false } })
                    .then((profileOnly) => {
                      if (profileOnly === null) return;

                      const grade = suggestGradeLine(profileOnly, suggestSpacing ?? 0, suggestCurve ?? 0);

                      if (grade.length < 2) setError("O eixo não passa sobre a superfície: não há o que sugerir.");
                      else patch({ grade });
                    })
                    .catch((suggestError: unknown) => setError(suggestError instanceof Error ? suggestError.message : "Não foi possível sugerir o greide."));
                }}
              >
                Sugerir greide
              </button>
            </fieldset>
          </div>
        )}

        {tab === "template" && (
          <div key={draft.id}>
            <fieldset className="cad-template-options">
              <legend>Plataforma e taludes</legend>
              <div className="cad-modal-grid">
                {([
                  ["leftWidth", "Largura à esquerda (m)"],
                  ["rightWidth", "Largura à direita (m)"],
                  ["crossSlope", "Declividade transversal (%)"],
                  ["cutSlope", "Talude de corte (H:1 V)"],
                  ["fillSlope", "Talude de aterro (H:1 V)"],
                  ["benchHeight", "Altura entre bermas (m, 0 = sem)"],
                  ["benchWidth", "Largura da berma (m)"]
                ] as const).map(([field, label]) => (
                  <NumberField key={field} label={label} value={draft.template[field]} onChange={(value) => patch({ template: { ...draft.template, [field]: value! } })} />
                ))}
              </div>
            </fieldset>
            <fieldset className="cad-template-options">
              <legend>Seções</legend>
              <div className="cad-modal-grid">
                <NumberField label="Faixa levantada à esquerda (m)" value={draft.sections.leftSwath} onChange={(value) => patch({ sections: { ...draft.sections, leftSwath: value! } })} />
                <NumberField label="Faixa levantada à direita (m)" value={draft.sections.rightSwath} onChange={(value) => patch({ sections: { ...draft.sections, rightSwath: value! } })} />
                <label className="cad-modal-field">
                  <span>Estacas extras (m, separadas por ;)</span>
                  <input
                    className="cad-cloud-input"
                    aria-label="Estacas extras"
                    value={extraText ?? draft.sections.extraStations.map((value) => toText(value)).join("; ")}
                    onChange={(event) => {
                      setExtraText(event.target.value);
                      const extraStations = event.target.value.split(";").flatMap((part) => parseText(part) ?? []);
                      patch({ sections: { ...draft.sections, extraStations } });
                    }}
                  />
                </label>
              </div>
              <label className="cad-template-check">
                <input type="checkbox" aria-label="Seções nas concordâncias" checked={draft.sections.atJoints} onChange={(event) => patch({ sections: { ...draft.sections, atJoints: event.target.checked } })} /> Seções também no início e no fim das curvas (PC/PT) e nos vértices
              </label>
              <div className="cad-modal-grid">
                <NumberField
                  label="Faixa máxima do alargamento automático (m)"
                  value={draft.sections.maxSwath ?? DEFAULT_MAX_SWATH}
                  onChange={(value) => patch({ sections: { ...draft.sections, maxSwath: Math.max(value!, 1) } })}
                />
                <label className="cad-modal-field">
                  <span>Terreno além do levantamento</span>
                  <select
                    className="cad-cloud-input"
                    aria-label="Terreno além do levantamento"
                    value={draft.sections.terrainExtension ?? "none"}
                    onChange={(event) => patch({ sections: { ...draft.sections, terrainExtension: event.target.value as "none" | "flat" } })}
                  >
                    <option value="none">Não prolongar (o talude fica aberto e é avisado)</option>
                    <option value="flat">Prolongar na horizontal (estimativa)</option>
                  </select>
                </label>
              </div>
              <p className="cad-template-hint">
                Onde o talude não alcança o terreno dentro da faixa levantada, a seção é alargada sozinha até a faixa máxima. Se o levantamento termina antes, a seção fica aberta (volume subestimado) e é avisada;
                "Prolongar na horizontal" fecha o talude no último ponto levantado e marca a seção como estimada.
              </p>
            </fieldset>
          </div>
        )}

        {tab === "drawing" && (
          <div key={draft.id}>
            <fieldset className="cad-template-options">
              <legend>Desenhos no projeto (o desmarcado é apagado)</legend>
              {ALIGNMENT_DRAWING_GROUPS.map((group) => (
                <label key={group} className="cad-template-check">
                  <input
                    type="checkbox"
                    aria-label={GROUP_LABELS[group]}
                    checked={selectedOutputs.includes(group)}
                    onChange={(event) => toggleOutput(group, event.target.checked)}
                  />{" "}
                  {GROUP_LABELS[group]}
                </label>
              ))}
            </fieldset>
            <div className="cad-modal-grid">
              <label className="cad-modal-field">
                <span>Escala horizontal (planta e perfil)</span>
                <ScaleSelect label="Escala horizontal" value={draft.drawing.profileScale} onChange={(value) => patch({ drawing: { ...draft.drawing, profileScale: value } })} />
              </label>
              <NumberField label="Exagero vertical do perfil" value={draft.drawing.verticalExaggeration} onChange={(value) => patch({ drawing: { ...draft.drawing, verticalExaggeration: value! } })} />
              <label className="cad-modal-field">
                <span>Escala das seções</span>
                <ScaleSelect label="Escala das seções" value={draft.drawing.sectionScale} onChange={(value) => patch({ drawing: { ...draft.drawing, sectionScale: value } })} />
              </label>
              <NumberField label="Seções por linha" value={draft.drawing.sectionColumns} onChange={(value) => patch({ drawing: { ...draft.drawing, sectionColumns: Math.round(value!) } })} />
            </div>
            <p className="cad-template-hint">Perfil e seções entram abaixo do levantamento, e o quadro de volumes à esquerda do perfil. Mova pela linha de base (ou pelo sublinhado do título das seções) junto com o desenho: a posição é mantida ao refazer.</p>
          </div>
        )}

        {tab === "result" && analysis !== null && (
          <div>
            <ProfilePreview analysis={analysis} grade={draft.grade} />
            {analysis.warnings.map((warning) => <p key={warning} className="cad-template-hint">{warning}</p>)}
            <div className="cad-alignment-scroll">
              <table className="cad-alignment-table">
                <thead>
                  <tr><th>Estaca</th><th>Terreno (m)</th><th>Projeto (m)</th><th>Corte/Aterro (m)</th><th>Área corte (m²)</th><th>Área aterro (m²)</th></tr>
                </thead>
                <tbody>
                  {analysis.sections.map((section, index) => (
                    <tr key={section.station}>
                      <td>{station(section.station)}</td>
                      <td>{meters(section.ground)}</td>
                      <td>{meters(section.designElevation)}</td>
                      <td>{meters(analysis.rows[index]!.difference)}</td>
                      <td>{section.design === null ? "—" : meters(section.cutArea)}</td>
                      <td>{section.design === null ? "—" : meters(section.fillArea)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="cad-template-modes">
              <button type="button" className="cad-cloud-btn" onClick={() => download("profile")}>CSV do perfil</button>
              <button type="button" className="cad-cloud-btn" onClick={() => download("areas")}>CSV das áreas</button>
              <button type="button" className="cad-cloud-btn" onClick={() => download("points")}>CSV dos pontos das seções</button>
            </div>
          </div>
        )}

        {tab === "volumes" && analysis !== null && volumes !== null && (
          <div key={draft.id}>
            <div className="cad-modal-grid">
              <label className="cad-modal-field">
                <span>Método</span>
                <select className="cad-cloud-input" aria-label="Método de volume" value={earthworkSettings.method} onChange={(event) => setEarthwork({ method: event.target.value as VolumeMethod })}>
                  <option value="average">Média das áreas</option>
                  <option value="prismoidal">Prismoidal (com a seção do meio)</option>
                </select>
              </label>
              <NumberField label="Fator de homogeneização" value={earthworkSettings.homogenization} onChange={(value) => setEarthwork({ homogenization: value! })} />
              <NumberField label="Empolamento (%)" value={earthworkSettings.swell} onChange={(value) => setEarthwork({ swell: value! })} />
            </div>
            <p className="cad-template-hint">
              Homogeneização: m³ de corte no terreno para 1 m³ de aterro compactado (1 = sem ajuste). Empolamento: aumento de volume do material solto, para o transporte.
            </p>
            <label className="cad-template-check">
              <input type="checkbox" aria-label="Correção de curvatura" checked={earthworkSettings.curvature === true} onChange={(event) => (event.target.checked ? setEarthwork({ curvature: true }) : setEarthwork({}, ["curvature"]))} />{" "}
              Correção de curvatura (Pappus): o volume de um trecho em curva usa o caminho do centro de gravidade da seção, e não o do eixo
            </label>
            <MaterialsPanel settings={earthworkSettings} setEarthwork={setEarthwork} />
            <HaulPanel settings={earthworkSettings} setEarthwork={setEarthwork} />
            <table className="cad-alignment-table" data-testid="volume-totals">
              <tbody>
                <tr><td>Corte</td><td>{meters(volumes.totals.cut)} m³</td><td>Corte solto</td><td>{meters(volumes.totals.looseCut)} m³</td></tr>
                <tr><td>Aterro</td><td>{meters(volumes.totals.fill)} m³</td><td>Aterro homogeneizado</td><td>{meters(volumes.totals.adjustedFill)} m³</td></tr>
                <tr>
                  <td>{volumes.totals.balance >= 0 ? "Bota-fora" : "Empréstimo"}</td>
                  <td>{meters(volumes.totals.balance >= 0 ? volumes.totals.waste : volumes.totals.borrow)} m³</td>
                  <td>{volumes.totals.balance >= 0 ? "Bota-fora solto" : "Empréstimo solto"}</td>
                  <td>{meters(volumes.totals.balance >= 0 ? volumes.totals.looseWaste : volumes.totals.looseBorrow)} m³</td>
                </tr>
              </tbody>
            </table>
            <MassPreview earthwork={volumes} />
            <EarthworkDetails alignment={draft} earthwork={volumes} settings={earthworkSettings} />
            {analysis.warnings.map((warning) => <p key={warning} className="cad-template-hint">{warning}</p>)}
            <div className="cad-alignment-scroll">
              <table className="cad-alignment-table">
                <thead>
                  <tr><th>Estaca</th><th>Área corte (m²)</th><th>Área aterro (m²)</th><th>Dist. (m)</th><th>Vol. corte (m³)</th><th>Vol. aterro (m³)</th><th>Corte acum. (m³)</th><th>Aterro acum. (m³)</th><th>Ord. massa (m³)</th></tr>
                </thead>
                <tbody>
                  {volumes.rows.map((row) => (
                    <tr key={row.station}>
                      <td>{station(row.station)}</td>
                      <td>{meters(row.areas?.cut ?? null)}</td>
                      <td>{meters(row.areas?.fill ?? null)}</td>
                      <td>{meters(row.interval?.length ?? null)}</td>
                      <td>{meters(row.interval?.cut ?? null)}</td>
                      <td>{meters(row.interval?.fill ?? null)}</td>
                      <td>{meters(row.cutTotal)}</td>
                      <td>{meters(row.fillTotal)}</td>
                      <td>{meters(row.mass)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <label className="cad-template-check">
              <input type="checkbox" aria-label="Desenhar o quadro e o diagrama" checked={selectedOutputs.includes("volumes")} onChange={(event) => toggleOutput("volumes", event.target.checked)} />{" "}
              Desenhar o quadro e o diagrama no projeto ao salvar
            </label>
            <div className="cad-template-modes">
              <button type="button" className="cad-cloud-btn" onClick={() => download("volumes")}>CSV dos volumes</button>
            </div>
          </div>
        )}

        {busy && <CadComputeProgress progress={saveJob.progress} label="Calculando o alinhamento…" onCancel={saveJob.cancel} />}
        {!busy && analysisState.busy && (tab === "result" || tab === "volumes") && (
          <CadComputeProgress progress={analysisState.progress} label="Analisando o alinhamento…" onCancel={analysisState.cancel} />
        )}
        {analysisState.error !== null && <div className="cad-cloud-error" role="alert">{analysisState.error}</div>}
        {error !== null && <div className="cad-cloud-error" role="alert">{error}</div>}
      </div>
    </Modal>
  );
}
