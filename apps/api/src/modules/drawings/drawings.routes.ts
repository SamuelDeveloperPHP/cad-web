import express from 'express';
import type { Request, Response, Router } from 'express';
import type { AppDeps } from '../../app.js';
import { updateDrawingSchema } from './drawings.schemas.js';
import {
  deleteDrawing,
  findDrawing,
  findDrawingMeta,
  updateDrawing,
  type UpdateDrawingPatch,
} from '../../repositories/drawings.repo.js';
import { authorizeDrawing, currentUser } from '../rbac/access.js';
import { recordAudit } from '../audit/audit.service.js';
import { notFound } from '../../errors.js';
import { pruneOrphanAssets } from '../../repositories/assets.repo.js';
import { assertLayerPermissions, loadRestrictions } from '../disciplines/disciplines.service.js';
import { hasLayerRestrictions } from '../rbac/layerRules.js';

// Desenhos CAD podem ser grandes; o corpo aceita ate 25 MB.
const DRAWING_BODY_LIMIT = '25mb';

/**
 * Monta as rotas de um desenho por id. Deve ser montada sob um router ja
 * autenticado: todas as acoes usam `req.user.tenantId` para isolar a empresa.
 */
export function drawingRoutes({ db, realtime }: AppDeps): Router {
  const router = express.Router();
  router.use(express.json({ limit: DRAWING_BODY_LIMIT }));

  // Devolve um desenho completo (com o documento).
  router.get('/:drawingId', async (req: Request<{ drawingId: string }>, res: Response) => {
    const auth = currentUser(req);
    const { role, permissions } = await authorizeDrawing(
      db,
      auth,
      req.params.drawingId,
      'drawing:read',
    );
    // Com o desenho aberto ao vivo, o banco ainda pode estar uma gravacao atras: grava antes de ler.
    await realtime?.flushDrawing(auth.tenantId, req.params.drawingId);
    const drawing = await findDrawing(db, auth.tenantId, req.params.drawingId);
    if (!drawing) {
      throw notFound('Desenho nao encontrado');
    }
    res.json({ drawing, role, permissions });
  });

  // Revisao do desenho (sem o documento): serve para quem o usa como referencia externa saber se ele mudou. Exige a
  // mesma permissao de leitura do desenho; com o desenho aberto ao vivo, grava antes para a data valer.
  router.get('/:drawingId/revision', async (req: Request<{ drawingId: string }>, res: Response) => {
    const auth = currentUser(req);
    const { role } = await authorizeDrawing(db, auth, req.params.drawingId, 'drawing:read');
    await realtime?.flushDrawing(auth.tenantId, req.params.drawingId);
    const meta = await findDrawingMeta(db, auth.tenantId, req.params.drawingId);
    if (!meta) {
      throw notFound('Desenho nao encontrado');
    }
    res.json({ id: meta.id, name: meta.name, projectId: meta.projectId, updatedAt: meta.updatedAt, role });
  });

  // Salva um desenho (documento obrigatorio; nome opcional).
  router.put('/:drawingId', async (req: Request<{ drawingId: string }>, res: Response) => {
    const auth = currentUser(req);
    const { project, role } = await authorizeDrawing(db, auth, req.params.drawingId, 'drawing:write');
    const parsed = updateDrawingSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: 'ValidationError', issues: parsed.error.issues });
      return;
    }
    // Quem tem restricao de disciplina nao pode mudar (nem desfazer por copia antiga) as camadas dos outros.
    const restrictions = await loadRestrictions(db, auth.tenantId, project.id, auth.id, role);
    if (hasLayerRestrictions(restrictions)) {
      await realtime?.flushDrawing(auth.tenantId, req.params.drawingId);
      const current = await findDrawing(db, auth.tenantId, req.params.drawingId);
      if (!current) {
        throw notFound('Desenho nao encontrado');
      }
      assertLayerPermissions(current.document as Record<string, unknown>, parsed.data.document, restrictions);
    }
    const patch: UpdateDrawingPatch = { document: parsed.data.document };
    if (parsed.data.name !== undefined) {
      patch.name = parsed.data.name;
    }
    const drawing = await updateDrawing(db, auth.tenantId, req.params.drawingId, patch);
    if (!drawing) {
      throw notFound('Desenho nao encontrado');
    }
    await recordAudit(db, req, {
      tenantId: auth.tenantId,
      actor: { id: auth.id, email: auth.email },
      action: 'drawing.saved',
      entityType: 'drawing',
      entityId: drawing.id,
      entityLabel: drawing.name,
      projectId: project.id,
      details: { project: project.name, ...(parsed.data.name !== undefined ? { renamed: true } : {}) },
    });
    // Quem esta com o desenho aberto passa a ver o documento salvo (o documento ao vivo e' trocado).
    await realtime?.resetDrawing({
      tenantId: auth.tenantId,
      drawingId: drawing.id,
      document: parsed.data.document,
      cause: 'saved',
      by: { userId: auth.id, email: auth.email },
    });
    res.json({ drawing });
  });

  // Remove um desenho da empresa.
  router.delete('/:drawingId', async (req: Request<{ drawingId: string }>, res: Response) => {
    const auth = currentUser(req);
    const { project } = await authorizeDrawing(db, auth, req.params.drawingId, 'drawing:delete');
    const before = await findDrawing(db, auth.tenantId, req.params.drawingId);
    const removed = await deleteDrawing(db, auth.tenantId, req.params.drawingId);
    if (!removed) {
      throw notFound('Desenho nao encontrado');
    }
    realtime?.dropDrawing(auth.tenantId, req.params.drawingId);
    // Os arquivos de imagem que so esse desenho usava deixam de ocupar espaco.
    await pruneOrphanAssets(db, auth.tenantId);
    await recordAudit(db, req, {
      tenantId: auth.tenantId,
      actor: { id: auth.id, email: auth.email },
      action: 'drawing.deleted',
      entityType: 'drawing',
      entityId: req.params.drawingId,
      ...(before ? { entityLabel: before.name } : {}),
      projectId: project.id,
      details: { project: project.name },
    });
    res.status(204).send();
  });

  return router;
}
