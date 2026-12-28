import {
  ApplyDocumentTemplateCommand,
  PLOT_SCALES,
  TEMPLATE_CATALOG,
  TEMPLATE_DISCIPLINES,
  createDocumentFromTemplate,
  createEmptyDocument,
  extractTemplateFromDocument,
  lineTypeInfo,
  lineTypePattern,
  defaultSheetFold,
  plotScaleLabel,
  scaleDimensionStyle,
  summarizeTemplate,
  templateDisciplineLabel,
  thicknessToMillimeters,
  type ApplyTemplateReport,
  type DocumentTemplate,
  type TemplateDiscipline
} from "@cad-web/cad-core";
import { useMemo, useRef, useState } from "react";
import { SheetFieldsEditor, todayLabel } from "./CadSheetFields";
import { loadTitleBlock, storeTitleBlock } from "../../services/titleBlockStore";
import type { LibraryVisibility } from "../../services/apiClient";
import { deleteCloudTemplate, publishTemplate, renameCloudTemplate, setCloudTemplateVisibility, useCloudTemplates, type CloudTemplate } from "../../services/cloudTemplateStore";
import { downloadBlob } from "../../services/dxfExportService";
import { deleteUserTemplate, importTemplateFile, newUserTemplateId, renameUserTemplate, saveUserTemplate, templateFileBlob, templateFileName, useUserTemplates } from "../../services/userTemplateStore";
import type { CadStore } from "../../state/useCadStore";
import { Modal } from "./CadBlockPanel";

export type TemplateDialogMode = "new" | "apply" | "save";

type Entry = Readonly<{
  key: string;
  source: "blank" | "builtin" | "user" | "cloud";
  template: DocumentTemplate | null;
  cloud?: CloudTemplate;
}>;

const BLANK_KEY = "blank";
const SOURCE_LABEL = { blank: "Em branco", builtin: "Padrão ABNT", user: "Meus templates", cloud: "Empresa" } as const;

const fmt = (value: number): string => String(Math.round(value * 1000) / 1000).replace(".", ",");

// Amostra do tipo e da espessura de linha da camada, desenhada com o mesmo padrão de tracejado da tela.
function LineSample({ color, lineType, lineThickness }: { color: string; lineType: DocumentTemplate["layers"][number]["lineType"]; lineThickness: number | undefined }) {
  const width = Math.min(6, Math.max(1, thicknessToMillimeters(lineThickness ?? 1) * 4));
  const pattern = lineTypePattern(lineType);

  return (
    <svg width="64" height="12" viewBox="0 0 64 12" aria-hidden="true">
      <line x1="2" y1="6" x2="62" y2="6" stroke={color} strokeWidth={width} {...(pattern.length > 0 ? { strokeDasharray: pattern.join(" ") } : {})} />
    </svg>
  );
}

function TemplatePreview({ template, scale }: { template: DocumentTemplate; scale: number }) {
  const summary = summarizeTemplate(template);

  return (
    <div className="cad-template-preview">
      <div className="cad-template-meta">
        <strong>{template.name}</strong>
        <span>{templateDisciplineLabel(template.discipline)} · unidade {template.displayUnit ?? template.units} · {summary.layerCount} camada(s) · {summary.dimensionStyleCount} estilo(s) de cota</span>
        {template.description !== "" && <span>{template.description}</span>}
        {template.standards.length > 0 && <span>Normas: {template.standards.join(" · ")}</span>}
      </div>

      <table className="cad-template-table" aria-label="Camadas do template">
        <thead>
          <tr><th>Camada</th><th>Cor</th><th>Linha</th><th>Tipo</th><th>mm</th></tr>
        </thead>
        <tbody>
          {template.layers.map((layer) => (
            <tr key={layer.name} title={layer.description ?? ""}>
              <td>{layer.name}</td>
              <td><span className="cad-template-swatch" style={{ background: layer.color }} aria-label={layer.color} /></td>
              <td><LineSample color={layer.color} lineType={layer.lineType} lineThickness={layer.lineThickness} /></td>
              <td>{lineTypeInfo(layer.lineType).label}</td>
              <td>{fmt(thicknessToMillimeters(layer.lineThickness ?? 1))}</td>
            </tr>
          ))}
          {template.layers.length === 0 && <tr><td colSpan={5}>Este template não traz camadas.</td></tr>}
        </tbody>
      </table>

      {template.sheet !== undefined && (
        <div className="cad-template-hint" aria-label="Folha do template">
          Folha {template.sheet.format} {template.sheet.orientation === "landscape" ? "paisagem" : "retrato"} com moldura e legenda
          {template.sheet.revisionRows !== undefined ? ` e tabela de ${template.sheet.revisionRows} revisões` : ""}.
        </div>
      )}

      {template.dimensionStyles.length > 0 && (
        <table className="cad-template-table" aria-label="Estilos de cota do template">
          <thead>
            <tr><th>Estilo de cota</th><th>Texto (papel)</th><th>Texto (desenho)</th><th>Seta</th><th>Casas</th></tr>
          </thead>
          <tbody>
            {template.dimensionStyles.map((style) => {
              const scaled = scaleDimensionStyle(style, scale);
              return (
                <tr key={style.id}>
                  <td>{style.name}{template.activeDimensionStyleId === style.id ? " ✓" : ""}</td>
                  <td>{fmt(style.textHeight)} mm</td>
                  <td>{fmt(scaled.textHeight)}</td>
                  <td>{style.arrowType}</td>
                  <td>{style.precision}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}

export function ScaleSelect({ value, onChange, label }: { value: number; onChange(value: number): void; label: string }) {
  const known = PLOT_SCALES.some((scale) => scale.value === value);

  return (
    <select className="cad-cloud-input" aria-label={label} value={String(value)} onChange={(event) => onChange(Number(event.target.value))}>
      {!known && <option value={String(value)}>{plotScaleLabel(value)}</option>}
      {PLOT_SCALES.map((scale) => <option key={scale.label} value={String(scale.value)}>{scale.label}</option>)}
    </select>
  );
}

/**
 * Templates por disciplina: criar um desenho novo a partir de um template (padrão ABNT, do usuário ou da
 * empresa), aplicar um template ao desenho aberto (um único desfazer) e salvar o desenho como template.
 * A janela só reúne as escolhas; a montagem do documento e o desfazer são do kernel (cad-core).
 */
export function CadTemplateDialog({ cad, initialMode, onClose, onOpenCloud }: {
  cad: CadStore;
  initialMode: TemplateDialogMode;
  onClose(): void;
  onOpenCloud(): void;
}) {
  const [mode, setMode] = useState<TemplateDialogMode>(initialMode);
  const user = useUserTemplates();
  const cloud = useCloudTemplates();
  const [selectedKey, setSelectedKey] = useState(initialMode === "new" ? BLANK_KEY : `builtin:${TEMPLATE_CATALOG[0]!.id}`);
  const [scaleOverride, setScaleOverride] = useState<number | null>(null);
  const [existing, setExisting] = useState<"update" | "keep">("update");
  const [applyUnits, setApplyUnits] = useState(false);
  const [activate, setActivate] = useState(true);
  const [withSheet, setWithSheet] = useState(true);
  // Marcas de dobra da folha: null segue o template.
  const [foldChoice, setFoldChoice] = useState<boolean | null>(null);
  const [sheetFields, setSheetFields] = useState<Record<string, string>>(() => ({ ...loadTitleBlock(), DATA: todayLabel(), FOLHA: "1/1" }));
  const [saveSheet, setSaveSheet] = useState(true);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);
  const [applied, setApplied] = useState<ApplyTemplateReport | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [publishVisibility, setPublishVisibility] = useState<LibraryVisibility>("tenant");
  const [busy, setBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  // Formulário de "Salvar como template".
  const [saveName, setSaveName] = useState("");
  const [saveDescription, setSaveDescription] = useState("");
  const [saveDiscipline, setSaveDiscipline] = useState<TemplateDiscipline>("general");
  const [saveStandards, setSaveStandards] = useState("");
  const [saveScale, setSaveScale] = useState(1);
  const [saveTarget, setSaveTarget] = useState<"user" | "tenant" | "private" | "file">("user");

  const entries = useMemo<ReadonlyArray<Entry>>(
    () => [
      { key: BLANK_KEY, source: "blank", template: null },
      ...TEMPLATE_CATALOG.map((template): Entry => ({ key: `builtin:${template.id}`, source: "builtin", template })),
      ...user.templates.map((template): Entry => ({ key: `user:${template.id}`, source: "user", template })),
      ...cloud.templates.map((entry): Entry => ({ key: `cloud:${entry.cloudId}`, source: "cloud", template: entry.template, cloud: entry }))
    ],
    [user.templates, cloud.templates]
  );
  const selected = entries.find((entry) => entry.key === selectedKey) ?? entries[0]!;
  const baseTemplate = selected.template;
  const withFold = foldChoice ?? baseTemplate?.sheet?.fold !== undefined;
  // O template com a escolha de marcas de dobra feita na janela (o original não muda).
  const template = useMemo(() => {
    if (baseTemplate?.sheet === undefined) {
      return baseTemplate;
    }

    const { fold: _fold, ...sheet } = baseTemplate.sheet;
    return { ...baseTemplate, sheet: withFold ? { ...sheet, fold: baseTemplate.sheet.fold ?? defaultSheetFold(sheet.format) } : sheet };
  }, [baseTemplate, withFold]);
  const scale = scaleOverride ?? template?.plotScale ?? 1;
  const usable = mode === "apply" ? template !== null : true;
  const visibleEntries = mode === "apply" ? entries.filter((entry) => entry.source !== "blank") : entries;

  const select = (key: string) => {
    setSelectedKey(key);
    setScaleOverride(null);
    setRenaming(null);
    setNotice(null);
    setApplied(null);
  };

  const fail = (text: string) => setNotice({ text, error: true });
  const info = (text: string) => setNotice({ text, error: false });

  // Campos que seguem para a folha: o que o navegador lembrou não passa por cima do que o template fixa.
  const fieldsForSheet = (): Record<string, string> => {
    const remembered = loadTitleBlock();
    const fixed = template?.sheet?.fields ?? {};

    if (withSheet && template?.sheet !== undefined) {
      storeTitleBlock(sheetFields);
    }

    return Object.fromEntries(Object.entries(sheetFields).filter(([tag, value]) => fixed[tag] === undefined || value !== remembered[tag]));
  };

  const create = () => {
    if (cad.isBlockedByBlockEdit()) {
      return;
    }

    const id = cad.document.id;
    const next = template === null ? createEmptyDocument(id) : createDocumentFromTemplate(template, { id, plotScale: scale, insertSheet: withSheet, sheetFields: fieldsForSheet() });

    if (cad.replaceDocument(next)) {
      onClose();
    }
  };

  const apply = () => {
    if (template === null || cad.isBlockedByBlockEdit()) {
      return;
    }

    const command = new ApplyDocumentTemplateCommand(template, {
      plotScale: scale,
      existing,
      applyUnits,
      activateLayer: activate,
      activateDimensionStyle: activate,
      insertSheet: withSheet,
      sheetId: `sheet_${crypto.randomUUID()}`,
      sheetFields: fieldsForSheet()
    });

    cad.executeCommand(command);
    setApplied(command.report);
    info("Template aplicado ao desenho. Desfazer (Ctrl+Z) devolve o estado anterior.");
  };

  const saveAsTemplate = async () => {
    const name = saveName.trim();

    if (name === "") {
      fail("Informe um nome para o template.");
      return;
    }

    if (cad.isBlockedByBlockEdit()) {
      return;
    }

    const extracted = extractTemplateFromDocument(cad.document, {
      id: newUserTemplateId(name),
      name,
      description: saveDescription.trim(),
      discipline: saveDiscipline,
      standards: saveStandards.split(/[;\n]/).map((standard) => standard.trim()).filter((standard) => standard !== ""),
      plotScale: saveScale,
      includeSheet: saveSheet
    });

    if (saveTarget === "user") {
      saveUserTemplate(extracted);
      info(`Template "${name}" guardado neste navegador (aba Meus templates).`);
      return;
    }

    if (saveTarget === "file") {
      downloadBlob(templateFileBlob(extracted), templateFileName(extracted));
      info(`Arquivo ${templateFileName(extracted)} gerado.`);
      return;
    }

    setBusy(true);
    const result = await publishTemplate(extracted, saveTarget);
    setBusy(false);

    if ("error" in result) {
      fail(result.error);
    } else {
      info(`Template "${name}" publicado na empresa (${saveTarget === "tenant" ? "visível a todos" : "só você e os administradores"}).`);
    }
  };

  const importFile = async (file: File) => {
    const result = await importTemplateFile(file, (imported) => window.confirm(`Já existe o template "${imported.name}" nos seus. Substituir?`));

    if ("error" in result) {
      fail(result.error);
      return;
    }

    select(`user:${result.template.id}`);
    info(`Template "${result.template.name}" ${result.replaced ? "substituído" : "importado"}.`);
  };

  const rename = async (name: string) => {
    setRenaming(null);

    if (selected.source === "user" && template !== null) {
      renameUserTemplate(template.id, name);
    } else if (selected.cloud !== undefined) {
      const result = await renameCloudTemplate(selected.cloud.cloudId, name);

      if ("error" in result) {
        fail(result.error);
      }
    }
  };

  const remove = async () => {
    if (template === null || !window.confirm(`Excluir o template "${template.name}"?`)) {
      return;
    }

    if (selected.source === "user") {
      deleteUserTemplate(template.id);
      select(BLANK_KEY === selectedKey ? BLANK_KEY : `builtin:${TEMPLATE_CATALOG[0]!.id}`);
    } else if (selected.cloud !== undefined) {
      const result = await deleteCloudTemplate(selected.cloud.cloudId);

      if ("error" in result) {
        fail(result.error);
        return;
      }

      select(`builtin:${TEMPLATE_CATALOG[0]!.id}`);
    }
  };

  const copyToMine = () => {
    if (template === null) {
      return;
    }

    const copy = { ...(baseTemplate ?? template), id: newUserTemplateId(template.name) };

    saveUserTemplate(copy);
    select(`user:${copy.id}`);
    info("Cópia guardada em Meus templates.");
  };

  const publishSelected = async () => {
    if (template === null) {
      return;
    }

    setBusy(true);
    const result = await publishTemplate(baseTemplate ?? template, publishVisibility);
    setBusy(false);

    if ("error" in result) {
      fail(result.error);
    } else {
      info(`Template publicado na empresa.`);
    }
  };

  const changeVisibility = async (visibility: LibraryVisibility) => {
    if (selected.cloud === undefined) {
      return;
    }

    const result = await setCloudTemplateVisibility(selected.cloud.cloudId, visibility);

    if ("error" in result) {
      fail(result.error);
    }
  };

  const grouped = (["blank", "builtin", "user", "cloud"] as const).map((source) => ({ source, items: visibleEntries.filter((entry) => entry.source === source) }));
  const canManage = selected.source === "user" || (selected.source === "cloud" && selected.cloud?.canEdit === true);
  const savePreview = useMemo(
    () => (mode === "save" ? extractTemplateFromDocument(cad.document, { id: "preview", name: saveName.trim() || "Novo template", plotScale: saveScale, includeSheet: saveSheet }) : null),
    [mode, cad.document, saveName, saveScale, saveSheet]
  );

  const actions = (
    <>
      <button type="button" className="cad-cloud-btn" onClick={onClose}>{applied === null ? "Cancelar" : "Fechar"}</button>
      {mode === "new" && <button type="submit" className="cad-cloud-btn primary" disabled={busy}>Criar desenho</button>}
      {mode === "apply" && applied === null && <button type="submit" className="cad-cloud-btn primary" disabled={!usable || busy}>Aplicar ao desenho</button>}
      {mode === "save" && <button type="submit" className="cad-cloud-btn primary" disabled={busy}>{saveTarget === "file" ? "Baixar arquivo" : "Salvar template"}</button>}
    </>
  );

  return (
    <Modal
      title="Templates por disciplina"
      className="cad-template-modal"
      onCancel={onClose}
      onSubmit={() => {
        if (mode === "new") create();
        else if (mode === "apply") { if (applied === null) apply(); }
        else void saveAsTemplate();
      }}
      actions={actions}
    >
      <div className="cad-template-modes" role="tablist" aria-label="O que fazer com o template">
        {([["new", "Novo desenho"], ["apply", "Aplicar ao desenho atual"], ["save", "Salvar o desenho como template"]] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={mode === id}
            className={`cad-cloud-btn${mode === id ? " primary" : ""}`}
            onClick={() => {
              setMode(id);
              setNotice(null);
              setApplied(null);

              if (id === "apply" && selectedKey === BLANK_KEY) {
                select(`builtin:${TEMPLATE_CATALOG[0]!.id}`);
              }
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {notice !== null && <div role={notice.error ? "alert" : "status"} className={notice.error ? "cad-cloud-msg error" : "cad-cloud-msg notice"}>{notice.text}</div>}

      {mode !== "save" && (
        <div className="cad-template-layout">
          <div className="cad-template-list" role="listbox" aria-label="Templates">
            {grouped.map(({ source, items }) => (
              <div key={source} className="cad-template-group">
                {source !== "blank" && <div className="cad-template-group-title">{SOURCE_LABEL[source]}</div>}
                {items.map((entry) => (
                  <button
                    key={entry.key}
                    type="button"
                    role="option"
                    aria-selected={entry.key === selected.key}
                    className={`cad-template-item${entry.key === selected.key ? " active" : ""}`}
                    onClick={() => select(entry.key)}
                  >
                    {entry.template === null ? "Desenho em branco" : entry.template.name}
                    {entry.cloud !== undefined && entry.cloud.visibility === "private" ? " 🔒" : ""}
                  </button>
                ))}
                {source === "user" && items.length === 0 && <div className="cad-template-hint">Nenhum ainda. Salve o desenho como template ou importe um arquivo.</div>}
                {source === "cloud" && items.length === 0 && (
                  <div className="cad-template-hint">
                    {cloud.status === "signedOut" && <>Entre na Nuvem para ver os templates da empresa. <button type="button" className="cad-cloud-btn" onClick={onOpenCloud}>Abrir Nuvem</button></>}
                    {cloud.status === "forbidden" && "Convidados não têm acesso aos templates da empresa."}
                    {cloud.status === "loading" && "Carregando…"}
                    {cloud.status === "error" && `Não foi possível carregar: ${cloud.error}`}
                    {cloud.status === "ready" && "A empresa ainda não publicou templates."}
                  </div>
                )}
              </div>
            ))}
            {cloud.skipped > 0 && <div className="cad-template-hint">{cloud.skipped} template(s) da empresa foram ignorados por estarem inválidos.</div>}
            <button type="button" className="cad-cloud-btn" onClick={() => fileInputRef.current?.click()}>Importar arquivo…</button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              hidden
              aria-label="Arquivo de template"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";

                if (file !== undefined) void importFile(file);
              }}
            />
          </div>

          <div className="cad-template-detail">
            {template === null ? (
              <div className="cad-template-meta">
                <strong>Desenho em branco</strong>
                <span>Uma camada 0, o estilo de cota padrão e as unidades em milímetros, sem nenhum template.</span>
              </div>
            ) : (
              <>
                <TemplatePreview template={template} scale={scale} />

                <div className="cad-modal-grid">
                  <label className="cad-modal-field">
                    <span>Escala de plotagem</span>
                    <ScaleSelect label="Escala de plotagem" value={scale} onChange={setScaleOverride} />
                  </label>
                  <div className="cad-template-hint">
                    Os tamanhos das cotas vêm do papel (NBR 10126). Na escala {plotScaleLabel(scale)} o texto de {fmt(template.dimensionStyles[0]?.textHeight ?? 2.5)} mm
                    fica com {fmt(scaleDimensionStyle(template.dimensionStyles[0] ?? { textHeight: 2.5, arrowSize: 2.5, extensionOffset: 1, extensionOvershoot: 2 }, scale).textHeight)} no desenho.
                  </div>
                </div>

                {template.sheet !== undefined && (
                  <fieldset className="cad-template-options">
                    <legend>Moldura e legenda</legend>
                    <label>
                      <input type="checkbox" aria-label="Inserir moldura e legenda" checked={withSheet} onChange={(event) => setWithSheet(event.target.checked)} />
                      {" "}Inserir a folha {template.sheet.format} do template (na escala {plotScaleLabel(scale)})
                    </label>
                    {withSheet && template.sheet.format !== "A4" && (
                      <label>
                        <input type="checkbox" aria-label="Marcas de dobra da folha" checked={withFold} onChange={(event) => setFoldChoice(event.target.checked)} />
                        {" "}Com marcas de dobra (cópia dobrada até o A4)
                      </label>
                    )}
                    {withSheet && <SheetFieldsEditor fields={sheetFields} onChange={setSheetFields} hide={["FOLHA"]} />}
                  </fieldset>
                )}

                {mode === "apply" && (
                  <fieldset className="cad-template-options">
                    <legend>Ao aplicar</legend>
                    <label><input type="radio" name="existing" checked={existing === "update"} onChange={() => setExisting("update")} /> Atualizar camadas e estilos que já existem com o mesmo nome</label>
                    <label><input type="radio" name="existing" checked={existing === "keep"} onChange={() => setExisting("keep")} /> Manter como estão os que já existem</label>
                    <label><input type="checkbox" checked={activate} onChange={(event) => setActivate(event.target.checked)} /> Tornar ativos a camada e o estilo de cota do template</label>
                    <label><input type="checkbox" checked={applyUnits} onChange={(event) => setApplyUnits(event.target.checked)} /> Adotar a unidade do template ({template.displayUnit ?? template.units})</label>
                    <span className="cad-template-hint">As entidades do desenho não mudam (a folha, se marcada, é inserida). Um desfazer devolve camadas, estilos e unidades.</span>
                  </fieldset>
                )}

                {applied !== null && (
                  <div role="status" className="cad-cloud-msg notice">
                    Camadas: {applied.addedLayers.length} nova(s), {applied.updatedLayers.length} atualizada(s), {applied.keptLayers.length} mantida(s).
                    Estilos de cota: {applied.addedDimensionStyles.length} novo(s), {applied.updatedDimensionStyles.length} atualizado(s), {applied.keptDimensionStyles.length} mantido(s).
                  </div>
                )}

                <div className="cad-template-manage">
                  {canManage && (
                    renaming === selected.key ? (
                      <input
                        className="cad-cloud-input"
                        aria-label="Novo nome do template"
                        autoFocus
                        defaultValue={template.name}
                        onBlur={(event) => void rename(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
                          if (event.key === "Escape") { event.preventDefault(); setRenaming(null); }
                        }}
                      />
                    ) : (
                      <button type="button" className="cad-cloud-btn" onClick={() => setRenaming(selected.key)}>Renomear</button>
                    )
                  )}
                  <button type="button" className="cad-cloud-btn" onClick={() => downloadBlob(templateFileBlob({ ...(baseTemplate ?? template), id: selected.source === "cloud" ? newUserTemplateId(template.name) : template.id }), templateFileName(template))}>Exportar arquivo</button>
                  {selected.source !== "user" && <button type="button" className="cad-cloud-btn" onClick={copyToMine}>Copiar para meus templates</button>}
                  {selected.source !== "cloud" && (
                    <>
                      <select className="cad-cloud-input" aria-label="Visibilidade ao publicar" value={publishVisibility} onChange={(event) => setPublishVisibility(event.target.value as LibraryVisibility)}>
                        <option value="tenant">Toda a empresa</option>
                        <option value="private">Só eu e os administradores</option>
                      </select>
                      <button type="button" className="cad-cloud-btn" disabled={busy} onClick={() => void publishSelected()}>Publicar na empresa</button>
                    </>
                  )}
                  {selected.cloud?.canEdit === true && (
                    <select className="cad-cloud-input" aria-label="Visibilidade do template" value={selected.cloud.visibility} onChange={(event) => void changeVisibility(event.target.value as LibraryVisibility)}>
                      <option value="tenant">Toda a empresa</option>
                      <option value="private">Só eu e os administradores</option>
                    </select>
                  )}
                  {canManage && <button type="button" className="cad-cloud-btn danger" onClick={() => void remove()}>Excluir</button>}
                  {selected.cloud !== undefined && <span className="cad-template-hint">Publicado por {selected.cloud.createdByEmail ?? "usuário removido"}{selected.cloud.canEdit ? "" : " — somente leitura"}</span>}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {mode === "save" && (
        <div className="cad-template-layout single">
          <div className="cad-template-detail">
            <div className="cad-modal-grid">
              <label className="cad-modal-field">
                <span>Nome</span>
                <input className="cad-cloud-input" aria-label="Nome do template" data-autofocus value={saveName} onChange={(event) => setSaveName(event.target.value)} />
              </label>
              <label className="cad-modal-field">
                <span>Disciplina</span>
                <select className="cad-cloud-input" aria-label="Disciplina do template" value={saveDiscipline} onChange={(event) => setSaveDiscipline(event.target.value as TemplateDiscipline)}>
                  {TEMPLATE_DISCIPLINES.map((discipline) => <option key={discipline.id} value={discipline.id}>{discipline.label}</option>)}
                </select>
              </label>
            </div>
            <label className="cad-modal-field">
              <span>Descrição</span>
              <textarea className="cad-cloud-input" aria-label="Descrição do template" rows={2} value={saveDescription} onChange={(event) => setSaveDescription(event.target.value)} />
            </label>
            <label className="cad-modal-field">
              <span>Normas (separadas por ponto e vírgula)</span>
              <input className="cad-cloud-input" aria-label="Normas do template" value={saveStandards} onChange={(event) => setSaveStandards(event.target.value)} placeholder="ABNT NBR 8403; ABNT NBR 10126" />
            </label>
            <label className="cad-template-check">
              <input type="checkbox" aria-label="Levar a folha do desenho" checked={saveSheet} onChange={(event) => setSaveSheet(event.target.checked)} />
              {" "}Levar a folha do desenho (formato, orientação, revisões e os campos de empresa e disciplina), se houver
            </label>
            <div className="cad-modal-grid">
              <label className="cad-modal-field">
                <span>Escala em que este desenho está</span>
                <ScaleSelect label="Escala do desenho atual" value={saveScale} onChange={setSaveScale} />
              </label>
              <label className="cad-modal-field">
                <span>Onde guardar</span>
                <select className="cad-cloud-input" aria-label="Onde guardar o template" value={saveTarget} onChange={(event) => setSaveTarget(event.target.value as typeof saveTarget)}>
                  <option value="user">Meus templates (neste navegador)</option>
                  <option value="tenant">Empresa — visível a todos</option>
                  <option value="private">Empresa — só eu e os administradores</option>
                  <option value="file">Arquivo (.cadtemplate.json)</option>
                </select>
              </label>
            </div>
            <span className="cad-template-hint">
              O template guarda as camadas (cor, tipo e espessura de linha), os estilos de cota e as unidades deste desenho — nunca as entidades.
              Os tamanhos das cotas voltam para o papel (divididos pela escala informada).
            </span>
            {savePreview !== null && <TemplatePreview template={savePreview} scale={1} />}
          </div>
        </div>
      )}
    </Modal>
  );
}
