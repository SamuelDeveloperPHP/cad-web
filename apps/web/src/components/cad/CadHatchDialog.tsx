import { hatchPatternFill, type HatchEntity } from "@cad-web/cad-core";
import { HATCH_PATTERNS, type HatchIslandStyle } from "@cad-web/cad-geometry";
import type { HatchSettings } from "@cad-web/cad-tools";
import { useMemo, useState } from "react";
import { Modal } from "./CadBlockPanel";

const PREVIEW_SIZE = 60;

// Região de exemplo (quadrado com um furo) em que a janela mostra como o padrão fica.
const PREVIEW_LOOPS: HatchEntity["loops"] = [
  { points: [{ x: 0, y: 0 }, { x: PREVIEW_SIZE, y: 0 }, { x: PREVIEW_SIZE, y: PREVIEW_SIZE }, { x: 0, y: PREVIEW_SIZE }] },
  { points: [{ x: 20, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 40 }, { x: 20, y: 40 }] }
];

const ISLAND_LABELS: ReadonlyArray<Readonly<{ value: HatchIslandStyle; label: string }>> = [
  { value: "normal", label: "Normal (alterna)" },
  { value: "outer", label: "Externa (só o contorno externo)" },
  { value: "ignore", label: "Ignorar (preenche tudo)" }
];

// Configuração da hachura: preenchimento sólido ou padrão da biblioteca, escala, ângulo e estilo das ilhas.
export function HatchSettingsDialog({ initial, onCancel, onConfirm }: {
  initial: HatchSettings;
  onCancel(): void;
  onConfirm(settings: HatchSettings): void;
}) {
  const [fill, setFill] = useState(initial.fill);
  const [pattern, setPattern] = useState(initial.pattern);
  const [scale, setScale] = useState(String(initial.scale));
  const [angle, setAngle] = useState(String(initial.angle));
  const [islands, setIslands] = useState<HatchIslandStyle>(initial.islands);
  const [error, setError] = useState<string | null>(null);

  const preview = useMemo(() => {
    const parsedScale = Number(scale);
    const parsedAngle = Number(angle);

    if (fill === "solid" || !(parsedScale > 0) || !Number.isFinite(parsedAngle)) {
      return null;
    }

    const entity: HatchEntity = {
      id: "preview",
      layerId: "layer_0",
      type: "hatch",
      loops: PREVIEW_LOOPS,
      fill: "pattern",
      pattern: { name: pattern, scale: parsedScale, angle: parsedAngle },
      islands
    };
    return hatchPatternFill(entity);
  }, [fill, pattern, scale, angle, islands]);

  const submit = () => {
    const parsedScale = Number(scale);
    const parsedAngle = Number(angle);

    if (fill === "pattern" && !(parsedScale > 0)) {
      setError("A escala precisa ser maior que zero.");
      return;
    }

    if (!Number.isFinite(parsedAngle)) {
      setError("Informe o ângulo em graus.");
      return;
    }

    onConfirm({ fill, pattern, scale: parsedScale > 0 ? parsedScale : 1, angle: parsedAngle, islands });
  };

  // O furo do exemplo só aparece como ilha no estilo "ignorar" quando também é preenchido.
  const holePath = "M20 20H40V40H20Z";
  const outerPath = `M0 0H${PREVIEW_SIZE}V${PREVIEW_SIZE}H0Z`;

  return (
    <Modal
      title="Hachura"
      onCancel={onCancel}
      onSubmit={submit}
      actions={(
        <>
          <button type="button" className="cad-cloud-btn" onClick={onCancel}>Cancelar</button>
          <button type="submit" className="cad-cloud-btn primary">OK</button>
        </>
      )}
    >
      {error !== null && <p className="cad-cloud-msg error" role="alert">{error}</p>}
      <label className="cad-cloud-field">
        Preenchimento
        <select className="cad-cloud-input" data-autofocus value={fill} onChange={(event) => setFill(event.target.value as "solid" | "pattern")}>
          <option value="pattern">Padrão</option>
          <option value="solid">Sólido</option>
        </select>
      </label>
      <label className="cad-cloud-field">
        Padrão
        <select className="cad-cloud-input" value={pattern} disabled={fill === "solid"} onChange={(event) => setPattern(event.target.value)}>
          {HATCH_PATTERNS.map((item) => <option key={item.name} value={item.name}>{item.label}</option>)}
        </select>
      </label>
      <div className="cad-modal-grid">
        <label className="cad-cloud-field">
          Escala
          <input className="cad-cloud-input" type="number" step="any" min="0" value={scale} disabled={fill === "solid"} onChange={(event) => setScale(event.target.value)} />
        </label>
        <label className="cad-cloud-field">
          Ângulo (°)
          <input className="cad-cloud-input" type="number" step="any" value={angle} disabled={fill === "solid"} onChange={(event) => setAngle(event.target.value)} />
        </label>
      </div>
      <label className="cad-cloud-field">
        Ilhas
        <select className="cad-cloud-input" value={islands} onChange={(event) => setIslands(event.target.value as HatchIslandStyle)}>
          {ISLAND_LABELS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
        </select>
      </label>
      <svg className="cad-hatch-preview" viewBox={`-2 -2 ${PREVIEW_SIZE + 4} ${PREVIEW_SIZE + 4}`} width="120" height="120" role="img" aria-label="Pré-visualização da hachura">
        {fill === "solid" && <path d={`${outerPath}${islands === "ignore" ? "" : holePath}`} fillRule="evenodd" fill="currentColor" fillOpacity="0.6" />}
        {preview !== null && (
          <path
            d={preview.segments.map((segment) => `M${segment.start.x} ${segment.start.y}L${segment.end.x} ${segment.end.y}`).join("")}
            stroke="currentColor"
            strokeWidth="0.3"
            fill="none"
          />
        )}
        <path d={`${outerPath}${holePath}`} stroke="currentColor" strokeWidth="0.6" fill="none" />
      </svg>
    </Modal>
  );
}
