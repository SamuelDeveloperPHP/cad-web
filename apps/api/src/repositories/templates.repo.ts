import { and, asc, eq, or } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import type { AppDatabase } from '../db/client.js';
import { documentTemplates, users, type DocumentTemplateRow } from '../db/schema.js';

/** Metadados de um template (sem o conteudo), com o e-mail de quem criou. */
export interface TemplateMeta {
  id: string;
  name: string;
  discipline: string;
  description: string | null;
  visibility: string;
  revision: number;
  layerCount: number;
  dimensionStyleCount: number;
  createdBy: string | null;
  createdByEmail: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Viewer ja autenticado: admin ve todas; os demais, as da empresa e as proprias. */
export interface TemplateViewer {
  id: string;
  tenantId: string;
  role: string;
}

const META_COLUMNS = {
  id: documentTemplates.id,
  name: documentTemplates.name,
  discipline: documentTemplates.discipline,
  description: documentTemplates.description,
  visibility: documentTemplates.visibility,
  revision: documentTemplates.revision,
  layerCount: documentTemplates.layerCount,
  dimensionStyleCount: documentTemplates.dimensionStyleCount,
  createdBy: documentTemplates.createdBy,
  createdByEmail: users.email,
  createdAt: documentTemplates.createdAt,
  updatedAt: documentTemplates.updatedAt,
};

/** Lista os templates visiveis ao usuario, sem o conteudo, em ordem alfabetica. */
export async function listTemplates(db: AppDatabase, viewer: TemplateViewer): Promise<TemplateMeta[]> {
  const visible: SQL | undefined =
    viewer.role === 'admin'
      ? undefined
      : or(eq(documentTemplates.visibility, 'tenant'), eq(documentTemplates.createdBy, viewer.id));
  return db
    .select(META_COLUMNS)
    .from(documentTemplates)
    .leftJoin(users, eq(users.id, documentTemplates.createdBy))
    .where(and(eq(documentTemplates.tenantId, viewer.tenantId), visible))
    .orderBy(asc(documentTemplates.name));
}

/** Busca um template completo da empresa (isolada por tenant). */
export async function findTemplate(
  db: AppDatabase,
  tenantId: string,
  id: string,
): Promise<(DocumentTemplateRow & { createdByEmail: string | null }) | undefined> {
  const rows = await db
    .select({ ...META_COLUMNS, tenantId: documentTemplates.tenantId, data: documentTemplates.data })
    .from(documentTemplates)
    .leftJoin(users, eq(users.id, documentTemplates.createdBy))
    .where(and(eq(documentTemplates.id, id), eq(documentTemplates.tenantId, tenantId)))
    .limit(1);
  return rows[0];
}

/** Campos copiados do arquivo do template para a listagem. */
export interface TemplateContent {
  name: string;
  discipline: string;
  description: string | null;
  layerCount: number;
  dimensionStyleCount: number;
  data: Record<string, unknown>;
}

export async function createTemplate(
  db: AppDatabase,
  tenantId: string,
  input: TemplateContent & { visibility: string; createdBy: string },
): Promise<DocumentTemplateRow> {
  const [row] = await db
    .insert(documentTemplates)
    .values({ tenantId, ...input })
    .returning();
  if (!row) {
    throw new Error('Falha ao criar o template');
  }
  return row;
}

/**
 * Atualiza o template so se a revisao ainda for a que o cliente leu; devolve
 * undefined quando outra edicao chegou antes (ou o template nao existe mais).
 */
export async function updateTemplateIfRevision(
  db: AppDatabase,
  tenantId: string,
  id: string,
  baseRevision: number,
  patch: Partial<TemplateContent> & { visibility?: string },
): Promise<DocumentTemplateRow | undefined> {
  const [row] = await db
    .update(documentTemplates)
    .set({ ...patch, revision: baseRevision + 1 })
    .where(
      and(
        eq(documentTemplates.id, id),
        eq(documentTemplates.tenantId, tenantId),
        eq(documentTemplates.revision, baseRevision),
      ),
    )
    .returning();
  return row;
}

export async function deleteTemplate(db: AppDatabase, tenantId: string, id: string): Promise<boolean> {
  const rows = await db
    .delete(documentTemplates)
    .where(and(eq(documentTemplates.id, id), eq(documentTemplates.tenantId, tenantId)))
    .returning({ id: documentTemplates.id });
  return rows.length > 0;
}
