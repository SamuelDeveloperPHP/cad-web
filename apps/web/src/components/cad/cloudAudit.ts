import type { ApiAuditEvent } from "../../services/apiClient";
import { projectRoleLabel, tenantRoleLabel } from "./cloudRoles";

// Rótulos em português das ações da auditoria (a API usa `assunto.acao`).
export const AUDIT_ACTION_LABELS: Readonly<Record<string, string>> = {
  "auth.register": "Empresa criada",
  "auth.login": "Login",
  "auth.login_failed": "Tentativa de login com senha errada",
  "auth.password_reset_requested": "Redefinição de senha pedida",
  "auth.password_reset_completed": "Senha redefinida pelo link",
  "account.password_changed": "Senha própria alterada",
  "user.created": "Usuário cadastrado",
  "user.role_changed": "Papel do usuário alterado",
  "user.password_reset": "Senha do usuário redefinida",
  "user.deleted": "Usuário removido",
  "invite.created": "Convite enviado",
  "invite.resent": "Convite reenviado",
  "invite.revoked": "Convite revogado",
  "invite.accepted": "Convite aceito",
  "project.created": "Projeto criado",
  "project.updated": "Projeto alterado",
  "project.deleted": "Projeto excluído",
  "project.member_set": "Membro incluído ou alterado",
  "project.member_removed": "Membro removido",
  "discipline.created": "Disciplina criada",
  "discipline.updated": "Disciplina alterada",
  "discipline.deleted": "Disciplina excluída",
  "drawing.created": "Desenho criado",
  "drawing.saved": "Desenho salvo",
  "drawing.live_edited": "Desenho editado ao vivo",
  "drawing.deleted": "Desenho excluído",
  "drawing.asset_uploaded": "Imagem enviada ao desenho",
  "drawing.checkout": "Desenho restaurado de um commit",
  "branch.created": "Branch criada",
  "commit.created": "Commit criado",
  "mr.created": "Merge request aberto",
  "mr.reviewed": "Merge request revisado",
  "mr.merged": "Merge request mesclado",
  "library.created": "Biblioteca publicada",
  "library.updated": "Biblioteca atualizada",
  "library.deleted": "Biblioteca excluída",
  "template.created": "Template publicado",
  "template.updated": "Template atualizado",
  "template.deleted": "Template excluído",
};

export const AUDIT_SUBJECTS: ReadonlyArray<Readonly<{ id: string; label: string }>> = [
  { id: "", label: "Tudo" },
  { id: "auth", label: "Login e cadastro" },
  { id: "user", label: "Usuários" },
  { id: "invite", label: "Convites" },
  { id: "project", label: "Projetos e membros" },
  { id: "discipline", label: "Disciplinas" },
  { id: "drawing", label: "Desenhos" },
  { id: "branch", label: "Branches" },
  { id: "commit", label: "Commits" },
  { id: "mr", label: "Merge requests" },
  { id: "library", label: "Bibliotecas" },
  { id: "template", label: "Templates" },
];

export function auditActionLabel(action: string): string {
  return AUDIT_ACTION_LABELS[action] ?? action;
}

const FIELD_LABELS: Readonly<Record<string, string>> = { name: "nome", access: "visibilidade", defaultRole: "papel padrão" };
const ACCESS_LABELS: Readonly<Record<string, string>> = { tenant: "toda a empresa", restricted: "restrito", private: "privada" };

function show(field: string, value: unknown): string {
  if (field === "access" || field === "visibility") return ACCESS_LABELS[String(value)] ?? String(value);
  if (field === "defaultRole") return projectRoleLabel(String(value));
  return String(value ?? "—");
}

/** Resumo em uma linha do que mudou, a partir dos detalhes do evento. */
export function auditDetailText(event: ApiAuditEvent): string {
  const d = event.details;
  const str = (key: string) => (typeof d[key] === "string" ? (d[key] as string) : null);
  const parts: string[] = [];
  switch (event.action) {
    case "user.role_changed":
      parts.push(`${tenantRoleLabel(str("from") ?? "—")} → ${tenantRoleLabel(str("to") ?? "—")}`);
      break;
    case "invite.created":
    case "invite.resent":
    case "invite.accepted":
    case "user.created":
    case "user.deleted":
      if (str("role")) parts.push(tenantRoleLabel(str("role")!));
      break;
    case "project.created":
      if (str("access")) parts.push(show("access", d.access));
      break;
    case "project.updated": {
      const changes = (d.changes ?? {}) as Record<string, { from: unknown; to: unknown }>;
      for (const [field, change] of Object.entries(changes)) {
        parts.push(`${FIELD_LABELS[field] ?? field}: ${show(field, change.from)} → ${show(field, change.to)}`);
      }
      break;
    }
    case "project.member_set":
      parts.push(`${str("project") ?? ""}: ${d.from ? projectRoleLabel(String(d.from)) : "novo"} → ${projectRoleLabel(String(d.to))}`);
      break;
    case "discipline.created":
    case "discipline.updated":
      if (Array.isArray(d.layers)) parts.push(`camadas: ${d.layers.join(", ")}`);
      if (typeof d.users === "number") parts.push(`${d.users} responsável(is)`);
      break;
    case "mr.reviewed":
      parts.push(d.decision === "approved" ? "aprovado" : "rejeitado");
      break;
    case "mr.merged":
    case "mr.created":
      parts.push(`${str("source") ?? ""} → ${str("target") ?? ""}`);
      break;
    case "commit.created":
      parts.push(`${str("drawing") ?? ""} · ${str("branch") ?? ""}`);
      break;
    case "library.created":
    case "library.updated":
      parts.push(`${d.blocks ?? 0} bloco(s)`);
      if (d.visibility && typeof d.visibility === "object") {
        const v = d.visibility as { from: unknown; to: unknown };
        parts.push(`visibilidade: ${show("visibility", v.from)} → ${show("visibility", v.to)}`);
      }
      break;
    case "template.created":
    case "template.updated":
      parts.push(`${d.layers ?? 0} camada(s)`);
      if (d.visibility && typeof d.visibility === "object") {
        const v = d.visibility as { from: unknown; to: unknown };
        parts.push(`visibilidade: ${show("visibility", v.from)} → ${show("visibility", v.to)}`);
      }
      break;
    case "drawing.checkout":
      if (str("message")) parts.push(`commit "${str("message")}"`);
      break;
    default:
      if (str("project")) parts.push(`projeto ${str("project")}`);
      if (str("drawing")) parts.push(`desenho ${str("drawing")}`);
  }
  return parts.filter((part) => part !== "").join(" · ");
}
