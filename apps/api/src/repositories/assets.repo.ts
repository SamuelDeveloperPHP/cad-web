import { and, eq, sql } from 'drizzle-orm';
import type { AppDatabase } from '../db/client.js';
import { assets, drawingAssets } from '../db/schema.js';

/** Dados de um arquivo guardado (sem os bytes). */
export interface AssetMeta {
  hash: string;
  format: string;
  byteSize: number;
}

export interface SaveAssetInput {
  tenantId: string;
  drawingId: string;
  userId: string;
  hash: string;
  format: string;
  data: Buffer;
  /** Limite de bytes guardados por empresa; 0 ou ausente = sem limite. */
  tenantQuotaBytes?: number;
}

export type SaveAssetResult =
  | { status: 'quota_exceeded'; used: number; quota: number }
  | { status: 'saved'; asset: AssetMeta; /** O arquivo era novo na empresa. */ stored: boolean; /** O desenho ainda nao o usava. */ linked: boolean };

/**
 * Guarda o arquivo (uma vez por empresa e hash) e o associa ao desenho. Repetir o envio e' inofensivo: nada muda e o
 * resultado diz que o arquivo ja estava ali.
 */
export async function saveDrawingAsset(db: AppDatabase, input: SaveAssetInput): Promise<SaveAssetResult> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: assets.id, format: assets.format, byteSize: assets.byteSize })
      .from(assets)
      .where(and(eq(assets.tenantId, input.tenantId), eq(assets.hash, input.hash)))
      .limit(1);

    let assetId: string;
    let stored = false;
    let meta: AssetMeta;

    if (existing) {
      assetId = existing.id;
      meta = { hash: input.hash, format: existing.format, byteSize: existing.byteSize };
    } else {
      const quota = input.tenantQuotaBytes ?? 0;

      if (quota > 0) {
        const [row] = await tx
          .select({ used: sql<string>`coalesce(sum(${assets.byteSize}), 0)` })
          .from(assets)
          .where(eq(assets.tenantId, input.tenantId));
        const used = Number(row?.used ?? 0);

        if (used + input.data.length > quota) {
          return { status: 'quota_exceeded', used, quota } as const;
        }
      }

      const [inserted] = await tx
        .insert(assets)
        .values({ tenantId: input.tenantId, hash: input.hash, format: input.format, byteSize: input.data.length, data: input.data, createdBy: input.userId })
        .onConflictDoNothing({ target: [assets.tenantId, assets.hash] })
        .returning({ id: assets.id });

      if (inserted) {
        assetId = inserted.id;
        stored = true;
      } else {
        // Outro envio do mesmo arquivo terminou antes: usa o que ele gravou.
        const [other] = await tx
          .select({ id: assets.id })
          .from(assets)
          .where(and(eq(assets.tenantId, input.tenantId), eq(assets.hash, input.hash)))
          .limit(1);

        if (!other) throw new Error('Falha ao guardar o arquivo');
        assetId = other.id;
      }

      meta = { hash: input.hash, format: input.format, byteSize: input.data.length };
    }

    const link = await tx
      .insert(drawingAssets)
      .values({ drawingId: input.drawingId, assetId })
      .onConflictDoNothing({ target: [drawingAssets.drawingId, drawingAssets.assetId] })
      .returning({ assetId: drawingAssets.assetId });

    return { status: 'saved', asset: meta, stored, linked: link.length > 0 } as const;
  });
}

/** Arquivos usados por um desenho (sem os bytes). */
export async function listDrawingAssets(db: AppDatabase, tenantId: string, drawingId: string): Promise<AssetMeta[]> {
  return db
    .select({ hash: assets.hash, format: assets.format, byteSize: assets.byteSize })
    .from(drawingAssets)
    .innerJoin(assets, eq(assets.id, drawingAssets.assetId))
    .where(and(eq(drawingAssets.drawingId, drawingId), eq(assets.tenantId, tenantId)))
    .orderBy(assets.createdAt);
}

/** Bytes de um arquivo do desenho; null se o desenho nao o usa. */
export async function findDrawingAsset(
  db: AppDatabase,
  tenantId: string,
  drawingId: string,
  hash: string,
): Promise<(AssetMeta & { data: Buffer }) | null> {
  const [row] = await db
    .select({ hash: assets.hash, format: assets.format, byteSize: assets.byteSize, data: assets.data })
    .from(drawingAssets)
    .innerJoin(assets, eq(assets.id, drawingAssets.assetId))
    .where(and(eq(drawingAssets.drawingId, drawingId), eq(assets.tenantId, tenantId), eq(assets.hash, hash)))
    .limit(1);

  return row ?? null;
}

/** Total guardado pela empresa, em bytes. */
export async function tenantAssetBytes(db: AppDatabase, tenantId: string): Promise<number> {
  const [row] = await db
    .select({ used: sql<string>`coalesce(sum(${assets.byteSize}), 0)` })
    .from(assets)
    .where(eq(assets.tenantId, tenantId));

  return Number(row?.used ?? 0);
}

/** Apaga os arquivos que nenhum desenho usa mais (depois de apagar desenho ou projeto). */
export async function pruneOrphanAssets(db: AppDatabase, tenantId: string): Promise<number> {
  const removed = await db
    .delete(assets)
    .where(and(eq(assets.tenantId, tenantId), sql`not exists (select 1 from ${drawingAssets} where ${drawingAssets.assetId} = ${assets.id})`))
    .returning({ id: assets.id });

  return removed.length;
}
