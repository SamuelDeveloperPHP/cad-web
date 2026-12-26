import { and, desc, eq } from 'drizzle-orm';
import type { AppDatabase } from '../db/client.js';
import { projectMembers, projects, type Project } from '../db/schema.js';
import { listMemberRolesOfUser } from './projectMembers.repo.js';
import {
  resolveProjectRole,
  type ProjectAccess,
  type ProjectRole,
} from '../modules/rbac/permissions.js';

/** Dados de entrada para criar um projeto. */
export interface CreateProjectInput {
  name: string;
  access?: ProjectAccess;
  defaultRole?: ProjectRole;
  /** Quem cria vira dono explicito do projeto. */
  creatorId: string;
}

/** Cria um projeto na empresa informada; o criador entra como owner. */
export async function createProject(
  db: AppDatabase,
  tenantId: string,
  input: CreateProjectInput,
): Promise<Project> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(projects)
      .values({
        tenantId,
        name: input.name,
        ...(input.access ? { access: input.access } : {}),
        ...(input.defaultRole ? { defaultRole: input.defaultRole } : {}),
      })
      .returning();
    if (!row) {
      throw new Error('Falha ao criar o projeto');
    }
    await tx
      .insert(projectMembers)
      .values({ tenantId, projectId: row.id, userId: input.creatorId, role: 'owner' });
    return row;
  });
}

/** Projeto com o papel efetivo do usuario que o consulta. */
export type ProjectWithRole = Project & { role: ProjectRole };

/** Usuario que consulta (identidade ja autenticada). */
export interface ProjectViewer {
  id: string;
  tenantId: string;
  role: string;
}

/** Lista so os projetos que o usuario pode ver, com o papel efetivo em cada um. */
export async function listProjectsForUser(
  db: AppDatabase,
  viewer: ProjectViewer,
): Promise<ProjectWithRole[]> {
  const [all, memberRoles] = await Promise.all([
    listProjects(db, viewer.tenantId),
    listMemberRolesOfUser(db, viewer.tenantId, viewer.id),
  ]);
  const visible: ProjectWithRole[] = [];
  for (const project of all) {
    const role = resolveProjectRole({
      tenantRole: viewer.role,
      access: project.access,
      defaultRole: project.defaultRole,
      memberRole: memberRoles.get(project.id) ?? null,
    });
    if (role !== null) {
      visible.push({ ...project, role });
    }
  }
  return visible;
}

/** Lista os projetos da empresa, dos mais recentes aos mais antigos. */
export async function listProjects(db: AppDatabase, tenantId: string): Promise<Project[]> {
  return db
    .select()
    .from(projects)
    .where(eq(projects.tenantId, tenantId))
    .orderBy(desc(projects.updatedAt));
}

/** Busca um projeto da empresa pelo id (isolado por tenant). */
export async function findProject(
  db: AppDatabase,
  tenantId: string,
  id: string,
): Promise<Project | undefined> {
  const rows = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, id), eq(projects.tenantId, tenantId)))
    .limit(1);
  return rows[0];
}

/** Alteracoes aceitas em um projeto. */
export interface UpdateProjectPatch {
  name?: string;
  access?: ProjectAccess;
  defaultRole?: ProjectRole;
}

/** Atualiza um projeto da empresa; devolve undefined se nao existir. */
export async function updateProject(
  db: AppDatabase,
  tenantId: string,
  id: string,
  patch: UpdateProjectPatch,
): Promise<Project | undefined> {
  const [row] = await db
    .update(projects)
    .set(patch)
    .where(and(eq(projects.id, id), eq(projects.tenantId, tenantId)))
    .returning();
  return row;
}

/** Remove um projeto da empresa; devolve se algo foi removido. */
export async function deleteProject(
  db: AppDatabase,
  tenantId: string,
  id: string,
): Promise<boolean> {
  const rows = await db
    .delete(projects)
    .where(and(eq(projects.id, id), eq(projects.tenantId, tenantId)))
    .returning({ id: projects.id });
  return rows.length > 0;
}
