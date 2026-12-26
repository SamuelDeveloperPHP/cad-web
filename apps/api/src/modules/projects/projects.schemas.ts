import { z } from 'zod';
import { PROJECT_ACCESS, PROJECT_ROLES } from '../rbac/permissions.js';

/** Papel implicito da empresa: nunca "owner" (dono e sempre explicito). */
const defaultRoleSchema = z.enum(['viewer', 'editor', 'maintainer']);

/** Valida o corpo de criacao de um projeto. */
export const createProjectSchema = z.object({
  name: z.string().min(1).max(160),
  access: z.enum(PROJECT_ACCESS).optional(),
  defaultRole: defaultRoleSchema.optional(),
});

/** Valida o corpo de atualizacao de um projeto (ao menos um campo). */
export const updateProjectSchema = z
  .object({
    name: z.string().min(1).max(160).optional(),
    access: z.enum(PROJECT_ACCESS).optional(),
    defaultRole: defaultRoleSchema.optional(),
  })
  .refine((body) => Object.keys(body).length > 0, { message: 'Informe ao menos um campo' });

/** Valida o corpo de inclusao/alteracao de um membro do projeto. */
export const memberRoleSchema = z.object({
  role: z.enum(PROJECT_ROLES),
});
