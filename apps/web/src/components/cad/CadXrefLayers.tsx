import {
  LINE_TYPES,
  NBR_LINE_WIDTHS_MM,
  SetXrefLayerOverrideCommand,
  millimetersToThickness,
  thicknessToMillimeters,
  xrefLayersOf,
  type CadLayer,
  type CadXrefDefinition,
  type LineType,
  type XrefLayerOverride
} from "@cad-web/cad-core";
import { Eye, EyeOff, RotateCcw } from "lucide-react";
import type { CSSProperties } from "react";
import type { CadStore } from "../../state/useCadStore";

const SELECT_STYLE: CSSProperties = { flex: "0 0 auto", width: 96, background: "var(--cad-bg-dark)", color: "var(--cad-text)", border: "1px solid var(--cad-border)", fontSize: "10px", padding: "1px", borderRadius: "3px" };
const ICON_BUTTON: CSSProperties = { background: "transparent", border: "none", cursor: "pointer", padding: "2px", display: "flex", alignItems: "center" };

// Tira o que a mudança deixou igual ao padrão (sem chaves vazias) para o comando poder remover o ajuste.
function cleaned(override: XrefLayerOverride): XrefLayerOverride | null {
  const entries = Object.entries(override).filter(([, value]) => value !== undefined);

  return entries.length === 0 ? null : (Object.fromEntries(entries) as XrefLayerOverride);
}

function XrefLayerRow({ cad, xref, layer, canEdit }: Readonly<{ cad: CadStore; xref: CadXrefDefinition; layer: CadLayer; canEdit: boolean }>) {
  const sourceLayerId = layer.xref!.layerId;
  const override = xref.layerOverrides?.[sourceLayerId];
  // Oculta pela origem (não por este desenho): a referência não pode mostrar o que a origem esconde.
  const hiddenBySource = !layer.visible && override?.visible !== false;
  const apply = (next: XrefLayerOverride) => cad.executeCommand(new SetXrefLayerOverrideCommand(xref.id, sourceLayerId, cleaned(next)));
  const shortName = layer.name.startsWith(`${xref.name}|`) ? layer.name.slice(xref.name.length + 1) : layer.name;

  return (
    <div data-testid={`xref-layer-${layer.name}`} style={{ display: "flex", alignItems: "center", gap: "4px 8px", flexWrap: "wrap", padding: "4px 6px", marginBottom: "2px" }}>
      <input
        type="color"
        value={layer.color}
        disabled={!canEdit}
        onChange={(event) => apply({ ...override, color: event.target.value })}
        style={{ width: "16px", height: "16px", padding: 0, border: "none", cursor: "pointer", background: "transparent" }}
        title="Cor desta camada neste desenho (a origem não muda)"
      />
      <span title={layer.name} style={{ flex: "1 1 90px", minWidth: 0, fontSize: "12px", color: "var(--cad-text)", opacity: layer.visible ? 1 : 0.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{shortName}</span>
      <button
        type="button"
        disabled={!canEdit || hiddenBySource}
        onClick={() => {
          const { visible: _visible, ...rest } = override ?? {};

          apply(layer.visible ? { ...rest, visible: false } : rest);
        }}
        style={{ ...ICON_BUTTON, color: layer.visible ? "var(--cad-text-muted)" : "#52525b" }}
        title={hiddenBySource ? "Oculta na origem" : "Mostrar ou ocultar a camada neste desenho"}
        aria-label={`${layer.visible ? "Ocultar" : "Mostrar"} ${layer.name}`}
      >
        {layer.visible ? <Eye size={14} /> : <EyeOff size={14} />}
      </button>
      <select
        disabled={!canEdit}
        value={layer.lineType ?? "solid"}
        onChange={(event) => {
          const { lineType: _lineType, ...rest } = override ?? {};

          apply({ ...rest, lineType: event.target.value as LineType });
        }}
        style={SELECT_STYLE}
        title="Tipo de linha da camada neste desenho"
        aria-label={`Tipo de linha de ${layer.name}`}
      >
        {LINE_TYPES.map((info) => <option key={info.id} value={info.id}>{info.label}</option>)}
      </select>
      <select
        disabled={!canEdit}
        value={String(layer.lineThickness === undefined ? 0.25 : thicknessToMillimeters(layer.lineThickness))}
        onChange={(event) => {
          const { lineThickness: _thickness, ...rest } = override ?? {};

          apply({ ...rest, lineThickness: millimetersToThickness(Number(event.target.value)) });
        }}
        style={{ ...SELECT_STYLE, width: 70 }}
        title="Espessura de linha da camada neste desenho (mm)"
        aria-label={`Espessura de ${layer.name}`}
      >
        {layer.lineThickness !== undefined && !NBR_LINE_WIDTHS_MM.includes(thicknessToMillimeters(layer.lineThickness)) && (
          <option value={String(thicknessToMillimeters(layer.lineThickness))}>{String(thicknessToMillimeters(layer.lineThickness)).replace(".", ",")}</option>
        )}
        {NBR_LINE_WIDTHS_MM.map((mm) => <option key={mm} value={String(mm)}>{String(mm).replace(".", ",")}</option>)}
      </select>
      {override !== undefined && (
        <button type="button" disabled={!canEdit} onClick={() => cad.executeCommand(new SetXrefLayerOverrideCommand(xref.id, sourceLayerId, null))} style={{ ...ICON_BUTTON, color: "var(--cad-text-muted)" }} title="Voltar ao que a origem define" aria-label={`Restaurar ${layer.name}`}>
          <RotateCcw size={13} />
        </button>
      )}
    </div>
  );
}

/**
 * Camadas das referências externas, uma pasta por referência (`NOME|camada`). Só mostrar, cor e estilo de linha mudam,
 * e a mudança vale só neste desenho (fica na referência); nenhuma é camada ativa, travada nem apagável.
 */
export function CadXrefLayers({ cad }: Readonly<{ cad: CadStore }>) {
  const definitions = cad.modelDocument.xrefs ?? [];
  const canEdit = cad.cloudDrawing === null || cad.cloudDrawing.permissions.includes("drawing:write");
  const groups = definitions
    .map((xref) => ({ xref, layers: xrefLayersOf(cad.document, xref.id) }))
    .filter((group) => group.layers.length > 0);

  if (groups.length === 0) {
    return null;
  }

  return (
    <div data-testid="xref-layers" style={{ marginTop: "8px", borderTop: "1px solid var(--cad-border)", paddingTop: "8px" }}>
      {groups.map(({ xref, layers }) => (
        <details key={xref.id} open style={{ marginBottom: "6px" }}>
          <summary style={{ cursor: "pointer", fontSize: "11px", color: "var(--cad-text-muted)", padding: "2px 4px" }}>
            Referência {xref.name} · {layers.length} camada(s)
          </summary>
          {layers.map((layer) => <XrefLayerRow key={layer.id} cad={cad} xref={xref} layer={layer} canEdit={canEdit} />)}
        </details>
      ))}
    </div>
  );
}
