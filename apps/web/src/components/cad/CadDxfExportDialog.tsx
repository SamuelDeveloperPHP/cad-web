import { useEffect, useRef, useState } from "react";
import type { DxfExportChoices } from "../../services/dxfExportService";

type CadDxfExportDialogProps = Readonly<{
  initialChoices: DxfExportChoices;
  // Unidade de trabalho do desenho: é o que "Automática" vai gravar.
  workingUnit: string;
  // O desenho tem georreferência: oferece gravar as coordenadas UTM reais.
  georeferenced?: boolean;
  // O desenho tem referências externas: oferece incorporá-las ao arquivo ou mantê-las como XREF.
  hasXrefs?: boolean;
  busy: boolean;
  onCancel(): void;
  onExport(choices: DxfExportChoices): void;
}>;

// Opções da exportação DXF (versão do arquivo, unidade de saída e modo das cotas).
export function CadDxfExportDialog(props: CadDxfExportDialogProps) {
  const [choices, setChoices] = useState<DxfExportChoices>(props.initialChoices);
  const exportButton = useRef<HTMLButtonElement | null>(null);

  // O foco vai para o botão Exportar só ao abrir; trocar uma opção não pode roubá-lo do campo.
  useEffect(() => {
    exportButton.current?.focus();
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !props.busy) {
        props.onCancel();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [props.busy, props.onCancel]);

  return (
    <div className="cad-dialog-backdrop" role="presentation">
      <form
        className="cad-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cad-dxf-export-title"
        onSubmit={(event) => {
          event.preventDefault();
          props.onExport(choices);
        }}
      >
        <h2 id="cad-dxf-export-title">Exportar DXF</h2>

        <label>
          <span>Versão do arquivo</span>
          <select value={choices.version} onChange={(event) => setChoices({ ...choices, version: event.target.value as DxfExportChoices["version"] })}>
            <option value="R2018">AutoCAD 2018+ (R2018, UTF-8)</option>
            <option value="R2000">AutoCAD 2000 (R2000, máxima compatibilidade)</option>
            <option value="R12">AutoCAD R12 (clássico; elipse e spline viram polyline)</option>
          </select>
        </label>

        <label>
          <span>Unidade do arquivo</span>
          <select disabled={choices.version === "R12"} value={choices.unit} onChange={(event) => setChoices({ ...choices, unit: event.target.value as DxfExportChoices["unit"] })}>
            <option value="auto">Automática (unidade de trabalho: {props.workingUnit})</option>
            <option value="mm">Milímetros</option>
            <option value="cm">Centímetros</option>
            <option value="m">Metros</option>
            <option value="km">Quilômetros</option>
            <option value="um">Micrômetros</option>
            <option value="in">Polegadas</option>
          </select>
        </label>

        <label>
          <span>Cotas</span>
          <select disabled={choices.version === "R12"} value={choices.dimensions} onChange={(event) => setChoices({ ...choices, dimensions: event.target.value as DxfExportChoices["dimensions"] })}>
            <option value="native">Cotas nativas (editáveis no AutoCAD)</option>
            <option value="exploded">Explodidas (linhas, setas e texto soltos)</option>
          </select>
        </label>

        {props.hasXrefs === true && (
          <label>
            <span>Referências externas</span>
            <select
              disabled={choices.version === "R12"}
              value={choices.version === "R12" ? "bind" : choices.xrefs ?? "bind"}
              onChange={(event) => setChoices({ ...choices, xrefs: event.target.value as "bind" | "keep" })}
              data-testid="dxf-xrefs"
            >
              <option value="bind">Incorporar ao arquivo (nomes NOME$0$camada; abre sem os outros arquivos)</option>
              <option value="keep">Manter como XREF (o arquivo de origem precisa ficar ao lado)</option>
            </select>
          </label>
        )}

        {props.georeferenced === true && (
          <label className="cad-dialog-check">
            <input type="checkbox" aria-label="Coordenadas UTM" checked={choices.utm === true} onChange={(event) => setChoices({ ...choices, utm: event.target.checked })} />
            <span>Gravar em coordenadas UTM reais (E, N); a origem do desenho sai de (0,0). Use unidade metros para ler direto no topográfico.</span>
          </label>
        )}

        <p className="cad-dialog-hint">
          Y para cima, camadas, blocos com atributos, estilos de texto e de cota são gravados. A espessura de linha da tela não é gravada.
          {choices.version === "R12" ? " O R12 grava em milímetros e sempre com cotas nativas e não tem objeto de imagem." : " Com imagens no desenho, o resultado é um ZIP com o DXF e as imagens: extraia tudo antes de abrir."}
        </p>

        <div className="cad-dialog-actions">
          <button type="button" onClick={props.onCancel} disabled={props.busy}>Cancelar</button>
          <button ref={exportButton} type="submit" className="primary" disabled={props.busy}>{props.busy ? "Exportando…" : "Exportar"}</button>
        </div>
      </form>
    </div>
  );
}
