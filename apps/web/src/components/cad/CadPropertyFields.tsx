import React, { useEffect, useState } from "react";

// Campos comuns do painel de propriedades (linha rotulada, entrada, área de texto e seletor).

export const selectStyle = (disabled: boolean): React.CSSProperties => ({
  width: '100%',
  background: disabled ? 'transparent' : 'var(--cad-bg-dark)',
  color: 'var(--cad-text)',
  border: disabled ? 'none' : '1px solid var(--cad-border)',
  fontSize: '11px',
  padding: '2px'
});

// Área de texto de várias linhas que confirma no blur ou com Ctrl+Enter (Enter sozinho quebra a linha).
export function PropertyTextArea({ value, readOnly, allowEmpty, onChange }: { value: string, readOnly?: boolean, allowEmpty?: boolean, onChange: (val: string) => void }) {
  const [localValue, setLocalValue] = useState(value);

  useEffect(() => {
    setLocalValue(value);
  }, [value]);

  const commit = () => {
    // O texto não pode ficar vazio (o formato exige conteúdo); nesse caso o valor anterior volta.
    // Valores de atributo (allowEmpty) podem ficar vazios.
    if (localValue.trim() === "" && allowEmpty !== true) {
      setLocalValue(value);
      return;
    }
    if (localValue !== value) {
      onChange(localValue);
    }
  };

  return (
    <textarea
      value={localValue}
      readOnly={readOnly}
      rows={Math.min(6, Math.max(2, localValue.split("\n").length))}
      onChange={e => setLocalValue(e.target.value)}
      onBlur={commit}
      onKeyDown={e => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          commit();
        }
        if (e.key === 'Escape') {
          setLocalValue(value);
        }
      }}
      style={{
        width: '100%',
        padding: '4px',
        background: readOnly ? 'transparent' : 'var(--cad-bg-dark)',
        border: readOnly ? 'none' : '1px solid var(--cad-border)',
        color: 'var(--cad-text)',
        fontSize: '11px',
        outline: 'none',
        borderRadius: '2px',
        resize: 'vertical',
        fontFamily: 'inherit'
      }}
    />
  );
}

export function PropertyRow({ label, children }: { label: string, children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 8px', borderBottom: '1px solid var(--cad-border)' }}>
      <span style={{ fontSize: '11px', color: 'var(--cad-text-muted)' }}>{label}</span>
      <div style={{ width: '60%' }}>{children}</div>
    </div>
  );
}

export function PropertyInput({ value, readOnly, onChange, type = "text" }: { value: string | number, readOnly?: boolean, onChange?: (val: string) => void, type?: string }) {
  const [localValue, setLocalValue] = useState(String(value));

  useEffect(() => {
    setLocalValue(String(value));
  }, [value]);

  const handleBlur = () => {
    if (localValue !== String(value) && onChange) {
      onChange(localValue);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      handleBlur();
    }
    if (e.key === 'Escape') {
      setLocalValue(String(value));
    }
  };

  return (
    <input
      type={type}
      value={localValue}
      onChange={e => setLocalValue(e.target.value)}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
      readOnly={readOnly}
      style={{
        width: '100%',
        padding: '4px',
        background: readOnly ? 'transparent' : 'var(--cad-bg-dark)',
        border: readOnly ? 'none' : '1px solid var(--cad-border)',
        color: readOnly ? 'var(--cad-text-muted)' : 'var(--cad-text)',
        fontSize: '11px',
        outline: 'none',
        borderRadius: '2px',
        textAlign: type === "number" ? "right" : "left"
      }}
    />
  );
}
