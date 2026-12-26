import { z } from 'zod';
import { TEMPLATE_VISIBILITY } from '../rbac/permissions.js';

/**
 * Validacao minima do arquivo `cad-web.document-template`: o backend o trata como JSON opaco
 * (a validacao completa das camadas e estilos e do cliente, pelo cad-io) e so confere o
 * envelope necessario para listar. O envelope e `{ format, version, template }`.
 */
export const templateTemplateSchema = z.looseObject({
  id: z.string().min(1).max(200),
  name: z.string().trim().min(1).max(160),
  description: z.string().max(2000).optional(),
  discipline: z.string().min(1).max(40),
  layers: z.array(z.looseObject({ name: z.string().min(1).max(200) })).max(500),
  dimensionStyles: z.array(z.looseObject({ id: z.string().min(1).max(200) })).max(100),
});

export const templateFileSchema = z.looseObject({
  format: z.literal('cad-web.document-template'),
  version: z.number().int().min(1),
  template: templateTemplateSchema,
});

const visibilitySchema = z.enum(TEMPLATE_VISIBILITY);

export const createTemplateSchema = z.object({
  file: templateFileSchema,
  visibility: visibilitySchema.default('tenant'),
});

export const updateTemplateSchema = z
  .object({
    // Revisao lida pelo cliente; diferente da atual => 409 (edicao concorrente).
    baseRevision: z.number().int().min(1),
    file: templateFileSchema.optional(),
    visibility: visibilitySchema.optional(),
  })
  .refine((body) => body.file !== undefined || body.visibility !== undefined, {
    message: 'Informe o template ou a visibilidade',
  });
