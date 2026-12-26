import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import type { AppDatabase } from '../db/client.js';
import { tenants, userTokens, users, type User, type UserToken } from '../db/schema.js';

export type NewUserToken = Omit<UserToken, 'id' | 'createdAt' | 'usedAt' | 'revokedAt'>;

export async function createUserToken(db: AppDatabase, input: NewUserToken): Promise<UserToken> {
  const [row] = await db.insert(userTokens).values(input).returning();
  if (!row) {
    throw new Error('Falha ao criar o token');
  }
  return row;
}

/** Convite pendente (nao usado nem revogado) com quem convidou; expirado continua listado. */
export interface PendingInvite {
  id: string;
  email: string;
  role: string;
  invitedByEmail: string | null;
  expiresAt: Date;
  createdAt: Date;
}

export async function listPendingInvites(db: AppDatabase, tenantId: string): Promise<PendingInvite[]> {
  const rows = await db
    .select({
      id: userTokens.id,
      email: userTokens.email,
      role: userTokens.role,
      invitedByEmail: users.email,
      expiresAt: userTokens.expiresAt,
      createdAt: userTokens.createdAt,
    })
    .from(userTokens)
    .leftJoin(users, eq(users.id, userTokens.invitedBy))
    .where(
      and(
        eq(userTokens.tenantId, tenantId),
        eq(userTokens.purpose, 'invite'),
        isNull(userTokens.usedAt),
        isNull(userTokens.revokedAt),
      ),
    )
    .orderBy(desc(userTokens.createdAt));
  return rows.map((row) => ({ ...row, role: row.role ?? 'member' }));
}

/** Convite pendente da empresa pelo id (ainda nao usado nem revogado). */
export async function findPendingInvite(
  db: AppDatabase,
  tenantId: string,
  id: string,
): Promise<UserToken | undefined> {
  const rows = await db
    .select()
    .from(userTokens)
    .where(
      and(
        eq(userTokens.id, id),
        eq(userTokens.tenantId, tenantId),
        eq(userTokens.purpose, 'invite'),
        isNull(userTokens.usedAt),
        isNull(userTokens.revokedAt),
      ),
    )
    .limit(1);
  return rows[0];
}

/** Revoga os convites pendentes de um e-mail na empresa (um novo convite substitui o anterior). */
export async function revokePendingInvitesForEmail(
  db: AppDatabase,
  tenantId: string,
  email: string,
): Promise<void> {
  await db
    .update(userTokens)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(userTokens.tenantId, tenantId),
        eq(userTokens.purpose, 'invite'),
        eq(userTokens.email, email),
        isNull(userTokens.usedAt),
        isNull(userTokens.revokedAt),
      ),
    );
}

export async function revokeToken(db: AppDatabase, tenantId: string, id: string): Promise<void> {
  await db
    .update(userTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(userTokens.id, id), eq(userTokens.tenantId, tenantId), isNull(userTokens.revokedAt)));
}

/** Token valido: do tipo certo, nao usado, nao revogado e dentro da validade. */
export async function findActiveTokenByHash(
  db: AppDatabase,
  purpose: 'invite' | 'reset',
  hash: string,
): Promise<UserToken | undefined> {
  const rows = await db
    .select()
    .from(userTokens)
    .where(
      and(
        eq(userTokens.tokenHash, hash),
        eq(userTokens.purpose, purpose),
        isNull(userTokens.usedAt),
        isNull(userTokens.revokedAt),
        gt(userTokens.expiresAt, new Date()),
      ),
    )
    .limit(1);
  return rows[0];
}

/** Nome da empresa de um convite (para mostrar na tela de aceite). */
export async function findTenantName(db: AppDatabase, tenantId: string): Promise<string | undefined> {
  const rows = await db.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
  return rows[0]?.name;
}

/** Revoga os pedidos de redefinicao em aberto de um usuario. */
export async function revokeResetTokensForUser(db: AppDatabase, userId: string): Promise<void> {
  await db
    .update(userTokens)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(userTokens.userId, userId),
        eq(userTokens.purpose, 'reset'),
        isNull(userTokens.usedAt),
        isNull(userTokens.revokedAt),
      ),
    );
}

/** Quando foi o pedido de redefinicao mais recente do usuario (para limitar a frequencia). */
export async function latestResetRequestAt(db: AppDatabase, userId: string): Promise<Date | undefined> {
  const rows = await db
    .select({ createdAt: userTokens.createdAt })
    .from(userTokens)
    .where(and(eq(userTokens.userId, userId), eq(userTokens.purpose, 'reset')))
    .orderBy(desc(userTokens.createdAt))
    .limit(1);
  return rows[0]?.createdAt;
}

/** Sinaliza, dentro da transacao do aceite, que o e-mail ja virou usuario (desfaz tudo). */
class EmailTakenError extends Error {}

export type AcceptInviteResult =
  | { ok: true; user: User; tenantId: string }
  | { ok: false; reason: 'invalid' | 'email_taken' };

/**
 * Aceita um convite numa transacao: consome o token (uma unica vez, mesmo com dois
 * cliques simultaneos) e cria o usuario com o papel do convite.
 */
export async function acceptInvite(
  db: AppDatabase,
  hash: string,
  passwordHash: string,
): Promise<AcceptInviteResult> {
  return db.transaction(async (tx) => {
    const [consumed] = await tx
      .update(userTokens)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(userTokens.tokenHash, hash),
          eq(userTokens.purpose, 'invite'),
          isNull(userTokens.usedAt),
          isNull(userTokens.revokedAt),
          gt(userTokens.expiresAt, new Date()),
        ),
      )
      .returning();
    if (!consumed) {
      return { ok: false, reason: 'invalid' } as const;
    }
    const existing = await tx
      .select({ id: users.id })
      .from(users)
      .where(sql`lower(${users.email}) = lower(${consumed.email})`)
      .limit(1);
    if (existing[0]) {
      // Desfaz o consumo: o convite fica pendente para o admin revogar ou reenviar.
      throw new EmailTakenError();
    }
    const [user] = await tx
      .insert(users)
      .values({
        tenantId: consumed.tenantId,
        email: consumed.email,
        passwordHash,
        role: consumed.role ?? 'member',
      })
      .returning();
    if (!user) {
      throw new Error('Falha ao criar o usuario');
    }
    return { ok: true, user, tenantId: consumed.tenantId } as const;
  }).catch((error: unknown) => {
    if (error instanceof EmailTakenError) {
      return { ok: false, reason: 'email_taken' } as const;
    }
    throw error;
  });
}

export type ResetPasswordResult = { ok: true; user: User } | { ok: false };

/**
 * Conclui a redefinicao de senha numa transacao: consome o token, troca a senha, encerra
 * as sessoes antigas (`sessions_valid_from`) e revoga os demais pedidos em aberto.
 */
export async function resetPasswordWithToken(
  db: AppDatabase,
  hash: string,
  passwordHash: string,
): Promise<ResetPasswordResult> {
  return db.transaction(async (tx) => {
    const now = new Date();
    const [consumed] = await tx
      .update(userTokens)
      .set({ usedAt: now })
      .where(
        and(
          eq(userTokens.tokenHash, hash),
          eq(userTokens.purpose, 'reset'),
          isNull(userTokens.usedAt),
          isNull(userTokens.revokedAt),
          gt(userTokens.expiresAt, now),
        ),
      )
      .returning();
    if (!consumed || !consumed.userId) {
      return { ok: false } as const;
    }
    const [user] = await tx
      .update(users)
      .set({ passwordHash, sessionsValidFrom: now })
      .where(eq(users.id, consumed.userId))
      .returning();
    if (!user) {
      return { ok: false } as const;
    }
    await tx
      .update(userTokens)
      .set({ revokedAt: now })
      .where(
        and(
          eq(userTokens.userId, user.id),
          eq(userTokens.purpose, 'reset'),
          isNull(userTokens.usedAt),
          isNull(userTokens.revokedAt),
        ),
      );
    return { ok: true, user } as const;
  });
}
