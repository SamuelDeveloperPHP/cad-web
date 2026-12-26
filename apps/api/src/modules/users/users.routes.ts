import express from 'express';
import type { Request, Response, Router } from 'express';
import type { AppDeps } from '../../app.js';
import { createUserSchema, updateUserSchema } from './users.schemas.js';
import { hashPassword } from '../auth/auth.service.js';
import {
  createUser,
  deleteUserGuarded,
  findUserByEmail,
  findUserInTenant,
  listUsersInTenant,
  publicUser,
  updateUserGuarded,
} from '../../repositories/users.repo.js';
import { recordAudit } from '../audit/audit.service.js';
import { currentUser, requireTenantPermission } from '../rbac/access.js';
import { conflict, notFound } from '../../errors.js';

/**
 * Gestao de usuarios da empresa. Listar e liberado a todos os papeis; criar,
 * alterar papel/senha e remover exigem `user:manage` (admin). Montada em `/users`
 * sob um router ja autenticado; sempre isolada por tenant.
 */
export function userRoutes({ db }: AppDeps): Router {
  const router = express.Router();
  router.use(express.json({ limit: '64kb' }));

  router.get('/', async (req: Request, res: Response) => {
    const auth = currentUser(req);
    requireTenantPermission(auth, 'user:read');
    const list = await listUsersInTenant(db, auth.tenantId);
    res.json({ users: list.map(publicUser) });
  });

  // O administrador cadastra um usuario na propria empresa.
  router.post('/', async (req: Request, res: Response) => {
    const auth = currentUser(req);
    requireTenantPermission(auth, 'user:manage');
    const parsed = createUserSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: 'ValidationError', issues: parsed.error.issues });
      return;
    }
    if (await findUserByEmail(db, parsed.data.email)) {
      throw conflict('E-mail ja cadastrado');
    }
    const user = await createUser(db, {
      tenantId: auth.tenantId,
      email: parsed.data.email,
      passwordHash: await hashPassword(parsed.data.password),
      role: parsed.data.role,
    });
    await recordAudit(db, req, {
      tenantId: auth.tenantId,
      actor: { id: auth.id, email: auth.email },
      action: 'user.created',
      entityType: 'user',
      entityId: user.id,
      entityLabel: user.email,
      details: { role: user.role },
    });
    res.status(201).json({ user: publicUser(user) });
  });

  // Altera o papel e/ou redefine a senha; nunca deixa a empresa sem admin.
  router.patch('/:userId', async (req: Request<{ userId: string }>, res: Response) => {
    const auth = currentUser(req);
    requireTenantPermission(auth, 'user:manage');
    const parsed = updateUserSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: 'ValidationError', issues: parsed.error.issues });
      return;
    }
    const patch: { role?: string; passwordHash?: string; sessionsValidFrom?: Date } = {};
    if (parsed.data.role !== undefined) patch.role = parsed.data.role;
    if (parsed.data.password !== undefined) {
      patch.passwordHash = await hashPassword(parsed.data.password);
      // A senha foi redefinida pelo admin: sessoes abertas com a senha antiga caem.
      patch.sessionsValidFrom = new Date();
    }
    // Papel anterior, para constar no registro da mudanca.
    const before = await findUserInTenant(db, auth.tenantId, req.params.userId);
    const result = await updateUserGuarded(db, auth.tenantId, req.params.userId, patch);
    if (!result.ok) {
      throw result.reason === 'not_found'
        ? notFound('Usuario nao encontrado')
        : conflict('A empresa precisa ter ao menos um administrador');
    }
    const actor = { id: auth.id, email: auth.email };
    const target = { entityType: 'user', entityId: result.value.id, entityLabel: result.value.email };
    if (patch.role !== undefined && before?.role !== patch.role) {
      await recordAudit(db, req, {
        tenantId: auth.tenantId,
        actor,
        action: 'user.role_changed',
        ...target,
        details: { from: before?.role ?? null, to: patch.role },
      });
    }
    if (patch.passwordHash !== undefined) {
      await recordAudit(db, req, { tenantId: auth.tenantId, actor, action: 'user.password_reset', ...target });
    }
    res.json({ user: publicUser(result.value) });
  });

  // Remove um usuario (seus commits ficam, sem autor; as participacoes em projetos saem).
  router.delete('/:userId', async (req: Request<{ userId: string }>, res: Response) => {
    const auth = currentUser(req);
    requireTenantPermission(auth, 'user:manage');
    const removedUser = await findUserInTenant(db, auth.tenantId, req.params.userId);
    const result = await deleteUserGuarded(db, auth.tenantId, req.params.userId);
    if (!result.ok) {
      throw result.reason === 'not_found'
        ? notFound('Usuario nao encontrado')
        : conflict('A empresa precisa ter ao menos um administrador');
    }
    await recordAudit(db, req, {
      tenantId: auth.tenantId,
      actor: { id: auth.id, email: auth.email },
      action: 'user.deleted',
      entityType: 'user',
      entityId: req.params.userId,
      ...(removedUser ? { entityLabel: removedUser.email, details: { role: removedUser.role } } : {}),
    });
    res.status(204).send();
  });

  return router;
}
