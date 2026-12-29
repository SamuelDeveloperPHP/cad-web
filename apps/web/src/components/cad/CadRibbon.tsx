import type { SnapSettings } from "@cad-web/cad-geometry";
import {
  ChartSpline,
  ChevronDown,
  Circle,
  Ellipse,
  Rainbow,
  CornerDownRight,
  Expand,
  CornerRightDown,
  Copy,
  FlipHorizontal2,
  Frame,
  LayoutPanelTop,
  AppWindow,
  Hand,
  Link2,
  Library,
  Download,
  Grid3X3,
  PaintBucket,
  RotateCcw,
  Route,
  Bomb,
  Box,
  Component,
  Eraser,
  Eye,
  EyeOff,
  Grip,
  Layers,
  ListFilter,
  Lock,
  Magnet,
  Maximize,
  Minus,
  MousePointer2,
  Move,
  Spline,
  MoveRight,
  Plus,
  RotateCw,
  Ruler,
  Scaling,
  Scissors,
  Square,
  Trash2,
  Unlock,
  Type,
  Upload,
  Waves,
  type LucideIcon,
  Tag,
  Ungroup,
  SquarePen,
  Globe,
  MapPin,
  Mountain,
  Shovel,
  CornerUpRight,
  Gauge,
  ChartArea,
  TrendingUp,
  Table,
  RefreshCw,
  Triangle,
  ImagePlus,
  Images,
  Crop,
  ArrowRightLeft,
  MessageSquareText,
  MessageSquarePlus,
  MessageSquareX,
  Table2,
  TableProperties
} from "lucide-react";
import { useState, type ReactNode } from "react";
import type { ActiveCadTool, CalloutDialog, SurveyDialogKind } from "../../state/useCadStore";

type CadRibbonProps = Readonly<{
  // Menu CAD, acesso rapido e nome do desenho, exibidos na mesma linha das abas.
  topMenu: ReactNode;
  activeTool: ActiveCadTool;
  onToolChange(tool: ActiveCadTool): void;
  snapSettings: SnapSettings;
  onSnapSettingsChange(settings: SnapSettings): void;
  onClear(): void;
  onExport(): void;
  onExportSvg(): void;
  onExportDxf(): void;
  onPlot(): void;
  // Abre a janela de layout novo (espaço de papel).
  onNewLayout(): void;
  // Imagens raster: escolher o arquivo a inserir e abrir a janela de arquivos de imagem do desenho.
  onInsertImage(): void;
  onManageImages(): void;
  // Referências externas: anexar um desenho (nuvem ou arquivo) e abrir o gerenciador.
  onAttachXref(): void;
  onManageXrefs(): void;
  onExportCsv(): void;
  // Topografia: abre a janela de georreferência, importar pontos ou superfície/curvas; exporta os pontos em CSV.
  onSurvey(kind: SurveyDialogKind): void;
  // Chamadas múltiplas e tabelas em grade: abre a janela de aparência da chamada, a de nova tabela ou o editor.
  onCallout(dialog: CalloutDialog): void;
  // Há uma chamada ou uma tabela em grade selecionada (habilita os botões de edição).
  selectedCallout: "multileader" | "gridTable" | null;
  onExportSurveyCsv(): void;
  georeferenced: boolean;
  onMarkBreaklines(): void;
  // Relê o terreno e os objetos de origem das cotas, declividades e tabelas.
  onRefreshAnnotations(): void;
  attributeDisplay: "normal" | "on" | "off";
  onAttributeDisplayChange(mode: "normal" | "on" | "off"): void;
  onEditAttributes(): void;
  onImport(): void;
  onImportSvg(): void;
  onImportDxf(): void;
  activeLayerName: string;
  activeLayerVisible: boolean;
  activeLayerLocked: boolean;
  onCreateLayer(): void;
  onToggleActiveLayerVisibility(): void;
  onToggleActiveLayerLock(): void;
  orthoMode: boolean;
  gridVisible: boolean;
  onToggleOrtho(): void;
  onToggleGrid(): void;
}>;

type RibbonTool = Readonly<{
  id: ActiveCadTool;
  label: string;
  icon: LucideIcon;
}>;

type RibbonAction = Readonly<{
  label: string;
  icon: LucideIcon;
  onSelect(): void;
  title?: string;
}>;

type RibbonTabId = "inicio" | "anotar" | "inserir" | "topografia" | "precisao" | "arquivo";

const ribbonTabs: ReadonlyArray<Readonly<{ id: RibbonTabId; label: string }>> = [
  { id: "inicio", label: "Início" },
  { id: "anotar", label: "Anotar" },
  { id: "inserir", label: "Inserir" },
  { id: "topografia", label: "Topografia" },
  { id: "precisao", label: "Precisão" },
  { id: "arquivo", label: "Arquivo" }
];

const selectTool: RibbonTool = { id: "select", label: "Select", icon: MousePointer2 };

// Navegacao da viewport (ja implementadas no canvas/store; aqui so expostas no menu).
const navTools: ReadonlyArray<RibbonTool> = [
  { id: "pan", label: "Pan", icon: Hand },
  { id: "zoomWindow", label: "Zoom", icon: Frame }
];

// Primitivas de desenho mais usadas, sempre visiveis.
const drawPrimaryTools: ReadonlyArray<RibbonTool> = [
  { id: "line", label: "Line", icon: Minus },
  { id: "polyline", label: "PLine", icon: Spline },
  { id: "rectangle", label: "Rect", icon: Square },
  { id: "circle", label: "Circle", icon: Circle },
  { id: "arc", label: "Arc", icon: Rainbow }
];

// Curvas menos frequentes, agrupadas num menu suspenso.
const curveTools: ReadonlyArray<RibbonTool> = [
  { id: "ellipse", label: "Ellipse", icon: Ellipse },
  { id: "ellipseArc", label: "Ell Arc", icon: ChartSpline },
  { id: "spline", label: "Spline", icon: Waves }
];

// Transformacoes que atuam sobre a selecao.
const transformTools: ReadonlyArray<RibbonTool> = [
  { id: "move", label: "Move", icon: Move },
  { id: "rotate", label: "Rotate", icon: RotateCw },
  { id: "scale", label: "Scale", icon: Scaling },
  { id: "mirror", label: "Mirror", icon: FlipHorizontal2 },
  { id: "stretch", label: "Stretch", icon: Expand }
];

// Edicoes construtivas de geometria.
const modifyTools: ReadonlyArray<RibbonTool> = [
  { id: "trim", label: "Trim", icon: Scissors },
  { id: "extend", label: "Extend", icon: MoveRight },
  { id: "offset", label: "Offset", icon: Copy },
  { id: "fillet", label: "Fillet", icon: CornerDownRight },
  { id: "chamfer", label: "Chamfer", icon: CornerRightDown }
];

// Familia de matrizes (array), agrupada num menu suspenso.
const arrayTools: ReadonlyArray<RibbonTool> = [
  { id: "array", label: "Retangular", icon: Grid3X3 },
  { id: "arrayPolar", label: "Polar", icon: RotateCcw },
  { id: "arrayPath", label: "Caminho", icon: Route }
];

// Edicoes que decompoem ou removem entidades.
const modifyExtraTools: ReadonlyArray<RibbonTool> = [
  { id: "explode", label: "Explode", icon: Bomb },
  { id: "erase", label: "Erase", icon: Eraser }
];

const textTool: RibbonTool = { id: "text", label: "Text", icon: Type };
const hatchTool: RibbonTool = { id: "hatch", label: "Hatch", icon: PaintBucket };

const blockTools: ReadonlyArray<RibbonTool> = [
  { id: "block", label: "Block", icon: Box },
  { id: "insert", label: "Insert", icon: Component }
];

const attributeTools: ReadonlyArray<RibbonTool> = [
  { id: "attdef", label: "Definir", icon: Tag },
  { id: "burst", label: "Burst", icon: Ungroup }
];

// Cotas de nível e declividades (a tabela de coordenadas abre uma janela).
const surveyAnnotationTools: ReadonlyArray<RibbonTool> = [
  { id: "levelMark", label: "Nível", icon: Triangle },
  { id: "slopeMark", label: "Declividade", icon: TrendingUp }
];

const dimensionTools: ReadonlyArray<RibbonTool> = [
  { id: "dimLinear", label: "Linear", icon: Ruler },
  { id: "dimAligned", label: "Alinhada", icon: Ruler },
  { id: "dimRadius", label: "Raio", icon: Circle },
  { id: "dimDiameter", label: "Diâmetro", icon: Circle },
  { id: "dimAngular", label: "Angular", icon: RotateCw }
];

export function CadRibbon(props: CadRibbonProps) {
  const [activeTab, setActiveTab] = useState<RibbonTabId>("inicio");

  const importActions: ReadonlyArray<RibbonAction> = [
    { label: "JSON", icon: Download, onSelect: props.onImport, title: "Importar JSON" },
    { label: "SVG", icon: Download, onSelect: props.onImportSvg, title: "Importar SVG" },
    { label: "DWG/DXF", icon: Download, onSelect: props.onImportDxf, title: "Importar DWG (AutoCAD) ou DXF (ASCII, R12 e 2000+)" }
  ];
  const exportActions: ReadonlyArray<RibbonAction> = [
    { label: "JSON", icon: Upload, onSelect: props.onExport, title: "Exportar JSON" },
    { label: "SVG", icon: Upload, onSelect: props.onExportSvg, title: "Exportar SVG" },
    { label: "DXF", icon: Upload, onSelect: props.onExportDxf, title: "Exportar DXF (R12, R2000 ou R2018)" },
    { label: "PDF / Imprimir", icon: Upload, onSelect: props.onPlot, title: "Plotar em PDF vetorial ou imprimir (Ctrl+P)" },
    { label: "Atributos (CSV)", icon: Upload, onSelect: props.onExportCsv, title: "Exportar a lista de atributos dos blocos" }
  ];
  const displayLabels = { normal: "Normal", on: "Mostrar todos", off: "Ocultar todos" } as const;
  const displayActions: ReadonlyArray<RibbonAction> = (["normal", "on", "off"] as const).map((mode) => ({
    label: `${props.attributeDisplay === mode ? "• " : ""}${displayLabels[mode]}`,
    icon: mode === "off" ? EyeOff : Eye,
    onSelect: () => props.onAttributeDisplayChange(mode),
    title: `ATTDISP ${mode}`
  }));

  return (
    <div className="cad-ribbon-shell">
      <header className="cad-header">
        <div className="cad-ribbon-tabs" role="tablist" aria-label="Abas de ferramentas">
          {ribbonTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              className={`cad-ribbon-tab ${activeTab === tab.id ? "active" : ""}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
        {props.topMenu}
      </header>

      <nav className="cad-ribbon" aria-label="Ferramentas CAD">
        {activeTab === "inicio" && (
          <>
            <RibbonGroup title="Selecionar">
              <RibbonToolButton tool={selectTool} activeTool={props.activeTool} onToolChange={props.onToolChange} />
            </RibbonGroup>

            <RibbonGroup title="Navegar">
              {navTools.map((tool) => (
                <RibbonToolButton key={tool.id} tool={tool} activeTool={props.activeTool} onToolChange={props.onToolChange} />
              ))}
            </RibbonGroup>

            <RibbonGroup title="Desenhar">
              {drawPrimaryTools.map((tool) => (
                <RibbonToolButton key={tool.id} tool={tool} activeTool={props.activeTool} onToolChange={props.onToolChange} />
              ))}
              <RibbonToolMenu tools={curveTools} fallbackLabel="Curvas" fallbackIcon={Ellipse} activeTool={props.activeTool} onToolChange={props.onToolChange} />
            </RibbonGroup>

            <RibbonGroup title="Transformar">
              {transformTools.map((tool) => (
                <RibbonToolButton key={tool.id} tool={tool} activeTool={props.activeTool} onToolChange={props.onToolChange} />
              ))}
            </RibbonGroup>

            <RibbonGroup title="Modificar">
              {modifyTools.map((tool) => (
                <RibbonToolButton key={tool.id} tool={tool} activeTool={props.activeTool} onToolChange={props.onToolChange} />
              ))}
              <RibbonToolMenu tools={arrayTools} fallbackLabel="Array" fallbackIcon={Grid3X3} activeTool={props.activeTool} onToolChange={props.onToolChange} />
              {modifyExtraTools.map((tool) => (
                <RibbonToolButton key={tool.id} tool={tool} activeTool={props.activeTool} onToolChange={props.onToolChange} />
              ))}
            </RibbonGroup>
          </>
        )}

        {activeTab === "anotar" && (
          <RibbonGroup title="Anotar">
            <RibbonToolButton tool={textTool} activeTool={props.activeTool} onToolChange={props.onToolChange} />
            <RibbonToolButton tool={hatchTool} activeTool={props.activeTool} onToolChange={props.onToolChange} />
            <RibbonToolMenu tools={dimensionTools} fallbackLabel="Cotas" fallbackIcon={Ruler} activeTool={props.activeTool} onToolChange={props.onToolChange} />
          </RibbonGroup>
        )}

        {activeTab === "anotar" && (
          <>
            <RibbonGroup title="Chamadas">
              <button className={`cad-ribbon-btn ${props.activeTool === "mleader" ? "active" : ""}`} type="button" onClick={() => props.onCallout({ kind: "leaderStyle" })} title="Chamada múltipla (MLEADER): seta, linhas e texto ou bloco; abre a aparência antes de posicionar">
                <MessageSquareText size={20} />
                <span>Chamada</span>
              </button>
              <RibbonToolButton tool={{ id: "mleaderadd", label: "+ Linha", icon: MessageSquarePlus }} activeTool={props.activeTool} onToolChange={props.onToolChange} />
              <RibbonToolButton tool={{ id: "mleaderremove", label: "− Linha", icon: MessageSquareX }} activeTool={props.activeTool} onToolChange={props.onToolChange} />
              <button className="cad-ribbon-btn" type="button" disabled={props.selectedCallout !== "multileader"} onClick={() => props.onCallout({ kind: "editLeader", entityId: "" })} title="Editar o texto da chamada selecionada (MLEADEREDIT)">
                <SquarePen size={20} />
                <span>Texto</span>
              </button>
            </RibbonGroup>
            <RibbonGroup title="Tabelas">
              <button className={`cad-ribbon-btn ${props.activeTool === "gridTable" ? "active" : ""}`} type="button" onClick={() => props.onCallout({ kind: "newTable" })} title="Tabela em grade com células mescláveis, como a TABLE do AutoCAD (TABLE)">
                <Table2 size={20} />
                <span>Tabela</span>
              </button>
              <button className="cad-ribbon-btn" type="button" disabled={props.selectedCallout !== "gridTable"} onClick={() => props.onCallout({ kind: "editTable", entityId: "" })} title="Editar as células da tabela selecionada (TABLEEDIT; duplo clique na tabela)">
                <TableProperties size={20} />
                <span>Editar tabela</span>
              </button>
            </RibbonGroup>
          </>
        )}

        {activeTab === "inserir" && (
          <>
            <RibbonGroup title="Blocos">
              {blockTools.map((tool) => (
                <RibbonToolButton key={tool.id} tool={tool} activeTool={props.activeTool} onToolChange={props.onToolChange} />
              ))}
            </RibbonGroup>
            <RibbonGroup title="Imagens">
              <button className="cad-ribbon-btn" type="button" onClick={props.onInsertImage} title="Inserir imagem raster (JPEG, PNG, GIF, BMP ou WebP) — IMAGEATTACH">
                <ImagePlus size={20} />
                <span>Imagem</span>
              </button>
              <RibbonToolButton tool={{ id: "imageClip", label: "Recortar", icon: Crop }} activeTool={props.activeTool} onToolChange={props.onToolChange} />
              <button className="cad-ribbon-btn" type="button" onClick={props.onManageImages} title="Arquivos de imagem do desenho: faltando, trocar, limpar não usadas">
                <Images size={20} />
                <span>Arquivos</span>
              </button>
            </RibbonGroup>
            <RibbonGroup title="Referências">
              <button className="cad-ribbon-btn" type="button" onClick={props.onAttachXref} title="Anexar outro desenho (nuvem, DXF, DWG ou JSON) como referência externa — XATTACH" data-testid="ribbon-xattach">
                <Link2 size={20} />
                <span>Anexar</span>
              </button>
              <button className="cad-ribbon-btn" type="button" onClick={props.onManageXrefs} title="Gerenciador de referências externas: estado, recarregar, trocar a origem, incorporar e desanexar — XREF" data-testid="ribbon-xref">
                <Library size={20} />
                <span>Gerenciar</span>
              </button>
              <RibbonToolButton tool={{ id: "xclip", label: "XCLIP", icon: Crop }} activeTool={props.activeTool} onToolChange={props.onToolChange} />
            </RibbonGroup>
            <RibbonGroup title="Layout">
              <button className="cad-ribbon-btn" type="button" onClick={props.onNewLayout} title="Novo layout: prancha em mm de papel com janelas sobre o modelo">
                <LayoutPanelTop size={20} />
                <span>Novo layout</span>
              </button>
              <RibbonToolButton tool={{ id: "viewport", label: "Janela", icon: AppWindow }} activeTool={props.activeTool} onToolChange={props.onToolChange} />
            </RibbonGroup>
            <RibbonGroup title="Atributos">
              {attributeTools.map((tool) => (
                <RibbonToolButton key={tool.id} tool={tool} activeTool={props.activeTool} onToolChange={props.onToolChange} />
              ))}
              <button className="cad-ribbon-btn" type="button" onClick={props.onEditAttributes} title="Editar os atributos da inserção selecionada (EATTEDIT)">
                <SquarePen size={20} />
                <span>Editar</span>
              </button>
              <RibbonActionMenu label="Exibir" icon={Eye} actions={displayActions} />
            </RibbonGroup>
          </>
        )}

        {activeTab === "topografia" && (
          <>
            <RibbonGroup title="Georreferência">
              <button className={`cad-ribbon-btn ${props.georeferenced ? "active" : ""}`} type="button" onClick={() => props.onSurvey("georeference")} title="Georreferência UTM (GEOREF): o que o ponto 0,0 representa em E/N">
                <Globe size={20} />
                <span>Georref.</span>
              </button>
              <button className="cad-ribbon-btn" type="button" onClick={() => props.onSurvey("convertGeoreference")} title="Converter o desenho para outro datum ou fuso UTM (CONVERTERDATUM): SAD 69, SIRGAS 2000, WGS 84, Córrego Alegre">
                <ArrowRightLeft size={20} />
                <span>Datum</span>
              </button>
            </RibbonGroup>
            <RibbonGroup title="Poligonal">
              <button className="cad-ribbon-btn" type="button" onClick={() => props.onSurvey("traverse")} title="Poligonal topográfica: azimutes, distâncias e ângulos, fechamento, ajuste, área e memorial descritivo (POLIGONAL)">
                <Route size={20} />
                <span>Poligonal</span>
              </button>
            </RibbonGroup>
            <RibbonGroup title="Pontos">
              <button className="cad-ribbon-btn" type="button" onClick={() => props.onSurvey("import")} title="Importar pontos topográficos de CSV/TXT (PONTOS)">
                <MapPin size={20} />
                <span>Importar</span>
              </button>
              <button className="cad-ribbon-btn" type="button" onClick={props.onExportSurveyCsv} title="Exportar os pontos (os selecionados, ou todos) em CSV">
                <Upload size={20} />
                <span>Exportar</span>
              </button>
            </RibbonGroup>
            <RibbonGroup title="Superfície">
              <button className="cad-ribbon-btn" type="button" onClick={() => props.onSurvey("surface")} title="Superfície (TIN) e curvas de nível (CURVAS)">
                <Mountain size={20} />
                <span>Curvas</span>
              </button>
              <button className="cad-ribbon-btn" type="button" onClick={props.onMarkBreaklines} title="Marcar as linhas selecionadas como linhas de quebra da superfície (QUEBRA)">
                <Spline size={20} />
                <span>Quebra</span>
              </button>
            </RibbonGroup>
            <RibbonGroup title="Anotações">
              {surveyAnnotationTools.map((tool) => (
                <RibbonToolButton key={tool.id} tool={tool} activeTool={props.activeTool} onToolChange={props.onToolChange} />
              ))}
              <button className={`cad-ribbon-btn ${props.activeTool === "coordTable" ? "active" : ""}`} type="button" onClick={() => props.onSurvey("coordinates")} title="Tabela de coordenadas de pontos ou vértices (TABELACOORD)">
                <Table size={20} />
                <span>Tabela</span>
              </button>
              <button className="cad-ribbon-btn" type="button" onClick={() => props.onSurvey("terrain")} title="Camadas do levantamento lidas pelas cotas de nível e declividades (TERRENO)">
                <ListFilter size={20} />
                <span>Terreno</span>
              </button>
              <button className="cad-ribbon-btn" type="button" onClick={props.onRefreshAnnotations} title="Reler o terreno e os objetos de origem das cotas, declividades e tabelas (ATUALIZARCOTAS)">
                <RefreshCw size={20} />
                <span>Atualizar</span>
              </button>
            </RibbonGroup>
            <RibbonGroup title="Projeto">
              <button className="cad-ribbon-btn" type="button" onClick={() => props.onSurvey("alignment")} title="Alinhamento, perfil longitudinal e seções transversais (ALINHAMENTO)">
                <Route size={20} />
                <span>Alinhamento</span>
              </button>
              <button className="cad-ribbon-btn" type="button" onClick={() => props.onSurvey("curves")} title="Curvas horizontais com espirais de transição (clotoide) por PI (TRANSICAO)">
                <CornerUpRight size={20} />
                <span>Transições</span>
              </button>
              <button className="cad-ribbon-btn" type="button" onClick={() => props.onSurvey("superelevation")} title="Superelevação e superlargura por estaca (SUPERELEVACAO)">
                <Gauge size={20} />
                <span>Superelev.</span>
              </button>
              <button className="cad-ribbon-btn" type="button" onClick={() => props.onSurvey("volumes")} title="Volumes de corte e aterro e diagrama de massas (VOLUMES)">
                <ChartArea size={20} />
                <span>Volumes</span>
              </button>
              <button className="cad-ribbon-btn" type="button" onClick={() => props.onSurvey("surfaceVolume")} title="Volume entre dois levantamentos ou superfícies, terreno × terreno (VOLSUP)">
                <Layers size={20} />
                <span>Superfícies</span>
              </button>
              <button className="cad-ribbon-btn" type="button" onClick={() => props.onSurvey("platform")} title="Plataforma de terraplanagem: cota, taludes de corte e aterro e volume contra o terreno (PLATAFORMA)">
                <Shovel size={20} />
                <span>Plataforma</span>
              </button>
            </RibbonGroup>
          </>
        )}

        {activeTab === "precisao" && (
          <>
            <RibbonGroup title="Precisao">
              <button
                className={`cad-ribbon-btn ${props.snapSettings.enabled ? "active" : ""}`}
                type="button"
                onClick={() => props.onSnapSettingsChange({ ...props.snapSettings, enabled: !props.snapSettings.enabled })}
                title="Alternar snap"
              >
                <Magnet size={20} />
                <span>Snap</span>
              </button>
              <details className="cad-ribbon-menu">
                <summary className="cad-ribbon-btn cad-ribbon-btn-secondary">
                  <ChevronDown size={16} />
                  <span>Modes</span>
                </summary>
                <div className="cad-ribbon-popover cad-snap-popover">
                  <SnapCheckbox label="Endpoint" checked={props.snapSettings.endpoint} onChange={(checked) => props.onSnapSettingsChange({ ...props.snapSettings, endpoint: checked })} />
                  <SnapCheckbox label="Insertion" checked={props.snapSettings.insertion} onChange={(checked) => props.onSnapSettingsChange({ ...props.snapSettings, insertion: checked })} />
                  <SnapCheckbox label="Node" checked={props.snapSettings.node} onChange={(checked) => props.onSnapSettingsChange({ ...props.snapSettings, node: checked })} />
                  <SnapCheckbox label="Midpoint" checked={props.snapSettings.midpoint} onChange={(checked) => props.onSnapSettingsChange({ ...props.snapSettings, midpoint: checked })} />
                  <SnapCheckbox label="Center" checked={props.snapSettings.center} onChange={(checked) => props.onSnapSettingsChange({ ...props.snapSettings, center: checked })} />
                  <SnapCheckbox label="Quadrant" checked={props.snapSettings.quadrant} onChange={(checked) => props.onSnapSettingsChange({ ...props.snapSettings, quadrant: checked })} />
                  <SnapCheckbox label="Intersection" checked={props.snapSettings.intersection} onChange={(checked) => props.onSnapSettingsChange({ ...props.snapSettings, intersection: checked })} />
                  <SnapCheckbox label="Perpendicular" checked={props.snapSettings.perpendicular} onChange={(checked) => props.onSnapSettingsChange({ ...props.snapSettings, perpendicular: checked })} />
                  <SnapCheckbox label="Tangent" checked={props.snapSettings.tangent} onChange={(checked) => props.onSnapSettingsChange({ ...props.snapSettings, tangent: checked })} />
                  <SnapCheckbox label="Extension" checked={props.snapSettings.extension} onChange={(checked) => props.onSnapSettingsChange({ ...props.snapSettings, extension: checked })} />
                  <SnapCheckbox label="Parallel" checked={props.snapSettings.parallel} onChange={(checked) => props.onSnapSettingsChange({ ...props.snapSettings, parallel: checked })} />
                  <SnapCheckbox label="Apparent" checked={props.snapSettings.apparent} onChange={(checked) => props.onSnapSettingsChange({ ...props.snapSettings, apparent: checked })} />
                  <SnapCheckbox label="Nearest" checked={props.snapSettings.nearest} onChange={(checked) => props.onSnapSettingsChange({ ...props.snapSettings, nearest: checked })} />
                </div>
              </details>
              <button
                className={`cad-ribbon-btn ${props.gridVisible ? "active" : ""}`}
                type="button"
                onClick={props.onToggleGrid}
                title="Mostrar/ocultar o grid de referência"
              >
                <Grip size={20} />
                <span>Grid</span>
              </button>
              <button
                className={`cad-ribbon-btn ${props.orthoMode ? "active" : ""}`}
                type="button"
                onClick={props.onToggleOrtho}
                title="Ortho: trava o traçado em horizontal/vertical"
              >
                <Maximize size={20} />
                <span>Ortho</span>
              </button>
            </RibbonGroup>

            <RibbonGroup title="Camadas" wide>
              <div className="cad-ribbon-layer">
                <Layers size={16} />
                <span title={props.activeLayerName}>{props.activeLayerName}</span>
              </div>
              <button className="cad-ribbon-icon-btn" type="button" onClick={props.onCreateLayer} title="Criar layer">
                <Plus size={16} />
              </button>
              <button className={`cad-ribbon-icon-btn ${props.activeLayerVisible ? "active" : ""}`} type="button" onClick={props.onToggleActiveLayerVisibility} title="Visibilidade da layer ativa">
                {props.activeLayerVisible ? <Eye size={16} /> : <EyeOff size={16} />}
              </button>
              <button className={`cad-ribbon-icon-btn ${props.activeLayerLocked ? "active danger" : ""}`} type="button" onClick={props.onToggleActiveLayerLock} title="Bloqueio da layer ativa">
                {props.activeLayerLocked ? <Lock size={16} /> : <Unlock size={16} />}
              </button>
            </RibbonGroup>
          </>
        )}

        {activeTab === "arquivo" && (
          <RibbonGroup title="Arquivo">
            <RibbonActionMenu label="Importar" icon={Download} actions={importActions} />
            <RibbonActionMenu label="Exportar" icon={Upload} actions={exportActions} />
            <button className="cad-ribbon-btn danger" type="button" onClick={props.onClear} title="Limpar desenho">
              <Trash2 size={20} />
              <span>Clear</span>
            </button>
          </RibbonGroup>
        )}
      </nav>
    </div>
  );
}

function RibbonGroup({ children, title, wide = false }: Readonly<{ children: ReactNode; title: string; wide?: boolean }>) {
  return (
    <section className={`cad-ribbon-group ${wide ? "wide" : ""}`} aria-label={title}>
      <div className="cad-ribbon-tools">{children}</div>
      <div className="cad-ribbon-title">{title}</div>
    </section>
  );
}

function RibbonToolButton({ tool, activeTool, onToolChange }: Readonly<{ tool: RibbonTool; activeTool: ActiveCadTool; onToolChange(tool: ActiveCadTool): void }>) {
  return (
    <button
      className={`cad-ribbon-btn ${activeTool === tool.id ? "active" : ""}`}
      type="button"
      onClick={() => onToolChange(tool.id)}
      title={tool.label}
    >
      <tool.icon size={20} />
      <span>{tool.label}</span>
    </button>
  );
}

// Menu suspenso para uma familia de ferramentas: o botao reflete o membro ativo
// (como no AutoCAD) e, sem nenhum ativo, mostra um rotulo/icone de fallback.
function RibbonToolMenu({
  tools,
  fallbackLabel,
  fallbackIcon: FallbackIcon,
  activeTool,
  onToolChange
}: Readonly<{
  tools: ReadonlyArray<RibbonTool>;
  fallbackLabel: string;
  fallbackIcon: LucideIcon;
  activeTool: ActiveCadTool;
  onToolChange(tool: ActiveCadTool): void;
}>) {
  const activeInFamily = tools.find((tool) => tool.id === activeTool);
  const SummaryIcon = activeInFamily?.icon ?? FallbackIcon;
  return (
    <details className="cad-ribbon-menu">
      <summary className={`cad-ribbon-btn ${activeInFamily ? "active" : ""}`} title={fallbackLabel}>
        <SummaryIcon size={20} />
        <span>{activeInFamily?.label ?? fallbackLabel}</span>
        <ChevronDown size={11} />
      </summary>
      <div className="cad-ribbon-popover">
        {tools.map((tool) => (
          <button
            className={tool.id === activeTool ? "active" : ""}
            key={tool.id}
            type="button"
            onClick={(event) => {
              onToolChange(tool.id);
              event.currentTarget.closest("details")?.removeAttribute("open");
            }}
          >
            <tool.icon size={14} />
            {tool.label}
          </button>
        ))}
      </div>
    </details>
  );
}

// Menu suspenso para acoes (importar/exportar): rotulo fixo, sem estado ativo.
function RibbonActionMenu({ label, icon: Icon, actions }: Readonly<{ label: string; icon: LucideIcon; actions: ReadonlyArray<RibbonAction> }>) {
  return (
    <details className="cad-ribbon-menu">
      <summary className="cad-ribbon-btn" title={label}>
        <Icon size={20} />
        <span>{label}</span>
        <ChevronDown size={11} />
      </summary>
      <div className="cad-ribbon-popover">
        {actions.map((action) => (
          <button
            key={action.label}
            type="button"
            title={action.title ?? action.label}
            onClick={(event) => {
              action.onSelect();
              event.currentTarget.closest("details")?.removeAttribute("open");
            }}
          >
            <action.icon size={14} />
            {action.label}
          </button>
        ))}
      </div>
    </details>
  );
}

function SnapCheckbox({ checked, label, onChange }: Readonly<{ checked: boolean; label: string; onChange(checked: boolean): void }>) {
  return (
    <label className="cad-ribbon-checkbox">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.currentTarget.checked)} />
      <span>{label}</span>
    </label>
  );
}
