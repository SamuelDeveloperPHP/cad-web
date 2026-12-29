import React, { useState } from "react";
import { useCadStore } from "../../state/useCadStore";
import {
  ChangeLayerColorCommand,
  ChangeLayerLineStyleCommand,
  LINE_TYPES,
  NBR_LINE_WIDTHS_MM,
  millimetersToThickness,
  thicknessToMillimeters,
  type LineType,
  CreateLayerCommand,
  DeleteLayerCommand,
  RenameLayerCommand,
  SetActiveLayerCommand,
  ownLayers,
  restrictedLayerIds,
  ToggleLayerLockCommand,
  ToggleLayerVisibilityCommand
} from "@cad-web/cad-core";
import { Eye, EyeOff, Lock, Unlock, Trash2, Plus } from "lucide-react";

import type { CadStore } from "../../state/useCadStore";
import { CadXrefLayers } from "./CadXrefLayers";

const LINE_SELECT_STYLE: React.CSSProperties = { flex: '0 0 auto', width: 96, background: 'var(--cad-bg-dark)', color: 'var(--cad-text)', border: '1px solid var(--cad-border)', fontSize: '10px', padding: '1px', borderRadius: '3px' };

export function CadLayerPanel({ cad }: { cad: CadStore }) {
  const [newLayerName, setNewLayerName] = useState("");
  const [renameLayerId, setRenameLayerId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  // As camadas das referências externas ficam em grupos próprios, abaixo (não são camadas deste desenho).
  const layers = ownLayers(cad.document);
  const activeLayerId = cad.document.activeLayerId;
  // Camadas de outras disciplinas: só ver, ligar/desligar e travar.
  const restricted = restrictedLayerIds(cad.document, cad.layerRestrictions);

  const handleCreateLayer = () => {
    if (newLayerName.trim().length === 0) return;
    cad.executeCommand(new CreateLayerCommand({
      id: `layer_${Date.now()}`,
      name: newLayerName.trim(),
      color: "#ffffff",
      visible: true,
      locked: false,
      order: layers.length
    }));
    setNewLayerName("");
  };

  const handleRenameSubmit = (layerId: string) => {
    if (renameValue.trim().length > 0) {
      cad.executeCommand(new RenameLayerCommand(layerId, renameValue.trim()));
    }
    setRenameLayerId(null);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}>
      <div style={{ padding: '12px', borderBottom: '1px solid var(--cad-border)' }}>
        <div style={{ display: 'flex', gap: '8px' }}>
          <input 
            type="text" 
            placeholder="New Layer Name" 
            value={newLayerName}
            onChange={(e) => setNewLayerName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleCreateLayer()}
            style={{ flex: 1, padding: '6px 8px', background: 'var(--cad-bg-dark)', border: '1px solid var(--cad-border)', color: '#fff', borderRadius: '4px', fontSize: '12px', outline: 'none' }}
          />
          <button 
            onClick={handleCreateLayer} 
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 8px', background: 'var(--cad-accent)', border: 'none', color: '#fff', borderRadius: '4px', cursor: 'pointer' }}
            title="Add Layer"
          >
            <Plus size={16} />
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', flex: 1, overflowY: 'auto', padding: '8px' }}>
        {layers.map(layer => {
          const owner = restricted.get(layer.id);
          const readOnly = owner !== undefined;

          return (
          <div key={layer.id} data-restricted={owner?.discipline} style={{ display: 'flex', alignItems: 'center', gap: '4px 8px', flexWrap: 'wrap', padding: '6px', background: layer.id === activeLayerId ? 'var(--cad-active-bg)' : 'transparent', border: layer.id === activeLayerId ? '1px solid var(--cad-active-border)' : '1px solid transparent', borderRadius: '4px', marginBottom: '4px' }}>
            <input 
              type="radio" 
              name="activeLayer" 
              checked={layer.id === activeLayerId}
              disabled={readOnly}
              onChange={() => cad.executeCommand(new SetActiveLayerCommand(layer.id))}
              title="Set Active"
              style={{ margin: 0 }}
            />
            
            <input 
              type="color" 
              value={layer.color} 
              disabled={readOnly}
              onChange={(e) => cad.executeCommand(new ChangeLayerColorCommand(layer.id, e.target.value))}
              style={{ width: '16px', height: '16px', padding: 0, border: 'none', cursor: 'pointer', background: 'transparent' }}
              title="Layer Color"
            />

            {renameLayerId === layer.id ? (
              <input 
                autoFocus
                type="text" 
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                onBlur={() => handleRenameSubmit(layer.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleRenameSubmit(layer.id);
                  if (e.key === 'Escape') setRenameLayerId(null);
                }}
                style={{ flex: 1, padding: '2px 4px', background: 'var(--cad-bg-dark)', border: '1px solid var(--cad-active-border)', color: '#fff', fontSize: '12px', outline: 'none' }}
              />
            ) : (
              <span 
                style={{ flex: '1 1 90px', minWidth: 0, cursor: 'pointer', fontSize: '12px', color: 'var(--cad-text)', opacity: layer.visible ? 1 : 0.5, textDecoration: layer.locked ? 'line-through' : 'none', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                onDoubleClick={() => {
                  if (readOnly) return;
                  setRenameLayerId(layer.id);
                  setRenameValue(layer.name);
                }}
              >
                {layer.name}
              </span>
            )}

            <button 
              onClick={() => cad.executeCommand(new ToggleLayerVisibilityCommand(layer.id, !layer.visible))}
              style={{ background: 'transparent', border: 'none', color: layer.visible ? 'var(--cad-text-muted)' : '#52525b', cursor: 'pointer', padding: '2px', display: 'flex', alignItems: 'center' }}
              title="Toggle Visibility"
            >
              {layer.visible ? <Eye size={14} /> : <EyeOff size={14} />}
            </button>

            <button 
              onClick={() => cad.executeCommand(new ToggleLayerLockCommand(layer.id, !layer.locked))}
              style={{ background: 'transparent', border: 'none', color: layer.locked ? '#ef4444' : 'var(--cad-text-muted)', cursor: 'pointer', padding: '2px', display: 'flex', alignItems: 'center' }}
              title="Toggle Lock"
            >
              {layer.locked ? <Lock size={14} /> : <Unlock size={14} />}
            </button>

            {owner !== undefined && (
              <span
                title={`Disciplina ${owner.discipline}: você pode ver, mas não alterar.`}
                style={{ flex: '0 0 auto', fontSize: '9px', padding: '1px 5px', borderRadius: '8px', border: '1px solid var(--cad-border)', color: 'var(--cad-text-muted)' }}
              >
                só leitura · {owner.discipline}
              </span>
            )}

            {layer.id !== "layer_0" && !readOnly && (
              <button 
                onClick={() => {
                  if (window.confirm(`Delete layer ${layer.name}? Entities will move to Layer 0.`)) {
                    cad.executeCommand(new DeleteLayerCommand(layer.id));
                  }
                }}
                style={{ background: 'transparent', border: 'none', color: '#ef4444', cursor: 'pointer', padding: '2px', display: 'flex', alignItems: 'center' }}
                title="Delete Layer"
              >
                <Trash2 size={14} />
              </button>
            )}

            <select
              disabled={readOnly}
              value={layer.lineType ?? "solid"}
              onChange={(e) => cad.executeCommand(new ChangeLayerLineStyleCommand(layer.id, { lineType: e.target.value === "solid" ? null : (e.target.value as LineType) }))}
              style={LINE_SELECT_STYLE}
              title="Tipo de linha da camada"
              aria-label={`Tipo de linha da camada ${layer.name}`}
            >
              {LINE_TYPES.map((info) => <option key={info.id} value={info.id}>{info.label}</option>)}
            </select>

            <select
              disabled={readOnly}
              value={layer.lineThickness === undefined ? "" : String(thicknessToMillimeters(layer.lineThickness))}
              onChange={(e) => cad.executeCommand(new ChangeLayerLineStyleCommand(layer.id, { lineThickness: e.target.value === "" ? null : millimetersToThickness(Number(e.target.value)) }))}
              style={{ ...LINE_SELECT_STYLE, width: 70 }}
              title="Espessura de linha da camada (mm)"
              aria-label={`Espessura de linha da camada ${layer.name}`}
            >
              <option value="">0,25</option>
              {layer.lineThickness !== undefined && !NBR_LINE_WIDTHS_MM.includes(thicknessToMillimeters(layer.lineThickness)) && (
                <option value={String(thicknessToMillimeters(layer.lineThickness))}>{String(thicknessToMillimeters(layer.lineThickness)).replace(".", ",")}</option>
              )}
              {NBR_LINE_WIDTHS_MM.filter((mm) => mm !== 0.25).map((mm) => <option key={mm} value={String(mm)}>{String(mm).replace(".", ",")}</option>)}
            </select>
          </div>
          );
        })}
        <CadXrefLayers cad={cad} />
      </div>
    </div>
  );
}
