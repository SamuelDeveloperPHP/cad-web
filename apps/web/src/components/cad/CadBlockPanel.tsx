import {
  CompositeCommand,
  DeleteBlockDefinitionCommand,
  ReorderBlockAttributesCommand,
  SyncBlockAttributesCommand,
  UpdateEntityCommand,
  attributeDefinitions,
  attributeInDrawing,
  attributeValueFromDrawing,
  blockIsReferenced,
  findBlockDefinition,
  normalizeAttributeTag,
  referenceAttributes,
  type AttributeDisplayMode,
  type AttributeValue,
  type BlockDefinition,
  type BlockReferenceEntity,
  type CadCommand,
  type CadDocument,
  type DrawingAttributeChanges,
  type ReferenceAttribute,
  type TextEntity,
  ownBlocks,
  ownLayers
} from "@cad-web/cad-core";
import { visualDegreesToWorldRadians, worldRadiansToVisualDegrees } from "@cad-web/cad-geometry";
import type { AttributeDefinitionSettings, AttributeValuesRequest } from "@cad-web/cad-tools";
import { ArrowDown, ArrowUp, Component, Library, SlidersHorizontal, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { HatchSettingsDialog } from "./CadHatchDialog";
import { SaveBlockToLibraryDialog } from "./CadLibraryPanel";
import { downloadAttributesCsv } from "../../services/cadJsonExport";
import { workingLengthFormat } from "../../services/workingUnits";
import type { CadStore } from "../../state/useCadStore";

// Altura sugerida no ATTDEF quando o estilo de cota ativo não informa uma.
const FALLBACK_ATTRIBUTE_HEIGHT = 2.5;

// Quantas referências no desenho (e dentro de outros blocos) usam cada definição.
function countReferences(document: CadDocument, name: string): number {
  const countIn = (entities: CadDocument["entities"]) => entities.filter((entity) => entity.type === "block" && entity.blockName === name).length;
  return countIn(document.entities) + (document.blocks ?? []).reduce((total, block) => total + (block.name === name ? 0 : countIn(block.entities)), 0);
}

/**
 * Lista as definições de bloco do desenho: edita no editor de blocos, insere (ferramenta Insert já no bloco escolhido) e remove as
 * definições sem uso. A criação é feita com a ferramenta Block a partir da seleção.
 */
export function CadBlockPanel({ cad }: { cad: CadStore }) {
  const blocks = ownBlocks(cad.document);
  const [savingToLibrary, setSavingToLibrary] = useState<string | null>(null);
  const [libraryMessage, setLibraryMessage] = useState("");

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: 8, overflowY: "auto" }}>
      <div style={{ fontSize: 12, opacity: 0.75, lineHeight: 1.4 }}>
        Select objects and run <b>BLOCK</b> (B) to create a block; <b>INSERT</b> (I) places it. Blocks imported from DXF appear here.
      </div>
      <div style={{ display: "flex", gap: 6 }}>
        <button type="button" className="cad-ribbon-btn cad-ribbon-btn-secondary" onClick={() => cad.setActiveTool("block")} title="Create a block from the selection">
          <Component size={16} /> New from selection
        </button>
      </div>
      {blocks.some((block) => attributeDefinitions(block.entities).length > 0) && (
        <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6, fontSize: 12 }}>
          <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
            Atributos
            <select
              className="cad-cloud-input"
              aria-label="Exibição dos atributos (ATTDISP)"
              value={cad.document.attributeDisplay ?? "normal"}
              onChange={(event) => cad.runCommandLine(`attdisp ${event.target.value as AttributeDisplayMode}`)}
            >
              <option value="normal">Normal</option>
              <option value="on">Mostrar todos</option>
              <option value="off">Ocultar todos</option>
            </select>
          </label>
          <button
            type="button"
            className="cad-cloud-btn"
            onClick={() => {
              if (!downloadAttributesCsv(cad.document)) {
                window.alert("Nenhuma inserção com atributos no desenho.");
              }
            }}
          >
            Lista (CSV)
          </button>
        </div>
      )}
      {libraryMessage !== "" && <div role="status" style={{ fontSize: 12, color: "#86efac" }}>{libraryMessage}</div>}
      {blocks.length === 0 && <div style={{ padding: "12px 0", opacity: 0.6, fontSize: 12 }}>No blocks in this drawing. A aba <b>Library</b> tem blocos prontos por disciplina.</div>}
      {blocks.map((block) => {
        // No editor de blocos, o desenho principal fica nos níveis de baixo e também conta.
        const outerUses = cad.blockEdit?.outerEntities.filter((entity) => entity.type === "block" && entity.blockName === block.name).length ?? 0;
        const uses = countReferences(cad.document, block.name) + outerUses;
        const open = cad.blockEdit?.names.includes(block.name) === true;
        const used = open || outerUses > 0 || blockIsReferenced(cad.document, block.name);
        const cyclic = cad.blockEdit?.forbiddenBlockNames.has(block.name) === true;

        return (
          <div
            key={block.name}
            data-testid="block-row"
            style={{ display: "flex", alignItems: "center", gap: 6, padding: "6px 8px", border: "1px solid var(--cad-border)", borderRadius: 6 }}
          >
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={block.name}>{block.name}</div>
              <div style={{ fontSize: 11, opacity: 0.65 }}>
                {block.entities.length} objects · {uses} insert{uses === 1 ? "" : "s"}
                {attributeDefinitions(block.entities).length > 0 && ` · ${attributeDefinitions(block.entities).length} att`}
              </div>
            </div>
            <button
              type="button"
              className="cad-ribbon-btn cad-ribbon-btn-secondary"
              disabled={cad.blockEdit !== null}
              onClick={() => cad.openBlockEditor(block.name)}
              title={cad.blockEdit !== null ? "Inside the editor, double-click a nested block to open it" : `Edit ${block.name}`}
            >
              Edit
            </button>
            <button
              type="button"
              className="cad-ribbon-btn cad-ribbon-btn-secondary"
              disabled={cyclic}
              onClick={() => cad.startBlockInsert(block.name)}
              title={cyclic ? "A block cannot be inserted inside itself" : `Insert ${block.name}`}
            >
              Insert
            </button>
            <button
              type="button"
              className="cad-ribbon-btn cad-ribbon-btn-secondary"
              onClick={() => setSavingToLibrary(block.name)}
              title={`Guardar ${block.name} na biblioteca`}
              aria-label={`Guardar ${block.name} na biblioteca`}
            >
              <Library size={14} />
            </button>
            <button
              type="button"
              className="cad-ribbon-btn cad-ribbon-btn-secondary"
              disabled={used}
              onClick={() => cad.executeCommand(new DeleteBlockDefinitionCommand(block))}
              title={used ? "In use: erase or explode its references first" : `Delete ${block.name}`}
            >
              <Trash2 size={14} />
            </button>
          </div>
        );
      })}
      {savingToLibrary !== null && (
        <SaveBlockToLibraryDialog
          document={cad.document}
          blockName={savingToLibrary}
          onClose={(message) => {
            setSavingToLibrary(null);
            setLibraryMessage(message ?? "");
          }}
        />
      )}
    </div>
  );
}

// Janela modal nativa: prende o foco, deixa o fundo inerte e o Esc cancela.
export function Modal({ title, onCancel, onSubmit, children, actions, className }: {
  title: string;
  className?: string;
  onCancel(): void;
  onSubmit(): void;
  children: ReactNode;
  actions: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = ref.current!;

    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      className={className === undefined ? "cad-modal" : `cad-modal ${className}`}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        <header className="cad-modal-header">{title}</header>
        <div className="cad-modal-body">{children}</div>
        <footer className="cad-modal-actions">{actions}</footer>
      </form>
    </dialog>
  );
}

// Valor de atributo: uma linha (Enter confirma) ou várias (Ctrl+Enter confirma).
function ValueInput({ value, multiline, readOnly, autoFocus, label, onChange }: {
  value: string;
  multiline?: boolean | undefined;
  readOnly?: boolean;
  autoFocus?: boolean;
  label: string;
  onChange(value: string): void;
}) {
  const shared = {
    className: "cad-cloud-input",
    value,
    readOnly,
    "aria-label": label,
    ...(autoFocus === true ? { "data-autofocus": true } : {})
  };

  if (multiline !== true) {
    return <input {...shared} onChange={(event) => onChange(event.target.value)} />;
  }

  const submitWithControl = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  };

  return <textarea {...shared} rows={3} onKeyDown={submitWithControl} onChange={(event) => onChange(event.target.value)} />;
}

// Número digitado livremente; só valores válidos são repassados.
function NumberInput({ value, decimals, label, onChange }: { value: number; decimals: number; label: string; onChange(value: number): void }) {
  const [text, setText] = useState(() => value.toFixed(decimals));
  const [focused, setFocused] = useState(false);

  return (
    <input
      className="cad-cloud-input"
      type="number"
      step="any"
      aria-label={label}
      value={focused ? text : value.toFixed(decimals)}
      onFocus={() => {
        setText(value.toFixed(decimals));
        setFocused(true);
      }}
      onBlur={() => setFocused(false)}
      onChange={(event) => {
        setText(event.target.value);
        const parsed = Number.parseFloat(event.target.value);

        if (Number.isFinite(parsed)) {
          onChange(parsed);
        }
      }}
    />
  );
}

// Janela de valores pedida pela inserção, com o passo de conferência dos atributos "verificar".
function ValuesDialog({ request, onClose }: { request: AttributeValuesRequest; onClose(): void }) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(request.fields.map((field) => [field.tag, field.defaultValue])));
  const [verifying, setVerifying] = useState(false);
  const fields = verifying ? request.fields.filter((field) => field.verify === true) : request.fields;

  const cancel = () => {
    onClose();
    request.onCancel();
  };

  const submit = () => {
    if (!verifying && request.fields.some((field) => field.verify === true)) {
      setVerifying(true);
      return;
    }

    onClose();
    request.onConfirm(values);
  };

  return (
    <Modal
      title={verifying ? `Confira os valores — ${request.blockName}` : `Atributos — ${request.blockName}`}
      onCancel={cancel}
      onSubmit={submit}
      actions={(
        <>
          {verifying && <button type="button" className="cad-cloud-btn" onClick={() => setVerifying(false)}>Voltar</button>}
          <button type="button" className="cad-cloud-btn" onClick={cancel}>Cancelar</button>
          <button type="submit" className="cad-cloud-btn primary">{verifying ? "Confirmar" : "OK"}</button>
        </>
      )}
    >
      {fields.map((field, index) => (
        <label key={`${field.tag}-${verifying}`} className="cad-cloud-field">
          <span>{field.prompt} <small>({field.tag})</small></span>
          <ValueInput
            label={field.tag}
            value={values[field.tag] ?? ""}
            multiline={field.multiline}
            autoFocus={index === 0}
            onChange={(value) => setValues((current) => ({ ...current, [field.tag]: value }))}
          />
        </label>
      ))}
    </Modal>
  );
}

// Definição de atributo (ATTDEF e edição da definição).
function DefinitionDialog({ cad, initial, usedTags, onCancel, onConfirm }: {
  cad: CadStore;
  initial: AttributeDefinitionSettings | null;
  usedTags: ReadonlyArray<string>;
  onCancel(): void;
  onConfirm(settings: AttributeDefinitionSettings): void;
}) {
  const length = workingLengthFormat(cad.document);
  const styleHeight = cad.document.dimensionStyles?.find((style) => style.id === cad.document.activeDimensionStyleId)?.textHeight;
  const [attribute, setAttribute] = useState(() => initial?.attribute ?? { tag: "", defaultValue: "" });
  const [height, setHeight] = useState(() => length.format(initial?.height ?? (styleHeight !== undefined && styleHeight > 0 ? styleHeight : FALLBACK_ATTRIBUTE_HEIGHT)));
  const [rotation, setRotation] = useState(() => String(Number(worldRadiansToVisualDegrees(initial?.rotation ?? 0).toFixed(4))));
  const [align, setAlign] = useState(initial?.horizontalAlign ?? "left");
  const [error, setError] = useState<string | null>(null);
  const constant = attribute.constant === true;

  const flag = (key: "invisible" | "constant" | "verify" | "preset" | "multiline", label: string, disabled = false) => (
    <label className="cad-modal-check">
      <input
        type="checkbox"
        checked={attribute[key] === true && !disabled}
        disabled={disabled}
        onChange={(event) => setAttribute((current) => ({ ...current, [key]: event.target.checked }))}
      />
      {label}
    </label>
  );

  const submit = () => {
    const tag = normalizeAttributeTag(attribute.tag);
    const parsedHeight = length.parse(height, 0);

    if (tag === "") {
      setError("Informe o identificador.");
      return;
    }

    if (usedTags.includes(tag)) {
      setError(`Já existe um atributo "${tag}" neste bloco.`);
      return;
    }

    if (!(parsedHeight > 0)) {
      setError("A altura precisa ser maior que zero.");
      return;
    }

    const degrees = Number.parseFloat(rotation);
    const prompt = constant ? "" : (attribute.prompt ?? "").trim();

    onConfirm({
      attribute: {
        tag,
        defaultValue: attribute.defaultValue,
        ...(prompt !== "" ? { prompt } : {}),
        ...(attribute.invisible === true ? { invisible: true } : {}),
        ...(constant ? { constant: true } : {}),
        ...(!constant && attribute.verify === true ? { verify: true } : {}),
        ...(!constant && attribute.preset === true ? { preset: true } : {}),
        ...(attribute.multiline === true ? { multiline: true } : {})
      },
      height: parsedHeight,
      rotation: visualDegreesToWorldRadians(Number.isFinite(degrees) ? degrees : 0),
      horizontalAlign: align
    });
  };

  return (
    <Modal
      title="Definição de atributo"
      onCancel={onCancel}
      onSubmit={submit}
      actions={(
        <>
          <button type="button" className="cad-cloud-btn" onClick={onCancel}>Cancelar</button>
          <button type="submit" className="cad-cloud-btn primary">OK</button>
        </>
      )}
    >
      {error !== null && <p className="cad-cloud-msg error" role="alert">{error}</p>}
      <label className="cad-cloud-field">
        Identificador
        <input className="cad-cloud-input" data-autofocus value={attribute.tag} onChange={(event) => setAttribute((current) => ({ ...current, tag: event.target.value.toUpperCase() }))} />
      </label>
      <label className="cad-cloud-field">
        Pergunta
        <input className="cad-cloud-input" value={constant ? "" : attribute.prompt ?? ""} disabled={constant} onChange={(event) => setAttribute((current) => ({ ...current, prompt: event.target.value }))} />
      </label>
      <label className="cad-cloud-field">
        {constant ? "Valor" : "Valor padrão"}
        <ValueInput label="Valor padrão" value={attribute.defaultValue} multiline={attribute.multiline} onChange={(defaultValue) => setAttribute((current) => ({ ...current, defaultValue }))} />
      </label>
      <fieldset className="cad-modal-modes">
        <legend>Modos</legend>
        {flag("invisible", "Invisível")}
        {flag("constant", "Constante")}
        {flag("verify", "Verificar", constant)}
        {flag("preset", "Predefinido", constant)}
        {flag("multiline", "Várias linhas")}
      </fieldset>
      <div className="cad-modal-grid">
        <label className="cad-cloud-field">
          Altura ({length.unit})
          <input className="cad-cloud-input" type="number" step="any" value={height} onChange={(event) => setHeight(event.target.value)} />
        </label>
        <label className="cad-cloud-field">
          Rotação (°)
          <input className="cad-cloud-input" type="number" step="any" value={rotation} onChange={(event) => setRotation(event.target.value)} />
        </label>
        <label className="cad-cloud-field">
          Justificação
          <select className="cad-cloud-input" value={align} onChange={(event) => setAlign(event.target.value as "left" | "center" | "right")}>
            <option value="left">Esquerda</option>
            <option value="center">Centro</option>
            <option value="right">Direita</option>
          </select>
        </label>
      </div>
    </Modal>
  );
}

// Formatação de um atributo de uma inserção, com altura e rotação como aparecem no desenho.
function AttributeFormat({ cad, reference, block, row, draft, onChange }: {
  cad: CadStore;
  reference: BlockReferenceEntity;
  block: BlockDefinition;
  row: ReferenceAttribute;
  draft: AttributeValue;
  onChange(value: AttributeValue): void;
}) {
  const length = workingLengthFormat(cad.document);
  const { tag } = row.definition.attribute;
  const placed: TextEntity = attributeInDrawing({ ...reference, attributes: { [tag]: draft } }, block, row.definition);
  const scale = length.parse("1", 1);
  const change = (changes: DrawingAttributeChanges) => onChange(attributeValueFromDrawing(reference, block, row.definition, draft, changes));
  const without = (key: keyof AttributeValue) => {
    const { [key]: _removed, ...rest } = draft;
    return rest;
  };
  const visibility = draft.invisible === undefined ? "" : draft.invisible ? "hidden" : "shown";

  return (
    <div className="cad-modal-grid">
      <label className="cad-cloud-field">
        Altura ({length.unit})
        <NumberInput label={`${tag} altura`} value={placed.height / scale} decimals={3} onChange={(height) => change({ height: height * scale })} />
      </label>
      <label className="cad-cloud-field">
        Rotação (°)
        <NumberInput label={`${tag} rotação`} value={worldRadiansToVisualDegrees(placed.rotation ?? 0)} decimals={2} onChange={(degrees) => change({ rotation: visualDegreesToWorldRadians(degrees) })} />
      </label>
      <label className="cad-cloud-field">
        Justificação
        <select className="cad-cloud-input" aria-label={`${tag} justificação`} value={placed.horizontalAlign ?? "left"} onChange={(event) => change({ horizontalAlign: event.target.value as "left" | "center" | "right" })}>
          <option value="left">Esquerda</option>
          <option value="center">Centro</option>
          <option value="right">Direita</option>
        </select>
      </label>
      <label className="cad-cloud-field">
        Camada
        <select className="cad-cloud-input" aria-label={`${tag} camada`} value={draft.layerId ?? ""} onChange={(event) => onChange(event.target.value === "" ? without("layerId") : { ...draft, layerId: event.target.value })}>
          <option value="">Da definição</option>
          {ownLayers(cad.document).map((layer) => <option key={layer.id} value={layer.id}>{layer.name}</option>)}
        </select>
      </label>
      <label className="cad-cloud-field">
        Visibilidade
        <select
          className="cad-cloud-input"
          aria-label={`${tag} visibilidade`}
          value={visibility}
          onChange={(event) => onChange(event.target.value === "" ? without("invisible") : { ...draft, invisible: event.target.value === "hidden" })}
        >
          <option value="">Da definição</option>
          <option value="shown">Visível</option>
          <option value="hidden">Invisível</option>
        </select>
      </label>
      <div className="cad-cloud-field">
        Cor
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <input type="color" aria-label={`${tag} cor`} value={draft.color ?? row.definition.color ?? "#ffffff"} onChange={(event) => onChange({ ...draft, color: event.target.value })} />
          <button type="button" className="cad-cloud-ghost" disabled={draft.color === undefined} onClick={() => onChange(without("color"))}>
            {draft.color === undefined ? "Da definição" : "Remover"}
          </button>
        </div>
      </div>
      <button type="button" className="cad-cloud-ghost" onClick={() => onChange(draft.value === undefined ? {} : { value: draft.value })}>
        Voltar ao formato da definição
      </button>
    </div>
  );
}

// Atributos de uma inserção (o EATTEDIT do AutoCAD): valores, formatação e ordem.
function ReferenceDialog({ cad, entityId, onClose }: { cad: CadStore; entityId: string; onClose(): void }) {
  const reference = cad.document.entities.find((entity): entity is BlockReferenceEntity => entity.id === entityId && entity.type === "block");
  const block = reference === undefined ? undefined : findBlockDefinition(cad.document.blocks, reference.blockName);
  const rows = reference === undefined ? [] : referenceAttributes(cad.document.blocks, reference);
  const [drafts, setDrafts] = useState<Record<string, AttributeValue>>(() => Object.fromEntries(
    rows.map((row) => [row.definition.attribute.tag, { ...row.stored, value: row.value }])
  ));
  const [order, setOrder] = useState<ReadonlyArray<string>>(() => rows.map((row) => row.definition.attribute.tag));
  const [openTag, setOpenTag] = useState<string | null>(null);

  if (reference === undefined || block === undefined) {
    return null;
  }

  const byTag = new Map(rows.map((row) => [row.definition.attribute.tag, row]));
  const move = (tag: string, step: -1 | 1) => {
    const from = order.indexOf(tag);
    const next = [...order];

    next.splice(from, 1);
    next.splice(from + step, 0, tag);
    setOrder(next);
  };

  const submit = () => {
    const attributes: Record<string, AttributeValue> = { ...reference.attributes };

    for (const row of rows) {
      const { tag, constant } = row.definition.attribute;
      const draft = drafts[tag];

      // Sem mudança nenhuma, a inserção fica exatamente como estava.
      if (constant !== true && draft !== undefined && JSON.stringify(draft) !== JSON.stringify({ ...row.stored, value: row.value })) {
        attributes[tag] = draft;
      }
    }

    const commands: CadCommand[] = [];

    if (JSON.stringify(attributes) !== JSON.stringify({ ...reference.attributes })) {
      commands.push(new UpdateEntityCommand(reference.id, { attributes } as Partial<BlockReferenceEntity>));
    }

    if (order.some((tag, index) => rows[index]?.definition.attribute.tag !== tag)) {
      commands.push(new ReorderBlockAttributesCommand(block.name, order));
    }

    onClose();

    if (commands.length > 0) {
      cad.executeCommand(commands.length === 1 ? commands[0]! : new CompositeCommand(commands, "Edits block attributes."));
    }
  };

  return (
    <Modal
      title={`Atributos — ${block.name}`}
      onCancel={onClose}
      onSubmit={submit}
      actions={(
        <>
          <button
            type="button"
            className="cad-cloud-ghost"
            title="Refaz os atributos das inserções conforme a definição, mantendo os valores (ATTSYNC)"
            onClick={() => {
              onClose();
              cad.executeCommand(new SyncBlockAttributesCommand(block.name));
            }}
          >
            Sincronizar
          </button>
          <button
            type="button"
            className="cad-cloud-ghost"
            onClick={() => {
              onClose();
              cad.openBlockEditor(block.name);
            }}
          >
            Editar bloco
          </button>
          <span style={{ flex: 1 }} />
          <button type="button" className="cad-cloud-btn" onClick={onClose}>Cancelar</button>
          <button type="submit" className="cad-cloud-btn primary">OK</button>
        </>
      )}
    >
      {order.map((tag, index) => {
        const row = byTag.get(tag)!;
        const { attribute } = row.definition;
        const constant = attribute.constant === true;
        const draft = drafts[tag] ?? {};
        const setDraft = (value: AttributeValue) => setDrafts((current) => ({ ...current, [tag]: value }));

        return (
          <div key={tag} className="cad-modal-attribute" data-testid="attribute-row">
            <div className="cad-modal-attribute-line">
              <label className="cad-cloud-field" style={{ flex: 1 }}>
                <span>{attribute.prompt ?? tag} <small>({tag}{constant ? ", constante" : ""})</small></span>
                <ValueInput
                  label={tag}
                  value={constant ? row.value : draft.value ?? ""}
                  multiline={attribute.multiline}
                  readOnly={constant}
                  autoFocus={index === 0}
                  onChange={(value) => setDraft({ ...draft, value })}
                />
              </label>
              <button type="button" className="cad-cloud-btn" disabled={index === 0} onClick={() => move(tag, -1)} title="Subir" aria-label={`Subir ${tag}`}><ArrowUp size={14} /></button>
              <button type="button" className="cad-cloud-btn" disabled={index === order.length - 1} onClick={() => move(tag, 1)} title="Descer" aria-label={`Descer ${tag}`}><ArrowDown size={14} /></button>
              <button
                type="button"
                className="cad-cloud-btn"
                disabled={constant}
                aria-expanded={openTag === tag}
                aria-label={`Formatar ${tag}`}
                title="Altura, rotação, cor, camada e visibilidade"
                onClick={() => setOpenTag(openTag === tag ? null : tag)}
              >
                <SlidersHorizontal size={14} />
              </button>
            </div>
            {openTag === tag && !constant && <AttributeFormat cad={cad} reference={reference} block={block} row={row} draft={draft} onChange={setDraft} />}
          </div>
        );
      })}
    </Modal>
  );
}

// Janela de atributos aberta no momento, se houver.
export function CadAttributeDialogs({ cad }: { cad: CadStore }) {
  const dialog = cad.attributeDialog;

  if (dialog === null) {
    return null;
  }

  if (dialog.kind === "hatch") {
    const { request } = dialog;

    return (
      <HatchSettingsDialog
        initial={request.initial}
        onCancel={() => {
          cad.closeAttributeDialog();
          request.onCancel();
        }}
        onConfirm={(settings) => {
          cad.closeAttributeDialog();
          request.onConfirm(settings);
        }}
      />
    );
  }

  if (dialog.kind === "values") {
    return <ValuesDialog request={dialog.request} onClose={cad.closeAttributeDialog} />;
  }

  if (dialog.kind === "define") {
    const { request } = dialog;

    // Uma definição nova repete a aparência e os modos da anterior, com identificador e textos vazios.
    return (
      <DefinitionDialog
        cad={cad}
        initial={request.initial === null ? null : { ...request.initial, attribute: { ...request.initial.attribute, tag: "", defaultValue: "", prompt: "" } }}
        usedTags={request.usedTags}
        onCancel={() => {
          cad.closeAttributeDialog();
          request.onCancel();
        }}
        onConfirm={(settings) => {
          cad.closeAttributeDialog();
          request.onConfirm(settings);
        }}
      />
    );
  }

  if (dialog.kind === "editReference") {
    return <ReferenceDialog key={dialog.entityId} cad={cad} entityId={dialog.entityId} onClose={cad.closeAttributeDialog} />;
  }

  const entity = cad.document.entities.find((candidate): candidate is TextEntity => candidate.id === dialog.entityId && candidate.type === "text");

  if (entity?.attribute === undefined) {
    return null;
  }

  const usedTags = cad.blockEdit === null
    ? []
    : attributeDefinitions(cad.document.entities).filter((definition) => definition.id !== entity.id).map((definition) => definition.attribute.tag);

  return (
    <DefinitionDialog
      key={entity.id}
      cad={cad}
      initial={{
        attribute: entity.attribute,
        height: entity.height,
        ...(entity.rotation !== undefined ? { rotation: entity.rotation } : {}),
        ...(entity.horizontalAlign !== undefined ? { horizontalAlign: entity.horizontalAlign } : {})
      }}
      usedTags={usedTags}
      onCancel={cad.closeAttributeDialog}
      onConfirm={(settings) => {
        cad.closeAttributeDialog();
        cad.executeCommand(new UpdateEntityCommand(entity.id, {
          content: settings.attribute.tag,
          height: settings.height,
          rotation: settings.rotation,
          horizontalAlign: settings.horizontalAlign,
          attribute: settings.attribute
        } as Partial<TextEntity>));
      }}
    />
  );
}
