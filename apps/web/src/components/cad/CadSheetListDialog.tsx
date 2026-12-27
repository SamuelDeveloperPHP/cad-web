import { NumberSheetsCommand, sheetIndex, type SheetNumbering } from "@cad-web/cad-core";
import { serializeSheetIndexToCsv } from "@cad-web/cad-io";
import { useMemo, useState } from "react";
import { downloadBlob } from "../../services/dxfExportService";
import { DEFAULT_SHEET_NUMBERING, loadSheetNumbering, storeSheetNumbering } from "../../services/sheetNumberingStore";
import type { CadStore } from "../../state/useCadStore";
import { Modal } from "./CadBlockPanel";

/** Lista de folhas do desenho: número de cada uma, o que está desatualizado, numerar, ir até a folha e CSV. */
export function CadSheetListDialog({ cad, onClose }: { cad: CadStore; onClose(): void }) {
  const [numbering, setNumbering] = useState<SheetNumbering>(() => ({ ...DEFAULT_SHEET_NUMBERING, ...loadSheetNumbering() }));
  const [notice, setNotice] = useState<string | null>(null);
  const rows = useMemo(() => sheetIndex(cad.document, numbering), [cad.document, numbering]);
  const stale = rows.filter((row) => row.stale).length;

  const change = (patch: Partial<SheetNumbering>) => {
    const next = { ...numbering, ...patch };
    setNumbering(next);
    storeSheetNumbering(next);
    setNotice(null);
  };

  const number = () => {
    if (cad.isBlockedByBlockEdit()) {
      return;
    }

    const command = new NumberSheetsCommand(numbering);

    cad.executeCommand(command);
    setNotice(
      command.result === null || command.result.changed === 0
        ? "As folhas já estavam numeradas."
        : `${command.result.changed} folha(s) renumerada(s). Desfazer (Ctrl+Z) devolve os números anteriores.`
    );
  };

  return (
    <Modal
      title="Folhas do desenho"
      className="cad-template-modal"
      onCancel={onClose}
      onSubmit={number}
      actions={(
        <>
          <button type="button" className="cad-cloud-btn" onClick={onClose}>Fechar</button>
          <button
            type="button"
            className="cad-cloud-btn"
            disabled={rows.length === 0}
            onClick={() => downloadBlob(new Blob([serializeSheetIndexToCsv(cad.document, numbering)], { type: "text/csv;charset=utf-8" }), "cad-web-folhas.csv")}
          >
            Lista (CSV)
          </button>
          <button type="submit" className="cad-cloud-btn primary" disabled={rows.length === 0}>Numerar folhas</button>
        </>
      )}
    >
      <div className="cad-template-detail">
        <div className="cad-modal-grid">
          <label className="cad-modal-field">
            <span>Ordem (posição: de cima para baixo, esquerda para a direita)</span>
            <select className="cad-cloud-input" aria-label="Ordem das folhas" data-autofocus value={numbering.order} onChange={(event) => change({ order: event.target.value as "position" | "document" })}>
              <option value="position">Pela posição no desenho</option>
              <option value="document">Pela ordem de inserção</option>
            </select>
          </label>
          <label className="cad-modal-field">
            <span>Primeira folha</span>
            <input className="cad-cloud-input" type="number" min={0} max={9999} aria-label="Número da primeira folha" value={numbering.start} onChange={(event) => change({ start: Math.max(0, Math.min(9999, Math.floor(Number(event.target.value) || 0))) })} />
          </label>
          <label className="cad-modal-field">
            <span>Formato do campo Folha</span>
            <select className="cad-cloud-input" aria-label="Formato do número da folha" value={numbering.format} onChange={(event) => change({ format: event.target.value as "n/N" | "n" })}>
              <option value="n/N">n/N (1/3)</option>
              <option value="n">n (1)</option>
            </select>
          </label>
          <label className="cad-modal-field">
            <span>Prefixo do Desenho nº (vazio = não mexe)</span>
            <input className="cad-cloud-input" aria-label="Prefixo do desenho número" maxLength={20} placeholder="ARQ-" value={numbering.drawingPrefix} onChange={(event) => change({ drawingPrefix: event.target.value })} />
          </label>
        </div>

        {rows.length === 0 ? (
          <div className="cad-template-hint">Este desenho ainda não tem folhas. Use "Inserir folha" para acrescentar uma.</div>
        ) : (
          <table className="cad-template-table" aria-label="Folhas do desenho">
            <thead>
              <tr><th>Nº</th><th>Folha</th><th>Desenho nº</th><th>Título</th><th>Formato</th><th>Rev.</th><th /></tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} data-stale={row.stale}>
                  <td>{row.number}</td>
                  <td>{row.currentLabel === "" ? "—" : row.currentLabel}{row.currentLabel !== row.expectedLabel ? ` → ${row.expectedLabel}` : ""}</td>
                  <td>{row.currentDrawing === "" ? "—" : row.currentDrawing}{row.expectedDrawing !== null && row.currentDrawing !== row.expectedDrawing ? ` → ${row.expectedDrawing}` : ""}</td>
                  <td>{row.title === "" ? "—" : row.title}</td>
                  <td>{row.format} {row.orientation === "landscape" ? "H" : "V"}</td>
                  <td>{row.revision === "" ? "—" : row.revision}</td>
                  <td>
                    <button
                      type="button"
                      className="cad-cloud-btn"
                      aria-label={`Criar layout da folha ${row.number}`}
                      title="Cria um layout (prancha) com a mesma folha, campos e uma janela sobre este trecho do modelo"
                      onClick={() => {
                        if (cad.createLayoutFromSheet(row.id, row.title === "" ? `Folha ${row.number}` : row.title, numbering) !== null) {
                          onClose();
                        }
                      }}
                    >
                      Layout
                    </button>
                    <button
                      type="button"
                      className="cad-cloud-btn"
                      disabled={row.bounds === null}
                      aria-label={`Ir para a folha ${row.number}`}
                      onClick={() => {
                        if (row.bounds !== null) {
                          cad.zoomToWindow(row.bounds);
                          onClose();
                        }
                      }}
                    >
                      Ir para
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {rows.length > 0 && (
          <div role="status" className={`cad-cloud-msg ${stale > 0 ? "error" : "notice"}`}>
            {notice ?? (stale > 0 ? `${stale} folha(s) com número desatualizado (a seta mostra o valor novo). Numerar folhas corrige todas de uma vez.` : "Todas as folhas estão numeradas.")}
          </div>
        )}
      </div>
    </Modal>
  );
}
