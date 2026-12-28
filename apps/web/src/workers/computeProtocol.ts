import type { ComputeKind, ComputeRequestOf, ComputeResults } from "./computeJobs";

/** Mensagens entre a interface e o Worker de cálculo (`compute.worker.ts`). */
export type ComputeWorkerRequest = Readonly<{ id: number; request: ComputeRequestOf<ComputeKind> }>;

export type ComputeWorkerResponse =
  | Readonly<{ id: number; type: "progress"; stage: string; fraction: number | null }>
  | Readonly<{ id: number; type: "result"; result: ComputeResults[ComputeKind] }>
  | Readonly<{ id: number; type: "error"; message: string }>;

/** Intervalo mínimo entre dois relatos de andamento da mesma etapa (a mudança de etapa sempre passa). */
export const PROGRESS_INTERVAL_MS = 80;
