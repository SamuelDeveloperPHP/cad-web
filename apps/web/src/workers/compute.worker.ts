import { PROGRESS_INTERVAL_MS, type ComputeWorkerRequest, type ComputeWorkerResponse } from "./computeProtocol";
import { runComputeJob } from "./computeJobs";

/**
 * Worker de cálculo: curvas de nível, volume entre superfícies, plataformas, análise do alinhamento e leitura/conversão
 * de pontos de levantamento. Antes rodavam no fio principal e congelavam a interface por segundos em obras grandes
 * (dezenas de milhares de pontos). O Worker só chama o cad-core e o cad-io (sem DOM, sem React).
 *
 * O cancelamento é feito pela interface encerrando o Worker (`terminate`): os cálculos são síncronos e não há ponto
 * para interrompê-los por dentro. O andamento sai por `postMessage`, que é entregue mesmo com o laço do cálculo
 * ainda em execução.
 */
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<ComputeWorkerRequest>) => void) | null;
  postMessage: (message: ComputeWorkerResponse) => void;
};

scope.onmessage = (event) => {
  const { id, request } = event.data;
  let lastStage = "";
  let lastAt = 0;

  try {
    const result = runComputeJob(request, (stage, fraction) => {
      const now = Date.now();

      // Etapa nova passa sempre; dentro da mesma etapa o relato é espaçado, para não pesar mais que o trabalho.
      if (stage === lastStage && now - lastAt < PROGRESS_INTERVAL_MS) {
        return;
      }

      lastStage = stage;
      lastAt = now;
      scope.postMessage({ id, type: "progress", stage, fraction });
    });

    scope.postMessage({ id, type: "result", result });
  } catch (error) {
    scope.postMessage({ id, type: "error", message: error instanceof Error ? error.message : "Erro inesperado no cálculo." });
  }
};
