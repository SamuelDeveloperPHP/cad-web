import {
  UpdateEntityCommand,
  autoFitGridTableColumns,
  clearGridTableRange,
  deleteGridTableColumns,
  deleteGridTableRows,
  expandRangeToMerges,
  gridTableCell,
  gridTableOwner,
  insertGridTableColumns,
  insertGridTableRows,
  mergeGridTableCells,
  pasteGridTableValues,
  setGridTableColumnWidth,
  setGridTableRange,
  setGridTableRoles,
  setGridTableRowHeight,
  unmergeGridTableCells,
  type CadEntity,
  type CellRange,
  type GridTableEntity
} from "@cad-web/cad-core";
import type { TableAlign } from "@cad-web/cad-geometry";
import { parseGridTableCsv } from "@cad-web/cad-io";
import { useMemo, useRef, useState, type ClipboardEvent, type MouseEvent } from "react";
import { downloadGridTableCsv } from "../../services/surveyFiles";
import { workingLengthFormat } from "../../services/workingUnits";
import type { CadStore } from "../../state/useCadStore";
import { Modal } from "./CadBlockPanel";

const ALIGN_LABELS: ReadonlyArray<readonly [TableAlign, string]> = [
  ["topLeft", "Em cima, à esquerda"],
  ["topCenter", "Em cima, centralizado"],
  ["topRight", "Em cima, à direita"],
  ["middleLeft", "Meio, à esquerda"],
  ["middleCenter", "Meio, centralizado"],
  ["middleRight", "Meio, à direita"],
  ["bottomLeft", "Embaixo, à esquerda"],
  ["bottomCenter", "Embaixo, centralizado"],
  ["bottomRight", "Embaixo, à direita"]
];

// Campos da tabela que o editor altera; o comando final grava só o que mudou, num único desfazer.
const EDITABLE_FIELDS = ["columnWidths", "rowHeights", "cells", "merges", "titleRow", "headerRow", "title", "header", "data", "outerBorder", "innerBorder"] as const;

function normalizeRange(range: CellRange): CellRange {
  return {
    row1: Math.min(range.row1, range.row2),
    col1: Math.min(range.col1, range.col2),
    row2: Math.max(range.row1, range.row2),
    col2: Math.max(range.col1, range.col2)
  };
}

// Nome da célula como numa planilha: coluna em letras e linha em número (A1, B3, AA10).
function cellName(row: number, col: number): string {
  let letters = "";
  let value = col;

  do {
    letters = String.fromCharCode(65 + (value % 26)) + letters;
    value = Math.floor(value / 26) - 1;
  } while (value >= 0);

  return `${letters}${row + 1}`;
}

/**
 * Editor da tabela em grade: células com texto de várias linhas, mesclagem, linhas e colunas, alinhamento, cor, negrito,
 * larguras e alturas, título e cabeçalho, planilha colada e CSV. Todo o trabalho é feito numa cópia e entra no
 * desenho de uma vez (um desfazer); as operações são do kernel (cad-core), aqui só ficam os controles.
 */
export function CadGridTableEditor({ cad, entityId, onClose }: { cad: CadStore; entityId: string; onClose(): void }) {
  const original = cad.document.entities.find((item): item is GridTableEntity => item.id === entityId && item.type === "annotation" && item.kind === "gridTable");
  const [draft, setDraft] = useState<GridTableEntity | undefined>(original);
  const [anchor, setAnchor] = useState({ row: 0, col: 0 });
  const [focus, setFocus] = useState({ row: 0, col: 0 });
  const [message, setMessage] = useState("");
  const importInput = useRef<HTMLInputElement | null>(null);
  const len = useMemo(() => workingLengthFormat(cad.document), [cad.document]);

  if (original === undefined || draft === undefined) {
    return null;
  }

  const table = draft;
  const rows = table.rowHeights.length;
  const columns = table.columnWidths.length;
  const range = expandRangeToMerges(table, normalizeRange({ row1: anchor.row, col1: anchor.col, row2: focus.row, col2: focus.col }));
  const active = gridTableOwner(table, anchor.row, anchor.col);
  const cell = gridTableCell(table, active.row, active.col);
  const role = active.row === 0 && table.titleRow ? table.title : table.headerRow && active.row === (table.titleRow ? 1 : 0) ? table.header : table.data;
  const edit = (change: (current: GridTableEntity) => GridTableEntity | null, failure?: string) => {
    const next = change(table);

    if (next === null) {
      setMessage(failure ?? "Operação não permitida nesse trecho.");
      return;
    }

    setMessage("");
    setDraft(next);
  };

  const select = (row: number, col: number, extend: boolean) => {
    if (extend) {
      setFocus({ row, col });
    } else {
      setAnchor({ row, col });
      setFocus({ row, col });
    }
  };

  const onCellMouseDown = (event: MouseEvent, row: number, col: number) => {
    select(row, col, event.shiftKey);
  };

  const setText = (text: string) => edit((current) => setGridTableRange(current, { row1: active.row, col1: active.col, row2: active.row, col2: active.col }, { text }));
  const format = (patch: Parameters<typeof setGridTableRange>[2]) => edit((current) => setGridTableRange(current, range, patch));

  const paste = (text: string) => {
    const values = parseGridTableCsv(text);

    if (values.length === 0) {
      return;
    }

    edit((current) => pasteGridTableValues(current, range.row1, range.col1, values));
  };

  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    // Colar dentro da caixa de texto da célula é só texto; no grid vira planilha a partir da célula escolhida.
    if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) {
      return;
    }

    event.preventDefault();
    paste(event.clipboardData.getData("text/plain"));
  };

  const importCsv = async (file: File | undefined) => {
    if (file === undefined) {
      return;
    }

    paste(await file.text());
  };

  const submit = () => {
    const patch: Record<string, unknown> = {};

    for (const field of EDITABLE_FIELDS) {
      if (JSON.stringify(table[field]) !== JSON.stringify(original[field])) {
        patch[field] = table[field];
      }
    }

    if (Object.keys(patch).length > 0) {
      cad.executeCommand(new UpdateEntityCommand(original.id, patch as Partial<CadEntity>));
    }

    onClose();
  };

  const owners = (row: number, col: number) => table.merges.find((merge) => merge.row === row && merge.col === col);
  const selectedOwner = (row: number, col: number) => row >= range.row1 && row <= range.row2 && col >= range.col1 && col <= range.col2;
  const sameRowHeight = table.rowHeights[active.row] ?? 0;
  const sameColWidth = table.columnWidths[active.col] ?? 0;

  return (
    <Modal
      title="Editar tabela"
      className="cad-grid-editor-modal"
      onCancel={onClose}
      onSubmit={submit}
      actions={(
        <>
          <input ref={importInput} type="file" accept=".csv,.tsv,.txt,text/csv,text/plain" hidden aria-label="Arquivo CSV" onChange={(event) => { void importCsv(event.target.files?.[0]); event.target.value = ""; }} />
          <button type="button" className="cad-cloud-btn" onClick={() => importInput.current?.click()}>Importar CSV…</button>
          <button type="button" className="cad-cloud-btn" onClick={() => downloadGridTableCsv(table)}>Baixar CSV</button>
          <button type="button" className="cad-cloud-btn" onClick={onClose}>Cancelar</button>
          <button type="submit" className="cad-cloud-btn primary">Aplicar</button>
        </>
      )}
    >
      <div className="cad-grid-editor" onPaste={onPaste}>
        <div className="cad-grid-toolbar" role="toolbar" aria-label="Estrutura da tabela">
          <button type="button" className="cad-cloud-btn" onClick={() => edit((current) => insertGridTableRows(current, range.row1))}>Linha acima</button>
          <button type="button" className="cad-cloud-btn" onClick={() => edit((current) => insertGridTableRows(current, range.row2 + 1))}>Linha abaixo</button>
          <button type="button" className="cad-cloud-btn" onClick={() => edit((current) => insertGridTableColumns(current, range.col1))}>Coluna à esquerda</button>
          <button type="button" className="cad-cloud-btn" onClick={() => edit((current) => insertGridTableColumns(current, range.col2 + 1))}>Coluna à direita</button>
          <button type="button" className="cad-cloud-btn" onClick={() => edit((current) => deleteGridTableRows(current, range.row1, range.row2 - range.row1 + 1), "A tabela precisa ficar com ao menos uma linha.")}>Excluir linhas</button>
          <button type="button" className="cad-cloud-btn" onClick={() => edit((current) => deleteGridTableColumns(current, range.col1, range.col2 - range.col1 + 1), "A tabela precisa ficar com ao menos uma coluna.")}>Excluir colunas</button>
          <button type="button" className="cad-cloud-btn" onClick={() => edit((current) => mergeGridTableCells(current, range), "Selecione duas ou mais células para mesclar.")}>Mesclar</button>
          <button type="button" className="cad-cloud-btn" onClick={() => edit((current) => unmergeGridTableCells(current, active.row, active.col), "A célula não está mesclada.")}>Desfazer mescla</button>
          <button type="button" className="cad-cloud-btn" onClick={() => edit((current) => clearGridTableRange(current, range))}>Limpar</button>
          <button type="button" className="cad-cloud-btn" onClick={() => edit((current) => autoFitGridTableColumns(current))}>Ajustar colunas ao texto</button>
        </div>

        <div className="cad-grid-format" role="group" aria-label="Formato das células">
          <label className="cad-modal-field">
            <span>Alinhamento</span>
            <select className="cad-cloud-input" aria-label="Alinhamento da célula" value={cell.align ?? role.align} onChange={(event) => format({ align: event.target.value as TableAlign })}>
              {ALIGN_LABELS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          <label className="cad-modal-field">
            <span>Altura do texto ({len.unit})</span>
            <input className="cad-cloud-input" aria-label="Altura do texto da célula" inputMode="decimal" value={len.format(cell.textHeight ?? role.textHeight)} onChange={(event) => { const value = len.parse(event.target.value, 0); if (value > 0) format({ textHeight: value }); }} />
          </label>
          <label className="cad-modal-check"><input type="checkbox" aria-label="Negrito" checked={cell.bold ?? role.bold} onChange={(event) => format({ bold: event.target.checked })} /> Negrito</label>
          <label className="cad-modal-field">
            <span>Cor do texto</span>
            <input type="color" aria-label="Cor do texto" value={cell.color ?? role.color ?? "#000000"} onChange={(event) => format({ color: event.target.value })} />
          </label>
          <label className="cad-modal-field">
            <span>Preenchimento</span>
            <input type="color" aria-label="Cor de preenchimento" value={cell.fill ?? role.fill ?? "#ffffff"} onChange={(event) => format({ fill: event.target.value })} />
          </label>
          <button type="button" className="cad-cloud-btn" onClick={() => format({ color: undefined, fill: undefined, bold: undefined, align: undefined, textHeight: undefined })}>Formato padrão</button>
        </div>

        <div className="cad-grid-sizes" role="group" aria-label="Medidas">
          <label className="cad-modal-field">
            <span>Largura da coluna {cellName(0, active.col).replace(/\d+/, "")} ({len.unit})</span>
            <input className="cad-cloud-input" aria-label="Largura da coluna" inputMode="decimal" value={len.format(sameColWidth)} onChange={(event) => { const value = len.parse(event.target.value, 0); if (value > 0) edit((current) => setGridTableColumnWidth(current, active.col, value)); }} />
          </label>
          <label className="cad-modal-field">
            <span>Altura mínima da linha {active.row + 1} ({len.unit})</span>
            <input className="cad-cloud-input" aria-label="Altura da linha" inputMode="decimal" value={len.format(sameRowHeight)} onChange={(event) => { const value = len.parse(event.target.value, 0); if (value > 0) edit((current) => setGridTableRowHeight(current, active.row, value)); }} />
          </label>
          <label className="cad-modal-check"><input type="checkbox" checked={table.titleRow} onChange={(event) => edit((current) => setGridTableRoles(current, { titleRow: event.target.checked }))} /> Linha de título</label>
          <label className="cad-modal-check"><input type="checkbox" checked={table.headerRow} onChange={(event) => edit((current) => setGridTableRoles(current, { headerRow: event.target.checked }))} /> Linha de cabeçalho</label>
          <label className="cad-modal-check"><input type="checkbox" checked={table.outerBorder} onChange={(event) => edit((current) => ({ ...current, outerBorder: event.target.checked }))} /> Borda externa</label>
          <label className="cad-modal-check"><input type="checkbox" checked={table.innerBorder} onChange={(event) => edit((current) => ({ ...current, innerBorder: event.target.checked }))} /> Linhas internas</label>
        </div>

        <label className="cad-modal-field">
          <span>Texto da célula {cellName(active.row, active.col)} (várias linhas; Ctrl+V na grade cola uma planilha)</span>
          <textarea className="cad-cloud-input" aria-label="Texto da célula" data-autofocus rows={3} value={cell.text} onChange={(event) => setText(event.target.value)} />
        </label>

        <div className="cad-grid-scroll">
          <table className="cad-grid-table" aria-label="Células da tabela">
            <thead>
              <tr>
                <th />
                {table.columnWidths.map((_, col) => <th key={col}>{cellName(0, col).replace(/\d+/, "")}</th>)}
              </tr>
            </thead>
            <tbody>
              {table.rowHeights.map((_, row) => (
                <tr key={row}>
                  <th>{row + 1}</th>
                  {table.columnWidths.map((__, col) => {
                    const owner = gridTableOwner(table, row, col);

                    if (owner.row !== row || owner.col !== col) {
                      return null;
                    }

                    const merge = owners(row, col);
                    const text = gridTableCell(table, row, col).text;

                    return (
                      <td
                        key={col}
                        rowSpan={merge?.rowSpan ?? 1}
                        colSpan={merge?.colSpan ?? 1}
                        className={selectedOwner(row, col) ? "selected" : undefined}
                        aria-selected={selectedOwner(row, col)}
                        data-cell={cellName(row, col)}
                        onMouseDown={(event) => onCellMouseDown(event, row, col)}
                      >
                        {text}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="cad-modal-hint" role="status">{message === "" ? `${rows} linha(s) × ${columns} coluna(s). Clique numa célula; Shift+clique estende a seleção.` : message}</p>
      </div>
    </Modal>
  );
}
