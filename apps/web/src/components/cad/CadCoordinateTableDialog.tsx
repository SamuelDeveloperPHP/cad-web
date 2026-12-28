import {
  COORDINATE_COLUMNS,
  coordinateColumnSpec,
  coordinateRows,
  coordinateTableContents,
  coordinateVertices,
  terrainLayers,
  type CoordinateColumn,
  type CoordinateSource
} from "@cad-web/cad-core";
import { convertUnit, formatDecimal } from "@cad-web/cad-geometry";
import { useMemo, useState } from "react";
import { downloadCoordinateTableCsv } from "../../services/surveyFiles";
import type { CadStore } from "../../state/useCadStore";
import { Modal } from "./CadBlockPanel";
import { TerrainLayerPicker } from "./CadTerrainLayerPicker";

type SourceKind = "vertices" | "selected" | "all";

const VERTEX_COLUMNS: ReadonlyArray<CoordinateColumn> = ["point", "easting", "northing", "distance", "azimuth"];
const POINT_COLUMNS: ReadonlyArray<CoordinateColumn> = ["point", "easting", "northing", "elevation", "code"];
const PREVIEW_ROWS = 8;

/**
 * Tabela de coordenadas: escolhe a origem (pontos topográficos ou vértices de um objeto selecionado), as
 * colunas e a aparência, mostra a prévia e entrega a tabela pronta para ser posicionada. As coordenadas,
 * distâncias, azimutes e a área são calculados pelo kernel (cad-core).
 */
export function CadCoordinateTableDialog({ cad, onClose }: { cad: CadStore; onClose(): void }) {
  const model = cad.modelDocument;
  const inLayout = cad.activeLayoutId !== null;
  // Num layout a seleção é do papel, não do modelo.
  const selected = useMemo(() => new Set(inLayout ? [] : cad.selectedEntityIds), [cad.selectedEntityIds, inLayout]);
  const selectedPointIds = useMemo(() => model.entities.filter((entity) => entity.type === "point" && selected.has(entity.id)).map((entity) => entity.id), [model, selected]);
  const shape = useMemo(() => model.entities.find((entity) => selected.has(entity.id) && coordinateVertices(entity) !== null) ?? null, [model, selected]);
  const pointCount = useMemo(() => model.entities.filter((entity) => entity.type === "point").length, [model]);

  const [kind, setKind] = useState<SourceKind>(shape !== null ? "vertices" : selectedPointIds.length > 0 ? "selected" : "all");
  const [vertexColumns, setVertexColumns] = useState<ReadonlyArray<CoordinateColumn>>(VERTEX_COLUMNS);
  const [pointColumns, setPointColumns] = useState<ReadonlyArray<CoordinateColumn>>(POINT_COLUMNS);
  const [title, setTitle] = useState("TABELA DE COORDENADAS");
  const [decimals, setDecimals] = useState(3);
  const [rowsPerBlock, setRowsPerBlock] = useState("");
  const [prefix, setPrefix] = useState("V");
  const [terrainElevation, setTerrainElevation] = useState(false);
  const [labelVertices, setLabelVertices] = useState(true);
  const [textHeight, setTextHeight] = useState("");
  // Camadas dos pontos da tabela e do terreno lido nos vértices; ausente = todas.
  const [pointLayerIds, setPointLayerIds] = useState<string[] | undefined>(undefined);
  const [vertexTerrainIds, setVertexTerrainIds] = useState<string[] | undefined>(undefined);
  const surveyLayerCount = useMemo(() => terrainLayers(model).filter((layer) => layer.points > 0).length, [model]);

  const columns = kind === "vertices" ? vertexColumns : pointColumns;
  const setColumns = kind === "vertices" ? setVertexColumns : setPointColumns;

  const source = useMemo((): CoordinateSource | null => {
    if (kind === "vertices") {
      return shape === null
        ? null
        : { type: "vertices", entityId: shape.id, labelPrefix: prefix, terrainElevation, ...(terrainElevation && vertexTerrainIds !== undefined ? { terrainLayerIds: vertexTerrainIds } : {}) };
    }

    if (kind === "selected") {
      return { type: "points", entityIds: selectedPointIds };
    }

    return pointLayerIds !== undefined ? { type: "points", layerIds: pointLayerIds } : { type: "points" };
  }, [kind, pointLayerIds, prefix, selectedPointIds, shape, terrainElevation, vertexTerrainIds]);

  const data = useMemo(() => (source === null ? null : coordinateRows(model, source)), [model, source]);
  const table = useMemo(
    () => ({
      columns: COORDINATE_COLUMNS.filter((column) => columns.includes(column)),
      rows: data?.rows ?? [],
      georeferenced: data?.georeferenced ?? model.georeference !== undefined,
      decimals,
      closed: data?.closed ?? false
    }),
    [columns, data, decimals, model]
  );
  const contents = useMemo(() => coordinateTableContents(table), [table]);
  const ready = source !== null && table.rows.length > 0 && table.columns.length > 0;
  const heightUnit = inLayout ? "mm no papel" : model.displayUnit ?? model.units;

  const submit = () => {
    if (!ready || data === null) {
      return;
    }

    const perBlock = Math.floor(Number(rowsPerBlock));
    const height = Number(textHeight.trim().replace(",", "."));
    const heightInUnits = inLayout ? height : convertUnit(height, model.displayUnit ?? model.units, model.units);

    cad.startCoordinateTable({
      table: {
        ...table,
        title: title.trim(),
        ...(Number.isFinite(perBlock) && perBlock > 0 ? { rowsPerBlock: perBlock } : {}),
        source
      },
      ...(Number.isFinite(height) && height > 0 ? { textHeight: heightInUnits } : {}),
      ...(kind === "vertices" && labelVertices && !inLayout ? { vertexLabels: { positions: data.positions, labels: data.rows.map((row) => row.label) } } : {})
    });
    onClose();
  };

  const toggle = (column: CoordinateColumn) => setColumns(columns.includes(column) ? columns.filter((item) => item !== column) : [...columns, column]);

  return (
    <Modal
      title="Tabela de coordenadas"
      className="cad-template-modal"
      onCancel={onClose}
      onSubmit={submit}
      actions={(
        <>
          <button type="button" className="cad-cloud-btn" onClick={onClose}>Cancelar</button>
          <button type="button" className="cad-cloud-btn" disabled={!ready} onClick={() => downloadCoordinateTableCsv(table)}>Baixar CSV</button>
          <button type="submit" className="cad-cloud-btn primary" disabled={!ready}>Inserir no desenho</button>
        </>
      )}
    >
      <div className="cad-template-detail">
        <label className="cad-modal-field">
          <span>Origem das linhas</span>
          <select className="cad-cloud-input" aria-label="Origem das linhas" data-autofocus value={kind} onChange={(event) => setKind(event.target.value as SourceKind)}>
            <option value="all">{pointLayerIds !== undefined ? "Pontos das camadas marcadas" : `Todos os pontos topográficos (${pointCount})`}</option>
            <option value="selected" disabled={selectedPointIds.length === 0}>Pontos selecionados ({selectedPointIds.length})</option>
            <option value="vertices" disabled={shape === null}>Vértices do objeto selecionado (linha, polilinha ou retângulo)</option>
          </select>
        </label>

        {kind === "all" && surveyLayerCount > 0 && (
          <TerrainLayerPicker document={model} value={pointLayerIds} onChange={setPointLayerIds} legend="Camadas dos pontos da tabela" hint="Nenhuma marcada: entram os pontos de todas as camadas." />
        )}

        <fieldset className="cad-template-options">
          <legend>Colunas</legend>
          <div className="cad-coordinate-columns">
            {COORDINATE_COLUMNS.map((column) => (
              <label key={column} className="cad-template-check">
                <input type="checkbox" checked={columns.includes(column)} onChange={() => toggle(column)} /> {coordinateColumnSpec(column, table.georeferenced).header}
              </label>
            ))}
          </div>
        </fieldset>

        <div className="cad-modal-grid">
          <label className="cad-modal-field">
            <span>Título</span>
            <input className="cad-cloud-input" aria-label="Título da tabela" value={title} onChange={(event) => setTitle(event.target.value)} />
          </label>
          <label className="cad-modal-field">
            <span>Casas decimais</span>
            <select className="cad-cloud-input" aria-label="Casas decimais" value={decimals} onChange={(event) => setDecimals(Number(event.target.value))}>
              {[0, 1, 2, 3, 4].map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
          <label className="cad-modal-field">
            <span>Linhas por coluna</span>
            <input className="cad-cloud-input" aria-label="Linhas por coluna" inputMode="numeric" placeholder="todas" value={rowsPerBlock} onChange={(event) => setRowsPerBlock(event.target.value)} />
          </label>
          <label className="cad-modal-field">
            <span>Altura do texto ({heightUnit})</span>
            <input className="cad-cloud-input" aria-label="Altura do texto" inputMode="decimal" placeholder="padrão" value={textHeight} onChange={(event) => setTextHeight(event.target.value)} />
          </label>
        </div>

        {kind === "vertices" && (
          <div className="cad-modal-grid">
            <label className="cad-modal-field">
              <span>Prefixo dos vértices</span>
              <input className="cad-cloud-input" aria-label="Prefixo dos vértices" value={prefix} onChange={(event) => setPrefix(event.target.value)} />
            </label>
            <label className="cad-template-check">
              <input type="checkbox" checked={terrainElevation} onChange={(event) => setTerrainElevation(event.target.checked)} /> Ler a cota do terreno em cada vértice
            </label>
            <label className="cad-template-check">
              <input type="checkbox" checked={labelVertices && !inLayout} disabled={inLayout} onChange={(event) => setLabelVertices(event.target.checked)} /> Escrever o nome junto de cada vértice
            </label>
          </div>
        )}

        {kind === "vertices" && terrainElevation && (
          <TerrainLayerPicker document={model} value={vertexTerrainIds} onChange={setVertexTerrainIds} legend="Camadas do terreno lidas nos vértices" />
        )}

        <div className="cad-template-hint" role="status">
          {table.rows.length === 0
            ? "Nenhuma linha: importe pontos topográficos ou selecione uma polilinha antes de abrir a janela."
            : `${table.rows.length} linha(s), ${table.georeferenced ? "coordenadas UTM (E, N)" : "coordenadas do desenho (X, Y para cima)"}, em metros.`}
          {contents.area !== null && contents.perimeter !== null && ` Área ${formatDecimal(contents.area, decimals)} m² · perímetro ${formatDecimal(contents.perimeter, decimals)} m.`}
        </div>

        {ready && (
          <table className="cad-alignment-table" aria-label="Prévia da tabela">
            <thead>
              <tr>{contents.headers.map((header) => <th key={header.header}>{header.header}</th>)}</tr>
            </thead>
            <tbody>
              {contents.rows.slice(0, PREVIEW_ROWS).map((row, index) => (
                <tr key={index}>{row.map((value, column) => <td key={column}>{value}</td>)}</tr>
              ))}
              {contents.rows.length > PREVIEW_ROWS && (
                <tr><td colSpan={contents.headers.length}>… mais {contents.rows.length - PREVIEW_ROWS} linha(s)</td></tr>
              )}
            </tbody>
          </table>
        )}
      </div>
    </Modal>
  );
}
