import { z } from 'zod';
import { TENANT_ROLES } from '../rbac/permissions.js';

/** Corpo de criacao de usuario pelo administrador (senha inicial definida por ele). */
export const createUserSchema = z.object({
  email: z.email(),
  password: z.string().min(8).max(200),
  role: z.enum(TENANT_ROLES).default('member'),
});

/** Corpo de alteracao de usuario pelo administrador: papel e/ou redefinicao de senha. */
export const updateUserSchema = z
  .object({
    role: z.enum(TENANT_ROLES).optional(),
    password: z.string().min(8).max(200).optional(),
  })
  .refine((body) => body.role !== undefined || body.password !== undefined, {
    message: 'Informe o papel ou a nova senha',
  });

/** Corpo da troca da propria senha. */
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8).max(200),
});
