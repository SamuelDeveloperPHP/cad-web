import { z } from 'zod';
import { TENANT_ROLES } from '../rbac/permissions.js';

/** Convite: o e-mail e normalizado (minusculas, sem espacos nas pontas). */
export const createInvitationSchema = z.object({
  email: z.email().trim().toLowerCase(),
  role: z.enum(TENANT_ROLES).default('member'),
});
