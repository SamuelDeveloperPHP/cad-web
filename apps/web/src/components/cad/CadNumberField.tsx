import { useEffect, useState } from "react";

/** Número para o campo de texto (vírgula decimal); vazio quando indefinido. */
export const toText = (value: number | undefined): string => (value === undefined ? "" : String(Number(value.toFixed(4))).replace(".", ","));

export const parseText = (text: string): number | null => {
  const trimmed = text.trim().replace(",", ".");

  if (trimmed === "") return null;

  const value = Number(trimmed);

  return Number.isFinite(value) ? value : null;
};


/** Campo numérico que aceita vírgula e só avisa quando o texto vira um número. */
export function NumberField({ label, value, onChange, optional }: { label: string; value: number | undefined; onChange(value: number | undefined): void; optional?: boolean }) {
  const [text, setText] = useState(() => toText(value));

  // Valor mudado por fora (sugerir, trocar de alinhamento) substitui o texto digitado.
  useEffect(() => {
    setText((current) => (parseText(current) === (value ?? null) ? current : toText(value)));
  }, [value]);

  return (
    <label className="cad-modal-field">
      <span>{label}</span>
      <input
        className="cad-cloud-input"
        aria-label={label}
        inputMode="decimal"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          const parsed = parseText(event.target.value);
          if (parsed !== null) onChange(parsed);
          else if (optional === true && event.target.value.trim() === "") onChange(undefined);
        }}
      />
    </label>
  );
}

