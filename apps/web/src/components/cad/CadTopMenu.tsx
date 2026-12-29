import { ChevronDown, Cloud, FileDown, FilePlus2, FileUp, FolderOpen, Frame, LayoutTemplate, ListOrdered, Printer, Redo2, Save, Undo2 } from "lucide-react";

type CadTopMenuProps = Readonly<{
  documentName: string;
  canUndo: boolean;
  canRedo: boolean;
  onNew(): void;
  onTemplates(): void;
  onSheet(): void;
  onSheetList(): void;
  onOpen(): void;
  onSave(): void;
  onImportSvg(): void;
  onImportDxf(): void;
  onExportSvg(): void;
  onExportDxf(): void;
  onPlot(): void;
  onCloud(): void;
  onUndo(): void;
  onRedo(): void;
}>;

// Define as categorias do menu do aplicativo exibidas dentro do botao da marca.
const APP_MENU_ITEMS = ["Arquivo", "Editar", "Exibir", "Desenhar", "Modificar", "Camadas", "Ferramentas", "Ajuda"] as const;

// Fica na linha das abas do ribbon: o bloco central (menu CAD e acesso rapido) e o nome do desenho a direita.
export function CadTopMenu(props: CadTopMenuProps) {
  // Registra a categoria clicada enquanto os submenus ainda nao possuem acoes definidas.
  const handleMenuClick = (menu: string) => {
    console.info(`[CadTopMenu] Menu clicked: ${menu}`);
  };

  return (
    <>
      <div className="cad-top-menu">
        <div className="cad-app-menu">
          <button className="cad-app-btn" type="button" aria-label="Menu do aplicativo CAD-WEB">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="12 2 2 7 12 12 22 7 12 2" />
              <polyline points="2 17 12 22 22 17" />
              <polyline points="2 12 12 17 22 12" />
            </svg>
            <strong>CAD</strong>
            <ChevronDown size={13} />
          </button>
          <div className="cad-app-dropdown">
            {APP_MENU_ITEMS.map((item) => (
              <button key={item} type="button" onClick={() => handleMenuClick(item)}>
                {item}
              </button>
            ))}
          </div>
        </div>

        <div className="cad-qat" aria-label="Acesso rapido">
          <button className="cad-qat-btn" type="button" onClick={props.onNew} title="Novo desenho (em branco ou de um template por disciplina)">
            <FilePlus2 size={17} />
          </button>
          <button className="cad-qat-btn" type="button" onClick={props.onTemplates} title="Templates: aplicar ao desenho ou salvar o desenho como template">
            <LayoutTemplate size={17} />
          </button>
          <button className="cad-qat-btn" type="button" onClick={props.onSheet} title="Inserir folha: moldura, margens e legenda (A0 a A4)">
            <Frame size={17} />
          </button>
          <button className="cad-qat-btn" type="button" onClick={props.onSheetList} title="Folhas do desenho: numerar, lista e ir para a folha">
            <ListOrdered size={17} />
          </button>
          <button className="cad-qat-btn" type="button" onClick={props.onOpen} title="Abrir (importar JSON)">
            <FolderOpen size={17} />
          </button>
          <button className="cad-qat-btn" type="button" onClick={props.onSave} title="Salvar (exportar JSON)">
            <Save size={17} />
          </button>
          <span className="cad-qat-sep" />
          {/* Importar e exportar ficam aqui para estarem sempre visíveis (o grupo Arquivo do ribbon sai da tela em janelas estreitas). */}
          <div className="cad-qat-menu">
            <button className="cad-qat-btn" type="button" aria-haspopup="menu" title="Importar arquivo (JSON, SVG, DXF)">
              <FileUp size={17} />
            </button>
            <div className="cad-qat-dropdown" role="menu">
              <button type="button" role="menuitem" onClick={props.onOpen}>Importar JSON</button>
              <button type="button" role="menuitem" onClick={props.onImportSvg}>Importar SVG</button>
              <button type="button" role="menuitem" onClick={props.onImportDxf}>Importar DWG/DXF</button>
              <a role="menuitem" href={`${import.meta.env.BASE_URL}third-party-notices.txt`} target="_blank" rel="noreferrer">Licenças do leitor de DWG</a>
            </div>
          </div>
          <div className="cad-qat-menu">
            <button className="cad-qat-btn" type="button" aria-haspopup="menu" title="Exportar arquivo (JSON, SVG, DXF)">
              <FileDown size={17} />
            </button>
            <div className="cad-qat-dropdown" role="menu">
              <button type="button" role="menuitem" onClick={props.onSave}>Exportar JSON</button>
              <button type="button" role="menuitem" onClick={props.onExportSvg} title="No Modelo, o desenho inteiro; com um layout aberto, a folha dele">Exportar SVG</button>
              <button type="button" role="menuitem" onClick={props.onExportDxf}>Exportar DXF…</button>
              <button type="button" role="menuitem" onClick={props.onPlot}>Exportar PDF…</button>
              <a role="menuitem" href={`${import.meta.env.BASE_URL}fonts/LICENSE-DejaVu.txt`} target="_blank" rel="noreferrer">Licença das fontes do PDF</a>
            </div>
          </div>
          <button className="cad-qat-btn" type="button" onClick={props.onPlot} title="Plotar / Imprimir (Ctrl+P): PDF vetorial em escala">
            <Printer size={17} />
          </button>
          <span className="cad-qat-sep" />
          <button className="cad-qat-btn" type="button" onClick={props.onCloud} title="Nuvem: salvar e abrir no servidor">
            <Cloud size={17} />
          </button>
          <span className="cad-qat-sep" />
          <button className="cad-qat-btn" type="button" onClick={props.onUndo} disabled={!props.canUndo} title="Desfazer">
            <Undo2 size={17} />
          </button>
          <button className="cad-qat-btn" type="button" onClick={props.onRedo} disabled={!props.canRedo} title="Refazer">
            <Redo2 size={17} />
          </button>
        </div>
      </div>

      <div className="cad-top-menu-doc" title={props.documentName}>
        <span>{props.documentName}</span>
      </div>
    </>
  );
}
