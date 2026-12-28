import type { DxfUnitlessUnit } from "@cad-web/cad-io";
import { useEffect, useState } from "react";

const UNIT_STORAGE_KEY = "cad-web.importUnit";

const UNITS: ReadonlyArray<Readonly<{ unit: DxfUnitlessUnit; label: string; symbol: string }>> = [
  { unit: "mm", label: "Milímetros", symbol: "mm" },
  { unit: "cm", label: "Centímetros", symbol: "cm" },
  { unit: "dm", label: "Decímetros", symbol: "dm" },
  { unit: "m", label: "Metros", symbol: "m" },
  { unit: "in", label: "Polegadas", symbol: "pol" },
  { unit: "ft", label: "Pés", symbol: "pés" }
];

type CadImportUnitDialogProps = Readonly<{
  fileName: string;
  // Tamanho do desenho nas unidades do próprio arquivo.
  width: number;
  height: number;
  onCancel(): void;
  onConfirm(unit: DxfUnitlessUnit): void;
}>;

function rememberedUnit(): DxfUnitlessUnit {
  const stored = window.localStorage.getItem(UNIT_STORAGE_KEY);
  return UNITS.find((option) => option.unit === stored)?.unit ?? "mm";
}

const format = (value: number): string => value.toLocaleString("pt-BR", { maximumFractionDigits: 2 });

// Arquivos sem unidade declarada (todo DWG ou DXF R12): pergunta em que unidade o desenho foi feito.
export function CadImportUnitDialog(props: CadImportUnitDialogProps) {
  const [unit, setUnit] = useState<DxfUnitlessUnit>(rememberedUnit);
  const symbol = UNITS.find((option) => option.unit === unit)!.symbol;

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        props.onCancel();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [props.onCancel]);

  return (
    <div className="cad-dialog-backdrop" role="presentation">
      <form
        className="cad-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cad-import-unit-title"
        onSubmit={(event) => {
          event.preventDefault();
          window.localStorage.setItem(UNIT_STORAGE_KEY, unit);
          props.onConfirm(unit);
        }}
      >
        <h2 id="cad-import-unit-title">Unidade do desenho</h2>
        <p>
          O arquivo {props.fileName} não informa a unidade. O desenho mede {format(props.width)} × {format(props.height)} unidades.
        </p>

        <label>
          <span>Cada unidade do arquivo é</span>
          <select autoFocus value={unit} onChange={(event) => setUnit(event.target.value as DxfUnitlessUnit)}>
            {UNITS.map((option) => <option key={option.unit} value={option.unit}>{option.label}</option>)}
          </select>
        </label>
        <p data-testid="import-unit-size">
          O desenho ficará com {format(props.width)} × {format(props.height)} {symbol}.
        </p>

        <div className="cad-dialog-actions">
          <button type="button" onClick={props.onCancel}>Cancelar</button>
          <button type="submit" className="primary">Importar</button>
        </div>
      </form>
    </div>
  );
}
