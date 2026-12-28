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

// Milímetros por unidade e o nome, em português, da unidade que o arquivo declara.
const UNIT_MM: Readonly<Record<DxfUnitlessUnit, number>> = { mm: 1, cm: 10, dm: 100, m: 1000, in: 25.4, ft: 304.8 };
const DECLARED_NAMES: Readonly<Record<string, string>> = {
  inches: "polegadas", feet: "pés", millimeters: "milímetros", centimeters: "centímetros", meters: "metros",
  decimeters: "decímetros", kilometers: "quilômetros", miles: "milhas", yards: "jardas"
};

export type ImportUnitSource = Readonly<{
  file: File;
  // Tamanho do desenho nas unidades do próprio arquivo.
  width: number;
  height: number;
  // Unidade declarada no arquivo (nome em inglês, do importador); null sem declaração.
  declaredUnit: string | null;
}>;

type CadImportUnitDialogProps = Readonly<{
  source: ImportUnitSource;
  onCancel(): void;
  onConfirm(unit: DxfUnitlessUnit): void;
}>;

function rememberedUnit(): DxfUnitlessUnit {
  const stored = window.localStorage.getItem(UNIT_STORAGE_KEY);
  return UNITS.find((option) => option.unit === stored)?.unit ?? "mm";
}

const format = (value: number): string => value.toLocaleString("pt-BR", { maximumFractionDigits: 2 });

// Pergunta em que unidade o desenho foi feito: nos arquivos sem unidade (DXF R12) e para corrigir a declarada.
export function CadImportUnitDialog(props: CadImportUnitDialogProps) {
  const { file, width, height, declaredUnit } = props.source;
  // Quem vem corrigir quase sempre quer milímetros; se o arquivo já diz milímetros, o engano comum é o metro.
  const [unit, setUnit] = useState<DxfUnitlessUnit>(() => (declaredUnit === null ? rememberedUnit() : declaredUnit === "millimeters" ? "m" : "mm"));
  const inMeters = (value: number) => format((value * UNIT_MM[unit]) / 1000);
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
          {declaredUnit === null
            ? `O arquivo ${file.name} não informa a unidade.`
            : `O arquivo ${file.name} informa ${DECLARED_NAMES[declaredUnit] ?? declaredUnit}. Se o desenho foi feito em outra unidade, escolha a certa.`}{" "}
          O desenho mede {format(width)} × {format(height)} unidades.
        </p>

        <label>
          <span>Cada unidade do arquivo é</span>
          <select autoFocus value={unit} onChange={(event) => setUnit(event.target.value as DxfUnitlessUnit)}>
            {UNITS.map((option) => <option key={option.unit} value={option.unit}>{option.label}</option>)}
          </select>
        </label>
        <p data-testid="import-unit-size">
          O desenho ficará com {format(width)} × {format(height)} {symbol} ({inMeters(width)} × {inMeters(height)} m).
        </p>

        <div className="cad-dialog-actions">
          <button type="button" onClick={props.onCancel}>Cancelar</button>
          <button type="submit" className="primary">Importar</button>
        </div>
      </form>
    </div>
  );
}
