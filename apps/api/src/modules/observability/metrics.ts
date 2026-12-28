// Métricas no formato de texto do Prometheus: requisições, erros, tempo real, banco e backup.
import type { NextFunction, Request, Response } from 'express';
import { sql } from 'drizzle-orm';
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client';
import type { AppDatabase } from '../../db/client.js';
import { lastSuccessfulBackup, listBackupRuns } from '../../repositories/observability.repo.js';

export type RealtimeStats = () => { sessions: number; rooms: number; liveDocuments: number };

export interface Metrics {
  readonly registry: Registry;
  readonly errors: Counter<'source'>;
  middleware(req: Request, res: Response, next: NextFunction): void;
  /** O tempo real nasce depois das métricas: a leitura é ligada por aqui. */
  watchRealtime(stats: RealtimeStats): void;
}

// Só estas palavras ficam no rótulo da rota; o resto (ids e o que o cliente inventar) vira ":id".
const STATIC_SEGMENTS = new Set([
  'api', 'v1', 'auth', 'me', 'password', 'users', 'invitations', 'audit', 'libraries', 'templates', 'projects', 'members',
  'disciplines', 'drawings', 'branches', 'commits', 'checkout', 'merge-requests', 'reviews', 'merge', 'register', 'login',
  'lookup', 'accept', 'resend', 'forgot-password', 'reset-password', 'client-errors', 'health', 'ready', 'metrics', 'ops',
  'errors', 'backups', 'resolve',
]);

export function routeLabel(req: Pick<Request, 'originalUrl' | 'route'>): string {
  // Sem rota casada (404 ou recusa antes dela): um rótulo só, para o endereço não criar séries.
  if (!req.route) return 'sem_rota';

  const path = req.originalUrl.split(/[?#]/)[0] ?? '/';
  return path.split('/').map((segment) => (segment === '' || STATIC_SEGMENTS.has(segment) ? segment : ':id')).join('/');
}

export function createMetrics(options: Readonly<{ db: AppDatabase; processMetrics?: boolean }>): Metrics {
  const { db } = options;
  const registry = new Registry();
  const registers = [registry];
  let realtime: RealtimeStats | null = null;

  if (options.processMetrics === true) collectDefaultMetrics({ register: registry });

  const requests = new Counter({ name: 'cadweb_http_requests_total', help: 'Requisicoes atendidas', labelNames: ['method', 'route', 'status'], registers });
  const duration = new Histogram({
    name: 'cadweb_http_request_duration_seconds',
    help: 'Tempo de resposta',
    labelNames: ['method', 'route'],
    buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers,
  });
  const errors = new Counter({ name: 'cadweb_errors_total', help: 'Erros capturados', labelNames: ['source'], registers });

  const gauge = (name: string, help: string, read: () => number | null | Promise<number | null>): void => {
    new Gauge({
      name,
      help,
      registers,
      async collect() {
        const value = await read();
        if (value === null) this.remove();
        else this.set(value);
      },
    });
  };
  const safely = async <T>(read: () => Promise<T>): Promise<T | null> => {
    try {
      return await read();
    } catch {
      return null;
    }
  };

  gauge('cadweb_realtime_sessions', 'Conexoes de tempo real abertas', () => realtime?.().sessions ?? null);
  gauge('cadweb_realtime_rooms', 'Desenhos com alguem conectado', () => realtime?.().rooms ?? null);
  gauge('cadweb_realtime_live_documents', 'Desenhos em memoria', () => realtime?.().liveDocuments ?? null);
  gauge('cadweb_db_up', '1 quando o banco responde', async () => ((await safely(() => db.execute(sql`select 1`))) === null ? 0 : 1));
  gauge('cadweb_backup_last_success_timestamp_seconds', 'Fim do ultimo backup bem sucedido', async () => {
    const run = await safely(() => lastSuccessfulBackup(db));
    return run ? Math.floor(run.finishedAt.getTime() / 1000) : null;
  });
  gauge('cadweb_backup_last_size_bytes', 'Tamanho do ultimo backup bem sucedido', async () => {
    const run = await safely(() => lastSuccessfulBackup(db));
    return run?.sizeBytes ?? null;
  });
  gauge('cadweb_backup_last_run_success', '1 quando a ultima tentativa de backup deu certo', async () => {
    const [run] = (await safely(() => listBackupRuns(db, 1))) ?? [];
    return run === undefined ? null : run.status === 'success' ? 1 : 0;
  });

  return {
    registry,
    errors,
    watchRealtime: (stats) => {
      realtime = stats;
    },
    middleware(req, res, next) {
      const started = process.hrtime.bigint();

      res.on('finish', () => {
        const route = routeLabel(req);
        requests.inc({ method: req.method, route, status: String(res.statusCode) });
        duration.observe({ method: req.method, route }, Number(process.hrtime.bigint() - started) / 1e9);
      });
      next();
    },
  };
}
