import express from 'express';
import type { Request, Response, Router } from 'express';
import type { AppDeps } from '../../app.js';
import {
  createProjectSchema,
  memberRoleSchema,
  updateProjectSchema,
} from './projects.schemas.js';
import { createDrawingSchema } from '../drawings/drawings.schemas.js';
import {
  createProject,
  deleteProject,
  listProjectsForUser,
  updateProject,
  type UpdateProjectPatch,
} from '../../repositories/projects.repo.js';
import {
  findMemberRole,
  listProjectMembers,
  removeProjectMember,
  upsertProjectMember,
} from '../../repositories/projectMembers.repo.js';
import { findUserInTenant } from '../../repositories/users.repo.js';
import { createDrawing, listDrawingsMeta } from '../../repositories/drawings.repo.js';
import {
  authorizeProject,
  currentUser,
  requireTenantPermission,
} from '../rbac/access.js';
import { recordAudit } from '../audit/audit.service.js';
import {
  filterFromQuery,
  parseAuditQuery,
  respondAuditCsv,
  respondAuditPage,
} from '../audit/audit.routes.js';
import { projectPermissionsOf } from '../rbac/permissions.js';
import { notFound } from '../../errors.js';
import { pruneOrphanAssets } from '../../repositories/assets.repo.js';
import { disciplineRoutes } from '../disciplines/disciplines.routes.js';

/**
 * Monta as rotas de projetos, de seus membros e dos desenhos de um projeto. Deve
 * ser montada sob um router ja autenticado. Toda acao e isolada por tenant e
 * exige a permissao RBAC correspondente (ver modules/rbac/permissions.ts).
 */
export function projectRoutes(deps: AppDeps): Router {
  const { db } = deps;
  const router = express.Router();
  router.use(express.json({ limit: '256kb' }));
  router.use('/:projectId/disciplines', disciplineRoutes(deps));

  // Cria um projeto na empresa; quem cria vira dono.
  router.post('/', async (req: Request, res: Response) => {
    const auth = currentUser(req);
    requireTenantPermission(auth, 'project:create');
    const parsed = createProjectSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: 'ValidationError', issues: parsed.error.issues });
      return;
    }
    const project = await createProject(db, auth.tenantId, {
      name: parsed.data.name,
      creatorId: auth.id,
      ...(parsed.data.access ? { access: parsed.data.access } : {}),
      ...(parsed.data.defaultRole ? { defaultRole: parsed.data.defaultRole } : {}),
    });
    await recordAudit(db, req, {
      tenantId: auth.tenantId,
      actor: { id: auth.id, email: auth.email },
      action: 'project.created',
      entityType: 'project',
      entityId: project.id,
      entityLabel: project.name,
      projectId: project.id,
      details: { access: project.access, defaultRole: project.defaultRole },
    });
    const role = 'owner' as const;
    res.status(201).json({ project: { ...project, role, permissions: projectPermissionsOf(role) } });
  });

  // Lista os projetos que o usuario pode ver, com o papel dele em cada um.
  router.get('/', async (req: Request, res: Response) => {
    const auth = currentUser(req);
    const list = await listProjectsForUser(db, auth);
    res.json({
      projects: list.map((project) => ({
        ...project,
        permissions: projectPermissionsOf(project.role),
      })),
    });
  });

  // Detalha um projeto (papel e permissoes do solicitante incluidos).
  router.get('/:projectId', async (req: Request<{ projectId: string }>, res: Response) => {
    const auth = currentUser(req);
    const { project, role, permissions } = await authorizeProject(
      db,
      auth,
      req.params.projectId,
      'project:read',
    );
    res.json({ project: { ...project, role, permissions } });
  });

  // Atualiza nome, visibilidade e papel implicito do projeto.
  router.patch('/:projectId', async (req: Request<{ projectId: string }>, res: Response) => {
    const auth = currentUser(req);
    const grant = await authorizeProject(db, auth, req.params.projectId, 'project:update');
    const parsed = updateProjectSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: 'ValidationError', issues: parsed.error.issues });
      return;
    }
    const patch: UpdateProjectPatch = {};
    if (parsed.data.name !== undefined) patch.name = parsed.data.name;
    if (parsed.data.access !== undefined) patch.access = parsed.data.access;
    if (parsed.data.defaultRole !== undefined) patch.defaultRole = parsed.data.defaultRole;

    const project = await updateProject(db, auth.tenantId, grant.project.id, patch);
    if (!project) {
      throw notFound('Projeto nao encontrado');
    }
    // So os campos que realmente mudaram entram no registro, com o valor anterior.
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const key of ['name', 'access', 'defaultRole'] as const) {
      if (patch[key] !== undefined && patch[key] !== grant.project[key]) {
        changes[key] = { from: grant.project[key], to: patch[key] };
      }
    }
    if (Object.keys(changes).length > 0) {
      await recordAudit(db, req, {
        tenantId: auth.tenantId,
        actor: { id: auth.id, email: auth.email },
        action: 'project.updated',
        entityType: 'project',
        entityId: project.id,
        entityLabel: project.name,
        projectId: project.id,
        details: { changes },
      });
    }
    res.json({ project: { ...project, role: grant.role, permissions: grant.permissions } });
  });

  // Remove um projeto (e seus desenhos, por cascade).
  router.delete('/:projectId', async (req: Request<{ projectId: string }>, res: Response) => {
    const auth = currentUser(req);
    const grant = await authorizeProject(db, auth, req.params.projectId, 'project:delete');
    const removed = await deleteProject(db, auth.tenantId, grant.project.id);
    if (!removed) {
      throw notFound('Projeto nao encontrado');
    }
    // Os arquivos de imagem que so os desenhos do projeto usavam deixam de ocupar espaco.
    await pruneOrphanAssets(db, auth.tenantId);
    await recordAudit(db, req, {
      tenantId: auth.tenantId,
      actor: { id: auth.id, email: auth.email },
      action: 'project.deleted',
      entityType: 'project',
      entityId: grant.project.id,
      entityLabel: grant.project.name,
      projectId: grant.project.id,
    });
    res.status(204).send();
  });

  // Auditoria do projeto (dono do projeto ou admin da empresa); somente leitura.
  router.get('/:projectId/audit', async (req: Request<{ projectId: string }>, res: Response) => {
    const auth = currentUser(req);
    const { project } = await authorizeProject(db, auth, req.params.projectId, 'audit:read');
    const query = parseAuditQuery(req, res);
    if (!query) return;
    await respondAuditPage(deps, auth.tenantId, query, filterFromQuery(query, project.id), res);
  });

  router.get('/:projectId/audit/export.csv', async (req: Request<{ projectId: string }>, res: Response) => {
    const auth = currentUser(req);
    const { project } = await authorizeProject(db, auth, req.params.projectId, 'audit:read');
    const query = parseAuditQuery(req, res);
    if (!query) return;
    await respondAuditCsv(deps, auth.tenantId, filterFromQuery(query, project.id), 'auditoria-projeto.csv', res);
  });

  // Membros explicitos do projeto, mais a visibilidade e o papel implicito.
  router.get('/:projectId/members', async (req: Request<{ projectId: string }>, res: Response) => {
    const auth = currentUser(req);
    const { project } = await authorizeProject(db, auth, req.params.projectId, 'member:read');
    const members = await listProjectMembers(db, auth.tenantId, project.id);
    res.json({ members, access: project.access, defaultRole: project.defaultRole });
  });

  // Inclui um usuario da empresa no projeto ou altera o papel dele.
  router.put(
    '/:projectId/members/:userId',
    async (req: Request<{ projectId: string; userId: string }>, res: Response) => {
      const auth = currentUser(req);
      const { project } = await authorizeProject(db, auth, req.params.projectId, 'member:manage');
      const parsed = memberRoleSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(422).json({ error: 'ValidationError', issues: parsed.error.issues });
        return;
      }
      const target = await findUserInTenant(db, auth.tenantId, req.params.userId);
      if (!target) {
        throw notFound('Usuario nao encontrado');
      }
      const previousRole = await findMemberRole(db, auth.tenantId, project.id, target.id);
      const member = await upsertProjectMember(
        db,
        auth.tenantId,
        project.id,
        target.id,
        parsed.data.role,
      );
      await recordAudit(db, req, {
        tenantId: auth.tenantId,
        actor: { id: auth.id, email: auth.email },
        action: 'project.member_set',
        entityType: 'user',
        entityId: target.id,
        entityLabel: target.email,
        projectId: project.id,
        details: { project: project.name, from: previousRole ?? null, to: member.role },
      });
      await deps.realtime?.refreshProject(auth.tenantId, project.id);
      res.json({
        member: {
          userId: target.id,
          email: target.email,
          tenantRole: target.role,
          role: member.role,
          createdAt: member.createdAt,
        },
      });
    },
  );

  // Remove um membro (ele volta ao papel implicito, se o projeto for da empresa).
  router.delete(
    '/:projectId/members/:userId',
    async (req: Request<{ projectId: string; userId: string }>, res: Response) => {
      const auth = currentUser(req);
      const { project } = await authorizeProject(db, auth, req.params.projectId, 'member:manage');
      const removed = await removeProjectMember(db, auth.tenantId, project.id, req.params.userId);
      if (!removed) {
        throw notFound('Membro nao encontrado');
      }
      const removedUser = await findUserInTenant(db, auth.tenantId, req.params.userId);
      await deps.realtime?.refreshProject(auth.tenantId, project.id);
      await recordAudit(db, req, {
        tenantId: auth.tenantId,
        actor: { id: auth.id, email: auth.email },
        action: 'project.member_removed',
        entityType: 'user',
        entityId: req.params.userId,
        ...(removedUser ? { entityLabel: removedUser.email } : {}),
        projectId: project.id,
        details: { project: project.name },
      });
      res.status(204).send();
    },
  );

  // Cria um desenho dentro do projeto.
  router.post(
    '/:projectId/drawings',
    async (req: Request<{ projectId: string }>, res: Response) => {
      const auth = currentUser(req);
      const { project } = await authorizeProject(db, auth, req.params.projectId, 'drawing:create');
      const parsed = createDrawingSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(422).json({ error: 'ValidationError', issues: parsed.error.issues });
        return;
      }
      const drawing = await createDrawing(db, auth.tenantId, {
        projectId: project.id,
        name: parsed.data.name,
        document: parsed.data.document ?? {},
      });
      await recordAudit(db, req, {
        tenantId: auth.tenantId,
        actor: { id: auth.id, email: auth.email },
        action: 'drawing.created',
        entityType: 'drawing',
        entityId: drawing.id,
        entityLabel: drawing.name,
        projectId: project.id,
        details: { project: project.name },
      });
      res.status(201).json({ drawing });
    },
  );

  // Lista os desenhos de um projeto (so metadados).
  router.get(
    '/:projectId/drawings',
    async (req: Request<{ projectId: string }>, res: Response) => {
      const auth = currentUser(req);
      const { project, role } = await authorizeProject(
        db,
        auth,
        req.params.projectId,
        'drawing:read',
      );
      const list = await listDrawingsMeta(db, auth.tenantId, project.id);
      res.json({ drawings: list, role });
    },
  );

  return router;
}
