import type { ComputeProgress } from "../../workers/computeJobs";

/**
 * Faixa de andamento de um cálculo que roda no Worker: a etapa em curso, a barra (indeterminada quando a etapa não
 * mede o avanço) e o botão que cancela o cálculo sem fechar a janela.
 */
export function CadComputeProgress({ progress, label, onCancel }: { progress: ComputeProgress | null; label: string; onCancel(): void }) {
  const fraction = progress?.fraction ?? null;

  return (
    <div className="cad-compute-progress" role="status" aria-live="polite">
      <span className="cad-compute-stage">{progress?.stage ?? label}</span>
      <progress className="cad-compute-bar" max={1} {...(fraction !== null ? { value: Math.max(0, Math.min(1, fraction)) } : {})} aria-label="Andamento do cálculo" />
      <button type="button" className="cad-cloud-btn" onClick={onCancel}>Cancelar cálculo</button>
    </div>
  );
}
