// Rotulos em portugues dos papeis, usados nos e-mails (a API trabalha com os identificadores).
const TENANT_ROLE_LABELS_PT: Readonly<Record<string, string>> = {
  admin: 'Administrador',
  member: 'Membro',
  guest: 'Convidado (somente leitura)',
};

export function tenantRoleLabelPt(role: string): string {
  return TENANT_ROLE_LABELS_PT[role] ?? role;
}
