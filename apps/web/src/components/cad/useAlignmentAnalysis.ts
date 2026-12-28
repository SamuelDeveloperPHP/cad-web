import type { AlignmentAnalysis, CadAlignment, CadDocument } from "@cad-web/cad-core";
import { useEffect, useState } from "react";
import type { ComputeProgress } from "../../workers/computeJobs";
import { useComputeJob } from "./useComputeJob";

/**
 * Análise do alinhamento (perfil do terreno, seções e volumes) calculada no Worker enquanto a pessoa edita. Espera a
 * edição assentar (250 ms), cancela o cálculo anterior quando algo muda e mantém a última análise na tela enquanto a
 * nova é calculada (`stale` = a análise exibida é de uma versão anterior do alinhamento).
 */
export type AlignmentAnalysisState = Readonly<{
  analysis: AlignmentAnalysis | null;
  stale: boolean;
  busy: boolean;
  progress: ComputeProgress | null;
  error: string | null;
  cancel(): void;
}>;

const SETTLE_MS = 250;

export function useAlignmentAnalysis(document: CadDocument, alignment: CadAlignment | null, enabled: boolean): AlignmentAnalysisState {
  const job = useComputeJob();
  const [analysis, setAnalysis] = useState<AlignmentAnalysis | null>(null);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled || alignment === null) {
      setAnalysis(null);
      setStale(false);
      setError(null);
      job.cancel();
      return undefined;
    }

    setStale(true);
    setError(null);

    const timer = window.setTimeout(() => {
      void job.run({ kind: "alignment", document, alignment })
        .then((result) => {
          // `null` = cancelado ou trocado por um cálculo mais novo: este não é o resultado da versão atual.
          if (result !== null) {
            setAnalysis(result);
            setStale(false);
          }
        })
        .catch((analysisError: unknown) => {
          setError(analysisError instanceof Error ? analysisError.message : "Não foi possível analisar o alinhamento.");
          setStale(false);
        });
    }, SETTLE_MS);

    return () => window.clearTimeout(timer);
    // `job.run` e `job.cancel` são estáveis; só o desenho, o alinhamento e a aba disparam uma nova análise.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alignment, document, enabled]);

  return { analysis, stale, busy: job.busy, progress: job.progress, error, cancel: job.cancel };
}
