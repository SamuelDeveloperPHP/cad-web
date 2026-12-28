// Avisos por e-mail a quem hospeda (OPS_EMAIL): erro inédito e backup atrasado ou com falha.
import type { BackupRunRow, ErrorEventRow } from '../../repositories/observability.repo.js';
import type { Mailer } from '../mail/mailer.js';

export interface AlerterOptions {
  mailer: Mailer;
  to: string;
  now?: () => number;
  /** Intervalo mínimo entre avisos de erro; os do meio são contados no seguinte. */
  errorIntervalMs?: number;
  onFailure?: (error: unknown) => void;
}

export interface Alerter {
  newError(event: ErrorEventRow): void;
  backup(problem: string | null): void;
}

/** Sem backup há mais que isto, algo parou (a rotina é diária). */
export const BACKUP_STALE_MS = 36 * 3_600_000;

/** Descreve o problema do backup, ou `null` quando está em dia. `since` é quando a API subiu. */
export function backupProblem(latest: BackupRunRow | undefined, lastSuccess: BackupRunRow | null, now: number, since: number): string | null {
  if (latest !== undefined && latest.status !== 'success') {
    return `A ultima tentativa de backup falhou: ${latest.message ?? 'sem detalhes'}.`;
  }

  const reference = lastSuccess?.finishedAt.getTime() ?? since;

  if (now - reference <= BACKUP_STALE_MS) return null;

  return lastSuccess === null ? 'Nenhum backup foi feito ate agora.' : `O ultimo backup e de ${lastSuccess.finishedAt.toISOString()}.`;
}

const escapeHtml = (value: string): string => value.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export function createAlerter(options: AlerterOptions): Alerter {
  const now = options.now ?? Date.now;
  const interval = options.errorIntervalMs ?? 10 * 60_000;
  let lastErrorMail = Number.NEGATIVE_INFINITY;
  let lastBackupMail = Number.NEGATIVE_INFINITY;
  let held = 0;

  const send = (subject: string, text: string): void => {
    options.mailer
      .send({ to: options.to, subject, text, html: `<pre>${escapeHtml(text)}</pre>` })
      .catch((error: unknown) => options.onFailure?.(error));
  };

  return {
    newError(event) {
      if (now() - lastErrorMail < interval) {
        held += 1;
        return;
      }

      const others = held > 0 ? `\n\nOutros ${held} erros novos desde o ultimo aviso.` : '';
      lastErrorMail = now();
      held = 0;
      send(`NexoCAD: erro novo (${event.source})`, `${event.name}: ${event.message}\n\nDetalhes em /ops/errors (id ${event.id}).${others}`);
    },
    backup(problem) {
      // Um aviso por dia enquanto o problema durar.
      if (problem === null) {
        lastBackupMail = Number.NEGATIVE_INFINITY;
        return;
      }
      if (now() - lastBackupMail < 24 * 3_600_000) return;

      lastBackupMail = now();
      send('NexoCAD: backup com problema', `${problem}\n\nVeja o registro do servico de backup e /ops/backups.`);
    },
  };
}
