import { SHEET_FORMATS, plotScaleLabel, sheetSize, type SheetFields, type SheetFormat, type SheetOrientation, type SheetProjection } from "@cad-web/cad-core";
import { useState } from "react";
import type { CadStore } from "../../state/useCadStore";
import { loadSheetNumbering } from "../../services/sheetNumberingStore";
import { Modal } from "./CadBlockPanel";
import { SheetFieldsEditor, SheetProjectionSelect, todayLabel } from "./CadSheetFields";
import { loadTitleBlock, storeTitleBlock } from "../../services/titleBlockStore";

/** Janela de layout novo: papel (A0–A4 ou personalizado), moldura e selo ABNT, janela principal sobre o modelo. */
export function CadLayoutDialog({ cad, onClose }: { cad: CadStore; onClose(): void }) {
  const [name, setName] = useState(() => `Layout ${(cad.modelDocument.layouts?.length ?? 0) + 1}`);
  const [format, setFormat] = useState<SheetFormat | "custom">("A3");
  const [orientation, setOrientation] = useState<SheetOrientation>("landscape");
  const [width, setWidth] = useState(420);
  const [height, setHeight] = useState(297);
  const [withSheet, setWithSheet] = useState(true);
  const [withViewport, setWithViewport] = useState(true);
  const [revisionRows, setRevisionRows] = useState(3);
  const [numbered, setNumbered] = useState(true);
  const [fields, setFields] = useState<SheetFields>(() => ({ ...loadTitleBlock(), DATA: todayLabel() }));
  const [projection, setProjection] = useState<SheetProjection | "">("");
  const isStandard = format !== "custom";
  const size = isStandard ? sheetSize({ format, orientation }) : { width, height };

  const submit = () => {
    if (isStandard && withSheet) {
      storeTitleBlock(fields);
    }

    const id = cad.createLayout({
      name: name.trim() || "Layout",
      format,
      orientation,
      ...(isStandard ? {} : { custom: { widthMm: width, heightMm: height } }),
      sheet: isStandard && withSheet ? { fields, revisionRows, ...(projection !== "" ? { projection } : {}) } : false,
      viewport: withViewport,
      numbering: isStandard && withSheet && numbered ? loadSheetNumbering() : false
    });

    if (id !== null) {
      onClose();
    }
  };

  return (
    <Modal
      title="Novo layout (espaço de papel)"
      className="cad-template-modal"
      onCancel={onClose}
      onSubmit={submit}
      actions={(
        <>
          <button type="button" className="cad-cloud-btn" onClick={onClose}>Cancelar</button>
          <button type="submit" className="cad-cloud-btn primary">Criar layout</button>
        </>
      )}
    >
      <div className="cad-template-detail">
        <div className="cad-modal-grid">
          <label className="cad-modal-field">
            <span>Nome</span>
            <input className="cad-cloud-input" aria-label="Nome do layout" data-autofocus value={name} maxLength={60} onChange={(event) => setName(event.target.value)} />
          </label>
          <label className="cad-modal-field">
            <span>Papel</span>
            <select className="cad-cloud-input" aria-label="Papel do layout" value={format} onChange={(event) => setFormat(event.target.value as SheetFormat | "custom")}>
              {SHEET_FORMATS.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.id} ({candidate.long} × {candidate.short} mm)</option>)}
              <option value="custom">Personalizado…</option>
            </select>
          </label>
          {isStandard ? (
            <label className="cad-modal-field">
              <span>Orientação</span>
              <select className="cad-cloud-input" aria-label="Orientação do layout" value={orientation} onChange={(event) => setOrientation(event.target.value as SheetOrientation)}>
                <option value="landscape">Paisagem</option>
                <option value="portrait">Retrato</option>
              </select>
            </label>
          ) : (
            <>
              <label className="cad-modal-field">
                <span>Largura (mm)</span>
                <input className="cad-cloud-input" type="number" min={50} max={5000} aria-label="Largura do papel" value={width} onChange={(event) => setWidth(Math.max(50, Math.min(5000, Number(event.target.value) || 50)))} />
              </label>
              <label className="cad-modal-field">
                <span>Altura (mm)</span>
                <input className="cad-cloud-input" type="number" min={50} max={5000} aria-label="Altura do papel" value={height} onChange={(event) => setHeight(Math.max(50, Math.min(5000, Number(event.target.value) || 50)))} />
              </label>
            </>
          )}
        </div>

        <div className="cad-template-hint">
          Papel de {size.width} × {size.height} mm. O layout é a prancha: as janelas mostram o modelo numa escala fixa (ex.: {plotScaleLabel(100)}) e tudo
          o que se desenha no layout fica em mm de papel, com camadas, blocos e estilos do desenho.
        </div>

        <label className="cad-template-check">
          <input type="checkbox" aria-label="Janela principal" checked={withViewport} onChange={(event) => setWithViewport(event.target.checked)} /> Criar uma janela sobre o modelo inteiro, na maior escala padrão em que ele cabe
        </label>

        <fieldset className="cad-template-options" disabled={!isStandard}>
          <legend>Moldura e selo</legend>
          <label>
            <input type="checkbox" aria-label="Moldura e legenda" checked={isStandard && withSheet} onChange={(event) => setWithSheet(event.target.checked)} />
            {" "}Moldura, margens e legenda ABNT (NBR 10068 / NBR 10582) {isStandard ? "" : "(só nos formatos A0–A4)"}
          </label>
          {isStandard && withSheet && (
            <>
              <div className="cad-modal-grid">
                <label className="cad-modal-field">
                  <span>Linhas da tabela de revisões</span>
                  <input className="cad-cloud-input" type="number" min={0} max={10} aria-label="Linhas de revisão do layout" value={revisionRows} onChange={(event) => setRevisionRows(Math.max(0, Math.min(10, Math.floor(Number(event.target.value) || 0))))} />
                </label>
                <SheetProjectionSelect value={projection} onChange={setProjection} />
              </div>
              <label className="cad-template-check">
                <input type="checkbox" aria-label="Numerar as folhas dos layouts" checked={numbered} onChange={(event) => setNumbered(event.target.checked)} /> Numerar as folhas dos layouts (n/N, pela ordem das abas)
              </label>
              <SheetFieldsEditor fields={fields} onChange={setFields} hide={numbered ? ["FOLHA"] : []} />
            </>
          )}
        </fieldset>
      </div>
    </Modal>
  );
}
