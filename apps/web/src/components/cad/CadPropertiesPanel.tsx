import React, { useState, useEffect } from "react";
import { restrictedLayerIds, VIEWPORT_STANDARD_SCALES, documentBoundingBox, fitViewportToBounds, isClippedViewport, viewportToRectangle, parseViewportScale, viewportScaleLabel, LINE_TYPES, lineTypeInfo, hatchArea, hatchFillLoopIndexes, imageDefinitionOf, imageRotation, imageSize, resizeImageWidth, rotateImageAboutInsertion, blockReferenceScale, findBlockDefinition, findXrefByName, referenceAttributes, modelToUtm, pointLabelHeight, ReplaceEntityCommand, UpdateEntityCommand, UpdateEntitiesBatchCommand, resolveDimensionStyle, coordinateTableContents, levelMarkElevation, slopeMarkText, type AnnotationEntity, type ArcEntity, type BlockReferenceEntity, type CadEntity, type EllipseEntity, type HatchEntity, type ImageEntity, type SplineEntity, type TextEntity, type ViewportEntity, ownLayers} from "@cad-web/cad-core";
import { HATCH_PATTERNS, formatDecimal, lineLength, rectangleArea, rectanglePerimeter, circleArea, circleCircumference, formatMeasurement, buildAngularDimensionGeometry, getPolylineLength, DIMENSION_ARROW_TYPES, arcAnglesFromVisual, arcVisualAngles, ellipseArcVisualAngles, ellipseArcParamsFromVisual, ellipseArcLength, normalizeEllipseAxes, bezierChainLength, fitPointsToBezierChain, visualDegreesToWorldRadians, worldRadiansToVisualDegrees, type DimensionArrowType } from "@cad-web/cad-geometry";
import { downloadCoordinateTableCsv } from "../../services/surveyFiles";
import { workingLengthFormat } from "../../services/workingUnits";

// Rótulos dos terminadores de cota exibidos no seletor de setas.
const ARROW_TYPE_LABELS: Record<DimensionArrowType, string> = {
  tick: "Architectural Tick",
  arrow: "Filled Arrow",
  open: "Open Arrow",
  dot: "Dot",
  none: "None"
};

// Fontes oferecidas no seletor; o texto aceita qualquer família, mas estas cobrem os usos comuns.
const TEXT_FONT_OPTIONS: ReadonlyArray<Readonly<{ value: string; label: string }>> = [
  { value: "", label: "Arial (padrão)" },
  { value: "Helvetica", label: "Helvetica" },
  { value: "Verdana", label: "Verdana" },
  { value: "Times New Roman", label: "Times New Roman" },
  { value: "Courier New", label: "Courier New" },
  { value: "monospace", label: "Monospace" },
  { value: "serif", label: "Serif" }
];

// Ângulo visual (anti-horário, 0° = Leste) de um segmento no mundo com Y para baixo.
function visualSegmentAngle(start: { x: number; y: number }, end: { x: number; y: number }): number {
  return worldRadiansToVisualDegrees(Math.atan2(end.y - start.y, end.x - start.x));
}

const selectStyle = (disabled: boolean): React.CSSProperties => ({
  width: '100%',
  background: disabled ? 'transparent' : 'var(--cad-bg-dark)',
  color: 'var(--cad-text)',
  border: disabled ? 'none' : '1px solid var(--cad-border)',
  fontSize: '11px',
  padding: '2px'
});

// Área de texto de várias linhas que confirma no blur ou com Ctrl+Enter (Enter sozinho quebra a linha).
function PropertyTextArea({ value, readOnly, allowEmpty, onChange }: { value: string, readOnly?: boolean, allowEmpty?: boolean, onChange: (val: string) => void }) {
  const [localValue, setLocalValue] = useState(value);

  useEffect(() => {
    setLocalValue(value);
  }, [value]);

  const commit = () => {
    // O texto não pode ficar vazio (o formato exige conteúdo); nesse caso o valor anterior volta.
    // Valores de atributo (allowEmpty) podem ficar vazios.
    if (localValue.trim() === "" && allowEmpty !== true) {
      setLocalValue(value);
      return;
    }
    if (localValue !== value) {
      onChange(localValue);
    }
  };

  return (
    <textarea
      value={localValue}
      readOnly={readOnly}
      rows={Math.min(6, Math.max(2, localValue.split("\n").length))}
      onChange={e => setLocalValue(e.target.value)}
      onBlur={commit}
      onKeyDown={e => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          commit();
        }
        if (e.key === 'Escape') {
          setLocalValue(value);
        }
      }}
      style={{
        width: '100%',
        padding: '4px',
        background: readOnly ? 'transparent' : 'var(--cad-bg-dark)',
        border: readOnly ? 'none' : '1px solid var(--cad-border)',
        color: 'var(--cad-text)',
        fontSize: '11px',
        outline: 'none',
        borderRadius: '2px',
        resize: 'vertical',
        fontFamily: 'inherit'
      }}
    />
  );
}

const XREF_STATUS_TEXT: Readonly<Record<string, string>> = {
  loading: "Carregando…",
  loaded: "Carregada",
  unloaded: "Descarregada",
  missing: "Arquivo faltando",
  notFound: "Desenho não encontrado",
  denied: "Sem acesso ao desenho",
  cycle: "Referência circular",
  error: "Erro ao ler"
};

// Texto do estado da referência externa na janela de propriedades.
function xrefStatusText(status: string | undefined, unloaded: boolean): string {
  return unloaded ? XREF_STATUS_TEXT.unloaded! : status === undefined ? "—" : XREF_STATUS_TEXT[status] ?? status;
}

function PropertyRow({ label, children }: { label: string, children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 8px', borderBottom: '1px solid var(--cad-border)' }}>
      <span style={{ fontSize: '11px', color: 'var(--cad-text-muted)' }}>{label}</span>
      <div style={{ width: '60%' }}>{children}</div>
    </div>
  );
}

function PropertyInput({ value, readOnly, onChange, type = "text" }: { value: string | number, readOnly?: boolean, onChange?: (val: string) => void, type?: string }) {
  const [localValue, setLocalValue] = useState(String(value));

  useEffect(() => {
    setLocalValue(String(value));
  }, [value]);

  const handleBlur = () => {
    if (localValue !== String(value) && onChange) {
      onChange(localValue);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      handleBlur();
    }
    if (e.key === 'Escape') {
      setLocalValue(String(value));
    }
  };

  return (
    <input
      type={type}
      value={localValue}
      onChange={e => setLocalValue(e.target.value)}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
      readOnly={readOnly}
      style={{
        width: '100%',
        padding: '4px',
        background: readOnly ? 'transparent' : 'var(--cad-bg-dark)',
        border: readOnly ? 'none' : '1px solid var(--cad-border)',
        color: readOnly ? 'var(--cad-text-muted)' : 'var(--cad-text)',
        fontSize: '11px',
        outline: 'none',
        borderRadius: '2px',
        textAlign: type === "number" ? "right" : "left"
      }}
    />
  );
}

import type { CadStore } from "../../state/useCadStore";

// Rótulo do tipo de linha herdado da camada, mostrado na opção "Por camada".
function layerLineTypeLabel(type: Parameters<typeof lineTypeInfo>[0]): string {
  return lineTypeInfo(type).label;
}

// Cota de nível, declividade e tabela de coordenadas: os textos são derivados; aqui se editam os dados.
function AnnotationProperties({ cad, entity, locked, onUpdate }: { cad: CadStore; entity: AnnotationEntity; locked: boolean; onUpdate(patch: Partial<CadEntity>): void }) {
  const len = workingLengthFormat(cad.document);
  const update = (patch: Record<string, unknown>) => onUpdate(patch as Partial<CadEntity>);
  const number = (text: string): number | null => {
    const value = Number(text.trim().replace(",", "."));
    return text.trim() !== "" && Number.isFinite(value) ? value : null;
  };
  const choice = (label: string, value: string, options: ReadonlyArray<readonly [string, string]>, onChange: (next: string) => void) => (
    <PropertyRow label={label}>
      <select value={value} disabled={locked} style={selectStyle(locked)} aria-label={label} onChange={(event) => onChange(event.target.value)}>
        {options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
      </select>
    </PropertyRow>
  );
  const textHeight = (
    <PropertyRow label={`Text Height (${len.unit})`}>
      <PropertyInput value={len.format(entity.textHeight)} readOnly={locked} type="number" onChange={(text) => { const value = len.parse(text, entity.textHeight); if (value > 0) update({ textHeight: value }); }} />
    </PropertyRow>
  );
  const decimals = choice("Casas decimais", String(entity.decimals), ["0", "1", "2", "3", "4"].map((value) => [value, value] as const), (value) => update({ decimals: Number(value) }));
  const text = (label: string, value: string | undefined, field: "prefix" | "label") => (
    <PropertyRow label={label}>
      <PropertyInput value={value ?? ""} readOnly={locked} onChange={(next) => update({ [field]: next === "" ? undefined : next })} />
    </PropertyRow>
  );
  const elevation = (label: string, value: number, onChange: (next: number) => void) => (
    <PropertyRow label={label}>
      <PropertyInput value={String(Number(value.toFixed(4)))} readOnly={locked} type="number" onChange={(next) => { const parsed = number(next); if (parsed !== null) onChange(parsed); }} />
    </PropertyRow>
  );
  const readOnly = (label: string, value: string) => <PropertyRow label={label}><PropertyInput value={value} readOnly /></PropertyRow>;

  if (entity.kind === "level") {
    const source = { manual: "Digitada", terrain: "Terreno", reference: "Referência vertical" }[entity.value.source];

    return (
      <>
        {readOnly("Anotação", "Cota de nível")}
        {readOnly("Origem da cota", source)}
        {elevation("Cota (m)", levelMarkElevation(entity), (value) => update({ value: { source: "manual", elevation: value } }))}
        {choice("Símbolo", entity.symbol, [["plan", "Planta"], ["section", "Corte/vista"]], (symbol) => update({ symbol }))}
        {text("Prefixo", entity.prefix, "prefix")}
        {text("Descrição", entity.label, "label")}
        {decimals}
        {textHeight}
      </>
    );
  }

  if (entity.kind === "slope") {
    const value = entity.value;
    const horizontal = Math.hypot(entity.end.x - entity.start.x, entity.end.y - entity.start.y) * entity.metersPerUnit;
    const source = { points: "Cotas digitadas", terrain: "Terreno", view: "Medida no perfil/corte", manual: "Digitada" }[value.source];

    return (
      <>
        {readOnly("Anotação", "Declividade")}
        {readOnly("Valor", slopeMarkText(entity))}
        {readOnly("Origem", source)}
        {(value.source === "points" || value.source === "terrain") && (
          <>
            {elevation("Cota 1º ponto (m)", value.startElevation, (next) => update({ value: { source: "points", startElevation: next, endElevation: value.endElevation } }))}
            {elevation("Cota 2º ponto (m)", value.endElevation, (next) => update({ value: { source: "points", startElevation: value.startElevation, endElevation: next } }))}
          </>
        )}
        {value.source === "manual" && elevation("Inclinação (%, + sobe)", value.rise * 100, (next) => update({ value: { source: "manual", rise: next / 100 } }))}
        {value.source === "view" && elevation("Exagero vertical", value.verticalExaggeration, (next) => { if (next > 0) update({ value: { source: "view", verticalExaggeration: next } }); })}
        {value.source !== "view" && readOnly("Comprimento (m)", horizontal.toFixed(3))}
        {choice("Formato", entity.format, [["percent", "Porcentagem"], ["ratio", "Talude V:H"], ["degrees", "Graus"]], (format) => update({ format, prefix: format === "percent" ? "i = " : undefined }))}
        {choice("Seta", entity.arrow, [["downhill", "Para onde desce"], ["forward", "1º → 2º ponto, com sinal"]], (arrow) => update({ arrow }))}
        {choice("Escrever cotas", entity.showElevations === true ? "yes" : "no", [["no", "Não"], ["yes", "Sim"]], (next) => update({ showElevations: next === "yes" ? true : undefined }))}
        {text("Prefixo", entity.prefix, "prefix")}
        {decimals}
        {textHeight}
      </>
    );
  }

  const contents = coordinateTableContents(entity);

  return (
    <>
      {readOnly("Anotação", "Tabela de coordenadas")}
      <PropertyRow label="Título"><PropertyInput value={entity.title} readOnly={locked} onChange={(title) => update({ title })} /></PropertyRow>
      {readOnly("Linhas", String(entity.rows.length))}
      {readOnly("Origem", entity.source === undefined ? "Sem vínculo" : entity.source.type === "points" ? "Pontos topográficos" : "Vértices de um objeto")}
      {contents.area !== null && contents.perimeter !== null && (
        <>
          {readOnly("Área (m²)", formatDecimal(contents.area, entity.decimals))}
          {readOnly("Perímetro (m)", formatDecimal(contents.perimeter, entity.decimals))}
        </>
      )}
      <PropertyRow label="Linhas por coluna">
        <PropertyInput value={entity.rowsPerBlock === undefined ? "" : String(entity.rowsPerBlock)} readOnly={locked} type="number" onChange={(next) => { const value = Math.floor(Number(next)); update({ rowsPerBlock: value > 0 ? value : undefined }); }} />
      </PropertyRow>
      {decimals}
      {textHeight}
      <PropertyRow label="Planilha">
        <button type="button" className="cad-cloud-btn" onClick={() => downloadCoordinateTableCsv(entity)}>Baixar CSV</button>
      </PropertyRow>
    </>
  );
}

// Seleção com objeto de outra disciplina: o aviso vem antes das propriedades (as alterações são recusadas).
export function CadPropertiesPanel({ cad }: { cad: CadStore }) {
  const restricted = restrictedLayerIds(cad.document, cad.layerRestrictions);
  const selected = restricted.size === 0 ? null : new Set(cad.selectedEntityIds);
  const violation = selected === null
    ? undefined
    : restricted.get(cad.document.entities.find((entity) => selected.has(entity.id) && restricted.has(entity.layerId))?.layerId ?? "");

  return (
    <>
      {violation !== undefined && (
        <p data-testid="discipline-readonly" style={{ margin: 0, padding: "8px 12px", fontSize: "11px", color: "var(--cad-text-muted)", borderBottom: "1px solid var(--cad-border)" }}>
          Somente leitura: camada "{violation.layer}" (disciplina {violation.discipline}).
        </p>
      )}
      <EntityProperties cad={cad} />
    </>
  );
}

function EntityProperties({ cad }: { cad: CadStore }) {
  const selectedIds = cad.selectedEntityIds;
  // O conjunto evita o custo O(N·M) de includes() em seleções grandes.
  const selectedIdSet = new Set(selectedIds);
  const entities = cad.document.entities.filter(e => selectedIdSet.has(e.id));
  const layers = ownLayers(cad.document);

  if (entities.length === 0) {
    return (
      <div style={{ display: 'flex', flex: 1, alignItems: 'center', justifyContent: 'center', color: 'var(--cad-text-muted)', fontSize: '12px' }}>
        Nenhuma entidade selecionada
      </div>
    );
  }

  const handleUpdateSingle = (id: string, patch: Partial<CadEntity>) => {
    cad.executeCommand(new UpdateEntityCommand(id, patch));
  };

  const handleUpdateMultiple = (ids: string[], patch: Partial<CadEntity>) => {
    cad.executeCommand(new UpdateEntitiesBatchCommand(ids, patch));
  };

  const parseNumber = (val: string, fallback: number) => {
    const num = parseFloat(val);
    if (isNaN(num) || !isFinite(num)) return fallback;
    return num;
  };

  // O painel agrupa edicoes quando ha selecao multipla.
  if (entities.length > 1) {
    const first = entities[0]!;
    const sameLayer = entities.every(e => e.layerId === first.layerId) ? first.layerId : "";
    const sameColor = entities.every(e => (e as any).color === (first as any).color) ? (first as any).color : "";

    return (
      <div style={{ display: 'flex', flexDirection: 'column', overflowY: 'auto' }}>
        <div style={{ padding: '8px', background: '#18181b', fontSize: '12px', fontWeight: 600, borderBottom: '1px solid var(--cad-border)' }}>
          Múltiplas ({entities.length})
        </div>
        
        <PropertyRow label="Layer">
          <select 
            value={sameLayer}
            onChange={e => {
              if (e.target.value) {
                const ids = entities.filter(ent => {
                  const layer = cad.document.layers.find(l => l.id === ent.layerId);
                  return !layer?.locked;
                }).map(ent => ent.id);
                if (ids.length > 0) handleUpdateMultiple(ids, { layerId: e.target.value });
              }
            }}
            style={{ width: '100%', background: 'var(--cad-bg-dark)', color: 'var(--cad-text)', border: '1px solid var(--cad-border)', fontSize: '11px', padding: '2px' }}
          >
            <option value="" disabled>*Várias*</option>
            {layers.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </PropertyRow>

        <PropertyRow label="Color">
          <input 
            type="color" 
            value={sameColor || "#ffffff"}
            onChange={e => {
              const ids = entities.filter(ent => {
                const layer = cad.document.layers.find(l => l.id === ent.layerId);
                return !layer?.locked;
              }).map(ent => ent.id);
              if (ids.length > 0) handleUpdateMultiple(ids, { color: e.target.value } as any);
            }}
            style={{ width: '100%', height: '20px', padding: 0, border: 'none', background: 'transparent' }}
          />
        </PropertyRow>

        <PropertyRow label="Line Type">
          <select 
            value={entities.every(e => (e as any).lineType === (first as any).lineType) ? ((first as any).lineType ?? "bylayer") : ""}
            onChange={e => {
              const ids = entities.filter(ent => {
                const layer = cad.document.layers.find(l => l.id === ent.layerId);
                return !layer?.locked;
              }).map(ent => ent.id);
              if (ids.length > 0) handleUpdateMultiple(ids, { lineType: e.target.value === "bylayer" ? undefined : e.target.value } as any);
            }}
            style={{ width: '100%', background: 'var(--cad-bg-dark)', color: 'var(--cad-text)', border: '1px solid var(--cad-border)', fontSize: '11px', padding: '2px' }}
          >
            <option value="" disabled>*Várias*</option>
            <option value="bylayer">Por camada</option>
            {LINE_TYPES.map(info => <option key={info.id} value={info.id}>{info.label}</option>)}
          </select>
        </PropertyRow>

        <PropertyRow label="Thickness">
          <PropertyInput 
            type="number" 
            value={entities.every(e => (e as any).lineThickness === (first as any).lineThickness) ? ((first as any).lineThickness || 1) : ""} 
            onChange={val => {
              const ids = entities.filter(ent => {
                const layer = cad.document.layers.find(l => l.id === ent.layerId);
                return !layer?.locked;
              }).map(ent => ent.id);
              if (ids.length > 0) {
                const num = parseNumber(val, 1);
                handleUpdateMultiple(ids, { lineThickness: num } as any);
              }
            }} 
          />
        </PropertyRow>
      </div>
    );
  }

  // O painel exibe propriedades detalhadas quando ha uma unica entidade selecionada.
  const entity = entities[0]!;
  const layer = cad.document.layers.find(l => l.id === entity.layerId);
  const isLocked = layer?.locked ?? false;
  // Comprimentos são exibidos e digitados na unidade de trabalho; o documento continua na base.
  const len = workingLengthFormat(cad.document);
  const unitLabel = (label: string) => `${label} (${len.unit})`;
  // Y exibido e digitado com o eixo para CIMA (convenção do AutoCAD); o documento guarda Y para baixo.
  const userY = {
    format: (worldY: number) => len.format(worldY === 0 ? 0 : -worldY),
    parse: (text: string, currentWorldY: number) => {
      const value = len.parse(text, currentWorldY === 0 ? 0 : -currentWorldY);
      return value === 0 ? 0 : -value;
    }
  };
  const isText = entity.type === "text";
  const isPoint = entity.type === "point";
  // Cota (Z) em metros, a mesma das curvas de nível e dos pontos topográficos.
  const elevationRow = (current: number | undefined) => (
    <PropertyRow label="Elevation (m)">
      <PropertyInput value={current === undefined ? "" : String(current)} readOnly={isLocked} type="number" onChange={val => { const z = val.trim() === "" ? undefined : Number(val.replace(",", ".")); if (z === undefined || Number.isFinite(z)) handleUpdateSingle(entity.id, { elevation: z } as any); }} />
    </PropertyRow>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', overflowY: 'auto', opacity: isLocked ? 0.7 : 1 }}>
      <div style={{ padding: '8px', background: '#18181b', fontSize: '12px', fontWeight: 600, borderBottom: '1px solid var(--cad-border)', display: 'flex', justifyContent: 'space-between' }}>
        <span style={{ textTransform: 'capitalize' }}>{entity.type}</span>
        {isLocked && <span style={{ color: '#ef4444', fontSize: '10px' }}>Bloqueada</span>}
      </div>

      <PropertyRow label="ID"><PropertyInput value={entity.id} readOnly /></PropertyRow>
      <PropertyRow label="Type"><PropertyInput value={entity.type} readOnly /></PropertyRow>

      <PropertyRow label="Layer">
        <select 
          value={entity.layerId}
          disabled={isLocked}
          onChange={e => handleUpdateSingle(entity.id, { layerId: e.target.value })}
          style={{ width: '100%', background: isLocked ? 'transparent' : 'var(--cad-bg-dark)', color: 'var(--cad-text)', border: isLocked ? 'none' : '1px solid var(--cad-border)', fontSize: '11px', padding: '2px' }}
        >
          {layers.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
      </PropertyRow>

      <PropertyRow label="Color">
        <input 
          type="color" 
          value={(entity as any).color || layer?.color || "#ffffff"}
          disabled={isLocked}
          onChange={e => handleUpdateSingle(entity.id, { color: e.target.value } as any)}
          style={{ width: '100%', height: '20px', padding: 0, border: 'none', background: 'transparent' }}
        />
      </PropertyRow>

      {!isText && !isPoint && entity.type !== "annotation" && <PropertyRow label="Line Type">
        <select 
          value={(entity as any).lineType ?? ""}
          disabled={isLocked}
          onChange={e => handleUpdateSingle(entity.id, { lineType: e.target.value === "" ? undefined : e.target.value } as any)}
          style={{ width: '100%', background: isLocked ? 'transparent' : 'var(--cad-bg-dark)', color: 'var(--cad-text)', border: isLocked ? 'none' : '1px solid var(--cad-border)', fontSize: '11px', padding: '2px' }}
        >
          <option value="">Por camada ({layerLineTypeLabel(cad.document.layers.find(l => l.id === entity.layerId)?.lineType)})</option>
          {LINE_TYPES.map(info => <option key={info.id} value={info.id}>{info.label}</option>)}
        </select>
      </PropertyRow>}

      {!isText && !isPoint && <PropertyRow label="Thickness">
        <PropertyInput 
          type="number" 
          value={(entity as any).lineThickness ?? cad.document.layers.find(l => l.id === entity.layerId)?.lineThickness ?? 1} 
          readOnly={isLocked} 
          onChange={val => handleUpdateSingle(entity.id, { lineThickness: val === "" ? undefined : parseNumber(val, 1) } as any)} 
        />
      </PropertyRow>}

      {entity.type === "line" && (
        <>
          <PropertyRow label={unitLabel("Start X")}><PropertyInput value={len.format((entity as any).start.x)} readOnly={isLocked} type="number" onChange={val => handleUpdateSingle(entity.id, { start: { ...(entity as any).start, x: len.parse(val, (entity as any).start.x) } } as any)} /></PropertyRow>
          <PropertyRow label={unitLabel("Start Y")}><PropertyInput value={userY.format((entity as any).start.y)} readOnly={isLocked} type="number" onChange={val => handleUpdateSingle(entity.id, { start: { ...(entity as any).start, y: userY.parse(val, (entity as any).start.y) } } as any)} /></PropertyRow>
          <PropertyRow label={unitLabel("End X")}><PropertyInput value={len.format((entity as any).end.x)} readOnly={isLocked} type="number" onChange={val => handleUpdateSingle(entity.id, { end: { ...(entity as any).end, x: len.parse(val, (entity as any).end.x) } } as any)} /></PropertyRow>
          <PropertyRow label={unitLabel("End Y")}><PropertyInput value={userY.format((entity as any).end.y)} readOnly={isLocked} type="number" onChange={val => handleUpdateSingle(entity.id, { end: { ...(entity as any).end, y: userY.parse(val, (entity as any).end.y) } } as any)} /></PropertyRow>
          <PropertyRow label={unitLabel("Length")}><PropertyInput value={len.format(lineLength((entity as any).start, (entity as any).end))} readOnly /></PropertyRow>
          <PropertyRow label="Angle"><PropertyInput value={visualSegmentAngle((entity as any).start, (entity as any).end).toFixed(2) + "°"} readOnly /></PropertyRow>
        </>
      )}

      {entity.type === "annotation" && <AnnotationProperties cad={cad} entity={entity} locked={isLocked} onUpdate={(patch) => handleUpdateSingle(entity.id, patch)} />}

      {entity.type === "viewport" && <ViewportProperties cad={cad} viewport={entity} locked={isLocked} onUpdate={(patch) => handleUpdateSingle(entity.id, patch)} />}

      {entity.type === "rectangle" && (
        <>
          <PropertyRow label={unitLabel("X")}><PropertyInput value={len.format((entity as any).x)} readOnly={isLocked} type="number" onChange={val => handleUpdateSingle(entity.id, { x: len.parse(val, (entity as any).x) } as any)} /></PropertyRow>
          <PropertyRow label={unitLabel("Y")}><PropertyInput value={userY.format((entity as any).y)} readOnly={isLocked} type="number" onChange={val => handleUpdateSingle(entity.id, { y: userY.parse(val, (entity as any).y) } as any)} /></PropertyRow>
          <PropertyRow label={unitLabel("Width")}><PropertyInput value={len.format((entity as any).width)} readOnly={isLocked} type="number" onChange={val => { const w = len.parse(val, (entity as any).width); if (w !== 0) handleUpdateSingle(entity.id, { width: w } as any); }} /></PropertyRow>
          <PropertyRow label={unitLabel("Height")}><PropertyInput value={len.format((entity as any).height)} readOnly={isLocked} type="number" onChange={val => { const h = len.parse(val, (entity as any).height); if (h !== 0) handleUpdateSingle(entity.id, { height: h } as any); }} /></PropertyRow>
          {(entity as any).rotation !== undefined && <PropertyRow label="Rotation"><PropertyInput value={worldRadiansToVisualDegrees((entity as any).rotation).toFixed(2)} readOnly={isLocked} type="number" onChange={val => handleUpdateSingle(entity.id, { rotation: visualDegreesToWorldRadians(parseNumber(val, 0)) } as any)} /></PropertyRow>}
          <PropertyRow label={`Area (${len.unit}²)`}><PropertyInput value={len.formatArea(rectangleArea((entity as any).width, (entity as any).height))} readOnly /></PropertyRow>
          <PropertyRow label={unitLabel("Perimeter")}><PropertyInput value={len.format(rectanglePerimeter((entity as any).width, (entity as any).height))} readOnly /></PropertyRow>
        </>
      )}

      {entity.type === "circle" && (
        <>
          <PropertyRow label={unitLabel("Center X")}><PropertyInput value={len.format((entity as any).center.x)} readOnly={isLocked} type="number" onChange={val => handleUpdateSingle(entity.id, { center: { ...(entity as any).center, x: len.parse(val, (entity as any).center.x) } } as any)} /></PropertyRow>
          <PropertyRow label={unitLabel("Center Y")}><PropertyInput value={userY.format((entity as any).center.y)} readOnly={isLocked} type="number" onChange={val => handleUpdateSingle(entity.id, { center: { ...(entity as any).center, y: userY.parse(val, (entity as any).center.y) } } as any)} /></PropertyRow>
          <PropertyRow label={unitLabel("Radius")}><PropertyInput value={len.format((entity as any).radius)} readOnly={isLocked} type="number" onChange={val => { const r = len.parse(val, (entity as any).radius); if (r > 0) handleUpdateSingle(entity.id, { radius: r } as any); }} /></PropertyRow>
          <PropertyRow label={unitLabel("Diameter")}><PropertyInput value={len.format((entity as any).radius * 2)} readOnly /></PropertyRow>
          <PropertyRow label={`Area (${len.unit}²)`}><PropertyInput value={len.formatArea(circleArea((entity as any).radius))} readOnly /></PropertyRow>
          <PropertyRow label={unitLabel("Circumference")}><PropertyInput value={len.format(circleCircumference((entity as any).radius))} readOnly /></PropertyRow>
        </>
      )}

      {entity.type === "point" && (() => {
        const point = entity;
        const utm = modelToUtm(cad.modelDocument, point.position);
        return (
          <>
            <PropertyRow label="Name"><PropertyInput value={point.name ?? ""} readOnly={isLocked} onChange={val => handleUpdateSingle(point.id, { name: val === "" ? undefined : val } as any)} /></PropertyRow>
            <PropertyRow label="Code"><PropertyInput value={point.code ?? ""} readOnly={isLocked} onChange={val => handleUpdateSingle(point.id, { code: val === "" ? undefined : val } as any)} /></PropertyRow>
            {elevationRow(point.elevation)}
            <PropertyRow label={unitLabel("Position X")}>
              <PropertyInput value={len.format(point.position.x)} readOnly={isLocked} type="number" onChange={val => handleUpdateSingle(point.id, { position: { ...point.position, x: len.parse(val, point.position.x) } } as any)} />
            </PropertyRow>
            <PropertyRow label={unitLabel("Position Y")}>
              <PropertyInput value={userY.format(point.position.y)} readOnly={isLocked} type="number" onChange={val => handleUpdateSingle(point.id, { position: { ...point.position, y: userY.parse(val, point.position.y) } } as any)} />
            </PropertyRow>
            {utm !== null && (
              <>
                <PropertyRow label="Easting (m)"><PropertyInput value={utm.easting.toFixed(3)} readOnly /></PropertyRow>
                <PropertyRow label="Northing (m)"><PropertyInput value={utm.northing.toFixed(3)} readOnly /></PropertyRow>
              </>
            )}
            <PropertyRow label="Marker">
              <select value={point.marker ?? "cross"} disabled={isLocked} style={selectStyle(isLocked)} onChange={e => handleUpdateSingle(point.id, { marker: e.target.value } as any)}>
                <option value="cross">Cross (X)</option>
                <option value="plus">Plus (+)</option>
                <option value="dot">Dot</option>
                <option value="circle">Circle</option>
              </select>
            </PropertyRow>
            <PropertyRow label="Label">
              <select value={point.label ?? "none"} disabled={isLocked} style={selectStyle(isLocked)} onChange={e => handleUpdateSingle(point.id, { label: e.target.value } as any)}>
                <option value="none">None</option>
                <option value="name">Name</option>
                <option value="elevation">Elevation</option>
                <option value="both">Name and elevation</option>
              </select>
            </PropertyRow>
            <PropertyRow label={unitLabel("Label Height")}>
              <PropertyInput value={len.format(pointLabelHeight(cad.modelDocument, point))} readOnly={isLocked} type="number" onChange={val => { const h = len.parse(val, point.labelHeight ?? pointLabelHeight(cad.modelDocument, point)); if (h > 0) handleUpdateSingle(point.id, { labelHeight: h } as any); }} />
            </PropertyRow>
          </>
        );
      })()}

      {entity.type === "polyline" && (
        <>
          {elevationRow((entity as any).elevation)}
          <PropertyRow label="Closed">
            <select
              value={(entity as any).closed ? "true" : "false"}
              disabled={isLocked}
              style={{ width: '100%', background: isLocked ? 'transparent' : 'var(--cad-bg-dark)', color: 'var(--cad-text)', border: isLocked ? 'none' : '1px solid var(--cad-border)', fontSize: '11px', padding: '2px' }}
              onChange={e => handleUpdateSingle(entity.id, { closed: e.target.value === "true" } as any)}
            >
              <option value="false">Open</option>
              <option value="true">Closed</option>
            </select>
          </PropertyRow>
          <PropertyRow label="Vertex Count"><PropertyInput value={String((entity as any).points.length)} readOnly /></PropertyRow>
          <PropertyRow label={unitLabel("Length")}>
            <PropertyInput
              value={len.format(getPolylineLength({
                points: (entity as any).points,
                closed: (entity as any).closed
              }))}
              readOnly
            />
          </PropertyRow>
        </>
      )}

      {entity.type === "arc" && (() => {
        const arc = entity as ArcEntity;
        // Ângulos na convenção do AutoCAD: 0° = Leste, anti-horário, sempre do início ao fim no sentido anti-horário.
        const angles = arcVisualAngles(arc);
        const updateAngles = (visualStart: number, visualEnd: number) =>
          handleUpdateSingle(arc.id, arcAnglesFromVisual(arc.clockwise, visualStart, visualEnd) as any);
        return (
          <>
            <PropertyRow label={unitLabel("Center X")}><PropertyInput value={len.format(arc.center.x)} readOnly={isLocked} type="number" onChange={val => handleUpdateSingle(arc.id, { center: { ...arc.center, x: len.parse(val, arc.center.x) } } as any)} /></PropertyRow>
            <PropertyRow label={unitLabel("Center Y")}><PropertyInput value={userY.format(arc.center.y)} readOnly={isLocked} type="number" onChange={val => handleUpdateSingle(arc.id, { center: { ...arc.center, y: userY.parse(val, arc.center.y) } } as any)} /></PropertyRow>
            <PropertyRow label={unitLabel("Radius")}><PropertyInput value={len.format(arc.radius)} readOnly={isLocked} type="number" onChange={val => { const r = len.parse(val, arc.radius); if (r > 0) handleUpdateSingle(arc.id, { radius: r } as any); }} /></PropertyRow>
            <PropertyRow label="Start Angle (°)"><PropertyInput value={angles.start.toFixed(2)} readOnly={isLocked} type="number" onChange={val => updateAngles(parseNumber(val, angles.start), angles.end)} /></PropertyRow>
            <PropertyRow label="End Angle (°)"><PropertyInput value={angles.end.toFixed(2)} readOnly={isLocked} type="number" onChange={val => updateAngles(angles.start, parseNumber(val, angles.end))} /></PropertyRow>
            <PropertyRow label="Total Angle (°)"><PropertyInput value={angles.sweep.toFixed(2)} readOnly /></PropertyRow>
            <PropertyRow label={unitLabel("Arc Length")}><PropertyInput value={len.format(arc.radius * (angles.sweep * Math.PI) / 180)} readOnly /></PropertyRow>
          </>
        );
      })()}

      {entity.type === "ellipse" && (() => {
        const ellipse = normalizeEllipseAxes(entity as EllipseEntity);
        const isArc = ellipse.startAngle !== undefined && ellipse.endAngle !== undefined;
        const arcAngles = isArc
          ? ellipseArcVisualAngles({ radiusX: ellipse.radiusX, radiusY: ellipse.radiusY, startAngle: ellipse.startAngle!, endAngle: ellipse.endAngle! })
          : null;
        // Toda edição grava a geometria normalizada (eixo maior no X local), como o AutoCAD mantém a elipse.
        const update = (patch: Partial<EllipseEntity>) => {
          const next = normalizeEllipseAxes({ ...ellipse, ...patch });
          handleUpdateSingle(ellipse.id, {
            center: next.center,
            radiusX: next.radiusX,
            radiusY: next.radiusY,
            rotation: next.rotation,
            ...(next.startAngle !== undefined && next.endAngle !== undefined ? { startAngle: next.startAngle, endAngle: next.endAngle } : {})
          } as any);
        };
        const updateArcAngles = (visualStart: number, visualEnd: number) =>
          update(ellipseArcParamsFromVisual(ellipse.radiusX, ellipse.radiusY, visualStart, visualEnd));
        const length = ellipseArcLength({ ...ellipse, type: "ellipse" });
        return (
          <>
            <PropertyRow label="Kind"><PropertyInput value={isArc ? "Elliptical arc" : "Ellipse"} readOnly /></PropertyRow>
            <PropertyRow label={unitLabel("Center X")}><PropertyInput value={len.format(ellipse.center.x)} readOnly={isLocked} type="number" onChange={val => update({ center: { ...ellipse.center, x: len.parse(val, ellipse.center.x) } })} /></PropertyRow>
            <PropertyRow label={unitLabel("Center Y")}><PropertyInput value={userY.format(ellipse.center.y)} readOnly={isLocked} type="number" onChange={val => update({ center: { ...ellipse.center, y: userY.parse(val, ellipse.center.y) } })} /></PropertyRow>
            {/* Raio maior ao longo da rotação; se o novo maior ficar menor que o menor, os eixos trocam de papel. */}
            <PropertyRow label={unitLabel("Major Radius")}><PropertyInput value={len.format(ellipse.radiusX)} readOnly={isLocked} type="number" onChange={val => { const r = len.parse(val, ellipse.radiusX); if (r > 0) update({ radiusX: r }); }} /></PropertyRow>
            <PropertyRow label={unitLabel("Minor Radius")}><PropertyInput value={len.format(ellipse.radiusY)} readOnly={isLocked} type="number" onChange={val => { const r = len.parse(val, ellipse.radiusY); if (r > 0) update({ radiusY: r }); }} /></PropertyRow>
            <PropertyRow label="Radius Ratio"><PropertyInput value={(ellipse.radiusY / ellipse.radiusX).toFixed(4)} readOnly={isLocked} type="number" onChange={val => { const ratio = parseNumber(val, -1); if (ratio > 0 && ratio <= 1) update({ radiusY: ellipse.radiusX * ratio }); }} /></PropertyRow>
            <PropertyRow label="Rotation (°)"><PropertyInput value={worldRadiansToVisualDegrees(ellipse.rotation).toFixed(2)} readOnly={isLocked} type="number" onChange={val => update({ rotation: visualDegreesToWorldRadians(parseNumber(val, worldRadiansToVisualDegrees(ellipse.rotation))) })} /></PropertyRow>
            {arcAngles !== null && (
              <>
                {/* Ângulos reais medidos a partir do eixo maior, anti-horários, como no AutoCAD. */}
                <PropertyRow label="Start Angle (°)"><PropertyInput value={arcAngles.start.toFixed(2)} readOnly={isLocked} type="number" onChange={val => updateArcAngles(parseNumber(val, arcAngles.start), arcAngles.end)} /></PropertyRow>
                <PropertyRow label="End Angle (°)"><PropertyInput value={arcAngles.end.toFixed(2)} readOnly={isLocked} type="number" onChange={val => updateArcAngles(arcAngles.start, parseNumber(val, arcAngles.end))} /></PropertyRow>
                <PropertyRow label="Total Angle (°)"><PropertyInput value={arcAngles.sweep.toFixed(2)} readOnly /></PropertyRow>
                <PropertyRow label={unitLabel("Arc Length")}><PropertyInput value={len.format(length)} readOnly /></PropertyRow>
              </>
            )}
            {arcAngles === null && (
              <>
                <PropertyRow label={unitLabel("Perimeter")}><PropertyInput value={len.format(length)} readOnly /></PropertyRow>
                <PropertyRow label={`Area (${len.unit}²)`}><PropertyInput value={len.formatArea(Math.PI * ellipse.radiusX * ellipse.radiusY)} readOnly /></PropertyRow>
              </>
            )}
          </>
        );
      })()}

      {entity.type === "image" && (() => {
        const image = entity as ImageEntity;
        const definition = imageDefinitionOf(cad.modelDocument, image.imageId);
        const size = imageSize(image);
        // Brilho, contraste e fade vão de 0 a 100; o valor padrão (50, 50 e 0) não precisa ficar gravado.
        const setAdjustment = (key: "brightness" | "contrast" | "fade", fallback: number, defaultValue: number, val: string) => {
          const value = Math.min(100, Math.max(0, Math.round(parseNumber(val, fallback))));
          const { [key]: _removed, ...rest } = image;
          cad.executeCommand(new ReplaceEntityCommand(image, [value === defaultValue ? rest : { ...rest, [key]: value }], "Changes the display of an image."));
        };
        const replaceWith = (next: ImageEntity | null, description: string) => {
          if (next !== null) cad.executeCommand(new ReplaceEntityCommand(image, [next], description));
        };
        return (
          <>
            <PropertyRow label="Image"><PropertyInput value={definition?.name ?? image.imageId} readOnly /></PropertyRow>
            <PropertyRow label="File">
              <PropertyInput
                value={definition?.hash === undefined ? "sem arquivo" : `${definition.width ?? image.width} × ${definition.height ?? image.height} px`}
                readOnly
              />
            </PropertyRow>
            <PropertyRow label={unitLabel("Width")}><PropertyInput value={len.format(size.width)} readOnly={isLocked} type="number" onChange={val => replaceWith(resizeImageWidth(image, len.parse(val, size.width)), "Resizes an image.")} /></PropertyRow>
            <PropertyRow label={unitLabel("Height")}><PropertyInput value={len.format(size.height)} readOnly /></PropertyRow>
            <PropertyRow label="Rotation (°)">
              <PropertyInput
                value={String(Number(worldRadiansToVisualDegrees(imageRotation(image)).toFixed(4)))}
                readOnly={isLocked}
                type="number"
                onChange={val => {
                  const target = visualDegreesToWorldRadians(parseNumber(val, worldRadiansToVisualDegrees(imageRotation(image))));
                  replaceWith(rotateImageAboutInsertion(image, target - imageRotation(image)), "Rotates an image.");
                }}
              />
            </PropertyRow>
            <PropertyRow label="Brightness (0–100)"><PropertyInput value={String(image.brightness ?? 50)} readOnly={isLocked} type="number" onChange={val => setAdjustment("brightness", image.brightness ?? 50, 50, val)} /></PropertyRow>
            <PropertyRow label="Contrast (0–100)"><PropertyInput value={String(image.contrast ?? 50)} readOnly={isLocked} type="number" onChange={val => setAdjustment("contrast", image.contrast ?? 50, 50, val)} /></PropertyRow>
            <PropertyRow label="Fade (0–100)"><PropertyInput value={String(image.fade ?? 0)} readOnly={isLocked} type="number" onChange={val => setAdjustment("fade", image.fade ?? 0, 0, val)} /></PropertyRow>
            <PropertyRow label="Frame">
              <select
                value={image.showFrame === false ? "hidden" : "visible"}
                disabled={isLocked}
                style={selectStyle(isLocked)}
                onChange={e => {
                  const { showFrame: _removed, ...rest } = image;
                  cad.executeCommand(new ReplaceEntityCommand(image, [e.target.value === "hidden" ? { ...rest, showFrame: false } : rest], "Shows or hides the frame of an image."));
                }}
              >
                <option value="visible">Visible</option>
                <option value="hidden">Hidden</option>
              </select>
            </PropertyRow>
            <PropertyRow label="Clip">
              {image.clip === undefined ? (
                <PropertyInput value="None" readOnly />
              ) : (
                <button
                  type="button"
                  disabled={isLocked}
                  style={{ width: '100%', padding: '3px', fontSize: '11px' }}
                  title="Remove o recorte e mostra a imagem inteira"
                  onClick={() => {
                    const { clip: _removed, ...rest } = image;
                    cad.executeCommand(new ReplaceEntityCommand(image, [rest], "Removes the clip of an image."));
                  }}
                >
                  {image.clip.length} vértices — remover
                </button>
              )}
            </PropertyRow>
          </>
        );
      })()}

      {entity.type === "hatch" && (() => {
        const hatch = entity as HatchEntity;
        // Trocar o preenchimento ou o padrão grava só o que muda; o contorno nunca é tocado.
        const updatePattern = (patch: Partial<NonNullable<HatchEntity["pattern"]>>) => {
          const current = hatch.pattern ?? { name: HATCH_PATTERNS[0]!.name, scale: 1, angle: 0 };
          const { families: _families, ...rest } = current;
          // Escolher outro padrão da biblioteca descarta famílias próprias (vindas de um DXF), que valiam só para o antigo.
          const next = patch.name !== undefined && patch.name !== current.name ? { ...rest, ...patch } : { ...current, ...patch };
          handleUpdateSingle(hatch.id, { pattern: next } as any);
        };
        const libraryNames = HATCH_PATTERNS.map(item => item.name);
        const custom = hatch.pattern !== undefined && !libraryNames.includes(hatch.pattern.name);
        return (
          <>
            <PropertyRow label="Fill">
              <select
                value={hatch.fill}
                disabled={isLocked}
                style={selectStyle(isLocked)}
                onChange={e => {
                  const fill = e.target.value as "solid" | "pattern";
                  handleUpdateSingle(hatch.id, (fill === "solid" ? { fill } : { fill, pattern: hatch.pattern ?? { name: HATCH_PATTERNS[0]!.name, scale: 1, angle: 0 } }) as any);
                }}
              >
                <option value="pattern">Pattern</option>
                <option value="solid">Solid</option>
              </select>
            </PropertyRow>
            {hatch.fill === "pattern" && hatch.pattern !== undefined && (
              <>
                <PropertyRow label="Pattern">
                  <select value={hatch.pattern.name} disabled={isLocked} style={selectStyle(isLocked)} onChange={e => updatePattern({ name: e.target.value })}>
                    {custom && <option value={hatch.pattern.name}>{hatch.pattern.name}</option>}
                    {HATCH_PATTERNS.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
                  </select>
                </PropertyRow>
                <PropertyRow label="Scale"><PropertyInput value={String(hatch.pattern.scale)} readOnly={isLocked} type="number" onChange={val => { const scale = parseNumber(val, hatch.pattern!.scale); if (scale > 0) updatePattern({ scale }); }} /></PropertyRow>
                <PropertyRow label="Angle (°)"><PropertyInput value={String(Number(hatch.pattern.angle.toFixed(4)))} readOnly={isLocked} type="number" onChange={val => updatePattern({ angle: parseNumber(val, hatch.pattern!.angle) })} /></PropertyRow>
              </>
            )}
            <PropertyRow label="Islands">
              <select
                value={hatch.islands ?? "normal"}
                disabled={isLocked}
                style={selectStyle(isLocked)}
                onChange={e => handleUpdateSingle(hatch.id, { islands: e.target.value === "normal" ? undefined : e.target.value } as any)}
              >
                <option value="normal">Normal</option>
                <option value="outer">Outer</option>
                <option value="ignore">Ignore</option>
              </select>
            </PropertyRow>
            <PropertyRow label="Loops"><PropertyInput value={`${hatch.loops.length} (${hatchFillLoopIndexes(hatch).length} filled)`} readOnly /></PropertyRow>
            <PropertyRow label={`Area (${len.unit}²)`}><PropertyInput value={len.formatArea(hatchArea(hatch))} readOnly /></PropertyRow>
          </>
        );
      })()}

      {entity.type === "spline" && (() => {
        const spline = entity as SplineEntity;
        const canRefit = spline.fitPoints !== undefined && spline.fitPoints.length >= (spline.closed ? 2 : 3);
        return (
          <>
            {elevationRow(spline.elevation)}
            <PropertyRow label="Method">
              {/* Como no AutoCAD, a spline por pontos de ajuste pode virar por vértices de controle (grips nas alças); o inverso não existe. */}
              <select
                value={spline.fitPoints !== undefined ? "fit" : "cv"}
                disabled={isLocked || spline.fitPoints === undefined}
                style={selectStyle(isLocked || spline.fitPoints === undefined)}
                onChange={e => {
                  if (e.target.value !== "cv") return;
                  const { fitPoints: _fitPoints, ...controlOnly } = spline;
                  cad.executeCommand(new ReplaceEntityCommand(spline, [controlOnly], "Converts a spline to control vertices."));
                }}
              >
                <option value="fit">Fit points</option>
                <option value="cv">Control vertices</option>
              </select>
            </PropertyRow>
            <PropertyRow label="Degree"><PropertyInput value="3" readOnly /></PropertyRow>
            <PropertyRow label="Closed">
              {/* Fechar/abrir recalcula a curva pelos pontos de ajuste; sem eles (spline importada/aparada) é só leitura. */}
              <select
                value={spline.closed ? "true" : "false"}
                disabled={isLocked || !canRefit}
                style={selectStyle(isLocked || !canRefit)}
                onChange={e => {
                  const closed = e.target.value === "true";
                  handleUpdateSingle(spline.id, { closed, controlPoints: fitPointsToBezierChain(spline.fitPoints!, closed) } as any);
                }}
              >
                <option value="false">Open</option>
                <option value="true">Closed</option>
              </select>
            </PropertyRow>
            <PropertyRow label="Fit Points"><PropertyInput value={String(spline.fitPoints?.length ?? 0)} readOnly /></PropertyRow>
            <PropertyRow label="Control Points"><PropertyInput value={String(spline.controlPoints.length)} readOnly /></PropertyRow>
            <PropertyRow label={unitLabel("Length")}><PropertyInput value={len.format(bezierChainLength(spline.controlPoints))} readOnly /></PropertyRow>
            {!spline.closed && (
              <>
                <PropertyRow label={unitLabel("Start X")}><PropertyInput value={len.format(spline.controlPoints[0]!.x)} readOnly /></PropertyRow>
                <PropertyRow label={unitLabel("Start Y")}><PropertyInput value={userY.format(spline.controlPoints[0]!.y)} readOnly /></PropertyRow>
                <PropertyRow label={unitLabel("End X")}><PropertyInput value={len.format(spline.controlPoints.at(-1)!.x)} readOnly /></PropertyRow>
                <PropertyRow label={unitLabel("End Y")}><PropertyInput value={userY.format(spline.controlPoints.at(-1)!.y)} readOnly /></PropertyRow>
              </>
            )}
          </>
        );
      })()}

      {entity.type === "block" && (() => {
        const reference = entity as BlockReferenceEntity;
        const definition = findBlockDefinition(cad.document.blocks, reference.blockName);
        const xref = findXrefByName(cad.modelDocument, reference.blockName);
        const scale = blockReferenceScale(reference);
        const update = (patch: Partial<BlockReferenceEntity>) => handleUpdateSingle(reference.id, patch as any);
        // Escala zero degeneraria a geometria: o valor digitado inválido mantém o atual.
        const parseScale = (val: string, current: number) => {
          const value = parseNumber(val, current);
          return value === 0 ? current : value;
        };
        return (
          <>
            <PropertyRow label="Block"><PropertyInput value={reference.blockName} readOnly /></PropertyRow>
            <PropertyRow label="Objects"><PropertyInput value={definition === undefined ? "Definition not found" : String(definition.entities.length)} readOnly /></PropertyRow>
            {xref !== undefined && (
              <>
                <PropertyRow label="Referência externa"><PropertyInput value={xref.source.kind === "cloud" ? `Nuvem: ${xref.source.name}${xref.source.commitId === undefined ? "" : " (versão fixa)"}` : `Arquivo: ${xref.source.fileName}`} readOnly /></PropertyRow>
                <PropertyRow label="Estado"><PropertyInput value={xrefStatusText(cad.xrefInfos.get(xref.id)?.status, xref.unloaded === true)} readOnly /></PropertyRow>
              </>
            )}
            {reference.clip !== undefined && (
              <PropertyRow label="Recorte (XCLIP)">
                <label className="cad-dialog-check" style={{ margin: 0 }}>
                  <input type="checkbox" aria-label="Recorte ligado" disabled={isLocked} checked={reference.clipOff !== true} onChange={(event) => update({ clipOff: !event.target.checked })} />
                  <span>{reference.clipOff === true ? "Desligado" : "Ligado"} ({reference.clip.length} vértices; XCLIP → E apaga)</span>
                </label>
              </PropertyRow>
            )}
            <PropertyRow label={unitLabel("Position X")}><PropertyInput value={len.format(reference.position.x)} readOnly={isLocked} type="number" onChange={val => update({ position: { ...reference.position, x: len.parse(val, reference.position.x) } })} /></PropertyRow>
            <PropertyRow label={unitLabel("Position Y")}><PropertyInput value={userY.format(reference.position.y)} readOnly={isLocked} type="number" onChange={val => update({ position: { ...reference.position, y: userY.parse(val, reference.position.y) } })} /></PropertyRow>
            <PropertyRow label="Rotation (°)"><PropertyInput value={worldRadiansToVisualDegrees(reference.rotation ?? 0).toFixed(2)} readOnly={isLocked} type="number" onChange={val => update({ rotation: visualDegreesToWorldRadians(parseNumber(val, worldRadiansToVisualDegrees(reference.rotation ?? 0))) })} /></PropertyRow>
            <PropertyRow label="Scale X"><PropertyInput value={scale.x} readOnly={isLocked} type="number" onChange={val => update({ scaleX: parseScale(val, scale.x) })} /></PropertyRow>
            <PropertyRow label="Scale Y"><PropertyInput value={scale.y} readOnly={isLocked} type="number" onChange={val => update({ scaleY: parseScale(val, scale.y) })} /></PropertyRow>
            {referenceAttributes(cad.document.blocks, reference).map(({ definition: attdef, stored, value }) => {
              const { tag, constant, multiline } = attdef.attribute;
              const setValue = (next: string) => update({ attributes: { ...reference.attributes, [tag]: { ...stored, value: next } } });
              return (
                <PropertyRow key={`${reference.id}-${tag}`} label={tag}>
                  {multiline === true && constant !== true
                    ? <PropertyTextArea value={value} readOnly={isLocked} allowEmpty onChange={setValue} />
                    : <PropertyInput value={value} readOnly={isLocked || constant === true} onChange={setValue} />}
                </PropertyRow>
              );
            })}
            {referenceAttributes(cad.document.blocks, reference).length > 0 && !isLocked && (
              <div style={{ padding: 8 }}>
                <button type="button" className="cad-cloud-btn" onClick={() => cad.openAttributeEditor(reference.id)}>Editar atributos…</button>
              </div>
            )}
          </>
        );
      })()}

      {entity.type === "text" && (() => {
        const text = entity as TextEntity;
        return (
          <>
            {text.attribute === undefined ? (
              <PropertyRow label="Contents">
                <PropertyTextArea value={text.content} readOnly={isLocked} onChange={val => handleUpdateSingle(text.id, { content: val } as any)} />
              </PropertyRow>
            ) : (
              <>
                <PropertyRow label="Tag"><PropertyInput value={text.attribute.tag} readOnly /></PropertyRow>
                <PropertyRow label="Prompt"><PropertyInput value={text.attribute.prompt ?? ""} readOnly /></PropertyRow>
                <PropertyRow label="Default"><PropertyInput value={text.attribute.defaultValue} readOnly /></PropertyRow>
                {!isLocked && (
                  <div style={{ padding: 8 }}>
                    <button type="button" className="cad-cloud-btn" onClick={() => cad.openAttributeEditor(text.id)}>Editar atributo…</button>
                  </div>
                )}
              </>
            )}
            <PropertyRow label={unitLabel("Height")}>
              <PropertyInput value={len.format(text.height)} readOnly={isLocked} type="number" onChange={val => { const h = len.parse(val, text.height); if (h > 0) handleUpdateSingle(text.id, { height: h } as any); }} />
            </PropertyRow>
            <PropertyRow label="Rotation (°)">
              <PropertyInput value={worldRadiansToVisualDegrees(text.rotation ?? 0).toFixed(2)} readOnly={isLocked} type="number" onChange={val => handleUpdateSingle(text.id, { rotation: visualDegreesToWorldRadians(parseNumber(val, 0)) } as any)} />
            </PropertyRow>
            <PropertyRow label={unitLabel("Position X")}>
              <PropertyInput value={len.format(text.position.x)} readOnly={isLocked} type="number" onChange={val => handleUpdateSingle(text.id, { position: { ...text.position, x: len.parse(val, text.position.x) } } as any)} />
            </PropertyRow>
            <PropertyRow label={unitLabel("Position Y")}>
              <PropertyInput value={userY.format(text.position.y)} readOnly={isLocked} type="number" onChange={val => handleUpdateSingle(text.id, { position: { ...text.position, y: userY.parse(val, text.position.y) } } as any)} />
            </PropertyRow>
            <PropertyRow label="Justify">
              <select value={text.horizontalAlign ?? "left"} disabled={isLocked} style={selectStyle(isLocked)} onChange={e => handleUpdateSingle(text.id, { horizontalAlign: e.target.value } as any)}>
                <option value="left">Left</option>
                <option value="center">Center</option>
                <option value="right">Right</option>
              </select>
            </PropertyRow>
            <PropertyRow label="Vertical">
              <select value={text.verticalAlign ?? "baseline"} disabled={isLocked} style={selectStyle(isLocked)} onChange={e => handleUpdateSingle(text.id, { verticalAlign: e.target.value } as any)}>
                <option value="baseline">Baseline</option>
                <option value="bottom">Bottom</option>
                <option value="middle">Middle</option>
                <option value="top">Top</option>
              </select>
            </PropertyRow>
            <PropertyRow label="Font">
              <select value={text.fontFamily ?? ""} disabled={isLocked} style={selectStyle(isLocked)} onChange={e => handleUpdateSingle(text.id, { fontFamily: e.target.value === "" ? undefined : e.target.value } as any)}>
                {TEXT_FONT_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                {text.fontFamily !== undefined && !TEXT_FONT_OPTIONS.some(option => option.value === text.fontFamily) && <option value={text.fontFamily}>{text.fontFamily}</option>}
              </select>
            </PropertyRow>
            <PropertyRow label="Style">
              <div style={{ display: 'flex', gap: '8px', fontSize: '11px' }}>
                <label><input type="checkbox" checked={text.bold === true} disabled={isLocked} onChange={e => handleUpdateSingle(text.id, { bold: e.target.checked ? true : undefined } as any)} /> Bold</label>
                <label><input type="checkbox" checked={text.italic === true} disabled={isLocked} onChange={e => handleUpdateSingle(text.id, { italic: e.target.checked ? true : undefined } as any)} /> Italic</label>
                <label><input type="checkbox" checked={text.underline === true} disabled={isLocked} onChange={e => handleUpdateSingle(text.id, { underline: e.target.checked ? true : undefined } as any)} /> Underline</label>
              </div>
            </PropertyRow>
            {/* Distância entre as linhas em múltiplos da altura (1,4 é o padrão do editor). */}
            {text.content.includes("\n") && (
              <PropertyRow label="Line Spacing"><PropertyInput value={String(Math.round((text.lineSpacing ?? 1.4) * 1000) / 1000)} readOnly={isLocked} type="number" onChange={val => { const spacing = parseNumber(val, text.lineSpacing ?? 1.4); if (spacing > 0) handleUpdateSingle(text.id, { lineSpacing: spacing === 1.4 ? undefined : spacing } as any); }} /></PropertyRow>
            )}
            <PropertyRow label="Width Factor"><PropertyInput value={String(text.widthFactor ?? 1)} readOnly={isLocked} type="number" onChange={val => { const factor = parseNumber(val, text.widthFactor ?? 1); if (factor > 0) handleUpdateSingle(text.id, { widthFactor: factor === 1 ? undefined : factor } as any); }} /></PropertyRow>
            {/* Inclinação das letras como no AutoCAD: positivo para a direita, entre -85° e 85°. */}
            <PropertyRow label="Oblique (°)"><PropertyInput value={String(text.oblique ?? 0)} readOnly={isLocked} type="number" onChange={val => { const angle = parseNumber(val, text.oblique ?? 0); if (Math.abs(angle) <= 85) handleUpdateSingle(text.id, { oblique: angle === 0 ? undefined : angle } as any); }} /></PropertyRow>
          </>
        );
      })()}

      {entity.type === "dimension" && (
        <>
          <PropertyRow label="Dimension Type"><PropertyInput value={(entity as any).dimensionType} readOnly /></PropertyRow>
          <PropertyRow label="Style">
            <select
              value={(entity as any).dimensionStyleId || "dimstyle_standard"}
              disabled={isLocked}
              style={{ width: '100%', background: isLocked ? 'transparent' : 'var(--cad-bg-dark)', color: 'var(--cad-text)', border: isLocked ? 'none' : '1px solid var(--cad-border)', fontSize: '11px', padding: '2px' }}
              onChange={e => handleUpdateSingle(entity.id, { dimensionStyleId: e.target.value } as any)}
            >
              {(cad.document.dimensionStyles || []).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </PropertyRow>
          <PropertyRow label="Text Override">
            <PropertyInput 
              value={(entity as any).textOverride || ""} 
              readOnly={isLocked} 
              onChange={val => handleUpdateSingle(entity.id, { textOverride: val } as any)} 
            />
          </PropertyRow>
          <PropertyRow label="Measured Value">
            <PropertyInput 
              value={
                (() => {
                  const def = (entity as any).definition;
                  const resolvedStyle = resolveDimensionStyle(cad.document, entity as any);
                  let val = 0;
                  if ((entity as any).dimensionType === "radius") {
                    val = def.radius;
                  } else if ((entity as any).dimensionType === "diameter") {
                    val = def.radius * 2;
                  } else if ((entity as any).dimensionType === "linear" && def.orientation === "horizontal") {
                    val = Math.abs(def.secondPoint.x - def.firstPoint.x);
                  } else if ((entity as any).dimensionType === "linear" && def.orientation === "vertical") {
                    val = Math.abs(def.secondPoint.y - def.firstPoint.y);
                  } else if ((entity as any).dimensionType === "angular") {
                    const geom = buildAngularDimensionGeometry(def, resolvedStyle);
                    return geom.formattedText;
                  } else {
                    val = lineLength(def.firstPoint, def.secondPoint);
                  }
                  return formatMeasurement(val * (resolvedStyle.linearFactor ?? 1), cad.document.units, cad.document.displayUnit || cad.document.units, resolvedStyle.precision);
                })()
              } 
              readOnly 
            />
          </PropertyRow>
          <div style={{ padding: '8px', background: '#18181b', fontSize: '12px', fontWeight: 600, borderBottom: '1px solid var(--cad-border)', borderTop: '1px solid var(--cad-border)', display: 'flex', justifyContent: 'space-between' }}>
            <span>Style Overrides</span>
            {Object.keys((entity as any).styleOverride || {}).length > 0 && (
              <button onClick={() => handleUpdateSingle(entity.id, { styleOverride: {} } as any)} style={{ background: 'transparent', border: 'none', color: 'var(--cad-primary)', cursor: 'pointer', fontSize: '10px' }}>Clear</button>
            )}
          </div>
          <PropertyRow label="Precision">
            <PropertyInput 
              type="number"
              value={(entity as any).styleOverride?.precision ?? resolveDimensionStyle(cad.document, entity as any).precision} 
              readOnly={isLocked}
              onChange={val => handleUpdateSingle(entity.id, { styleOverride: { ...(entity as any).styleOverride, precision: parseNumber(val, 2) } } as any)} 
            />
          </PropertyRow>
          <PropertyRow label="Scale Factor">
            <PropertyInput
              type="number"
              value={(entity as any).styleOverride?.linearFactor ?? resolveDimensionStyle(cad.document, entity as any).linearFactor ?? 1}
              readOnly={isLocked}
              onChange={val => {
                const factor = parseNumber(val, 1);
                handleUpdateSingle(entity.id, { styleOverride: { ...(entity as any).styleOverride, linearFactor: factor > 0 ? factor : 1 } } as any);
              }}
            />
          </PropertyRow>
          <PropertyRow label="Unit Suffix">
            <PropertyInput 
              value={(entity as any).styleOverride?.unitSuffix ?? resolveDimensionStyle(cad.document, entity as any).unitSuffix} 
              readOnly={isLocked}
              onChange={val => handleUpdateSingle(entity.id, { styleOverride: { ...(entity as any).styleOverride, unitSuffix: val } } as any)} 
            />
          </PropertyRow>
          <PropertyRow label="Arrow Type">
            <select
              value={(entity as any).styleOverride?.arrowType ?? resolveDimensionStyle(cad.document, entity as any).arrowType}
              disabled={isLocked}
              className="w-full bg-cad-bg dark:bg-[#1A1D20] text-cad-text text-sm rounded border border-cad-border px-2 py-1 focus:outline-none focus:border-cad-primary transition-colors"
              onChange={e => handleUpdateSingle(entity.id, { styleOverride: { ...(entity as any).styleOverride, arrowType: e.target.value } } as any)}
            >
              {DIMENSION_ARROW_TYPES.map(type => <option key={type} value={type}>{ARROW_TYPE_LABELS[type]}</option>)}
            </select>
          </PropertyRow>
          <PropertyRow label={unitLabel("Arrow Size")}>
            <PropertyInput
              type="number"
              value={len.format((entity as any).styleOverride?.arrowSize ?? resolveDimensionStyle(cad.document, entity as any).arrowSize)}
              readOnly={isLocked}
              onChange={val => { const size = len.parse(val, -1); if (size > 0) handleUpdateSingle(entity.id, { styleOverride: { ...(entity as any).styleOverride, arrowSize: size } } as any); }}
            />
          </PropertyRow>
          <PropertyRow label={unitLabel("Text Height")}>
            <PropertyInput
              type="number"
              value={len.format((entity as any).styleOverride?.textHeight ?? resolveDimensionStyle(cad.document, entity as any).textHeight)}
              readOnly={isLocked}
              onChange={val => { const height = len.parse(val, -1); if (height > 0) handleUpdateSingle(entity.id, { styleOverride: { ...(entity as any).styleOverride, textHeight: height } } as any); }}
            />
          </PropertyRow>
          <PropertyRow label="Color">
            <input
              type="color"
              value={(entity as any).styleOverride?.color ?? resolveDimensionStyle(cad.document, entity as any).color ?? "#ffffff"}
              disabled={isLocked}
              onChange={e => handleUpdateSingle(entity.id, { styleOverride: { ...(entity as any).styleOverride, color: e.target.value } } as any)}
              style={{ width: '100%', height: '20px', padding: 0, border: 'none', background: 'transparent' }}
            />
          </PropertyRow>
          <PropertyRow label="Text Color">
            <input
              type="color"
              value={(entity as any).styleOverride?.textColor ?? resolveDimensionStyle(cad.document, entity as any).textColor ?? resolveDimensionStyle(cad.document, entity as any).color ?? "#ffffff"}
              disabled={isLocked}
              onChange={e => handleUpdateSingle(entity.id, { styleOverride: { ...(entity as any).styleOverride, textColor: e.target.value } } as any)}
              style={{ width: '100%', height: '20px', padding: 0, border: 'none', background: 'transparent' }}
            />
          </PropertyRow>
          <PropertyRow label="Line Color">
            <input
              type="color"
              value={(entity as any).styleOverride?.lineColor ?? resolveDimensionStyle(cad.document, entity as any).lineColor ?? resolveDimensionStyle(cad.document, entity as any).color ?? "#ffffff"}
              disabled={isLocked}
              onChange={e => handleUpdateSingle(entity.id, { styleOverride: { ...(entity as any).styleOverride, lineColor: e.target.value } } as any)}
              style={{ width: '100%', height: '20px', padding: 0, border: 'none', background: 'transparent' }}
            />
          </PropertyRow>
        </>
      )}
    </div>
  );
}


// Propriedades da janela (viewport) de um layout: escala e enquadramento do modelo, trava e camadas congeladas.
// O retângulo está em mm de papel (unidade do layout); o centro é um ponto do modelo, na unidade de trabalho dele.
function ViewportProperties({ cad, viewport, locked, onUpdate }: { cad: CadStore; viewport: ViewportEntity; locked: boolean; onUpdate: (patch: Partial<ViewportEntity>) => void }) {
  const paper = workingLengthFormat(cad.document);
  const model = workingLengthFormat(cad.modelDocument);
  const frozen = new Set(viewport.frozenLayerIds ?? []);
  const label = viewportScaleLabel(viewport.scale);
  const isStandard = VIEWPORT_STANDARD_SCALES.some((scale) => scale.label === label);
  const readOnly = locked || viewport.locked === true;
  const [custom, setCustom] = useState(false);

  const clipped = isClippedViewport(viewport);
  const twistDegrees = worldRadiansToVisualDegrees(viewport.twist ?? 0);

  const fit = () => {
    const bounds = documentBoundingBox(cad.modelDocument);

    if (bounds === null) {
      return;
    }

    // O ajuste considera o giro da vista e, na janela poligonal, o contorno (o cálculo mora no kernel).
    onUpdate(fitViewportToBounds(viewport, bounds, cad.modelDocument.units));
  };

  // Giro da vista em graus, positivo anti-horário na tela como no AutoCAD; zero tira o campo do desenho.
  const setTwist = (text: string) => {
    const degrees = Number(text.replace(",", "."));

    if (!Number.isFinite(degrees)) {
      return;
    }

    const radians = ((visualDegreesToWorldRadians(degrees) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    const { twist: _twist, ...rest } = viewport;
    const near = Math.min(radians, Math.PI * 2 - radians) < 1e-9;
    cad.executeCommand(new ReplaceEntityCommand(viewport, [near ? rest : { ...rest, twist: radians }], "Changes the view twist of a layout viewport."));
  };

  return (
    <>
      <PropertyRow label="Escala">
        <select
          aria-label="Escala da janela"
          disabled={readOnly}
          value={custom || !isStandard ? "custom" : label}
          onChange={(event) => {
            if (event.target.value === "custom") {
              setCustom(true);
              return;
            }

            setCustom(false);
            const ratio = parseViewportScale(event.target.value);

            if (ratio !== null) {
              onUpdate({ scale: ratio });
            }
          }}
          style={{ width: '100%', background: 'var(--cad-bg-dark)', color: 'var(--cad-text)', border: '1px solid var(--cad-border)', fontSize: '11px', padding: '2px' }}
        >
          {VIEWPORT_STANDARD_SCALES.map((scale) => <option key={scale.label} value={scale.label}>{scale.label}</option>)}
          <option value="custom">{isStandard ? "Personalizada…" : `Personalizada (${label})`}</option>
        </select>
      </PropertyRow>
      {(custom || !isStandard) && (
        <PropertyRow label="Escala (n:m)"><PropertyInput value={label} readOnly={readOnly} onChange={(text) => { const ratio = parseViewportScale(text); if (ratio !== null) onUpdate({ scale: ratio }); }} /></PropertyRow>
      )}
      <PropertyRow label={`Centro X (${model.unit})`}><PropertyInput value={model.format(viewport.center.x)} readOnly={readOnly} type="number" onChange={(text) => onUpdate({ center: { ...viewport.center, x: model.parse(text, viewport.center.x) } })} /></PropertyRow>
      <PropertyRow label={`Centro Y (${model.unit})`}><PropertyInput value={model.format(viewport.center.y === 0 ? 0 : -viewport.center.y)} readOnly={readOnly} type="number" onChange={(text) => { const y = model.parse(text, viewport.center.y === 0 ? 0 : -viewport.center.y); onUpdate({ center: { ...viewport.center, y: y === 0 ? 0 : -y } }); }} /></PropertyRow>
      <PropertyRow label="Giro da vista (°)"><PropertyInput value={twistDegrees.toFixed(2)} readOnly={readOnly} type="number" onChange={setTwist} /></PropertyRow>
      <PropertyRow label="Forma">
        <span style={{ fontSize: '11px' }}>{clipped ? `Poligonal (${viewport.clip!.length} vértices)` : "Retangular"}</span>
      </PropertyRow>
      {/* Na janela poligonal a caixa é consequência do contorno: mexer nela sem o contorno o desfaria, então só se lê. */}
      <PropertyRow label="X (mm)"><PropertyInput value={paper.format(viewport.x)} type="number" readOnly={clipped} onChange={(text) => onUpdate({ x: paper.parse(text, viewport.x) })} /></PropertyRow>
      <PropertyRow label="Y (mm)"><PropertyInput value={paper.format(viewport.y)} type="number" readOnly={clipped} onChange={(text) => onUpdate({ y: paper.parse(text, viewport.y) })} /></PropertyRow>
      <PropertyRow label="Largura (mm)"><PropertyInput value={paper.format(viewport.width)} type="number" readOnly={clipped} onChange={(text) => { const width = paper.parse(text, viewport.width); if (width >= 1) onUpdate({ width }); }} /></PropertyRow>
      <PropertyRow label="Altura (mm)"><PropertyInput value={paper.format(viewport.height)} type="number" readOnly={clipped} onChange={(text) => { const height = paper.parse(text, viewport.height); if (height >= 1) onUpdate({ height }); }} /></PropertyRow>
      <PropertyRow label="Travada">
        <input type="checkbox" aria-label="Janela travada" checked={viewport.locked === true} onChange={(event) => onUpdate({ locked: event.target.checked })} />
      </PropertyRow>
      <PropertyRow label="Moldura">
        <input type="checkbox" aria-label="Mostrar a moldura da janela" checked={viewport.showFrame !== false} onChange={(event) => onUpdate({ showFrame: event.target.checked })} />
      </PropertyRow>
      <div style={{ padding: '4px 8px', fontSize: '11px', color: 'var(--cad-text-muted)' }}>Camadas congeladas nesta janela</div>
      <div style={{ padding: '0 8px 6px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
        {cad.document.layers.map((layer) => (
          <label key={layer.id} style={{ fontSize: '11px', display: 'flex', gap: '6px', alignItems: 'center' }}>
            <input
              type="checkbox"
              aria-label={`Congelar ${layer.name} na janela`}
              checked={frozen.has(layer.id)}
              onChange={(event) => {
                const next = new Set(frozen);
                if (event.target.checked) next.add(layer.id); else next.delete(layer.id);
                onUpdate({ frozenLayerIds: [...next] });
              }}
            />
            {layer.name}
          </label>
        ))}
      </div>
      <div style={{ display: 'flex', gap: '6px', padding: '6px 8px' }}>
        <button type="button" className="cad-cloud-btn" disabled={readOnly || cad.modelDocument.entities.length === 0} onClick={fit} title="Escolhe a maior escala padrão em que o modelo cabe e o centraliza">Ajustar à extensão</button>
        <button type="button" className="cad-cloud-btn" onClick={() => cad.goToViewportModel(viewport)} title="Abre o Modelo enquadrando o que esta janela mostra">Ir ao modelo</button>
      </div>
      {clipped && (
        <div style={{ display: 'flex', gap: '6px', padding: '0 8px 6px' }}>
          <button
            type="button"
            className="cad-cloud-btn"
            disabled={readOnly}
            onClick={() => cad.executeCommand(new ReplaceEntityCommand(viewport, [viewportToRectangle(viewport)], "Turns a polygonal layout viewport back into a rectangle."))}
            title="A janela volta a ser o retângulo da caixa do contorno; a vista não muda"
          >
            Voltar a retângulo
          </button>
        </div>
      )}
    </>
  );
}
