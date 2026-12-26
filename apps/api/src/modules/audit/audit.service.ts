import type { Request } from 'express';
import type { AppDatabase } from '../../db/client.js';
import { insertAuditEvent } from '../../repositories/audit.repo.js';
import type { AuditAction, AuditOutcome } from './actions.js';

/** Quem agiu; em eventos sem sessao (login, registro) vem do proprio fluxo. */
export interface AuditActor {
  id: string | null;
  email: string | null;
}

export interface AuditInput {
  tenantId: string;
  actor: AuditActor;
  action: AuditAction;
  outcome?: AuditOutcome;
  entityType?: string;
  entityId?: string;
  entityLabel?: string;
  projectId?: string;
  /** Dados extras do evento (campos alterados, papel anterior...). Nunca segredos. */
  details?: Record<string, unknown>;
}

// Limita o tamanho dos textos vindos do cliente para nao inflar a tabela.
const MAX_TEXT = 300;
const clip = (value: string | undefined | null): string | null =>
  value === undefined || value === null || value === '' ? null : value.slice(0, MAX_TEXT);

/**
 * Registra um evento de auditoria. E melhor esforco: se a gravacao falhar, o erro
 * vai para o log e a acao do usuario, que ja foi concluida, nao e desfeita nem
 * devolve 500. Sempre chamar depois que a acao deu certo (ou falhou de forma
 * relevante, como a senha errada no login).
 */
export async function recordAudit(
  db: AppDatabase,
  req: Pick<Request, 'ip' | 'headers'> & { log?: { error(obj: unknown, msg?: string): void } },
  input: AuditInput,
): Promise<void> {
  try {
    await insertAuditEvent(db, {
      tenantId: input.tenantId,
      actorId: input.actor.id,
      actorEmail: clip(input.actor.email),
      action: input.action,
      outcome: input.outcome ?? 'success',
      entityType: clip(input.entityType),
      entityId: clip(input.entityId),
      entityLabel: clip(input.entityLabel),
      projectId: input.projectId ?? null,
      details: input.details ?? {},
      ip: clip(req.ip),
      userAgent: clip(req.headers['user-agent']),
    });
  } catch (error) {
    req.log?.error({ err: error, action: input.action }, 'Falha ao gravar o evento de auditoria');
  }
}
