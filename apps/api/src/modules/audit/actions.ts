/**
 * Catalogo das acoes registradas na trilha de auditoria. O nome segue
 * `<assunto>.<acao>`; o app web traduz cada uma para um rotulo legivel.
 */
export const AUDIT_ACTIONS = [
  'auth.register',
  'auth.login',
  'auth.login_failed',
  'account.password_changed',
  'user.created',
  'user.role_changed',
  'user.password_reset',
  'user.deleted',
  'project.created',
  'project.updated',
  'project.deleted',
  'project.member_set',
  'project.member_removed',
  'drawing.created',
  'drawing.saved',
  'drawing.deleted',
  'drawing.checkout',
  'branch.created',
  'commit.created',
  'mr.created',
  'mr.reviewed',
  'mr.merged',
  'library.created',
  'library.updated',
  'library.deleted',
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AUDIT_OUTCOMES = ['success', 'failure'] as const;
export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];
