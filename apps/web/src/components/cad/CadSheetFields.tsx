import { SHEET_FIELDS, type SheetFields, type SheetProjection } from "@cad-web/cad-core";

/** Campos da legenda da folha (empresa, projeto, título, data...); só mostra os que a legenda tem. */
export function SheetFieldsEditor({ fields, onChange, only, hide, placeholder, label = "Campos da legenda" }: {
  fields: SheetFields;
  onChange(next: SheetFields): void;
  // Se informado, mostra só estes campos (ex.: ao salvar um template, só os fixos do escritório).
  only?: ReadonlyArray<string>;
  // Campos que o sistema preenche (ex.: Folha, quando a numeração é automática) e não se digitam.
  hide?: ReadonlyArray<string>;
  placeholder?(tag: string): string | undefined;
  label?: string;
}) {
  const shown = SHEET_FIELDS.filter((field) => (only === undefined || only.includes(field.tag)) && !(hide ?? []).includes(field.tag));

  return (
    <div className="cad-sheet-fields" role="group" aria-label={label}>
      {shown.map((field) => (
        <label key={field.tag} className="cad-modal-field">
          <span>{field.label}</span>
          <input
            className="cad-cloud-input"
            aria-label={`Campo ${field.label}`}
            placeholder={placeholder?.(field.tag) ?? (field.tag === "UNIDADE" ? "a do desenho" : undefined)}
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

/** Escolha do símbolo de projeção da legenda. */
export function SheetProjectionSelect({ value, onChange }: { value: SheetProjection | ""; onChange(next: SheetProjection | ""): void }) {
  return (
    <label className="cad-modal-field">
      <span>Símbolo de projeção (NBR 10067)</span>
      <select className="cad-cloud-input" aria-label="Símbolo de projeção" value={value} onChange={(event) => onChange(event.target.value as SheetProjection | "")}>
        <option value="">Sem símbolo</option>
        <option value="first">1º diedro</option>
        <option value="third">3º diedro</option>
      </select>
    </label>
  );
}
