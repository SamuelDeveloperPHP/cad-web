import { SHEET_FIELDS, type SheetFields } from "@cad-web/cad-core";

/** Campos da legenda da folha (empresa, projeto, título, data...); só mostra os que a legenda tem. */
export function SheetFieldsEditor({ fields, onChange, only, hide }: {
  fields: SheetFields;
  onChange(next: SheetFields): void;
  // Se informado, mostra só estes campos (ex.: ao salvar um template, só os fixos do escritório).
  only?: ReadonlyArray<string>;
  // Campos que o sistema preenche (ex.: Folha, quando a numeração é automática) e não se digitam.
  hide?: ReadonlyArray<string>;
}) {
  const shown = SHEET_FIELDS.filter((field) => (only === undefined || only.includes(field.tag)) && !(hide ?? []).includes(field.tag));

  return (
    <div className="cad-sheet-fields" role="group" aria-label="Campos da legenda">
      {shown.map((field) => (
        <label key={field.tag} className="cad-modal-field">
          <span>{field.label}</span>
          <input
            className="cad-cloud-input"
            aria-label={`Campo ${field.label}`}
            value={fields[field.tag] ?? ""}
            onChange={(event) => onChange({ ...fields, [field.tag]: event.target.value })}
          />
        </label>
      ))}
    </div>
  );
}

// Data de hoje no formato dos desenhos brasileiros (dd/mm/aaaa).
export function todayLabel(): string {
  return new Date().toLocaleDateString("pt-BR");
}
