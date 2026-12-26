import express from 'express';
import type { Request, Response, Router } from 'express';
import type { AppDeps } from '../../app.js';
import { authorizeDrawing, currentUser } from '../rbac/access.js';
import { notFound } from '../../errors.js';
import { findBranch } from '../../repositories/branches.repo.js';
import { branchHistory, listDrawingCommitMetas } from '../../repositories/commits.repo.js';

/** Rotas por branch. Montada em `/branches`, sob um router ja autenticado. */
export function branchRoutes({ db }: AppDeps): Router {
  const router = express.Router();

  // Historico de commits da branch (do head ate a raiz, via parent).
  router.get('/:branchId/commits', async (req: Request<{ branchId: string }>, res: Response) => {
    const auth = currentUser(req);
    const branch = await findBranch(db, auth.tenantId, req.params.branchId);
    if (!branch) {
      throw notFound('Branch nao encontrada');
    }
    await authorizeDrawing(db, auth, branch.drawingId, 'version:read');
    const all = await listDrawingCommitMetas(db, auth.tenantId, branch.drawingId);
    const history = branchHistory(all, branch.headCommitId);
    res.json({ commits: history });
  });

  return router;
}
