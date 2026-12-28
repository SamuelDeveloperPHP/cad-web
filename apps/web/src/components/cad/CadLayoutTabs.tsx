import { Copy, Hash, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { viewportScaleLabel } from "@cad-web/cad-core";
import { loadSheetNumbering } from "../../services/sheetNumberingStore";
import type { CadStore } from "../../state/useCadStore";

/**
 * Abas do espaço de trabalho: Modelo e um layout por aba (como no AutoCAD). Duplo clique renomeia; o menu da aba
 * duplica, remove, reordena e numera as folhas dos layouts.
 */
export function CadLayoutTabs({ cad, onNew }: { cad: CadStore; onNew(): void }) {
  const layouts = cad.modelDocument.layouts ?? [];
  // O menu abre no ponto do clique (posição fixa): a barra de abas rola e cortaria um menu posicionado dentro dela.
  const [menu, setMenu] = useState<Readonly<{ id: string; x: number; y: number }> | null>(null);
  const setMenuFor = (id: string | null) => { if (id === null) setMenu(null); };
  const active = cad.activeLayoutId === null ? null : layouts.find((layout) => layout.id === cad.activeLayoutId) ?? null;

  const rename = (id: string, current: string) => {
    const name = window.prompt("Nome do layout", current)?.trim();

    if (name) {
      cad.renameLayout(id, name);
    }
  };

  const remove = (id: string, name: string) => {
    if (window.confirm(`Excluir o layout "${name}"? Dá para desfazer.`)) {
      cad.removeLayout(id);
    }
  };

  const numberAll = () => {
    const result = cad.numberLayouts(loadSheetNumbering());

    if (result !== null) {
      window.alert(result.count === 0 ? "Nenhum layout tem folha ABNT para numerar." : `${result.changed} de ${result.count} folha(s) renumerada(s).`);
    }
  };

  return (
    <nav className="cad-layout-tabs" aria-label="Modelo e layouts">
      <button type="button" role="tab" aria-selected={cad.activeLayoutId === null} className={`cad-layout-tab${cad.activeLayoutId === null ? " active" : ""}`} onClick={() => cad.openLayout(null)}>
        Modelo
      </button>
      {layouts.map((layout, index) => (
        <span key={layout.id} className="cad-layout-tab-wrap">
          <button
            type="button"
            role="tab"
            aria-selected={cad.activeLayoutId === layout.id}
            className={`cad-layout-tab${cad.activeLayoutId === layout.id ? " active" : ""}`}
            title={`${layout.name} · ${layout.paper.widthMm} × ${layout.paper.heightMm} mm (duplo clique renomeia, botão direito abre o menu)`}
            onClick={() => cad.openLayout(layout.id)}
            onDoubleClick={() => rename(layout.id, layout.name)}
            onContextMenu={(event) => {
              event.preventDefault();
              cad.openLayout(layout.id);
              setMenu({ id: layout.id, x: event.clientX, y: event.clientY });
            }}
          >
            {layout.name}
          </button>
        </span>
      ))}
      {menu !== null && (() => {
        const index = layouts.findIndex((candidate) => candidate.id === menu.id);
        const layout = layouts[index];

        if (layout === undefined) {
          return null;
        }

        return (
          <div className="cad-layout-menu" role="menu" style={{ left: Math.min(menu.x, window.innerWidth - 230), bottom: window.innerHeight - menu.y }} onMouseLeave={() => setMenuFor(null)}>
            <button type="button" role="menuitem" onClick={() => { setMenuFor(null); rename(layout.id, layout.name); }}>Renomear…</button>
            <button type="button" role="menuitem" onClick={() => { setMenuFor(null); cad.duplicateLayout(layout.id); }}><Copy size={12} /> Duplicar</button>
            <button type="button" role="menuitem" disabled={index === 0} onClick={() => { setMenuFor(null); cad.moveLayout(layout.id, index - 1); }}>Mover para a esquerda</button>
            <button type="button" role="menuitem" disabled={index === layouts.length - 1} onClick={() => { setMenuFor(null); cad.moveLayout(layout.id, index + 1); }}>Mover para a direita</button>
            <button type="button" role="menuitem" onClick={() => { setMenuFor(null); numberAll(); }}><Hash size={12} /> Numerar folhas dos layouts</button>
            <button type="button" role="menuitem" className="danger" onClick={() => { setMenuFor(null); remove(layout.id, layout.name); }}><Trash2 size={12} /> Excluir</button>
          </div>
        );
      })()}
      <button type="button" className="cad-layout-tab add" title="Novo layout" aria-label="Novo layout" onClick={onNew} disabled={cad.blockEdit !== null}>
        <Plus size={13} />
      </button>
      {active !== null && (
        <button
          type="button"
          className={`cad-layout-tab cad-layout-space${cad.activeViewport !== null ? " active" : ""}`}
          aria-pressed={cad.activeViewport !== null}
          disabled={!active.entities.some((entity) => entity.type === "viewport") || cad.blockEdit !== null}
          title={cad.activeViewport !== null ? "Editando o modelo através da janela (MSPACE). Clique para voltar ao papel (PSPACE)." : "Editando o papel. Clique para editar o modelo pela janela (MSPACE); duplo clique numa janela também a ativa."}
          onClick={() => (cad.activeViewport !== null ? cad.leaveModelSpace() : cad.enterModelSpace())}
        >
          {cad.activeViewport !== null ? "MODELO" : "PAPEL"}
        </button>
      )}
      {active !== null && (
        <span className="cad-layout-info">
          {cad.activeViewport !== null ? `Janela ativa ${viewportScaleLabel(cad.activeViewport.scale)}${cad.activeViewport.locked === true ? " (travada)" : ""} · unidades do modelo` : `Papel ${active.paper.widthMm} × ${active.paper.heightMm} mm · unidades em mm de papel`}
        </span>
      )}
    </nav>
  );
}
