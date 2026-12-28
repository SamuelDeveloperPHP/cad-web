import { useCallback, useEffect, useRef, useState } from "react";
import { ComputeCancelledError, startCompute, type ComputeHandle } from "../../services/computeClient";
import type { ComputeProgress, ComputeRequest, ComputeResultOf } from "../../workers/computeJobs";

/**
 * Estado de um cálculo pesado que roda no Worker (curvas de nível, volumes, plataforma, alinhamento, pontos):
 * `run` começa o cálculo e devolve o resultado (ou `null` se ele foi cancelado ou trocado por outro mais novo);
 * `busy` e `progress` alimentam a barra de andamento; `cancel` interrompe. Um cálculo novo cancela o anterior, e
 * sair da tela cancela o que estiver em curso. Quem chama trata o erro do cálculo (a promessa rejeita com `Error`).
 */
export type ComputeJob = Readonly<{
  busy: boolean;
  progress: ComputeProgress | null;
  run<R extends ComputeRequest>(request: R): Promise<ComputeResultOf<R> | null>;
  cancel(): void;
}>;

export function useComputeJob(): ComputeJob {
  const [state, setState] = useState<Readonly<{ busy: boolean; progress: ComputeProgress | null }>>({ busy: false, progress: null });
  const current = useRef<ComputeHandle<unknown> | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
      current.current?.cancel();
      current.current = null;
    };
  }, []);

  const cancel = useCallback((): void => {
    current.current?.cancel();
  }, []);

  const run = useCallback(async <R extends ComputeRequest>(request: R): Promise<ComputeResultOf<R> | null> => {
    current.current?.cancel();

    const handle = startCompute(request, (progress) => {
      if (mounted.current && current.current === handle) {
        setState({ busy: true, progress });
      }
    });

    current.current = handle;
    setState({ busy: true, progress: null });

    try {
      return await handle.promise;
    } catch (error) {
      if (error instanceof ComputeCancelledError) {
        return null;
      }

      throw error;
    } finally {
      // Só o cálculo mais novo desliga o "ocupado": um cancelado por troca não apaga o andamento do seguinte.
      if (current.current === handle) {
        current.current = null;

        if (mounted.current) {
          setState({ busy: false, progress: null });
        }
      }
    }
  }, []);

  return { busy: state.busy, progress: state.progress, run, cancel };
}
