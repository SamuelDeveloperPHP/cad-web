import { and, eq } from 'drizzle-orm';
import type { AppDatabase } from '../db/client.js';
import { projectMembers, users, type ProjectMember } from '../db/schema.js';

/** Membro de um projeto com os dados do usuario para exibicao. */
export interface ProjectMemberView {
  userId: string;
  email: string;
  tenantRole: string;
  role: string;
  createdAt: Date;
}

/** Papel explicito do usuario no projeto (isolado por tenant), se for membro. */
export async function findMemberRole(
  db: AppDatabase,
  tenantId: string,
  projectId: string,
  userId: string,
): Promise<string | null> {
  const rows = await db
    .select({ role: projectMembers.role })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.tenantId, tenantId),
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, userId),
      ),
    )
    .limit(1);
  return rows[0]?.role ?? null;
}

/** Papeis explicitos do usuario em todos os projetos da empresa: projectId -> role. */
export async function listMemberRolesOfUser(
  db: AppDatabase,
  tenantId: string,
  userId: string,
): Promise<Map<string, string>> {
  const rows = await db
    .select({ projectId: projectMembers.projectId, role: projectMembers.role })
    .from(projectMembers)
    .where(and(eq(projectMembers.tenantId, tenantId), eq(projectMembers.userId, userId)));
  return new Map(rows.map((row) => [row.projectId, row.role]));
}

/** Lista os membros explicitos de um projeto, com o e-mail e o papel na empresa. */
export async function listProjectMembers(
  db: AppDatabase,
  tenantId: string,
  projectId: string,
): Promise<ProjectMemberView[]> {
  const rows = await db
    .select({
      userId: projectMembers.userId,
      email: users.email,
      tenantRole: users.role,
      role: projectMembers.role,
      createdAt: projectMembers.createdAt,
    })
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(and(eq(projectMembers.tenantId, tenantId), eq(projectMembers.projectId, projectId)));
  return rows.sort((a, b) => a.email.localeCompare(b.email));
}

/** Cria ou atualiza o papel de um membro (um registro por usuario e projeto). */
export async function upsertProjectMember(
  db: AppDatabase,
  tenantId: string,
  projectId: string,
  userId: string,
  role: string,
): Promise<ProjectMember> {
  const [row] = await db
    .insert(projectMembers)
    .values({ tenantId, projectId, userId, role })
    .onConflictDoUpdate({
      target: [projectMembers.projectId, projectMembers.userId],
      set: { role },
    })
    .returning();
  if (!row) {
    throw new Error('Falha ao gravar o membro do projeto');
  }
  return row;
}

/** Remove um membro do projeto; devolve se algo foi removido. */
export async function removeProjectMember(
  db: AppDatabase,
  tenantId: string,
  projectId: string,
  userId: string,
): Promise<boolean> {
  const rows = await db
    .delete(projectMembers)
    .where(
      and(
        eq(projectMembers.tenantId, tenantId),
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, userId),
      ),
    )
    .returning({ id: projectMembers.id });
  return rows.length > 0;
}
