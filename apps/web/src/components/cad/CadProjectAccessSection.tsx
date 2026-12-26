import { useCallback, useEffect, useState } from "react";
import { Trash2 } from "lucide-react";
import {
  api,
  type ApiMember,
  type ApiProject,
  type ApiUser,
  type ProjectAccess,
  type ProjectRole,
} from "../../services/apiClient";
import { PROJECT_ROLE_HELP, PROJECT_ROLE_LABELS, projectRoleLabel, tenantRoleLabel } from "./cloudRoles";

type CadProjectAccessSectionProps = Readonly<{
  project: ApiProject;
  me: ApiUser;
  onChanged(project: ApiProject): void;
  onError(message: string): void;
  onNotice(message: string): void;
}>;

const ROLES = Object.keys(PROJECT_ROLE_LABELS) as ProjectRole[];
const DEFAULT_ROLES: ReadonlyArray<"viewer" | "editor" | "maintainer"> = ["viewer", "editor", "maintainer"];

/**
 * Acesso ao projeto: o papel do usuário e, para quem gere membros (dono ou
 * administrador), a visibilidade (toda a empresa ou restrito), o papel padrão e os membros.
 */
export function CadProjectAccessSection({ project, me, onChanged, onError, onNotice }: CadProjectAccessSectionProps) {
  const canManage = project.permissions.includes("member:manage");
  const [members, setMembers] = useState<ApiMember[]>([]);
  const [users, setUsers] = useState<ApiUser[]>([]);
  const [newUserId, setNewUserId] = useState("");
  const [newRole, setNewRole] = useState<ProjectRole>("editor");
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    try {
      const [membersResult, usersResult] = await Promise.all([api.listMembers(project.id), api.listUsers()]);
      setMembers(membersResult.members);
      setUsers(usersResult.users);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Erro inesperado.");
    }
  }, [project.id, onError]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const run = async (action: () => Promise<string>): Promise<void> => {
    setBusy(true);
    try {
      onNotice(await action());
      await reload();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Erro inesperado.");
    } finally {
      setBusy(false);
    }
  };

  const updateProject = (patch: Parameters<typeof api.updateProject>[1], message: string): void => {
    void run(async () => {
      const { project: updated } = await api.updateProject(project.id, patch);
      onChanged(updated);
      return message;
    });
  };

  const candidates = users.filter((user) => !members.some((member) => member.userId === user.id));

  return (
    <section className="cad-cloud-section" data-testid="access-section">
      <div className="cad-cloud-section-head">
        <h3>Acesso ao projeto</h3>
      </div>
      <p className="cad-cloud-empty" style={{ textAlign: "left" }}>
        Seu papel: <b>{projectRoleLabel(project.role)}</b>
        {me.role === "admin" && " (administrador da empresa)"}. {PROJECT_ROLE_HELP[project.role]}
      </p>

      {canManage && (
        <>
          <div className="cad-team-row">
            <label className="cad-team-email" htmlFor="project-access">
              Quem acessa
            </label>
            <select
              id="project-access"
              className="cad-cloud-input"
              value={project.access}
              disabled={busy}
              onChange={(event) => {
                const access = event.target.value as ProjectAccess;
                updateProject({ access }, access === "tenant" ? "Projeto aberto à empresa." : "Projeto restrito aos membros.");
              }}
            >
              <option value="tenant">Toda a empresa (exceto convidados)</option>
              <option value="restricted">Só os membros</option>
            </select>
          </div>
          {project.access === "tenant" && (
            <div className="cad-team-row">
              <label className="cad-team-email" htmlFor="project-default-role">
                Papel padrão da empresa
              </label>
              <select
                id="project-default-role"
                className="cad-cloud-input"
                value={project.defaultRole}
                disabled={busy}
                onChange={(event) =>
                  updateProject(
                    { defaultRole: event.target.value as "viewer" | "editor" | "maintainer" },
                    `Papel padrão: ${projectRoleLabel(event.target.value)}.`,
                  )
                }
              >
                {DEFAULT_ROLES.map((role) => (
                  <option key={role} value={role}>
                    {PROJECT_ROLE_LABELS[role]}
                  </option>
                ))}
              </select>
            </div>
          )}
        </>
      )}

      <div className="cad-cloud-list">
        {members.map((member) => (
          <div key={member.userId} className="cad-team-row">
            <span className="cad-team-email" title={`${member.email} · ${tenantRoleLabel(member.tenantRole)}`}>
              {member.email}
            </span>
            {canManage ? (
              <>
                <select
                  className="cad-cloud-input"
                  aria-label={`Papel de ${member.email} no projeto`}
                  value={member.role}
                  disabled={busy}
                  onChange={(event) =>
                    void run(async () => {
                      await api.setMember(project.id, member.userId, event.target.value as ProjectRole);
                      return `${member.email}: ${projectRoleLabel(event.target.value)}.`;
                    })
                  }
                >
                  {ROLES.map((role) => (
                    <option key={role} value={role}>
                      {PROJECT_ROLE_LABELS[role]}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="cad-cloud-ghost"
                  disabled={busy}
                  aria-label={`Remover ${member.email} do projeto`}
                  title="Remover do projeto"
                  onClick={() =>
                    void run(async () => {
                      await api.removeMember(project.id, member.userId);
                      return `${member.email} removido do projeto.`;
                    })
                  }
                >
                  <Trash2 size={13} />
                </button>
              </>
            ) : (
              <span className="cad-team-role">{projectRoleLabel(member.role)}</span>
            )}
          </div>
        ))}
        {members.length === 0 && <p className="cad-cloud-empty">Nenhum membro explícito.</p>}
      </div>

      {canManage && candidates.length > 0 && (
        <div className="cad-team-add">
          <select className="cad-cloud-input" aria-label="Usuário a incluir" value={newUserId} onChange={(event) => setNewUserId(event.target.value)}>
            <option value="">Incluir usuário…</option>
            {candidates.map((user) => (
              <option key={user.id} value={user.id}>
                {user.email}
              </option>
            ))}
          </select>
          <select className="cad-cloud-input" aria-label="Papel do novo membro" value={newRole} onChange={(event) => setNewRole(event.target.value as ProjectRole)}>
            {ROLES.map((role) => (
              <option key={role} value={role}>
                {PROJECT_ROLE_LABELS[role]}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="cad-cloud-btn primary"
            disabled={busy || newUserId === ""}
            onClick={() =>
              void run(async () => {
                await api.setMember(project.id, newUserId, newRole);
                setNewUserId("");
                return "Membro incluído.";
              })
            }
          >
            Incluir
          </button>
        </div>
      )}
    </section>
  );
}
