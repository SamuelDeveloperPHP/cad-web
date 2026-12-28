import express from 'express';
import type { Request, Response, Router } from 'express';
import type { AppDeps } from '../../app.js';
import {
  createDiscipline,
  deleteDiscipline,
  filterTenantUserIds,
  listDisciplines,
  updateDiscipline,
  type DisciplineInput,
} from '../../repositories/disciplines.repo.js';
import { authorizeProject, currentUser } from '../rbac/access.js';
import { recordAudit } from '../audit/audit.service.js';
import { conflict, notFound } from '../../errors.js';
import { disciplineSchema } from './disciplines.schemas.js';
import { restrictionsOf } from './disciplines.service.js';

type ProjectParams = { projectId: string };
type DisciplineParams = { projectId: string; disciplineId: string };

/**
 * Disciplinas de um projeto. Montada em `/projects/:projectId/disciplines` (com os parametros do pai), sob o
 * router ja autenticado dos projetos, que tambem interpreta o corpo JSON.
 */
export function disciplineRoutes({ db, realtime }: AppDeps): Router {
  const router = express.Router({ mergeParams: true });

  const parse = async (req: Request, res: Response, tenantId: string): Promise<DisciplineInput | null> => {
    const parsed = disciplineSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: 'ValidationError', issues: parsed.error.issues });
      return null;
    }
    return {
      name: parsed.data.name,
      layers: [...new Set(parsed.data.layers)],
      // Usuarios de outra empresa sao ignorados.
      userIds: await filterTenantUserIds(db, tenantId, [...new Set(parsed.data.userIds)]),
    };
  };

  const ensureFreeName = async (tenantId: string, projectId: string, name: string, ownId?: string): Promise<void> => {
    const taken = (await listDisciplines(db, tenantId, projectId)).some(
      (discipline) => discipline.id !== ownId && discipline.name.toLowerCase() === name.toLowerCase(),
    );
    if (taken) {
      throw conflict('Ja existe uma disciplina com esse nome');
    }
  };

  // Lista as disciplinas e o que o solicitante nao pode alterar.
  router.get('/', async (req: Request<ProjectParams>, res: Response) => {
    const auth = currentUser(req);
    const { project, role } = await authorizeProject(db, auth, req.params.projectId, 'member:read');
    const disciplines = await listDisciplines(db, auth.tenantId, project.id);
    res.json({ disciplines, restrictions: restrictionsOf(disciplines, auth.id, role) });
  });

  router.post('/', async (req: Request<ProjectParams>, res: Response) => {
    const auth = currentUser(req);
    const { project } = await authorizeProject(db, auth, req.params.projectId, 'discipline:manage');
    const input = await parse(req as unknown as Request, res, auth.tenantId);
    if (!input) return;
    await ensureFreeName(auth.tenantId, project.id, input.name);
    const discipline = await createDiscipline(db, auth.tenantId, project.id, input);
    await recordAudit(db, req, {
      tenantId: auth.tenantId,
      actor: { id: auth.id, email: auth.email },
      action: 'discipline.created',
      entityType: 'project',
      entityId: discipline.id,
      entityLabel: discipline.name,
      projectId: project.id,
      details: { project: project.name, layers: discipline.layers, users: discipline.userIds.length },
    });
    await realtime?.refreshProject(auth.tenantId, project.id);
    res.status(201).json({ discipline });
  });

  router.put('/:disciplineId', async (req: Request<DisciplineParams>, res: Response) => {
    const auth = currentUser(req);
    const { project } = await authorizeProject(db, auth, req.params.projectId, 'discipline:manage');
    const input = await parse(req as unknown as Request, res, auth.tenantId);
    if (!input) return;
    await ensureFreeName(auth.tenantId, project.id, input.name, req.params.disciplineId);
    const discipline = await updateDiscipline(db, auth.tenantId, project.id, req.params.disciplineId, input);
    if (!discipline) {
      throw notFound('Disciplina nao encontrada');
    }
    await recordAudit(db, req, {
      tenantId: auth.tenantId,
      actor: { id: auth.id, email: auth.email },
      action: 'discipline.updated',
      entityType: 'project',
      entityId: discipline.id,
      entityLabel: discipline.name,
      projectId: project.id,
      details: { project: project.name, layers: discipline.layers, users: discipline.userIds.length },
    });
    await realtime?.refreshProject(auth.tenantId, project.id);
    res.json({ discipline });
  });

  router.delete('/:disciplineId', async (req: Request<DisciplineParams>, res: Response) => {
    const auth = currentUser(req);
    const { project } = await authorizeProject(db, auth, req.params.projectId, 'discipline:manage');
    const before = (await listDisciplines(db, auth.tenantId, project.id)).find(
      (discipline) => discipline.id === req.params.disciplineId,
    );
    if (!before || !(await deleteDiscipline(db, auth.tenantId, project.id, before.id))) {
      throw notFound('Disciplina nao encontrada');
    }
    await recordAudit(db, req, {
      tenantId: auth.tenantId,
      actor: { id: auth.id, email: auth.email },
      action: 'discipline.deleted',
      entityType: 'project',
      entityId: before.id,
      entityLabel: before.name,
      projectId: project.id,
      details: { project: project.name },
    });
    await realtime?.refreshProject(auth.tenantId, project.id);
    res.status(204).send();
  });

  return router;
}
