import { breaklineCandidateLayers, defaultBreaklineLayerIds, terrainLayers, type CadDocument } from "@cad-web/cad-core";
import { useMemo } from "react";

/**
 * Escolha das camadas do levantamento que formam um terreno. Uma camada por levantamento: sem nenhuma marcada
 * valem os pontos de todas as camadas (como nos desenhos antigos). A janela só reúne a escolha; quem lê os
 * pontos e as linhas de quebra é o kernel (`collectTerrainSource`, em cad-core).
 */

type PickerProps = Readonly<{
  document: CadDocument;
  // Ids escolhidos; ausente = todas as camadas.
  value: ReadonlyArray<string> | undefined;
  onChange(next: string[] | undefined): void;
  legend?: string;
  // Texto de ajuda; por padrão o aviso de "todas as camadas".
  hint?: string;
}>;

const sameSet = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean => a.length === b.length && a.every((id) => b.includes(id));

/** Camadas de onde saem os pontos com cota (e as curvas de nível com elevação) do terreno. */
export function TerrainLayerPicker({ document, value, onChange, legend = "Camadas do levantamento", hint }: PickerProps) {
  const layers = useMemo(() => terrainLayers(document), [document]);
  const chosen = value ?? [];
  const gone = chosen.filter((id) => !document.layers.some((layer) => layer.id === id));

  const toggle = (id: string, checked: boolean): void => {
    const next = checked ? [...chosen, id] : chosen.filter((candidate) => candidate !== id);

    onChange(next.length === 0 ? undefined : next);
  };

  return (
    <fieldset className="cad-template-options cad-terrain-layers" aria-label={legend}>
      <legend>{legend}</legend>
      {layers.length === 0 && <span className="cad-template-hint">O desenho ainda não tem pontos com cota. Importe um levantamento (aba Topografia → Importar).</span>}
      {layers.map((layer) => (
        <label key={layer.id} className="cad-template-check">
          <input type="checkbox" aria-label={`Camada ${layer.name}`} checked={chosen.includes(layer.id)} onChange={(event) => toggle(layer.id, event.target.checked)} />
          {layer.name} — {layer.points} ponto(s){layer.lines > 0 ? `, ${layer.lines} curva(s)` : ""}{layer.visible ? "" : " (oculta)"}
        </label>
      ))}
      {gone.map((id) => (
        <label key={id} className="cad-template-check">
          <input type="checkbox" aria-label={`Camada removida ${id}`} checked onChange={(event) => toggle(id, event.target.checked)} />
          Camada removida do desenho ({id}) — desmarque para refazer a escolha
        </label>
      ))}
      <span className="cad-template-hint">
        {chosen.length > 0
          ? `${chosen.length} camada(s) escolhida(s).`
          : hint ?? (layers.length > 1 ? `Nenhuma marcada: valem os pontos das ${layers.length} camadas juntos. Marque a do levantamento.` : "Nenhuma marcada: valem os pontos de todas as camadas.")}
        {chosen.length > 0 && (
          <>
            {" "}
            <button type="button" className="cad-link-btn" onClick={() => onChange(undefined)}>Usar todas</button>
          </>
        )}
      </span>
    </fieldset>
  );
}

/** Camadas cujas linhas valem como linhas de quebra do terreno (por padrão, só a LINHAS_QUEBRA). */
export function BreaklineLayerPicker({ document, value, onChange, legend = "Camadas das linhas de quebra" }: Omit<PickerProps, "hint">) {
  const candidates = useMemo(() => breaklineCandidateLayers(document), [document]);
  const defaults = useMemo(() => defaultBreaklineLayerIds(document), [document]);
  const chosen = value ?? defaults;

  const toggle = (id: string, checked: boolean): void => {
    const next = checked ? [...chosen, id] : chosen.filter((candidate) => candidate !== id);

    // A escolha igual à padrão não é gravada.
    onChange(sameSet(next, defaults) ? undefined : next);
  };

  return (
    <fieldset className="cad-template-options cad-terrain-layers" aria-label={legend}>
      <legend>{legend}</legend>
      {candidates.length === 0 && <span className="cad-template-hint">Sem linhas de quebra. Marque linhas selecionadas como quebra (aba Topografia → Quebra) ou desenhe-as em outra camada.</span>}
      {candidates.map((layer) => (
        <label key={layer.id} className="cad-template-check">
          <input type="checkbox" aria-label={`Quebra ${layer.name}`} checked={chosen.includes(layer.id)} onChange={(event) => toggle(layer.id, event.target.checked)} />
          {layer.name} — {layer.count} linha(s){layer.isDefault ? " (camada de quebra padrão)" : ""}
        </label>
      ))}
    </fieldset>
  );
}
