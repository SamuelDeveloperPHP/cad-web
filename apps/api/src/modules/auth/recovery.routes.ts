import express from 'express';
import type { Request, Response, Router } from 'express';
import type { AppDeps } from '../../app.js';
import {
  acceptInviteSchema,
  forgotPasswordSchema,
  lookupInviteSchema,
  resetPasswordSchema,
} from './recovery.schemas.js';
import { hashPassword, signToken } from './auth.service.js';
import { recordAudit } from '../audit/audit.service.js';
import { findUserByEmail, publicTenant, publicUser, findTenantById } from '../../repositories/users.repo.js';
import {
  acceptInvite,
  createUserToken,
  findActiveTokenByHash,
  findTenantName,
  latestResetRequestAt,
  resetPasswordWithToken,
  revokeResetTokensForUser,
} from '../../repositories/userTokens.repo.js';
import {
  RESET_THROTTLE_MS,
  RESET_TTL_MS,
  buildLink,
  generateToken,
  hashToken,
} from '../tokens/tokens.service.js';
import { resetMail } from '../mail/templates.js';
import { HttpError } from '../../errors.js';

// Resposta unica para link invalido, expirado, usado ou revogado (nao revela qual).
const invalidLink = () => new HttpError(400, 'InvalidToken', 'Link invalido ou expirado');

/**
 * Rotas publicas de convite e recuperacao de senha (montadas em `/auth`, com o mesmo
 * rate limit do login). Os tokens viajam no corpo (POST), nunca na URL, para nao cair em
 * logs de acesso; so o hash SHA-256 e guardado no banco.
 */
export function recoveryRoutes({ db, jwtSecret, mailer, appUrl }: AppDeps): Router {
  const router = express.Router();
  router.use(express.json({ limit: '16kb' }));

  // Mostra a quem abriu o link do convite o e-mail, a empresa e o papel.
  router.post('/invitations/lookup', async (req: Request, res: Response) => {
    const parsed = lookupInviteSchema.safeParse(req.body);
    if (!parsed.success) throw invalidLink();
    const invite = await findActiveTokenByHash(db, 'invite', hashToken(parsed.data.token));
    if (!invite) throw invalidLink();
    res.json({
      invitation: {
        email: invite.email,
        role: invite.role ?? 'member',
        tenantName: (await findTenantName(db, invite.tenantId)) ?? '',
        expiresAt: invite.expiresAt,
      },
    });
  });

  // Aceita o convite: cria o usuario com a senha escolhida e ja o autentica.
  router.post('/invitations/accept', async (req: Request, res: Response) => {
    const parsed = acceptInviteSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: 'ValidationError', issues: parsed.error.issues });
      return;
    }
    const result = await acceptInvite(db, hashToken(parsed.data.token), await hashPassword(parsed.data.password));
    if (!result.ok) {
      if (result.reason === 'email_taken') {
        throw new HttpError(409, 'Conflict', 'Ja existe um usuario com esse e-mail');
      }
      throw invalidLink();
    }
    const { user, tenantId } = result;
    const tenant = await findTenantById(db, tenantId);
    await recordAudit(db, req, {
      tenantId,
      actor: { id: user.id, email: user.email },
      action: 'invite.accepted',
      entityType: 'user',
      entityId: user.id,
      entityLabel: user.email,
      details: { role: user.role },
    });
    const token = await signToken({ sub: user.id, tid: tenantId, role: user.role }, jwtSecret);
    res.status(201).json({ token, user: publicUser(user), tenant: tenant ? publicTenant(tenant) : null });
  });

  // Pede o link de redefinicao. A resposta e sempre a mesma, exista a conta ou nao.
  router.post('/forgot-password', async (req: Request, res: Response) => {
    const parsed = forgotPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: 'ValidationError', issues: parsed.error.issues });
      return;
    }
    const user = await findUserByEmail(db, parsed.data.email);
    if (user) {
      const last = await latestResetRequestAt(db, user.id);
      // Dois pedidos em menos de um minuto: o segundo e ignorado (evita inundar a caixa).
      if (!last || Date.now() - last.getTime() > RESET_THROTTLE_MS) {
        await revokeResetTokensForUser(db, user.id);
        const { token, hash } = generateToken();
        await createUserToken(db, {
          tenantId: user.tenantId,
          purpose: 'reset',
          email: user.email,
          userId: user.id,
          role: null,
          invitedBy: null,
          tokenHash: hash,
          expiresAt: new Date(Date.now() + RESET_TTL_MS),
        });
        await recordAudit(db, req, {
          tenantId: user.tenantId,
          actor: { id: user.id, email: user.email },
          action: 'auth.password_reset_requested',
          entityType: 'user',
          entityId: user.id,
          entityLabel: user.email,
        });
        // Envia sem esperar: o tempo da resposta nao revela se a conta existe.
        const log = (req as Request & { log?: { error(o: unknown, m?: string): void } }).log;
        void mailer
          .send(resetMail({ to: user.email, link: buildLink(appUrl, 'reset', token), expiresInMinutes: RESET_TTL_MS / 60_000 }))
          .catch((error: unknown) => log?.error({ err: error }, 'Falha ao enviar o e-mail de redefinicao'));
      }
    }
    res.status(202).json({
      message: 'Se o e-mail estiver cadastrado, enviaremos um link para redefinir a senha.',
    });
  });

  // Conclui a redefinicao: troca a senha e encerra as sessoes antigas.
  router.post('/reset-password', async (req: Request, res: Response) => {
    const parsed = resetPasswordSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: 'ValidationError', issues: parsed.error.issues });
      return;
    }
    const result = await resetPasswordWithToken(
      db,
      hashToken(parsed.data.token),
      await hashPassword(parsed.data.password),
    );
    if (!result.ok) throw invalidLink();
    await recordAudit(db, req, {
      tenantId: result.user.tenantId,
      actor: { id: result.user.id, email: result.user.email },
      action: 'auth.password_reset_completed',
      entityType: 'user',
      entityId: result.user.id,
      entityLabel: result.user.email,
    });
    res.status(204).send();
  });

  return router;
}
