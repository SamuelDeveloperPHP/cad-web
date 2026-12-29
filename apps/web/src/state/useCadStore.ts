import {
  AddBlockDefinitionsCommand,
  AddLayoutCommand,
  AttachXrefCommand,
  applyXrefs,
  findXrefByName,
  type CadXrefDefinition,
  UpsertImageDefinitionsCommand,
  ClearDocumentCommand,
  CommandRejectedError,
  LayoutScopedCommand,
  MoveLayoutCommand,
  NumberLayoutsCommand,
  planAnnotationRefresh,
  RefreshAnnotationsCommand,
  withTerrainFollow,
  RemoveLayoutCommand,
  RenameLayoutCommand,
  SetLayoutPaperCommand,
  createLayout,
  createLayoutFromSheet,
  duplicateLayout,
  findLayout,
  layoutWorkingDocument,
  numberLayoutSheets,
  uniqueLayoutName,
  viewportBoundingBox,
  viewportContainsPaperPoint,
  viewportModelWindow,
  viewportScaleLabel,
  fitViewportToBounds,
  UpdateEntityCommand,
  ReplaceDocumentCommand,
  CommandHistory,
  MarkBreaklinesCommand,
  type CommandGuard,
  RedefineBlockCommand,
  SetActiveLayerCommand,
  NO_LAYER_RESTRICTIONS,
  restrictedBlockUsage,
  type LayerRestrictions,
  SetAttributeDisplayCommand,
  SyncBlockAttributesCommand,
  attributeDefinitions,
  blockNamesContaining,
  blockRedefinitionProblem,
  createBlockEditDocument,
  documentBoundingBox,
  findBlockDefinition,
  type CadCommand,
  type CadDocument,
  type CadEntity,
  type CadLayout,
  type CreateLayoutOptions,
  type LayoutPaper,
  type SheetNumbering,
  type ViewportEntity
} from "@cad-web/cad-core";
import { clamp, convertUnit, type Point2D, type SnapResult, type SnapSettings } from "@cad-web/cad-geometry";
import { planLibraryImport, type ImportConflictStrategy, type LibraryBlock, type LibraryImportPlan } from "@cad-web/cad-library";
import {
  MAX_VIEWPORT_SCALE,
  MIN_VIEWPORT_SCALE,
  createViewport,
  panViewport,
  screenToWorld,
  viewportContentViewport,
  viewportFromContentViewport,
  worldToScreen,
  zoomExtents,
  zoomViewportAtScreenPoint,
  type ScreenSize,
  type Viewport
} from "@cad-web/cad-renderer";
import {
  InsertTool,
  InsertImageTool,
  type GradeLineTool,
  type CoordinateTableTool,
  type CoordinateTableSpec,
  type MultiLeaderTool,
  type MultiLeaderPreset,
  type GridTableTool,
  type GridTableSpec,
  ObjectSnapService,
  type AttributeDefinitionRequest,
  type HatchSettingsRequest,
  type AttributeValuesRequest,
  type CadPreview,
  type ToolContext,
  type ToolKeyboardEvent,
  type ToolMenuItem,
  type ToolPointerEvent,
  type ToolResult
} from "@cad-web/cad-tools";
import { describeXrefStatus, xrefManager, type XrefInfo } from "../services/xrefs";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  clearPersistedDocument,
  createDocumentPersister,
  createInitialDocument,
  clearBlockEditDraft,
  loadBlockEditDraft,
  loadPersistedDocument,
  persistBlockEditDraft,
  persistenceDelayMs,
  loadStoredDocument
} from "../services/cadDocumentStorage";
import { loadStoredSnapSettings, storeSnapSettings } from "../services/snapSettingsStorage";
import {
  DEFAULT_GUIDE_SETTINGS,
  loadStoredGuideSettings,
  storeGuideSettings,
  type GuideSettings
} from "../services/guideSettingsStorage";
import { createWebToolRegistry } from "../tools/toolRegistry";
import { downloadAttributesCsv } from "../services/cadJsonExport";
import { prepareImageFile } from "../services/imageAttach";

export type ActiveCadTool = "select" | "line" | "polyline" | "rectangle" | "viewport" | "circle" | "arc" | "ellipse" | "ellipseArc" | "spline" | "text" | "hatch" | "block" | "blockBase" | "insert" | "move" | "mirror" | "rotate" | "scale" | "stretch" | "offset" | "trim" | "extend" | "fillet" | "chamfer" | "array" | "arrayPolar" | "arrayPath" | "explode" | "burst" | "attdef" | "grade" | "erase" | "pan" | "zoomWindow" | "dimLinear" | "dimAligned" | "dimRadius" | "dimDiameter" | "dimAngular" | "levelMark" | "slopeMark" | "coordTable" | "insertImage" | "imageClip" | "xclip" | "mleader" | "mleaderadd" | "mleaderremove" | "gridTable";

// Janela de atributos aberta: valores pedidos por uma inserção, definição nova (ATTDEF) ou a edição de uma
// definição ou dos atributos de uma inserção.
// Janelas da topografia: georreferência, importar pontos, superfície (curvas de nível) e lista de pontos.
// Desenho da nuvem aberto no editor: id, nome e permissões do usuário no projeto.
export interface CloudDrawingInfo {
  id: string;
  name: string;
  permissions: string[];
}

export type XrefDialogMode = "manager" | "attach";

// Janelas das chamadas múltiplas e das tabelas em grade: aparência antes de posicionar, nova tabela e edições.
export type CalloutDialog =
  | Readonly<{ kind: "leaderStyle" }>
  | Readonly<{ kind: "newTable" }>
  | Readonly<{ kind: "editTable"; entityId: string }>
  | Readonly<{ kind: "editLeader"; entityId: string }>;

export type SurveyDialogKind = "georeference" | "convertGeoreference" | "import" | "surface" | "alignment" | "volumes" | "coordinates" | "surfaceVolume" | "terrain" | "exportPoints" | "platform" | "curves" | "superelevation" | "traverse";

export type AttributeDialog =
  | Readonly<{ kind: "values"; request: AttributeValuesRequest }>
  | Readonly<{ kind: "define"; request: AttributeDefinitionRequest }>
  | Readonly<{ kind: "editDefinition"; entityId: string }>
  | Readonly<{ kind: "editReference"; entityId: string }>
  | Readonly<{ kind: "hatch"; request: HatchSettingsRequest }>;

const ACTIVE_CAD_TOOLS: ReadonlySet<string> = new Set<ActiveCadTool>([
  "viewport",
  "burst",
  "attdef",
  "grade",
  "select",
  "line",
  "polyline",
  "rectangle",
  "circle",
  "arc",
  "ellipse",
  "ellipseArc",
  "spline",
  "text",
  "hatch",
  "block",
  "blockBase",
  "insert",
  "move",
  "mirror",
  "rotate",
  "scale",
  "stretch",
  "offset",
  "trim",
  "extend",
  "fillet",
  "chamfer",
  "array",
  "arrayPolar",
  "arrayPath",
  "explode",
  "erase",
  "pan",
  "zoomWindow",
  "dimLinear",
  "dimAligned",
  "dimRadius",
  "dimDiameter",
  "dimAngular",
  "levelMark",
  "slopeMark",
  "coordTable",
  "insertImage",
  "imageClip",
  "xclip",
  "mleader",
  "mleaderadd",
  "mleaderremove",
  "gridTable"
]);

// Um nível do editor de blocos: o documento de trabalho tem o seu próprio histórico.
type BlockEditLevel = Readonly<{
  name: string;
  history: CommandHistory;
  // null num nível recuperado de um rascunho: o enquadramento é recalculado ao fechar.
  returnViewport: Viewport | null;
  // Alterações por salvar que vieram de um rascunho, já sem histórico.
  recoveredChanges: boolean;
}>;

function hasUnsavedChanges(level: BlockEditLevel): boolean {
  return level.recoveredChanges || level.history.canUndo;
}

export type BlockEditState = Readonly<{
  // Blocos abertos, do primeiro ao que está na tela.
  names: ReadonlyArray<string>;
  basePoint: Point2D;
  dirty: boolean;
  forbiddenBlockNames: ReadonlySet<string>;
  // Entidades do desenho e dos níveis abaixo, que também usam definições de bloco.
  outerEntities: ReadonlyArray<CadEntity>;
}>;

// Dados para criar um layout pelo app: o `id` e a janela principal (id e escala) são resolvidos pelo store.
export type NewLayoutRequest = Readonly<{
  name: string;
  format: CreateLayoutOptions["format"];
  orientation: CreateLayoutOptions["orientation"];
  custom?: CreateLayoutOptions["custom"];
  sheet?: CreateLayoutOptions["sheet"];
  // false = layout sem janela principal.
  viewport?: boolean;
  // Numera as folhas dos layouts (FOLHA n/N e Desenho nº) junto, no mesmo desfazer.
  numbering?: SheetNumbering | false;
}>;

export type CadStore = Readonly<{
  // O que a tela edita: o desenho (Modelo) ou, com um layout aberto, o desenho com as entidades e a unidade (mm de
  // papel) do layout. Camadas, blocos e estilos são sempre os do desenho.
  document: CadDocument;
  // O desenho inteiro (modelo, layouts, camadas...), para exportar, plotar, salvar e criar folhas/templates.
  modelDocument: CadDocument;
  // O desenho inteiro com o conteúdo das referências externas carregadas (blocos, camadas e estilos virtuais): serve só
  // para ver, medir e exportar. Os comandos, o salvamento e o JSON usam sempre o `modelDocument`.
  effectiveModelDocument: CadDocument;
  // Estado de leitura de cada referência externa (pelo id).
  xrefInfos: ReadonlyMap<string, XrefInfo>;
  // Layout aberto (espaço de papel); null = Modelo.
  activeLayoutId: string | null;
  openLayout(id: string | null): void;
  createLayout(request: NewLayoutRequest): string | null;
  createLayoutFromSheet(sheetId: string, name?: string, numbering?: SheetNumbering | false): string | null;
  removeLayout(id: string): void;
  renameLayout(id: string, name: string): void;
  duplicateLayout(id: string): void;
  moveLayout(id: string, toIndex: number): void;
  setLayoutPaper(id: string, paper: LayoutPaper): void;
  numberLayouts(numbering?: SheetNumbering): Readonly<{ count: number; changed: number }> | null;
  // Abre o Modelo enquadrando o trecho que a janela mostra.
  goToViewportModel(viewport: ViewportEntity): void;
  // O layout aberto com a vista da janela ativa em andamento (pan/zoom ainda não gravados), para desenhar.
  activeLayout: CadLayout | undefined;
  // Edição do modelo através de uma janela (MSPACE, como no AutoCAD): a janela ativa, ou null no espaço papel.
  // Com ela ativa, `document` é o desenho (modelo) e `workViewport` o enquadramento do modelo dentro da janela.
  activeViewport: ViewportEntity | null;
  // Enquadramento em que o desenho é editado: o do papel/modelo ou, no MSPACE, o do modelo dentro da janela.
  workViewport: Viewport;
  // Ativa a janela (a primeira do layout sem id); false se não houver layout, janela ou se a vista dela estiver girada.
  enterModelSpace(viewportId?: string): boolean;
  // Volta ao espaço papel do layout.
  leaveModelSpace(): void;
  // Zoom em volta de um ponto da tela, no espaço papel/modelo ou dentro da janela ativa.
  zoomAt(screenPoint: Point2D, factor: number): void;
  // Janela do layout (ponto no papel) em que o ponto cai, para o clique ativá-la.
  viewportAtPaperPoint(point: Point2D): ViewportEntity | null;
  // Executa no desenho inteiro (sem o escopo do layout aberto): layouts, folhas, templates.
  // false quando o guarda do histórico recusou (entidade bloqueada por outra pessoa).
  executeModelCommand(command: CadCommand): boolean;
  viewport: Viewport;
  screenSize: ScreenSize;
  activeTool: ActiveCadTool;
  mouseWorld: Point2D;
  selectedEntityIds: ReadonlyArray<string>;
  preview: CadPreview | null;
  snapSettings: SnapSettings;
  snapResult: SnapResult | null;
  guideSettings: GuideSettings;
  orthoMode: boolean;
  gridVisible: boolean;
  activeToolReferencePoint: Point2D | null;
  // A ferramenta ativa espera texto livre na linha de comando (ex.: conteúdo do Text).
  activeToolAcceptsFreeText: boolean;
  canUndo: boolean;
  canRedo: boolean;
  message: string;
  setActiveTool(tool: ActiveCadTool): void;
  // Ativa a ferramenta Insert já com o bloco escolhido (painel de blocos).
  startBlockInsert(name: string): void;
  // Biblioteca de blocos: traz a definição (e as aninhadas) ao desenho em um único desfazer e, em `insertLibraryBlock`,
  // ativa a ferramenta Insert; se a inserção terminar sem nenhum bloco colocado, a importação é desfeita.
  addLibraryBlock(block: LibraryBlock, strategy?: ImportConflictStrategy): LibraryImportPlan;
  insertLibraryBlock(block: LibraryBlock, strategy?: ImportConflictStrategy): LibraryImportPlan;
  // Imagens raster: guarda o arquivo no navegador, traz a definição ao desenho e ativa Inserir imagem. Se a inserção
  // terminar sem a imagem colocada, a definição trazida só para ela sai do desenho. Devolve a mensagem de erro, se houver.
  attachImageFile(file: File): Promise<string | null>;
  setViewport(viewport: Viewport): void;
  setScreenSize(size: ScreenSize): void;
  setZoomScale(scale: number): void;
  zoomIn(): void;
  zoomOut(): void;
  zoomToExtents(): void;
  zoomToWindow(worldBounds: { minX: number; minY: number; maxX: number; maxY: number }): void;
  zoomPrevious(): void;
  setMouseWorld(point: Point2D): void;
  setSnapSettings(settings: SnapSettings): void;
  setGuideSettings(settings: GuideSettings): void;
  toggleCursorGuides(): void;
  toggleAxisLines(): void;
  toggleDynamicInput(): void;
  toggleOrtho(): void;
  toggleGrid(): void;
  panByScreenDelta(delta: Point2D): void;
  dispatchPointerDown(event: ToolPointerEvent): void;
  dispatchPointerMove(event: ToolPointerEvent): void;
  dispatchPointerUp(event: ToolPointerEvent): void;
  dispatchKeyDown(event: ToolKeyboardEvent): void;
  clearDocument(): void;
  // zoomToFit enquadra o desenho importado (útil para arquivos vindos de outros programas, como o DXF).
  // false quando há um bloco em edição e o desenho não foi aberto.
  importDocument(document: CadDocument, options?: Readonly<{ zoomToFit?: boolean }>): boolean;
  // Troca o desenho inteiro por um novo (ex.: criado de um template) com um único desfazer; false com bloco em edição.
  replaceDocument(document: CadDocument): boolean;
  blockEdit: BlockEditState | null;
  openBlockEditor(name: string): void;
  // Desenho da nuvem aberto no editor (base da colaboração em tempo real); null para arquivo local.
  cloudDrawing: CloudDrawingInfo | null;
  setCloudDrawing(info: CloudDrawingInfo | null): void;
  // Camadas de outras disciplinas no desenho da nuvem aberto: a pessoa vê, mas não altera.
  layerRestrictions: LayerRestrictions;
  setLayerRestrictions(restrictions: LayerRestrictions): void;
  // Troca a camada ativa sem entrar no desfazer.
  setActiveLayerSilently(layerId: string): void;
  // Guarda do histórico principal (bloqueio de entidades de outras pessoas); null remove.
  setCommandGuard(guard: CommandGuard | null): void;
  // Ponte da sincronização ao vivo: o histórico do desenho e a entrega de mudanças que vieram de outras pessoas.
  live: LiveBridge;
  // Mostra um aviso curto na linha de comando.
  notify(message: string): void;
  // Tira ids da seleção (ex.: entidades que outra pessoa bloqueou).
  deselectEntities(ids: ReadonlySet<string>): void;
  // Camadas do levantamento de onde as cotas e declividades do terreno são lidas (vazio = todas). Estado de sessão.
  terrainLayerIds: ReadonlyArray<string>;
  setTerrainLayerIds(ids: ReadonlyArray<string>): void;
  // Janela das referências externas (null = fechada); "attach" abre já na escolha da origem.
  xrefDialog: XrefDialogMode | null;
  openXrefDialog(mode?: XrefDialogMode): boolean;
  closeXrefDialog(): void;
  // Anexa a referência e entra no Insert para clicar o ponto de inserção (Esc sem inserir desfaz o anexo).
  attachXrefAndInsert(definition: CadXrefDefinition): void;
  surveyDialog: SurveyDialogKind | null;
  // Abre uma janela da topografia; false (com aviso) quando há um bloco em edição ou o desenho é um layout.
  openSurveyDialog(kind: SurveyDialogKind): boolean;
  // Passa as linhas e polilinhas selecionadas para a camada de linhas de quebra.
  markBreaklines(): void;
  // Ativa a ferramenta que desenha o greide clicando no perfil.
  startGradeLine(alignmentId: string): void;
  // Ativa a ferramenta que posiciona a tabela de coordenadas preparada pela janela.
  startCoordinateTable(spec: CoordinateTableSpec): void;
  // Ativa a chamada múltipla com a aparência escolhida na janela.
  startMultiLeader(preset: MultiLeaderPreset): void;
  // Ativa a tabela em grade preparada pela janela de nova tabela.
  startGridTable(spec: GridTableSpec): void;
  calloutDialog: CalloutDialog | null;
  openCalloutDialog(dialog: CalloutDialog): boolean;
  closeCalloutDialog(): void;
  // Relê o terreno e os objetos de origem das cotas, declividades e tabelas (ATUALIZARCOTAS).
  refreshAnnotations(): void;
  closeSurveyDialog(): void;
  attributeDialog: AttributeDialog | null;
  // Abre a janela da definição de atributo ou dos atributos da inserção; false quando a entidade não tem.
  openAttributeEditor(entityId: string): boolean;
  closeAttributeDialog(): void;
  saveBlockEditor(): void;
  cancelBlockEditor(): void;
  // true (com aviso) quando há um bloco em edição: abrir, salvar em arquivo ou nuvem e desenho novo esperam.
  isBlockedByBlockEdit(): boolean;
  cancelInteraction(): void;
  runCommandLine(command: string): void;
  // Itens do menu de contexto da ferramenta ativa no estado atual (ex.: grip ativo); null = sem menu.
  getActiveToolContextMenu(): ReadonlyArray<ToolMenuItem> | null;
  executeCommand(command: CadCommand): void;
  undo(): void;
  redo(): void;
}>;

const DEFAULT_VIEWPORT_SCALE = 8;
// Tempo parado depois de um pan ou zoom dentro da janela ativa até a vista ser gravada no layout (um desfazer só).
const VIEW_FLUSH_DELAY_MS = 450;

// Largura física alvo (em mm) mostrada ao abrir um documento vazio, para o enquadramento inicial não
// depender de um scale fixo arbitrário e a escala exibida começar próxima de 1:1.
const TARGET_VIEW_MM = 250;

// A função devolve um viewport que coloca a origem do mundo (0,0) no centro exato do render view.
function viewportCenteredOnOrigin(size: ScreenSize, scale: number): Viewport {
  return {
    scale,
    origin: {
      x: -size.width / (2 * scale),
      y: -size.height / (2 * scale)
    }
  };
}

// A função escolhe o enquadramento inicial: com entidades, ajusta aos limites do desenho (extents);
// vazio, centraliza a origem numa escala que mostra ~TARGET_VIEW_MM de largura física.
function initialViewport(size: ScreenSize, document: CadDocument): Viewport {
  const bounds = documentBoundingBox(document);

  if (bounds !== null) {
    return zoomExtents({ bounds, screenSize: size, paddingPixels: 48 });
  }

  const mmPerUnit = convertUnit(1, document.units, "mm");
  const targetUnits = TARGET_VIEW_MM / (mmPerUnit > 0 ? mmPerUnit : 1);
  const scale = clamp(size.width / targetUnits, MIN_VIEWPORT_SCALE, MAX_VIEWPORT_SCALE);

  return viewportCenteredOnOrigin(size, scale);
}

// O que a sincronização ao vivo precisa do store: o histórico do desenho (nunca o de um bloco em edição) e como
// mostrar na tela um documento que mudou por causa de outra pessoa (o histórico já o recebeu por `applyExternal`).
export interface LiveBridge {
  readonly history: CommandHistory;
  publish(document: CadDocument): void;
}

export function useCadStore(): CadStore {
  const toolRegistry = useMemo(() => createWebToolRegistry(), []);
  const [modelDocument, setDocument] = useState<CadDocument>(() => loadStoredDocument() ?? createInitialDocument());
  const [history] = useState(() => new CommandHistory(modelDocument));
  // Referências externas: o conteúdo lido pelo gerenciador (fora do documento) vira o desenho efetivo.
  const xrefSnapshot = useSyncExternalStore(xrefManager.subscribe, xrefManager.snapshot);
  const effectiveModel = useMemo(() => applyXrefs(modelDocument, xrefSnapshot.contents), [modelDocument, xrefSnapshot.contents]);
  // Layout (espaço de papel) aberto; o ref acompanha o estado para os comandos usarem sempre o layout atual.
  const [activeLayoutId, setActiveLayoutId] = useState<string | null>(null);
  const activeLayoutRef = useRef<string | null>(null);
  // Enquadramento de cada espaço (modelo e cada layout), para voltar a ele ao trocar de aba.
  const spaceViewportsRef = useRef(new Map<string, Viewport>());
  // MSPACE: a janela do layout ativa para editar o modelo através dela (null = espaço papel). O ref acompanha o estado.
  const [mspaceViewportId, setMspaceViewportId] = useState<string | null>(null);
  const mspaceRef = useRef<string | null>(null);
  // Vista da janela ativa em andamento (pan e zoom dentro dela): vira um único comando depois de um tempo parada.
  const [viewOverride, setViewOverride] = useState<Readonly<{ id: string; scale: number; center: Point2D }> | null>(null);
  const viewOverrideRef = useRef<Readonly<{ id: string; scale: number; center: Point2D }> | null>(null);
  const viewFlushTimerRef = useRef<number | null>(null);
  // O layout aberto, com a vista em andamento da janela ativa já aplicada (só para desenhar e converter ponteiro).
  const activeLayout = useMemo<CadLayout | undefined>(() => {
    const layout = activeLayoutId === null ? undefined : findLayout(modelDocument, activeLayoutId);

    if (layout === undefined || viewOverride === null) {
      return layout;
    }

    return {
      ...layout,
      entities: layout.entities.map((entity) => (entity.type === "viewport" && entity.id === viewOverride.id ? { ...entity, scale: viewOverride.scale, center: viewOverride.center } : entity))
    };
  }, [activeLayoutId, modelDocument, viewOverride]);
  const activeViewport = useMemo<ViewportEntity | null>(() => {
    if (mspaceViewportId === null || activeLayout === undefined) {
      return null;
    }

    const found = activeLayout.entities.find((entity) => entity.type === "viewport" && entity.id === mspaceViewportId);
    return found === undefined || found.type !== "viewport" ? null : found;
  }, [activeLayout, mspaceViewportId]);
  // O documento de trabalho: no Modelo (e no MSPACE) é o próprio desenho; num layout, o desenho com as entidades dele em mm de papel.
  const frozenInActive = activeViewport?.frozenLayerIds;
  const document = useMemo<CadDocument>(() => {
    if (activeLayoutId === null) {
      return effectiveModel;
    }

    if (activeViewport !== null) {
      // As camadas congeladas na janela não aparecem nela: nem para a seleção e os snaps, como se estivessem ocultas.
      const frozen = new Set(frozenInActive ?? []);
      return frozen.size === 0 ? effectiveModel : { ...effectiveModel, layers: effectiveModel.layers.map((layer) => (frozen.has(layer.id) ? { ...layer, visible: false } : layer)) };
    }

    return layoutWorkingDocument(effectiveModel, activeLayoutId) ?? effectiveModel;
  }, [activeLayoutId, activeViewport !== null, frozenInActive, effectiveModel]);
  // Pilha do editor de blocos; o ref acompanha o estado para os comandos usarem sempre o histórico do topo.
  const [editStack, setEditStack] = useState<ReadonlyArray<BlockEditLevel>>([]);
  const editStackRef = useRef<ReadonlyArray<BlockEditLevel>>([]);
  const activeHistory = useCallback(() => editStackRef.current[editStackRef.current.length - 1]?.history ?? history, [history]);
  const changeEditStack = useCallback((next: ReadonlyArray<BlockEditLevel>) => {
    editStackRef.current = next;
    setEditStack(next);
  }, []);
  const flushDraftRef = useRef<(() => void) | null>(null);
  const hasDraftRef = useRef(false);
  const scheduledDocumentRef = useRef<CadDocument | null>(null);
  // O gravador com debounce agrupa rajadas de edições em uma única escrita assíncrona no IndexedDB.
  const [persister] = useState(() => createDocumentPersister());
  // A hidratação sinaliza que o documento persistido já foi carregado; antes disso nada é regravado.
  const [hydrated, setHydrated] = useState(false);
  const [viewport, setViewport] = useState<Viewport>(() => createViewport({ x: -50, y: -30 }, DEFAULT_VIEWPORT_SCALE));
  // O enquadramento em que o desenho é editado: o do papel/modelo ou, no MSPACE, o do modelo dentro da janela ativa.
  const workViewport = useMemo<Viewport>(
    () => (activeViewport === null ? viewport : viewportContentViewport(activeViewport, modelDocument.units, viewport)),
    [activeViewport, modelDocument.units, viewport]
  );
  const mspaceStateRef = useRef<Readonly<{ viewport: ViewportEntity; paper: Viewport; units: CadDocument["units"] }> | null>(null);
  mspaceStateRef.current = activeViewport === null ? null : { viewport: activeViewport, paper: viewport, units: modelDocument.units };
  const [screenSize, setScreenSizeState] = useState<ScreenSize>({ width: 1, height: 1 });
  // A flag garante que a centralização inicial na origem aconteça só uma vez (não desfaz o pan/zoom do usuário depois).
  const viewportInitializedRef = useRef(false);
  const viewportHistoryRef = useRef<Viewport[]>([]);
  const [activeTool, setActiveToolState] = useState<ActiveCadTool>("select");
  const [attributeDialog, setAttributeDialog] = useState<AttributeDialog | null>(null);
  const [surveyDialog, setSurveyDialog] = useState<SurveyDialogKind | null>(null);
  const [xrefDialog, setXrefDialog] = useState<XrefDialogMode | null>(null);
  const [pendingXrefInsert, setPendingXrefInsert] = useState<Readonly<{ xrefId: string; name: string; command: CadCommand }> | null>(null);
  const [cloudDrawing, setCloudDrawing] = useState<CloudDrawingInfo | null>(null);
  const [layerRestrictions, setLayerRestrictions] = useState<LayerRestrictions>(NO_LAYER_RESTRICTIONS);
  const [mouseWorld, setMouseWorld] = useState<Point2D>({ x: 0, y: 0 });
  const [selectedEntityIds, setSelectedEntityIds] = useState<ReadonlyArray<string>>([]);
  const [preview, setPreview] = useState<CadPreview | null>(null);
  const [snapSettings, setSnapSettingsState] = useState<SnapSettings>(() => loadStoredSnapSettings());
  const [snapResult, setSnapResult] = useState<SnapResult | null>(null);
  const [guideSettings, setGuideSettingsState] = useState<GuideSettings>(() => loadStoredGuideSettings());
  // Ortho (trava H/V no tracado) e visibilidade do grid. Estado de sessao, sem persistencia.
  const [orthoMode, setOrthoMode] = useState(false);
  const [gridVisible, setGridVisible] = useState(true);
  const [terrainLayerIdsState, setTerrainLayerIds] = useState<ReadonlyArray<string>>([]);
  const [message, setMessageState] = useState<string>("");
  const messageTimeoutRef = useRef<number | null>(null);
  // O ref mantém o runCommandLine mais recente acessível dentro do prompt numérico adiado (raio do Fillet, distância do Chamfer).
  const runCommandLineRef = useRef<((command: string) => void) | null>(null);

  const showMessage = useCallback((msg: string) => {
    setMessageState(msg);
    if (messageTimeoutRef.current !== null) {
      window.clearTimeout(messageTimeoutRef.current);
    }
    messageTimeoutRef.current = window.setTimeout(() => setMessageState(""), 3000);
  }, []);

  const [historyAvailability, setHistoryAvailability] = useState(() => ({
    canUndo: history.canUndo,
    canRedo: history.canRedo
  }));
  const snapService = useMemo(() => new ObjectSnapService(snapSettings), [snapSettings]);

  const setSnapSettings = useCallback((settings: SnapSettings) => {
    setSnapSettingsState(settings);
    setSnapResult(null);
  }, []);

  const setGuideSettings = useCallback((settings: GuideSettings) => {
    setGuideSettingsState(settings);
  }, []);

  const toggleCursorGuides = useCallback(() => {
    setGuideSettingsState((current) => ({ ...current, cursorGuides: !current.cursorGuides }));
  }, []);

  const toggleOrtho = useCallback(() => setOrthoMode((current) => !current), []);

  const toggleGrid = useCallback(() => setGridVisible((current) => !current), []);

  const toggleAxisLines = useCallback(() => {
    setGuideSettingsState((current) => ({ ...current, axisLines: !current.axisLines }));
  }, []);

  const toggleDynamicInput = useCallback(() => {
    setGuideSettingsState((current) => ({ ...current, dynamicInput: !current.dynamicInput }));
  }, []);

  const setScreenSize = useCallback((size: ScreenSize) => {
    setScreenSizeState(size);
  }, []);

  // O documento só é regravado após a hidratação, agora de forma assíncrona e com debounce (fora do caminho de interação).
  useEffect(() => {
    if (!hydrated) {
      return;
    }

    // O desenho salvo é sempre o principal; o bloco em edição só entra nele ao ser salvo.
    if (scheduledDocumentRef.current !== history.currentDocument) {
      scheduledDocumentRef.current = history.currentDocument;
      persister.schedule(history.currentDocument);
    }
  }, [document, history, hydrated, persister]);

  // O rascunho do editor de blocos é gravado à parte, com o mesmo critério de espera do desenho.
  useEffect(() => {
    if (!hydrated) {
      return;
    }

    if (editStack.length === 0) {
      // Só ao sair do editor, e depois de o desenho (já com o bloco salvo) estar gravado.
      if (hasDraftRef.current) {
        hasDraftRef.current = false;
        void persister.flush().then(clearBlockEditDraft);
      }
      return;
    }

    hasDraftRef.current = true;
    const write = () => {
      flushDraftRef.current = null;
      void persistBlockEditDraft(editStack.map((level) => ({ name: level.name, document: level.history.currentDocument, dirty: hasUnsavedChanges(level) })));
    };
    const timer = window.setTimeout(write, persistenceDelayMs(history.currentDocument.entities.length));
    flushDraftRef.current = () => {
      window.clearTimeout(timer);
      write();
    };

    return () => {
      window.clearTimeout(timer);
      flushDraftRef.current = null;
    };
  }, [document, editStack, history, hydrated, persister]);

  // Ao ocultar a aba ou sair da página, a gravação pendente é descarregada imediatamente para não perder a última edição.
  useEffect(() => {
    const flush = () => {
      void persister.flush();
      flushDraftRef.current?.();
    };

    const handleVisibility = () => {
      if (window.document.visibilityState === "hidden") {
        flush();
      }
    };

    window.addEventListener("pagehide", flush);
    window.document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      window.removeEventListener("pagehide", flush);
      window.document.removeEventListener("visibilitychange", handleVisibility);
      persister.dispose();
    };
  }, [persister]);

  useEffect(() => {
    storeSnapSettings(snapSettings);
  }, [snapSettings]);

  useEffect(() => {
    storeGuideSettings(guideSettings);
  }, [guideSettings]);

  const publishDocument = useCallback((nextDocument: CadDocument) => {
    setDocument(nextDocument);
    const current = activeHistory();
    setHistoryAvailability({
      canUndo: current.canUndo,
      canRedo: current.canRedo
    });
  }, [activeHistory]);

  // A hidratação carrega o documento persistido (IndexedDB, com migração do localStorage legado) uma única vez.
  useEffect(() => {
    let cancelled = false;

    Promise.all([loadPersistedDocument(), loadBlockEditDraft()])
      .then(([loaded, draft]) => {
        if (cancelled) {
          return;
        }

        if (loaded !== null) {
          history.replaceDocument(loaded);
          publishDocument(loaded);
        }

        // Um bloco que estava em edição volta aberto, desde que ainda exista no desenho.
        const first = draft[0];

        if (first !== undefined && findBlockDefinition(history.currentDocument.blocks, first.name) !== undefined) {
          const levels = draft.map((level) => ({
            name: level.name,
            history: new CommandHistory(level.document),
            returnViewport: null,
            recoveredChanges: level.dirty
          }));
          changeEditStack(levels);
          publishDocument(levels[levels.length - 1]!.history.currentDocument);
        } else if (first !== undefined) {
          void clearBlockEditDraft();
        }

        setHydrated(true);
      })
      .catch(() => {
        if (!cancelled) {
          setHydrated(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [changeEditStack, history, publishDocument]);

  // O enquadramento inicial acontece uma única vez, quando a hidratação terminou e a tela já foi medida:
  // com desenho persistido ajusta aos limites (extents); vazio, mostra ~TARGET_VIEW_MM de largura física.
  useEffect(() => {
    if (viewportInitializedRef.current || !hydrated) {
      return;
    }

    if (!(screenSize.width > 1 && screenSize.height > 1)) {
      return;
    }

    viewportInitializedRef.current = true;
    setViewport(initialViewport(screenSize, document));
  }, [hydrated, screenSize, document]);

  // Num layout, o comando age nas entidades dele (e leva camadas/blocos/estilos ao desenho) num único histórico.
  // Comando recusado pelo guarda do histórico (entidade bloqueada por outra pessoa): avisa e segue sem aplicar.
  const reportRejected = useCallback(
    (error: unknown): boolean => {
      if (error instanceof CommandRejectedError) {
        showMessage(error.message);
        return true;
      }

      return false;
    },
    [showMessage]
  );

  const executeModelCommand = useCallback(
    (command: CadCommand) => {
      try {
        const history = activeHistory();
        // As cotas e declividades ligadas ao terreno o releem quando o comando as move, no mesmo desfazer.
        publishDocument(history.execute(withTerrainFollow(command, history.currentDocument)));
        return true;
      } catch (error) {
        if (reportRejected(error)) {
          return false;
        }

        throw error;
      }
    },
    [activeHistory, publishDocument, reportRejected]
  );

  const applyCommand = useCallback(
    (command: CadCommand) => {
      const layoutId = activeLayoutRef.current;
      // No MSPACE a edição é do modelo, não do papel: o comando vale no desenho, sem o escopo do layout.
      executeModelCommand(layoutId === null || mspaceRef.current !== null ? command : new LayoutScopedCommand(layoutId, command));
    },
    [executeModelCommand]
  );

  const topLevel = editStack[editStack.length - 1];
  const blockEdit = useMemo<BlockEditState | null>(() => {
    if (topLevel === undefined) {
      return null;
    }

    const names = editStack.map((level) => level.name);
    const forbidden = new Set([...names, ...blockNamesContaining(document.blocks, topLevel.name)]);

    return {
      names,
      basePoint: findBlockDefinition(document.blocks, topLevel.name)?.basePoint ?? { x: 0, y: 0 },
      dirty: hasUnsavedChanges(topLevel),
      forbiddenBlockNames: forbidden,
      outerEntities: [history.currentDocument, ...editStack.slice(0, -1).map((level) => level.history.currentDocument)].flatMap((outer) => outer.entities)
    };
  }, [document, editStack, history, topLevel]);

  const createToolContext = useCallback(
    (): ToolContext => ({
      document,
      selection: { entityIds: selectedEntityIds },
      viewport: workViewport,
      snapService,
      commandBus: {
        execute: applyCommand
      },
      orthoMode,
      blockEdit: blockEdit === null ? null : { name: blockEdit.names[blockEdit.names.length - 1]!, forbiddenBlockNames: blockEdit.forbiddenBlockNames },
      // Os limites do modelo só são calculados quando a ferramenta de janela os pede.
      layout: activeLayoutId === null || activeViewport !== null
        ? null
        : {
            id: activeLayoutId,
            get modelBounds() {
              return documentBoundingBox(effectiveModel);
            },
            modelUnits: modelDocument.units
          },
      units: document.units,
      precision: 3,
      // Fator mm por unidade de trabalho: converte o que o usuário digita (na unidade selecionada) para a base.
      unitScale: convertUnit(1, document.displayUnit || document.units, document.units),
      // Só as camadas que o desenho ainda tem; se nenhuma sobrou, valem todas (não fica sem terreno em silêncio).
      terrainLayerIds: terrainLayerIdsState.filter((id) => modelDocument.layers.some((layer) => layer.id === id)),
      setPreview,
      clearPreview: () => setPreview(null),
      selectEntities: setSelectedEntityIds,
      clearSelection: () => setSelectedEntityIds([]),
      executeCommand: applyCommand,
      showMessage,
      requestNumericInput: (options) => {
        // O valor numérico (raio do Fillet, distância do Chamfer) é coletado por um prompt e encaminhado à ferramenta ativa.
        // O prompt é adiado para depois do commit da troca de ferramenta, para o valor ir à ferramenta recém-ativada e não à anterior.
        const suggested = options.defaultValue !== undefined ? String(options.defaultValue) : "";
        // O prompt indica a unidade de trabalho ativa, já que o valor digitado é interpretado nela.
        const workingUnit = document.displayUnit || document.units;
        const promptWithUnit = `${options.prompt} (${workingUnit})`;
        window.setTimeout(() => {
          const answer = window.prompt(promptWithUnit, suggested);
          if (answer !== null && answer.trim() !== "") {
            runCommandLineRef.current?.(answer.trim());
          }
        }, 0);
      },
      // Adiadas para depois do clique que as pediu, que senão tiraria o foco da janela recém-aberta.
      requestAttributeValues: (request) => {
        window.setTimeout(() => setAttributeDialog({ kind: "values", request }), 0);
      },
      requestAttributeDefinition: (request) => {
        window.setTimeout(() => setAttributeDialog({ kind: "define", request }), 0);
      },
      requestHatchSettings: (request) => {
        window.setTimeout(() => setAttributeDialog({ kind: "hatch", request }), 0);
      },
      cancelCurrentTool: () => setPreview(null)
    }),
    [activeLayoutId, activeViewport, applyCommand, blockEdit, document, effectiveModel, modelDocument, orthoMode, selectedEntityIds, snapService, terrainLayerIdsState, workViewport]
  );

  const updateSnapResultFromPointer = useCallback((event: ToolPointerEvent, context: ToolContext) => {
    // O marcador de snap também considera a geometria em andamento da ferramenta ativa (ex.: fechar polyline).
    const tool = toolRegistry.resolve(activeTool);
    const extraEntities = tool?.getSnapEntities?.() ?? [];
    // O ponto de referência da ferramenta ativa habilita os marcadores de perpendicular e tangente.
    const referencePoint = tool?.getSnapReferencePoint?.() ?? undefined;
    const result = context.snapService.findSnap(event, context, extraEntities, referencePoint);
    // Sem snap, o resultado ainda interessa enquanto houver extremidades adquiridas para marcar.
    setSnapResult(result?.snapped === true || (result?.acquired?.length ?? 0) > 0 ? result : null);
  }, [activeTool, toolRegistry]);

  // O que o rastreamento adquiriu não vale para outro comando, outro espaço nem um desenho alterado.
  useEffect(() => {
    snapService.resetTracking();
  }, [snapService, activeTool, activeLayoutId, modelDocument]);

  const processToolResult = useCallback((result: ToolResult) => {
    if (result.type === "preview") {
      setPreview(result.preview);
      return;
    }

    if (result.type === "cancel" || result.type === "complete") {
      setPreview(null);
    }

    // A tabela de coordenadas, a imagem inserida e o recorte são feitos uma vez e devolvem o controle à seleção.
    if (result.type === "complete" && (activeTool === "coordTable" || activeTool === "insertImage" || activeTool === "imageClip" || activeTool === "xclip" || activeTool === "mleader" || activeTool === "mleaderadd" || activeTool === "mleaderremove" || activeTool === "gridTable")) {
      setActiveToolState("select");
      setSnapResult(null);
    }
  }, [activeTool]);

  const undo = useCallback(() => {
    try {
      publishDocument(activeHistory().undo());
    } catch (error) {
      if (!reportRejected(error)) {
        throw error;
      }
    }

    setPreview(null);
    setSnapResult(null);
  }, [activeHistory, publishDocument, reportRejected]);

  const redo = useCallback(() => {
    try {
      publishDocument(activeHistory().redo());
    } catch (error) {
      if (!reportRejected(error)) {
        throw error;
      }
    }

    setPreview(null);
    setSnapResult(null);
  }, [activeHistory, publishDocument, reportRejected]);

  const setActiveTool = useCallback(
    (tool: ActiveCadTool) => {
      // As janelas são do papel: com uma delas ativa (MSPACE) a ferramenta não cabe.
      if (tool === "viewport" && mspaceRef.current !== null) {
        showMessage("Volte ao papel (botão MODELO nas abas ou PSPACE) para criar janelas.");
        return;
      }

      const context = createToolContext();

      if (activeTool !== "pan") {
        toolRegistry.resolve(activeTool)?.deactivate(context);
      }

      setPreview(null);
      setSnapResult(null);
      setActiveToolState(tool);

      if (tool !== "pan") {
        toolRegistry.resolve(tool)?.activate(context);
      }
    },
    [activeTool, createToolContext, showMessage, toolRegistry]
  );

  const startBlockInsert = useCallback(
    (name: string) => {
      const insertTool = toolRegistry.resolve("insert");

      if (insertTool !== null && "presetBlock" in insertTool) {
        (insertTool as InsertTool).presetBlock(name);
      }

      setActiveTool("insert");
    },
    [setActiveTool, toolRegistry]
  );

  // O Insert só pode ser ativado depois que o desenho com as definições novas foi publicado (o contexto da ferramenta
  // usa o documento do render); por isso o pedido espera aqui até o próximo efeito.
  const [pendingLibraryInsert, setPendingLibraryInsert] = useState<Readonly<{ name: string; imported: CadCommand | null }> | null>(null);

  const addLibraryBlock = useCallback(
    (block: LibraryBlock, strategy: ImportConflictStrategy = "rename"): LibraryImportPlan => {
      const plan = planLibraryImport(activeHistory().currentDocument.blocks, block, strategy);

      if (plan.add.length > 0) {
        applyCommand(new AddBlockDefinitionsCommand(plan.add));
      }

      return plan;
    },
    [activeHistory, applyCommand]
  );

  const insertLibraryBlock = useCallback(
    (block: LibraryBlock, strategy: ImportConflictStrategy = "rename"): LibraryImportPlan => {
      const plan = planLibraryImport(activeHistory().currentDocument.blocks, block, strategy);
      let imported: CadCommand | null = null;

      if (plan.add.length > 0) {
        imported = new AddBlockDefinitionsCommand(plan.add);
        applyCommand(imported);
      }

      setPendingLibraryInsert({ name: plan.blockName, imported });
      return plan;
    },
    [activeHistory, applyCommand]
  );

  useEffect(() => {
    if (pendingLibraryInsert === null) {
      return;
    }

    const { name, imported } = pendingLibraryInsert;
    const insertTool = toolRegistry.resolve("insert");

    setPendingLibraryInsert(null);

    if (insertTool !== null && "presetBlock" in insertTool) {
      (insertTool as InsertTool).presetBlock(name, (placed) => {
        // Nada foi inserido: a definição trazida só para essa inserção sai do desenho (se ainda for a última operação).
        if (placed === 0 && imported !== null && activeHistory().lastCommand === imported) {
          publishDocument(activeHistory().undo());
        }
      });
    }

    setActiveTool("insert");
  }, [pendingLibraryInsert, toolRegistry, setActiveTool, activeHistory, publishDocument]);

  // Anexar referência: espera a origem ser lida (o bloco virtual só existe depois) e então entra no Insert; sem inserir
  // nada (Esc), o anexo sai do desenho se ainda for a última operação. Se a leitura falhar, a referência fica anexada e o
  // Gerenciador mostra o motivo.
  useEffect(() => {
    if (pendingXrefInsert === null) {
      return;
    }

    const status = xrefSnapshot.infos.get(pendingXrefInsert.xrefId)?.status;

    if (status === undefined || status === "loading") {
      return;
    }

    const { name, command } = pendingXrefInsert;

    setPendingXrefInsert(null);

    if (status !== "loaded") {
      showMessage(`A referência "${name}" foi anexada, mas não pôde ser lida (${describeXrefStatus(xrefSnapshot.infos.get(pendingXrefInsert.xrefId)!).toLowerCase()}). Veja o Gerenciador de referências.`);
      return;
    }

    const insertTool = toolRegistry.resolve("insert");

    if (insertTool !== null && "presetBlock" in insertTool) {
      (insertTool as InsertTool).presetBlock(name, (placed) => {
        if (placed === 0 && activeHistory().lastCommand === command) {
          publishDocument(activeHistory().undo());
        }
      });
    }

    setActiveTool("insert");
  }, [pendingXrefInsert, xrefSnapshot.infos, toolRegistry, setActiveTool, activeHistory, publishDocument, showMessage]);

  // Inserir imagem: o arquivo é guardado e a definição entra no desenho (um comando) antes de a ferramenta ativar, para o
  // fantasma já mostrar a imagem de verdade. O pedido espera aqui até o desenho com a definição ser publicado.
  const [pendingImageInsert, setPendingImageInsert] = useState<Readonly<{ imageId: string; imported: CadCommand | null }> | null>(null);

  const attachImageFile = useCallback(
    async (file: File): Promise<string | null> => {
      const prepared = await prepareImageFile(file, activeHistory().currentDocument.images ?? [], () => `img_${crypto.randomUUID()}`);

      if (!prepared.ok) {
        showMessage(prepared.message);
        return prepared.message;
      }

      let imported: CadCommand | null = null;

      if (prepared.isNew) {
        imported = new UpsertImageDefinitionsCommand([prepared.definition]);

        if (!executeModelCommand(imported)) {
          return "O desenho não aceitou a imagem (alteração bloqueada por outra pessoa).";
        }
      }

      setPendingImageInsert({ imageId: prepared.definition.id, imported });
      return null;
    },
    [activeHistory, executeModelCommand, showMessage]
  );

  useEffect(() => {
    if (pendingImageInsert === null) {
      return;
    }

    const { imageId, imported } = pendingImageInsert;
    const insertImageTool = toolRegistry.resolve("insertImage");

    setPendingImageInsert(null);

    if (insertImageTool !== null && "presetImage" in insertImageTool) {
      (insertImageTool as InsertImageTool).presetImage(imageId, (placed) => {
        // Nada foi inserido: a definição trazida só para essa inserção sai do desenho (se ainda for a última operação).
        if (placed === 0 && imported !== null && activeHistory().lastCommand === imported) {
          publishDocument(activeHistory().undo());
        }
      });
    }

    setActiveTool("insertImage");
  }, [pendingImageInsert, toolRegistry, setActiveTool, activeHistory, publishDocument]);

  const dispatchToActiveTool = useCallback(
    (dispatch: (toolId: ActiveCadTool, context: ToolContext) => ToolResult) => {
      if (activeTool === "pan") {
        return;
      }

      const context = createToolContext();
      processToolResult(dispatch(activeTool, context));
    },
    [activeTool, createToolContext, processToolResult]
  );

  // ----- Vista da janela ativa (MSPACE) -----

  // Grava no layout a vista em andamento da janela ativa, num único comando que o usuário desfaz de uma vez.
  const flushViewOverride = useCallback(() => {
    if (viewFlushTimerRef.current !== null) {
      window.clearTimeout(viewFlushTimerRef.current);
      viewFlushTimerRef.current = null;
    }

    const pending = viewOverrideRef.current;
    const layoutId = activeLayoutRef.current;
    viewOverrideRef.current = null;
    setViewOverride(null);

    if (pending === null || layoutId === null) {
      return;
    }

    executeModelCommand(new LayoutScopedCommand(layoutId, new UpdateEntityCommand(pending.id, { scale: pending.scale, center: pending.center })));
  }, [executeModelCommand]);
  const flushViewOverrideRef = useRef(flushViewOverride);
  flushViewOverrideRef.current = flushViewOverride;

  // Define o enquadramento em que o desenho é editado: o do papel/modelo, ou, no MSPACE, o do modelo dentro da janela
  // (a escala e o centro dela mudam; a janela travada não deixa).
  const setWorkViewport = useCallback(
    (next: Viewport) => {
      const state = mspaceStateRef.current;

      if (state === null) {
        setViewport(next);
        return;
      }

      if (state.viewport.locked === true) {
        showMessage("Janela travada: destrave-a nas propriedades para mudar a vista.");
        return;
      }

      const applied = viewportFromContentViewport(state.viewport, state.units, state.paper, next);

      if (applied === null) {
        return;
      }

      const override = { id: state.viewport.id, ...applied };
      viewOverrideRef.current = override;
      setViewOverride(override);

      if (viewFlushTimerRef.current !== null) {
        window.clearTimeout(viewFlushTimerRef.current);
      }

      viewFlushTimerRef.current = window.setTimeout(() => flushViewOverrideRef.current(), VIEW_FLUSH_DELAY_MS);
    },
    [showMessage]
  );

  // O enquadramento atual da edição lido na hora (sem esperar a próxima renderização).
  const currentWorkViewport = useCallback((): Viewport | null => {
    const state = mspaceStateRef.current;
    return state === null ? null : viewportContentViewport(state.viewport, state.units, state.paper);
  }, []);

  const updateWorkViewport = useCallback(
    (update: (current: Viewport) => Viewport) => {
      const content = currentWorkViewport();

      if (content === null) {
        setViewport(update);
        return;
      }

      setWorkViewport(update(content));
    },
    [currentWorkViewport, setWorkViewport]
  );

  // O ponto da tela em volta do qual o zoom por botão gira: o centro da tela ou, no MSPACE, o centro da janela.
  const workPivot = useCallback((): Point2D => {
    const state = mspaceStateRef.current;

    if (state === null) {
      return { x: screenSize.width / 2, y: screenSize.height / 2 };
    }

    const box = viewportBoundingBox(state.viewport);
    return worldToScreen({ x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 }, state.paper);
  }, [screenSize]);

  const panByScreenDelta = useCallback(
    (delta: Point2D) => {
      updateWorkViewport((current) => panViewport(current, delta));
    },
    [updateWorkViewport]
  );

  // O histórico guarda o viewport anterior a cada zoom discreto para alimentar o Zoom Previous.
  const pushViewportHistory = useCallback((previous: Viewport) => {
    const history = viewportHistoryRef.current;
    const last = history[history.length - 1];

    // Evita empilhar viewports idênticos consecutivos e limita o tamanho do histórico.
    if (last !== undefined && last.scale === previous.scale && last.origin.x === previous.origin.x && last.origin.y === previous.origin.y) {
      return;
    }

    history.push(previous);

    if (history.length > 30) {
      history.shift();
    }
  }, []);

  const zoomAround = useCallback(
    (pivot: Point2D, factorOrScale: Readonly<{ factor: number } | { scale: number }>) => {
      updateWorkViewport((current) => {
        pushViewportHistory(current);
        const target = "factor" in factorOrScale ? current.scale * factorOrScale.factor : factorOrScale.scale;
        const clampedScale = clamp(target, MIN_VIEWPORT_SCALE, MAX_VIEWPORT_SCALE);
        // O zoom mantém fixo o ponto de mundo sob o pivô, evitando saltos de posição.
        const worldPivot = screenToWorld(pivot, current);

        return {
          scale: clampedScale,
          origin: {
            x: worldPivot.x - pivot.x / clampedScale,
            y: worldPivot.y - pivot.y / clampedScale
          }
        };
      });
    },
    [pushViewportHistory, updateWorkViewport]
  );

  const setZoomScale = useCallback((nextScale: number) => zoomAround(workPivot(), { scale: nextScale }), [workPivot, zoomAround]);
  const zoomIn = useCallback(() => zoomAround(workPivot(), { factor: 1.25 }), [workPivot, zoomAround]);
  const zoomOut = useCallback(() => zoomAround(workPivot(), { factor: 1 / 1.25 }), [workPivot, zoomAround]);

  // Zoom da roda do mouse: em volta do cursor, no papel/modelo ou dentro da janela ativa.
  const zoomAt = useCallback(
    (screenPoint: Point2D, factor: number) => {
      updateWorkViewport((current) => zoomViewportAtScreenPoint(current, screenPoint, factor));
    },
    [updateWorkViewport]
  );

  const zoomToExtents = useCallback(() => {
    const state = mspaceStateRef.current;

    // No MSPACE o "extents" enquadra o modelo inteiro dentro da janela, na maior escala padrão que cabe.
    if (state !== null) {
      const bounds = documentBoundingBox(activeHistory().currentDocument);

      if (bounds === null) {
        return;
      }

      const fit = fitViewportToBounds(state.viewport, bounds, state.units);
      setWorkViewport(viewportContentViewport({ ...state.viewport, scale: fit.scale, center: fit.center }, state.units, state.paper));
      return;
    }

    const layout = activeLayoutId === null ? undefined : findLayout(modelDocument, activeLayoutId);
    const bounds = layout === undefined ? documentBoundingBox(document) : { minX: 0, minY: 0, maxX: layout.paper.widthMm, maxY: layout.paper.heightMm };

    setViewport((current) => {
      pushViewportHistory(current);

      if (bounds === null) {
        // Sem entidades, o zoom volta ao enquadramento padrão com a origem (0,0) no centro do render view.
        return viewportCenteredOnOrigin(screenSize, DEFAULT_VIEWPORT_SCALE);
      }

      return zoomExtents({ bounds, screenSize, paddingPixels: 48 });
    });
  }, [activeHistory, activeLayoutId, document, modelDocument, pushViewportHistory, screenSize, setWorkViewport]);

  const zoomToWindow = useCallback(
    (worldBounds: { minX: number; minY: number; maxX: number; maxY: number }) => {
      // O Zoom Window enquadra o retângulo escolhido; caixas muito pequenas são ignoradas para evitar zoom exagerado acidental.
      const width = worldBounds.maxX - worldBounds.minX;
      const height = worldBounds.maxY - worldBounds.minY;

      if (!(width > 1e-6) || !(height > 1e-6)) {
        return;
      }

      const state = mspaceStateRef.current;

      // No MSPACE a janela do mouse é do modelo: a escala exata em que ela preenche a janela do layout.
      if (state !== null) {
        const fit = fitViewportToBounds(state.viewport, worldBounds, state.units, { fill: 1, standard: false });
        const content = viewportContentViewport({ ...state.viewport, scale: fit.scale, center: fit.center }, state.units, state.paper);
        pushViewportHistory(viewportContentViewport(state.viewport, state.units, state.paper));
        setWorkViewport(content);
        return;
      }

      setViewport((current) => {
        pushViewportHistory(current);
        return zoomExtents({ bounds: worldBounds, screenSize, paddingPixels: 8 });
      });
    },
    [pushViewportHistory, screenSize, setWorkViewport]
  );

  const zoomPrevious = useCallback(() => {
    const previous = viewportHistoryRef.current.pop();

    if (previous !== undefined) {
      setWorkViewport(previous);
    }
  }, [setWorkViewport]);

  const dispatchPointerDown = useCallback(
    (event: ToolPointerEvent) => {
      dispatchToActiveTool((toolId, context) => {
        updateSnapResultFromPointer(event, context);
        const result = toolRegistry.resolve(toolId)?.onPointerDown(event, context) ?? { type: "none" };
        // Como no AutoCAD, escolhido o ponto o rastreamento recomeça.
        context.snapService.resetTracking?.();
        return result;
      });
    },
    [dispatchToActiveTool, toolRegistry, updateSnapResultFromPointer]
  );

  const dispatchPointerMove = useCallback(
    (event: ToolPointerEvent) => {
      dispatchToActiveTool((toolId, context) => {
        updateSnapResultFromPointer(event, context);
        return toolRegistry.resolve(toolId)?.onPointerMove(event, context) ?? { type: "none" };
      });
    },
    [dispatchToActiveTool, toolRegistry, updateSnapResultFromPointer]
  );

  const dispatchPointerUp = useCallback(
    (event: ToolPointerEvent) => {
      dispatchToActiveTool((toolId, context) => {
        updateSnapResultFromPointer(event, context);
        return toolRegistry.resolve(toolId)?.onPointerUp(event, context) ?? { type: "none" };
      });
    },
    [dispatchToActiveTool, toolRegistry, updateSnapResultFromPointer]
  );

  const runEraseTool = useCallback(
    (event: ToolKeyboardEvent) => {
      const context = createToolContext();
      processToolResult(toolRegistry.resolve("erase")?.onKeyDown(event, context) ?? { type: "none" });
      setSelectedEntityIds([]);
    },
    [createToolContext, processToolResult, toolRegistry]
  );

  const dispatchKeyDown = useCallback(
    (event: ToolKeyboardEvent) => {
      if (event.key === "Escape") {
        if (activeTool === "zoomWindow") {
          // Esc encerra o modo Zoom Window e volta para a seleção.
          setActiveTool("select");
          return;
        }

        // A ferramenta ativa cancela sua operação em andamento (reset interno e limpeza do preview).
        if (activeTool !== "pan") {
          dispatchToActiveTool((toolId, context) => toolRegistry.resolve(toolId)?.onKeyDown(event, context) ?? { type: "none" });
        }

        // Fora da Select, o Esc encerra o comando: devolve o controle à ferramenta Select e libera o objeto.
        // Na própria Select, o Esc já é tratado em estágios pela ferramenta (cancela grip, cancela janela, limpa seleção).
        if (activeTool !== "select") {
          setActiveTool("select");
          setSelectedEntityIds([]);
        }

        setPreview(null);
        setSnapResult(null);
        return;
      }

      // A ferramenta ativa pode reivindicar teclas antes dos atalhos globais (ex.: Delete remove o vértice
      // do grip ativo em vez de apagar a entidade selecionada).
      const claimingTool = activeTool !== "pan" ? toolRegistry.resolve(activeTool) : null;

      if (claimingTool?.claimsKeyDown?.(event) === true) {
        dispatchToActiveTool((toolId, context) => toolRegistry.resolve(toolId)?.onKeyDown(event, context) ?? { type: "none" });
        return;
      }

      if (event.key === "Delete") {
        runEraseTool(event);
        return;
      }

      if (event.ctrlKey && event.key.toLowerCase() === "z") {
        undo();
        return;
      }

      if (event.ctrlKey && event.key.toLowerCase() === "y") {
        redo();
        return;
      }

      if (event.key.toLowerCase() === "l") {
        setActiveTool("line");
        return;
      }

      if (event.key.toLowerCase() === "m") {
        setActiveTool("move");
        return;
      }

      if (event.key.toLowerCase() === "o") {
        setActiveTool("offset");
        return;
      }

      if (event.key.toLowerCase() === "t") {
        setActiveTool("trim");
        return;
      }

      if (event.key.toLowerCase() === "f") {
        setActiveTool("fillet");
        return;
      }

      dispatchToActiveTool((toolId, context) => toolRegistry.resolve(toolId)?.onKeyDown(event, context) ?? { type: "none" });
    },
    [activeTool, dispatchToActiveTool, redo, runEraseTool, setActiveTool, toolRegistry, undo]
  );

  const clearDocument = useCallback(() => {
    applyCommand(new ClearDocumentCommand());
    setSelectedEntityIds([]);
    setPreview(null);
    setSnapResult(null);

    // No editor de blocos só o conteúdo do bloco é limpo.
    if (editStackRef.current.length === 0) {
      void clearPersistedDocument();
    }
  }, [applyCommand]);

  const isBlockedByBlockEdit = useCallback(() => {
    if (editStackRef.current.length === 0) {
      return false;
    }

    showMessage("Salve ou cancele a edição do bloco antes.");
    return true;
  }, [showMessage]);

  // Sai do espaço de papel sem passos de interação (o desenho aberto foi trocado); volta ao enquadramento do modelo.
  const leaveLayout = useCallback(() => {
    if (activeLayoutRef.current === null) {
      return;
    }

    activeLayoutRef.current = null;
    setActiveLayoutId(null);
    mspaceRef.current = null;
    setMspaceViewportId(null);
    viewOverrideRef.current = null;
    setViewOverride(null);
    viewportHistoryRef.current = [];
    const saved = spaceViewportsRef.current.get("model");
    spaceViewportsRef.current.clear();

    if (saved !== undefined) {
      setViewport(saved);
    }
  }, []);

  const importDocument = useCallback((nextDocument: CadDocument, options: Readonly<{ zoomToFit?: boolean }> = {}) => {
    if (isBlockedByBlockEdit()) {
      return false;
    }

    history.replaceDocument(nextDocument);
    setCloudDrawing(null);
    leaveLayout();
    publishDocument(nextDocument);
    setSelectedEntityIds([]);
    setPreview(null);
    setSnapResult(null);

    if (options.zoomToFit === true) {
      const bounds = documentBoundingBox(nextDocument);
      setViewport(bounds === null ? viewportCenteredOnOrigin(screenSize, DEFAULT_VIEWPORT_SCALE) : zoomExtents({ bounds, screenSize, paddingPixels: 48 }));
    }

    return true;
  }, [history, isBlockedByBlockEdit, leaveLayout, publishDocument, screenSize]);

  const replaceDocument = useCallback((nextDocument: CadDocument) => {
    if (isBlockedByBlockEdit()) {
      return false;
    }

    leaveLayout();

    if (!executeModelCommand(new ReplaceDocumentCommand(nextDocument, "Starts a new drawing."))) {
      return false;
    }

    setCloudDrawing(null);
    setSelectedEntityIds([]);
    setPreview(null);
    setSnapResult(null);
    // Um desenho novo que já traz conteúdo (ex.: a folha do template) abre enquadrado; vazio, centrado na origem.
    const bounds = documentBoundingBox(nextDocument);
    setViewport(bounds === null ? viewportCenteredOnOrigin(screenSize, DEFAULT_VIEWPORT_SCALE) : zoomExtents({ bounds, screenSize, paddingPixels: 48 }));
    return true;
  }, [executeModelCommand, isBlockedByBlockEdit, leaveLayout, screenSize]);

  // Encerra a ferramenta em andamento antes de trocar o documento de trabalho.
  const resetInteraction = useCallback(() => {
    if (activeTool !== "pan") {
      toolRegistry.resolve(activeTool)?.deactivate(createToolContext());
    }

    setActiveToolState("select");
    setSelectedEntityIds([]);
    setPreview(null);
    setSnapResult(null);
  }, [activeTool, createToolContext, toolRegistry]);

  const openBlockEditor = useCallback((name: string) => {
    if (activeLayoutRef.current !== null) {
      showMessage("Volte ao Modelo para editar blocos.");
      return;
    }

    if (editStackRef.current.some((level) => level.name === name)) {
      showMessage(`O bloco "${name}" já está aberto no editor.`);
      return;
    }

    const editDocument = createBlockEditDocument(activeHistory().currentDocument, name);

    if (editDocument === null) {
      showMessage(
        findXrefByName(activeHistory().currentDocument, name) !== undefined
          ? `"${name}" é uma referência externa: para editá-la, abra o desenho de origem (ou incorpore-a pelo Gerenciador de referências).`
          : `Bloco "${name}" não encontrado.`
      );
      return;
    }

    // Um bloco usado por outra disciplina abre para consulta, mas não poderá ser salvo.
    const usage = restrictedBlockUsage(history.currentDocument, layerRestrictions, name);

    if (usage !== null) {
      showMessage(`O bloco "${name}" é usado na camada "${usage.layer}" (disciplina ${usage.discipline}): você não poderá salvar alterações nele.`);
    }

    resetInteraction();
    changeEditStack([...editStackRef.current, { name, history: new CommandHistory(editDocument), returnViewport: viewport, recoveredChanges: false }]);
    publishDocument(editDocument);

    // Enquadra o desenho do bloco junto com o ponto base.
    const basePoint = findBlockDefinition(editDocument.blocks, name)!.basePoint;
    const content = documentBoundingBox(editDocument);
    const bounds = {
      minX: Math.min(content?.minX ?? basePoint.x - 50, basePoint.x),
      minY: Math.min(content?.minY ?? basePoint.y - 50, basePoint.y),
      maxX: Math.max(content?.maxX ?? basePoint.x + 50, basePoint.x),
      maxY: Math.max(content?.maxY ?? basePoint.y + 50, basePoint.y)
    };

    if (bounds.maxX - bounds.minX > 1e-6 || bounds.maxY - bounds.minY > 1e-6) {
      setViewport(zoomExtents({ bounds, screenSize, paddingPixels: 80 }));
    }
  }, [activeHistory, changeEditStack, history, layerRestrictions, publishDocument, resetInteraction, screenSize, showMessage, viewport]);

  // Fecha o nível do topo e volta ao documento de baixo, no enquadramento em que estava.
  const closeBlockEditorLevel = useCallback((level: BlockEditLevel) => {
    resetInteraction();
    changeEditStack(editStackRef.current.slice(0, -1));
    publishDocument(activeHistory().currentDocument);
    setViewport(level.returnViewport ?? initialViewport(screenSize, activeHistory().currentDocument));
  }, [activeHistory, changeEditStack, publishDocument, resetInteraction, screenSize]);

  const saveBlockEditor = useCallback(() => {
    const level = editStackRef.current[editStackRef.current.length - 1];

    if (level === undefined) {
      return;
    }

    const editDocument = level.history.currentDocument;
    const problem = blockRedefinitionProblem(editDocument, level.name);

    if (problem !== null) {
      showMessage(problem === "empty"
        ? "O bloco precisa de pelo menos um objeto."
        : problem === "cycle"
          ? "O bloco não pode conter ele mesmo."
          : problem === "duplicate-tag"
            ? "Há atributos com o mesmo identificador. Renomeie antes de salvar."
            : "O bloco não existe mais.");
      return;
    }

    const changed = hasUnsavedChanges(level);
    const parent = editStackRef.current[editStackRef.current.length - 2]?.history ?? history;

    if (changed) {
      try {
        parent.execute(new RedefineBlockCommand(level.name, editDocument));
      } catch (error) {
        // Recusado pelo guarda do histórico (somente leitura, sem conexão...): a edição do bloco continua aberta.
        if (reportRejected(error)) {
          return;
        }

        throw error;
      }
    }

    closeBlockEditorLevel(level);
    showMessage(changed ? `Bloco "${level.name}" salvo.` : `Bloco "${level.name}" fechado sem alterações.`);
  }, [closeBlockEditorLevel, history, reportRejected, showMessage]);

  const cancelBlockEditor = useCallback(() => {
    const level = editStackRef.current[editStackRef.current.length - 1];

    if (level === undefined) {
      return;
    }

    if (hasUnsavedChanges(level) && !window.confirm(`Descartar as alterações do bloco "${level.name}"?`)) {
      return;
    }

    closeBlockEditorLevel(level);
  }, [closeBlockEditorLevel]);

  // ----- Layouts (espaço de papel) -----

  const paperViewportFor = useCallback((layout: CadLayout): Viewport => {
    const bounds = { minX: 0, minY: 0, maxX: layout.paper.widthMm, maxY: layout.paper.heightMm };
    return zoomExtents({ bounds, screenSize, paddingPixels: 40 });
  }, [screenSize]);

  // Troca de aba: guarda o enquadramento do espaço atual e abre o outro (null = Modelo).
  const openLayout = useCallback((id: string | null) => {
    if (id === activeLayoutRef.current) {
      return;
    }

    if (editStackRef.current.length > 0) {
      showMessage("Salve ou cancele a edição do bloco antes de trocar de aba.");
      return;
    }

    const current = activeHistory().currentDocument;
    const layout = id === null ? undefined : findLayout(current, id);

    if (id !== null && layout === undefined) {
      showMessage("Layout não encontrado.");
      return;
    }

    resetInteraction();
    // Trocar de aba encerra o MSPACE (a vista em andamento da janela é gravada antes).
    flushViewOverride();
    mspaceRef.current = null;
    setMspaceViewportId(null);
    spaceViewportsRef.current.set(activeLayoutRef.current ?? "model", viewport);
    activeLayoutRef.current = id;
    setActiveLayoutId(id);
    viewportHistoryRef.current = [];
    const saved = spaceViewportsRef.current.get(id ?? "model");
    setViewport(saved ?? (layout === undefined ? initialViewport(screenSize, current) : paperViewportFor(layout)));
  }, [activeHistory, flushViewOverride, paperViewportFor, resetInteraction, screenSize, showMessage, viewport]);

  // Desfazer/remover o layout aberto devolve a tela ao Modelo.
  useEffect(() => {
    if (activeLayoutId !== null && findLayout(modelDocument, activeLayoutId) === undefined) {
      leaveLayout();
    }
  }, [activeLayoutId, leaveLayout, modelDocument]);

  const createLayoutAction = useCallback((request: NewLayoutRequest): string | null => {
    if (editStackRef.current.length > 0) {
      showMessage("Salve ou cancele a edição do bloco antes.");
      return null;
    }

    const current = activeHistory().currentDocument;
    const id = `layout_${crypto.randomUUID()}`;
    const { layout, document: prepared } = createLayout(current, {
      id,
      name: uniqueLayoutName(current, request.name),
      format: request.format,
      orientation: request.orientation,
      ...(request.custom !== undefined ? { custom: request.custom } : {}),
      ...(request.sheet !== undefined ? { sheet: request.sheet } : {}),
      viewport: request.viewport === false ? false : { id: `vp_${crypto.randomUUID()}` }
    });
    executeModelCommand(new AddLayoutCommand(numberedLayout(prepared, layout, request.numbering), prepared));
    openLayout(id);
    return id;
  }, [activeHistory, executeModelCommand, openLayout, showMessage]);

  const createLayoutFromSheetAction = useCallback((sheetId: string, name?: string, numbering?: SheetNumbering | false): string | null => {
    if (editStackRef.current.length > 0) {
      showMessage("Salve ou cancele a edição do bloco antes.");
      return null;
    }

    const current = activeHistory().currentDocument;
    const id = `layout_${crypto.randomUUID()}`;
    const created = createLayoutFromSheet(current, sheetId, { id, name: uniqueLayoutName(current, name ?? "Layout"), viewportId: `vp_${crypto.randomUUID()}` });

    if (created === null) {
      showMessage("Não foi possível criar o layout dessa folha (ela não existe ou está girada).");
      return null;
    }

    executeModelCommand(new AddLayoutCommand(numberedLayout(created.document, created.layout, numbering), created.document));
    openLayout(id);
    return id;
  }, [activeHistory, executeModelCommand, openLayout, showMessage]);

  const removeLayout = useCallback((id: string) => executeModelCommand(new RemoveLayoutCommand(id)), [executeModelCommand]);
  const renameLayout = useCallback((id: string, name: string) => executeModelCommand(new RenameLayoutCommand(id, name)), [executeModelCommand]);
  const moveLayout = useCallback((id: string, toIndex: number) => executeModelCommand(new MoveLayoutCommand(id, toIndex)), [executeModelCommand]);
  const setLayoutPaper = useCallback((id: string, paper: LayoutPaper) => executeModelCommand(new SetLayoutPaperCommand(id, paper)), [executeModelCommand]);

  const duplicateLayoutAction = useCallback((id: string) => {
    const current = activeHistory().currentDocument;
    const source = findLayout(current, id);

    if (source === undefined) {
      return;
    }

    const copyId = `layout_${crypto.randomUUID()}`;
    executeModelCommand(new AddLayoutCommand(duplicateLayout(source, copyId, uniqueLayoutName(current, `${source.name} (cópia)`))));
    openLayout(copyId);
  }, [activeHistory, executeModelCommand, openLayout]);

  const numberLayouts = useCallback((numbering: SheetNumbering = {}) => {
    const command = new NumberLayoutsCommand(numbering);
    executeModelCommand(command);
    return command.result;
  }, [executeModelCommand]);

  // Abre o Modelo enquadrando o trecho que a janela mostra.
  const goToViewportModel = useCallback((target: ViewportEntity) => {
    const units = activeHistory().currentDocument.units;
    openLayout(null);
    setViewport(zoomExtents({ bounds: viewportModelWindow(target, units), screenSize, paddingPixels: 24 }));
  }, [activeHistory, openLayout, screenSize]);

  // ----- MSPACE: editar o modelo através de uma janela do layout -----

  const viewportAtPaperPoint = useCallback(
    (point: Point2D): ViewportEntity | null => {
      const layout = activeLayoutRef.current === null ? undefined : findLayout(activeHistory().currentDocument, activeLayoutRef.current);
      // A última da lista fica por cima, como no desenho.
      const hits = (layout?.entities ?? []).filter((entity): entity is ViewportEntity => entity.type === "viewport" && viewportContainsPaperPoint(entity, point));
      return hits[hits.length - 1] ?? null;
    },
    [activeHistory]
  );

  const leaveModelSpace = useCallback(() => {
    if (mspaceRef.current === null) {
      return;
    }

    flushViewOverride();
    resetInteraction();
    mspaceRef.current = null;
    setMspaceViewportId(null);
    viewportHistoryRef.current = [];
  }, [flushViewOverride, resetInteraction]);

  const enterModelSpace = useCallback(
    (viewportId?: string): boolean => {
      const layoutId = activeLayoutRef.current;

      if (layoutId === null) {
        showMessage("Abra um layout para editar o modelo por uma janela.");
        return false;
      }

      if (editStackRef.current.length > 0) {
        showMessage("Salve ou cancele a edição do bloco antes.");
        return false;
      }

      const layout = findLayout(activeHistory().currentDocument, layoutId);
      const viewports = (layout?.entities ?? []).filter((entity): entity is ViewportEntity => entity.type === "viewport");
      const target = viewportId === undefined ? viewports[0] : viewports.find((entity) => entity.id === viewportId);

      if (target === undefined) {
        showMessage(viewports.length === 0 ? "Este layout não tem janela. Crie uma com o comando MVIEW." : "Janela não encontrada.");
        return false;
      }

      // Com a vista girada o clique no papel não corresponde ao ponto do modelo que o desenho mostra na tela do
      // modelo: a edição por essa janela fica de fora (limite conhecido); o Modelo faz o mesmo trabalho.
      if (Math.abs(target.twist ?? 0) > 1e-9) {
        showMessage("A vista desta janela está girada: edite o modelo na aba Modelo (Ir ao modelo nas propriedades da janela).");
        return false;
      }

      if (mspaceRef.current === target.id) {
        return true;
      }

      flushViewOverride();
      resetInteraction();
      viewportHistoryRef.current = [];
      mspaceRef.current = target.id;
      setMspaceViewportId(target.id);
      showMessage(`Janela ativa: o modelo pode ser editado (${viewportScaleLabel(target.scale)}). Clique fora dela ou use PSPACE para voltar ao papel.`);
      return true;
    },
    [activeHistory, flushViewOverride, resetInteraction, showMessage]
  );

  // A janela ativa some (desfeita ou apagada) ou fica com a vista girada: volta ao papel.
  useEffect(() => {
    if (mspaceViewportId !== null && (activeViewport === null || Math.abs(activeViewport.twist ?? 0) > 1e-9)) {
      mspaceRef.current = null;
      setMspaceViewportId(null);
      viewOverrideRef.current = null;
      setViewOverride(null);
    }
  }, [activeViewport, mspaceViewportId]);

  // Ao desmontar, o timer pendente não pode gravar num histórico que a tela já largou.
  useEffect(
    () => () => {
      if (viewFlushTimerRef.current !== null) {
        window.clearTimeout(viewFlushTimerRef.current);
      }
    },
    []
  );

  const closeAttributeDialog = useCallback(() => setAttributeDialog(null), []);

  const closeSurveyDialog = useCallback(() => setSurveyDialog(null), []);

  const setActiveLayerSilently = useCallback((layerId: string) => {
    const command = new SetActiveLayerCommand(layerId);

    if (executeModelCommand(command)) {
      activeHistory().forget(command);
    }
  }, [activeHistory, executeModelCommand]);

  // A topografia trabalha no modelo: a janela abre no espaço do modelo e espera o fim da edição de bloco.
  const setCommandGuard = useCallback(
    (guard: CommandGuard | null) => {
      history.setGuard(guard);
    },
    [history]
  );

  // Documento que mudou por causa de outra pessoa: aparece na tela, a seleção perde o que foi apagado e o layout
  // aberto que sumiu fecha. Com um bloco em edição nada muda na tela (o desenho de cima aparece ao fechar a edição).
  const publishLive = useCallback((nextDocument: CadDocument) => {
    if (editStackRef.current.length > 0) {
      return;
    }

    const layoutId = activeLayoutRef.current;

    if (layoutId !== null && !(nextDocument.layouts ?? []).some((layout) => layout.id === layoutId)) {
      leaveLayout();
    }

    publishDocument(nextDocument);
    setSelectedEntityIds((current) => {
      if (current.length === 0) {
        return current;
      }

      const alive = new Set<string>(nextDocument.entities.map((entity) => entity.id));
      (nextDocument.layouts ?? []).forEach((layout) => layout.entities.forEach((entity) => alive.add(entity.id)));
      const kept = current.filter((id) => alive.has(id));

      return kept.length === current.length ? current : kept;
    });
  }, [leaveLayout, publishDocument]);
  const publishLiveRef = useRef(publishLive);
  publishLiveRef.current = publishLive;
  const liveBridge = useMemo<LiveBridge>(() => ({ history, publish: (nextDocument) => publishLiveRef.current(nextDocument) }), [history]);

  const deselectEntities = useCallback((ids: ReadonlySet<string>) => {
    setSelectedEntityIds((current) => (current.some((id) => ids.has(id)) ? current.filter((id) => !ids.has(id)) : current));
  }, []);

  const openSurveyDialog = useCallback((kind: SurveyDialogKind) => {
    if (isBlockedByBlockEdit()) {
      return false;
    }

    // A tabela de coordenadas também vai nos layouts (os dados continuam vindo do modelo).
    if (kind !== "coordinates") {
      openLayout(null);
    }

    setSurveyDialog(kind);
    return true;
  }, [isBlockedByBlockEdit, openLayout]);

  const openXrefDialog = useCallback((mode: XrefDialogMode = "manager") => {
    if (isBlockedByBlockEdit()) {
      return false;
    }

    // As referências são do desenho inteiro: o gerenciador trabalha no modelo, não no papel.
    openLayout(null);
    setXrefDialog(mode);
    return true;
  }, [isBlockedByBlockEdit, openLayout]);

  const closeXrefDialog = useCallback(() => setXrefDialog(null), []);

  const attachXrefAndInsert = useCallback((definition: CadXrefDefinition) => {
    if (isBlockedByBlockEdit()) {
      return;
    }

    const command = new AttachXrefCommand(definition);

    if (executeModelCommand(command)) {
      setPendingXrefInsert({ xrefId: definition.id, name: definition.name, command });
    }
  }, [executeModelCommand, isBlockedByBlockEdit]);

  const markBreaklines = useCallback(() => {
    if (isBlockedByBlockEdit()) {
      return;
    }

    if (activeLayoutRef.current !== null) {
      showMessage("Linhas de quebra são marcadas no espaço do modelo.");
      return;
    }

    const wanted = new Set(selectedEntityIds);
    const ids = activeHistory().currentDocument.entities.filter((entity) => wanted.has(entity.id) && MarkBreaklinesCommand.accepts(entity)).map((entity) => entity.id);

    if (ids.length === 0) {
      showMessage("Selecione linhas, polilinhas, arcos ou splines para marcar como linha de quebra.");
      return;
    }

    applyCommand(new MarkBreaklinesCommand(ids));
    showMessage(`${ids.length} linha(s) de quebra na camada LINHAS_QUEBRA.`);
  }, [activeHistory, applyCommand, isBlockedByBlockEdit, selectedEntityIds, showMessage]);

  // Como na inserção da biblioteca, a ferramenta só é ativada depois que o desenho salvo pela janela chegou ao render.
  const [pendingGradeLine, setPendingGradeLine] = useState<string | null>(null);

  const startGradeLine = useCallback((alignmentId: string) => {
    if (isBlockedByBlockEdit()) {
      return;
    }

    openLayout(null);
    setPendingGradeLine(alignmentId);
  }, [isBlockedByBlockEdit, openLayout]);

  useEffect(() => {
    if (pendingGradeLine === null) {
      return;
    }

    const tool = toolRegistry.resolve("grade");
    setPendingGradeLine(null);

    if (tool !== null && "presetAlignment" in tool) {
      (tool as GradeLineTool).presetAlignment(pendingGradeLine);
      setActiveTool("grade");
    }
  }, [pendingGradeLine, setActiveTool, toolRegistry]);

  const [calloutDialog, setCalloutDialog] = useState<CalloutDialog | null>(null);
  const [pendingMultiLeader, setPendingMultiLeader] = useState<MultiLeaderPreset | null>(null);
  const [pendingGridTable, setPendingGridTable] = useState<GridTableSpec | null>(null);

  const openCalloutDialog = useCallback((dialog: CalloutDialog) => {
    if (isBlockedByBlockEdit()) {
      return false;
    }

    setCalloutDialog(dialog);
    return true;
  }, [isBlockedByBlockEdit]);

  const closeCalloutDialog = useCallback(() => setCalloutDialog(null), []);

  const startMultiLeader = useCallback((preset: MultiLeaderPreset) => {
    if (!isBlockedByBlockEdit()) {
      setPendingMultiLeader(preset);
    }
  }, [isBlockedByBlockEdit]);

  const startGridTable = useCallback((spec: GridTableSpec) => {
    if (!isBlockedByBlockEdit()) {
      setPendingGridTable(spec);
    }
  }, [isBlockedByBlockEdit]);

  useEffect(() => {
    if (pendingMultiLeader === null) {
      return;
    }

    const tool = toolRegistry.resolve("mleader");
    setPendingMultiLeader(null);

    if (tool !== null && "presetLeader" in tool) {
      (tool as MultiLeaderTool).presetLeader(pendingMultiLeader);
      setActiveTool("mleader");
    }
  }, [pendingMultiLeader, setActiveTool, toolRegistry]);

  useEffect(() => {
    if (pendingGridTable === null) {
      return;
    }

    const tool = toolRegistry.resolve("gridTable");
    setPendingGridTable(null);

    if (tool !== null && "presetTable" in tool) {
      (tool as GridTableTool).presetTable(pendingGridTable);
      setActiveTool("gridTable");
    }
  }, [pendingGridTable, setActiveTool, toolRegistry]);

  const [pendingCoordinateTable, setPendingCoordinateTable] = useState<CoordinateTableSpec | null>(null);

  const startCoordinateTable = useCallback((spec: CoordinateTableSpec) => {
    if (!isBlockedByBlockEdit()) {
      setPendingCoordinateTable(spec);
    }
  }, [isBlockedByBlockEdit]);

  useEffect(() => {
    if (pendingCoordinateTable === null) {
      return;
    }

    const tool = toolRegistry.resolve("coordTable");
    setPendingCoordinateTable(null);

    if (tool !== null && "presetTable" in tool) {
      (tool as CoordinateTableTool).presetTable(pendingCoordinateTable);
      setActiveTool("coordTable");
    }
  }, [pendingCoordinateTable, setActiveTool, toolRegistry]);

  const refreshAnnotations = useCallback(() => {
    if (isBlockedByBlockEdit()) {
      return;
    }

    const model = activeHistory().currentDocument;
    const entities = [...model.entities, ...(model.layouts ?? []).flatMap((layout) => layout.entities)];
    const plan = planAnnotationRefresh(entities, model);

    if (plan.checked === 0) {
      showMessage("Não há cotas, declividades ou tabelas ligadas ao terreno ou a objetos para atualizar.");
      return;
    }

    if (plan.entities.length > 0 && !executeModelCommand(new RefreshAnnotationsCommand(plan.entities, plan.added, plan.removed))) {
      return;
    }

    const missing = plan.missing > 0 ? ` ${plan.missing} sem terreno ou objeto de origem (mantidas como estavam).` : "";
    showMessage(`${plan.updated} de ${plan.checked} anotação(ões) atualizada(s).${missing}`);
  }, [activeHistory, executeModelCommand, isBlockedByBlockEdit, showMessage]);

  const openAttributeEditor = useCallback((entityId: string) => {
    const entity = document.entities.find((candidate) => candidate.id === entityId);
    const isDefinition = entity?.type === "text" && entity.attribute !== undefined;
    const isReference = entity?.type === "block"
      && attributeDefinitions(findBlockDefinition(document.blocks, entity.blockName)?.entities ?? []).length > 0;

    if (entity === undefined || (!isDefinition && !isReference)) {
      return false;
    }

    if (document.layers.find((layer) => layer.id === entity.layerId)?.locked === true) {
      showMessage("A camada está bloqueada.");
      return true;
    }

    setSelectedEntityIds([entityId]);
    setAttributeDialog({ kind: isDefinition ? "editDefinition" : "editReference", entityId });
    return true;
  }, [document, showMessage]);

  // Comandos de atributos da linha de comando; true quando o texto era um deles.
  const runAttributeCommand = useCallback((command: string) => {
    const match = /^(eattedit|attedit|ddatte|battman|attsync|attdisp|attext|eattext)(?:\s+(.+))?$/i.exec(command.trim());

    if (match === null) {
      return false;
    }

    const name = match[1]!.toLowerCase();
    const argument = match[2]?.trim().toLowerCase();
    const selected = document.entities.find((entity) => entity.type === "block" && selectedEntityIds.includes(entity.id));

    if (name === "attext" || name === "eattext") {
      showMessage(downloadAttributesCsv(document)
        ? "Lista de atributos exportada em CSV."
        : "Nenhuma inserção com atributos no desenho.");
      return true;
    }

    if (name === "attdisp") {
      const mode = argument === "normal" || argument === "on" || argument === "off" ? argument : null;

      if (mode === null) {
        showMessage(`ATTDISP: digite attdisp normal, on ou off (atual: ${document.attributeDisplay ?? "normal"}).`);
      } else {
        applyCommand(new SetAttributeDisplayCommand(mode));
        showMessage(`Exibição dos atributos: ${mode}.`);
      }
      return true;
    }

    if (name === "attsync") {
      const block = argument === undefined
        ? (selected?.type === "block" ? selected.blockName : undefined)
        : (document.blocks ?? []).find((candidate) => candidate.name.toLowerCase() === argument)?.name;

      if (block === undefined) {
        showMessage("Selecione uma inserção ou digite ATTSYNC seguido do nome do bloco.");
      } else {
        applyCommand(new SyncBlockAttributesCommand(block));
        showMessage(`Atributos do bloco "${block}" sincronizados com a definição.`);
      }
      return true;
    }

    if (selected === undefined || !openAttributeEditor(selected.id)) {
      showMessage("Selecione uma inserção de bloco com atributos.");
    }
    return true;
  }, [applyCommand, document, openAttributeEditor, selectedEntityIds, showMessage]);

  const cancelInteraction = useCallback(() => {
    const context = createToolContext();

    if (activeTool !== "pan") {
      toolRegistry.resolve(activeTool)?.deactivate(context);
    }

    setSelectedEntityIds([]);
    setPreview(null);
    setSnapResult(null);
  }, [activeTool, createToolContext, toolRegistry]);

  const runCommandLine = useCallback(
    (command: string) => {
      const activeCadTool = activeTool !== "pan" ? toolRegistry.resolve(activeTool) : null;

      // Ferramentas que recebem texto livre (ex.: conteúdo do Text) recebem a entrada crua, sem resolver
      // aliases nem comandos globais: digitar "zoom" ou "u" vira texto, não comando.
      if (activeCadTool?.acceptsFreeText?.() === true || activeCadTool?.claimsCommandInput?.(command) === true) {
        processToolResult(activeCadTool.onCommandInput(command, createToolContext()));
        return;
      }

      const normalizedCommand = command.trim().toLowerCase();
      const resolvedTool = toolRegistry.resolve(normalizedCommand);

      // BEDIT [nome] abre o editor de blocos; sem nome usa o bloco selecionado.
      const blockEditCommand = /^bedit(?:\s+(.+))?$/i.exec(command.trim());

      if (blockEditCommand !== null) {
        const typed = blockEditCommand[1]?.trim().toLowerCase();
        const selected = document.entities.find((entity) => entity.type === "block" && selectedEntityIds.includes(entity.id));
        const name = typed === undefined
          ? (selected?.type === "block" ? selected.blockName : undefined)
          : (document.blocks ?? []).find((block) => block.name.toLowerCase() === typed)?.name;

        if (name === undefined) {
          showMessage("Selecione um bloco ou digite BEDIT seguido do nome.");
        } else {
          openBlockEditor(name);
        }
        return;
      }

      // Abas: MODEL volta ao Modelo; LAYOUT [nome] abre um layout (sem nome, o primeiro).
      if (normalizedCommand === "model" || normalizedCommand === "modelo") {
        openLayout(null);
        return;
      }

      // MSPACE [n]: edita o modelo pela janela (a primeira do layout ou a de número n); PSPACE: volta ao papel.
      const mspaceCommand = /^(?:mspace|ms|modelospace|espacomodelo)(?:\s+(\d+))?$/i.exec(command.trim());

      if (mspaceCommand !== null) {
        const layout = activeLayoutRef.current === null ? undefined : findLayout(activeHistory().currentDocument, activeLayoutRef.current);
        const viewports = (layout?.entities ?? []).filter((entity) => entity.type === "viewport");
        const chosen = mspaceCommand[1] === undefined ? undefined : viewports[Number(mspaceCommand[1]) - 1];

        if (mspaceCommand[1] !== undefined && chosen === undefined) {
          showMessage(`Este layout tem ${viewports.length} janela(s); a de número ${mspaceCommand[1]} não existe.`);
        } else {
          enterModelSpace(chosen?.id);
        }
        return;
      }

      if (normalizedCommand === "pspace" || normalizedCommand === "ps" || normalizedCommand === "espacopapel") {
        if (mspaceRef.current === null) {
          showMessage("Já está no espaço papel.");
        } else {
          leaveModelSpace();
        }
        return;
      }

      const layoutCommand = /^(?:layout|layouts|papel)(?:\s+(.+))?$/i.exec(command.trim());

      if (layoutCommand !== null) {
        const layouts = modelDocument.layouts ?? [];
        const typed = layoutCommand[1]?.trim().toLowerCase();
        const target = typed === undefined ? layouts[0] : layouts.find((layout) => layout.name.toLowerCase() === typed);

        if (target === undefined) {
          showMessage(layouts.length === 0 ? "O desenho não tem layouts. Crie um com o botão + nas abas." : `Layout "${layoutCommand[1] ?? ""}" não encontrado.`);
        } else {
          openLayout(target.id);
        }
        return;
      }

      // Chamadas e tabelas em grade: TABLE abre a janela de nova tabela; MLEADERSTYLE, a aparência da chamada;
      // TABLEEDIT e MLEADEREDIT, o editor do objeto selecionado.
      if (["table", "tbl", "tabelagrade", "tabelagrid", "novatabela"].includes(normalizedCommand)) {
        openCalloutDialog({ kind: "newTable" });
        return;
      }

      if (["mleaderstyle", "estilochamada", "chamadaestilo", "estilodachamada"].includes(normalizedCommand)) {
        openCalloutDialog({ kind: "leaderStyle" });
        return;
      }

      if (["tableedit", "tabedit", "editartabela", "tabelaedit"].includes(normalizedCommand)) {
        const target = document.entities.find((entity) => entity.type === "annotation" && entity.kind === "gridTable" && selectedEntityIds.includes(entity.id));

        if (target === undefined) {
          showMessage("Selecione uma tabela em grade para editar.");
        } else {
          openCalloutDialog({ kind: "editTable", entityId: target.id });
        }
        return;
      }

      if (["mleaderedit", "editarchamada", "chamadaedit", "editartextochamada"].includes(normalizedCommand)) {
        const target = document.entities.find((entity) => entity.type === "annotation" && entity.kind === "multileader" && selectedEntityIds.includes(entity.id));

        if (target === undefined) {
          showMessage("Selecione uma chamada múltipla para editar o texto.");
        } else {
          openCalloutDialog({ kind: "editLeader", entityId: target.id });
        }
        return;
      }

      // Referências externas: XREF (gerenciador) e XATTACH (anexar uma origem nova).
      if (["xref", "xr", "xrefs", "referencias", "referenciasexternas", "referenciaexterna"].includes(normalizedCommand)) {
        openXrefDialog("manager");
        return;
      }

      if (["xattach", "xa", "xanexar", "anexar", "anexarreferencia"].includes(normalizedCommand)) {
        openXrefDialog("attach");
        return;
      }

      // Topografia: GEOREF (georreferência), PONTOS (importar pontos) e CURVAS (superfície e curvas de nível).
      const surveyCommands: Readonly<Record<string, SurveyDialogKind>> = {
        georef: "georeference", georreferencia: "georeference", georreferenciar: "georeference",
        converterdatum: "convertGeoreference", datum: "convertGeoreference", converterfuso: "convertGeoreference", mudardatum: "convertGeoreference", converterdatumfuso: "convertGeoreference", converterdatumoufuso: "convertGeoreference",
        pontos: "import", importpts: "import", importarpontos: "import",
        curvas: "surface", curvasdenivel: "surface", contour: "surface", contours: "surface", superficie: "surface",
        alinhamento: "alignment", eixo: "alignment", alignment: "alignment", perfil: "alignment", secoes: "alignment", "seções": "alignment", greide: "alignment",
        volumes: "volumes", volume: "volumes", corte: "volumes", aterro: "volumes", bruckner: "volumes",
        transicao: "curves", "transição": "curves", espiral: "curves", clotoide: "curves", curvahorizontal: "curves", curvashorizontais: "curves",
        superelevacao: "superelevation", "superelevação": "superelevation", superlargura: "superelevation", super: "superelevation",
        volsup: "surfaceVolume", volumesuperficies: "surfaceVolume", volumeentresuperficies: "surfaceVolume", superficiesvolume: "surfaceVolume", terrenoterreno: "surfaceVolume",
        tabela: "coordinates", tabelacoord: "coordinates", tabcoord: "coordinates", coordenadas: "coordinates", tabeladecoordenadas: "coordinates",
        poligonal: "traverse", poligonais: "traverse", memorial: "traverse", memorialdescritivo: "traverse", traverse: "traverse", levantamentopoligonal: "traverse",
        plataforma: "platform", plat: "platform", terraplanagem: "platform", platform: "platform", pad: "platform", terreno: "terrain", camadasterreno: "terrain", terrenodascotas: "terrain", exportarpontos: "exportPoints", pontoscsv: "exportPoints"
      };
      const surveyKind = surveyCommands[normalizedCommand];

      if (surveyKind !== undefined) {
        openSurveyDialog(surveyKind);
        return;
      }

      if (["atualizarcotas", "atualizarcota", "atualizaranotacoes"].includes(normalizedCommand)) {
        refreshAnnotations();
        return;
      }

      if (["quebra", "breakline", "linhadequebra"].includes(normalizedCommand)) {
        markBreaklines();
        return;
      }

      if (normalizedCommand === "bsave") {
        saveBlockEditor();
        return;
      }

      if (normalizedCommand === "bclose") {
        cancelBlockEditor();
        return;
      }

      if (runAttributeCommand(command)) {
        return;
      }

      if (["clear", "cls", "limpar", "limpartela", "clearall"].includes(normalizedCommand)) {
        if (document.entities.length === 0) {
          showMessage("Nenhuma entidade para limpar.");
        } else {
          clearDocument();
          showMessage("Desenho limpo.");
        }
        return;
      }

      if (normalizedCommand === "u" || normalizedCommand === "undo") {
        undo();
        return;
      }

      if (normalizedCommand === "redo") {
        redo();
        return;
      }

      if (normalizedCommand === "pan" || normalizedCommand === "p") {
        setActiveTool("pan");
        return;
      }

      if (["z", "za", "ze", "zoom", "zoomall", "zoomextents"].includes(normalizedCommand)) {
        zoomToExtents();
        showMessage("Zoom ajustado ao desenho.");
        return;
      }

      if (["zw", "zoomwindow", "zoomwin"].includes(normalizedCommand)) {
        setActiveTool("zoomWindow");
        showMessage("Zoom Window: arraste um retângulo na área de desenho.");
        return;
      }

      if (["zp", "zoomprev", "zoomprevious"].includes(normalizedCommand)) {
        zoomPrevious();
        showMessage("Zoom anterior restaurado.");
        return;
      }

      if (["cursor", "crosshair", "mira", "guides", "guias"].includes(normalizedCommand)) {
        toggleCursorGuides();
        showMessage("Mira do cursor alternada.");
        return;
      }

      if (["dynput", "dynamicinput", "din", "entradaativa"].includes(normalizedCommand)) {
        toggleDynamicInput();
        showMessage("Entrada dinâmica alternada.");
        return;
      }

      if (["axis", "axes", "eixo", "eixos"].includes(normalizedCommand)) {
        toggleAxisLines();
        showMessage("Linhas de eixo alternadas.");
        return;
      }

      if (resolvedTool?.id === "erase" && activeTool !== "erase") {
        runEraseTool({
          key: "Enter",
          code: "Enter",
          repeat: false,
          shiftKey: false,
          ctrlKey: false,
          altKey: false,
          metaKey: false
        });
        return;
      }

      if (resolvedTool !== null && isActiveCadTool(resolvedTool.id)) {
        setActiveTool(resolvedTool.id);
        return;
      }

      if (activeTool !== "pan") {
        const context = createToolContext();
        processToolResult(toolRegistry.resolve(activeTool)?.onCommandInput(command, context) ?? { type: "none" });
      }
    },
    [activeTool, activeHistory, enterModelSpace, leaveModelSpace, cancelBlockEditor, markBreaklines, refreshAnnotations, modelDocument.layouts, openLayout, openBlockEditor, openSurveyDialog, openCalloutDialog, openXrefDialog, saveBlockEditor, runAttributeCommand, selectedEntityIds, document, clearDocument, createToolContext, document.entities.length, processToolResult, redo, runEraseTool, setActiveTool, showMessage, toggleAxisLines, toggleCursorGuides, toggleDynamicInput, toolRegistry, undo, zoomToExtents, zoomPrevious]
  );

  const getActiveToolContextMenu = useCallback((): ReadonlyArray<ToolMenuItem> | null => {
    const tool = activeTool !== "pan" ? toolRegistry.resolve(activeTool) : null;
    return tool?.getContextMenu?.() ?? null;
  }, [activeTool, toolRegistry]);

  // O ref é mantido sempre com o runCommandLine mais recente (fecha sobre a ferramenta ativa atual).
  runCommandLineRef.current = runCommandLine;

  const activeToolReferencePoint = useMemo(() => {
    const tool = toolRegistry.resolve(activeTool);
    return tool?.getSnapReferencePoint?.() ?? null;
  }, [activeTool, toolRegistry, preview, mouseWorld]);

  // O estágio da ferramenta muda a cada entrada; message e preview mudam junto e recalculam o valor.
  const activeToolAcceptsFreeText = useMemo(() => {
    const tool = toolRegistry.resolve(activeTool);
    return tool?.acceptsFreeText?.() === true;
  }, [activeTool, toolRegistry, preview, message]);

  return useMemo(
    () => ({
      document,
      modelDocument,
      effectiveModelDocument: effectiveModel,
      xrefInfos: xrefSnapshot.infos,
      activeLayoutId,
      openLayout,
      createLayout: createLayoutAction,
      createLayoutFromSheet: createLayoutFromSheetAction,
      removeLayout,
      renameLayout,
      duplicateLayout: duplicateLayoutAction,
      moveLayout,
      setLayoutPaper,
      numberLayouts,
      goToViewportModel,
      activeLayout,
      activeViewport,
      workViewport,
      enterModelSpace,
      leaveModelSpace,
      zoomAt,
      viewportAtPaperPoint,
      executeModelCommand,
      viewport,
      screenSize,
      activeTool,
      mouseWorld,
      selectedEntityIds,
      preview,
      snapSettings,
      snapResult,
      guideSettings,
      orthoMode,
      gridVisible,
      terrainLayerIds: terrainLayerIdsState,
      setTerrainLayerIds,
      activeToolReferencePoint,
      activeToolAcceptsFreeText,
      canUndo: historyAvailability.canUndo,
      canRedo: historyAvailability.canRedo,
      message,
      setActiveTool,
      startBlockInsert,
      addLibraryBlock,
      insertLibraryBlock,
      attachImageFile,
      setViewport,
      setScreenSize,
      setZoomScale,
      zoomIn,
      zoomOut,
      zoomToExtents,
      zoomToWindow,
      zoomPrevious,
      setMouseWorld,
      setSnapSettings,
      setGuideSettings,
      toggleCursorGuides,
      toggleAxisLines,
      toggleDynamicInput,
      toggleOrtho,
      toggleGrid,
      panByScreenDelta,
      dispatchPointerDown,
      dispatchPointerMove,
      dispatchPointerUp,
      dispatchKeyDown,
      clearDocument,
      importDocument,
      replaceDocument,
      blockEdit,
      openBlockEditor,
      saveBlockEditor,
      cancelBlockEditor,
      attributeDialog,
      openAttributeEditor,
      closeAttributeDialog,
      cloudDrawing,
      setCloudDrawing,
      layerRestrictions,
      setLayerRestrictions,
      setActiveLayerSilently,
      setCommandGuard,
      live: liveBridge,
      notify: showMessage,
      deselectEntities,
      xrefDialog,
      openXrefDialog,
      closeXrefDialog,
      attachXrefAndInsert,
      surveyDialog,
      openSurveyDialog,
      markBreaklines,
      startGradeLine,
      startCoordinateTable,
      startMultiLeader,
      startGridTable,
      calloutDialog,
      openCalloutDialog,
      closeCalloutDialog,
      refreshAnnotations,
      closeSurveyDialog,
      isBlockedByBlockEdit,
      cancelInteraction,
      runCommandLine,
      getActiveToolContextMenu,
      executeCommand: applyCommand,
      undo,
      redo
    }),
    [
      activeTool,
      activeToolReferencePoint,
      activeToolAcceptsFreeText,
      cancelInteraction,
      clearDocument,
      dispatchKeyDown,
      dispatchPointerDown,
      dispatchPointerMove,
      dispatchPointerUp,
      document,
      modelDocument,
      effectiveModel,
      xrefSnapshot.infos,
      activeLayoutId,
      openLayout,
      createLayoutAction,
      createLayoutFromSheetAction,
      removeLayout,
      renameLayout,
      duplicateLayoutAction,
      moveLayout,
      setLayoutPaper,
      numberLayouts,
      goToViewportModel,
      activeLayout,
      activeViewport,
      workViewport,
      enterModelSpace,
      leaveModelSpace,
      zoomAt,
      viewportAtPaperPoint,
      executeModelCommand,
      applyCommand,
      historyAvailability.canRedo,
      historyAvailability.canUndo,
      importDocument,
      replaceDocument,
      blockEdit,
      openBlockEditor,
      cloudDrawing,
      setCloudDrawing,
      layerRestrictions,
      setLayerRestrictions,
      setActiveLayerSilently,
      setCommandGuard,
      liveBridge,
      showMessage,
      deselectEntities,
      xrefDialog,
      openXrefDialog,
      closeXrefDialog,
      attachXrefAndInsert,
      surveyDialog,
      openSurveyDialog,
      markBreaklines,
      startGradeLine,
      startCoordinateTable,
      startMultiLeader,
      startGridTable,
      calloutDialog,
      openCalloutDialog,
      closeCalloutDialog,
      refreshAnnotations,
      closeSurveyDialog,
      saveBlockEditor,
      cancelBlockEditor,
      attributeDialog,
      openAttributeEditor,
      closeAttributeDialog,
      isBlockedByBlockEdit,
      mouseWorld,
      panByScreenDelta,
      preview,
      runCommandLine,
      getActiveToolContextMenu,
      selectedEntityIds,
      setActiveTool,
      startBlockInsert,
      addLibraryBlock,
      insertLibraryBlock,
      attachImageFile,
      snapSettings,
      snapResult,
      guideSettings,
      setGuideSettings,
      toggleCursorGuides,
      toggleAxisLines,
      toggleDynamicInput,
      toggleOrtho,
      toggleGrid,
      orthoMode,
      gridVisible,
      terrainLayerIdsState,
      message,
      showMessage,
      undo,
      redo,
      viewport,
      screenSize,
      setZoomScale,
      zoomIn,
      zoomOut,
      zoomToExtents,
      zoomToWindow,
      zoomPrevious
    ]
  );
}

// O layout novo já com a numeração das folhas (a posição dele é a última aba), para entrar no mesmo desfazer.
function numberedLayout(document: CadDocument, layout: CadLayout, numbering: SheetNumbering | false | undefined): CadLayout {
  if (numbering === undefined || numbering === false) {
    return layout;
  }

  const numbered = numberLayoutSheets({ ...document, layouts: [...(document.layouts ?? []), layout] }, numbering).document;
  return findLayout(numbered, layout.id) ?? layout;
}

function isActiveCadTool(toolId: string): toolId is ActiveCadTool {
  return ACTIVE_CAD_TOOLS.has(toolId);
}
