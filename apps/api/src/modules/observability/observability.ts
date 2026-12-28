// Junta métricas e rastreamento de erros de um processo da API.
import type { AppDatabase } from '../../db/client.js';
import type { ErrorEventRow } from '../../repositories/observability.repo.js';
import { createErrorTracker, type ErrorTracker } from './errorTracker.js';
import { createMetrics, type Metrics } from './metrics.js';

export interface Observability {
  readonly metrics: Metrics;
  readonly errors: ErrorTracker;
}

export interface ObservabilityOptions {
  db: AppDatabase;
  release?: string;
  processMetrics?: boolean;
  onNewError?: (event: ErrorEventRow) => void;
  onFailure?: (error: unknown) => void;
}

export function createObservability(options: ObservabilityOptions): Observability {
  const metrics = createMetrics({ db: options.db, ...(options.processMetrics ? { processMetrics: true } : {}) });
  const errors = createErrorTracker({
    db: options.db,
    onCapture: (source) => metrics.errors.inc({ source }),
    ...(options.release !== undefined ? { release: options.release } : {}),
    ...(options.onNewError ? { onNew: options.onNewError } : {}),
    ...(options.onFailure ? { onFailure: options.onFailure } : {}),
  });

  return { metrics, errors };
}
