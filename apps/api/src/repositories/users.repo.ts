import { and, eq, sql } from 'drizzle-orm';
import type { AppDatabase } from '../db/client.js';
import { tenants, users, type Tenant, type User } from '../db/schema.js';

/** Dados de entrada para criar a empresa e seu usuario administrador. */
export interface CreateTenantInput {
  tenantName: string;
  email: string;
  passwordHash: string;
}

/** Cria a empresa e o usuario admin em uma unica transacao. */
export async function createTenantWithAdmin(
  db: AppDatabase,
  input: CreateTenantInput,
): Promise<{ tenant: Tenant; user: User }> {
  return db.transaction(async (tx) => {
    const [tenant] = await tx.insert(tenants).values({ name: input.tenantName }).returning();
    if (!tenant) {
      throw new Error('Falha ao criar a empresa');
    }

    const [user] = await tx
      .insert(users)
      .values({
        tenantId: tenant.id,
        email: input.email,
        passwordHash: input.passwordHash,
        role: 'admin',
      })
      .returning();
    if (!user) {
      throw new Error('Falha ao criar o usuario');
    }

    return { tenant, user };
  });
}

/** Busca um usuario pelo e-mail (unico globalmente nesta fatia). */
export async function findUserByEmail(db: AppDatabase, email: string): Promise<User | undefined> {
  // Sem diferenciar maiusculas: "Ana@x.com" e "ana@x.com" sao a mesma conta.
  const rows = await db.select().from(users).where(sql`lower(${users.email}) = lower(${email})`).limit(1);
  return rows[0];
}

/** Busca um usuario pelo id. */
export async function findUserById(db: AppDatabase, id: string): Promise<User | undefined> {
  const rows = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return rows[0];
}

/** Busca uma empresa pelo id. */
export async function findTenantById(db: AppDatabase, id: string): Promise<Tenant | undefined> {
  const rows = await db.select().from(tenants).where(eq(tenants.id, id)).limit(1);
  return rows[0];
}

/** Lista os usuarios de uma empresa (isolado por tenant_id). */
export async function listUsersInTenant(db: AppDatabase, tenantId: string): Promise<User[]> {
  return db.select().from(users).where(eq(users.tenantId, tenantId));
}

/** Projecao publica de um usuario, sem expor o hash da senha. */
export function publicUser(user: User): {
  id: string;
  email: string;
  role: string;
  tenantId: string;
  createdAt: Date;
} {
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    tenantId: user.tenantId,
    createdAt: user.createdAt,
  };
}

/** Projecao publica de uma empresa. */
export function publicTenant(tenant: Tenant): { id: string; name: string; createdAt: Date } {
  return { id: tenant.id, name: tenant.name, createdAt: tenant.createdAt };
}

/** Dados de entrada para criar um usuario em uma empresa existente. */
export interface CreateUserInput {
  tenantId: string;
  email: string;
  passwordHash: string;
  role: string;
}

/** Cria um usuario na empresa. */
export async function createUser(db: AppDatabase, input: CreateUserInput): Promise<User> {
  const [row] = await db.insert(users).values(input).returning();
  if (!row) {
    throw new Error('Falha ao criar o usuario');
  }
  return row;
}

/** Busca um usuario da empresa pelo id (isolado por tenant). */
export async function findUserInTenant(
  db: AppDatabase,
  tenantId: string,
  id: string,
): Promise<User | undefined> {
  const rows = await db
    .select()
    .from(users)
    .where(and(eq(users.id, id), eq(users.tenantId, tenantId)))
    .limit(1);
  return rows[0];
}

/** Resultado de uma alteracao que pode ser barrada pela regra do ultimo admin. */
export type GuardedResult<T> = { ok: true; value: T } | { ok: false; reason: 'not_found' | 'last_admin' };

async function countAdmins(
  tx: Pick<AppDatabase, 'select'>,
  tenantId: string,
): Promise<number> {
  const rows = await tx
    .select({ total: sql<number>`count(*)::int` })
    .from(users)
    .where(and(eq(users.tenantId, tenantId), eq(users.role, 'admin')));
  return rows[0]?.total ?? 0;
}

/**
 * Altera papel e/ou senha de um usuario da empresa. Nunca deixa a empresa sem
 * administrador: rebaixar o ultimo admin e recusado.
 */
export async function updateUserGuarded(
  db: AppDatabase,
  tenantId: string,
  id: string,
  patch: { role?: string; passwordHash?: string; sessionsValidFrom?: Date },
): Promise<GuardedResult<User>> {
  return db.transaction(async (tx) => {
    const target = (
      await tx
        .select()
        .from(users)
        .where(and(eq(users.id, id), eq(users.tenantId, tenantId)))
        .limit(1)
    )[0];
    if (!target) {
      return { ok: false, reason: 'not_found' } as const;
    }
    if (
      patch.role !== undefined &&
      patch.role !== 'admin' &&
      target.role === 'admin' &&
      (await countAdmins(tx, tenantId)) <= 1
    ) {
      return { ok: false, reason: 'last_admin' } as const;
    }
    const [row] = await tx
      .update(users)
      .set(patch)
      .where(and(eq(users.id, id), eq(users.tenantId, tenantId)))
      .returning();
    if (!row) {
      return { ok: false, reason: 'not_found' } as const;
    }
    return { ok: true, value: row } as const;
  });
}

/** Remove um usuario da empresa, exceto o ultimo administrador. */
export async function deleteUserGuarded(
  db: AppDatabase,
  tenantId: string,
  id: string,
): Promise<GuardedResult<true>> {
  return db.transaction(async (tx) => {
    const target = (
      await tx
        .select()
        .from(users)
        .where(and(eq(users.id, id), eq(users.tenantId, tenantId)))
        .limit(1)
    )[0];
    if (!target) {
      return { ok: false, reason: 'not_found' } as const;
    }
    if (target.role === 'admin' && (await countAdmins(tx, tenantId)) <= 1) {
      return { ok: false, reason: 'last_admin' } as const;
    }
    await tx.delete(users).where(and(eq(users.id, id), eq(users.tenantId, tenantId)));
    return { ok: true, value: true } as const;
  });
}
