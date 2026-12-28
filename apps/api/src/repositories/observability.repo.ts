import { and, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { AppDatabase } from '../db/client.js';
import { backupRuns, errorEvents } from '../db/schema.js';

export type ErrorEventRow = typeof errorEvents.$inferSelect;
export type BackupRunRow = typeof backupRuns.$inferSelect;

type NewError = Pick<ErrorEventRow, 'fingerprint' | 'source' | 'name' | 'message' | 'stack' | 'context'>;

/** Grava ou soma a ocorrência; `isNew` marca erro inédito ou que voltou depois de resolvido. */
export async function recordErrorEvent(
  db: AppDatabase,
  input: NewError,
  limits: Readonly<{ maxEvents: number; retentionDays: number }>,
): Promise<{ event: ErrorEventRow; isNew: boolean }> {
  const [previous] = await db
    .select({ resolvedAt: errorEvents.resolvedAt })
    .from(errorEvents)
    .where(eq(errorEvents.fingerprint, input.fingerprint));

  const [event] = await db
    .insert(errorEvents)
    .values(input)
    .onConflictDoUpdate({
      target: errorEvents.fingerprint,
      set: {
        count: sql`${errorEvents.count} + 1`,
        lastSeen: new Date(),
        message: input.message,
        context: input.context,
        resolvedAt: null,
      },
    })
    .returning();

  if (previous === undefined) {
    // A limpeza só roda quando entra um erro inédito: não pesa nas repetições.
    await db.delete(errorEvents).where(lt(errorEvents.lastSeen, new Date(Date.now() - limits.retentionDays * 86_400_000)));
    const excess = await db
      .select({ id: errorEvents.id })
      .from(errorEvents)
      .orderBy(desc(errorEvents.lastSeen), desc(errorEvents.id))
      .offset(limits.maxEvents);

    if (excess.length > 0) {
      await db.delete(errorEvents).where(
        inArray(
          errorEvents.id,
          excess.map((row) => row.id),
        ),
      );
    }
  }

  return { event: event!, isNew: previous === undefined || previous.resolvedAt !== null };
}

export async function listErrorEvents(db: AppDatabase, options: Readonly<{ includeResolved: boolean; limit: number }>): Promise<ErrorEventRow[]> {
  return db
    .select()
    .from(errorEvents)
    .where(options.includeResolved ? undefined : and(isNull(errorEvents.resolvedAt)))
    .orderBy(desc(errorEvents.lastSeen))
    .limit(options.limit);
}

export async function resolveErrorEvent(db: AppDatabase, id: string): Promise<boolean> {
  const rows = await db.update(errorEvents).set({ resolvedAt: new Date() }).where(eq(errorEvents.id, id)).returning({ id: errorEvents.id });
  return rows.length > 0;
}

export async function listBackupRuns(db: AppDatabase, limit: number): Promise<BackupRunRow[]> {
  return db.select().from(backupRuns).orderBy(desc(backupRuns.finishedAt)).limit(limit);
}

export async function lastSuccessfulBackup(db: AppDatabase): Promise<BackupRunRow | null> {
  const [row] = await db.select().from(backupRuns).where(eq(backupRuns.status, 'success')).orderBy(desc(backupRuns.finishedAt)).limit(1);
  return row ?? null;
}
