import express from 'express';
import type { Request, Response, Router } from 'express';
import type { AppDeps } from '../../app.js';
import { createInvitationSchema } from './invitations.schemas.js';
import { recordAudit } from '../audit/audit.service.js';
import { currentUser, requireTenantPermission, type AuthUser } from '../rbac/access.js';
import { conflict, notFound } from '../../errors.js';
import { findTenantById, findUserByEmail } from '../../repositories/users.repo.js';
import {
  createUserToken,
  findPendingInvite,
  listPendingInvites,
  revokePendingInvitesForEmail,
  revokeToken,
} from '../../repositories/userTokens.repo.js';
import { INVITE_TTL_MS, buildLink, generateToken } from '../tokens/tokens.service.js';
import { inviteMail } from '../mail/templates.js';
import { tenantRoleLabelPt } from '../mail/labels.js';

/**
 * Convites por e-mail (so admin, `user:manage`). Montada em `/users/invitations`, sob um
 * router autenticado. O convidado nao existe como usuario ate aceitar o link; o token
 * nunca volta na resposta (so no e-mail), exceto no modo de desenvolvimento sem SMTP.
 */
export function invitationRoutes({ db, mailer, appUrl }: AppDeps): Router {
  const router = express.Router();
  router.use(express.json({ limit: '16kb' }));
  const isProduction = process.env.NODE_ENV === 'production';

  // Cria um token novo, envia o e-mail e devolve o resultado do envio.
  async function issue(
    req: Request,
    auth: AuthUser,
    email: string,
    role: string,
  ): Promise<{ invitation: Awaited<ReturnType<typeof createUserToken>>; emailSent: boolean; devLink?: string }> {
    // Um novo convite para o mesmo e-mail substitui o anterior (o link antigo morre).
    await revokePendingInvitesForEmail(db, auth.tenantId, email);
    const { token, hash } = generateToken();
    const invitation = await createUserToken(db, {
      tenantId: auth.tenantId,
      purpose: 'invite',
      email,
      userId: null,
      role,
      invitedBy: auth.id,
      tokenHash: hash,
      expiresAt: new Date(Date.now() + INVITE_TTL_MS),
    });
    const link = buildLink(appUrl, 'invite', token);
    const tenant = await findTenantById(db, auth.tenantId);
    let emailSent = true;
    try {
      await mailer.send(
        inviteMail({
          to: email,
          tenantName: tenant?.name ?? 'sua empresa',
          inviterEmail: auth.email,
          roleLabel: tenantRoleLabelPt(role),
          link,
          expiresInDays: INVITE_TTL_MS / 86_400_000,
        }),
      );
    } catch (error) {
      emailSent = false;
      (req as Request & { log?: { error(o: unknown, m?: string): void } }).log?.error(
        { err: error },
        'Falha ao enviar o e-mail de convite',
      );
    }
    // Sem SMTP em desenvolvimento, o link volta na resposta para poder ser usado.
    const exposeLink = mailer.kind !== 'smtp' && !isProduction;
    return { invitation, emailSent, ...(exposeLink ? { devLink: link } : {}) };
  }

  const present = (row: { id: string; email: string; role: string | null; expiresAt: Date; createdAt: Date }) => ({
    id: row.id,
    email: row.email,
    role: row.role ?? 'member',
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
  });

  router.get('/', async (req: Request, res: Response) => {
    const auth = currentUser(req);
    requireTenantPermission(auth, 'user:manage');
    const now = Date.now();
    const list = await listPendingInvites(db, auth.tenantId);
    res.json({
      invitations: list.map((invite) => ({
        ...invite,
        expired: invite.expiresAt.getTime() <= now,
      })),
    });
  });

  router.post('/', async (req: Request, res: Response) => {
    const auth = currentUser(req);
    requireTenantPermission(auth, 'user:manage');
    const parsed = createInvitationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: 'ValidationError', issues: parsed.error.issues });
      return;
    }
    if (await findUserByEmail(db, parsed.data.email)) {
      throw conflict('Ja existe um usuario com esse e-mail');
    }
    const result = await issue(req, auth, parsed.data.email, parsed.data.role);
    await recordAudit(db, req, {
      tenantId: auth.tenantId,
      actor: { id: auth.id, email: auth.email },
      action: 'invite.created',
      entityType: 'invitation',
      entityId: result.invitation.id,
      entityLabel: parsed.data.email,
      details: { role: parsed.data.role, emailSent: result.emailSent },
    });
    res.status(201).json({
      invitation: present(result.invitation),
      emailSent: result.emailSent,
      ...(result.devLink ? { devLink: result.devLink } : {}),
    });
  });

  // Reenvia: o link anterior deixa de valer e a validade recomeca.
  router.post('/:invitationId/resend', async (req: Request<{ invitationId: string }>, res: Response) => {
    const auth = currentUser(req);
    requireTenantPermission(auth, 'user:manage');
    const previous = await findPendingInvite(db, auth.tenantId, req.params.invitationId);
    if (!previous) {
      throw notFound('Convite nao encontrado');
    }
    if (await findUserByEmail(db, previous.email)) {
      throw conflict('Ja existe um usuario com esse e-mail');
    }
    const result = await issue(req, auth, previous.email, previous.role ?? 'member');
    await recordAudit(db, req, {
      tenantId: auth.tenantId,
      actor: { id: auth.id, email: auth.email },
      action: 'invite.resent',
      entityType: 'invitation',
      entityId: result.invitation.id,
      entityLabel: previous.email,
      details: { role: previous.role, emailSent: result.emailSent },
    });
    res.json({
      invitation: present(result.invitation),
      emailSent: result.emailSent,
      ...(result.devLink ? { devLink: result.devLink } : {}),
    });
  });

  router.delete('/:invitationId', async (req: Request<{ invitationId: string }>, res: Response) => {
    const auth = currentUser(req);
    requireTenantPermission(auth, 'user:manage');
    const invite = await findPendingInvite(db, auth.tenantId, req.params.invitationId);
    if (!invite) {
      throw notFound('Convite nao encontrado');
    }
    await revokeToken(db, auth.tenantId, invite.id);
    await recordAudit(db, req, {
      tenantId: auth.tenantId,
      actor: { id: auth.id, email: auth.email },
      action: 'invite.revoked',
      entityType: 'invitation',
      entityId: invite.id,
      entityLabel: invite.email,
    });
    res.status(204).send();
  });

  return router;
}
