import { listSheets } from "@cad-web/cad-core";
import { normalizeHexColor, normalizePlotStyle, PLOT_STYLE_PRESETS, planPlot, type PlotPen, type PlotResult, type PlotStyle } from "@cad-web/cad-io";
import { screenToWorld } from "@cad-web/cad-renderer";
import { useMemo, useRef, useState } from "react";
import {
  COMMON_PLOT_DENOMINATORS,
  documentColors,
  loadPlotSettings,
  loadUserPlotStyles,
  PLOT_PAPER_FORMATS,
  plotDocument,
  plotFileName,
  printPdfBlob,
  resolvePlotArea,
  storePlotSettings,
  storeUserPlotStyles,
  type PlotAreaChoice,
  type PlotSettings
} from "../../services/plotService";
import { downloadBlob } from "../../services/dxfExportService";
import type { CadStore } from "../../state/useCadStore";
import { Modal } from "./CadBlockPanel";

/** Plotar e imprimir: área, papel, escala e estilo de plotagem (tabela de penas); gera o PDF vetorial ou imprime. */
export function CadPlotDialog({ cad, onClose }: { cad: CadStore; onClose(): void }) {
  const [settings, setSettings] = useState<PlotSettings>(() => loadPlotSettings());
  const [userStyles, setUserStyles] = useState<ReadonlyArray<PlotStyle>>(() => loadUserPlotStyles());
  const [busy, setBusy] = useState<"pdf" | "print" | null>(null);
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState<{ error: boolean; lines: ReadonlyArray<string> } | null>(null);
  const cancelled = useRef(false);

  // Folhas e layouts já têm papel e escala próprios: o papel, a escala e a margem do diálogo não valem.
  const fixedPaper = settings.area === "sheets" || settings.area === "layouts";
  const layouts = cad.effectiveModelDocument.layouts ?? [];
  const sheets = useMemo(() => listSheets(cad.effectiveModelDocument, "position"), [cad.effectiveModelDocument]);
  const viewBounds = useMemo(() => {
    const topLeft = screenToWorld({ x: 0, y: 0 }, cad.viewport);
    const bottomRight = screenToWorld({ x: cad.screenSize.width, y: cad.screenSize.height }, cad.viewport);
    return { minX: Math.min(topLeft.x, bottomRight.x), minY: Math.min(topLeft.y, bottomRight.y), maxX: Math.max(topLeft.x, bottomRight.x), maxY: Math.max(topLeft.y, bottomRight.y) };
  }, [cad.viewport, cad.screenSize]);
  const world = useMemo(() => ({ selectedEntityIds: cad.selectedEntityIds, viewBounds }), [cad.selectedEntityIds, viewBounds]);

  const change = (patch: Partial<PlotSettings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    storePlotSettings(next);
    setMessage(null);
  };

  const changeStyle = (patch: Partial<PlotStyle>) => change({ style: { ...settings.style, ...patch } });

  // Resumo do que vai sair: páginas, tamanho e escala (o plano é puro e barato).
  const plan = useMemo(() => {
    const { area } = resolvePlotArea(cad.effectiveModelDocument, settings, world);
    return planPlot(cad.effectiveModelDocument, area, {
      paper: { format: settings.paperFormat, orientation: settings.orientation },
      scale: settings.scaleMode === "ratio" ? { kind: "ratio", denominator: settings.denominator } : { kind: "fit" },
      marginMm: settings.marginMm,
      center: settings.center,
      tile: settings.tile
    });
  }, [cad.effectiveModelDocument, settings, world]);

  const allStyles = [...PLOT_STYLE_PRESETS, ...userStyles];
  const selectedStyleName = allStyles.find((style) => style.name === settings.style.name)?.name ?? "";
  const sheetsSelected = settings.sheetIds === null ? sheets.length : sheets.filter((sheet) => settings.sheetIds!.includes(sheet.id)).length;
  const disabled = busy !== null || plan.pages.length === 0;

  const run = async (kind: "pdf" | "print") => {
    if (cad.isBlockedByBlockEdit()) {
      setMessage({ error: true, lines: ["Termine a edição do bloco antes de plotar."] });
      return;
    }

    cancelled.current = false;
    setBusy(kind);
    setProgress(0);
    setMessage(null);

    try {
      const result: PlotResult | null = await plotDocument(cad.effectiveModelDocument, settings, world, { onProgress: setProgress, shouldCancel: () => cancelled.current });

      if (result === null) {
        setMessage({ error: false, lines: ["Plotagem cancelada."] });
        return;
      }

      const blob = new Blob([result.bytes.slice().buffer], { type: "application/pdf" });

      if (kind === "print") {
        printPdfBlob(blob);
      } else {
        downloadBlob(blob, plotFileName(settings));
      }

      setMessage({
        error: false,
        lines: [
          `${result.pageCount} página(s) · ${(result.bytes.length / 1024).toFixed(0)} KB${kind === "print" ? " · enviada para impressão" : ""}.`,
          ...result.warnings
        ]
      });
    } catch (error) {
      setMessage({ error: true, lines: [error instanceof Error ? error.message : "Não foi possível gerar o PDF."] });
    } finally {
      setBusy(null);
    }
  };

  const setPens = (pens: ReadonlyArray<PlotPen>) => changeStyle({ pens });
  const updatePen = (index: number, patch: Partial<PlotPen>) => setPens(settings.style.pens.map((pen, position) => (position === index ? { ...pen, ...patch } : pen)));

  const addPensFromDrawing = () => {
    const known = new Set(settings.style.pens.map((pen) => normalizeHexColor(pen.color)));
    const added = documentColors(cad.effectiveModelDocument).filter((color) => !known.has(color)).map((color): PlotPen => ({ color }));
    setPens([...settings.style.pens, ...added]);
  };

  const saveStyle = () => {
    const name = window.prompt("Nome do estilo de plotagem", settings.style.name)?.trim();

    if (name === undefined || name === "") {
      return;
    }

    if (PLOT_STYLE_PRESETS.some((preset) => preset.name === name)) {
      setMessage({ error: true, lines: ["Esse nome é de um estilo padrão; escolha outro."] });
      return;
    }

    const saved = normalizePlotStyle({ ...settings.style, name });
    const next = [...userStyles.filter((style) => style.name !== name), saved];
    setUserStyles(next);
    storeUserPlotStyles(next);
    change({ style: saved });
    setMessage({ error: false, lines: [`Estilo "${name}" salvo neste navegador.`] });
  };

  const deleteStyle = () => {
    const next = userStyles.filter((style) => style.name !== settings.style.name);
    setUserStyles(next);
    storeUserPlotStyles(next);
    change({ style: PLOT_STYLE_PRESETS[2]! });
  };

  const isUserStyle = userStyles.some((style) => style.name === settings.style.name);
  const areaLabel: Record<PlotAreaChoice, string> = { sheets: "Folhas do desenho", layouts: "Layouts (espaço de papel)", extents: "Extensão do desenho", view: "Tela atual", selection: "Objetos selecionados" };

  return (
    <Modal
      title="Plotar / Imprimir (PDF)"
      className="cad-template-modal"
      onCancel={() => (busy !== null ? (cancelled.current = true) : onClose())}
      onSubmit={() => void run("pdf")}
      actions={(
        <>
          <button type="button" className="cad-cloud-btn" onClick={() => (busy !== null ? (cancelled.current = true) : onClose())}>{busy !== null ? "Cancelar plotagem" : "Fechar"}</button>
          <button type="button" className="cad-cloud-btn" disabled={disabled} onClick={() => void run("print")}>{busy === "print" ? "Preparando…" : "Imprimir…"}</button>
          <button type="submit" className="cad-cloud-btn primary" disabled={disabled}>{busy === "pdf" ? `Gerando… ${Math.round(progress * 100)}%` : "Gerar PDF"}</button>
        </>
      )}
    >
      <div className="cad-template-detail">
        <div className="cad-modal-grid">
          <label className="cad-modal-field">
            <span>O que plotar</span>
            <select className="cad-cloud-input" aria-label="Área da plotagem" data-autofocus value={settings.area} onChange={(event) => change({ area: event.target.value as PlotAreaChoice })}>
              {(Object.keys(areaLabel) as PlotAreaChoice[]).map((area) => <option key={area} value={area}>{areaLabel[area]}</option>)}
            </select>
          </label>
          <label className="cad-modal-field">
            <span>Papel</span>
            <select className="cad-cloud-input" aria-label="Formato do papel" disabled={fixedPaper} value={settings.paperFormat} onChange={(event) => change({ paperFormat: event.target.value as PlotSettings["paperFormat"] })}>
              {PLOT_PAPER_FORMATS.map((format) => <option key={format} value={format}>{format}</option>)}
            </select>
          </label>
          <label className="cad-modal-field">
            <span>Orientação</span>
            <select className="cad-cloud-input" aria-label="Orientação do papel" disabled={fixedPaper} value={settings.orientation} onChange={(event) => change({ orientation: event.target.value as PlotSettings["orientation"] })}>
              <option value="auto">Automática</option>
              <option value="landscape">Paisagem</option>
              <option value="portrait">Retrato</option>
            </select>
          </label>
          <label className="cad-modal-field">
            <span>Escala</span>
            <select className="cad-cloud-input" aria-label="Escala da plotagem" disabled={fixedPaper} value={settings.scaleMode === "fit" ? "fit" : COMMON_PLOT_DENOMINATORS.includes(settings.denominator) ? String(settings.denominator) : "custom"} onChange={(event) => {
              const value = event.target.value;
              change(value === "fit" ? { scaleMode: "fit" } : value === "custom" ? { scaleMode: "ratio" } : { scaleMode: "ratio", denominator: Number(value) });
            }}>
              <option value="fit">Ajustar ao papel</option>
              {COMMON_PLOT_DENOMINATORS.map((denominator) => <option key={denominator} value={denominator}>1:{denominator}</option>)}
              <option value="custom">Personalizada…</option>
            </select>
          </label>
          {settings.scaleMode === "ratio" && !fixedPaper && !COMMON_PLOT_DENOMINATORS.includes(settings.denominator) && (
            <label className="cad-modal-field">
              <span>1 :</span>
              <input className="cad-cloud-input" type="number" min={0.001} step="any" aria-label="Denominador da escala" value={settings.denominator} onChange={(event) => change({ denominator: Math.max(0.001, Number(event.target.value) || 1) })} />
            </label>
          )}
          <label className="cad-modal-field">
            <span>Margem (mm)</span>
            <input className="cad-cloud-input" type="number" min={0} max={100} aria-label="Margem do papel" disabled={fixedPaper} value={settings.marginMm} onChange={(event) => change({ marginMm: Math.max(0, Math.min(100, Number(event.target.value) || 0)) })} />
          </label>
        </div>

        {!fixedPaper && (
          <div className="cad-modal-modes">
            <label><input type="checkbox" checked={settings.center} onChange={(event) => change({ center: event.target.checked })} /> Centralizar no papel</label>
            <label><input type="checkbox" checked={settings.tile} onChange={(event) => change({ tile: event.target.checked })} /> Em escala fixa, dividir em várias páginas se não couber</label>
          </div>
        )}

        {settings.area === "layouts" && (
          layouts.length === 0 ? (
            <div className="cad-template-hint">Este desenho ainda não tem layouts. Crie um pelo botão + nas abas, abaixo do desenho. Cada layout sai numa página, no tamanho do papel dele, com as janelas na escala fixa.</div>
          ) : (
            <table className="cad-template-table" aria-label="Layouts a plotar">
              <thead>
                <tr>
                  <th>
                    <input type="checkbox" aria-label="Todos os layouts" checked={settings.layoutIds === null} onChange={(event) => change({ layoutIds: event.target.checked ? null : [] })} />
                  </th>
                  <th>Layout</th><th>Papel</th><th>Janelas</th>
                </tr>
              </thead>
              <tbody>
                {layouts.map((layout) => {
                  const checked = settings.layoutIds === null || settings.layoutIds.includes(layout.id);
                  return (
                    <tr key={layout.id}>
                      <td>
                        <input type="checkbox" aria-label={`Plotar o layout ${layout.name}`} checked={checked} onChange={(event) => {
                          const current = settings.layoutIds ?? layouts.map((entry) => entry.id);
                          const next = event.target.checked ? [...current, layout.id] : current.filter((id) => id !== layout.id);
                          change({ layoutIds: next.length === layouts.length ? null : next });
                        }} />
                      </td>
                      <td>{layout.name}</td>
                      <td>{layout.paper.widthMm} × {layout.paper.heightMm} mm</td>
                      <td>{layout.entities.filter((entity) => entity.type === "viewport").length}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )
        )}

        {settings.area === "sheets" && (
          sheets.length === 0 ? (
            <div className="cad-template-hint">Este desenho ainda não tem folhas. Use "Inserir folha" ou escolha outra área. Cada folha sai numa página, no tamanho e na escala dela.</div>
          ) : (
            <table className="cad-template-table" aria-label="Folhas a plotar">
              <thead>
                <tr>
                  <th>
                    <input type="checkbox" aria-label="Todas as folhas" checked={settings.sheetIds === null || sheetsSelected === sheets.length} onChange={(event) => change({ sheetIds: event.target.checked ? null : [] })} />
                  </th>
                  <th>Folha</th><th>Título</th><th>Formato</th>
                </tr>
              </thead>
              <tbody>
                {sheets.map((sheet) => {
                  const checked = settings.sheetIds === null || settings.sheetIds.includes(sheet.id);
                  return (
                    <tr key={sheet.id}>
                      <td>
                        <input type="checkbox" aria-label={`Plotar a folha ${sheet.fields.FOLHA ?? sheet.id}`} checked={checked} onChange={(event) => {
                          const current = settings.sheetIds ?? sheets.map((entry) => entry.id);
                          const next = event.target.checked ? [...current, sheet.id] : current.filter((id) => id !== sheet.id);
                          change({ sheetIds: next.length === sheets.length ? null : next });
                        }} />
                      </td>
                      <td>{sheet.fields.FOLHA === undefined || sheet.fields.FOLHA === "" ? "—" : sheet.fields.FOLHA}</td>
                      <td>{sheet.fields.TITULO === undefined || sheet.fields.TITULO === "" ? "—" : sheet.fields.TITULO}</td>
                      <td>{sheet.options.format} {sheet.options.orientation === "landscape" ? "H" : "V"}{sheet.fields.ESCALA !== undefined && sheet.fields.ESCALA !== "" ? ` · ${sheet.fields.ESCALA}` : ""}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )
        )}

        <fieldset className="cad-plot-style">
          <legend>Estilo de plotagem (penas)</legend>
          <div className="cad-modal-grid">
            <label className="cad-modal-field">
              <span>Estilo</span>
              <select className="cad-cloud-input" aria-label="Estilo de plotagem" value={selectedStyleName} onChange={(event) => {
                const chosen = allStyles.find((style) => style.name === event.target.value);
                if (chosen !== undefined) change({ style: chosen });
              }}>
                {selectedStyleName === "" && <option value="">{settings.style.name} (modificado)</option>}
                <optgroup label="Padrão">{PLOT_STYLE_PRESETS.map((style) => <option key={style.name} value={style.name}>{style.name}</option>)}</optgroup>
                {userStyles.length > 0 && <optgroup label="Meus estilos">{userStyles.map((style) => <option key={style.name} value={style.name}>{style.name}</option>)}</optgroup>}
              </select>
            </label>
            <label className="cad-modal-field">
              <span>Cores</span>
              <select className="cad-cloud-input" aria-label="Modo de cor" value={settings.style.mode} onChange={(event) => changeStyle({ mode: event.target.value as PlotStyle["mode"] })}>
                <option value="color">Coloridas</option>
                <option value="grayscale">Escala de cinza</option>
                <option value="monochrome">Preto e branco</option>
              </select>
            </label>
            <label className="cad-modal-field">
              <span>Espessura sem pena</span>
              <select className="cad-cloud-input" aria-label="Espessura das linhas sem pena" value={settings.style.objectWidths ? "object" : "default"} onChange={(event) => changeStyle({ objectWidths: event.target.value === "object" })}>
                <option value="object">A do objeto/camada</option>
                <option value="default">Fixa (abaixo)</option>
              </select>
            </label>
            <label className="cad-modal-field">
              <span>Espessura fixa (mm)</span>
              <input className="cad-cloud-input" type="number" min={0.01} max={5} step={0.01} aria-label="Espessura fixa" value={settings.style.defaultWidthMm} onChange={(event) => changeStyle({ defaultWidthMm: Math.max(0.01, Math.min(5, Number(event.target.value) || 0.25)) })} />
            </label>
            <label className="cad-modal-field">
              <span>Mínima (mm)</span>
              <input className="cad-cloud-input" type="number" min={0} max={1} step={0.01} aria-label="Espessura mínima" value={settings.style.minWidthMm} onChange={(event) => changeStyle({ minWidthMm: Math.max(0, Math.min(1, Number(event.target.value) || 0)) })} />
            </label>
            <label className="cad-modal-field">
              <span>Escala dos traços</span>
              <input className="cad-cloud-input" type="number" min={0.05} max={20} step={0.05} aria-label="Escala dos tipos de linha" value={settings.style.lineTypeScale} onChange={(event) => changeStyle({ lineTypeScale: Math.max(0.05, Math.min(20, Number(event.target.value) || 0.5)) })} />
            </label>
          </div>
          <div className="cad-modal-modes">
            <label><input type="checkbox" checked={settings.style.whiteAsBlack} onChange={(event) => changeStyle({ whiteAsBlack: event.target.checked })} /> Branco sai preto</label>
          </div>

          <table className="cad-template-table" aria-label="Tabela de penas">
            <thead><tr><th>Cor do desenho</th><th>Espessura (mm)</th><th>Cor impressa</th><th /></tr></thead>
            <tbody>
              {settings.style.pens.length === 0 && <tr><td colSpan={4}>Sem penas: valem a cor e a espessura de cada objeto.</td></tr>}
              {settings.style.pens.map((pen, index) => (
                <tr key={`${pen.color}-${index}`}>
                  <td><input type="color" aria-label={`Cor da pena ${index + 1}`} value={normalizeHexColor(pen.color) ?? "#000000"} onChange={(event) => updatePen(index, { color: event.target.value })} /> {pen.color}</td>
                  <td>
                    <input className="cad-cloud-input" type="number" min={0.01} max={5} step={0.01} aria-label={`Espessura da pena ${index + 1}`} placeholder="do objeto" value={pen.widthMm ?? ""} onChange={(event) => {
                      const value = Number(event.target.value);
                      const { widthMm: _removed, ...rest } = pen;
                      setPens(settings.style.pens.map((entry, position) => (position === index ? (event.target.value === "" || !(value > 0) ? rest : { ...rest, widthMm: Math.min(5, value) }) : entry)));
                    }} />
                  </td>
                  <td>
                    <input type="color" aria-label={`Cor impressa da pena ${index + 1}`} value={normalizeHexColor(pen.outputColor) ?? normalizeHexColor(pen.color) ?? "#000000"} onChange={(event) => updatePen(index, { outputColor: event.target.value })} />
                    {pen.outputColor !== undefined && <button type="button" className="cad-cloud-btn" onClick={() => { const { outputColor: _removed, ...rest } = pen; setPens(settings.style.pens.map((entry, position) => (position === index ? rest : entry))); }}>igual</button>}
                  </td>
                  <td><button type="button" className="cad-cloud-btn" aria-label={`Remover a pena ${index + 1}`} onClick={() => setPens(settings.style.pens.filter((_, position) => position !== index))}>Remover</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="cad-modal-modes">
            <button type="button" className="cad-cloud-btn" onClick={addPensFromDrawing}>Adicionar cores do desenho</button>
            <button type="button" className="cad-cloud-btn" onClick={() => setPens([...settings.style.pens, { color: "#ff0000" }])}>Nova pena</button>
            <button type="button" className="cad-cloud-btn" onClick={saveStyle}>Salvar estilo…</button>
            <button type="button" className="cad-cloud-btn" disabled={!isUserStyle} onClick={deleteStyle}>Excluir estilo</button>
          </div>
        </fieldset>

        <div role="status" className={`cad-cloud-msg ${message?.error === true || plan.pages.length === 0 ? "error" : "notice"}`}>
          {message !== null
            ? message.lines.map((line) => <div key={line}>{line}</div>)
            : plan.pages.length === 0
              ? plan.warnings[0] ?? "Não há nada para plotar."
              : planSummary(plan.pages, plan.warnings)}
        </div>
        {busy !== null && <progress aria-label="Progresso da plotagem" max={1} value={progress} style={{ width: "100%" }} />}
      </div>
    </Modal>
  );
}

// "3 página(s) · 297 × 210 mm · escala 1:100 · aviso": tamanho e escala só quando iguais em todas as páginas.
function planSummary(pages: ReadonlyArray<{ widthMm: number; heightMm: number; scale: number }>, warnings: ReadonlyArray<string>): string {
  const first = pages[0]!;
  const sameSize = pages.every((page) => page.widthMm === first.widthMm && page.heightMm === first.heightMm);
  const sameScale = pages.every((page) => Math.abs(page.scale - first.scale) < 1e-9);
  const denominator = 1 / first.scale;
  const parts = [
    `${pages.length} página(s)`,
    sameSize ? `${first.widthMm.toFixed(0)} × ${first.heightMm.toFixed(0)} mm` : "tamanhos diferentes",
    sameScale ? `escala 1:${denominator >= 10 ? denominator.toFixed(0) : denominator.toFixed(2).replace(/\.?0+$/, "")}` : "escalas diferentes",
    ...(warnings.length > 0 ? [warnings[0]!] : [])
  ];
  return parts.join(" · ");
}
