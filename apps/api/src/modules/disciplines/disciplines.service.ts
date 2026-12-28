import type { AppDatabase } from '../../db/client.js';
import { listDisciplines, type DisciplineView } from '../../repositories/disciplines.repo.js';
import { forbidden } from '../../errors.js';
import { projectRoleCan, type ProjectRole } from '../rbac/permissions.js';
import {
  describeLayerViolations,
  findDisciplineViolations,
  NO_LAYER_RESTRICTIONS,
  type LayerRestrictions,
} from '../rbac/layerRules.js';

/**
 * O que a pessoa nao pode alterar no projeto. Dono e mantenedor alteram tudo; quem so le nao precisa da regra
 * (ja nao escreve). Os demais alteram as camadas livres e as das disciplinas em que foram incluidos.
 */
export function restrictionsOf(disciplines: readonly DisciplineView[], userId: string, role: ProjectRole): LayerRestrictions {
  if (projectRoleCan(role, 'discipline:manage') || !projectRoleCan(role, 'drawing:write')) {
    return NO_LAYER_RESTRICTIONS;
  }
  const mine = disciplines.filter((discipline) => discipline.userIds.includes(userId));
  return {
    blocked: disciplines
      .filter((discipline) => !discipline.userIds.includes(userId))
      .map((discipline) => ({ name: discipline.name, layers: discipline.layers })),
    allowed: mine.flatMap((discipline) => discipline.layers),
  };
}

export async function loadRestrictions(
  db: AppDatabase,
  tenantId: string,
  projectId: string,
  userId: string,
  role: ProjectRole,
): Promise<LayerRestrictions> {
  return restrictionsOf(await listDisciplines(db, tenantId, projectId), userId, role);
}

/** Recusa (403) a troca de um documento por outro que altere camadas de outras disciplinas. */
export function assertLayerPermissions(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  restrictions: LayerRestrictions,
): void {
  const violations = findDisciplineViolations(before, after, restrictions);
  if (violations.length > 0) {
    throw forbidden(describeLayerViolations(violations));
  }
}
