import { describe, expect, it } from 'vitest';
import {
  PROJECT_ROLES,
  projectPermissionsOf,
  projectRoleCan,
  resolveProjectRole,
  libraryAccessFor,
  templateAccessFor,
  tenantRoleCan,
} from './permissions.js';

describe('permissoes de projeto', () => {
  it('a hierarquia viewer < editor < maintainer < owner e cumulativa', () => {
    let previous = 0;
    for (const role of PROJECT_ROLES) {
      const total = projectPermissionsOf(role).length;
      expect(total).toBeGreaterThan(previous);
      previous = total;
    }
    expect(projectRoleCan('viewer', 'drawing:read')).toBe(true);
    expect(projectRoleCan('viewer', 'drawing:write')).toBe(false);
    expect(projectRoleCan('editor', 'version:write')).toBe(true);
    expect(projectRoleCan('editor', 'mr:merge')).toBe(false);
    expect(projectRoleCan('maintainer', 'mr:merge')).toBe(true);
    expect(projectRoleCan('maintainer', 'project:delete')).toBe(false);
    expect(projectRoleCan('owner', 'member:manage')).toBe(true);
  });

  it('o owner tem todas as permissoes e o viewer so as de leitura', () => {
    expect(projectPermissionsOf('viewer').every((permission) => permission.endsWith(':read'))).toBe(true);
    expect(projectPermissionsOf('owner')).toContain('project:delete');
  });
});

describe('permissoes de empresa', () => {
  it('so o admin gere usuarios; convidado nao cria projeto', () => {
    expect(tenantRoleCan('admin', 'user:manage')).toBe(true);
    expect(tenantRoleCan('member', 'user:manage')).toBe(false);
    expect(tenantRoleCan('member', 'project:create')).toBe(true);
    expect(tenantRoleCan('guest', 'project:create')).toBe(false);
    expect(tenantRoleCan('desconhecido', 'user:read')).toBe(false);
  });
});

describe('papel efetivo no projeto', () => {
  const base = { access: 'tenant', defaultRole: 'editor' };

  it('admin da empresa e owner em qualquer projeto, ate restrito e com papel explicito menor', () => {
    expect(resolveProjectRole({ ...base, tenantRole: 'admin', access: 'restricted', memberRole: 'viewer' })).toBe('owner');
  });

  it('projeto da empresa da o papel padrao ao membro e nada ao convidado', () => {
    expect(resolveProjectRole({ ...base, tenantRole: 'member' })).toBe('editor');
    expect(resolveProjectRole({ ...base, tenantRole: 'guest' })).toBeNull();
  });

  it('o papel explicito sobrepoe o implicito (rebaixa ou promove)', () => {
    expect(resolveProjectRole({ ...base, tenantRole: 'member', memberRole: 'viewer' })).toBe('viewer');
    expect(resolveProjectRole({ ...base, tenantRole: 'member', memberRole: 'owner' })).toBe('owner');
    expect(resolveProjectRole({ ...base, tenantRole: 'guest', memberRole: 'viewer' })).toBe('viewer');
  });

  it('projeto restrito so abre para membros', () => {
    expect(resolveProjectRole({ ...base, tenantRole: 'member', access: 'restricted' })).toBeNull();
    expect(resolveProjectRole({ ...base, tenantRole: 'member', access: 'restricted', memberRole: 'editor' })).toBe('editor');
  });

  it('valores desconhecidos nunca concedem poder', () => {
    expect(resolveProjectRole({ ...base, tenantRole: 'member', memberRole: 'god' })).toBeNull();
    expect(resolveProjectRole({ ...base, tenantRole: 'member', defaultRole: 'god' })).toBeNull();
  });
});

describe('acesso a bibliotecas de blocos', () => {
  const lib = (visibility: string, createdBy: string | null = 'dono') => ({ visibility, createdBy });

  it('convidado nunca acessa; admin escreve em tudo', () => {
    expect(libraryAccessFor({ tenantRole: 'guest', userId: 'dono', ...lib('tenant') })).toBe('none');
    expect(libraryAccessFor({ tenantRole: 'admin', userId: 'x', ...lib('private') })).toBe('write');
  });

  it('criador escreve; os outros leem so as da empresa', () => {
    expect(libraryAccessFor({ tenantRole: 'member', userId: 'dono', ...lib('private') })).toBe('write');
    expect(libraryAccessFor({ tenantRole: 'member', userId: 'outro', ...lib('tenant') })).toBe('read');
    expect(libraryAccessFor({ tenantRole: 'member', userId: 'outro', ...lib('private') })).toBe('none');
  });

  it('sem criador (usuario removido) so o admin escreve', () => {
    expect(libraryAccessFor({ tenantRole: 'member', userId: 'x', ...lib('tenant', null) })).toBe('read');
    expect(libraryAccessFor({ tenantRole: 'admin', userId: 'x', ...lib('tenant', null) })).toBe('write');
  });
});

describe('acesso a templates de documento', () => {
  const tpl = (visibility: string, createdBy: string | null = 'dono') => ({ visibility, createdBy });

  it('segue as regras das bibliotecas: convidado nao acessa, admin escreve, criador escreve, os outros leem so os da empresa', () => {
    expect(templateAccessFor({ tenantRole: 'guest', userId: 'dono', ...tpl('tenant') })).toBe('none');
    expect(templateAccessFor({ tenantRole: 'admin', userId: 'x', ...tpl('private') })).toBe('write');
    expect(templateAccessFor({ tenantRole: 'member', userId: 'dono', ...tpl('private') })).toBe('write');
    expect(templateAccessFor({ tenantRole: 'member', userId: 'outro', ...tpl('tenant') })).toBe('read');
    expect(templateAccessFor({ tenantRole: 'member', userId: 'outro', ...tpl('private') })).toBe('none');
    expect(templateAccessFor({ tenantRole: 'member', userId: 'x', ...tpl('tenant', null) })).toBe('read');
  });
});
