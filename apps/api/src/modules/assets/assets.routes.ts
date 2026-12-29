import { createHash } from 'node:crypto';
import express from 'express';
import type { Request, Response, Router } from 'express';
import type { AppDeps } from '../../app.js';
import { HttpError, unprocessable } from '../../errors.js';
import { findDrawingAsset, listDrawingAssets, saveDrawingAsset } from '../../repositories/assets.repo.js';
import { recordAudit } from '../audit/audit.service.js';
import { authorizeDrawing, currentUser } from '../rbac/access.js';
import { ASSET_MIME, detectAssetFormat, type AssetFormat } from './imageFormat.js';

/** Limites dos arquivos de imagem do desenho. */
export interface AssetLimits {
  /** Tamanho maximo de um arquivo, em bytes. */
  maxBytes: number;
  /** Total maximo guardado por empresa, em bytes; 0 = sem limite. */
  tenantQuotaBytes: number;
}

export const DEFAULT_ASSET_LIMITS: AssetLimits = { maxBytes: 25 * 1024 * 1024, tenantQuotaBytes: 0 };

const HASH_PATTERN = /^[0-9a-f]{64}$/;

/**
 * Arquivos de imagem dos desenhos: `PUT /drawings/:id/assets/:hash` (corpo = os bytes do arquivo, so editores),
 * `GET /drawings/:id/assets` (lista) e `GET /drawings/:id/assets/:hash` (bytes; qualquer um que leia o desenho).
 * O documento so guarda o SHA-256; a API confere o hash e a assinatura do arquivo e nunca interpreta a imagem.
 */
export function assetRoutes({ db, assets }: AppDeps): Router {
  const limits = assets ?? DEFAULT_ASSET_LIMITS;
  const router = express.Router();

  router.get('/:drawingId/assets', async (req: Request<{ drawingId: string }>, res: Response) => {
    const auth = currentUser(req);
    await authorizeDrawing(db, auth, req.params.drawingId, 'drawing:read');
    res.json({ assets: await listDrawingAssets(db, auth.tenantId, req.params.drawingId), limits: { maxBytes: limits.maxBytes } });
  });

  router.get('/:drawingId/assets/:hash', async (req: Request<{ drawingId: string; hash: string }>, res: Response) => {
    const auth = currentUser(req);
    await authorizeDrawing(db, auth, req.params.drawingId, 'drawing:read');
    const hash = req.params.hash.toLowerCase();

    if (!HASH_PATTERN.test(hash)) {
      throw new HttpError(404, 'NotFound', 'Arquivo nao encontrado');
    }

    const asset = await findDrawingAsset(db, auth.tenantId, req.params.drawingId, hash);

    if (!asset) {
      throw new HttpError(404, 'NotFound', 'Arquivo nao encontrado');
    }

    // O conteudo nunca muda para um mesmo hash: o navegador pode guardar para sempre. O tipo vem da assinatura conferida
    // no envio e `nosniff`/`sandbox` impedem que o arquivo seja tratado como pagina.
    res.status(200);
    res.setHeader('Content-Type', ASSET_MIME[asset.format as AssetFormat] ?? 'application/octet-stream');
    res.setHeader('Content-Length', String(asset.data.length));
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('ETag', `"${asset.hash}"`);
    res.end(asset.data);
  });

  router.put(
    '/:drawingId/assets/:hash',
    // O corpo e' o proprio arquivo, qualquer tipo; o limite vale antes de ler tudo para a memoria.
    express.raw({ type: () => true, limit: limits.maxBytes }),
    async (req: Request<{ drawingId: string; hash: string }>, res: Response) => {
      const auth = currentUser(req);
      const { project } = await authorizeDrawing(db, auth, req.params.drawingId, 'drawing:write');
      const hash = req.params.hash.toLowerCase();

      if (!HASH_PATTERN.test(hash)) {
        throw unprocessable('O hash deve ser o SHA-256 do arquivo, em hexadecimal');
      }

      const body: unknown = req.body;

      if (!Buffer.isBuffer(body) || body.length === 0) {
        throw unprocessable('Envie os bytes do arquivo no corpo da requisicao');
      }

      if (createHash('sha256').update(body).digest('hex') !== hash) {
        throw unprocessable('O SHA-256 do arquivo nao confere com o informado');
      }

      const format = detectAssetFormat(body);

      if (format === null) {
        throw new HttpError(415, 'UnsupportedMediaType', 'Formato de arquivo nao aceito (imagens JPEG, PNG, GIF, BMP ou WebP, ou arquivo de referencia externa)');
      }

      const result = await saveDrawingAsset(db, {
        tenantId: auth.tenantId,
        drawingId: req.params.drawingId,
        userId: auth.id,
        hash,
        format,
        data: body,
        tenantQuotaBytes: limits.tenantQuotaBytes,
      });

      if (result.status === 'quota_exceeded') {
        throw new HttpError(413, 'QuotaExceeded', 'O limite de armazenamento de arquivos da empresa foi atingido');
      }

      if (result.linked) {
        await recordAudit(db, req, {
          tenantId: auth.tenantId,
          actor: { id: auth.id, email: auth.email },
          action: 'drawing.asset_uploaded',
          entityType: 'drawing',
          entityId: req.params.drawingId,
          projectId: project.id,
          details: { hash, format, bytes: body.length, project: project.name },
        });
      }

      res.status(result.stored ? 201 : 200).json({ asset: result.asset, stored: result.stored });
    },
  );

  return router;
}
