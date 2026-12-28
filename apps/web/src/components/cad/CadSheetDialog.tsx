import { InsertSheetCommand, PLOT_SCALES, SHEET_FORMATS, SHEET_FOLD_LIMITS, defaultSheetFold, documentBoundingBox, plotScaleLabel, sheetBlockName, sheetFoldMarks, sheetFormatSpec, sheetSize, type SheetFields, type SheetFold, type SheetFormat, type SheetOrientation, type SheetProjection } from "@cad-web/cad-core";
import { useState } from "react";
import type { CadStore } from "../../state/useCadStore";
import { Modal } from "./CadBlockPanel";
import { loadSheetNumbering } from "../../services/sheetNumberingStore";
import { SheetFieldsEditor, SheetProjectionSelect, todayLabel } from "./CadSheetFields";
import { loadTitleBlock, storeTitleBlock } from "../../services/titleBlockStore";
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
  const [fields, setFields] = useState<SheetFields>(() => ({ ...loadTitleBlock(), DATA: todayLabel() }));
  const [projection, setProjection] = useState<SheetProjection | "">("");
  const [numbered, setNumbered] = useState(true);
  const [folded, setFolded] = useState(false);
  const [fold, setFold] = useState<SheetFold>(() => defaultSheetFold("A1"));
  const size = sheetSize({ format, orientation });
  const foldable = sheetFormatSpec(format).foldable;
  const marks = folded && foldable ? sheetFoldMarks({ format, orientation, fold }) : null;
  const changeFormat = (next: SheetFormat) => {
    setFormat(next);
    setFold(defaultSheetFold(next));
  };
  const setMeasure = (key: keyof SheetFold, value: string) => {
    const number = Math.round(Number(value));
    const max = key === "corner" ? SHEET_FOLD_LIMITS.cornerMax : SHEET_FOLD_LIMITS.max;
    const min = key === "corner" ? 0 : SHEET_FOLD_LIMITS.min;
    setFold((current) => ({ ...current, [key]: Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : current[key] }));
  };

  const submit = () => {
    if (cad.isBlockedByBlockEdit()) {
      return;
    }

    const bounds = beside ? documentBoundingBox(cad.document) : null;
    const gap = 20 * scale;
    const position = bounds === null ? { x: 0, y: 0 } : { x: bounds.maxX + gap, y: bounds.maxY };

    storeTitleBlock(fields);

    cad.executeCommand(new InsertSheetCommand({
      id: `sheet_${crypto.randomUUID()}`,
      format,
      orientation,
      revisionRows,
      plotScale: scale,
      position,
      ...(folded && foldable ? { fold } : {}),
      ...(projection !== "" ? { projection } : {}),
      numbering: numbered ? loadSheetNumbering() : false,
      fields: { ESCALA: plotScaleLabel(scale), ...fields, ...(numbered ? {} : { FOLHA: fields.FOLHA ?? "1/1" }) }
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
            <select className="cad-cloud-input" aria-label="Formato da folha" data-autofocus value={format} onChange={(event) => changeFormat(event.target.value as SheetFormat)}>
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
          <SheetProjectionSelect value={projection} onChange={setProjection} />
        </div>

        <div className="cad-template-hint">
          Folha {sheetBlockName({ format, orientation, revisionRows, ...(folded && foldable ? { fold } : {}), ...(projection !== "" ? { projection } : {}) })}: {size.width} × {size.height} mm de papel; na escala {plotScaleLabel(scale)} ocupa {size.width * scale} × {size.height * scale} unidades do desenho.
          Margem esquerda de 25 mm e legenda no canto inferior direito (NBR 10068 / NBR 10582). Depois, duplo clique na folha edita a legenda.
        </div>

        <label className="cad-template-check">
          <input type="checkbox" checked={beside} onChange={(event) => setBeside(event.target.checked)} /> Colocar ao lado do que já está desenhado (senão, na origem)
        </label>

        <label className="cad-template-check">
          <input type="checkbox" aria-label="Numerar as folhas" checked={numbered} onChange={(event) => setNumbered(event.target.checked)} /> Numerar as folhas do desenho (campo Folha em n/N, pela posição no desenho)
        </label>

        <fieldset className="cad-template-options">
          <legend>Marcas de dobra</legend>
          <label>
            <input type="checkbox" aria-label="Marcas de dobra" disabled={!foldable} checked={folded && foldable} onChange={(event) => setFolded(event.target.checked)} />
            {" "}Marcar as dobras para dobrar a cópia até o A4 {foldable ? "" : "(o A4 já é o formato final)"}
          </label>
          {marks !== null && (
            <>
              <div className="cad-modal-grid">
                <label className="cad-modal-field">
                  <span>Dobras verticais (mm, da direita)</span>
                  <input className="cad-cloud-input" type="number" aria-label="Largura da dobra vertical" min={SHEET_FOLD_LIMITS.min} max={SHEET_FOLD_LIMITS.max} value={fold.vertical} onChange={(event) => setMeasure("vertical", event.target.value)} />
                </label>
                <label className="cad-modal-field">
                  <span>Dobras horizontais (mm, de baixo)</span>
                  <input className="cad-cloud-input" type="number" aria-label="Altura da dobra horizontal" min={SHEET_FOLD_LIMITS.min} max={SHEET_FOLD_LIMITS.max} value={fold.horizontal} onChange={(event) => setMeasure("horizontal", event.target.value)} />
                </label>
                <label className="cad-modal-field">
                  <span>Canto superior esquerdo (mm, 0 = sem)</span>
                  <input className="cad-cloud-input" type="number" aria-label="Canto dobrado para trás" min={0} max={SHEET_FOLD_LIMITS.cornerMax} value={fold.corner} onChange={(event) => setMeasure("corner", event.target.value)} />
                </label>
              </div>
              <span className="cad-template-hint">
                Dobras verticais a {marks.verticalFromRight.join(", ") || "—"} mm do lado direito e horizontais a {marks.horizontalFromBottom.join(", ") || "—"} mm da borda de baixo.
                Medidas pela regra geral do dobramento (185 × 297 mm; legenda à vista): confira com o padrão do escritório.
              </span>
            </>
          )}
        </fieldset>

        <SheetFieldsEditor fields={fields} onChange={setFields} hide={numbered ? ["FOLHA"] : []} />
      </div>
    </Modal>
  );
}
