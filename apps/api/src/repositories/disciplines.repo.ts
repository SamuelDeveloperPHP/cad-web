import { and, eq, inArray } from 'drizzle-orm';
import type { AppDatabase } from '../db/client.js';
import { disciplineUsers, projectDisciplines, users } from '../db/schema.js';

/** Disciplina de um projeto com quem pode altera-la. */
export interface DisciplineView {
  id: string;
  name: string;
  layers: string[];
  userIds: string[];
}

/** Disciplinas do projeto, em ordem de nome, isoladas por tenant. */
export async function listDisciplines(db: AppDatabase, tenantId: string, projectId: string): Promise<DisciplineView[]> {
  const rows = await db
    .select()
    .from(projectDisciplines)
    .where(and(eq(projectDisciplines.tenantId, tenantId), eq(projectDisciplines.projectId, projectId)));
  if (rows.length === 0) {
    return [];
  }
  const members = await db
    .select({ disciplineId: disciplineUsers.disciplineId, userId: disciplineUsers.userId })
    .from(disciplineUsers)
    .where(inArray(disciplineUsers.disciplineId, rows.map((row) => row.id)));
  return rows
    .map((row) => ({
      id: row.id,
      name: row.name,
      layers: row.layers,
      userIds: members.filter((member) => member.disciplineId === row.id).map((member) => member.userId),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Os ids informados que sao usuarios desta empresa. */
export async function filterTenantUserIds(db: AppDatabase, tenantId: string, userIds: string[]): Promise<string[]> {
  if (userIds.length === 0) {
    return [];
  }
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.tenantId, tenantId), inArray(users.id, userIds)));
  return rows.map((row) => row.id);
}

export interface DisciplineInput {
  name: string;
  layers: string[];
  userIds: string[];
}

async function replaceUsers(db: AppDatabase, tenantId: string, disciplineId: string, userIds: string[]): Promise<void> {
  await db.delete(disciplineUsers).where(eq(disciplineUsers.disciplineId, disciplineId));
  if (userIds.length > 0) {
    await db.insert(disciplineUsers).values(userIds.map((userId) => ({ tenantId, disciplineId, userId })));
  }
}

export async function createDiscipline(
  db: AppDatabase,
  tenantId: string,
  projectId: string,
  input: DisciplineInput,
): Promise<DisciplineView> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(projectDisciplines)
      .values({ tenantId, projectId, name: input.name, layers: input.layers })
      .returning();
    if (!row) {
      throw new Error('Falha ao criar a disciplina');
    }
    await replaceUsers(tx as unknown as AppDatabase, tenantId, row.id, input.userIds);
    return { id: row.id, name: row.name, layers: row.layers, userIds: input.userIds };
  });
}

export async function updateDiscipline(
  db: AppDatabase,
  tenantId: string,
  projectId: string,
  disciplineId: string,
  input: DisciplineInput,
): Promise<DisciplineView | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(projectDisciplines)
      .set({ name: input.name, layers: input.layers })
      .where(
        and(
          eq(projectDisciplines.tenantId, tenantId),
          eq(projectDisciplines.projectId, projectId),
          eq(projectDisciplines.id, disciplineId),
        ),
      )
      .returning();
    if (!row) {
      return null;
    }
    await replaceUsers(tx as unknown as AppDatabase, tenantId, row.id, input.userIds);
    return { id: row.id, name: row.name, layers: row.layers, userIds: input.userIds };
  });
}

export async function deleteDiscipline(
  db: AppDatabase,
  tenantId: string,
  projectId: string,
  disciplineId: string,
): Promise<boolean> {
  const rows = await db
    .delete(projectDisciplines)
    .where(
      and(
        eq(projectDisciplines.tenantId, tenantId),
        eq(projectDisciplines.projectId, projectId),
        eq(projectDisciplines.id, disciplineId),
      ),
    )
    .returning({ id: projectDisciplines.id });
  return rows.length > 0;
}
