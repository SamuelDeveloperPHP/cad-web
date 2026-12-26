import { InsertSheetCommand, PLOT_SCALES, SHEET_FORMATS, documentBoundingBox, plotScaleLabel, sheetBlockName, sheetSize, type SheetFields, type SheetFormat, type SheetOrientation } from "@cad-web/cad-core";
import { useState } from "react";
import type { CadStore } from "../../state/useCadStore";
import { Modal } from "./CadBlockPanel";
import { SheetFieldsEditor, todayLabel } from "./CadSheetFields";
import { ScaleSelect } from "./CadTemplateDialog";

// Escala em que o desenho parece estar: a razão entre o texto da cota ativa e os 2,5 mm / 3,5 mm do papel.
function guessScale(cad: CadStore): number {
  const style = cad.document.dimensionStyles.find((candidate) => candidate.id === cad.document.activeDimensionStyleId);

  if (style === undefined) {
    return 1;
  }

  const found = PLOT_SCALES.find((scale) => [2.5, 3.5].some((paper) => Math.abs(style.textHeight - paper * scale.value) < 1e-6));
  return found?.value ?? 1;
}

export function CadSheetDialog({ cad, onClose }: { cad: CadStore; onClose(inserted: boolean): void }) {
  const [format, setFormat] = useState<SheetFormat>("A1");
  const [orientation, setOrientation] = useState<SheetOrientation>("landscape");
  const [revisionRows, setRevisionRows] = useState(3);
  const [scale, setScale] = useState(() => guessScale(cad));
  const [beside, setBeside] = useState(cad.document.entities.length > 0);
  const [fields, setFields] = useState<SheetFields>(() => ({ DATA: todayLabel(), FOLHA: "1/1" }));
  const size = sheetSize({ format, orientation });

  const submit = () => {
    if (cad.isBlockedByBlockEdit()) {
      return;
    }

    const bounds = beside ? documentBoundingBox(cad.document) : null;
    const gap = 20 * scale;
    const position = bounds === null ? { x: 0, y: 0 } : { x: bounds.maxX + gap, y: bounds.maxY };

    cad.executeCommand(new InsertSheetCommand({
      id: `sheet_${crypto.randomUUID()}`,
      format,
      orientation,
      revisionRows,
      plotScale: scale,
      position,
      fields: { ESCALA: plotScaleLabel(scale), ...fields }
    }));
    onClose(true);
  };

  return (
    <Modal
      title="Inserir folha (moldura e legenda)"
      className="cad-template-modal"
      onCancel={() => onClose(false)}
      onSubmit={submit}
      actions={(
        <>
          <button type="button" className="cad-cloud-btn" onClick={() => onClose(false)}>Cancelar</button>
          <button type="submit" className="cad-cloud-btn primary">Inserir folha</button>
        </>
      )}
    >
      <div className="cad-template-detail">
        <div className="cad-modal-grid">
          <label className="cad-modal-field">
            <span>Formato</span>
            <select className="cad-cloud-input" aria-label="Formato da folha" data-autofocus value={format} onChange={(event) => setFormat(event.target.value as SheetFormat)}>
              {SHEET_FORMATS.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.id} ({candidate.long} × {candidate.short} mm)</option>)}
            </select>
          </label>
          <label className="cad-modal-field">
            <span>Orientação</span>
            <select className="cad-cloud-input" aria-label="Orientação da folha" value={orientation} onChange={(event) => setOrientation(event.target.value as SheetOrientation)}>
              <option value="landscape">Paisagem</option>
              <option value="portrait">Retrato</option>
            </select>
          </label>
          <label className="cad-modal-field">
            <span>Escala de plotagem</span>
            <ScaleSelect label="Escala de plotagem da folha" value={scale} onChange={setScale} />
          </label>
          <label className="cad-modal-field">
            <span>Linhas da tabela de revisões</span>
            <input className="cad-cloud-input" type="number" min={0} max={10} aria-label="Linhas de revisão" value={revisionRows} onChange={(event) => setRevisionRows(Math.max(0, Math.min(10, Math.floor(Number(event.target.value) || 0))))} />
          </label>
        </div>

        <div className="cad-template-hint">
          Folha {sheetBlockName({ format, orientation, revisionRows })}: {size.width} × {size.height} mm de papel; na escala {plotScaleLabel(scale)} ocupa {size.width * scale} × {size.height * scale} unidades do desenho.
          Margem esquerda de 25 mm e legenda no canto inferior direito (NBR 10068 / NBR 10582). Depois, duplo clique na folha edita a legenda.
        </div>

        <label className="cad-template-check">
          <input type="checkbox" checked={beside} onChange={(event) => setBeside(event.target.checked)} /> Colocar ao lado do que já está desenhado (senão, na origem)
        </label>

        <SheetFieldsEditor fields={fields} onChange={setFields} />
      </div>
    </Modal>
  );
}
