import { CreateLayerCommand, ToggleLayerLockCommand, ToggleLayerVisibilityCommand, documentBoundingBox, listImageUsage, modelToUtm, surveyPointsOfDocument, systemOfGeoReference, terrainLayers, type CadDocument, ownLayers} from "@cad-web/cad-core";
import type { DxfUnitlessUnit } from "@cad-web/cad-io";
import { ChangeDisplayUnitCommand } from "@cad-web/cad-tools";
import { useEffect, useMemo, useRef, useState } from "react";
import { useCadStore } from "../../state/useCadStore";
import { LiveSync } from "../../services/liveSync";
import { downloadAttributesCsv, downloadCadDocument, downloadLayoutSvg, downloadSvgDocument, readCadDocumentFile, readDrawingFile, readSvgDocumentFile } from "../../services/cadJsonExport";
import { CadImportUnitDialog, type ImportUnitSource } from "./CadImportUnitDialog";
import { DEFAULT_DXF_EXPORT_CHOICES, describeDxfExport, downloadBlob, exportDxfDocument, loadDxfExportChoices, storeDxfExportChoices, type DxfExportChoices } from "../../services/dxfExportService";
import { downloadSurveyPointsCsv } from "../../services/surveyFiles";
import { createToolKeyboardEvent } from "../../tools/toolEvents";
import { CadDxfExportDialog } from "./CadDxfExportDialog";
import { CadCanvas } from "./CadCanvas";
import { CadCommandLine } from "./CadCommandLine";
import { CadDiagnosticPanel } from "./CadDiagnosticPanel";
import { CadRibbon } from "./CadRibbon";
import { CadCollabBar } from "./CadCollabBar";
import { CadCollabOverlay } from "./CadCollabOverlay";
import { CadRightPanel } from "./CadRightPanel";
import { useCollaboration } from "./useCollaboration";
import { systemLabel } from "./CadDatumControls";
import { CadStatusBar } from "./CadStatusBar";
import { CadTopMenu } from "./CadTopMenu";
import { CadCloudPanel } from "./CadCloudPanel";
import { initialAccessLink } from "../../services/accessLink";
import { describeDrawingImport } from "../../services/importReport";
import { CadAttributeDialogs } from "./CadBlockPanel";
import { CadSheetDialog } from "./CadSheetDialog";
import { CadPlotDialog } from "./CadPlotDialog";
import { CadSheetListDialog } from "./CadSheetListDialog";
import { CadLayoutDialog } from "./CadLayoutDialog";
import { CadSurveyDialogs } from "./CadSurveyDialogs";
import { CadCalloutDialogs } from "./CadCalloutDialogs";
import { CadLayoutTabs } from "./CadLayoutTabs";
import { CadTemplateDialog, type TemplateDialogMode } from "./CadTemplateDialog";
import { CadImageFilesDialog } from "./CadImageFilesDialog";
import { CadXrefDialog } from "./CadXrefDialog";
import { xrefManager } from "../../services/xrefs";
import { useImageAssets } from "./useImageAssets";
import { useXrefs } from "./useXrefs";
import { imagesWithoutLocalFile } from "../../services/imageAvailability";

type DisplayUnitInput = ConstructorParameters<typeof ChangeDisplayUnitCommand>[0];

// Esc digitado na linha de comando encerra o comando ativo, como no canvas.
const ESCAPE_KEY_EVENT = {
  key: "Escape",
  code: "Escape",
  repeat: false,
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
  metaKey: false
} as const;

export function CadEditor() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const svgFileInputRef = useRef<HTMLInputElement | null>(null);
  const dxfFileInputRef = useRef<HTMLInputElement | null>(null);
  const imageFileInputRef = useRef<HTMLInputElement | null>(null);
  // Janela dos arquivos de imagem do desenho (faltando, trocar, limpar não usadas).
  const [imagesDialog, setImagesDialog] = useState(false);
  // Resumo da última importação DXF (o que entrou, o que foi ignorado e avisos), fechado pelo usuário.
  const [dxfReport, setDxfReport] = useState<Readonly<{ title: string; lines: ReadonlyArray<string>; error: boolean; imported?: Readonly<{ source: ImportUnitSource; document: CadDocument }> }> | null>(null);
  // Arquivo aguardando a escolha da unidade (não declarada, ou declarada errada).
  const [unitPrompt, setUnitPrompt] = useState<ImportUnitSource | null>(null);
  const [dxfExportChoices, setDxfExportChoices] = useState<DxfExportChoices | null>(null);
  const [dxfExporting, setDxfExporting] = useState(false);
  // Janela de templates por disciplina (novo desenho, aplicar ao desenho e salvar como template).
  const [templateDialog, setTemplateDialog] = useState<TemplateDialogMode | null>(null);
  const [sheetDialog, setSheetDialog] = useState(false);
  const [sheetList, setSheetList] = useState(false);
  const [plotDialog, setPlotDialog] = useState(false);
  const [layoutDialog, setLayoutDialog] = useState(false);
  // Depois de inserir uma folha ou importar pontos, o desenho é enquadrado quando o documento novo chegar.
  const zoomAfterSheet = useRef(false);
  const cad = useCadStore();
  const collab = useCollaboration(cad);
  // Mantém os arquivos das imagens do desenho em dia com a nuvem (envia o que só este navegador tem, baixa o que falta).
  useImageAssets(cad);
  // Lê as referências externas (nuvem e arquivos), avisa quando a origem muda e baixa os arquivos que faltam.
  useXrefs(cad);
  // Com um desenho da nuvem aberto, salvar e commitar falam com o motor de sincronização ao vivo.
  const liveSync = collab?.live instanceof LiveSync ? collab.live : null;
  const liveControl = useMemo(() => (liveSync === null ? null : { save: () => liveSync.save(), whenSynced: () => liveSync.whenSynced() }), [liveSync]);
  // Controla a abertura do painel de desenhos na nuvem (backend).
  // Abre o painel Nuvem direto quando a página veio de um link de convite ou de redefinição de senha.
  const [cloudOpen, setCloudOpen] = useState(initialAccessLink !== null);

  useEffect(() => {
    if (zoomAfterSheet.current) {
      zoomAfterSheet.current = false;
      cad.zoomToExtents();
    }
    // Só reage a um documento novo: o enquadramento usa o documento deste mesmo render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cad.document]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // Com uma janela de atributos aberta, as teclas são dela.
      if (cad.attributeDialog !== null || cad.calloutDialog !== null) {
        return;
      }

      // Teclas digitadas em campos editáveis (linha de comando, textarea do conteúdo do texto, selects)
      // não viram atalhos: "l" ou Delete ali são texto, não Line nem Erase.
      const target = event.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }

      // Com um grip ativo (a ferramenta oferece menu), números e coordenadas vão para a linha de comando:
      // o foco muda no keydown e o caractere já cai no campo (ex.: "90" no Rotate, "@10,0" no Move).
      if (/^[0-9@.,<\-]$/.test(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey && cad.getActiveToolContextMenu() !== null) {
        window.document.getElementById("cad-command")?.focus();
        return;
      }

      cad.dispatchKeyDown(createToolKeyboardEvent(event));
    };

    window.addEventListener("keydown", handleKeyDown);

    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [cad]);

  const activeLayer = cad.document.layers.find((layer) => layer.id === cad.document.activeLayerId);
  const activeLayerName = activeLayer?.name ?? cad.document.activeLayerId;
  const activeDimStyleId = cad.document.activeDimensionStyleId || "dimstyle_standard";
  const activeDimStyleName = cad.document.dimensionStyles?.find((style) => style.id === activeDimStyleId)?.name || "Standard";

  const handleImportClick = () => {
    if (!cad.isBlockedByBlockEdit()) {
      fileInputRef.current?.click();
    }
  };

  const handleImportSvgClick = () => {
    if (!cad.isBlockedByBlockEdit()) {
      svgFileInputRef.current?.click();
    }
  };

  const handleImportDxfClick = () => {
    if (!cad.isBlockedByBlockEdit()) {
      dxfFileInputRef.current?.click();
    }
  };

  const handleInsertImageClick = () => {
    imageFileInputRef.current?.click();
  };

  // Traz o arquivo ao desenho e ativa Inserir imagem; o motivo da recusa (formato, tamanho) aparece na linha de comando.
  const insertImageFile = (file: File) => {
    void cad.attachImageFile(file);
  };

  // Abre um DWG ou DXF. Sem unidade declarada no arquivo, pergunta antes e lê de novo com a resposta.
  // `chosenUnit` vale mesmo que o arquivo declare outra.
  const importDrawing = async (file: File, chosenUnit?: DxfUnitlessUnit): Promise<void> => {
    setDxfReport({ title: `Lendo ${file.name}…`, error: false, lines: [] });

    try {
      const { document, report, dwg } = await readDrawingFile(file, chosenUnit);
      // Tamanho do desenho nas unidades do próprio arquivo (o documento está em milímetros).
      const bounds = documentBoundingBox(document);
      const source: ImportUnitSource | null = bounds === null ? null : {
        file,
        width: (bounds.maxX - bounds.minX) / report.scaleToMillimeters,
        height: (bounds.maxY - bounds.minY) / report.scaleToMillimeters,
        declaredUnit: report.declaredUnit
      };

      if (!report.unitDeclared && chosenUnit === undefined && source !== null) {
        setDxfReport(null);
        setUnitPrompt(source);
        return;
      }

      if (!cad.importDocument(document, { zoomToFit: true })) {
        setDxfReport(null);
        return;
      }

      setDxfReport({
        ...describeDrawingImport(file.name, report, dwg),
        error: false,
        ...(source === null ? {} : { imported: { source, document } })
      });

      // DXF e DWG guardam só o caminho das imagens: pede os arquivos (a pessoa pode pular e fornecer depois).
      if (listImageUsage(document).some((item) => item.missing)) {
        setImagesDialog(true);
      }
    } catch (error) {
      setDxfReport({ title: "Falha na importação", error: true, lines: [error instanceof Error ? error.message : "Erro inesperado ao ler o arquivo."] });
    }
  };

  // Importar o arquivo de novo troca o desenho inteiro: avisa se algo mudou desde a importação.
  const handleFixImportUnit = (imported: Readonly<{ source: ImportUnitSource; document: CadDocument }>) => {
    if (cad.isBlockedByBlockEdit()) {
      return;
    }

    if (cad.modelDocument !== imported.document && !window.confirm(`O desenho mudou depois da importação. Ler ${imported.source.file.name} de novo descarta o que está no editor. Continuar?`)) {
      return;
    }

    setUnitPrompt(imported.source);
  };

  const handleOpenDxfExport = () => {
    // Exportar espera o fim da edição de bloco, para não gravar o conteúdo do bloco como desenho.
    if (cad.isBlockedByBlockEdit()) {
      return;
    }

    setDxfExportChoices(typeof localStorage === "undefined" ? DEFAULT_DXF_EXPORT_CHOICES : loadDxfExportChoices());
  };

  // Com um layout aberto, o SVG é a folha dele (papel, objetos e janelas recortadas); no Modelo, o desenho inteiro.
  const handleExportSvg = () => {
    if (!confirmLargeExport()) {
      return;
    }

    // O SVG desenha as referências externas (desenho efetivo); o payload do arquivo só leva o vínculo delas.
    const document = cad.effectiveModelDocument;
    const layoutId = cad.activeLayoutId;

    void (async () => {
      try {
        const result = (layoutId === null ? null : await downloadLayoutSvg(document, layoutId)) ?? (await downloadSvgDocument(document));

        // Imagem sem o arquivo neste navegador sai como moldura com o nome; a pessoa precisa saber.
        if (result.missingImages > 0) {
          setDxfReport({ title: "SVG exportado", error: false, lines: [`${result.missingImages} imagem(ns) sem o arquivo neste navegador saíram só como moldura com o nome. Forneça os arquivos em Inserir → Arquivos e exporte de novo.`] });
        }
      } catch (error) {
        setDxfReport({ title: "Não foi possível exportar o SVG", error: true, lines: [error instanceof Error ? error.message : "Erro inesperado ao gerar o arquivo."] });
      }
    })();
  };

  const handleOpenPlot = () => {
    // Plotar espera o fim da edição de bloco, para não plotar o conteúdo do bloco como desenho.
    if (!cad.isBlockedByBlockEdit()) {
      setPlotDialog(true);
    }
  };

  // Ctrl+P abre a plotagem do app em vez da impressão da página inteira do navegador.
  useEffect(() => {
    const handlePrintShortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "p") {
        event.preventDefault();

        if (!cad.isBlockedByBlockEdit()) {
          setPlotDialog(true);
        }
      }
    };

    window.addEventListener("keydown", handlePrintShortcut);
    return () => window.removeEventListener("keydown", handlePrintShortcut);
  }, [cad]);

  const handleExportDxf = (choices: DxfExportChoices) => {
    storeDxfExportChoices(choices);
    setDxfExporting(true);

    exportDxfDocument(cad.modelDocument, choices, undefined, xrefManager.snapshot().contents)
      .then((result) => {
        downloadBlob(result.blob, result.filename);
        setDxfExportChoices(null);
        setDxfReport({ title: "DXF exported", error: false, lines: describeDxfExport(result, result.filename) });
      })
      .catch((error: unknown) => {
        setDxfExportChoices(null);
        setDxfReport({ title: "DXF export failed", error: true, lines: [error instanceof Error ? error.message : "Unexpected error while exporting the file."] });
      })
      .finally(() => setDxfExporting(false));
  };

  const handleCreateLayer = () => {
    const name = window.prompt("Nome da nova layer", `Layer ${ownLayers(cad.document).length + 1}`)?.trim();

    if (!name) {
      return;
    }

    cad.executeCommand(new CreateLayerCommand({
      id: `layer_${Date.now()}`,
      name,
      color: "#ffffff",
      visible: true,
      locked: false,
      order: ownLayers(cad.document).length
    }));
  };

  // Exportar e abrir esperam o fim da edição de bloco, para não gravar o conteúdo do bloco como desenho.
  const confirmLargeExport = () => !cad.isBlockedByBlockEdit() && (
    cad.modelDocument.entities.length <= 50000 ||
    window.confirm("Atencao: exportar mais de 50.000 entidades pode causar travamento temporario no navegador. Deseja prosseguir?")
  );

  // Chamada ou tabela em grade selecionada (habilita os botões de edição do ribbon).
  const selectedCallout = useMemo((): "multileader" | "gridTable" | null => {
    const selected = new Set(cad.selectedEntityIds);
    const found = cad.document.entities.find((entity) => entity.type === "annotation" && (entity.kind === "multileader" || entity.kind === "gridTable") && selected.has(entity.id));

    return found !== undefined && found.type === "annotation" && (found.kind === "multileader" || found.kind === "gridTable") ? found.kind : null;
  }, [cad.document.entities, cad.selectedEntityIds]);

  return (
    <section className="app-shell">
      <CadRibbon
        topMenu={
          <CadTopMenu
            documentName="Desenho1"
            canUndo={cad.canUndo}
            canRedo={cad.canRedo}
            onNew={() => {
              if (!cad.isBlockedByBlockEdit()) {
                cad.openLayout(null);
                setTemplateDialog("new");
              }
            }}
            onSheetList={() => {
              cad.openLayout(null);
              setSheetList(true);
            }}
            onSheet={() => {
              if (!cad.isBlockedByBlockEdit()) {
                cad.openLayout(null);
                setSheetDialog(true);
              }
            }}
            onTemplates={() => {
              if (!cad.isBlockedByBlockEdit()) {
                cad.openLayout(null);
                setTemplateDialog("apply");
              }
            }}
            onOpen={handleImportClick}
            onSave={() => {
              if (confirmLargeExport()) {
                downloadCadDocument(cad.modelDocument);
              }
            }}
            onImportSvg={handleImportSvgClick}
            onImportDxf={handleImportDxfClick}
            onExportDxf={handleOpenDxfExport}
            onPlot={handleOpenPlot}
            onExportSvg={handleExportSvg}
            onCloud={() => {
              if (!cad.isBlockedByBlockEdit()) {
                setCloudOpen(true);
              }
            }}
            onUndo={cad.undo}
            onRedo={cad.redo}
          />
        }
        activeTool={cad.activeTool}
        onToolChange={cad.setActiveTool}
        snapSettings={cad.snapSettings}
        onSnapSettingsChange={cad.setSnapSettings}
        onClear={cad.clearDocument}
        onExport={() => {
          if (confirmLargeExport()) {
            downloadCadDocument(cad.modelDocument);
          }
        }}
        onExportSvg={handleExportSvg}
        onExportCsv={() => {
          if (confirmLargeExport() && !downloadAttributesCsv(cad.modelDocument)) {
            window.alert("Nenhuma inserção com atributos no desenho.");
          }
        }}
        attributeDisplay={cad.document.attributeDisplay ?? "normal"}
        onAttributeDisplayChange={(mode) => cad.runCommandLine(`attdisp ${mode}`)}
        onEditAttributes={() => cad.runCommandLine("eattedit")}
        onImport={handleImportClick}
        onImportSvg={handleImportSvgClick}
        onImportDxf={handleImportDxfClick}
        onExportDxf={handleOpenDxfExport}
        onPlot={handleOpenPlot}
        onNewLayout={() => setLayoutDialog(true)}
        onInsertImage={handleInsertImageClick}
        onManageImages={() => setImagesDialog(true)}
        onAttachXref={() => cad.openXrefDialog("attach")}
        onManageXrefs={() => cad.openXrefDialog("manager")}
        onSurvey={(kind) => cad.openSurveyDialog(kind)}
        onCallout={(dialog) => {
          // Os botões de edição não conhecem o id: usam o objeto selecionado.
          if (dialog.kind === "editTable" || dialog.kind === "editLeader") {
            const wanted = dialog.kind === "editTable" ? "gridTable" : "multileader";
            const target = cad.document.entities.find((entity) => entity.type === "annotation" && entity.kind === wanted && cad.selectedEntityIds.includes(entity.id));

            if (target !== undefined) {
              cad.openCalloutDialog({ kind: dialog.kind, entityId: target.id });
            }
            return;
          }

          cad.openCalloutDialog(dialog);
        }}
        selectedCallout={selectedCallout}
        onMarkBreaklines={cad.markBreaklines}
        onRefreshAnnotations={cad.refreshAnnotations}
        onExportSurveyCsv={() => {
          const selected = cad.selectedEntityIds.length > 0 ? surveyPointsOfDocument(cad.modelDocument, cad.selectedEntityIds) : [];
          const points = selected.length > 0 ? selected : surveyPointsOfDocument(cad.modelDocument);

          // Vários levantamentos no desenho: a pessoa escolhe qual exportar.
          if (selected.length === 0 && terrainLayers(cad.modelDocument).filter((layer) => layer.points > 0).length > 1) {
            cad.openSurveyDialog("exportPoints");
          } else if (points.length === 0) {
            window.alert("Nenhum ponto topográfico com cota no desenho. Importe pontos antes.");
          } else if (cad.modelDocument.georeference === undefined) {
            window.alert("O desenho não tem georreferência: defina-a (Topografia → Georref.) para exportar E/N reais.");
          } else {
            downloadSurveyPointsCsv(points);
          }
        }}
        georeferenced={cad.modelDocument.georeference !== undefined}
        activeLayerName={activeLayerName}
        activeLayerVisible={activeLayer?.visible ?? true}
        activeLayerLocked={activeLayer?.locked ?? false}
        onCreateLayer={handleCreateLayer}
        onToggleActiveLayerVisibility={() => {
          if (activeLayer) {
            cad.executeCommand(new ToggleLayerVisibilityCommand(activeLayer.id, !activeLayer.visible));
          }
        }}
        onToggleActiveLayerLock={() => {
          if (activeLayer) {
            cad.executeCommand(new ToggleLayerLockCommand(activeLayer.id, !activeLayer.locked));
          }
        }}
        orthoMode={cad.orthoMode}
        gridVisible={cad.gridVisible}
        onToggleOrtho={cad.toggleOrtho}
        onToggleGrid={cad.toggleGrid}
      />

      <div className="cad-editor">
        <div
          className="cad-workspace"
          onDragOver={(event) => {
            if (Array.from(event.dataTransfer.types).includes("Files")) {
              event.preventDefault();
            }
          }}
          onDrop={(event) => {
            // Soltar uma imagem sobre o desenho a insere (como o botão Imagem); outros arquivos seguem ignorados.
            const file = Array.from(event.dataTransfer.files).find((candidate) => candidate.type.startsWith("image/"));

            if (file !== undefined) {
              event.preventDefault();
              insertImageFile(file);
            }
          }}
        >
          {/* Laboratório de desempenho: fica fora da tela, salvo quando ligado pela variável de ambiente. */}
          {import.meta.env.VITE_ENABLE_CAD_DIAGNOSTICS === "true" && <CadDiagnosticPanel cad={cad} />}
          <div className="cad-viewport-labels" aria-label="Controles de viewport">
            <button className="cad-viewport-chip" type="button" title="Menu de vista">{"−"}</button>
            <button className="cad-viewport-chip" type="button" title="Vista atual">Topo</button>
            <button className="cad-viewport-chip" type="button" title="Estilo visual">Wireframe 2D</button>
          </div>
          {collab !== null && <CadCollabBar cad={cad} session={collab} />}
          <CadCanvas
            cad={cad}
            overlay={collab !== null ? <CadCollabOverlay cad={cad} session={collab} /> : null}
            onPointerLeave={() => collab?.leaveCursor()}
          />
          <CadLayoutTabs cad={cad} onNew={() => setLayoutDialog(true)} />
          {cad.blockEdit !== null && (
            <div className="cad-block-editor-bar" role="region" aria-label="Editor de bloco">
              <span>
                Editando bloco: <strong>{cad.blockEdit.names.join(" › ")}</strong>
              </span>
              <button type="button" onClick={() => cad.setActiveTool("blockBase")}>Ponto base</button>
              <button type="button" className="primary" onClick={cad.saveBlockEditor}>Salvar bloco</button>
              <button type="button" onClick={cad.cancelBlockEditor}>{cad.blockEdit.dirty ? "Cancelar" : "Fechar"}</button>
            </div>
          )}
        </div>

        <CadRightPanel cad={cad} session={collab} />
      </div>

      <CadCommandLine
        activeTool={cad.activeTool}
        onSubmit={cad.runCommandLine}
        onEscape={() => cad.dispatchKeyDown(ESCAPE_KEY_EVENT)}
        focusRequested={cad.activeToolAcceptsFreeText}
        message={cad.message}
        workingUnit={cad.document.displayUnit || cad.document.units}
      />

      <CadStatusBar
        activeTool={cad.activeTool}
        mouseWorld={cad.mouseWorld}
        zoom={cad.workViewport.scale}
        entityCount={cad.document.entities.length}
        snapSettings={cad.snapSettings}
        guideSettings={cad.guideSettings}
        activeLayerName={activeLayerName}
        activeDimStyleName={activeDimStyleName}
        displayUnit={cad.document.displayUnit || cad.document.units}
        documentUnits={cad.document.units}
        utm={modelToUtm(cad.modelDocument, cad.mouseWorld)}
        utmSystem={cad.modelDocument.georeference === undefined ? null : systemLabel(systemOfGeoReference(cad.modelDocument.georeference))}
        onSnapSettingsChange={cad.setSnapSettings}
        onToggleCursorGuides={cad.toggleCursorGuides}
        onToggleAxisLines={cad.toggleAxisLines}
        onToggleDynamicInput={cad.toggleDynamicInput}
        onDisplayUnitChange={(unit) => cad.executeCommand(new ChangeDisplayUnitCommand(unit as DisplayUnitInput))}
        onZoomScaleChange={(scale) => cad.setZoomScale(scale)}
        onZoomExtents={cad.zoomToExtents}
        onZoomIn={cad.zoomIn}
        onZoomOut={cad.zoomOut}
        onZoomWindow={() => cad.setActiveTool(cad.activeTool === "zoomWindow" ? "select" : "zoomWindow")}
        onZoomPrevious={cad.zoomPrevious}
        zoomWindowActive={cad.activeTool === "zoomWindow"}
        orthoMode={cad.orthoMode}
        gridVisible={cad.gridVisible}
        onToggleOrtho={cad.toggleOrtho}
        onToggleGrid={cad.toggleGrid}
      />

      <input
        ref={fileInputRef}
        className="hidden-input"
        type="file"
        accept="application/json,.json"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";

          if (file === undefined) {
            return;
          }

          void readCadDocumentFile(file).then(async (document) => {
            // Um JSON de outra máquina traz as imagens sem os arquivos: pede-os (a nuvem os baixaria sozinha).
            if (cad.importDocument(document) && (await imagesWithoutLocalFile(document)) > 0) {
              setImagesDialog(true);
            }
          });
        }}
      />
      <input
        ref={svgFileInputRef}
        className="hidden-input"
        type="file"
        accept="image/svg+xml,.svg"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";

          if (file === undefined) {
            return;
          }

          void readSvgDocumentFile(file).then((document) => cad.importDocument(document));
        }}
      />
      <input
        ref={dxfFileInputRef}
        className="hidden-input"
        type="file"
        accept=".dwg,.dxf,image/vnd.dwg,image/vnd.dxf,application/acad,application/dxf"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";

          if (file !== undefined) {
            void importDrawing(file);
          }
        }}
      />
      <input
        ref={imageFileInputRef}
        className="hidden-input"
        type="file"
        accept="image/jpeg,image/png,image/gif,image/bmp,image/webp,.jpg,.jpeg,.png,.gif,.bmp,.webp"
        data-testid="insert-image-input"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";

          if (file !== undefined) {
            insertImageFile(file);
          }
        }}
      />
      {imagesDialog && <CadImageFilesDialog cad={cad} onClose={() => setImagesDialog(false)} />}
      {cad.xrefDialog !== null && <CadXrefDialog key={cad.xrefDialog} cad={cad} mode={cad.xrefDialog} onClose={cad.closeXrefDialog} />}
      {unitPrompt !== null && (
        <CadImportUnitDialog
          source={unitPrompt}
          onCancel={() => setUnitPrompt(null)}
          onConfirm={(unit) => {
            const { file } = unitPrompt;
            setUnitPrompt(null);
            void importDrawing(file, unit);
          }}
        />
      )}
      {dxfExportChoices !== null && (
        <CadDxfExportDialog
          initialChoices={dxfExportChoices}
          workingUnit={cad.document.displayUnit || cad.document.units}
          georeferenced={cad.modelDocument.georeference !== undefined}
          hasXrefs={(cad.modelDocument.xrefs ?? []).length > 0}
          busy={dxfExporting}
          onCancel={() => setDxfExportChoices(null)}
          onExport={handleExportDxf}
        />
      )}
      {dxfReport !== null && (
        <aside className={`cad-import-report ${dxfReport.error ? "error" : ""}`} role="status" aria-live="polite">
          <div className="cad-import-report-title">
            <strong>{dxfReport.title}</strong>
            <button type="button" onClick={() => setDxfReport(null)} aria-label="Fechar o resumo">×</button>
          </div>
          {dxfReport.lines.map((line) => <p key={line}>{line}</p>)}
          {dxfReport.imported !== undefined && (
            <button type="button" className="cad-import-report-action" onClick={() => handleFixImportUnit(dxfReport.imported!)}>Corrigir unidade…</button>
          )}
        </aside>
      )}

      <CadAttributeDialogs cad={cad} />
      <CadCalloutDialogs cad={cad} />
      <CadSurveyDialogs cad={cad} onImported={() => { zoomAfterSheet.current = true; }} />

      {layoutDialog && <CadLayoutDialog cad={cad} onClose={() => setLayoutDialog(false)} />}
      {plotDialog && <CadPlotDialog cad={cad} onClose={() => setPlotDialog(false)} />}
      {sheetList && <CadSheetListDialog cad={cad} onClose={() => setSheetList(false)} />}

      {sheetDialog && (
        <CadSheetDialog
          cad={cad}
          onClose={(inserted) => {
            zoomAfterSheet.current = inserted;
            setSheetDialog(false);
          }}
        />
      )}

      {templateDialog !== null && (
        <CadTemplateDialog
          cad={cad}
          initialMode={templateDialog}
          onClose={() => setTemplateDialog(null)}
          onOpenCloud={() => {
            setTemplateDialog(null);
            setCloudOpen(true);
          }}
        />
      )}

      <CadCloudPanel cad={cad} live={liveControl} accessLink={initialAccessLink} open={cloudOpen && cad.blockEdit === null} onClose={() => setCloudOpen(false)} />
    </section>
  );
}
