import { runComputeJob, type ComputeProgress, type ComputeRequest, type ComputeResultOf } from "../workers/computeJobs";
import type { ComputeWorkerResponse } from "../workers/computeProtocol";

/**
 * Cliente dos cálculos pesados (curvas de nível, volumes, plataformas, análise do alinhamento, leitura de pontos):
 * executa cada trabalho no Web Worker de cálculo, com andamento por etapas e cancelamento. Sem Worker (testes,
 * ambientes antigos ou Worker que não pôde ser criado) o mesmo trabalho roda na thread principal, com o mesmo
 * resultado, e só o cancelamento antes do início vale.
 *
 * O Worker fica de reserva (um só) por um minuto depois de um cálculo, para o próximo não pagar o carregamento do
 * módulo; cancelar encerra o Worker de fato, porque o cálculo é síncrono e não tem ponto de parada por dentro.
 */
export class ComputeCancelledError extends Error {
  constructor() {
    super("Cálculo cancelado.");
    this.name = "ComputeCancelledError";
  }
}

export type ComputeHandle<R> = Readonly<{
  /** Resultado do cálculo; rejeita com `ComputeCancelledError` se for cancelado e com `Error` se o cálculo falhar. */
  promise: Promise<R>;
  /** Cancela o cálculo (sem efeito depois que ele terminou). */
  cancel(): void;
}>;

const IDLE_WORKER_MS = 60_000;

let idleWorker: { worker: Worker; timer: ReturnType<typeof setTimeout> } | null = null;
let nextJobId = 1;

function takeWorker(): Worker {
  if (idleWorker !== null) {
    const { worker, timer } = idleWorker;

    clearTimeout(timer);
    idleWorker = null;

    return worker;
  }

  return new Worker(new URL("../workers/compute.worker.ts", import.meta.url), { type: "module" });
}

function giveBack(worker: Worker): void {
  worker.onmessage = null;
  worker.onerror = null;

  if (idleWorker !== null) {
    // Já há um de reserva: este sobra.
    worker.terminate();
    return;
  }

  idleWorker = {
    worker,
    timer: setTimeout(() => {
      worker.terminate();
      idleWorker = null;
    }, IDLE_WORKER_MS)
  };
}

/** Encerra o Worker de reserva (testes e saída do editor). */
export function disposeComputeWorker(): void {
  if (idleWorker !== null) {
    clearTimeout(idleWorker.timer);
    idleWorker.worker.terminate();
    idleWorker = null;
  }
}

function startInline<R extends ComputeRequest>(request: R, onProgress: ((progress: ComputeProgress) => void) | undefined): ComputeHandle<ComputeResultOf<R>> {
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectJob: (reason: unknown) => void = () => undefined;
  const promise = new Promise<ComputeResultOf<R>>((resolve, reject) => {
    rejectJob = reject;
    // Cede o quadro ao navegador antes do cálculo, para a interface mostrar "Calculando…".
    timer = setTimeout(() => {
      if (cancelled) {
        return;
      }

      try {
        resolve(runComputeJob(request, (stage, fraction) => onProgress?.({ stage, fraction })));
      } catch (error) {
        reject(error instanceof Error ? error : new Error("Erro inesperado no cálculo."));
      }
    }, 0);
  });

  return {
    promise,
    cancel(): void {
      if (!cancelled) {
        cancelled = true;
        clearTimeout(timer);
        rejectJob(new ComputeCancelledError());
      }
    }
  };
}

/** Começa um cálculo; o resultado e o andamento chegam como descrito em `ComputeHandle`. */
export function startCompute<R extends ComputeRequest>(request: R, onProgress?: (progress: ComputeProgress) => void): ComputeHandle<ComputeResultOf<R>> {
  if (typeof Worker === "undefined") {
    return startInline(request, onProgress);
  }

  let worker: Worker;

  try {
    worker = takeWorker();
  } catch {
    return startInline(request, onProgress);
  }

  const id = nextJobId++;
  let finished = false;
  let rejectJob: (reason: unknown) => void = () => undefined;
  const promise = new Promise<ComputeResultOf<R>>((resolve, reject) => {
    rejectJob = reject;
    worker.onmessage = (event: MessageEvent<ComputeWorkerResponse>) => {
      const message = event.data;

      if (message.id !== id || finished) {
        return;
      }

      if (message.type === "progress") {
        onProgress?.({ stage: message.stage, fraction: message.fraction });
        return;
      }

      finished = true;
      giveBack(worker);

      if (message.type === "result") {
        resolve(message.result as ComputeResultOf<R>);
      } else {
        reject(new Error(message.message));
      }
    };
    worker.onerror = (event) => {
      if (finished) {
        return;
      }

      finished = true;
      worker.terminate();
      reject(new Error(event.message || "O cálculo falhou."));
    };

    try {
      worker.postMessage({ id, request });
    } catch (error) {
      // O pedido não pôde ser copiado para o Worker (valor não serializável): o Worker não serve mais.
      finished = true;
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
      reject(error instanceof Error ? error : new Error("O pedido de cálculo não pôde ser enviado."));
    }
  });

  return {
    promise,
    cancel(): void {
      if (finished) {
        return;
      }

      finished = true;
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
      rejectJob(new ComputeCancelledError());
    }
  };
}
