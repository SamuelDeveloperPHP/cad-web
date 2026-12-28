import { useEffect, useState, type FormEvent } from "react";
import type { CadDocument } from "@cad-web/cad-core";
import { parseCadDocument, serializeCadDocument } from "@cad-web/cad-io";
import { Cloud, FolderPlus, LogOut, RefreshCw, Save, UploadCloud, X } from "lucide-react";
import {
  api,
  ApiError,
  getToken,
  setToken,
  type ApiDrawingMeta,
  type ApiProject,
  type ApiTenant,
  type ApiUser,
} from "../../services/apiClient";
import { CadHistorySection } from "./CadHistorySection";
import { CadMergeRequestsSection } from "./CadMergeRequestsSection";
import { CadProjectAccessSection } from "./CadProjectAccessSection";
import { CadDisciplinesSection } from "./CadDisciplinesSection";
import { CadAuditSection } from "./CadAuditSection";
import { CadForgotPassword, CadInviteAccept, CadResetPassword } from "./CadAccessLinks";
import type { AccessLink } from "../../services/accessLink";
import { CadTeamSection } from "./CadTeamSection";
import { projectRoleLabel } from "./cloudRoles";

// Parte do store usada pelo painel: ler o documento atual e carregar outro.
import type { CloudDrawingInfo } from "../../state/useCadStore";

export interface CloudPanelCad {
  // O desenho inteiro (modelo, layouts, camadas...): é o que se salva e se abre na nuvem.
  modelDocument: CadDocument;
  importDocument(document: CadDocument, options?: Readonly<{ zoomToFit?: boolean }>): void;
  // Desenho da nuvem aberto (compartilhado com a colaboração em tempo real).
  cloudDrawing: CloudDrawingInfo | null;
  setCloudDrawing(info: CloudDrawingInfo | null): void;
}

// Controle da sincronização ao vivo do desenho aberto (null sem sessão): salvar e esperar o servidor confirmar.
export interface CloudLiveControl {
  save(): Promise<unknown>;
  whenSynced(): Promise<void>;
}

type CadCloudPanelProps = Readonly<{
  cad: CloudPanelCad;
  // Quando o desenho aberto é editado ao vivo, salvar e commitar passam por aqui (nunca sobrescrevem o desenho dos outros).
  live?: CloudLiveControl | null;
  // Link de convite / redefinição aberto pelo e-mail (consumido uma vez).
  accessLink?: AccessLink | null;
  open: boolean;
  onClose(): void;
}>;

// Converte o documento nativo em objeto JSON para enviar ao servidor.
function documentToPayload(document: CadDocument): Record<string, unknown> {
  return JSON.parse(serializeCadDocument(document)) as Record<string, unknown>;
}

// Converte o documento guardado no servidor de volta para o documento nativo.
function payloadToDocument(payload: Record<string, unknown>): CadDocument {
  return parseCadDocument(JSON.stringify(payload));
}

export function CadCloudPanel({ cad, live = null, accessLink = null, open, onClose }: CadCloudPanelProps) {
  const [mode, setMode] = useState<"login" | "register" | "forgot">(accessLink?.kind === "forgot" ? "forgot" : "login");
  // Convite ou redefinição em andamento: tem prioridade sobre o resto do painel.
  const [link, setLink] = useState<AccessLink | null>(accessLink !== null && accessLink.kind !== "forgot" ? accessLink : null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [tenantName, setTenantName] = useState("");

  const [session, setSession] = useState<{ user: ApiUser; tenant: ApiTenant | null } | null>(null);
  const [projects, setProjects] = useState<ApiProject[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [drawings, setDrawings] = useState<ApiDrawingMeta[]>([]);
  // O desenho aberto vive no store: sobrevive ao fechar o painel e alimenta a colaboração em tempo real.
  const currentDrawing = cad.cloudDrawing;
  const setCurrentDrawing = cad.setCloudDrawing;

  // Muda quando a equipe muda, para a seção de acesso do projeto recarregar os usuários.
  const [teamVersion, setTeamVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Ao abrir com um token guardado, valida a sessao e carrega os projetos.
  useEffect(() => {
    if (!open || session !== null || getToken() === null) {
      return;
    }

    let cancelled = false;
    setBusy(true);
    void (async () => {
      try {
        const me = await api.me();
        const { projects: list } = await api.listProjects();
        if (cancelled) {
          return;
        }
        setSession(me);
        setProjects(list);
      } catch (err) {
        if (!cancelled) {
          // Token invalido/expirado: limpa e volta ao login.
          if (err instanceof ApiError && err.status === 401) {
            setToken(null);
          }
        }
      } finally {
        if (!cancelled) {
          setBusy(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, session]);

  if (!open) {
    return null;
  }

  const fail = (err: unknown): void => {
    // O acesso foi revogado (usuário removido ou token vencido): volta ao login.
    if (err instanceof ApiError && err.status === 401) {
      handleLogout();
      setError("Sessão encerrada. Entre novamente.");
      return;
    }
    setError(err instanceof Error ? err.message : "Erro inesperado.");
    setNotice(null);
  };

  const selectedProject = projects.find((project) => project.id === selectedProjectId) ?? null;
  const projectCan = (permission: string): boolean => selectedProject?.permissions.includes(permission) ?? false;
  const canCreateProject = session !== null && session.user.role !== "guest";

  const refreshProjects = async (): Promise<void> => {
    const { projects: list } = await api.listProjects();
    setProjects(list);
  };

  const loadDrawings = async (projectId: string): Promise<void> => {
    setSelectedProjectId(projectId);
    const { drawings: list } = await api.listDrawings(projectId);
    setDrawings(list);
  };

  const handleAuth = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result =
        mode === "register"
          ? await api.register(tenantName, email, password)
          : await api.login(email, password);
      setToken(result.token);
      setSession({ user: result.user, tenant: result.tenant });
      setPassword("");
      await refreshProjects();
    } catch (err) {
      // No login, o 401 é "credenciais inválidas" (e não sessão encerrada): mostra a mensagem da API.
      if (err instanceof ApiError && err.status === 401 && session === null) {
        setError(err.message);
        setNotice(null);
      } else {
        fail(err);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = (): void => {
    setToken(null);
    setSession(null);
    setProjects([]);
    setDrawings([]);
    setSelectedProjectId(null);
    setCurrentDrawing(null);
    setNotice(null);
    setError(null);
  };

  const handleCreateProject = async (): Promise<void> => {
    const name = window.prompt("Nome do novo projeto")?.trim();
    if (!name) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { project } = await api.createProject(name);
      await refreshProjects();
      await loadDrawings(project.id);
      setNotice(`Projeto "${project.name}" criado.`);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const handleOpenDrawing = async (drawing: ApiDrawingMeta): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const { drawing: full, permissions } = await api.getDrawing(drawing.id);
      cad.importDocument(payloadToDocument(full.document), { zoomToFit: true });
      setCurrentDrawing({ id: full.id, name: full.name, permissions });
      setNotice(`Desenho "${full.name}" aberto.`);
      onClose();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveAsNew = async (): Promise<void> => {
    if (selectedProjectId === null) {
      setError("Selecione um projeto antes de salvar.");
      return;
    }
    const name = window.prompt("Nome do desenho")?.trim();
    if (!name) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { drawing } = await api.createDrawing(
        selectedProjectId,
        name,
        documentToPayload(cad.modelDocument),
      );
      setCurrentDrawing({ id: drawing.id, name: drawing.name, permissions: selectedProject?.permissions ?? [] });
      await loadDrawings(selectedProjectId);
      setNotice(`Desenho "${drawing.name}" salvo no servidor.`);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveCurrent = async (): Promise<void> => {
    if (currentDrawing === null) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (live !== null) {
        // Edição ao vivo: o servidor já tem todas as alterações; salvar só grava o documento ao vivo no banco.
        await live.save();
      } else {
        await api.saveDrawing(currentDrawing.id, currentDrawing.name, documentToPayload(cad.modelDocument));
      }

      setNotice(`Desenho "${currentDrawing.name}" atualizado.`);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="cad-cloud-overlay" role="dialog" aria-modal="true" aria-label="Desenhos na nuvem">
      <div className="cad-cloud-panel">
        <header className="cad-cloud-header">
          <span className="cad-cloud-title">
            <Cloud size={16} /> Nuvem
          </span>
          <button type="button" className="cad-cloud-icon" onClick={onClose} aria-label="Fechar">
            <X size={16} />
          </button>
        </header>

        <div className="cad-cloud-body">
          {error !== null && <p className="cad-cloud-msg error">{error}</p>}
          {notice !== null && <p className="cad-cloud-msg notice">{notice}</p>}

          {link !== null && link.kind === "invite" ? (
            <CadInviteAccept
              token={link.token}
              onCancel={() => setLink(null)}
              onAccepted={(accepted) => {
                setLink(null);
                setSession(accepted);
                setNotice(`Bem-vindo(a), ${accepted.user.email}!`);
                void refreshProjects().catch(fail);
              }}
            />
          ) : link !== null && link.kind === "reset" ? (
            <CadResetPassword
              token={link.token}
              onCancel={() => {
                setLink(null);
                setMode("forgot");
              }}
              onDone={() => {
                setLink(null);
                handleLogout();
                setMode("login");
                setNotice("Senha redefinida. Entre com a nova senha.");
              }}
            />
          ) : session === null && mode === "forgot" ? (
            <CadForgotPassword initialEmail={email} onBack={() => setMode("login")} />
          ) : session === null ? (
            <form className="cad-cloud-form" onSubmit={handleAuth}>
              <div className="cad-cloud-tabs">
                <button
                  type="button"
                  className={mode === "login" ? "active" : ""}
                  onClick={() => setMode("login")}
                >
                  Entrar
                </button>
                <button
                  type="button"
                  className={mode === "register" ? "active" : ""}
                  onClick={() => setMode("register")}
                >
                  Criar empresa
                </button>
              </div>

              {mode === "register" && (
                <label className="cad-cloud-field">
                  Empresa
                  <input
                    className="cad-cloud-input"
                    value={tenantName}
                    onChange={(event) => setTenantName(event.target.value)}
                    required
                  />
                </label>
              )}
              <label className="cad-cloud-field">
                E-mail
                <input
                  className="cad-cloud-input"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                />
              </label>
              <label className="cad-cloud-field">
                Senha
                <input
                  className="cad-cloud-input"
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  required
                  minLength={mode === "register" ? 8 : 1}
                />
              </label>

              <button type="submit" className="cad-cloud-btn primary" disabled={busy}>
                {mode === "register" ? "Criar e entrar" : "Entrar"}
              </button>
              {mode === "login" && (
                <button type="button" className="cad-cloud-ghost" onClick={() => { setError(null); setNotice(null); setMode("forgot"); }}>
                  Esqueci minha senha
                </button>
              )}
            </form>
          ) : (
            <>
              <div className="cad-cloud-account">
                <span>
                  {session.user.email}
                  {session.tenant !== null && <em> · {session.tenant.name}</em>}
                </span>
                <button type="button" className="cad-cloud-ghost" onClick={handleLogout}>
                  <LogOut size={14} /> Sair
                </button>
              </div>

              <section className="cad-cloud-section">
                <div className="cad-cloud-section-head">
                  <h3>Projetos</h3>
                  <button
                    type="button"
                    className="cad-cloud-ghost"
                    onClick={handleCreateProject}
                    disabled={busy || !canCreateProject}
                    title={canCreateProject ? undefined : "Convidados não criam projetos"}
                  >
                    <FolderPlus size={14} /> Novo
                  </button>
                </div>
                <div className="cad-cloud-list">
                  {projects.length === 0 && <p className="cad-cloud-empty">Nenhum projeto ainda.</p>}
                  {projects.map((project) => (
                    <button
                      key={project.id}
                      type="button"
                      className={`cad-cloud-item ${project.id === selectedProjectId ? "active" : ""}`}
                      onClick={() => void loadDrawings(project.id).catch(fail)}
                    >
                      {project.name}
                      <em className="cad-cloud-role"> · {projectRoleLabel(project.role)}</em>
                    </button>
                  ))}
                </div>
              </section>

              {selectedProjectId !== null && (
                <section className="cad-cloud-section">
                  <div className="cad-cloud-section-head">
                    <h3>Desenhos</h3>
                    <button
                      type="button"
                      className="cad-cloud-ghost"
                      onClick={() => void loadDrawings(selectedProjectId).catch(fail)}
                      disabled={busy}
                    >
                      <RefreshCw size={14} /> Atualizar
                    </button>
                  </div>
                  <div className="cad-cloud-list">
                    {drawings.length === 0 && <p className="cad-cloud-empty">Nenhum desenho neste projeto.</p>}
                    {drawings.map((drawing) => (
                      <button
                        key={drawing.id}
                        type="button"
                        className={`cad-cloud-item ${drawing.id === currentDrawing?.id ? "active" : ""}`}
                        onClick={() => void handleOpenDrawing(drawing)}
                      >
                        {drawing.name}
                      </button>
                    ))}
                  </div>

                  <div className="cad-cloud-actions">
                    <button
                      type="button"
                      className="cad-cloud-btn primary"
                      onClick={() => void handleSaveAsNew()}
                      disabled={busy || !projectCan("drawing:create")}
                      title={projectCan("drawing:create") ? undefined : "Seu papel neste projeto não permite criar desenhos"}
                    >
                      <UploadCloud size={14} /> Salvar como novo
                    </button>
                    <button
                      type="button"
                      className="cad-cloud-btn"
                      onClick={() => void handleSaveCurrent()}
                      disabled={busy || currentDrawing === null || !currentDrawing.permissions.includes("drawing:write")}
                      title={
                        currentDrawing === null
                          ? "Abra ou salve um desenho primeiro"
                          : currentDrawing.permissions.includes("drawing:write")
                            ? `Atualizar "${currentDrawing.name}"`
                            : "Seu papel neste projeto não permite salvar (somente leitura)"
                      }
                    >
                      <Save size={14} /> Salvar {currentDrawing !== null ? `"${currentDrawing.name}"` : ""}
                    </button>
                  </div>
                </section>
              )}

              {selectedProject !== null && (
                <>
                  <CadProjectAccessSection
                    key={`${selectedProject.id}:${teamVersion}`}
                    project={selectedProject}
                    me={session.user}
                    onChanged={(updated) =>
                      setProjects((list) => list.map((project) => (project.id === updated.id ? { ...project, ...updated } : project)))
                    }
                    onError={setError}
                    onNotice={setNotice}
                  />
                  <CadDisciplinesSection
                    key={`disc:${selectedProject.id}:${teamVersion}`}
                    project={selectedProject}
                    drawingLayers={cad.modelDocument.layers.map((layer) => layer.name)}
                    onError={setError}
                    onNotice={setNotice}
                  />
                </>
              )}

              {selectedProject !== null && selectedProject.permissions.includes("audit:read") && (
                <CadAuditSection
                  key={`audit:${selectedProject.id}`}
                  projectId={selectedProject.id}
                  title="Auditoria do projeto"
                  onError={setError}
                  onNotice={setNotice}
                />
              )}

              {currentDrawing !== null && (
                <CadHistorySection
                  cad={cad}
                  drawingId={currentDrawing.id}
                  permissions={currentDrawing.permissions}
                  beforeCommit={live === null ? undefined : live.whenSynced}
                  onError={setError}
                  onNotice={setNotice}
                />
              )}

              {currentDrawing !== null && (
                <CadMergeRequestsSection
                  cad={cad}
                  drawingId={currentDrawing.id}
                  permissions={currentDrawing.permissions}
                  onError={setError}
                  onNotice={setNotice}
                />
              )}

              <CadTeamSection me={session.user} onChanged={() => setTeamVersion((value) => value + 1)} onError={setError} onNotice={setNotice} />

              {session.user.role === "admin" && (
                <CadAuditSection title="Auditoria da empresa" onError={setError} onNotice={setNotice} />
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
