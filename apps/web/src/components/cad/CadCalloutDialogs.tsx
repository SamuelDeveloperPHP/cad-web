import { UpdateEntityCommand, setMultiLeaderText, type CadEntity, type MultiLeaderEntity } from "@cad-web/cad-core";
import { DIMENSION_ARROW_TYPES, convertUnit, type DimensionArrowType, type MultiLeaderFrame, type MultiLeaderLineType } from "@cad-web/cad-geometry";
import { parseGridTableCsv } from "@cad-web/cad-io";
import { useMemo, useState } from "react";
import {
  loadLeaderStyle,
  loadNewTable,
  storeLeaderStyle,
  storeNewTable,
  type LeaderStyleSettings,
  type NewTableSettings
} from "../../services/calloutSettings";
import type { CadStore } from "../../state/useCadStore";
import { Modal } from "./CadBlockPanel";
import { CadGridTableEditor } from "./CadGridTableEditor";

const ARROW_LABELS: Readonly<Record<DimensionArrowType, string>> = {
  tick: "Traço arquitetônico",
  arrow: "Seta cheia",
  open: "Seta aberta",
  dot: "Ponto",
  none: "Sem seta"
};

const LEADER_TYPE_LABELS: ReadonlyArray<readonly [MultiLeaderLineType, string]> = [
  ["straight", "Reta"],
  ["spline", "Curva (spline)"],
  ["none", "Sem linha (só o apoio)"]
];

const FRAME_LABELS: ReadonlyArray<readonly [MultiLeaderFrame | "none", string]> = [
  ["none", "Sem moldura"],
  ["rectangle", "Retângulo"],
  ["circle", "Círculo"]
];

// Texto da altura em unidade de trabalho do desenho (ou mm de papel num layout) para unidades do documento.
function heightInDocumentUnits(text: string, cad: CadStore): number | null {
  const value = Number(text.trim().replace(",", "."));

  if (text.trim() === "" || !Number.isFinite(value) || value <= 0) {
    return null;
  }

  return cad.activeLayoutId !== null ? value : convertUnit(value, cad.modelDocument.displayUnit ?? cad.modelDocument.units, cad.modelDocument.units);
}

function heightUnit(cad: CadStore): string {
  return cad.activeLayoutId !== null ? "mm no papel" : cad.modelDocument.displayUnit ?? cad.modelDocument.units;
}

/** Janelas das chamadas múltiplas e das tabelas em grade (aparência, nova tabela, editor de células e texto da chamada). */
export function CadCalloutDialogs({ cad }: { cad: CadStore }) {
  const dialog = cad.calloutDialog;

  if (dialog === null) {
    return null;
  }

  switch (dialog.kind) {
    case "leaderStyle":
      return <CadLeaderStyleDialog cad={cad} onClose={cad.closeCalloutDialog} />;
    case "newTable":
      return <CadNewTableDialog cad={cad} onClose={cad.closeCalloutDialog} />;
    case "editTable":
      return <CadGridTableEditor key={dialog.entityId} cad={cad} entityId={dialog.entityId} onClose={cad.closeCalloutDialog} />;
    case "editLeader":
      return <CadLeaderTextDialog key={dialog.entityId} cad={cad} entityId={dialog.entityId} onClose={cad.closeCalloutDialog} />;
  }
}

/** Aparência da próxima chamada: tipo de linha, seta, moldura, altura do texto e conteúdo (texto ou bloco). */
function CadLeaderStyleDialog({ cad, onClose }: { cad: CadStore; onClose(): void }) {
  const [style, setStyle] = useState<LeaderStyleSettings>(() => loadLeaderStyle());
  const blocks = useMemo(() => (cad.document.blocks ?? []).map((block) => block.name).sort((a, b) => a.localeCompare(b)), [cad.document.blocks]);
  const patch = (next: Partial<LeaderStyleSettings>) => setStyle((current) => ({ ...current, ...next }));
  const blockReady = style.content === "text" || blocks.includes(style.blockName);

  const submit = () => {
    if (!blockReady) {
      return;
    }

    storeLeaderStyle(style);
    const height = heightInDocumentUnits(style.textHeight, cad);
    const scale = Number(style.blockScale.replace(",", "."));

    cad.startMultiLeader({
      leaderType: style.leaderType,
      arrowType: style.arrowType,
      ...(style.frame !== "none" ? { frame: style.frame } : {}),
      ...(height !== null ? { textHeight: height } : {}),
      ...(style.content === "block" ? { block: { name: style.blockName, scale: Number.isFinite(scale) && scale > 0 ? scale : 1 } } : {})
    });
    onClose();
  };

  return (
    <Modal
      title="Chamada múltipla"
      onCancel={onClose}
      onSubmit={submit}
      actions={(
        <>
          <button type="button" className="cad-cloud-btn" onClick={onClose}>Cancelar</button>
          <button type="submit" className="cad-cloud-btn primary" disabled={!blockReady}>Posicionar</button>
        </>
      )}
    >
      <div className="cad-template-detail">
        <label className="cad-modal-field">
          <span>Linha da chamada</span>
          <select className="cad-cloud-input" aria-label="Linha da chamada" data-autofocus value={style.leaderType} onChange={(event) => patch({ leaderType: event.target.value as MultiLeaderLineType })}>
            {LEADER_TYPE_LABELS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <label className="cad-modal-field">
          <span>Ponta</span>
          <select className="cad-cloud-input" aria-label="Ponta da chamada" value={style.arrowType} onChange={(event) => patch({ arrowType: event.target.value as DimensionArrowType })}>
            {DIMENSION_ARROW_TYPES.map((type) => <option key={type} value={type}>{ARROW_LABELS[type]}</option>)}
          </select>
        </label>
        <label className="cad-modal-field">
          <span>Conteúdo</span>
          <select className="cad-cloud-input" aria-label="Conteúdo da chamada" value={style.content} onChange={(event) => patch({ content: event.target.value as "text" | "block" })}>
            <option value="text">Texto</option>
            <option value="block" disabled={blocks.length === 0}>Bloco do desenho{blocks.length === 0 ? " (nenhum bloco)" : ""}</option>
          </select>
        </label>
        {style.content === "text" ? (
          <>
            <label className="cad-modal-field">
              <span>Moldura do texto</span>
              <select className="cad-cloud-input" aria-label="Moldura do texto" value={style.frame} onChange={(event) => patch({ frame: event.target.value as MultiLeaderFrame | "none" })}>
                {FRAME_LABELS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
            <label className="cad-modal-field">
              <span>Altura do texto ({heightUnit(cad)}; vazio = a do desenho)</span>
              <input className="cad-cloud-input" aria-label="Altura do texto" inputMode="decimal" value={style.textHeight} onChange={(event) => patch({ textHeight: event.target.value })} />
            </label>
          </>
        ) : (
          <>
            <label className="cad-modal-field">
              <span>Bloco</span>
              <select className="cad-cloud-input" aria-label="Bloco da chamada" value={style.blockName} onChange={(event) => patch({ blockName: event.target.value })}>
                <option value="">Escolha um bloco…</option>
                {blocks.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
            </label>
            <label className="cad-modal-field">
              <span>Escala do bloco</span>
              <input className="cad-cloud-input" aria-label="Escala do bloco" inputMode="decimal" value={style.blockScale} onChange={(event) => patch({ blockScale: event.target.value })} />
            </label>
          </>
        )}
        <p className="cad-modal-hint">Depois de posicionar: clique a ponta da seta, clique a junção e digite o texto (use \P para mudar de linha). Mais linhas se adicionam com “+ Linha”.</p>
      </div>
    </Modal>
  );
}

/** Texto da chamada selecionada em uma caixa de várias linhas. */
function CadLeaderTextDialog({ cad, entityId, onClose }: { cad: CadStore; entityId: string; onClose(): void }) {
  const entity = cad.document.entities.find((item): item is MultiLeaderEntity => item.id === entityId && item.type === "annotation" && item.kind === "multileader");
  const [text, setText] = useState(entity?.content.kind === "text" ? entity.content.text : "");

  if (entity === undefined) {
    return null;
  }

  const submit = () => {
    const changed = setMultiLeaderText(entity, text);

    cad.executeCommand(new UpdateEntityCommand(entity.id, { content: changed.content, roots: changed.roots } as Partial<CadEntity>));
    onClose();
  };

  return (
    <Modal
      title="Texto da chamada"
      onCancel={onClose}
      onSubmit={submit}
      actions={(
        <>
          <button type="button" className="cad-cloud-btn" onClick={onClose}>Cancelar</button>
          <button type="submit" className="cad-cloud-btn primary">Aplicar</button>
        </>
      )}
    >
      {entity.content.kind === "block" ? (
        <p>Esta chamada tem o bloco “{entity.content.name}” como conteúdo. Para trocar por texto, apague a chamada e crie outra.</p>
      ) : (
        <label className="cad-modal-field">
          <span>Texto (Ctrl+Enter aplica)</span>
          <textarea
            className="cad-cloud-input"
            aria-label="Texto da chamada"
            data-autofocus
            rows={5}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                submit();
              }
            }}
          />
        </label>
      )}
    </Modal>
  );
}

/** Tamanho, estilo e textos iniciais da tabela; o clique no desenho a posiciona e o editor abre em seguida. */
function CadNewTableDialog({ cad, onClose }: { cad: CadStore; onClose(): void }) {
  const [settings, setSettings] = useState<NewTableSettings>(() => loadNewTable());
  const [pasted, setPasted] = useState("");
  const patch = (next: Partial<NewTableSettings>) => setSettings((current) => ({ ...current, ...next }));
  const values = useMemo(() => (pasted.trim() === "" ? [] : parseGridTableCsv(pasted)), [pasted]);
  const typedRows = Math.floor(Number(settings.rows));
  const typedColumns = Math.floor(Number(settings.columns));
  // A planilha colada define o tamanho mínimo.
  const rows = Math.max(Number.isFinite(typedRows) ? typedRows : 0, values.length);
  const columns = Math.max(Number.isFinite(typedColumns) ? typedColumns : 0, ...values.map((line) => line.length));
  const ready = rows >= 1 && columns >= 1 && rows <= 500 && columns <= 100;

  const submit = () => {
    if (!ready) {
      return;
    }

    storeNewTable(settings);
    const height = heightInDocumentUnits(settings.textHeight, cad);
    const width = heightInDocumentUnits(settings.columnWidth, cad);

    cad.startGridTable({
      rows,
      columns,
      titleRow: settings.titleRow,
      headerRow: settings.headerRow,
      ...(height !== null ? { textHeight: height } : {}),
      ...(width !== null ? { columnWidth: width } : {}),
      ...(values.length > 0 ? { values } : {}),
      ...(settings.openEditor ? { onCreated: (table) => { cad.openCalloutDialog({ kind: "editTable", entityId: table.id }); } } : {})
    });
    onClose();
  };

  return (
    <Modal
      title="Tabela"
      onCancel={onClose}
      onSubmit={submit}
      actions={(
        <>
          <button type="button" className="cad-cloud-btn" onClick={onClose}>Cancelar</button>
          <button type="submit" className="cad-cloud-btn primary" disabled={!ready}>Posicionar</button>
        </>
      )}
    >
      <div className="cad-template-detail">
        <div className="cad-grid-fields">
          <label className="cad-modal-field">
            <span>Linhas</span>
            <input className="cad-cloud-input" aria-label="Linhas" data-autofocus inputMode="numeric" value={settings.rows} onChange={(event) => patch({ rows: event.target.value })} />
          </label>
          <label className="cad-modal-field">
            <span>Colunas</span>
            <input className="cad-cloud-input" aria-label="Colunas" inputMode="numeric" value={settings.columns} onChange={(event) => patch({ columns: event.target.value })} />
          </label>
          <label className="cad-modal-field">
            <span>Altura do texto ({heightUnit(cad)})</span>
            <input className="cad-cloud-input" aria-label="Altura do texto da tabela" inputMode="decimal" placeholder="a do desenho" value={settings.textHeight} onChange={(event) => patch({ textHeight: event.target.value })} />
          </label>
          <label className="cad-modal-field">
            <span>Largura da coluna ({heightUnit(cad)})</span>
            <input className="cad-cloud-input" aria-label="Largura da coluna" inputMode="decimal" placeholder="automática" value={settings.columnWidth} onChange={(event) => patch({ columnWidth: event.target.value })} />
          </label>
        </div>
        <label className="cad-modal-check"><input type="checkbox" checked={settings.titleRow} onChange={(event) => patch({ titleRow: event.target.checked })} /> Linha de título (primeira linha)</label>
        <label className="cad-modal-check"><input type="checkbox" checked={settings.headerRow} onChange={(event) => patch({ headerRow: event.target.checked })} /> Linha de cabeçalho</label>
        <label className="cad-modal-field">
          <span>Textos iniciais (opcional): cole uma planilha ou CSV</span>
          <textarea className="cad-cloud-input" aria-label="Textos iniciais" rows={4} value={pasted} onChange={(event) => setPasted(event.target.value)} />
        </label>
        {values.length > 0 && <p className="cad-modal-hint">A planilha colada tem {values.length} linha(s) × {Math.max(...values.map((line) => line.length))} coluna(s); a tabela terá {rows} × {columns}.</p>}
        <label className="cad-modal-check"><input type="checkbox" checked={settings.openEditor} onChange={(event) => patch({ openEditor: event.target.checked })} /> Abrir o editor de células depois de posicionar</label>
      </div>
    </Modal>
  );
}
