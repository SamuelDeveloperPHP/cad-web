import express from 'express';
import type { Request, Response, Router } from 'express';
import type { AppDeps } from '../../app.js';
import { authorizeDrawing, currentUser } from '../rbac/access.js';
import { notFound } from '../../errors.js';
import { findCommit } from '../../repositories/commits.repo.js';

/** Rotas por commit. Montada em `/commits`, sob um router ja autenticado. */
export function commitRoutes({ db }: AppDeps): Router {
  const router = express.Router();

  // Devolve um commit completo (com o documento do snapshot).
  router.get('/:commitId', async (req: Request<{ commitId: string }>, res: Response) => {
    const auth = currentUser(req);
    const commit = await findCommit(db, auth.tenantId, req.params.commitId);
    if (!commit) {
      throw notFound('Commit nao encontrado');
    }
    await authorizeDrawing(db, auth, commit.drawingId, 'version:read');
    res.json({ commit });
  });

  return router;
}
