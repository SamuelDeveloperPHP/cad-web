import { and, desc, eq, gte, ilike, lt, lte, or, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import type { AppDatabase } from '../db/client.js';
import { auditEvents, type AuditEventRow } from '../db/schema.js';

export type NewAuditEvent = Omit<AuditEventRow, 'id' | 'createdAt'>;

/** Insere um evento (a tabela e somente insercao: nao ha update nem delete). */
export async function insertAuditEvent(db: AppDatabase, event: NewAuditEvent): Promise<void> {
  await db.insert(auditEvents).values(event);
}

/** Filtros da consulta; todos opcionais e combinados com E. */
export interface AuditFilter {
  projectId?: string;
  action?: string;
  /** Prefixo de assunto (ex.: `project` pega `project.*`). */
  subject?: string;
  outcome?: string;
  actorId?: string;
  entityType?: string;
  from?: Date;
  to?: Date;
  /** Busca por trecho no e-mail de quem agiu e no nome do alvo. */
  q?: string;
}

/** Posicao de paginacao: ordem decrescente por (created_at, id). */
export interface AuditCursor {
  createdAt: Date;
  id: string;
}

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (char) => `\\${char}`);
}

function conditions(tenantId: string, filter: AuditFilter, cursor?: AuditCursor): SQL {
  const parts: Array<SQL | undefined> = [eq(auditEvents.tenantId, tenantId)];
  if (filter.projectId) parts.push(eq(auditEvents.projectId, filter.projectId));
  if (filter.action) parts.push(eq(auditEvents.action, filter.action));
  if (filter.subject) parts.push(ilike(auditEvents.action, `${escapeLike(filter.subject)}.%`));
  if (filter.outcome) parts.push(eq(auditEvents.outcome, filter.outcome));
  if (filter.actorId) parts.push(eq(auditEvents.actorId, filter.actorId));
  if (filter.entityType) parts.push(eq(auditEvents.entityType, filter.entityType));
  if (filter.from) parts.push(gte(auditEvents.createdAt, filter.from));
  if (filter.to) parts.push(lte(auditEvents.createdAt, filter.to));
  if (filter.q) {
    const like = `%${escapeLike(filter.q)}%`;
    parts.push(or(ilike(auditEvents.actorEmail, like), ilike(auditEvents.entityLabel, like)));
  }
  if (cursor) {
    parts.push(
      or(
        lt(auditEvents.createdAt, cursor.createdAt),
        and(eq(auditEvents.createdAt, cursor.createdAt), lt(auditEvents.id, cursor.id)),
      ),
    );
  }
  return and(...parts) as SQL;
}

/** Pagina os eventos da empresa do mais novo para o mais antigo. */
export async function listAuditEvents(
  db: AppDatabase,
  tenantId: string,
  filter: AuditFilter,
  limit: number,
  cursor?: AuditCursor,
): Promise<AuditEventRow[]> {
  return db
    .select()
    .from(auditEvents)
    .where(conditions(tenantId, filter, cursor))
    .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
    .limit(limit);
}

/** Total de eventos que casam com o filtro (sem paginacao). */
export async function countAuditEvents(
  db: AppDatabase,
  tenantId: string,
  filter: AuditFilter,
): Promise<number> {
  const [row] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(auditEvents)
    .where(conditions(tenantId, filter));
  return row?.total ?? 0;
}
