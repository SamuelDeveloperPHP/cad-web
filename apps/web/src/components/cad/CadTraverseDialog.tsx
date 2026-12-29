import {
  RemoveTraverseCommand,
  SaveTraverseCommand,
  createTraverse,
  datumDisplayName,
  defaultStationName,
  findTraverseByEntityId,
  formatBrNumber,
  planTraverse,
  systemOfGeoReference,
  traverseFromOutline,
  traverseLegs,
  traverseOutlineOf,
  validateTraverse,
  type CadTraverse,
  type GeoReferenceSystem,
  type TraverseMemorialSettings,
  type TraverseStation
} from "@cad-web/cad-core";
import {
  convertUnit,
  formatBearing,
  formatDms,
  parseAngle,
  parseBearing,
  type TraverseAdjustment,
  type TraverseAngleType,
  type TraverseEntry,
  type TraverseKind
} from "@cad-web/cad-geometry";
import { parseTraverseTable, serializeTraverseToCsv } from "@cad-web/cad-io";
import { useEffect, useMemo, useState } from "react";
import { downloadBlob } from "../../services/dxfExportService";
import { readSurveyTextFile } from "../../services/surveyFiles";
import type { CadStore } from "../../state/useCadStore";
import { Modal } from "./CadBlockPanel";
import { DatumFields } from "./CadDatumControls";
import { NumberField } from "./CadNumberField";
import { ScaleSelect } from "./CadTemplateDialog";

/**
 * Poligonal topográfica e memorial descritivo: a janela reúne as medidas (azimutes, rumos ou ângulos e distâncias),
 * mostra o fechamento, o ajuste, a área e o perímetro e o texto do memorial. O cálculo, o desenho e o desfazer são do
 * kernel (cad-geometry / cad-core); aqui só ficam as escolhas, a leitura da planilha e a gravação no desenho.
 */

const NEW = "";
const newId = (): string => `trav_${crypto.randomUUID().slice(0, 8)}`;
const DEFAULT_SYSTEM: GeoReferenceSystem = { datum: "SIRGAS2000", zone: 23, hemisphere: "S" };

const KIND_LABELS: Readonly<Record<TraverseKind, string>> = {
  closed: "Fechada (volta ao primeiro vértice)",
  connected: "Ligada (parte e chega a pontos conhecidos)",
  open: "Aberta (sem controle de fechamento)"
};

const ANGLE_LABELS: Readonly<Record<TraverseAngleType, string>> = {
  right: "Ângulo horizontal à direita",
  left: "Ângulo horizontal à esquerda",
  deflectionRight: "Deflexão à direita",
  deflectionLeft: "Deflexão à esquerda"
};

const ADJUSTMENT_LABELS: Readonly<Record<TraverseAdjustment, string>> = {
  none: "Sem ajuste (mostra o erro de fechamento)",
  bowditch: "Bowditch (proporcional às distâncias)",
  transit: "Trânsito (proporcional às projeções)"
};

const slug = (text: string): string => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || "poligonal";

/** Ângulo em graus, minutos e segundos com o mínimo de casas que o devolve ao mesmo valor. */
function formatAngle(value: number): string {
  for (const decimals of [0, 1, 2, 3]) {
    const text = formatDms(value, decimals);
    const back = parseAngle(text);

    if (back !== null && Math.abs(back - value) < 5e-9) return text;
  }

  return formatDms(value, 3);
}

const formatSignedAngle = (value: number): string => `${value < 0 ? "−" : "+"}${formatAngle(Math.abs(value))}`;

type DirectionFormat = "azimuth" | "bearing";

/** Rumo com o mínimo de casas de segundos que o devolve ao mesmo azimute. */
function formatBearingText(value: number): string {
  for (const decimals of [0, 1, 2, 3]) {
    const text = formatBearing(value, decimals);
    const back = parseBearing(text);

    if (back !== null && Math.abs(back - value) < 5e-9) return text;
  }

  return formatBearing(value, 3);
}

const formatDirection = (value: number, format: DirectionFormat): string => (format === "bearing" ? formatBearingText(value) : formatAngle(value));

const parseDirection = (text: string, format: DirectionFormat): number | null => {
  if (format === "bearing") return parseBearing(text);

  // No azimute, um rumo com letras também vale (N 45°30' L).
  return parseAngle(text) ?? parseBearing(text);
};

/** Campo de ângulo ou direção: guarda o texto digitado e só avisa quando ele vira um valor. */
function AngleField({ label, value, format, parse, disabled, onChange }: {
  label: string;
  value: number | undefined;
  format(value: number): string;
  parse(text: string): number | null;
  disabled?: boolean;
  onChange(value: number | undefined): void;
}) {
  const [text, setText] = useState(() => (value === undefined ? "" : format(value)));

  // Valor mudado por fora (planilha, seleção, troca de formato) substitui o texto digitado.
  useEffect(() => {
    setText((current) => {
      const parsed = current.trim() === "" ? undefined : parse(current) ?? undefined;

      return parsed === value || (parsed !== undefined && value !== undefined && Math.abs(parsed - value) < 1e-9) ? current : value === undefined ? "" : format(value);
    });
  }, [value, format, parse]);

  const invalid = text.trim() !== "" && parse(text) === null;

  return (
    <input
      className="cad-cloud-input"
      aria-label={label}
      aria-invalid={invalid}
      disabled={disabled}
      value={disabled ? "" : text}
      placeholder={disabled ? "—" : ""}
      onChange={(event) => {
        setText(event.target.value);

        if (event.target.value.trim() === "") {
          onChange(undefined);
          return;
        }

        const parsed = parse(event.target.value);

        if (parsed !== null) onChange(parsed);
      }}
    />
  );
}

const uniqueName = (stations: ReadonlyArray<TraverseStation>): string => {
  const used = new Set(stations.map((station) => station.name.trim().toLowerCase()));

  for (let index = stations.length; index < stations.length + 1000; index += 1) {
    const name = defaultStationName(index);

    if (!used.has(name.toLowerCase())) return name;
  }

  return `P${stations.length + 1}`;
};

const withValues = (station: TraverseStation, patch: Partial<Record<"azimuth" | "angle" | "distance" | "neighbor", number | string | undefined>>): TraverseStation => {
  const { azimuth, angle, distance, neighbor, ...rest } = station;
  const next = { azimuth, angle, distance, neighbor, ...patch } as Record<string, number | string | undefined>;

  return {
    ...rest,
    ...(typeof next.azimuth === "number" ? { azimuth: next.azimuth } : {}),
    ...(typeof next.angle === "number" ? { angle: next.angle } : {}),
    ...(typeof next.distance === "number" ? { distance: next.distance } : {}),
    ...(typeof next.neighbor === "string" && next.neighbor !== "" ? { neighbor: next.neighbor } : {})
  };
};

const fixed = (value: number, decimals = 2): string => formatBrNumber(value, decimals);

export function CadTraverseDialog({ cad, onClose, onDrawn }: { cad: CadStore; onClose(): void; onDrawn(): void }) {
  const document = cad.modelDocument;
  const unit = document.units;
  const traverses = document.traverses ?? [];
  const referenceSystem = document.georeference === undefined ? DEFAULT_SYSTEM : systemOfGeoReference(document.georeference);

  // Contorno selecionado (polilinha ou retângulo) e, se for o desenho de uma poligonal, ela própria.
  const selection = useMemo(() => {
    for (const entity of document.entities) {
      if (!cad.selectedEntityIds.includes(entity.id)) continue;

      const owner = findTraverseByEntityId(traverses, entity.id);

      if (owner !== undefined) return { owner, outline: null };

      const outline = traverseOutlineOf(entity);

      if (outline !== null) return { owner: undefined, outline };
    }

    return { owner: undefined, outline: null };
  }, [cad.selectedEntityIds, document.entities, traverses]);

  const blank = (): CadTraverse => createTraverse(newId(), `Poligonal ${traverses.length + 1}`, referenceSystem);
  const fromSelection = (outline: NonNullable<typeof selection.outline>, name: string, id: string): CadTraverse | null => traverseFromOutline(document, outline.points, outline.closed, id, name);

  const [traverse, setTraverse] = useState<CadTraverse>(() => {
    if (selection.owner !== undefined) return selection.owner;
    if (selection.outline !== null) {
      const read = fromSelection(selection.outline, `Poligonal ${traverses.length + 1}`, newId());

      if (read !== null) return read;
    }

    return traverses[0] ?? blank();
  });
  const [createGeoReference, setCreateGeoReference] = useState(true);
  const [directionFormat, setDirectionFormat] = useState<DirectionFormat>("azimuth");
  const [plotScale, setPlotScale] = useState(() => {
    const height = traverse.drawing.textHeight;

    return height === undefined ? 500 : Math.max(1, Math.round(convertUnit(height, unit, "mm") / 2.5));
  });
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [pasteText, setPasteText] = useState("");
  const [pasteErrors, setPasteErrors] = useState<ReadonlyArray<string>>([]);
  // Texto do memorial alterado à mão: vale só para copiar e baixar, e volta ao gerado quando algo muda na poligonal.
  const [memorialEdit, setMemorialEdit] = useState<string | null>(null);

  const exists = traverses.some((item) => item.id === traverse.id);
  const georeferenced = document.georeference !== undefined;
  // A altura do texto acompanha a escala escolhida, sempre guardada na definição (a unidade do desenho pode mudar).
  const effective = useMemo<CadTraverse>(
    () => ({ ...traverse, drawing: { ...traverse.drawing, textHeight: convertUnit(2.5 * plotScale, "mm", unit) } }),
    [traverse, plotScale, unit]
  );
  const plan = useMemo(() => planTraverse(document, effective, { createGeoReference }), [document, effective, createGeoReference]);
  const solution = plan.solution;
  const validation = useMemo(() => validateTraverse(effective), [effective]);
  const legs = traverseLegs(traverse);
  const closed = traverse.kind === "closed";
  const angular = traverse.entry === "angle";
  const memorialText = memorialEdit ?? plan.memorial;

  const touch = (): void => {
    setSaved(null);
    setError(null);
    setMemorialEdit(null);
  };
  const update = (patch: Partial<CadTraverse>): void => {
    setTraverse((current) => ({ ...current, ...patch }));
    touch();
  };
  // Número opcional da definição: vazio remove a propriedade (exactOptionalPropertyTypes não aceita undefined).
  const updateOptional = (key: "startAzimuth" | "angularToleranceSeconds" | "linearToleranceRatio", value: number | undefined): void => {
    setTraverse((current) => {
      const { [key]: _removed, ...rest } = current;

      return value === undefined ? rest : { ...rest, [key]: value };
    });
    touch();
  };
  const updateMemorial = (patch: Partial<TraverseMemorialSettings>): void => {
    setTraverse((current) => ({ ...current, memorial: { ...current.memorial, ...patch } }));
    touch();
  };
  const updateDrawing = (patch: Partial<CadTraverse["drawing"]>): void => {
    setTraverse((current) => ({ ...current, drawing: { ...current.drawing, ...patch } }));
    touch();
  };
  const updateStation = (index: number, station: TraverseStation): void => {
    setTraverse((current) => ({ ...current, stations: current.stations.map((item, position) => (position === index ? station : item)) }));
    touch();
  };
  const setStations = (stations: ReadonlyArray<TraverseStation>): void => update({ stations });

  const choose = (id: string): void => {
    const found = traverses.find((item) => item.id === id);
    const next = found ?? blank();

    setTraverse(next);
    setPlotScale(next.drawing.textHeight === undefined ? 500 : Math.max(1, Math.round(convertUnit(next.drawing.textHeight, unit, "mm") / 2.5)));
    setPasteErrors([]);
    touch();
  };

  const useSelection = (): void => {
    if (selection.outline === null) return;

    if (!georeferenced) {
      setError("Para ler o contorno é preciso a georreferência do desenho (aba Topografia → Georreferência).");
      return;
    }

    const read = fromSelection(selection.outline, traverse.name, traverse.id);

    if (read === null) {
      setError("Não foi possível ler o contorno: ele precisa de vértices distintos e de georreferência.");
      return;
    }

    setTraverse((current) => ({ ...read, memorial: current.memorial, drawing: current.drawing }));
    touch();
  };

  const applyTable = (text: string): void => {
    const result = parseTraverseTable(text, traverse.entry);

    setPasteErrors(result.errors);

    if (result.errors.length > 0 || result.stations.length === 0) return;

    // O primeiro azimute da entrada por ângulos vem do campo próprio: a planilha só traz os ângulos.
    update({ stations: result.stations });
  };

  const readFile = async (file: File): Promise<void> => {
    try {
      const text = await readSurveyTextFile(file);

      setPasteText(text);
      applyTable(text);
    } catch {
      setPasteErrors(["Não foi possível ler o arquivo."]);
    }
  };

  const build = (): CadTraverse | null => {
    if (validation.errors.length > 0) {
      setError(validation.errors[0]!);
      return null;
    }

    return effective;
  };

  const draw = (): void => {
    const built = build();

    if (built === null) return;

    if (plan.entities.length === 0) {
      setError(plan.warnings[0] ?? "Complete as medidas para calcular e desenhar a poligonal.");
      return;
    }

    cad.executeCommand(new SaveTraverseCommand(built, plan));
    setSaved("Poligonal gravada e desenhada (um único desfazer).");
    setError(null);
    onDrawn();
  };

  const saveDefinition = (): void => {
    const built = build();

    if (built === null) return;

    cad.executeCommand(new SaveTraverseCommand(built));
    setSaved("Definição gravada no desenho (sem redesenhar).");
  };

  const remove = (): void => {
    if (!exists) return;

    cad.executeCommand(new RemoveTraverseCommand(traverse.id));
    setTraverse(blank());
    setSaved("Poligonal removida do desenho (desfazer traz de volta).");
  };

  const copyMemorial = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(memorialText);
      setSaved("Memorial copiado.");
    } catch {
      setError("O navegador não permitiu copiar: baixe o texto.");
    }
  };

  const downloadMemorial = (): void => downloadBlob(new Blob(["\uFEFF", memorialText], { type: "text/plain;charset=utf-8" }), `memorial-${slug(traverse.name)}.txt`);
  const downloadCsv = (): void => downloadBlob(new Blob([serializeTraverseToCsv(effective, solution)], { type: "text/csv;charset=utf-8" }), `poligonal-${slug(traverse.name)}.csv`);

  const hasSolution = solution.vertices.length > 0;
  const directionParse = useMemo(() => (text: string) => parseDirection(text, directionFormat), [directionFormat]);
  const directionShow = useMemo(() => (value: number) => formatDirection(value, directionFormat), [directionFormat]);
  const memorial = traverse.memorial;
  const blockedMessage = !hasSolution ? plan.warnings.find((warning) => warning !== "") : undefined;

  return (
    <Modal
      title="Poligonal e memorial descritivo"
      className="cad-template-modal"
      onCancel={onClose}
      onSubmit={draw}
      actions={(
        <>
          <button type="button" className="cad-cloud-btn" onClick={onClose}>Fechar</button>
          <button type="button" className="cad-cloud-btn" onClick={saveDefinition}>Salvar sem desenhar</button>
          <button type="submit" className="cad-cloud-btn primary" disabled={!hasSolution || plan.entities.length === 0}>Salvar e desenhar</button>
        </>
      )}
    >
      <div className="cad-template-detail">
        <p className="cad-template-hint">
          Informe o primeiro vértice (coordenadas UTM), o azimute ou rumo e a distância de cada lado — ou os ângulos medidos — e a
          janela calcula o fechamento, ajusta o erro, dá a área e o perímetro e escreve o memorial descritivo. Azimutes são do Norte
          da quadrícula UTM, no sentido horário, e as distâncias são horizontais no plano da projeção.
        </p>

        <div className="cad-modal-grid">
          <label className="cad-modal-field">
            <span>Poligonal</span>
            <select className="cad-cloud-input" aria-label="Poligonal" value={exists ? traverse.id : NEW} onChange={(event) => choose(event.target.value)}>
              <option value={NEW}>Nova poligonal</option>
              {traverses.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <label className="cad-modal-field">
            <span>Nome</span>
            <input className="cad-cloud-input" aria-label="Nome da poligonal" value={traverse.name} onChange={(event) => update({ name: event.target.value })} />
          </label>
        </div>

        <div className="cad-modal-grid">
          <label className="cad-modal-field">
            <span>Tipo</span>
            <select className="cad-cloud-input" aria-label="Tipo de poligonal" value={traverse.kind} onChange={(event) => update({ kind: event.target.value as TraverseKind, adjustment: event.target.value === "open" ? "none" : traverse.adjustment })}>
              {(Object.keys(KIND_LABELS) as TraverseKind[]).map((kind) => <option key={kind} value={kind}>{KIND_LABELS[kind]}</option>)}
            </select>
          </label>
          <label className="cad-modal-field">
            <span>Medidas</span>
            <select className="cad-cloud-input" aria-label="Forma de entrada" value={traverse.entry} onChange={(event) => update({ entry: event.target.value as TraverseEntry })}>
              <option value="direction">Azimute ou rumo e distância de cada lado</option>
              <option value="angle">Ângulo em cada vértice e distâncias</option>
            </select>
          </label>
          {angular && (
            <label className="cad-modal-field">
              <span>Tipo de ângulo</span>
              <select className="cad-cloud-input" aria-label="Tipo de ângulo" value={traverse.angleType} onChange={(event) => update({ angleType: event.target.value as TraverseAngleType })}>
                {(Object.keys(ANGLE_LABELS) as TraverseAngleType[]).map((type) => <option key={type} value={type}>{ANGLE_LABELS[type]}</option>)}
              </select>
            </label>
          )}
          <label className="cad-modal-field">
            <span>Ajuste do erro linear</span>
            <select className="cad-cloud-input" aria-label="Ajuste" value={traverse.adjustment} disabled={traverse.kind === "open"} onChange={(event) => update({ adjustment: event.target.value as TraverseAdjustment })}>
              {(Object.keys(ADJUSTMENT_LABELS) as TraverseAdjustment[]).map((adjustment) => <option key={adjustment} value={adjustment}>{ADJUSTMENT_LABELS[adjustment]}</option>)}
            </select>
          </label>
          {!angular && (
            <label className="cad-modal-field">
              <span>Direções em</span>
              <select className="cad-cloud-input" aria-label="Formato das direções" value={directionFormat} onChange={(event) => setDirectionFormat(event.target.value as DirectionFormat)}>
                <option value="azimuth">Azimute (0° a 360°)</option>
                <option value="bearing">Rumo (N 45° L)</option>
              </select>
            </label>
          )}
        </div>

        <fieldset className="cad-template-options" aria-label="Sistema e ponto de partida">
          <legend>Sistema de coordenadas e ponto de partida</legend>
          <DatumFields
            datum={traverse.system.datum}
            zone={String(traverse.system.zone)}
            hemisphere={traverse.system.hemisphere}
            onChange={(next) => update({ system: { datum: next.datum, zone: Math.round(Number(next.zone)), hemisphere: next.hemisphere } })}
          />
          <div className="cad-modal-grid">
            <NumberField label="Norte do primeiro vértice (m)" value={traverse.start.northing} onChange={(value) => update({ start: { ...traverse.start, northing: value ?? 0 } })} />
            <NumberField label="Leste do primeiro vértice (m)" value={traverse.start.easting} onChange={(value) => update({ start: { ...traverse.start, easting: value ?? 0 } })} />
            {angular && (
              <label className="cad-modal-field">
                <span>Azimute do primeiro lado</span>
                <AngleField label="Azimute do primeiro lado" value={traverse.startAzimuth} format={formatAngle} parse={parseAngle} onChange={(value) => updateOptional("startAzimuth", value)} />
              </label>
            )}
          </div>
          {traverse.kind === "connected" && (
            <div className="cad-modal-grid">
              <NumberField label="Norte do ponto de chegada (m)" value={traverse.end?.northing} onChange={(value) => update({ end: { northing: value ?? 0, easting: traverse.end?.easting ?? 0, ...(traverse.end?.azimuth !== undefined ? { azimuth: traverse.end.azimuth } : {}) } })} />
              <NumberField label="Leste do ponto de chegada (m)" value={traverse.end?.easting} onChange={(value) => update({ end: { northing: traverse.end?.northing ?? 0, easting: value ?? 0, ...(traverse.end?.azimuth !== undefined ? { azimuth: traverse.end.azimuth } : {}) } })} />
              <label className="cad-modal-field">
                <span>Azimute do último lado (opcional)</span>
                <AngleField
                  label="Azimute do último lado"
                  value={traverse.end?.azimuth}
                  format={formatAngle}
                  parse={parseAngle}
                  onChange={(value) => update({ end: { northing: traverse.end?.northing ?? 0, easting: traverse.end?.easting ?? 0, ...(value !== undefined ? { azimuth: value } : {}) } })}
                />
              </label>
            </div>
          )}
          <div className="cad-modal-grid">
            <NumberField label="Tolerância angular (segundos por √n, opcional)" value={traverse.angularToleranceSeconds} optional onChange={(value) => updateOptional("angularToleranceSeconds", value)} />
            <NumberField label="Tolerância linear (1:N, opcional)" value={traverse.linearToleranceRatio} optional onChange={(value) => updateOptional("linearToleranceRatio", value)} />
          </div>
          <p className="cad-template-hint">As tolerâncias não vêm de norma: use as do seu contrato, termo de referência ou norma aplicável. Sem tolerância, o erro aparece mas não é julgado.</p>
        </fieldset>

        <div className="cad-template-check" data-testid="traverse-selection">
          {selection.outline !== null ? "Há uma polilinha ou retângulo selecionado: dá para ler os vértices dele." : "Dica: selecione uma polilinha ou retângulo do desenho para ler a poligonal a partir dele."}{" "}
          <button type="button" className="cad-cloud-btn" disabled={selection.outline === null} onClick={useSelection}>Usar o objeto selecionado</button>
        </div>

        <details className="cad-template-options">
          <summary>Colar ou abrir uma planilha (CSV, TXT ou colada do Excel)</summary>
          <p className="cad-template-hint">Uma linha por vértice: Vértice, {angular ? "Ângulo" : "Azimute ou rumo"}, Distância, Confrontante. Separe por tabulação, ponto e vírgula ou vírgula. A primeira linha pode ser o cabeçalho.</p>
          <textarea className="cad-cloud-input" aria-label="Planilha de vértices" rows={5} value={pasteText} onChange={(event) => setPasteText(event.target.value)} />
          <div className="cad-modal-grid">
            <button type="button" className="cad-cloud-btn" disabled={pasteText.trim() === ""} onClick={() => applyTable(pasteText)}>Aplicar planilha</button>
            <label className="cad-cloud-btn">
              Abrir arquivo…
              <input type="file" accept=".csv,.txt,.tsv" aria-label="Abrir planilha de vértices" hidden onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file !== undefined) void readFile(file); }} />
            </label>
          </div>
          {pasteErrors.slice(0, 6).map((message) => <p key={message} className="cad-template-hint cad-terrain-warning" role="alert">{message}</p>)}
        </details>

        <div className="cad-traverse-table-wrap">
          <table className="cad-alignment-table cad-traverse-table" aria-label="Vértices da poligonal">
            <thead>
              <tr>
                <th>#</th>
                <th>Vértice</th>
                <th>{angular ? "Ângulo medido" : directionFormat === "bearing" ? "Rumo do lado" : "Azimute do lado"}</th>
                <th>Distância (m)</th>
                <th>Confrontante</th>
                <th aria-label="Ações" />
              </tr>
            </thead>
            <tbody>
              {traverse.stations.map((station, index) => {
                const hasLeg = index < legs;
                // Ângulo: na fechada, em todos os vértices; nas demais, só nos intermediários.
                const hasAngle = closed || (index >= 1 && index <= traverse.stations.length - 2);

                return (
                  <tr key={index}>
                    <td>{index + 1}</td>
                    <td>
                      <input className="cad-cloud-input" aria-label={`Nome do vértice ${index + 1}`} value={station.name} onChange={(event) => updateStation(index, { ...station, name: event.target.value })} />
                    </td>
                    <td>
                      {angular ? (
                        <AngleField label={`Ângulo do vértice ${index + 1}`} value={station.angle} format={formatAngle} parse={parseAngle} disabled={!hasAngle} onChange={(value) => updateStation(index, withValues(station, { angle: value }))} />
                      ) : (
                        <AngleField label={`Direção do vértice ${index + 1}`} value={station.azimuth} format={directionShow} parse={directionParse} disabled={!hasLeg} onChange={(value) => updateStation(index, withValues(station, { azimuth: value }))} />
                      )}
                    </td>
                    <td>
                      {hasLeg ? (
                        <NumberField label={`Distância do vértice ${index + 1}`} value={station.distance} optional onChange={(value) => updateStation(index, withValues(station, { distance: value }))} />
                      ) : (
                        <input className="cad-cloud-input" aria-label={`Distância do vértice ${index + 1}`} disabled placeholder="—" value="" readOnly />
                      )}
                    </td>
                    <td>
                      <input className="cad-cloud-input" aria-label={`Confrontante do vértice ${index + 1}`} disabled={!hasLeg} value={hasLeg ? station.neighbor ?? "" : ""} onChange={(event) => updateStation(index, withValues(station, { neighbor: event.target.value }))} />
                    </td>
                    <td className="cad-traverse-actions">
                      <button type="button" className="cad-cloud-btn" title="Inserir um vértice depois deste" aria-label={`Inserir vértice depois de ${index + 1}`} onClick={() => setStations([...traverse.stations.slice(0, index + 1), { name: uniqueName(traverse.stations) }, ...traverse.stations.slice(index + 1)])}>+</button>
                      <button type="button" className="cad-cloud-btn" title="Remover este vértice" aria-label={`Remover vértice ${index + 1}`} disabled={traverse.stations.length <= (closed ? 3 : 2)} onClick={() => setStations(traverse.stations.filter((_, position) => position !== index))}>✕</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <button type="button" className="cad-cloud-btn" onClick={() => setStations([...traverse.stations, { name: uniqueName(traverse.stations) }])}>Adicionar vértice</button>
          {closed && <span className="cad-template-hint"> O último lado volta ao primeiro vértice: informe a direção e a distância dele também.</span>}
        </div>

        <div role="status" data-testid="traverse-result">
          {!hasSolution && blockedMessage !== undefined && <p className="cad-template-hint" role="alert">{blockedMessage}</p>}
          {hasSolution && (
            <table className="cad-alignment-table">
              <tbody>
                {solution.angularError !== null && (
                  <tr>
                    <td>Erro angular</td>
                    <td>{formatSignedAngle(solution.angularError)}</td>
                    <td>Correção por ângulo</td>
                    <td>{solution.angularCorrection === null ? "—" : formatSignedAngle(solution.angularCorrection)}</td>
                  </tr>
                )}
                {solution.angularTolerance !== null && (
                  <tr>
                    <td>Tolerância angular</td>
                    <td>{formatAngle(solution.angularTolerance)}</td>
                    <td>Situação</td>
                    <td>{solution.angularWithinTolerance ? "Dentro da tolerância" : "Acima da tolerância"}</td>
                  </tr>
                )}
                {solution.linearError !== null && (
                  <tr>
                    <td>Erro de fechamento linear</td>
                    <td>{fixed(solution.linearError.total, 4)} m</td>
                    <td>ΔN · ΔE</td>
                    <td>{fixed(solution.linearError.northing, 4)} · {fixed(solution.linearError.easting, 4)} m</td>
                  </tr>
                )}
                {solution.precisionRatio !== null && (
                  <tr>
                    <td>Precisão</td>
                    <td>{Number.isFinite(solution.precisionRatio) ? `1 : ${fixed(solution.precisionRatio, 0)}` : "perfeita"}</td>
                    <td>Situação</td>
                    <td>{solution.linearWithinTolerance === null ? "Sem tolerância informada" : solution.linearWithinTolerance ? "Dentro da tolerância" : "Acima da tolerância"}</td>
                  </tr>
                )}
                <tr>
                  <td>Perímetro</td>
                  <td>{fixed(solution.perimeter ?? solution.measuredPerimeter)} m</td>
                  <td>Distâncias medidas</td>
                  <td>{fixed(solution.measuredPerimeter)} m</td>
                </tr>
                {solution.area !== null && (
                  <tr>
                    <td>Área</td>
                    <td>{fixed(solution.area)} m²</td>
                    <td>Em hectares</td>
                    <td>{fixed(solution.area / 10000, 4)} ha</td>
                  </tr>
                )}
                {solution.orientation !== null && (
                  <tr>
                    <td>Sentido do caminhamento</td>
                    <td>{solution.orientation === "clockwise" ? "Horário" : "Anti-horário"}</td>
                    <td>Vértices</td>
                    <td>{solution.vertices.length}</td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
          {plan.warnings.filter((warning) => hasSolution || warning !== blockedMessage).map((warning) => <p key={warning} className="cad-template-hint cad-terrain-warning" role="alert">{warning}</p>)}
        </div>

        {hasSolution && (
          <div className="cad-traverse-table-wrap">
            <table className="cad-alignment-table" aria-label="Coordenadas ajustadas">
              <thead>
                <tr><th>Vértice</th><th>Norte (m)</th><th>Leste (m)</th><th>Lado</th><th>Azimute</th><th>Rumo</th><th>Distância (m)</th><th>Confrontante</th></tr>
              </thead>
              <tbody>
                {plan.rows.map((row) => (
                  <tr key={row.name}>
                    <td>{row.name}</td>
                    <td>{fixed(row.northing, 3)}</td>
                    <td>{fixed(row.easting, 3)}</td>
                    <td>{row.toName === undefined ? "—" : `${row.name}–${row.toName}`}</td>
                    <td>{row.azimuth === undefined ? "—" : formatAngle(row.azimuth)}</td>
                    <td>{row.azimuth === undefined ? "—" : formatBearing(row.azimuth, 0)}</td>
                    <td>{row.distance === undefined ? "—" : fixed(row.distance)}</td>
                    <td>{row.neighbor ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <fieldset className="cad-template-options" aria-label="Memorial descritivo">
          <legend>Memorial descritivo</legend>
          <div className="cad-modal-grid">
            <label className="cad-modal-field"><span>Imóvel</span><input className="cad-cloud-input" aria-label="Imóvel" value={memorial.property} placeholder="Lote 12 da Quadra B" onChange={(event) => updateMemorial({ property: event.target.value })} /></label>
            <label className="cad-modal-field"><span>Proprietário</span><input className="cad-cloud-input" aria-label="Proprietário" value={memorial.owner} onChange={(event) => updateMemorial({ owner: event.target.value })} /></label>
            <label className="cad-modal-field"><span>Localização</span><input className="cad-cloud-input" aria-label="Localização" value={memorial.location} placeholder="Rua, bairro, município e UF" onChange={(event) => updateMemorial({ location: event.target.value })} /></label>
            <label className="cad-modal-field"><span>Matrícula</span><input className="cad-cloud-input" aria-label="Matrícula" value={memorial.registry} onChange={(event) => updateMemorial({ registry: event.target.value })} /></label>
          </div>
          <div className="cad-modal-grid">
            <label className="cad-modal-field"><span>Responsável técnico</span><input className="cad-cloud-input" aria-label="Responsável técnico" value={memorial.author} onChange={(event) => updateMemorial({ author: event.target.value })} /></label>
            <label className="cad-modal-field"><span>Conselho e número</span><input className="cad-cloud-input" aria-label="Conselho e número" value={memorial.council} placeholder="CREA-SP 123456" onChange={(event) => updateMemorial({ council: event.target.value })} /></label>
            <label className="cad-modal-field"><span>ART, RRT ou TRT</span><input className="cad-cloud-input" aria-label="ART ou RRT" value={memorial.art} onChange={(event) => updateMemorial({ art: event.target.value })} /></label>
          </div>
          <div className="cad-modal-grid">
            <label className="cad-modal-field"><span>Local da assinatura</span><input className="cad-cloud-input" aria-label="Local da assinatura" value={memorial.place} onChange={(event) => updateMemorial({ place: event.target.value })} /></label>
            <label className="cad-modal-field"><span>Data</span><input className="cad-cloud-input" type="date" aria-label="Data do memorial" value={/^\d{4}-\d{2}-\d{2}$/.test(memorial.date) ? memorial.date : ""} onChange={(event) => updateMemorial({ date: event.target.value })} /></label>
            <label className="cad-modal-field">
              <span>Direções no texto</span>
              <select className="cad-cloud-input" aria-label="Direções no memorial" value={memorial.directions} onChange={(event) => updateMemorial({ directions: event.target.value as TraverseMemorialSettings["directions"] })}>
                <option value="azimuth">Azimute</option>
                <option value="bearing">Rumo</option>
              </select>
            </label>
            <label className="cad-modal-field">
              <span>Área em</span>
              <select className="cad-cloud-input" aria-label="Unidade da área" value={memorial.areaUnit} onChange={(event) => updateMemorial({ areaUnit: event.target.value as TraverseMemorialSettings["areaUnit"] })}>
                <option value="m2">Metros quadrados</option>
                <option value="ha">Hectares</option>
                <option value="both">Metros quadrados e hectares</option>
              </select>
            </label>
            <label className="cad-modal-field">
              <span>Casas decimais</span>
              <select className="cad-cloud-input" aria-label="Casas decimais" value={memorial.decimals} onChange={(event) => updateMemorial({ decimals: Number(event.target.value) })}>
                {[0, 1, 2, 3, 4].map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </label>
            <label className="cad-modal-field">
              <span>Casas dos segundos</span>
              <select className="cad-cloud-input" aria-label="Casas dos segundos" value={memorial.secondDecimals} onChange={(event) => updateMemorial({ secondDecimals: Number(event.target.value) })}>
                {[0, 1, 2, 3].map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </label>
          </div>
          <label className="cad-modal-field">
            <span>Observações (entram antes da assinatura)</span>
            <textarea className="cad-cloud-input" aria-label="Observações do memorial" rows={2} value={memorial.notes} onChange={(event) => updateMemorial({ notes: event.target.value })} />
          </label>
          <label className="cad-modal-field">
            <span>Texto do memorial</span>
            <textarea className="cad-cloud-input cad-traverse-memorial" aria-label="Texto do memorial" rows={12} value={memorialText} placeholder="Complete as medidas para gerar o memorial." onChange={(event) => setMemorialEdit(event.target.value)} />
          </label>
          <p className="cad-template-hint">O texto é gerado a partir dos campos acima. Alterações feitas direto na caixa valem só para copiar e baixar. O modelo de redação varia entre prefeituras e cartórios: confira o texto antes de assinar.</p>
          <div className="cad-modal-grid">
            <button type="button" className="cad-cloud-btn" disabled={memorialText.trim() === ""} onClick={() => void copyMemorial()}>Copiar memorial</button>
            <button type="button" className="cad-cloud-btn" disabled={memorialText.trim() === ""} onClick={downloadMemorial}>Baixar memorial (TXT)</button>
            <button type="button" className="cad-cloud-btn" disabled={!hasSolution} onClick={downloadCsv}>Baixar planilha (CSV)</button>
          </div>
        </fieldset>

        <fieldset className="cad-template-options" aria-label="Desenho">
          <legend>Desenho do resultado</legend>
          <div className="cad-modal-grid">
            <label className="cad-modal-field">
              <span>Escala do texto</span>
              <ScaleSelect label="Escala do texto" value={plotScale} onChange={(value) => { setPlotScale(value); touch(); }} />
            </label>
          </div>
          <label className="cad-template-check"><input type="checkbox" aria-label="Linha da poligonal" checked={traverse.drawing.polyline} onChange={(event) => updateDrawing({ polyline: event.target.checked })} /> Linha da poligonal</label>
          <label className="cad-template-check"><input type="checkbox" aria-label="Marcadores e nomes dos vértices" checked={traverse.drawing.vertices} onChange={(event) => updateDrawing({ vertices: event.target.checked })} /> Marcadores e nomes dos vértices</label>
          <label className="cad-template-check"><input type="checkbox" aria-label="Rótulos dos lados" checked={traverse.drawing.labels} onChange={(event) => updateDrawing({ labels: event.target.checked })} /> Rótulos dos lados (direção e distância)</label>
          <label className="cad-template-check"><input type="checkbox" aria-label="Quadro de coordenadas" checked={traverse.drawing.table} onChange={(event) => updateDrawing({ table: event.target.checked })} /> Quadro de coordenadas</label>
          {!georeferenced && (
            <label className="cad-template-check">
              <input type="checkbox" aria-label="Criar a georreferência" checked={createGeoReference} onChange={(event) => { setCreateGeoReference(event.target.checked); touch(); }} /> Criar a georreferência do desenho com o primeiro vértice na origem (0,0)
            </label>
          )}
          {georeferenced && document.georeference !== undefined && (
            <p className="cad-template-hint">
              O desenho já tem georreferência ({datumDisplayName(document.georeference.datum)}, fuso {document.georeference.zone}{document.georeference.hemisphere}): a poligonal é posicionada pelas coordenadas UTM e convertida se o sistema dela for outro.
            </p>
          )}
          {!traverse.drawing.polyline && !traverse.drawing.vertices && !traverse.drawing.labels && !traverse.drawing.table && (
            <p className="cad-template-hint cad-terrain-warning" role="alert">Nada marcado: o desenho não terá nenhum objeto.</p>
          )}
        </fieldset>

        {error !== null && <div className="cad-cloud-error" role="alert">{error}</div>}
        {saved !== null && <div className="cad-template-hint" role="status" data-testid="traverse-saved">{saved}</div>}
        {exists && (
          <div>
            <button type="button" className="cad-cloud-btn" onClick={remove}>Remover a poligonal do desenho</button>
          </div>
        )}
      </div>
    </Modal>
  );
}
