import express from 'express';
import type { Request, Response, Router } from 'express';
import type { AppDeps } from '../../app.js';
import { createTemplateSchema, updateTemplateSchema, templateFileSchema } from './templates.schemas.js';
import type { z } from 'zod';
import {
  createTemplate,
  deleteTemplate,
  findTemplate,
  listTemplates,
  updateTemplateIfRevision,
  type TemplateContent,
} from '../../repositories/templates.repo.js';
import { currentUser, requireTenantPermission, type AuthUser } from '../rbac/access.js';
import { templateAccessFor, type TemplateAccess } from '../rbac/permissions.js';
import { recordAudit } from '../audit/audit.service.js';
import { conflict, forbidden, notFound } from '../../errors.js';

// Um template tem no maximo algumas centenas de camadas: 2 MB sobra.
const TEMPLATE_BODY_LIMIT = '2mb';

function contentOf(file: z.infer<typeof templateFileSchema>): TemplateContent {
  const template = file.template;
  return {
    name: template.name,
    discipline: template.discipline,
    description: template.description ?? null,
    layerCount: template.layers.length,
    dimensionStyleCount: template.dimensionStyles.length,
    data: file as Record<string, unknown>,
  };
}

/** Acesso do usuario a umo template; sem acesso nenhum o template "nao existe" (404). */
function requireAccess(
  auth: AuthUser,
  template: { createdBy: string | null; visibility: string },
  needed: Exclude<TemplateAccess, 'none'>,
): TemplateAccess {
  const access = templateAccessFor({
    tenantRole: auth.role,
    userId: auth.id,
    createdBy: template.createdBy,
    visibility: template.visibility,
  });
  if (access === 'none') {
    throw notFound('Template nao encontrado');
  }
  if (needed === 'write' && access !== 'write') {
    throw forbidden('Somente quem criou o template ou um administrador pode alterá-la');
  }
  return access;
}

/**
 * Templates de documento compartilhados da empresa. Montada em `/templates`, sob um
 * router ja autenticado; isolada por tenant. Convidados nao acessam; os demais leem
 * os templates da empresa, e so o criador ou um admin altera e apaga.
 */
export function templateRoutes({ db }: AppDeps): Router {
  const router = express.Router();
  router.use(express.json({ limit: TEMPLATE_BODY_LIMIT }));

  router.get('/', async (req: Request, res: Response) => {
    const auth = currentUser(req);
    requireTenantPermission(auth, 'template:read');
    const list = await listTemplates(db, auth);
    res.json({
      templates: list.map((template) => ({
        ...template,
        canEdit: requireAccessSafe(auth, template) === 'write',
      })),
    });
  });

  router.post('/', async (req: Request, res: Response) => {
    const auth = currentUser(req);
    requireTenantPermission(auth, 'template:create');
    const parsed = createTemplateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: 'ValidationError', issues: parsed.error.issues });
      return;
    }
    const row = await createTemplate(db, auth.tenantId, {
      ...contentOf(parsed.data.file),
      visibility: parsed.data.visibility,
      createdBy: auth.id,
    });
    await recordAudit(db, req, {
      tenantId: auth.tenantId,
      actor: { id: auth.id, email: auth.email },
      action: 'template.created',
      entityType: 'template',
      entityId: row.id,
      entityLabel: row.name,
      details: { visibility: row.visibility, layers: row.layerCount },
    });
    res.status(201).json({ template: { ...row, createdByEmail: auth.email, canEdit: true } });
  });

  router.get('/:templateId', async (req: Request<{ templateId: string }>, res: Response) => {
    const auth = currentUser(req);
    requireTenantPermission(auth, 'template:read');
    const template = await findTemplate(db, auth.tenantId, req.params.templateId);
    if (!template) {
      throw notFound('Template nao encontrado');
    }
    const access = requireAccess(auth, template, 'read');
    res.json({ template: { ...template, canEdit: access === 'write' } });
  });

  router.put('/:templateId', async (req: Request<{ templateId: string }>, res: Response) => {
    const auth = currentUser(req);
    requireTenantPermission(auth, 'template:read');
    const template = await findTemplate(db, auth.tenantId, req.params.templateId);
    if (!template) {
      throw notFound('Template nao encontrado');
    }
    requireAccess(auth, template, 'write');
    const parsed = updateTemplateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: 'ValidationError', issues: parsed.error.issues });
      return;
    }
    const updated = await updateTemplateIfRevision(
      db,
      auth.tenantId,
      template.id,
      parsed.data.baseRevision,
      {
        ...(parsed.data.file ? contentOf(parsed.data.file) : {}),
        ...(parsed.data.visibility ? { visibility: parsed.data.visibility } : {}),
      },
    );
    if (!updated) {
      throw conflict('O template foi alterada por outra pessoa; recarregue e tente de novo');
    }
    await recordAudit(db, req, {
      tenantId: auth.tenantId,
      actor: { id: auth.id, email: auth.email },
      action: 'template.updated',
      entityType: 'template',
      entityId: updated.id,
      entityLabel: updated.name,
      details: {
        revision: updated.revision,
        layers: updated.layerCount,
        ...(updated.visibility !== template.visibility ? { visibility: { from: template.visibility, to: updated.visibility } } : {}),
      },
    });
    res.json({ template: { ...updated, createdByEmail: template.createdByEmail, canEdit: true } });
  });

  router.delete('/:templateId', async (req: Request<{ templateId: string }>, res: Response) => {
    const auth = currentUser(req);
    requireTenantPermission(auth, 'template:read');
    const template = await findTemplate(db, auth.tenantId, req.params.templateId);
    if (!template) {
      throw notFound('Template nao encontrado');
    }
    requireAccess(auth, template, 'write');
    await deleteTemplate(db, auth.tenantId, template.id);
    await recordAudit(db, req, {
      tenantId: auth.tenantId,
      actor: { id: auth.id, email: auth.email },
      action: 'template.deleted',
      entityType: 'template',
      entityId: template.id,
      entityLabel: template.name,
      details: { layers: template.layerCount },
    });
    res.status(204).send();
  });

  return router;
}

// Versao sem excecao, para marcar `canEdit` na listagem (ja filtrada pela visibilidade).
function requireAccessSafe(
  auth: AuthUser,
  template: { createdBy: string | null; visibility: string },
): TemplateAccess {
  return templateAccessFor({
    tenantRole: auth.role,
    userId: auth.id,
    createdBy: template.createdBy,
    visibility: template.visibility,
  });
}
