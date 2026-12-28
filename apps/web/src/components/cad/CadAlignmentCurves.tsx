import {
  alignmentCurveTable,
  editAlignmentCurve,
  formatStation,
  suggestSuperelevation,
  type CadAlignment,
  type CadDocument,
  type CurveDesign,
  type CurveRow
} from "@cad-web/cad-core";
import { validateSuperelevation, validateWidening, voshellWidening, type SuperelevationPivot, type SuperelevationSettings, type WideningPoint } from "@cad-web/cad-geometry";
import { serializeCurveTableToCsv, serializeSuperelevationToCsv } from "@cad-web/cad-io";
import { useMemo, useState } from "react";
import { downloadBlob } from "../../services/dxfExportService";
import { NumberField } from "./CadNumberField";
import { useComputeJob } from "./useComputeJob";

/**
 * Abas Curvas e Superelevação da janela do alinhamento: tabela de PIs (raio e espirais de transição), geração das
 * tabelas de superelevação e superlargura e edição delas ponto a ponto. Só reúne as escolhas; as curvas, as rampas
 * e as cotas são do kernel (cad-geometry e cad-core).
 */

const meters = (value: number | null, decimals = 2): string => (value === null ? "—" : value.toFixed(decimals).replace(".", ","));

const safeName = (name: string): string => name.replace(/[^\p{L}\p{N}_-]+/gu, "-");

type CurveEdit = Readonly<{ radius?: number; lsIn?: number; lsOut?: number }>;

export function CurvesPanel({ document, draft, onChange }: { document: CadDocument; draft: CadAlignment; onChange(next: CadAlignment): void }) {
  const rows = useMemo(() => alignmentCurveTable(document, draft), [document, draft]);
  const [edits, setEdits] = useState<Readonly<Record<number, CurveEdit>>>({});
  const [message, setMessage] = useState<string | null>(null);
  const station = (value: number): string => formatStation(value, draft.stationFormat, draft.stationInterval);
  const setEdit = (index: number, changes: CurveEdit): void => setEdits((current) => ({ ...current, [index]: { ...current[index], ...changes } }));

  const apply = (row: CurveRow): void => {
    const edit = edits[row.index];
    const radius = edit?.radius ?? row.radius;

    if (radius === null || radius === undefined || !(radius > 0)) {
      setMessage(`PI ${row.index + 1}: informe o raio da curva.`);
      return;
    }

    const result = editAlignmentCurve(document, draft, row.index, { radius, lsIn: edit?.lsIn ?? row.lsIn, lsOut: edit?.lsOut ?? row.lsOut });

    if ("error" in result) {
      setMessage(`PI ${row.index + 1}: ${result.error}`);
      return;
    }

    setMessage(null);
    setEdits((current) => Object.fromEntries(Object.entries(current).filter(([key]) => Number(key) !== row.index)));
    onChange(result.alignment);
  };

  const remove = (row: CurveRow): void => {
    const result = editAlignmentCurve(document, draft, row.index, null);

    if ("error" in result) {
      setMessage(`PI ${row.index + 1}: ${result.error}`);
      return;
    }

    setMessage(null);
    setEdits((current) => Object.fromEntries(Object.entries(current).filter(([key]) => Number(key) !== row.index)));
    onChange(result.alignment);
  };

  if (rows.length === 0) {
    return (
      <div>
        <p className="cad-template-hint">
          O eixo não tem vértices entre retas. Desenhe o traçado com retas (tangentes) e crie o alinhamento: cada vértice vira um PI em que se pode definir o raio e as espirais de transição.
        </p>
      </div>
    );
  }

  return (
    <div>
      <p className="cad-template-hint">
        Cada linha é um PI do traçado. Informe o raio e o comprimento das espirais (0 = sem espiral) e aplique: as retas vizinhas só encurtam ou alongam, e a curva (espiral–círculo–espiral) fica tangente às duas.
        Deflexão positiva = vira à direita.
      </p>
      <table className="cad-alignment-table">
        <thead>
          <tr>
            <th>PI</th><th>Deflexão (°)</th><th>Raio (m)</th><th>Ls entrada (m)</th><th>Ls saída (m)</th><th>TS / PC</th><th>SC</th><th>CS</th><th>ST / PT</th><th>Espirais até (m)</th><th />
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const edit = edits[row.index];
            const hasSpiral = row.radius !== null && (row.lsIn > 0 || row.lsOut > 0);

            return (
              <tr key={`${draft.id}-${row.index}-${draft.segments.length}`}>
                <td>{row.index + 1}</td>
                <td>{meters(row.deflection, 3)}</td>
                <td><NumberField optional label={`Raio do PI ${row.index + 1}`} value={edit?.radius ?? row.radius ?? undefined} onChange={(value) => setEdit(row.index, { radius: value! })} /></td>
                <td><NumberField label={`Espiral de entrada do PI ${row.index + 1}`} value={edit?.lsIn ?? row.lsIn} onChange={(value) => setEdit(row.index, { lsIn: value! })} /></td>
                <td><NumberField label={`Espiral de saída do PI ${row.index + 1}`} value={edit?.lsOut ?? row.lsOut} onChange={(value) => setEdit(row.index, { lsOut: value! })} /></td>
                <td>{station(row.startStation)}</td>
                <td>{hasSpiral && row.lsIn > 0 ? station(row.scStation) : "—"}</td>
                <td>{hasSpiral && row.lsOut > 0 ? station(row.csStation) : "—"}</td>
                <td>{station(row.endStation)}</td>
                <td>{row.radius === null ? "—" : meters(row.maxSpiralTotal)}</td>
                <td>
                  {row.editable ? (
                    <>
                      <button type="button" className="cad-cloud-btn" aria-label={`Aplicar curva do PI ${row.index + 1}`} onClick={() => apply(row)}>Aplicar</button>
                      <button type="button" className="cad-cloud-btn" aria-label={`Remover curva do PI ${row.index + 1}`} disabled={row.kind === "corner"} onClick={() => remove(row)}>Sem curva</button>
                    </>
                  ) : (
                    <span className="cad-template-hint" title="O trecho entre as retas não é espiral–círculo–espiral (curva composta, por exemplo).">Curva composta</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {message !== null && <div className="cad-cloud-error" role="alert">{message}</div>}
      <p className="cad-template-hint">
        "Espirais até" é a soma máxima dos dois comprimentos que ainda deixa trecho circular. Para uma curva composta o desenho original segue valendo; a transição só se refaz entre duas retas.
      </p>
      <div className="cad-template-modes">
        <button
          type="button"
          className="cad-cloud-btn"
          onClick={() => downloadBlob(new Blob([serializeCurveTableToCsv(draft, rows)], { type: "text/csv;charset=utf-8" }), `${safeName(draft.name)}-curvas.csv`)}
        >
          Baixar tabela de curvas (CSV)
        </button>
      </div>
    </div>
  );
}

const PIVOT_LABELS: Readonly<Record<SuperelevationPivot, string>> = {
  axis: "No eixo",
  left: "Na borda esquerda",
  right: "Na borda direita"
};

type Design = Readonly<{ e?: number; widening?: number }>;

export function SuperelevationPanel({ document, draft, onChange }: { document: CadDocument; draft: CadAlignment; onChange(next: CadAlignment): void }) {
  const rows = useMemo(() => alignmentCurveTable(document, draft).filter((row) => row.radius !== null && row.editable), [document, draft]);
  const [designs, setDesigns] = useState<Readonly<Record<number, Design>>>({});
  const [defaultE, setDefaultE] = useState<number | undefined>(6);
  const [runoff, setRunoff] = useState<number | undefined>(40);
  const [share, setShare] = useState<number | undefined>(70);
  const [sides, setSides] = useState<"inner" | "both">("inner");
  const [pivot, setPivot] = useState<SuperelevationPivot>(draft.superelevation?.pivot ?? "axis");
  const [lanes, setLanes] = useState<number | undefined>(2);
  const [wheelbase, setWheelbase] = useState<number | undefined>(6.1);
  const [speed, setSpeed] = useState<number | undefined>(60);
  const [messages, setMessages] = useState<ReadonlyArray<string>>([]);

  const points = draft.superelevation?.points ?? [];
  const widening = draft.widening ?? [];
  const superError = draft.superelevation === undefined ? null : validateSuperelevation(draft.superelevation);
  const wideningError = draft.widening === undefined ? null : validateWidening(draft.widening);
  const crown = draft.template.crossSlope;
  const setDesign = (index: number, changes: Design): void => setDesigns((current) => ({ ...current, [index]: { ...current[index], ...changes } }));
  const eOf = (index: number): number => designs[index]?.e ?? defaultE ?? 0;
  const widthOf = (index: number): number => designs[index]?.widening ?? 0;

  const withTables = (next: Readonly<{ superelevation?: SuperelevationSettings | undefined; widening?: ReadonlyArray<WideningPoint> | undefined }>): CadAlignment => {
    // Tabela vazia ou ausente sai do objeto (o JSON não guarda indefinidos).
    const { superelevation, widening: wideningTable, ...rest } = draft;
    const merged = { superelevation, widening: wideningTable, ...next };

    return {
      ...rest,
      ...(merged.superelevation !== undefined && merged.superelevation.points.length > 0 ? { superelevation: merged.superelevation } : {}),
      ...(merged.widening !== undefined && merged.widening.length > 0 ? { widening: merged.widening } : {})
    };
  };

  const generate = (): void => {
    const curves: CurveDesign[] = rows.map((row) => ({ index: row.index, superelevation: eOf(row.index), widening: widthOf(row.index) }));
    const result = suggestSuperelevation(document, draft, {
      pivot,
      curves,
      runoff: runoff ?? 0,
      tangentShare: (share ?? 0) / 100,
      wideningSides: sides
    });

    setMessages(result.warnings);
    onChange(withTables({ superelevation: result.superelevation, widening: result.widening }));
  };

  const setSuperPoint = (index: number, changes: Partial<{ station: number; left: number; right: number }>): void =>
    onChange(withTables({ superelevation: { pivot: draft.superelevation?.pivot ?? pivot, points: points.map((point, i) => (i === index ? { ...point, ...changes } : point)) } }));
  const setWideningPoint = (index: number, changes: Partial<{ station: number; left: number; right: number }>): void =>
    onChange(withTables({ widening: widening.map((point, i) => (i === index ? { ...point, ...changes } : point)) }));

  // O CSV leva as cotas do eixo sobre o terreno: a triangulação roda no Worker, sem congelar a janela.
  const csvJob = useComputeJob();
  const [csvError, setCsvError] = useState<string | null>(null);
  const downloadCsv = async (): Promise<void> => {
    setCsvError(null);

    try {
      const analysis = await csvJob.run({ kind: "alignment", document, alignment: draft, options: { sections: false } });

      if (analysis !== null) {
        downloadBlob(new Blob([serializeSuperelevationToCsv(draft, analysis)], { type: "text/csv;charset=utf-8" }), `${safeName(draft.name)}-superelevacao.csv`);
      }
    } catch (error) {
      setCsvError(error instanceof Error ? error.message : "Não foi possível gerar o CSV.");
    }
  };

  return (
    <div>
      <p className="cad-template-hint">
        A superelevação e a superlargura são tabelas por estaca (variação linear entre as estacas); fora da tabela vale a seção-tipo (abaulamento de {meters(crown)} % e largura básica).
        Inclinação positiva = a pista desce do eixo para a borda; negativa = sobe.
      </p>

      <fieldset className="cad-template-options">
        <legend>Gerar pelas curvas</legend>
        {rows.length === 0 ? (
          <p className="cad-template-hint">Defina o raio das curvas na aba Curvas para gerar as rampas.</p>
        ) : (
          <>
            <div className="cad-modal-grid">
              <label className="cad-modal-field">
                <span>Greide no (eixo de giro)</span>
                <select className="cad-cloud-input" aria-label="Eixo de giro" value={pivot} onChange={(event) => setPivot(event.target.value as SuperelevationPivot)}>
                  {(Object.keys(PIVOT_LABELS) as SuperelevationPivot[]).map((key) => <option key={key} value={key}>{PIVOT_LABELS[key]}</option>)}
                </select>
              </label>
              <NumberField label="Superelevação padrão (%)" value={defaultE} onChange={setDefaultE} />
              <NumberField label="Rampa sem espiral (m)" value={runoff} onChange={setRunoff} />
              <NumberField label="Parte da rampa na reta (%)" value={share} onChange={setShare} />
              <label className="cad-modal-field">
                <span>Superlargura em</span>
                <select className="cad-cloud-input" aria-label="Lados da superlargura" value={sides} onChange={(event) => setSides(event.target.value as "inner" | "both")}>
                  <option value="inner">Só no lado interno</option>
                  <option value="both">Nos dois lados</option>
                </select>
              </label>
            </div>
            <table className="cad-alignment-table">
              <thead><tr><th>PI</th><th>Raio (m)</th><th>Ls (m)</th><th>Superelevação (%)</th><th>Superlargura (m)</th></tr></thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.index}>
                    <td>{row.index + 1}</td>
                    <td>{meters(row.radius)}</td>
                    <td>{row.lsIn > 0 || row.lsOut > 0 ? `${meters(row.lsIn)} / ${meters(row.lsOut)}` : "—"}</td>
                    <td><NumberField label={`Superelevação do PI ${row.index + 1}`} value={eOf(row.index)} onChange={(value) => setDesign(row.index, { e: value! })} /></td>
                    <td><NumberField label={`Superlargura do PI ${row.index + 1}`} value={widthOf(row.index)} onChange={(value) => setDesign(row.index, { widening: value! })} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="cad-modal-grid">
              <NumberField label="Faixas por pista" value={lanes} onChange={setLanes} />
              <NumberField label="Distância entre eixos do veículo (m)" value={wheelbase} onChange={setWheelbase} />
              <NumberField label="Velocidade (km/h)" value={speed} onChange={setSpeed} />
            </div>
            <div className="cad-template-modes">
              <button
                type="button"
                className="cad-cloud-btn"
                title="Fórmula de Voshell: n (R − √(R² − L²)) + V / (10 √R). Confira com a norma do projeto."
                onClick={() =>
                  setDesigns((current) => ({
                    ...current,
                    ...Object.fromEntries(rows.map((row) => [row.index, { ...current[row.index], widening: Math.round(voshellWidening(row.radius!, lanes ?? 1, wheelbase ?? 0, speed ?? 0) * 100) / 100 }]))
                  }))
                }
              >
                Calcular superlargura (Voshell)
              </button>
              <button type="button" className="cad-cloud-btn primary" onClick={generate}>Gerar tabelas</button>
            </div>
            {messages.map((message) => <p key={message} className="cad-template-hint cad-terrain-warning" role="alert">{message}</p>)}
            <p className="cad-template-hint">
              Com espiral, a superelevação plena é atingida no SC e deixada no CS e a rampa é a própria espiral; sem espiral, a rampa tem o comprimento acima e parte dela fica na reta. O resultado é um ponto de partida, editável abaixo.
              Não há valores de norma embutidos: confira superelevação máxima, rampas e superlargura com a norma do projeto.
            </p>
          </>
        )}
      </fieldset>

      <fieldset className="cad-template-options">
        <legend>Superelevação por estaca</legend>
        <div className="cad-modal-grid">
          <label className="cad-modal-field">
            <span>Eixo de giro (onde o greide vale)</span>
            <select
              className="cad-cloud-input"
              aria-label="Eixo de giro da tabela"
              value={draft.superelevation?.pivot ?? pivot}
              onChange={(event) => {
                const next = event.target.value as SuperelevationPivot;
                setPivot(next);
                if (draft.superelevation !== undefined) onChange(withTables({ superelevation: { ...draft.superelevation, pivot: next } }));
              }}
            >
              {(Object.keys(PIVOT_LABELS) as SuperelevationPivot[]).map((key) => <option key={key} value={key}>{PIVOT_LABELS[key]}</option>)}
            </select>
          </label>
        </div>
        {points.length > 0 && (
          <table className="cad-alignment-table">
            <thead><tr><th>#</th><th>Estaca (m)</th><th>Esquerda (%)</th><th>Direita (%)</th><th /></tr></thead>
            <tbody>
              {points.map((point, index) => (
                <tr key={`${index}-${points.length}`}>
                  <td>{index + 1}</td>
                  <td><NumberField label={`Estaca da superelevação ${index + 1}`} value={point.station} onChange={(value) => setSuperPoint(index, { station: value! })} /></td>
                  <td><NumberField label={`Inclinação esquerda ${index + 1}`} value={point.left} onChange={(value) => setSuperPoint(index, { left: value! })} /></td>
                  <td><NumberField label={`Inclinação direita ${index + 1}`} value={point.right} onChange={(value) => setSuperPoint(index, { right: value! })} /></td>
                  <td><button type="button" className="cad-cloud-btn" aria-label={`Remover superelevação ${index + 1}`} onClick={() => onChange(withTables({ superelevation: { pivot: draft.superelevation?.pivot ?? pivot, points: points.filter((_, i) => i !== index) } }))}>×</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {superError !== null && <div className="cad-cloud-error" role="alert">{superError}</div>}
        <div className="cad-template-modes">
          <button
            type="button"
            className="cad-cloud-btn"
            onClick={() => {
              const last = points[points.length - 1];
              const next = last === undefined ? draft.startStation : last.station + draft.stationInterval;
              onChange(withTables({ superelevation: { pivot: draft.superelevation?.pivot ?? pivot, points: [...points, { station: Number(next.toFixed(2)), left: last?.left ?? crown, right: last?.right ?? crown }] } }));
            }}
          >
            Adicionar estaca
          </button>
          <button
            type="button"
            className="cad-cloud-btn"
            disabled={points.length < 2}
            onClick={() => onChange(withTables({ superelevation: { pivot: draft.superelevation?.pivot ?? pivot, points: [...points].sort((a, b) => a.station - b.station) } }))}
          >
            Ordenar por estaca
          </button>
          <button type="button" className="cad-cloud-btn" disabled={points.length === 0} onClick={() => onChange(withTables({ superelevation: undefined }))}>Limpar superelevação</button>
        </div>
      </fieldset>

      <fieldset className="cad-template-options">
        <legend>Superlargura por estaca</legend>
        {widening.length > 0 && (
          <table className="cad-alignment-table">
            <thead><tr><th>#</th><th>Estaca (m)</th><th>Esquerda (m)</th><th>Direita (m)</th><th /></tr></thead>
            <tbody>
              {widening.map((point, index) => (
                <tr key={`${index}-${widening.length}`}>
                  <td>{index + 1}</td>
                  <td><NumberField label={`Estaca da superlargura ${index + 1}`} value={point.station} onChange={(value) => setWideningPoint(index, { station: value! })} /></td>
                  <td><NumberField label={`Superlargura esquerda ${index + 1}`} value={point.left} onChange={(value) => setWideningPoint(index, { left: value! })} /></td>
                  <td><NumberField label={`Superlargura direita ${index + 1}`} value={point.right} onChange={(value) => setWideningPoint(index, { right: value! })} /></td>
                  <td><button type="button" className="cad-cloud-btn" aria-label={`Remover superlargura ${index + 1}`} onClick={() => onChange(withTables({ widening: widening.filter((_, i) => i !== index) }))}>×</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {wideningError !== null && <div className="cad-cloud-error" role="alert">{wideningError}</div>}
        <div className="cad-template-modes">
          <button
            type="button"
            className="cad-cloud-btn"
            onClick={() => {
              const last = widening[widening.length - 1];
              const next = last === undefined ? draft.startStation : last.station + draft.stationInterval;
              onChange(withTables({ widening: [...widening, { station: Number(next.toFixed(2)), left: last?.left ?? 0, right: last?.right ?? 0 }] }));
            }}
          >
            Adicionar estaca
          </button>
          <button type="button" className="cad-cloud-btn" disabled={widening.length === 0} onClick={() => onChange(withTables({ widening: undefined }))}>Limpar superlargura</button>
        </div>
      </fieldset>

      <div className="cad-template-modes">
        <button type="button" className="cad-cloud-btn" disabled={(points.length === 0 && widening.length === 0) || csvJob.busy} onClick={() => void downloadCsv()}>{csvJob.busy ? "Calculando…" : "Baixar superelevação (CSV)"}</button>
        {csvError !== null && <span className="cad-cloud-error" role="alert">{csvError}</span>}
      </div>
    </div>
  );
}
