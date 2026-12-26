import {
  AddBlockDefinitionsCommand,
  ClearDocumentCommand,
  ReplaceDocumentCommand,
  CommandHistory,
  RedefineBlockCommand,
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
  type CadEntity
} from "@cad-web/cad-core";
import { clamp, convertUnit, type Point2D, type SnapResult, type SnapSettings } from "@cad-web/cad-geometry";
import { planLibraryImport, type ImportConflictStrategy, type LibraryBlock, type LibraryImportPlan } from "@cad-web/cad-library";
import {
  MAX_VIEWPORT_SCALE,
  MIN_VIEWPORT_SCALE,
  createViewport,
  panViewport,
  screenToWorld,
  zoomExtents,
  type ScreenSize,
  type Viewport
} from "@cad-web/cad-renderer";
import {
  InsertTool,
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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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

export type ActiveCadTool = "select" | "line" | "polyline" | "rectangle" | "circle" | "arc" | "ellipse" | "ellipseArc" | "spline" | "text" | "hatch" | "block" | "blockBase" | "insert" | "move" | "mirror" | "rotate" | "scale" | "stretch" | "offset" | "trim" | "extend" | "fillet" | "chamfer" | "array" | "arrayPolar" | "arrayPath" | "explode" | "burst" | "attdef" | "erase" | "pan" | "zoomWindow" | "dimLinear" | "dimAligned" | "dimRadius" | "dimDiameter" | "dimAngular";

// Janela de atributos aberta: valores pedidos por uma inserção, definição nova (ATTDEF) ou a edição de uma
// definição ou dos atributos de uma inserção.
export type AttributeDialog =
  | Readonly<{ kind: "values"; request: AttributeValuesRequest }>
  | Readonly<{ kind: "define"; request: AttributeDefinitionRequest }>
  | Readonly<{ kind: "editDefinition"; entityId: string }>
  | Readonly<{ kind: "editReference"; entityId: string }>
  | Readonly<{ kind: "hatch"; request: HatchSettingsRequest }>;

const ACTIVE_CAD_TOOLS: ReadonlySet<string> = new Set<ActiveCadTool>([
  "burst",
  "attdef",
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
  "dimAngular"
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

export type CadStore = Readonly<{
  document: CadDocument;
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

export function useCadStore(): CadStore {
  const toolRegistry = useMemo(() => createWebToolRegistry(), []);
  const [document, setDocument] = useState<CadDocument>(() => loadStoredDocument() ?? createInitialDocument());
  const [history] = useState(() => new CommandHistory(document));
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
  const [screenSize, setScreenSizeState] = useState<ScreenSize>({ width: 1, height: 1 });
  // A flag garante que a centralização inicial na origem aconteça só uma vez (não desfaz o pan/zoom do usuário depois).
  const viewportInitializedRef = useRef(false);
  const viewportHistoryRef = useRef<Viewport[]>([]);
  const [activeTool, setActiveToolState] = useState<ActiveCadTool>("select");
  const [attributeDialog, setAttributeDialog] = useState<AttributeDialog | null>(null);
  const [mouseWorld, setMouseWorld] = useState<Point2D>({ x: 0, y: 0 });
  const [selectedEntityIds, setSelectedEntityIds] = useState<ReadonlyArray<string>>([]);
  const [preview, setPreview] = useState<CadPreview | null>(null);
  const [snapSettings, setSnapSettingsState] = useState<SnapSettings>(() => loadStoredSnapSettings());
  const [snapResult, setSnapResult] = useState<SnapResult | null>(null);
  const [guideSettings, setGuideSettingsState] = useState<GuideSettings>(() => loadStoredGuideSettings());
  // Ortho (trava H/V no tracado) e visibilidade do grid. Estado de sessao, sem persistencia.
  const [orthoMode, setOrthoMode] = useState(false);
  const [gridVisible, setGridVisible] = useState(true);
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

  const applyCommand = useCallback(
    (command: CadCommand) => {
      publishDocument(activeHistory().execute(command));
    },
    [activeHistory, publishDocument]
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
      viewport,
      snapService,
      commandBus: {
        execute: applyCommand
      },
      orthoMode,
      blockEdit: blockEdit === null ? null : { name: blockEdit.names[blockEdit.names.length - 1]!, forbiddenBlockNames: blockEdit.forbiddenBlockNames },
      units: document.units,
      precision: 3,
      // Fator mm por unidade de trabalho: converte o que o usuário digita (na unidade selecionada) para a base.
      unitScale: convertUnit(1, document.displayUnit || document.units, document.units),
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
    [applyCommand, blockEdit, document, orthoMode, selectedEntityIds, snapService, viewport]
  );

  const updateSnapResultFromPointer = useCallback((event: ToolPointerEvent, context: ToolContext) => {
    // O marcador de snap também considera a geometria em andamento da ferramenta ativa (ex.: fechar polyline).
    const tool = toolRegistry.resolve(activeTool);
    const extraEntities = tool?.getSnapEntities?.() ?? [];
    // O ponto de referência da ferramenta ativa habilita os marcadores de perpendicular e tangente.
    const referencePoint = tool?.getSnapReferencePoint?.() ?? undefined;
    const result = context.snapService.findSnap(event, context, extraEntities, referencePoint);
    setSnapResult(result?.snapped === true ? result : null);
  }, [activeTool, toolRegistry]);

  const processToolResult = useCallback((result: ToolResult) => {
    if (result.type === "preview") {
      setPreview(result.preview);
      return;
    }

    if (result.type === "cancel" || result.type === "complete") {
      setPreview(null);
    }
  }, []);

  const undo = useCallback(() => {
    publishDocument(activeHistory().undo());
    setPreview(null);
    setSnapResult(null);
  }, [activeHistory, publishDocument]);

  const redo = useCallback(() => {
    publishDocument(activeHistory().redo());
    setPreview(null);
    setSnapResult(null);
  }, [activeHistory, publishDocument]);

  const setActiveTool = useCallback(
    (tool: ActiveCadTool) => {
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
    [activeTool, createToolContext, toolRegistry]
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

  const panByScreenDelta = useCallback((delta: Point2D) => {
    setViewport((current) => panViewport(current, delta));
  }, []);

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

  const setZoomScale = useCallback(
    (nextScale: number) => {
      // O zoom manual mantém fixo o ponto de mundo que está no centro da tela, evitando saltos de posição.
      setViewport((current) => {
        pushViewportHistory(current);
        const clampedScale = clamp(nextScale, MIN_VIEWPORT_SCALE, MAX_VIEWPORT_SCALE);
        const screenCenter = { x: screenSize.width / 2, y: screenSize.height / 2 };
        const worldCenter = screenToWorld(screenCenter, current);

        return {
          scale: clampedScale,
          origin: {
            x: worldCenter.x - screenCenter.x / clampedScale,
            y: worldCenter.y - screenCenter.y / clampedScale
          }
        };
      });
    },
    [pushViewportHistory, screenSize]
  );

  const zoomIn = useCallback(() => {
    setViewport((current) => {
      pushViewportHistory(current);
      const clampedScale = clamp(current.scale * 1.25, MIN_VIEWPORT_SCALE, MAX_VIEWPORT_SCALE);
      const screenCenter = { x: screenSize.width / 2, y: screenSize.height / 2 };
      const worldCenter = screenToWorld(screenCenter, current);

      return {
        scale: clampedScale,
        origin: {
          x: worldCenter.x - screenCenter.x / clampedScale,
          y: worldCenter.y - screenCenter.y / clampedScale
        }
      };
    });
  }, [pushViewportHistory, screenSize]);

  const zoomOut = useCallback(() => {
    setViewport((current) => {
      pushViewportHistory(current);
      const clampedScale = clamp(current.scale / 1.25, MIN_VIEWPORT_SCALE, MAX_VIEWPORT_SCALE);
      const screenCenter = { x: screenSize.width / 2, y: screenSize.height / 2 };
      const worldCenter = screenToWorld(screenCenter, current);

      return {
        scale: clampedScale,
        origin: {
          x: worldCenter.x - screenCenter.x / clampedScale,
          y: worldCenter.y - screenCenter.y / clampedScale
        }
      };
    });
  }, [pushViewportHistory, screenSize]);

  const zoomToExtents = useCallback(() => {
    const bounds = documentBoundingBox(document);

    setViewport((current) => {
      pushViewportHistory(current);

      if (bounds === null) {
        // Sem entidades, o zoom volta ao enquadramento padrão com a origem (0,0) no centro do render view.
        return viewportCenteredOnOrigin(screenSize, DEFAULT_VIEWPORT_SCALE);
      }

      return zoomExtents({ bounds, screenSize, paddingPixels: 48 });
    });
  }, [document, pushViewportHistory, screenSize]);

  const zoomToWindow = useCallback(
    (worldBounds: { minX: number; minY: number; maxX: number; maxY: number }) => {
      // O Zoom Window enquadra o retângulo escolhido; caixas muito pequenas são ignoradas para evitar zoom exagerado acidental.
      const width = worldBounds.maxX - worldBounds.minX;
      const height = worldBounds.maxY - worldBounds.minY;

      if (!(width > 1e-6) || !(height > 1e-6)) {
        return;
      }

      setViewport((current) => {
        pushViewportHistory(current);
        return zoomExtents({ bounds: worldBounds, screenSize, paddingPixels: 8 });
      });
    },
    [pushViewportHistory, screenSize]
  );

  const zoomPrevious = useCallback(() => {
    const previous = viewportHistoryRef.current.pop();

    if (previous !== undefined) {
      setViewport(previous);
    }
  }, []);

  const dispatchPointerDown = useCallback(
    (event: ToolPointerEvent) => {
      dispatchToActiveTool((toolId, context) => {
        updateSnapResultFromPointer(event, context);
        return toolRegistry.resolve(toolId)?.onPointerDown(event, context) ?? { type: "none" };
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

  const importDocument = useCallback((nextDocument: CadDocument, options: Readonly<{ zoomToFit?: boolean }> = {}) => {
    if (isBlockedByBlockEdit()) {
      return false;
    }

    history.replaceDocument(nextDocument);
    publishDocument(nextDocument);
    setSelectedEntityIds([]);
    setPreview(null);
    setSnapResult(null);

    if (options.zoomToFit === true) {
      const bounds = documentBoundingBox(nextDocument);
      setViewport(bounds === null ? viewportCenteredOnOrigin(screenSize, DEFAULT_VIEWPORT_SCALE) : zoomExtents({ bounds, screenSize, paddingPixels: 48 }));
    }

    return true;
  }, [history, isBlockedByBlockEdit, publishDocument, screenSize]);

  const replaceDocument = useCallback((nextDocument: CadDocument) => {
    if (isBlockedByBlockEdit()) {
      return false;
    }

    applyCommand(new ReplaceDocumentCommand(nextDocument, "Starts a new drawing."));
    setSelectedEntityIds([]);
    setPreview(null);
    setSnapResult(null);
    // Um desenho novo que já traz conteúdo (ex.: a folha do template) abre enquadrado; vazio, centrado na origem.
    const bounds = documentBoundingBox(nextDocument);
    setViewport(bounds === null ? viewportCenteredOnOrigin(screenSize, DEFAULT_VIEWPORT_SCALE) : zoomExtents({ bounds, screenSize, paddingPixels: 48 }));
    return true;
  }, [applyCommand, isBlockedByBlockEdit, screenSize]);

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
    if (editStackRef.current.some((level) => level.name === name)) {
      showMessage(`O bloco "${name}" já está aberto no editor.`);
      return;
    }

    const editDocument = createBlockEditDocument(activeHistory().currentDocument, name);

    if (editDocument === null) {
      showMessage(`Bloco "${name}" não encontrado.`);
      return;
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
  }, [activeHistory, changeEditStack, publishDocument, resetInteraction, screenSize, showMessage, viewport]);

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
      parent.execute(new RedefineBlockCommand(level.name, editDocument));
    }

    closeBlockEditorLevel(level);
    showMessage(changed ? `Bloco "${level.name}" salvo.` : `Bloco "${level.name}" fechado sem alterações.`);
  }, [closeBlockEditorLevel, history, showMessage]);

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

  const closeAttributeDialog = useCallback(() => setAttributeDialog(null), []);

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
    [activeTool, cancelBlockEditor, openBlockEditor, saveBlockEditor, runAttributeCommand, selectedEntityIds, document, clearDocument, createToolContext, document.entities.length, processToolResult, redo, runEraseTool, setActiveTool, showMessage, toggleAxisLines, toggleCursorGuides, toggleDynamicInput, toolRegistry, undo, zoomToExtents, zoomPrevious]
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
      activeToolReferencePoint,
      activeToolAcceptsFreeText,
      canUndo: historyAvailability.canUndo,
      canRedo: historyAvailability.canRedo,
      message,
      setActiveTool,
      startBlockInsert,
      addLibraryBlock,
      insertLibraryBlock,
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
      applyCommand,
      historyAvailability.canRedo,
      historyAvailability.canUndo,
      importDocument,
      replaceDocument,
      blockEdit,
      openBlockEditor,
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

function isActiveCadTool(toolId: string): toolId is ActiveCadTool {
  return ACTIVE_CAD_TOOLS.has(toolId);
}
