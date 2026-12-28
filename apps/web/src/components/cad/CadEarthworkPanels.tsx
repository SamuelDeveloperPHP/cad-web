import { DEFAULT_HAUL, type EarthworkResult, type EarthworkSettings, type HaulSettings, type MaterialCategory } from "@cad-web/cad-geometry";
import { formatStation, type CadAlignment } from "@cad-web/cad-core";
import { useState } from "react";
import { formatStationPairs, nextMaterialId, nextMaterialName, parseStationPairs } from "../../services/earthworkForm";
import { NumberField } from "./CadNumberField";

/**
 * Painéis do quadro de volumes: camadas de material, transporte (diagrama de massas) e os resultados de cada um.
 * Só reúnem as escolhas e mostram o que o kernel calculou; nada de cálculo geométrico aqui.
 */

const meters = (value: number | null, decimals = 2): string => (value === null ? "—" : value.toFixed(decimals).replace(".", ","));

// `remove` tira campos opcionais do objeto (o JSON não guarda indefinidos).
type Patch = (changes: Partial<EarthworkSettings>, remove?: ReadonlyArray<keyof EarthworkSettings>) => void;

/** Campo de texto com pares "estaca: valor"; só avisa quando o texto inteiro é válido. */
function PairsField({ label, pairs, onChange, hint }: {
  label: string;
  pairs: ReadonlyArray<Readonly<{ station: number; value: number }>>;
  onChange(pairs: ReadonlyArray<Readonly<{ station: number; value: number }>>): void;
  hint: string;
}) {
  const [text, setText] = useState<string | null>(null);
  const parsed = text === null ? null : parseStationPairs(text);

  return (
    <label className="cad-modal-field">
      <span>{label}</span>
      <input
        className="cad-cloud-input"
        aria-label={label}
        aria-invalid={parsed?.error !== null && parsed !== null}
        placeholder={hint}
        value={text ?? formatStationPairs(pairs)}
        onChange={(event) => {
          setText(event.target.value);
          const next = parseStationPairs(event.target.value);
          if (next.error === null) onChange(next.pairs);
        }}
        onBlur={() => {
          if (parsed === null || parsed.error === null) setText(null);
        }}
      />
      {parsed?.error != null && <small className="cad-cloud-error" role="alert">{parsed.error}</small>}
    </label>
  );
}

/** Camadas de material, da superfície para baixo: a primeira começa no terreno e as seguintes têm um limite. */
export function MaterialsPanel({ settings, setEarthwork }: { settings: EarthworkSettings; setEarthwork: Patch }) {
  const materials = settings.materials ?? [];
  const update = (index: number, changes: Partial<MaterialCategory>): void => {
    const next = materials.map((material, i) => (i === index ? { ...material, ...changes } : material));

    setEarthwork({ materials: next });
  };
  const withoutOptional = (index: number, key: "homogenization" | "swell" | "boundary"): void => {
    const next = materials.map((material, i) => {
      if (i !== index) return material;
      const { [key]: _removed, ...rest } = material;

      return rest as MaterialCategory;
    });

    setEarthwork({ materials: next });
  };
  const move = (index: number, delta: -1 | 1): void => {
    const target = index + delta;

    if (target < 0 || target >= materials.length) return;

    const next = [...materials];
    [next[index], next[target]] = [next[target]!, next[index]!];
    // A primeira camada começa no terreno e não tem limite; a que desce ganha um limite padrão.
    setEarthwork({
      materials: next.map((material, i) => {
        if (i === 0) {
          const { boundary: _boundary, ...rest } = material;

          return rest as MaterialCategory;
        }

        return material.boundary === undefined ? { ...material, boundary: { kind: "depth" as const, points: [{ station: 0, value: 1 }] } } : material;
      })
    });
  };
  const remove = (index: number): void => {
    const next = materials.filter((_, i) => i !== index).map((material, i) => {
      if (i !== 0) return material;
      const { boundary: _boundary, ...rest } = material;

      return rest as MaterialCategory;
    });

    if (next.length === 0) setEarthwork({}, ["materials"]);
    else setEarthwork({ materials: next });
  };
  const add = (): void => {
    const id = nextMaterialId(materials);
    const name = nextMaterialName(materials);
    const first = materials.length === 0;

    setEarthwork({
      materials: [
        ...materials,
        first ? { id, name, reusable: true } : { id, name, reusable: false, boundary: { kind: "depth" as const, points: [{ station: 0, value: 1 }] } }
      ]
    });
  };

  return (
    <fieldset className="cad-template-options">
      <legend>Camadas de material</legend>
      <p className="cad-template-hint">
        Sem camadas, todo o corte é um material só. Com camadas, o corte é dividido da superfície para baixo: a primeira começa no terreno e cada uma seguinte começa no limite informado
        (profundidade abaixo do terreno ou cota). O que não é aproveitável não entra no aterro e vai para o bota-fora.
      </p>
      {materials.map((material, index) => (
        <div key={material.id} className="cad-material-row" data-testid={`material-${index}`}>
          <div className="cad-modal-grid">
            <label className="cad-modal-field">
              <span>Nome da camada {index + 1}</span>
              <input className="cad-cloud-input" aria-label={`Nome da camada ${index + 1}`} value={material.name} onChange={(event) => update(index, { name: event.target.value })} />
            </label>
            <label className="cad-template-check">
              <input type="checkbox" aria-label={`Camada ${index + 1} aproveitável`} checked={material.reusable} onChange={(event) => update(index, { reusable: event.target.checked })} /> Aproveitável no aterro
            </label>
            <NumberField
              label={`Homogeneização da camada ${index + 1}`}
              value={material.homogenization}
              optional
              onChange={(value) => (value === undefined ? withoutOptional(index, "homogenization") : update(index, { homogenization: value }))}
            />
            <NumberField
              label={`Empolamento da camada ${index + 1} (%)`}
              value={material.swell}
              optional
              onChange={(value) => (value === undefined ? withoutOptional(index, "swell") : update(index, { swell: value }))}
            />
          </div>
          {index > 0 && material.boundary !== undefined && (
            <div className="cad-modal-grid">
              <label className="cad-modal-field">
                <span>Início da camada {index + 1}</span>
                <select
                  className="cad-cloud-input"
                  aria-label={`Tipo do limite da camada ${index + 1}`}
                  value={material.boundary.kind}
                  onChange={(event) => update(index, { boundary: { kind: event.target.value as "depth" | "elevation", points: material.boundary!.points } })}
                >
                  <option value="depth">Profundidade abaixo do terreno (m)</option>
                  <option value="elevation">Cota (m)</option>
                </select>
              </label>
              <PairsField
                label={`Limite da camada ${index + 1} (estaca: valor)`}
                hint="0: 1,5; 100: 2"
                pairs={material.boundary.points}
                onChange={(points) => update(index, { boundary: { kind: material.boundary!.kind, points } })}
              />
            </div>
          )}
          <div className="cad-template-modes">
            <button type="button" className="cad-cloud-btn" aria-label={`Subir a camada ${index + 1}`} disabled={index === 0} onClick={() => move(index, -1)}>↑</button>
            <button type="button" className="cad-cloud-btn" aria-label={`Descer a camada ${index + 1}`} disabled={index === materials.length - 1} onClick={() => move(index, 1)}>↓</button>
            <button type="button" className="cad-cloud-btn" aria-label={`Remover a camada ${index + 1}`} onClick={() => remove(index)}>Remover</button>
          </div>
        </div>
      ))}
      <div className="cad-template-modes">
        <button type="button" className="cad-cloud-btn" onClick={add}>Adicionar camada</button>
      </div>
    </fieldset>
  );
}

/** Transporte: distâncias, transporte livre, DMT máxima e linhas de compensação manuais. */
export function HaulPanel({ settings, setEarthwork }: { settings: EarthworkSettings; setEarthwork: Patch }) {
  const haul = settings.haul;
  const setHaul = (changes: Partial<HaulSettings>): void => setEarthwork({ haul: { ...(haul ?? DEFAULT_HAUL), ...changes } });

  return (
    <fieldset className="cad-template-options">
      <legend>Transporte e diagrama de massas</legend>
      <label className="cad-template-check">
        <input
          type="checkbox"
          aria-label="Distribuir o transporte"
          checked={haul !== undefined}
          onChange={(event) => {
            if (event.target.checked) setEarthwork({ haul: { ...DEFAULT_HAUL } });
            else setEarthwork({}, ["haul"]);
          }}
        />{" "}
        Distribuir o transporte (compensação longitudinal, DMT e momentos)
      </label>
      {haul !== undefined && (
        <>
          <div className="cad-modal-grid">
            <NumberField label="Transporte livre (m)" value={haul.freeHaul} onChange={(value) => setHaul({ freeHaul: Math.max(0, value!) })} />
            <NumberField label="Distância ao bota-fora (m)" value={haul.wasteDistance} onChange={(value) => setHaul({ wasteDistance: Math.max(0, value!) })} />
            <NumberField label="Distância à jazida (m)" value={haul.borrowDistance} onChange={(value) => setHaul({ borrowDistance: Math.max(0, value!) })} />
            <NumberField label="DMT máxima para compensar (m, 0 = sem limite)" value={haul.maxHaul} onChange={(value) => setHaul({ maxHaul: Math.max(0, value!) })} />
          </div>
          <PairsField
            label="Linhas de compensação manuais (estaca: ordenada)"
            hint="vazio = automáticas"
            pairs={(haul.levels ?? []).map((level) => ({ station: level.from, value: level.ordinate }))}
            onChange={(pairs) => {
              const { levels: _levels, ...rest } = haul;

              setEarthwork({ haul: pairs.length === 0 ? rest : { ...rest, levels: pairs.map((pair) => ({ from: pair.station, ordinate: pair.value })) } });
            }}
          />
          <p className="cad-template-hint">
            Sem linhas manuais, a compensação é automática (degraus que fecham cada trecho do diagrama). Uma linha manual vale da estaca informada até a próxima, na ordenada de massa dada (m³).
          </p>
        </>
      )}
    </fieldset>
  );
}

/** Totais por material, correção de curvatura e distribuição do transporte. */
export function EarthworkDetails({ alignment, earthwork, settings }: { alignment: CadAlignment; earthwork: EarthworkResult; settings: EarthworkSettings }) {
  const { totals, haul } = earthwork;
  const station = (value: number): string => formatStation(value, alignment.stationFormat, alignment.stationInterval);

  return (
    <>
      {totals.materials.length > 0 && (
        <table className="cad-alignment-table" data-testid="material-totals">
          <thead><tr><th>Material</th><th>Aproveitável</th><th>Homog.</th><th>Empol. (%)</th><th>Corte (m³)</th><th>Solto (m³)</th></tr></thead>
          <tbody>
            {totals.materials.map((material) => (
              <tr key={material.id}>
                <td>{material.name}</td>
                <td>{material.reusable ? "sim" : "não"}</td>
                <td>{meters(material.homogenization, 3)}</td>
                <td>{meters(material.swell, 1)}</td>
                <td>{meters(material.cut)}</td>
                <td>{meters(material.loose)}</td>
              </tr>
            ))}
            {totals.unusable > 0 && <tr><td colSpan={4}>Corte sem aproveitamento (vai para o bota-fora)</td><td>{meters(totals.unusable)}</td><td>{meters(totals.looseUnusable)}</td></tr>}
          </tbody>
        </table>
      )}
      {settings.curvature === true && (
        <p className="cad-template-hint" data-testid="curvature-summary">
          Correção de curvatura (Pappus): corte {meters(totals.curvatureCut)} m³, aterro {meters(totals.curvatureFill)} m³ em relação ao cálculo sem correção
          {earthwork.curvatureSkipped > 0 ? `; ${earthwork.curvatureSkipped} trecho(s) sem correção por falta de dados` : ""}.
        </p>
      )}
      {haul !== null && (
        <div data-testid="haul-summary">
          <table className="cad-alignment-table">
            <thead><tr><th>De</th><th>Até</th><th>Sentido</th><th>Volume (m³)</th><th>DMT (m)</th><th>Momento (m³·m)</th><th>Além do livre (m³·m)</th><th>Compensa</th></tr></thead>
            <tbody>
              {haul.lobes.map((lobe) => (
                <tr key={`${lobe.from}-${lobe.to}`}>
                  <td>{station(lobe.from)}</td>
                  <td>{station(lobe.to)}</td>
                  <td>{lobe.direction === "forward" ? "avante" : "ré"}</td>
                  <td>{meters(lobe.volume)}</td>
                  <td>{meters(lobe.dmt, 1)}</td>
                  <td>{meters(lobe.moment, 0)}</td>
                  <td>{meters(lobe.overhaul, 0)}</td>
                  <td>{lobe.economic ? "sim" : "não (DMT acima do máximo)"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <table className="cad-alignment-table">
            <tbody>
              <tr><td>Compensado na obra</td><td>{meters(haul.compensated)} m³</td><td>DMT média</td><td>{meters(haul.averageDmt, 1)} m</td></tr>
              <tr><td>Bota-fora a transportar</td><td>{meters(haul.wasteVolume)} m³</td><td>Empréstimo a transportar</td><td>{meters(haul.borrowVolume)} m³</td></tr>
              <tr><td>Momento total</td><td>{meters(haul.totalMoment, 0)} m³·m</td><td>Além do transporte livre</td><td>{meters(haul.overhaulMoment, 0)} m³·m</td></tr>
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
