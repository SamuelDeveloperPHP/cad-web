import { z } from 'zod';
import { LIBRARY_VISIBILITY } from '../rbac/permissions.js';

/**
 * Validacao minima do arquivo `cad-web.block-library`: o backend o trata como JSON
 * opaco (a validacao completa das entidades e do cliente, pelo cad-library) e so confere
 * o envelope necessario para listar.
 */
export const libraryDataSchema = z.looseObject({
  format: z.literal('cad-web.block-library'),
  formatVersion: z.number().int().min(1),
  id: z.string().min(1).max(200),
  name: z.string().trim().min(1).max(160),
  description: z.string().max(2000).optional(),
  discipline: z.string().min(1).max(40),
  version: z.string().max(40),
  blocks: z.array(z.looseObject({ id: z.string().min(1).max(200) })).max(5000),
});

const visibilitySchema = z.enum(LIBRARY_VISIBILITY);

export const createLibrarySchema = z.object({
  library: libraryDataSchema,
  visibility: visibilitySchema.default('tenant'),
});

export const updateLibrarySchema = z
  .object({
    // Revisao lida pelo cliente; diferente da atual => 409 (edicao concorrente).
    baseRevision: z.number().int().min(1),
    library: libraryDataSchema.optional(),
    visibility: visibilitySchema.optional(),
  })
  .refine((body) => body.library !== undefined || body.visibility !== undefined, {
    message: 'Informe a biblioteca ou a visibilidade',
  });
