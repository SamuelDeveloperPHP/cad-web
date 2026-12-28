/**
 * Nucleo puro do RBAC (sem banco nem Express): papeis, permissoes e a regra que
 * resolve o papel efetivo de um usuario em um projeto.
 *
 * Dois niveis:
 *  - papel na EMPRESA (users.role): admin | member | guest;
 *  - papel no PROJETO: viewer < editor < maintainer < owner.
 * O admin da empresa e dono implicito de todos os projetos dela.
 */

/** Papeis de um usuario na empresa. */
export const TENANT_ROLES = ['admin', 'member', 'guest'] as const;
export type TenantRole = (typeof TENANT_ROLES)[number];

/** Papeis em um projeto, do menor para o maior poder. */
export const PROJECT_ROLES = ['viewer', 'editor', 'maintainer', 'owner'] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];

/** Quem alem dos membros explicitos enxerga o projeto. */
export const PROJECT_ACCESS = ['tenant', 'restricted'] as const;
export type ProjectAccess = (typeof PROJECT_ACCESS)[number];

/** Permissoes exercidas dentro de um projeto, com o papel minimo de cada uma. */
const PROJECT_PERMISSION_MIN_ROLE = {
  'project:read': 'viewer',
  'member:read': 'viewer',
  'drawing:read': 'viewer',
  'version:read': 'viewer',
  'drawing:create': 'editor',
  'drawing:write': 'editor',
  'version:write': 'editor',
  'mr:create': 'editor',
  'mr:review': 'maintainer',
  'mr:merge': 'maintainer',
  'drawing:delete': 'maintainer',
  'drawing:unlock-others': 'maintainer',
  // Define as disciplinas do projeto; quem tem esta permissao altera todas as camadas.
  'discipline:manage': 'maintainer',
  'project:update': 'owner',
  'project:delete': 'owner',
  'member:manage': 'owner',
  'audit:read': 'owner',
} as const satisfies Record<string, ProjectRole>;

export type ProjectPermission = keyof typeof PROJECT_PERMISSION_MIN_ROLE;

/** Permissoes exercidas na empresa, com os papeis que as possuem. */
const TENANT_PERMISSION_ROLES = {
  'project:create': ['admin', 'member'],
  'user:read': ['admin', 'member', 'guest'],
  'user:manage': ['admin'],
  'audit:read': ['admin'],
  'library:read': ['admin', 'member'],
  'library:create': ['admin', 'member'],
  'template:read': ['admin', 'member'],
  'template:create': ['admin', 'member'],
} as const satisfies Record<string, readonly TenantRole[]>;

export type TenantPermission = keyof typeof TENANT_PERMISSION_ROLES;

export function isTenantRole(value: string): value is TenantRole {
  return (TENANT_ROLES as readonly string[]).includes(value);
}

export function isProjectRole(value: string): value is ProjectRole {
  return (PROJECT_ROLES as readonly string[]).includes(value);
}

export function isProjectAccess(value: string): value is ProjectAccess {
  return (PROJECT_ACCESS as readonly string[]).includes(value);
}

/** Posicao do papel na hierarquia (maior = mais poder). */
export function projectRoleRank(role: ProjectRole): number {
  return PROJECT_ROLES.indexOf(role);
}

/** Um papel de projeto concede a permissao quando alcanca o papel minimo dela. */
export function projectRoleCan(role: ProjectRole, permission: ProjectPermission): boolean {
  return projectRoleRank(role) >= projectRoleRank(PROJECT_PERMISSION_MIN_ROLE[permission]);
}

/** Todas as permissoes de projeto que o papel concede. */
export function projectPermissionsOf(role: ProjectRole): ProjectPermission[] {
  return (Object.keys(PROJECT_PERMISSION_MIN_ROLE) as ProjectPermission[]).filter((permission) =>
    projectRoleCan(role, permission),
  );
}

/** O papel da empresa concede a permissao de empresa? Papel desconhecido nunca concede. */
export function tenantRoleCan(role: string, permission: TenantPermission): boolean {
  return (TENANT_PERMISSION_ROLES[permission] as readonly string[]).includes(role);
}

/** Dados necessarios para resolver o papel efetivo em um projeto. */
export interface ProjectAccessInput {
  /** Papel do usuario na empresa. */
  tenantRole: string;
  /** Visibilidade do projeto. */
  access: string;
  /** Papel implicito quando o acesso e "tenant". */
  defaultRole: string;
  /** Papel explicito do usuario no projeto, se for membro. */
  memberRole?: string | null;
}

/**
 * Papel efetivo do usuario no projeto, ou null quando nao ha acesso.
 *  1. admin da empresa -> owner;
 *  2. membro explicito -> o papel dele (sobrepoe o implicito, inclusive para rebaixar);
 *  3. projeto com acesso "tenant" -> default_role, exceto para convidados;
 *  4. senao, sem acesso.
 * Valores desconhecidos (dados corrompidos) nunca concedem poder.
 */
export function resolveProjectRole(input: ProjectAccessInput): ProjectRole | null {
  if (input.tenantRole === 'admin') {
    return 'owner';
  }
  if (input.memberRole != null) {
    return isProjectRole(input.memberRole) ? input.memberRole : null;
  }
  if (input.access === 'tenant' && input.tenantRole !== 'guest') {
    return isProjectRole(input.defaultRole) ? input.defaultRole : null;
  }
  return null;
}

/** Visibilidade de uma biblioteca de blocos compartilhada. */
export const LIBRARY_VISIBILITY = ['tenant', 'private'] as const;
export type LibraryVisibility = (typeof LIBRARY_VISIBILITY)[number];

/** Acesso a uma biblioteca: nenhum, leitura ou escrita (editar, republicar, apagar). */
export type LibraryAccess = 'none' | 'read' | 'write';

/**
 * Acesso de um usuario a uma biblioteca da empresa:
 *  - quem nao tem `library:read` (convidado) nao acessa nada;
 *  - o admin escreve em todas; o criador escreve na dele;
 *  - biblioteca "tenant" e lida por todos os demais; "private" so pelo criador e pelos admins.
 */
export function libraryAccessFor(input: {
  tenantRole: string;
  userId: string;
  createdBy: string | null;
  visibility: string;
}): LibraryAccess {
  if (!tenantRoleCan(input.tenantRole, 'library:read')) {
    return 'none';
  }
  if (input.tenantRole === 'admin' || (input.createdBy !== null && input.createdBy === input.userId)) {
    return 'write';
  }
  return input.visibility === 'tenant' ? 'read' : 'none';
}

/** Visibilidade de um template de documento da empresa (mesmas regras das bibliotecas). */
export const TEMPLATE_VISIBILITY = LIBRARY_VISIBILITY;
export type TemplateVisibility = LibraryVisibility;
export type TemplateAccess = LibraryAccess;

/**
 * Acesso de um usuario a um template da empresa: convidado nao acessa nada; o admin escreve em todos e o
 * criador no dele; template "tenant" e lido por todos os demais, "private" so pelo criador e pelos admins.
 */
export function templateAccessFor(input: {
  tenantRole: string;
  userId: string;
  createdBy: string | null;
  visibility: string;
}): TemplateAccess {
  if (!tenantRoleCan(input.tenantRole, 'template:read')) {
    return 'none';
  }
  if (input.tenantRole === 'admin' || (input.createdBy !== null && input.createdBy === input.userId)) {
    return 'write';
  }
  return input.visibility === 'tenant' ? 'read' : 'none';
}
