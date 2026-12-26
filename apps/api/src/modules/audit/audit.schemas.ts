import { z } from 'zod';
import { AUDIT_ACTIONS, AUDIT_OUTCOMES } from './actions.js';

const isoDate = z.string().datetime({ offset: true });

/** Query string da consulta e da exportacao da auditoria. */
export const auditQuerySchema = z.object({
  action: z.enum(AUDIT_ACTIONS).optional(),
  subject: z.string().regex(/^[a-z_]{1,30}$/).optional(),
  outcome: z.enum(AUDIT_OUTCOMES).optional(),
  actorId: z.string().uuid().optional(),
  entityType: z.string().max(40).optional(),
  projectId: z.string().uuid().optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  q: z.string().trim().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(200).optional(),
});

export type AuditQuery = z.infer<typeof auditQuerySchema>;
