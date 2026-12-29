import {
  DEFAULT_SURVEY_LAYER_NAME,
  GenerateContoursCommand,
  ImportSurveyPointsCommand,
  SetGeoreferenceCommand,
  collectTerrainSource,
  georeferenceFromLatLon,
  isValidGeoReference,
  modelToUtm,
  previewSurveyConversion,
  resolveSurveyLayer,
  sameGeoReferenceSystem,
  surveyPointsInSystem,
  systemOfGeoReference,
  suggestContourInterval,
  terrainLayers,
  type ContourPlan,
  type GeoReference,
  type GeoReferenceSystem,
  type PointEntity,
  type SurveyImportPlan
} from "@cad-web/cad-core";
import { GEODETIC_DATUMS, convertUnit, type GeodeticDatum, type Point2D } from "@cad-web/cad-geometry";
import { SURVEY_FORMAT_PRESETS, type SurveyColumn, type SurveyDelimiter, type SurveyParseResult } from "@cad-web/cad-io";
import { useEffect, useMemo, useState } from "react";
import { useDatumGrids } from "../../services/datumGrids";
import { downloadSurveyPointsCsv, readSurveyTextFile } from "../../services/surveyFiles";
import type { CadStore } from "../../state/useCadStore";
import { Modal } from "./CadBlockPanel";
import { CadComputeProgress } from "./CadComputeProgress";
import { CadAlignmentDialog } from "./CadAlignmentDialog";
import { CadCoordinateTableDialog } from "./CadCoordinateTableDialog";
import { DatumFields, DatumTransformNote, systemLabel } from "./CadDatumControls";
import { CadGeoreferenceConvertDialog } from "./CadGeoreferenceConvertDialog";
import { CadPlatformDialog } from "./CadPlatformDialog";
import { CadSurfaceVolumeDialog } from "./CadSurfaceVolumeDialog";
import { CadTraverseDialog } from "./CadTraverseDialog";
import { BreaklineLayerPicker, TerrainLayerPicker } from "./CadTerrainLayerPicker";
import { ScaleSelect } from "./CadTemplateDialog";
import { useComputeJob } from "./useComputeJob";

/**
 * Janelas da topografia: georreferência (datum, fuso e origem UTM), importar pontos (CSV/TXT com colunas
 * escolhidas e prévia) e superfície com curvas de nível. A janela só reúne as escolhas; a conversão de
 * coordenadas, a TIN, as curvas e o desfazer são do kernel (cad-core / cad-geometry).
 */

// Número digitado com vírgula ou ponto; null quando vazio ou inválido.
function parseNumber(text: string): number | null {
  const trimmed = text.trim().replace(",", ".");

  if (trimmed === "") {
    return null;
  }

  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

const DEFAULT_REFERENCE: GeoReference = { datum: "SIRGAS2000", zone: 23, hemisphere: "S", originEasting: 0, originNorthing: 0 };

/** Georreferência: o que o ponto (0,0) do desenho representa no UTM. As entidades não se movem. */
export function CadGeoreferenceDialog({ cad, onClose }: { cad: CadStore; onClose(): void }) {
  const current = cad.modelDocument.georeference;
  const initial = current ?? DEFAULT_REFERENCE;
  const [datum, setDatum] = useState<GeodeticDatum>(initial.datum);
  const [zone, setZone] = useState(String(initial.zone));
  const [hemisphere, setHemisphere] = useState<"N" | "S">(initial.hemisphere);
  const [easting, setEasting] = useState(String(initial.originEasting));
  const [northing, setNorthing] = useState(String(initial.originNorthing));
  // Giro (graus, anti-horário) e escala da quadrícula: vêm de uma conversão de fuso e são preservados ao editar.
  const [rotation, setRotation] = useState(initial.rotation === undefined ? "0" : String((initial.rotation * 180) / Math.PI));
  const [scale, setScale] = useState(initial.scale === undefined ? "1" : String(initial.scale));
  const [latitude, setLatitude] = useState("");
  const [longitude, setLongitude] = useState("");
  const [error, setError] = useState<string | null>(null);

  const reference = (): GeoReference | null => {
    const originEasting = parseNumber(easting);
    const originNorthing = parseNumber(northing);
    const zoneNumber = Math.round(Number(zone));

    if (originEasting === null || originNorthing === null) {
      return null;
    }

    const turnDegrees = parseNumber(rotation);
    const factor = parseNumber(scale);

    if (turnDegrees === null || factor === null) {
      return null;
    }

    const turn = (turnDegrees * Math.PI) / 180;
    const candidate: GeoReference = {
      datum,
      zone: zoneNumber,
      hemisphere,
      originEasting,
      originNorthing,
      ...(Math.abs(turn) > 1e-12 ? { rotation: turn } : {}),
      ...(Math.abs(factor - 1) > 1e-12 ? { scale: factor } : {})
    };

    return isValidGeoReference(candidate) ? candidate : null;
  };

  const fromLatLon = () => {
    const lat = parseNumber(latitude);
    const lon = parseNumber(longitude);

    if (lat === null || lon === null || Math.abs(lat) > 84 || Math.abs(lon) > 180) {
      setError("Latitude (−84 a 84) e longitude (−180 a 180) em graus decimais.");
      return;
    }

    const next = georeferenceFromLatLon({ latitude: lat, longitude: lon }, datum);

    setZone(String(next.zone));
    setHemisphere(next.hemisphere);
    setEasting(next.originEasting.toFixed(3));
    setNorthing(next.originNorthing.toFixed(3));
    setError(null);
  };

  const submit = () => {
    const next = reference();

    if (next === null) {
      setError("Informe fuso de 1 a 60, a origem E e N em metros, o giro entre −360° e 360° e a escala entre 0,5 e 2.");
      return;
    }

    cad.executeCommand(new SetGeoreferenceCommand(next));
    onClose();
  };

  return (
    <Modal
      title="Georreferência (UTM)"
      className="cad-template-modal"
      onCancel={onClose}
      onSubmit={submit}
      actions={(
        <>
          {current !== undefined && (
            <button type="button" className="cad-cloud-btn danger" onClick={() => { cad.executeCommand(new SetGeoreferenceCommand(null)); onClose(); }}>Remover</button>
          )}
          <button type="button" className="cad-cloud-btn" onClick={onClose}>Cancelar</button>
          <button type="submit" className="cad-cloud-btn primary">Aplicar</button>
        </>
      )}
    >
      <div className="cad-template-detail">
        <DatumFields datum={datum} zone={zone} hemisphere={hemisphere} onChange={(next) => { setDatum(next.datum); setZone(next.zone); setHemisphere(next.hemisphere); }} />
        <div className="cad-modal-grid">
          <label className="cad-modal-field">
            <span>Origem E (m) do ponto 0,0</span>
            <input className="cad-cloud-input" aria-label="Origem E" data-autofocus inputMode="decimal" value={easting} onChange={(event) => setEasting(event.target.value)} />
          </label>
          <label className="cad-modal-field">
            <span>Origem N (m) do ponto 0,0</span>
            <input className="cad-cloud-input" aria-label="Origem N" inputMode="decimal" value={northing} onChange={(event) => setNorthing(event.target.value)} />
          </label>
        </div>

        <fieldset className="cad-template-options">
          <legend>Obter pela latitude e longitude</legend>
          <div className="cad-modal-grid">
            <label className="cad-modal-field">
              <span>Latitude (graus)</span>
              <input className="cad-cloud-input" aria-label="Latitude" inputMode="decimal" placeholder="-23,5505" value={latitude} onChange={(event) => setLatitude(event.target.value)} />
            </label>
            <label className="cad-modal-field">
              <span>Longitude (graus)</span>
              <input className="cad-cloud-input" aria-label="Longitude" inputMode="decimal" placeholder="-46,6333" value={longitude} onChange={(event) => setLongitude(event.target.value)} />
            </label>
            <button type="button" className="cad-cloud-btn" onClick={fromLatLon}>Calcular E e N</button>
          </div>
        </fieldset>

        <details>
          <summary>Giro e escala da quadrícula (avançado)</summary>
          <div className="cad-modal-grid">
            <label className="cad-modal-field">
              <span>Giro (graus, anti-horário)</span>
              <input className="cad-cloud-input" aria-label="Giro da quadrícula" inputMode="decimal" value={rotation} onChange={(event) => setRotation(event.target.value)} />
            </label>
            <label className="cad-modal-field">
              <span>Escala (distância na quadrícula ÷ no desenho)</span>
              <input className="cad-cloud-input" aria-label="Escala da quadrícula" inputMode="decimal" value={scale} onChange={(event) => setScale(event.target.value)} />
            </label>
          </div>
          <div className="cad-template-hint">
            Normalmente 0° e 1: o eixo X do desenho aponta para o Leste da quadrícula. A conversão de fuso preenche estes valores sozinha.
          </div>
        </details>

        <div className="cad-template-hint">
          O ponto (0,0) do desenho passa a ser E/N acima; E cresce para a direita e N para cima, na unidade do desenho ({cad.modelDocument.units}).
          As entidades não são movidas e as cotas (Z) são sempre em metros. Esta janela só redefine o que o ponto (0,0) representa: para
          trocar o datum ou o fuso do desenho (SAD 69 → SIRGAS 2000, fuso 22 → 23…) com os E/N convertidos, use o botão Datum.
        </div>
        {error !== null && <div className="cad-cloud-error" role="alert">{error}</div>}
      </div>
    </Modal>
  );
}

const DELIMITER_LABELS: ReadonlyArray<Readonly<{ value: SurveyDelimiter | "auto"; label: string }>> = [
  { value: "auto", label: "Detectar" },
  { value: ";", label: "Ponto e vírgula ( ; )" },
  { value: ",", label: "Vírgula ( , )" },
  { value: "\t", label: "Tabulação" },
  { value: " ", label: "Espaço" }
];

const COLUMN_LABELS: Readonly<Record<SurveyColumn, string>> = { name: "Ponto", northing: "N", easting: "E", elevation: "Z (cota)", code: "Descrição", skip: "—" };

/** Importar pontos topográficos de CSV/TXT: formato, delimitador, prévia, georreferência e rótulo. */
export function CadSurveyImportDialog({ cad, onClose, onImported }: { cad: CadStore; onClose(): void; onImported(): void }) {
  const document = cad.modelDocument;
  const [fileName, setFileName] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [preset, setPreset] = useState("auto");
  const [delimiter, setDelimiter] = useState<SurveyDelimiter | "auto">("auto");
  const [decimal, setDecimal] = useState<"." | "," | "auto">("auto");
  const [label, setLabel] = useState<NonNullable<PointEntity["label"]>>("elevation");
  const [marker, setMarker] = useState<NonNullable<PointEntity["marker"]>>("cross");
  const [labelHeight, setLabelHeight] = useState("1,5");
  const [datum, setDatum] = useState<GeodeticDatum>("SIRGAS2000");
  const [zone, setZone] = useState("23");
  const [hemisphere, setHemisphere] = useState<"N" | "S">("S");
  // Sistema em que o arquivo foi gravado, quando o desenho já tem georreferência (igual ao do desenho = sem conversão).
  const existing = document.georeference;
  const drawingSystem = existing === undefined ? null : systemOfGeoReference(existing);
  const [sourceDatum, setSourceDatum] = useState<GeodeticDatum>(drawingSystem?.datum ?? "SIRGAS2000");
  const [sourceZone, setSourceZone] = useState(String(drawingSystem?.zone ?? 23));
  const [sourceHemisphere, setSourceHemisphere] = useState<"N" | "S">(drawingSystem?.hemisphere ?? "S");
  const { grids } = useDatumGrids();
  // Pontos fora da grade NTv2 usariam as translações: a pessoa confirma antes (o plano guardado espera a confirmação).
  const [pendingPlan, setPendingPlan] = useState<SurveyImportPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Camada de destino: vazio = PONTOS_TOPO; com pontos no desenho, o nome do arquivo sugere uma camada nova.
  const [layerName, setLayerName] = useState("");
  const [layerTouched, setLayerTouched] = useState(false);
  const pointLayers = useMemo(() => terrainLayers(document).filter((layer) => layer.points > 0), [document]);
  const target = useMemo(() => resolveSurveyLayer(document, layerName), [document, layerName]);
  const targetLayer = document.layers.find((layer) => layer.id === target.id);
  const targetPoints = pointLayers.find((layer) => layer.id === target.id)?.points ?? 0;

  // A leitura do arquivo (dezenas de milhares de linhas) e a conversão dos pontos rodam no Worker; a prévia
  // aparece quando a leitura termina e mantém a anterior enquanto a nova é lida.
  const parseJob = useComputeJob();
  const importJob = useComputeJob();
  const [parsed, setParsed] = useState<SurveyParseResult | null>(null);

  useEffect(() => {
    if (text.trim() === "") {
      setParsed(null);
      return undefined;
    }

    const columns = SURVEY_FORMAT_PRESETS.find((candidate) => candidate.id === preset)?.columns;
    // Espera a digitação assentar antes de reler o texto todo.
    const timer = window.setTimeout(() => {
      void parseJob.run({ kind: "surveyParse", text, options: { delimiter, decimal, ...(columns !== undefined ? { columns } : {}) } })
        .then((result) => { if (result !== null) setParsed(result); })
        .catch((parseError: unknown) => setError(parseError instanceof Error ? parseError.message : "Não foi possível ler os pontos."));
    }, 150);

    return () => window.clearTimeout(timer);
    // `parseJob.run` é estável; só o texto e as opções de leitura disparam uma nova leitura.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decimal, delimiter, preset, text]);

  const bounds = useMemo(() => {
    if (parsed === null || parsed.points.length === 0) {
      return null;
    }

    return parsed.points.reduce(
      (box, point) => ({
        minE: Math.min(box.minE, point.easting), maxE: Math.max(box.maxE, point.easting),
        minN: Math.min(box.minN, point.northing), maxN: Math.max(box.maxN, point.northing),
        minZ: Math.min(box.minZ, point.elevation), maxZ: Math.max(box.maxZ, point.elevation)
      }),
      { minE: Infinity, maxE: -Infinity, minN: Infinity, maxN: -Infinity, minZ: Infinity, maxZ: -Infinity }
    );
  }, [parsed]);

  const chooseFile = async (file: File | undefined) => {
    if (file === undefined) {
      return;
    }

    try {
      setText(await readSurveyTextFile(file));
      setFileName(file.name);
      setError(null);

      // O desenho já tem um levantamento: o novo vai para uma camada com o nome do arquivo, salvo se a pessoa já escolheu.
      if (!layerTouched && pointLayers.length > 0) {
        setLayerName(file.name.replace(/\.[^.]*$/, "").replace(/[_]+/g, " ").trim().slice(0, 64));
      }
    } catch (readError) {
      setError(readError instanceof Error ? readError.message : "Não foi possível ler o arquivo.");
    }
  };

  const sourceSystem = useMemo<GeoReferenceSystem | null>(() => {
    const candidate: GeoReference = { datum: sourceDatum, zone: Math.round(Number(sourceZone)), hemisphere: sourceHemisphere, originEasting: 0, originNorthing: 0 };

    return isValidGeoReference(candidate) ? { datum: candidate.datum, zone: candidate.zone, hemisphere: candidate.hemisphere } : null;
  }, [sourceDatum, sourceHemisphere, sourceZone]);
  // Qualquer mudança nas escolhas invalida o plano que esperava confirmação.
  useEffect(() => {
    setPendingPlan(null);
  }, [text, sourceDatum, sourceZone, sourceHemisphere, layerName, label, marker, labelHeight, preset, delimiter, decimal]);

  const converting = drawingSystem !== null && sourceSystem !== null && !sameGeoReferenceSystem(sourceSystem, drawingSystem);
  // Prévia (kernel): só uma amostra dos pontos, para dizer o deslocamento e se algum cai fora da grade.
  const preview = useMemo(
    () => (converting && parsed !== null && parsed.points.length > 0 ? previewSurveyConversion(parsed.points, sourceSystem, drawingSystem, grids) : null),
    [converting, drawingSystem, grids, parsed, sourceSystem]
  );

  const finish = (plan: SurveyImportPlan): void => {
    cad.executeCommand(new ImportSurveyPointsCommand(plan));
    // O enquadramento espera o documento novo chegar (o editor reage à mudança do desenho).
    onImported();
    onClose();
  };

  const submit = async (): Promise<void> => {
    if (pendingPlan !== null) {
      finish(pendingPlan);
      return;
    }

    if (parsed === null || parsed.points.length === 0) {
      setError("Escolha um arquivo (ou cole o texto) com pelo menos um ponto válido.");
      return;
    }

    if (drawingSystem !== null && sourceSystem === null) {
      setError("Fuso UTM do arquivo de 1 a 60.");
      return;
    }

    const zoneNumber = Math.round(Number(zone));
    const height = parseNumber(labelHeight);
    const fallback: GeoReference = { datum, zone: zoneNumber, hemisphere, originEasting: 0, originNorthing: 0 };

    if (document.georeference === undefined && !isValidGeoReference(fallback)) {
      setError("Fuso UTM de 1 a 60.");
      return;
    }

    if (targetLayer?.locked === true) {
      setError(`A camada ${target.name} está travada: destrave-a ou escolha outro nome.`);
      return;
    }

    setError(null);

    try {
      const plan = await importJob.run({
        kind: "surveyImport",
        document,
        points: parsed.points,
        options: {
          idPrefix: `pt_${crypto.randomUUID().slice(0, 8)}_`,
          layerName,
          georeference: fallback,
          ...(converting ? { source: sourceSystem, grids } : {}),
          label,
          marker,
          ...(height !== null && height > 0 ? { labelHeight: convertUnit(height, "m", document.units) } : {})
        }
      });

      // Cancelado: a janela continua aberta para a pessoa ajustar e tentar de novo.
      if (plan === null) {
        return;
      }

      if (plan.conversion !== undefined && plan.conversion.gridMisses > 0) {
        setPendingPlan(plan);
        setError(`${plan.conversion.gridMisses} de ${plan.conversion.points} pontos estão fora da grade NTv2 e foram convertidos pelas três translações (precisão de cerca de 5 m). Clique em Importar de novo para aceitar.`);
        return;
      }

      finish(plan);
    } catch (importError) {
      setError(importError instanceof Error ? importError.message : "Não foi possível importar os pontos.");
    }
  };

  const georeferenced = document.georeference !== undefined;

  return (
    <Modal
      title="Importar pontos topográficos"
      className="cad-template-modal"
      onCancel={onClose}
      onSubmit={() => void submit()}
      actions={(
        <>
          <button type="button" className="cad-cloud-btn" onClick={onClose}>Cancelar</button>
          <button type="submit" className="cad-cloud-btn primary" disabled={parsed === null || parsed.points.length === 0 || targetLayer?.locked === true || importJob.busy || parseJob.busy}>
            {importJob.busy ? "Importando…" : pendingPlan !== null ? "Importar mesmo assim" : parsed === null ? "Importar" : `Importar ${parsed.points.length} pontos`}
          </button>
        </>
      )}
    >
      <div className="cad-template-detail">
        <label className="cad-modal-field">
          <span>Arquivo de pontos (.csv, .txt, .xyz, .pts)</span>
          <input className="cad-cloud-input" type="file" aria-label="Arquivo de pontos" data-autofocus accept=".csv,.txt,.xyz,.pts,.dat,.prn,.asc,text/*" onChange={(event) => void chooseFile(event.target.files?.[0])} />
        </label>
        <label className="cad-modal-field">
          <span>…ou cole as linhas aqui{fileName !== null ? ` (lido: ${fileName})` : ""}</span>
          <textarea className="cad-cloud-input" aria-label="Texto dos pontos" rows={3} value={text} placeholder="P1;7394000,5;333000,25;10,5;ARVORE" onChange={(event) => { setText(event.target.value); setFileName(null); }} />
        </label>

        <label className="cad-modal-field">
          <span>Camada de destino (um levantamento por camada)</span>
          <input
            className="cad-cloud-input"
            aria-label="Camada de destino"
            list="cad-survey-layers"
            maxLength={64}
            placeholder={DEFAULT_SURVEY_LAYER_NAME}
            value={layerName}
            onChange={(event) => { setLayerName(event.target.value); setLayerTouched(true); }}
          />
          <datalist id="cad-survey-layers">
            {pointLayers.map((layer) => <option key={layer.id} value={layer.name} />)}
          </datalist>
        </label>
        <div className="cad-template-hint" role="status" data-testid="survey-layer-hint">
          {target.existing
            ? targetPoints > 0
              ? `A camada ${target.name} já tem ${targetPoints} ponto(s): os novos serão somados a eles. Para um levantamento separado, escolha outro nome.`
              : `Os pontos entram na camada ${target.name}.`
            : `Camada nova ${target.name}: o levantamento fica separado dos demais.`}
          {targetLayer?.visible === false ? " A camada está oculta: os pontos não aparecerão na tela." : ""}
          {targetLayer?.locked === true ? " A camada está travada." : ""}
        </div>

        <div className="cad-modal-grid">
          <label className="cad-modal-field">
            <span>Colunas</span>
            <select className="cad-cloud-input" aria-label="Formato das colunas" value={preset} onChange={(event) => setPreset(event.target.value)}>
              <option value="auto">Detectar (cabeçalho e valores)</option>
              {SURVEY_FORMAT_PRESETS.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.label}</option>)}
            </select>
          </label>
          <label className="cad-modal-field">
            <span>Delimitador</span>
            <select className="cad-cloud-input" aria-label="Delimitador" value={delimiter} onChange={(event) => setDelimiter(event.target.value as SurveyDelimiter | "auto")}>
              {DELIMITER_LABELS.map((candidate) => <option key={candidate.label} value={candidate.value}>{candidate.label}</option>)}
            </select>
          </label>
          <label className="cad-modal-field">
            <span>Decimal</span>
            <select className="cad-cloud-input" aria-label="Separador decimal" value={decimal} onChange={(event) => setDecimal(event.target.value as "." | "," | "auto")}>
              <option value="auto">Detectar</option>
              <option value=",">Vírgula (10,5)</option>
              <option value=".">Ponto (10.5)</option>
            </select>
          </label>
        </div>

        {parsed !== null && (
          <div className="cad-template-hint" role="status">
            <strong>{parsed.points.length} pontos válidos</strong>
            {parsed.skippedCount > 0 ? `, ${parsed.skippedCount} linhas ignoradas` : ""} · colunas: {parsed.columns.map((column) => COLUMN_LABELS[column]).join(" | ")}
            {bounds !== null && (
              <>
                <br />E {bounds.minE.toFixed(2)} a {bounds.maxE.toFixed(2)} · N {bounds.minN.toFixed(2)} a {bounds.maxN.toFixed(2)} · Z {bounds.minZ.toFixed(2)} a {bounds.maxZ.toFixed(2)} m
              </>
            )}
            {parsed.previewRows.length > 0 && (
              <pre className="cad-survey-preview" aria-label="Prévia das primeiras linhas">{parsed.previewRows.slice(0, 6).map((row) => row.join("  |  ")).join("\n")}</pre>
            )}
            {parsed.skipped.length > 0 && (
              <details>
                <summary>Linhas ignoradas</summary>
                <pre className="cad-survey-preview">{parsed.skipped.slice(0, 12).map((line) => `linha ${line.line}: ${line.reason}`).join("\n")}</pre>
              </details>
            )}
          </div>
        )}

        {georeferenced && drawingSystem !== null ? (
          <fieldset className="cad-template-options" data-testid="survey-source-system">
            <legend>Sistema das coordenadas do arquivo (o desenho está em {systemLabel(drawingSystem)})</legend>
            <DatumFields datum={sourceDatum} zone={sourceZone} hemisphere={sourceHemisphere} onChange={(next) => { setSourceDatum(next.datum); setSourceZone(next.zone); setSourceHemisphere(next.hemisphere); }} />
            {converting && sourceSystem !== null ? (
              <DatumTransformNote from={sourceSystem} to={drawingSystem} preview={preview} />
            ) : (
              <span className="cad-template-hint">Igual ao do desenho: os pontos entram nas posições E/N reais, sem conversão. Se o arquivo vem de outro datum ou fuso, escolha-o acima e os pontos serão convertidos.</span>
            )}
          </fieldset>
        ) : (
          <fieldset className="cad-template-options">
            <legend>Datum e fuso dos dados (o desenho ainda não tem georreferência)</legend>
            <DatumFields datum={datum} zone={zone} hemisphere={hemisphere} onChange={(next) => { setDatum(next.datum); setZone(next.zone); setHemisphere(next.hemisphere); }} />
            <span className="cad-template-hint">A origem do desenho será o canto sudoeste dos dados, arredondado a 100 m.</span>
          </fieldset>
        )}

        <fieldset className="cad-template-options">
          <legend>Aparência dos pontos</legend>
          <div className="cad-modal-grid">
            <label className="cad-modal-field">
              <span>Marcador</span>
              <select className="cad-cloud-input" aria-label="Marcador" value={marker} onChange={(event) => setMarker(event.target.value as NonNullable<PointEntity["marker"]>)}>
                <option value="cross">Cruz (X)</option>
                <option value="plus">Mais (+)</option>
                <option value="dot">Ponto cheio</option>
                <option value="circle">Círculo</option>
              </select>
            </label>
            <label className="cad-modal-field">
              <span>Rótulo</span>
              <select className="cad-cloud-input" aria-label="Rótulo" value={label} onChange={(event) => setLabel(event.target.value as NonNullable<PointEntity["label"]>)}>
                <option value="none">Sem rótulo</option>
                <option value="name">Nome</option>
                <option value="elevation">Cota</option>
                <option value="both">Nome e cota</option>
              </select>
            </label>
            <label className="cad-modal-field">
              <span>Altura do texto (m no terreno)</span>
              <input className="cad-cloud-input" aria-label="Altura do rótulo" inputMode="decimal" value={labelHeight} onChange={(event) => setLabelHeight(event.target.value)} />
            </label>
          </div>
        </fieldset>
        {(parseJob.busy || importJob.busy) && (
          <CadComputeProgress progress={importJob.busy ? importJob.progress : parseJob.progress} label={importJob.busy ? "Convertendo os pontos…" : "Lendo os pontos…"} onCancel={importJob.busy ? importJob.cancel : parseJob.cancel} />
        )}
        {error !== null && <div className="cad-cloud-error" role="alert">{error}</div>}
      </div>
    </Modal>
  );
}

// Fechamento da polilinha selecionada que serve de limite da superfície (null sem seleção utilizável).
function selectedBoundary(cad: CadStore): ReadonlyArray<Point2D> | null {
  for (const entity of cad.modelDocument.entities) {
    if (!cad.selectedEntityIds.includes(entity.id)) {
      continue;
    }

    if (entity.type === "polyline" && entity.closed === true && entity.points.length >= 3) {
      return entity.points;
    }

    if (entity.type === "rectangle" && (entity.rotation ?? 0) === 0) {
      return [
        { x: entity.x, y: entity.y },
        { x: entity.x + entity.width, y: entity.y },
        { x: entity.x + entity.width, y: entity.y + entity.height },
        { x: entity.x, y: entity.y + entity.height }
      ];
    }
  }

  return null;
}

/** Superfície (TIN) e curvas de nível a partir dos pontos com cota. */
export function CadSurfaceDialog({ cad, onClose }: { cad: CadStore; onClose(): void }) {
  const document = cad.modelDocument;
  const selectedPoints = useMemo(
    () => collectTerrainSource(document, cad.selectedEntityIds).vertices.length,
    [cad.selectedEntityIds, document]
  );
  const [layerIds, setLayerIds] = useState<string[] | undefined>(undefined);
  const [breaklineLayerIds, setBreaklineLayerIds] = useState<string[] | undefined>(undefined);
  // Nome do conjunto de camadas de saída; null = o automático (o nome da camada, quando só há uma escolhida).
  const [outputNameText, setOutputNameText] = useState<string | null>(null);
  const terrainLayers = useMemo(
    () => ({ ...(layerIds !== undefined ? { layerIds } : {}), ...(breaklineLayerIds !== undefined ? { breaklineLayerIds } : {}) }),
    [breaklineLayerIds, layerIds]
  );
  const allSource = useMemo(() => collectTerrainSource(document, undefined, terrainLayers), [document, terrainLayers]);
  const autoOutputName = layerIds !== undefined && layerIds.length === 1 ? document.layers.find((layer) => layer.id === layerIds[0])?.name ?? "" : "";
  const outputName = outputNameText ?? autoOutputName;
  const range = useMemo(() => {
    const zs = allSource.vertices.map((vertex) => vertex.z);
    return zs.length === 0 ? null : { min: Math.min(...zs), max: Math.max(...zs) };
  }, [allSource]);
  const boundary = selectedBoundary(cad);

  const [scope, setScope] = useState<"all" | "selected">(selectedPoints >= 3 ? "selected" : "all");
  const [interval, setIntervalText] = useState(() => String(range === null ? 1 : suggestContourInterval(range.min, range.max)).replace(".", ","));
  const [majorEvery, setMajorEvery] = useState("5");
  const [smoothing, setSmoothing] = useState<"polyline" | "spline">("spline");
  const [simplify, setSimplify] = useState("0,05");
  const [maxEdge, setMaxEdge] = useState("");
  const [minAngle, setMinAngle] = useState("");
  const [useBoundary, setUseBoundary] = useState(false);
  const [labelsOn, setLabelsOn] = useState(true);
  const [onlyMajor, setOnlyMajor] = useState(true);
  const [decimals, setDecimals] = useState("0");
  const [plotScale, setPlotScale] = useState(1000);
  const [drawTin, setDrawTin] = useState(false);
  const [replace, setReplace] = useState(true);
  // A TIN e as curvas de dezenas de milhares de pontos rodam no Worker (com andamento e Cancelar).
  const job = useComputeJob();
  const busy = job.busy;
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ContourPlan | null>(null);

  const sourceCount = scope === "selected" ? selectedPoints : allSource.vertices.length;
  const toDrawing = (meters: number): number => convertUnit(meters, "m", document.units);

  const submit = async (): Promise<void> => {
    const step = parseNumber(interval);
    const every = parseNumber(majorEvery);

    if (step === null || step <= 0) {
      setError("Informe a equidistância das curvas em metros (maior que zero).");
      return;
    }

    if (sourceCount < 3) {
      setError("São precisos pelo menos 3 pontos com cota. Importe pontos ou selecione-os.");
      return;
    }

    setError(null);

    const tolerance = parseNumber(simplify);
    const edge = parseNumber(maxEdge);
    const angle = parseNumber(minAngle);
    // Texto de 2,5 mm de papel e um rótulo a cada 100 mm de papel, na escala de plotagem escolhida.
    const textHeight = convertUnit(2.5 * plotScale, "mm", document.units);
    const spacing = convertUnit(100 * plotScale, "mm", document.units);

    try {
      const plan = await job.run({
        kind: "contours",
        document,
        terrain: scope === "selected" ? { entityIds: cad.selectedEntityIds } : { layers: terrainLayers },
        options: {
          interval: step,
          majorEvery: every !== null && every >= 0 ? Math.round(every) : 0,
          smoothing,
          simplifyTolerance: tolerance !== null && tolerance > 0 ? toDrawing(tolerance) : 0,
          ...(edge !== null && edge > 0 ? { maxEdgeLength: toDrawing(edge) } : {}),
          ...(angle !== null && angle > 0 ? { minAngleDegrees: angle } : {}),
          ...(useBoundary && boundary !== null ? { boundary } : {}),
          labels: { enabled: labelsOn, textHeight, spacing, decimals: Math.max(0, Math.min(4, Math.round(Number(decimals) || 0))), onlyMajor },
          drawTin,
          idPrefix: `ct_${crypto.randomUUID().slice(0, 8)}_`,
          ...(outputName.trim() !== "" ? { outputName } : {})
        }
      });

      // Cancelado: a janela continua aberta com as opções como estavam.
      if (plan === null) {
        return;
      }

      if (plan.entities.length === 0) {
        setError(plan.warnings[0] ?? "Nenhuma curva de nível gerada com estas opções.");
      } else {
        cad.executeCommand(new GenerateContoursCommand(plan, replace));
        setResult(plan);
      }
    } catch (planError) {
      setError(planError instanceof Error ? planError.message : "Não foi possível gerar as curvas.");
    }
  };

  if (result !== null) {
    const { stats } = result;

    return (
      <Modal
        title="Curvas de nível geradas"
        className="cad-template-modal"
        onCancel={onClose}
        onSubmit={onClose}
        actions={<button type="submit" className="cad-cloud-btn primary" data-autofocus>Fechar</button>}
      >
        <div className="cad-template-detail" role="status">
          <p>
            <strong>{stats.contours} curvas</strong> ({stats.majorContours} mestras) e {stats.labels} rótulos, sobre {stats.triangles} triângulos de {stats.sourcePoints} pontos
            {stats.duplicatePoints > 0 ? ` (${stats.duplicatePoints} duplicados ignorados)` : ""}.
          </p>
          {stats.minElevation !== null && stats.maxElevation !== null && <p>Cotas de {stats.minElevation.toFixed(2)} a {stats.maxElevation.toFixed(2)} m. Um único desfazer remove tudo.</p>}
          {result.warnings.map((warning) => <p key={warning} className="cad-template-hint">{warning}</p>)}
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      title="Superfície e curvas de nível"
      className="cad-template-modal"
      onCancel={onClose}
      onSubmit={() => void submit()}
      actions={(
        <>
          <button type="button" className="cad-cloud-btn" onClick={onClose}>Cancelar</button>
          <button type="submit" className="cad-cloud-btn primary" disabled={busy || sourceCount < 3}>{busy ? "Gerando…" : "Gerar curvas"}</button>
        </>
      )}
    >
      <div className="cad-template-detail">
        <div className="cad-template-hint">
          {allSource.vertices.length} pontos com cota {layerIds !== undefined ? "nas camadas escolhidas" : "no desenho"}{range !== null ? ` (Z de ${range.min.toFixed(2)} a ${range.max.toFixed(2)} m)` : ""}
          {(allSource.breaklines?.length ?? 0) > 0 ? ` e ${allSource.breaklines!.length} linha(s) de quebra` : ""}.
          {allSource.vertices.length < 3 ? " Importe pontos topográficos (aba Topografia) antes de gerar." : ""}
        </div>
        {scope === "all" && (allSource.notes ?? []).map((note) => <div key={note} className="cad-template-hint cad-terrain-warning" role="alert">{note}</div>)}
        {scope === "all" && (
          <>
            <TerrainLayerPicker document={document} value={layerIds} onChange={setLayerIds} />
            <BreaklineLayerPicker document={document} value={breaklineLayerIds} onChange={setBreaklineLayerIds} />
          </>
        )}

        <div className="cad-modal-grid">
          <label className="cad-modal-field">
            <span>Pontos usados</span>
            <select className="cad-cloud-input" aria-label="Pontos usados" value={scope} onChange={(event) => setScope(event.target.value as "all" | "selected")}>
              <option value="all">{layerIds !== undefined ? "Das camadas escolhidas" : "Todos"} ({allSource.vertices.length})</option>
              <option value="selected" disabled={selectedPoints < 3}>Selecionados ({selectedPoints})</option>
            </select>
          </label>
          <label className="cad-modal-field">
            <span>Equidistância (m)</span>
            <input className="cad-cloud-input" aria-label="Equidistância" data-autofocus inputMode="decimal" value={interval} onChange={(event) => setIntervalText(event.target.value)} />
          </label>
          <label className="cad-modal-field">
            <span>Mestra a cada N curvas (0 = nenhuma)</span>
            <input className="cad-cloud-input" aria-label="Curva mestra a cada" type="number" min={0} value={majorEvery} onChange={(event) => setMajorEvery(event.target.value)} />
          </label>
          <label className="cad-modal-field">
            <span>Traçado das curvas</span>
            <select className="cad-cloud-input" aria-label="Traçado" value={smoothing} onChange={(event) => setSmoothing(event.target.value as "polyline" | "spline")}>
              <option value="spline">Suave (spline)</option>
              <option value="polyline">Segmentos (polilinha)</option>
            </select>
          </label>
          <label className="cad-modal-field">
            <span>Simplificar até (m, 0 = não)</span>
            <input className="cad-cloud-input" aria-label="Simplificação" inputMode="decimal" value={simplify} onChange={(event) => setSimplify(event.target.value)} />
          </label>
        </div>

        <fieldset className="cad-template-options">
          <legend>Limites da malha (evitam triângulos falsos nas bordas)</legend>
          <div className="cad-modal-grid">
            <label className="cad-modal-field">
              <span>Aresta máxima (m, vazio = sem limite)</span>
              <input className="cad-cloud-input" aria-label="Aresta máxima" inputMode="decimal" value={maxEdge} onChange={(event) => setMaxEdge(event.target.value)} />
            </label>
            <label className="cad-modal-field">
              <span>Ângulo mínimo (°, vazio = sem limite)</span>
              <input className="cad-cloud-input" aria-label="Ângulo mínimo" inputMode="decimal" value={minAngle} onChange={(event) => setMinAngle(event.target.value)} />
            </label>
          </div>
          <label className="cad-template-check">
            <input type="checkbox" aria-label="Limitar pelo contorno selecionado" disabled={boundary === null} checked={useBoundary && boundary !== null} onChange={(event) => setUseBoundary(event.target.checked)} />
            Limitar ao contorno da polilinha fechada (ou retângulo) selecionada {boundary === null ? "— selecione uma antes de abrir esta janela" : ""}
          </label>
        </fieldset>

        <fieldset className="cad-template-options">
          <legend>Rótulos das cotas</legend>
          <label className="cad-template-check">
            <input type="checkbox" aria-label="Rotular as curvas" checked={labelsOn} onChange={(event) => setLabelsOn(event.target.checked)} /> Rotular as curvas (o traço abre um vão para o texto)
          </label>
          {labelsOn && (
            <div className="cad-modal-grid">
              <label className="cad-modal-field">
                <span>Escala de plotagem (texto de 2,5 mm)</span>
                <ScaleSelect label="Escala dos rótulos" value={plotScale} onChange={setPlotScale} />
              </label>
              <label className="cad-modal-field">
                <span>Casas decimais</span>
                <input className="cad-cloud-input" aria-label="Casas decimais" type="number" min={0} max={4} value={decimals} onChange={(event) => setDecimals(event.target.value)} />
              </label>
              <label className="cad-template-check">
                <input type="checkbox" aria-label="Só as mestras" checked={onlyMajor} onChange={(event) => setOnlyMajor(event.target.checked)} /> Só as curvas mestras
              </label>
            </div>
          )}
        </fieldset>

        <label className="cad-template-check">
          <input type="checkbox" aria-label="Desenhar a TIN" checked={drawTin} onChange={(event) => setDrawTin(event.target.checked)} /> Desenhar também as arestas da malha de triângulos (camada TIN)
        </label>
        <label className="cad-template-check">
          <input type="checkbox" aria-label="Substituir as curvas anteriores" checked={replace} onChange={(event) => setReplace(event.target.checked)} /> Substituir as curvas geradas antes neste conjunto (camadas CURVAS_*, TIN)
        </label>
        <label className="cad-modal-field">
          <span>Conjunto de camadas de saída (vazio = CURVAS_MESTRAS, CURVAS_INTERMEDIARIAS, CURVAS_COTAS, TIN)</span>
          <input className="cad-cloud-input" aria-label="Conjunto de camadas de saída" maxLength={64} placeholder="ex.: LEV_ANTES" value={outputName} onChange={(event) => setOutputNameText(event.target.value)} />
        </label>
        {busy && <CadComputeProgress progress={job.progress} label="Gerando as curvas…" onCancel={job.cancel} />}
        {error !== null && <div className="cad-cloud-error" role="alert">{error}</div>}
      </div>
    </Modal>
  );
}

/** Camadas do levantamento de onde as cotas de nível e as declividades leem o terreno (vale para as próximas anotações). */
export function CadTerrainLayersDialog({ cad, onClose }: { cad: CadStore; onClose(): void }) {
  const document = cad.modelDocument;
  const chosen = cad.terrainLayerIds.filter((id) => document.layers.some((layer) => layer.id === id));

  return (
    <Modal
      title="Terreno das cotas e declividades"
      className="cad-template-modal"
      onCancel={onClose}
      onSubmit={onClose}
      actions={<button type="submit" className="cad-cloud-btn primary" data-autofocus>Fechar</button>}
    >
      <div className="cad-template-detail">
        <p className="cad-template-hint">
          A cota de nível e a declividade lidas do terreno usam só os pontos e as curvas das camadas marcadas, e guardam essa escolha: ao atualizar as cotas ou mover a anotação, a leitura continua no mesmo levantamento. A escolha vale para as próximas anotações desta sessão.
        </p>
        <TerrainLayerPicker document={document} value={chosen.length > 0 ? chosen : undefined} onChange={(next) => cad.setTerrainLayerIds(next ?? [])} legend="Camadas lidas pelas anotações" />
      </div>
    </Modal>
  );
}

/** Exportar os pontos em CSV: os selecionados ou os das camadas escolhidas (um levantamento por arquivo). */
export function CadSurveyExportDialog({ cad, onClose }: { cad: CadStore; onClose(): void }) {
  const document = cad.modelDocument;
  const selectedPoints = useMemo(() => document.entities.filter((entity) => entity.type === "point" && cad.selectedEntityIds.includes(entity.id)).map((entity) => entity.id), [cad.selectedEntityIds, document]);
  const [layerIds, setLayerIds] = useState<string[] | undefined>(undefined);
  const [scope, setScope] = useState<"layers" | "selected">(selectedPoints.length > 0 ? "selected" : "layers");
  const [error, setError] = useState<string | null>(null);
  // Sistema das coordenadas do CSV: por padrão o do desenho; outro datum ou fuso converte ponto a ponto no kernel.
  const drawingSystem = document.georeference === undefined ? null : systemOfGeoReference(document.georeference);
  const [datum, setDatum] = useState<GeodeticDatum>(drawingSystem?.datum ?? "SIRGAS2000");
  const [zone, setZone] = useState(String(drawingSystem?.zone ?? 23));
  const [hemisphere, setHemisphere] = useState<"N" | "S">(drawingSystem?.hemisphere ?? "S");
  const { grids } = useDatumGrids();
  const target = useMemo<GeoReferenceSystem | null>(() => {
    const candidate: GeoReference = { datum, zone: Math.round(Number(zone)), hemisphere, originEasting: 0, originNorthing: 0 };

    return isValidGeoReference(candidate) ? { datum: candidate.datum, zone: candidate.zone, hemisphere: candidate.hemisphere } : null;
  }, [datum, hemisphere, zone]);
  const converting = drawingSystem !== null && target !== null && !sameGeoReferenceSystem(target, drawingSystem);
  const exported = useMemo(
    () => (scope === "selected"
      ? surveyPointsInSystem(document, selectedPoints, undefined, converting ? target : undefined, grids)
      : surveyPointsInSystem(document, undefined, layerIds, converting ? target : undefined, grids)),
    [converting, document, grids, layerIds, scope, selectedPoints, target]
  );
  const points = exported.points;
  const name = layerIds !== undefined && layerIds.length === 1 ? document.layers.find((layer) => layer.id === layerIds[0])?.name : undefined;

  const submit = () => {
    if (points.length === 0) {
      setError("Nenhum ponto com estas escolhas.");
      return;
    }

    if (document.georeference === undefined) {
      setError("O desenho não tem georreferência: defina-a (Topografia → Georref.) para exportar E/N reais.");
      return;
    }

    if (target === null) {
      setError("Fuso UTM de 1 a 60.");
      return;
    }

    downloadSurveyPointsCsv(points, name !== undefined && scope === "layers" ? `pontos-${name.replace(/[^A-Za-z0-9_-]+/g, "_")}.csv` : undefined);
    onClose();
  };

  return (
    <Modal
      title="Exportar pontos em CSV"
      className="cad-template-modal"
      onCancel={onClose}
      onSubmit={submit}
      actions={(
        <>
          <button type="button" className="cad-cloud-btn" onClick={onClose}>Cancelar</button>
          <button type="submit" className="cad-cloud-btn primary" disabled={points.length === 0}>{`Exportar ${points.length} ponto(s)`}</button>
        </>
      )}
    >
      <div className="cad-template-detail">
        <label className="cad-modal-field">
          <span>Pontos exportados</span>
          <select className="cad-cloud-input" aria-label="Pontos exportados" value={scope} onChange={(event) => setScope(event.target.value as "layers" | "selected")}>
            <option value="layers">Das camadas marcadas (ou todas)</option>
            <option value="selected" disabled={selectedPoints.length === 0}>Selecionados ({selectedPoints.length})</option>
          </select>
        </label>
        {scope === "layers" && <TerrainLayerPicker document={document} value={layerIds} onChange={setLayerIds} legend="Camadas dos pontos" hint="Nenhuma marcada: saem os pontos de todas as camadas." />}
        {drawingSystem !== null && (
          <fieldset className="cad-template-options" data-testid="export-target-system">
            <legend>Sistema das coordenadas do CSV (o desenho está em {systemLabel(drawingSystem)})</legend>
            <DatumFields datum={datum} zone={zone} hemisphere={hemisphere} onChange={(next) => { setDatum(next.datum); setZone(next.zone); setHemisphere(next.hemisphere); setError(null); }} />
            {converting && target !== null ? (
              <>
                <DatumTransformNote from={drawingSystem} to={target} preview={exported.report} />
                {exported.report !== null && exported.report.gridMisses > 0 && (
                  <div className="cad-cloud-error" role="alert">{exported.report.gridMisses} de {exported.report.points} pontos estão fora da grade NTv2 e saem convertidos pelas três translações (precisão de cerca de 5 m).</div>
                )}
              </>
            ) : (
              <span className="cad-template-hint">Igual ao do desenho: os pontos saem como estão. Escolha outro datum ou fuso para exportar já convertido.</span>
            )}
          </fieldset>
        )}
        {error !== null && <div className="cad-cloud-error" role="alert">{error}</div>}
      </div>
    </Modal>
  );
}

/** Ponto de entrada: mostra a janela da topografia pedida pelo store. */
export function CadSurveyDialogs({ cad, onImported }: { cad: CadStore; onImported(): void }) {
  if (cad.surveyDialog === null) {
    return null;
  }

  const close = cad.closeSurveyDialog;

  switch (cad.surveyDialog) {
    case "georeference":
      return <CadGeoreferenceDialog cad={cad} onClose={close} />;
    case "convertGeoreference":
      return <CadGeoreferenceConvertDialog cad={cad} onClose={close} />;
    case "import":
      return <CadSurveyImportDialog cad={cad} onClose={close} onImported={onImported} />;
    case "surface":
      return <CadSurfaceDialog cad={cad} onClose={close} />;
    case "alignment":
      return <CadAlignmentDialog cad={cad} onClose={close} onDrawn={onImported} />;
    case "volumes":
      return <CadAlignmentDialog cad={cad} onClose={close} onDrawn={onImported} initialTab="volumes" />;
    case "curves":
      return <CadAlignmentDialog cad={cad} onClose={close} onDrawn={onImported} initialTab="curves" />;
    case "superelevation":
      return <CadAlignmentDialog cad={cad} onClose={close} onDrawn={onImported} initialTab="super" />;
    case "coordinates":
      return <CadCoordinateTableDialog cad={cad} onClose={close} />;
    case "surfaceVolume":
      return <CadSurfaceVolumeDialog cad={cad} onClose={close} />;
    case "terrain":
      return <CadTerrainLayersDialog cad={cad} onClose={close} />;
    case "exportPoints":
      return <CadSurveyExportDialog cad={cad} onClose={close} />;
    case "platform":
      return <CadPlatformDialog cad={cad} onClose={close} />;
    case "traverse":
      return <CadTraverseDialog cad={cad} onClose={close} onDrawn={onImported} />;
  }
}

// Exportada para a barra de status e o painel: E/N do ponto do desenho, ou null sem georreferência.
export function formatUtm(document: CadStore["document"], point: Point2D): string | null {
  const utm = modelToUtm(document, point);
  return utm === null ? null : `E ${utm.easting.toFixed(3)}  N ${utm.northing.toFixed(3)}`;
}
