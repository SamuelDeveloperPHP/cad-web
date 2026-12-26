import type { ProjectRole, TenantRole } from "../../services/apiClient";

// Rótulos em português dos papéis (a API usa os identificadores em inglês).
export const TENANT_ROLE_LABELS: Readonly<Record<TenantRole, string>> = {
  admin: "Administrador",
  member: "Membro",
  guest: "Convidado",
};

export const PROJECT_ROLE_LABELS: Readonly<Record<ProjectRole, string>> = {
  viewer: "Leitor",
  editor: "Editor",
  maintainer: "Mantenedor",
  owner: "Dono",
};

export const PROJECT_ROLE_HELP: Readonly<Record<ProjectRole, string>> = {
  viewer: "Vê desenhos, branches, commits e merge requests.",
  editor: "Leitor + cria e salva desenhos, branches, commits e abre merge requests.",
  maintainer: "Editor + revisa e mescla merge requests e apaga desenhos.",
  owner: "Mantenedor + renomeia e apaga o projeto e gere os membros.",
};

export function tenantRoleLabel(role: string): string {
  return TENANT_ROLE_LABELS[role as TenantRole] ?? role;
}

export function projectRoleLabel(role: string): string {
  return PROJECT_ROLE_LABELS[role as ProjectRole] ?? role;
}
