import express from 'express';
import type { Request, Response, Router } from 'express';
import type { AppDeps } from '../../app.js';
import { hashPassword, verifyPassword } from '../auth/auth.service.js';
import { changePasswordSchema } from '../users/users.schemas.js';
import { recordAudit } from '../audit/audit.service.js';
import { currentUser } from '../rbac/access.js';
import { notFound } from '../../errors.js';
import {
  findTenantById,
  findUserById,
  publicTenant,
  publicUser,
  updateUserGuarded,
} from '../../repositories/users.repo.js';

/**
 * Monta as rotas da conta autenticada: /me e /me/password. Deve ser montada sob um
 * router ja autenticado (a autenticacao e aplicada uma vez no app).
 */
export function accountRoutes({ db }: AppDeps): Router {
  const router = express.Router();

  // Devolve o usuario autenticado e a empresa dele.
  router.get('/me', async (req: Request, res: Response) => {
    const auth = currentUser(req);

    const user = await findUserById(db, auth.id);
    if (!user) {
      throw notFound('Usuario nao encontrado');
    }

    const tenant = await findTenantById(db, user.tenantId);
    res.json({ user: publicUser(user), tenant: tenant ? publicTenant(tenant) : null });
  });

  // Troca a propria senha (exige a senha atual).
  router.patch('/me/password', express.json({ limit: '64kb' }), async (req: Request, res: Response) => {
    const auth = currentUser(req);
    const parsed = changePasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: 'ValidationError', issues: parsed.error.issues });
      return;
    }
    const user = await findUserById(db, auth.id);
    if (!user || !(await verifyPassword(parsed.data.currentPassword, user.passwordHash))) {
      res.status(401).json({ error: 'Unauthorized', message: 'Senha atual incorreta' });
      return;
    }
    const result = await updateUserGuarded(db, auth.tenantId, auth.id, {
      passwordHash: await hashPassword(parsed.data.newPassword),
    });
    if (!result.ok) {
      throw notFound('Usuario nao encontrado');
    }
    await recordAudit(db, req, {
      tenantId: auth.tenantId,
      actor: { id: auth.id, email: auth.email },
      action: 'account.password_changed',
      entityType: 'user',
      entityId: auth.id,
      entityLabel: auth.email,
    });
    res.status(204).send();
  });

  return router;
}
