import type { AppDatabase } from '../../db/client.js';
import type { Project } from '../../db/schema.js';
import { HttpError, forbidden, notFound } from '../../errors.js';
import { findDrawingProjectId } from '../../repositories/drawings.repo.js';
import { findMemberRole } from '../../repositories/projectMembers.repo.js';
import { findProject } from '../../repositories/projects.repo.js';
import {
  projectPermissionsOf,
  projectRoleCan,
  resolveProjectRole,
  tenantRoleCan,
  type ProjectPermission,
  type ProjectRole,
  type TenantPermission,
} from './permissions.js';

/** Identidade autenticada (preenchida pelo middleware `authenticate`). */
export interface AuthUser {
  id: string;
  tenantId: string;
  role: string;
  email: string;
}

/** Projeto ao qual o usuario tem acesso, com o papel efetivo e as permissoes dele. */
export interface ProjectAccessGrant {
  project: Project;
  role: ProjectRole;
  permissions: ReturnType<typeof projectPermissionsOf>;
}

/** Garante uma permissao de empresa; lanca 403 caso contrario. */
export function requireTenantPermission(auth: AuthUser, permission: TenantPermission): void {
  if (!tenantRoleCan(auth.role, permission)) {
    throw forbidden(`Permissao insuficiente (requer ${permission})`);
  }
}

/** Resolve o acesso ao projeto sem exigir uma permissao; lanca 404 se nao existir ou nao for visivel. */
export async function loadProjectAccess(
  db: AppDatabase,
  auth: AuthUser,
  projectId: string,
): Promise<ProjectAccessGrant> {
  const project = await findProject(db, auth.tenantId, projectId);
  if (!project) {
    throw notFound('Projeto nao encontrado');
  }
  const memberRole = await findMemberRole(db, auth.tenantId, project.id, auth.id);
  const role = resolveProjectRole({
    tenantRole: auth.role,
    access: project.access,
    defaultRole: project.defaultRole,
    memberRole,
  });
  // Sem acesso nenhum, o projeto "nao existe" para o usuario (nao revela a existencia).
  if (role === null) {
    throw notFound('Projeto nao encontrado');
  }
  return { project, role, permissions: projectPermissionsOf(role) };
}

/** Exige uma permissao em um projeto: 404 sem acesso, 403 com acesso insuficiente. */
export async function authorizeProject(
  db: AppDatabase,
  auth: AuthUser,
  projectId: string,
  permission: ProjectPermission,
): Promise<ProjectAccessGrant> {
  const grant = await loadProjectAccess(db, auth, projectId);
  if (!projectRoleCan(grant.role, permission)) {
    throw forbidden(`Permissao insuficiente (requer ${permission})`);
  }
  return grant;
}

/** Exige uma permissao no projeto de um desenho (404 se o desenho nao existir). */
export async function authorizeDrawing(
  db: AppDatabase,
  auth: AuthUser,
  drawingId: string,
  permission: ProjectPermission,
): Promise<ProjectAccessGrant> {
  const projectId = await findDrawingProjectId(db, auth.tenantId, drawingId);
  if (projectId === undefined) {
    throw notFound('Desenho nao encontrado');
  }
  try {
    return await authorizeProject(db, auth, projectId, permission);
  } catch (error) {
    // Sem acesso ao projeto, o desenho tambem "nao existe" para o usuario.
    if (error instanceof HttpError && error.status === 404) {
      throw notFound('Desenho nao encontrado');
    }
    throw error;
  }
}

/** Le a identidade autenticada ou lanca 401. */
export function currentUser(req: { user?: AuthUser }): AuthUser {
  if (!req.user) {
    throw new HttpError(401, 'Unauthorized', 'Nao autenticado');
  }
  return req.user;
}
