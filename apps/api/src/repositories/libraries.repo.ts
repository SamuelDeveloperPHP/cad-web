import { and, asc, eq, or } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import type { AppDatabase } from '../db/client.js';
import { blockLibraries, users, type BlockLibraryRow } from '../db/schema.js';

/** Metadados de uma biblioteca (sem o conteudo), com o e-mail de quem criou. */
export interface LibraryMeta {
  id: string;
  name: string;
  discipline: string;
  description: string | null;
  visibility: string;
  revision: number;
  blockCount: number;
  createdBy: string | null;
  createdByEmail: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Viewer ja autenticado: admin ve todas; os demais, as da empresa e as proprias. */
export interface LibraryViewer {
  id: string;
  tenantId: string;
  role: string;
}

const META_COLUMNS = {
  id: blockLibraries.id,
  name: blockLibraries.name,
  discipline: blockLibraries.discipline,
  description: blockLibraries.description,
  visibility: blockLibraries.visibility,
  revision: blockLibraries.revision,
  blockCount: blockLibraries.blockCount,
  createdBy: blockLibraries.createdBy,
  createdByEmail: users.email,
  createdAt: blockLibraries.createdAt,
  updatedAt: blockLibraries.updatedAt,
};

/** Lista as bibliotecas visiveis ao usuario, sem o conteudo, em ordem alfabetica. */
export async function listLibraries(db: AppDatabase, viewer: LibraryViewer): Promise<LibraryMeta[]> {
  const visible: SQL | undefined =
    viewer.role === 'admin'
      ? undefined
      : or(eq(blockLibraries.visibility, 'tenant'), eq(blockLibraries.createdBy, viewer.id));
  return db
    .select(META_COLUMNS)
    .from(blockLibraries)
    .leftJoin(users, eq(users.id, blockLibraries.createdBy))
    .where(and(eq(blockLibraries.tenantId, viewer.tenantId), visible))
    .orderBy(asc(blockLibraries.name));
}

/** Busca uma biblioteca completa da empresa (isolada por tenant). */
export async function findLibrary(
  db: AppDatabase,
  tenantId: string,
  id: string,
): Promise<(BlockLibraryRow & { createdByEmail: string | null }) | undefined> {
  const rows = await db
    .select({ ...META_COLUMNS, tenantId: blockLibraries.tenantId, data: blockLibraries.data })
    .from(blockLibraries)
    .leftJoin(users, eq(users.id, blockLibraries.createdBy))
    .where(and(eq(blockLibraries.id, id), eq(blockLibraries.tenantId, tenantId)))
    .limit(1);
  return rows[0];
}

/** Campos copiados do arquivo da biblioteca para a listagem. */
export interface LibraryContent {
  name: string;
  discipline: string;
  description: string | null;
  blockCount: number;
  data: Record<string, unknown>;
}

export async function createLibrary(
  db: AppDatabase,
  tenantId: string,
  input: LibraryContent & { visibility: string; createdBy: string },
): Promise<BlockLibraryRow> {
  const [row] = await db
    .insert(blockLibraries)
    .values({ tenantId, ...input })
    .returning();
  if (!row) {
    throw new Error('Falha ao criar a biblioteca');
  }
  return row;
}

/**
 * Atualiza a biblioteca so se a revisao ainda for a que o cliente leu; devolve
 * undefined quando outra edicao chegou antes (ou a biblioteca nao existe mais).
 */
export async function updateLibraryIfRevision(
  db: AppDatabase,
  tenantId: string,
  id: string,
  baseRevision: number,
  patch: Partial<LibraryContent> & { visibility?: string },
): Promise<BlockLibraryRow | undefined> {
  const [row] = await db
    .update(blockLibraries)
    .set({ ...patch, revision: baseRevision + 1 })
    .where(
      and(
        eq(blockLibraries.id, id),
        eq(blockLibraries.tenantId, tenantId),
        eq(blockLibraries.revision, baseRevision),
      ),
    )
    .returning();
  return row;
}

export async function deleteLibrary(db: AppDatabase, tenantId: string, id: string): Promise<boolean> {
  const rows = await db
    .delete(blockLibraries)
    .where(and(eq(blockLibraries.id, id), eq(blockLibraries.tenantId, tenantId)))
    .returning({ id: blockLibraries.id });
  return rows.length > 0;
}
