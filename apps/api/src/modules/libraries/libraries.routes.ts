import express from 'express';
import type { Request, Response, Router } from 'express';
import type { AppDeps } from '../../app.js';
import { createLibrarySchema, updateLibrarySchema, libraryDataSchema } from './libraries.schemas.js';
import type { z } from 'zod';
import {
  createLibrary,
  deleteLibrary,
  findLibrary,
  listLibraries,
  updateLibraryIfRevision,
  type LibraryContent,
} from '../../repositories/libraries.repo.js';
import { currentUser, requireTenantPermission, type AuthUser } from '../rbac/access.js';
import { libraryAccessFor, type LibraryAccess } from '../rbac/permissions.js';
import { recordAudit } from '../audit/audit.service.js';
import { conflict, forbidden, notFound } from '../../errors.js';

// Bibliotecas grandes (centenas de blocos) cabem folgadamente em 25 MB.
const LIBRARY_BODY_LIMIT = '25mb';

function contentOf(data: z.infer<typeof libraryDataSchema>): LibraryContent {
  return {
    name: data.name,
    discipline: data.discipline,
    description: data.description ?? null,
    blockCount: data.blocks.length,
    data: data as Record<string, unknown>,
  };
}

/** Acesso do usuario a uma biblioteca; sem acesso nenhum a biblioteca "nao existe" (404). */
function requireAccess(
  auth: AuthUser,
  library: { createdBy: string | null; visibility: string },
  needed: Exclude<LibraryAccess, 'none'>,
): LibraryAccess {
  const access = libraryAccessFor({
    tenantRole: auth.role,
    userId: auth.id,
    createdBy: library.createdBy,
    visibility: library.visibility,
  });
  if (access === 'none') {
    throw notFound('Biblioteca nao encontrada');
  }
  if (needed === 'write' && access !== 'write') {
    throw forbidden('Somente quem criou a biblioteca ou um administrador pode alterá-la');
  }
  return access;
}

/**
 * Bibliotecas de blocos compartilhadas da empresa. Montada em `/libraries`, sob um
 * router ja autenticado; isolada por tenant. Convidados nao acessam; os demais leem
 * as bibliotecas da empresa, e so o criador ou um admin altera e apaga.
 */
export function libraryRoutes({ db }: AppDeps): Router {
  const router = express.Router();
  router.use(express.json({ limit: LIBRARY_BODY_LIMIT }));

  router.get('/', async (req: Request, res: Response) => {
    const auth = currentUser(req);
    requireTenantPermission(auth, 'library:read');
    const list = await listLibraries(db, auth);
    res.json({
      libraries: list.map((library) => ({
        ...library,
        canEdit: requireAccessSafe(auth, library) === 'write',
      })),
    });
  });

  router.post('/', async (req: Request, res: Response) => {
    const auth = currentUser(req);
    requireTenantPermission(auth, 'library:create');
    const parsed = createLibrarySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: 'ValidationError', issues: parsed.error.issues });
      return;
    }
    const row = await createLibrary(db, auth.tenantId, {
      ...contentOf(parsed.data.library),
      visibility: parsed.data.visibility,
      createdBy: auth.id,
    });
    await recordAudit(db, req, {
      tenantId: auth.tenantId,
      actor: { id: auth.id, email: auth.email },
      action: 'library.created',
      entityType: 'library',
      entityId: row.id,
      entityLabel: row.name,
      details: { visibility: row.visibility, blocks: row.blockCount },
    });
    res.status(201).json({ library: { ...row, canEdit: true } });
  });

  router.get('/:libraryId', async (req: Request<{ libraryId: string }>, res: Response) => {
    const auth = currentUser(req);
    requireTenantPermission(auth, 'library:read');
    const library = await findLibrary(db, auth.tenantId, req.params.libraryId);
    if (!library) {
      throw notFound('Biblioteca nao encontrada');
    }
    const access = requireAccess(auth, library, 'read');
    res.json({ library: { ...library, canEdit: access === 'write' } });
  });

  router.put('/:libraryId', async (req: Request<{ libraryId: string }>, res: Response) => {
    const auth = currentUser(req);
    requireTenantPermission(auth, 'library:read');
    const library = await findLibrary(db, auth.tenantId, req.params.libraryId);
    if (!library) {
      throw notFound('Biblioteca nao encontrada');
    }
    requireAccess(auth, library, 'write');
    const parsed = updateLibrarySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: 'ValidationError', issues: parsed.error.issues });
      return;
    }
    const updated = await updateLibraryIfRevision(
      db,
      auth.tenantId,
      library.id,
      parsed.data.baseRevision,
      {
        ...(parsed.data.library ? contentOf(parsed.data.library) : {}),
        ...(parsed.data.visibility ? { visibility: parsed.data.visibility } : {}),
      },
    );
    if (!updated) {
      throw conflict('A biblioteca foi alterada por outra pessoa; recarregue e tente de novo');
    }
    await recordAudit(db, req, {
      tenantId: auth.tenantId,
      actor: { id: auth.id, email: auth.email },
      action: 'library.updated',
      entityType: 'library',
      entityId: updated.id,
      entityLabel: updated.name,
      details: {
        revision: updated.revision,
        blocks: updated.blockCount,
        ...(updated.visibility !== library.visibility ? { visibility: { from: library.visibility, to: updated.visibility } } : {}),
      },
    });
    res.json({ library: { ...updated, canEdit: true } });
  });

  router.delete('/:libraryId', async (req: Request<{ libraryId: string }>, res: Response) => {
    const auth = currentUser(req);
    requireTenantPermission(auth, 'library:read');
    const library = await findLibrary(db, auth.tenantId, req.params.libraryId);
    if (!library) {
      throw notFound('Biblioteca nao encontrada');
    }
    requireAccess(auth, library, 'write');
    await deleteLibrary(db, auth.tenantId, library.id);
    await recordAudit(db, req, {
      tenantId: auth.tenantId,
      actor: { id: auth.id, email: auth.email },
      action: 'library.deleted',
      entityType: 'library',
      entityId: library.id,
      entityLabel: library.name,
      details: { blocks: library.blockCount },
    });
    res.status(204).send();
  });

  return router;
}

// Versao sem excecao, para marcar `canEdit` na listagem (ja filtrada pela visibilidade).
function requireAccessSafe(
  auth: AuthUser,
  library: { createdBy: string | null; visibility: string },
): LibraryAccess {
  return libraryAccessFor({
    tenantRole: auth.role,
    userId: auth.id,
    createdBy: library.createdBy,
    visibility: library.visibility,
  });
}
