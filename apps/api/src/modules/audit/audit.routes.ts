import express from 'express';
import type { Request, Response, Router } from 'express';
import type { AppDeps } from '../../app.js';
import { auditQuerySchema, type AuditQuery } from './audit.schemas.js';
import {
  countAuditEvents,
  listAuditEvents,
  type AuditCursor,
  type AuditFilter,
} from '../../repositories/audit.repo.js';
import type { AuditEventRow } from '../../db/schema.js';
import { currentUser, requireTenantPermission } from '../rbac/access.js';
import { HttpError } from '../../errors.js';

/** Teto de linhas da exportacao CSV (acima disso, filtre por periodo). */
export const AUDIT_EXPORT_LIMIT = 50_000;
const EXPORT_PAGE = 1000;

/** Converte a query validada no filtro do repositorio (sem as chaves ausentes). */
export function filterFromQuery(query: AuditQuery, projectId?: string): AuditFilter {
  const filter: AuditFilter = {};
  if (query.action) filter.action = query.action;
  if (query.subject) filter.subject = query.subject;
  if (query.outcome) filter.outcome = query.outcome;
  if (query.actorId) filter.actorId = query.actorId;
  if (query.entityType) filter.entityType = query.entityType;
  if (query.from) filter.from = new Date(query.from);
  if (query.to) filter.to = new Date(query.to);
  if (query.q) filter.q = query.q;
  const scope = projectId ?? query.projectId;
  if (scope) filter.projectId = scope;
  return filter;
}

/** O cursor e opaco para o cliente: `<createdAt ISO>|<id>` em base64url. */
export function encodeCursor(row: Pick<AuditEventRow, 'createdAt' | 'id'>): string {
  return Buffer.from(`${row.createdAt.toISOString()}|${row.id}`).toString('base64url');
}

export function decodeCursor(raw: string): AuditCursor {
  const [iso, id] = Buffer.from(raw, 'base64url').toString().split('|');
  const createdAt = new Date(iso ?? '');
  if (!id || Number.isNaN(createdAt.getTime())) {
    throw new HttpError(422, 'ValidationError', 'Cursor invalido');
  }
  return { createdAt, id };
}

/** Evento como o cliente ve (sem IDs internos de tenant). */
export function publicAuditEvent(row: AuditEventRow) {
  const { tenantId: _tenantId, ...rest } = row;
  return rest;
}

/**
 * Parse da query string; devolve null apos responder 422. Centralizado para as rotas
 * da empresa e do projeto.
 */
export function parseAuditQuery(req: Request, res: Response): AuditQuery | null {
  const parsed = auditQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(422).json({ error: 'ValidationError', issues: parsed.error.issues });
    return null;
  }
  return parsed.data;
}

/** Pagina os eventos com o filtro dado e responde `{ events, nextCursor, total }`. */
export async function respondAuditPage(
  { db }: Pick<AppDeps, 'db'>,
  tenantId: string,
  query: AuditQuery,
  filter: AuditFilter,
  res: Response,
): Promise<void> {
  const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
  // Busca um a mais para saber se ha proxima pagina.
  const rows = await listAuditEvents(db, tenantId, filter, query.limit + 1, cursor);
  const page = rows.slice(0, query.limit);
  const last = page[page.length - 1];
  const total = cursor ? undefined : await countAuditEvents(db, tenantId, filter);
  res.json({
    events: page.map(publicAuditEvent),
    nextCursor: rows.length > query.limit && last ? encodeCursor(last) : null,
    ...(total !== undefined ? { total } : {}),
  });
}

const CSV_COLUMNS = [
  'data_hora_utc',
  'acao',
  'resultado',
  'usuario',
  'tipo_alvo',
  'alvo',
  'projeto_id',
  'ip',
  'detalhes',
] as const;

/** Escapa uma celula CSV e neutraliza formulas (=, +, -, @) abertas em planilhas. */
export function csvCell(value: string | null): string {
  let text = value ?? '';
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  return /[",\n\r;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function auditCsvLine(row: AuditEventRow): string {
  return [
    row.createdAt.toISOString(),
    row.action,
    row.outcome,
    row.actorEmail,
    row.entityType,
    row.entityLabel ?? row.entityId,
    row.projectId,
    row.ip,
    Object.keys(row.details).length > 0 ? JSON.stringify(row.details) : null,
  ]
    .map(csvCell)
    .join(',');
}

/** Gera o CSV (UTF-8 com BOM, aberto direto no Excel) paginando pelo cursor. */
export async function respondAuditCsv(
  { db }: Pick<AppDeps, 'db'>,
  tenantId: string,
  filter: AuditFilter,
  fileName: string,
  res: Response,
): Promise<void> {
  const lines: string[] = [CSV_COLUMNS.join(',')];
  let cursor: AuditCursor | undefined;
  let exported = 0;
  while (exported < AUDIT_EXPORT_LIMIT) {
    const rows = await listAuditEvents(
      db,
      tenantId,
      filter,
      Math.min(EXPORT_PAGE, AUDIT_EXPORT_LIMIT - exported),
      cursor,
    );
    for (const row of rows) lines.push(auditCsvLine(row));
    exported += rows.length;
    const last = rows[rows.length - 1];
    if (rows.length < EXPORT_PAGE || !last) break;
    cursor = { createdAt: last.createdAt, id: last.id };
  }
  res
    .status(200)
    .set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${fileName}"`,
      // Informa ao cliente se o teto cortou o resultado.
      'X-Audit-Truncated': exported >= AUDIT_EXPORT_LIMIT ? 'true' : 'false',
    })
    .send(`\uFEFF${lines.join('\r\n')}\r\n`);
}

/**
 * Auditoria da empresa (so admin). Montada em `/audit`, sob um router autenticado.
 * Somente leitura: nao ha rota para alterar ou apagar eventos.
 */
export function auditRoutes(deps: AppDeps): Router {
  const router = express.Router();

  router.get('/', async (req: Request, res: Response) => {
    const auth = currentUser(req);
    requireTenantPermission(auth, 'audit:read');
    const query = parseAuditQuery(req, res);
    if (!query) return;
    await respondAuditPage(deps, auth.tenantId, query, filterFromQuery(query), res);
  });

  router.get('/export.csv', async (req: Request, res: Response) => {
    const auth = currentUser(req);
    requireTenantPermission(auth, 'audit:read');
    const query = parseAuditQuery(req, res);
    if (!query) return;
    await respondAuditCsv(deps, auth.tenantId, filterFromQuery(query), 'auditoria.csv', res);
  });

  return router;
}
