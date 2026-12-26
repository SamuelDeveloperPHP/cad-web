import { useEffect, useState, type FormEvent } from "react";
import { api, setToken, type ApiTenant, type ApiUser, type TenantRole } from "../../services/apiClient";
import { tenantRoleLabel } from "./cloudRoles";

type Session = Readonly<{ user: ApiUser; tenant: ApiTenant | null }>;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Erro inesperado.";
}

/** Valida e compara as duas digitações da nova senha; devolve o erro ou null. */
function passwordProblem(password: string, confirm: string): string | null {
  if (password.length < 8) return "A senha precisa ter ao menos 8 caracteres.";
  if (password !== confirm) return "As senhas não conferem.";
  return null;
}

/** Quem abriu o link do convite: confere os dados, define a senha e já entra. */
export function CadInviteAccept({ token, onAccepted, onCancel }: Readonly<{ token: string; onAccepted(session: Session): void; onCancel(): void }>) {
  const [info, setInfo] = useState<{ email: string; role: TenantRole; tenantName: string } | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;

    api.lookupInvitation(token).then(
      (result) => !cancelled && setInfo(result.invitation),
      () => !cancelled && setInvalid(true)
    );
    return () => {
      cancelled = true;
    };
  }, [token]);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const problem = passwordProblem(password, confirm);

    if (problem !== null) {
      setError(problem);
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const result = await api.acceptInvitation(token, password);

      setToken(result.token);
      onAccepted({ user: result.user, tenant: result.tenant });
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };

  if (invalid) {
    return (
      <div className="cad-cloud-form" data-testid="invite-invalid">
        <p className="cad-cloud-msg error">Este convite é inválido, expirou ou já foi usado. Peça um novo convite ao administrador da empresa.</p>
        <button type="button" className="cad-cloud-btn" onClick={onCancel}>Ir para o login</button>
      </div>
    );
  }

  if (info === null) {
    return <p className="cad-cloud-msg notice">Conferindo o convite…</p>;
  }

  return (
    <form className="cad-cloud-form" onSubmit={submit} data-testid="invite-accept">
      <p className="cad-cloud-msg notice">
        Você foi convidado para <b>{info.tenantName}</b> como <b>{tenantRoleLabel(info.role)}</b>. Defina uma senha para entrar.
      </p>
      <label className="cad-cloud-field">E-mail
        <input className="cad-cloud-input" value={info.email} readOnly />
      </label>
      <label className="cad-cloud-field">Nova senha
        <input className="cad-cloud-input" type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={8} />
      </label>
      <label className="cad-cloud-field">Repita a senha
        <input className="cad-cloud-input" type="password" autoComplete="new-password" value={confirm} onChange={(event) => setConfirm(event.target.value)} required minLength={8} />
      </label>
      {error !== null && <p className="cad-cloud-msg error" role="alert">{error}</p>}
      <button type="submit" className="cad-cloud-btn primary" disabled={busy}>Aceitar convite e entrar</button>
      <button type="button" className="cad-cloud-ghost" onClick={onCancel}>Agora não</button>
    </form>
  );
}

/** Quem abriu o link de redefinição: escolhe a nova senha. */
export function CadResetPassword({ token, onDone, onCancel }: Readonly<{ token: string; onDone(): void; onCancel(): void }>) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const problem = passwordProblem(password, confirm);

    if (problem !== null) {
      setError(problem);
      return;
    }

    setBusy(true);
    setError(null);
    try {
      await api.resetPassword(token, password);
      // As sessões antigas deixam de valer no servidor; limpa a daqui também.
      setToken(null);
      onDone();
    } catch (err) {
      const text = messageOf(err);

      if (text.includes("invalido") || text.includes("expirado")) {
        setExpired(true);
      } else {
        setError(text);
      }
    } finally {
      setBusy(false);
    }
  };

  if (expired) {
    return (
      <div className="cad-cloud-form" data-testid="reset-invalid">
        <p className="cad-cloud-msg error">Este link é inválido, expirou ou já foi usado. Peça um novo em "Esqueci minha senha".</p>
        <button type="button" className="cad-cloud-btn" onClick={onCancel}>Pedir novo link</button>
      </div>
    );
  }

  return (
    <form className="cad-cloud-form" onSubmit={submit} data-testid="reset-password">
      <p className="cad-cloud-msg notice">Escolha uma nova senha para a sua conta.</p>
      <label className="cad-cloud-field">Nova senha
        <input className="cad-cloud-input" type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={8} />
      </label>
      <label className="cad-cloud-field">Repita a senha
        <input className="cad-cloud-input" type="password" autoComplete="new-password" value={confirm} onChange={(event) => setConfirm(event.target.value)} required minLength={8} />
      </label>
      {error !== null && <p className="cad-cloud-msg error" role="alert">{error}</p>}
      <button type="submit" className="cad-cloud-btn primary" disabled={busy}>Salvar nova senha</button>
      <button type="button" className="cad-cloud-ghost" onClick={onCancel}>Cancelar</button>
    </form>
  );
}

/** "Esqueci minha senha": pede o e-mail e avisa, sem revelar se a conta existe. */
export function CadForgotPassword({ initialEmail, onBack }: Readonly<{ initialEmail: string; onBack(): void }>) {
  const [email, setEmail] = useState(initialEmail);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.forgotPassword(email.trim());
      setSent(true);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <div className="cad-cloud-form" data-testid="forgot-sent">
        <p className="cad-cloud-msg notice">Se o e-mail estiver cadastrado, enviamos um link para redefinir a senha. Ele vale por 1 hora; confira também o spam.</p>
        <button type="button" className="cad-cloud-btn" onClick={onBack}>Voltar ao login</button>
      </div>
    );
  }

  return (
    <form className="cad-cloud-form" onSubmit={submit} data-testid="forgot-form">
      <p className="cad-cloud-msg notice">Informe o e-mail da conta. Enviaremos um link para escolher uma nova senha.</p>
      <label className="cad-cloud-field">E-mail
        <input className="cad-cloud-input" type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
      </label>
      {error !== null && <p className="cad-cloud-msg error" role="alert">{error}</p>}
      <button type="submit" className="cad-cloud-btn primary" disabled={busy}>Enviar link</button>
      <button type="button" className="cad-cloud-ghost" onClick={onBack}>Voltar</button>
    </form>
  );
}
