import { useCallback, useEffect, useState, type FormEvent } from "react";
import { KeyRound, Mail, RefreshCw, Trash2, UserPlus, X } from "lucide-react";
import { api, type ApiInvitation, type ApiUser, type InvitationResult, type TenantRole } from "../../services/apiClient";
import { TENANT_ROLE_LABELS, tenantRoleLabel } from "./cloudRoles";

type CadTeamSectionProps = Readonly<{
  me: ApiUser;
  // Avisa que a equipe mudou (a seção de acesso do projeto recarrega a lista de usuários).
  onChanged(): void;
  onError(message: string): void;
  onNotice(message: string): void;
}>;

const ROLES = Object.keys(TENANT_ROLE_LABELS) as TenantRole[];

/**
 * Equipe da empresa. Todos veem a lista; o administrador cadastra usuários, muda o
 * papel (Administrador, Membro, Convidado), redefine a senha e remove.
 */
export function CadTeamSection({ me, onChanged, onError, onNotice }: CadTeamSectionProps) {
  const isAdmin = me.role === "admin";
  const [users, setUsers] = useState<ApiUser[]>([]);
  const [busy, setBusy] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<TenantRole>("member");
  const [invitations, setInvitations] = useState<ApiInvitation[]>([]);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<TenantRole>("member");

  const reload = useCallback(async () => {
    try {
      // Juntas: em sequência, quem saísse no meio dispararia o segundo pedido já sem o token.
      const [list, pending] = await Promise.all([api.listUsers(), isAdmin ? api.listInvitations() : null]);
      setUsers(list.users);
      if (pending) setInvitations(pending.invitations);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Erro inesperado.");
    }
  }, [onError, isAdmin]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const run = async (action: () => Promise<string>): Promise<void> => {
    setBusy(true);
    try {
      onNotice(await action());
      await reload();
      onChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Erro inesperado.");
    } finally {
      setBusy(false);
    }
  };

  // Texto do aviso após convidar/reenviar: diz se o e-mail saiu e, sem SMTP (dev), mostra o link.
  const inviteNotice = (result: InvitationResult, verb: string): string => {
    const base = result.emailSent
      ? `Convite ${verb} para ${result.invitation.email}.`
      : `Convite ${verb} para ${result.invitation.email}, mas o e-mail não pôde ser enviado: use "Reenviar" ou confira a configuração de e-mail do servidor.`;
    return result.devLink ? `${base} (Sem SMTP, modo desenvolvimento) Link: ${result.devLink}` : base;
  };

  const sendInvite = (event: FormEvent): void => {
    event.preventDefault();
    void run(async () => {
      const result = await api.createInvitation(inviteEmail.trim(), inviteRole);
      setInviteEmail("");
      return inviteNotice(result, "enviado");
    });
  };

  const addUser = (event: FormEvent): void => {
    event.preventDefault();
    void run(async () => {
      await api.createUser(email.trim(), password, role);
      setEmail("");
      setPassword("");
      return `Usuário ${email.trim()} cadastrado como ${tenantRoleLabel(role)}.`;
    });
  };

  return (
    <section className="cad-cloud-section" data-testid="team-section">
      <div className="cad-cloud-section-head">
        <h3>Equipe</h3>
      </div>

      <div className="cad-cloud-list">
        {users.map((user) => (
          <div key={user.id} className="cad-team-row">
            <span className="cad-team-email" title={user.email}>
              {user.email}
              {user.id === me.id && <em> (você)</em>}
            </span>
            {isAdmin ? (
              <>
                <select
                  className="cad-cloud-input"
                  aria-label={`Papel de ${user.email}`}
                  value={user.role}
                  disabled={busy}
                  onChange={(event) =>
                    void run(async () => {
                      await api.updateUser(user.id, { role: event.target.value as TenantRole });
                      return `Papel de ${user.email} alterado para ${tenantRoleLabel(event.target.value)}.`;
                    })
                  }
                >
                  {ROLES.map((value) => (
                    <option key={value} value={value}>
                      {TENANT_ROLE_LABELS[value]}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="cad-cloud-ghost"
                  disabled={busy}
                  title="Redefinir a senha"
                  aria-label={`Redefinir a senha de ${user.email}`}
                  onClick={() => {
                    const next = window.prompt(`Nova senha para ${user.email} (mínimo 8 caracteres)`);
                    if (next) {
                      void run(async () => {
                        await api.updateUser(user.id, { password: next });
                        return `Senha de ${user.email} redefinida.`;
                      });
                    }
                  }}
                >
                  <KeyRound size={13} />
                </button>
                <button
                  type="button"
                  className="cad-cloud-ghost"
                  disabled={busy}
                  title="Remover da empresa"
                  aria-label={`Remover ${user.email}`}
                  onClick={() => {
                    if (window.confirm(`Remover ${user.email}? O acesso dele acaba agora; os commits ficam sem autor.`)) {
                      void run(async () => {
                        await api.deleteUser(user.id);
                        return `${user.email} removido.`;
                      });
                    }
                  }}
                >
                  <Trash2 size={13} />
                </button>
              </>
            ) : (
              <span className="cad-team-role">{tenantRoleLabel(user.role)}</span>
            )}
          </div>
        ))}
      </div>

      {isAdmin && invitations.length > 0 && (
        <div className="cad-cloud-list" data-testid="pending-invitations" aria-label="Convites pendentes">
          {invitations.map((invitation) => (
            <div key={invitation.id} className="cad-team-row">
              <span className="cad-team-email" title={invitation.email}>
                {invitation.email}
                <em>
                  {" "}· convite pendente · {tenantRoleLabel(invitation.role)}
                  {invitation.expired ? " · expirado" : ` · vence em ${new Date(invitation.expiresAt).toLocaleDateString("pt-BR")}`}
                </em>
              </span>
              <button
                type="button"
                className="cad-cloud-ghost"
                disabled={busy}
                title="Reenviar o convite (o link anterior deixa de valer)"
                aria-label={`Reenviar convite para ${invitation.email}`}
                onClick={() => void run(async () => inviteNotice(await api.resendInvitation(invitation.id), "reenviado"))}
              >
                <RefreshCw size={13} />
              </button>
              <button
                type="button"
                className="cad-cloud-ghost"
                disabled={busy}
                title="Revogar o convite"
                aria-label={`Revogar convite de ${invitation.email}`}
                onClick={() =>
                  void run(async () => {
                    await api.revokeInvitation(invitation.id);
                    return `Convite de ${invitation.email} revogado.`;
                  })
                }
              >
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
      )}

      {isAdmin && (
        <form className="cad-team-add" onSubmit={sendInvite} data-testid="invite-form">
          <input
            className="cad-cloud-input"
            type="email"
            placeholder="Convidar por e-mail"
            aria-label="E-mail do convidado"
            value={inviteEmail}
            onChange={(event) => setInviteEmail(event.target.value)}
            required
          />
          <select className="cad-cloud-input" aria-label="Papel do convidado" value={inviteRole} onChange={(event) => setInviteRole(event.target.value as TenantRole)}>
            {ROLES.map((value) => (
              <option key={value} value={value}>
                {TENANT_ROLE_LABELS[value]}
              </option>
            ))}
          </select>
          <button type="submit" className="cad-cloud-btn primary" disabled={busy}>
            <Mail size={14} /> Convidar
          </button>
        </form>
      )}

      {isAdmin && (
        <form className="cad-team-add" onSubmit={addUser}>
          <input
            className="cad-cloud-input"
            type="email"
            placeholder="E-mail do novo usuário"
            aria-label="E-mail do novo usuário"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />
          <input
            className="cad-cloud-input"
            type="password"
            placeholder="Senha inicial (mín. 8)"
            aria-label="Senha inicial"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
            minLength={8}
          />
          <select className="cad-cloud-input" aria-label="Papel do novo usuário" value={role} onChange={(event) => setRole(event.target.value as TenantRole)}>
            {ROLES.map((value) => (
              <option key={value} value={value}>
                {TENANT_ROLE_LABELS[value]}
              </option>
            ))}
          </select>
          <button type="submit" className="cad-cloud-btn primary" disabled={busy}>
            <UserPlus size={14} /> Cadastrar
          </button>
        </form>
      )}
    </section>
  );
}
