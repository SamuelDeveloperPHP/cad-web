// Rastreamento de erros sem serviço externo: erros iguais são agrupados e contados no próprio banco.
import { createHash } from 'node:crypto';
import type { AppDatabase } from '../../db/client.js';
import { recordErrorEvent, type ErrorEventRow } from '../../repositories/observability.repo.js';
import { sanitizePath, sanitizeText } from './sanitize.js';

export type ErrorSource = 'api' | 'web';

export interface ErrorInput {
  source: ErrorSource;
  /** Um Error (ou qualquer valor lançado); os campos abaixo o substituem quando informados. */
  error?: unknown;
  name?: string;
  message?: string;
  stack?: string;
  /** Onde aconteceu: rota, método, identificador da requisição, navegador... */
  context?: Record<string, unknown>;
}

export interface ErrorTracker {
  /** Nunca lança: registrar um erro não pode causar outro. */
  capture(input: ErrorInput): Promise<void>;
}

export interface ErrorTrackerOptions {
  db: AppDatabase;
  release?: string;
  /** Erros distintos guardados; acima disso saem os vistos há mais tempo. */
  maxEvents?: number;
  retentionDays?: number;
  onCapture?: (source: ErrorSource) => void;
  /** Erro visto pela primeira vez (ou que voltou depois de resolvido). */
  onNew?: (event: ErrorEventRow) => void;
  onFailure?: (error: unknown) => void;
}

const describe = (error: unknown): { name: string; message: string; stack: string } => {
  if (error instanceof Error) {
    // A causa costuma ser a informação útil (ex.: o erro do PostgreSQL por trás da consulta).
    const cause = error.cause instanceof Error ? `\ncausa: ${error.cause.message}` : '';
    return { name: error.name, message: `${error.message}${cause}`, stack: error.stack ?? '' };
  }

  return { name: 'Error', message: typeof error === 'string' ? error : JSON.stringify(error) ?? 'desconhecido', stack: '' };
};

// Mesma falha, mesma impressão digital: ids, números e posição no arquivo não contam.
export function errorFingerprint(source: ErrorSource, name: string, message: string, stack: string): string {
  const normalized = message
    .split('\nparams:')[0]!
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, 'ID')
    .replace(/\d+/g, 'N');
  const frames = stack
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('at ') || line.includes('@'))
    .slice(0, 3)
    .map((line) => line.replace(/:\d+:\d+\)?$/, ''));

  return createHash('sha256').update([source, name, normalized, ...frames].join('|')).digest('hex').slice(0, 32);
}

export function createErrorTracker(options: ErrorTrackerOptions): ErrorTracker {
  const maxEvents = options.maxEvents ?? 1000;
  const retentionDays = options.retentionDays ?? 90;

  return {
    async capture(input) {
      try {
        options.onCapture?.(input.source);
        const described = describe(input.error);
        const name = sanitizeText(input.name ?? described.name, 100);
        const message = sanitizeText(input.message ?? described.message, 1000);
        const stack = sanitizeText(input.stack ?? described.stack, 6000);
        const context: Record<string, unknown> = { ...input.context };

        if (typeof context['path'] === 'string') context['path'] = sanitizePath(context['path']);
        if (options.release !== undefined && input.source === 'api') context['release'] = options.release;

        const { event, isNew } = await recordErrorEvent(
          options.db,
          { fingerprint: errorFingerprint(input.source, name, message, stack), source: input.source, name, message, stack, context },
          { maxEvents, retentionDays },
        );

        if (isNew) options.onNew?.(event);
      } catch (error) {
        options.onFailure?.(error);
      }
    },
  };
}
