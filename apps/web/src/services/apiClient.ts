// Cliente da API do backend CAD-WEB (apps/api). Concentra a URL base, o token
// de acesso (guardado em localStorage) e as chamadas REST usadas pela interface.

// A URL base e configuravel por VITE_API_URL; o padrao aponta para o backend local.
const RAW_BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? "http://127.0.0.1:3333";
const API_BASE = RAW_BASE.replace(/\/+$/, "");

/** Endereço completo de uma rota da API (para chamadas feitas fora deste módulo). */
export function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}

// Endereço do canal de tempo real (WebSocket) da API; com VITE_API_URL vazio usa a mesma origem da página.
export function realtimeUrl(): string {
  const base = API_BASE === "" ? window.location.origin : API_BASE;
  return `${base.replace(/^http/i, "ws")}/api/v1/realtime`;
}

const TOKEN_KEY = "cad-web:auth-token";

// Quem precisa reagir a login e logout (ex.: bibliotecas da nuvem) se inscreve aqui.
const tokenListeners = new Set<() => void>();

/** Avisa quando o token muda (login, logout ou sessao revogada); devolve a funcao que cancela. */
export function onTokenChange(listener: () => void): () => void {
  tokenListeners.add(listener);
  return () => tokenListeners.delete(listener);
}

/** Le o token de acesso guardado (ou null). */
export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

/** Guarda (ou remove, com null) o token de acesso. */
export function setToken(token: string | null): void {
  try {
    if (token === null) {
      localStorage.removeItem(TOKEN_KEY);
    } else {
      localStorage.setItem(TOKEN_KEY, token);
    }
  } catch {
    // A persistencia do token e melhor esforco.
  }
  tokenListeners.forEach((listener) => listener());
}

export type TenantRole = "admin" | "member" | "guest";
export type ProjectRole = "viewer" | "editor" | "maintainer" | "owner";
export type ProjectAccess = "tenant" | "restricted";

export interface ApiUser {
  id: string;
  email: string;
  role: string;
  tenantId: string;
}

export type LibraryVisibility = "tenant" | "private";

/** Biblioteca de blocos compartilhada (listagem, sem o arquivo). */
export interface ApiLibraryMeta {
  id: string;
  name: string;
  discipline: string;
  description: string | null;
  visibility: LibraryVisibility;
  revision: number;
  blockCount: number;
  createdBy: string | null;
  createdByEmail: string | null;
  canEdit: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Biblioteca completa: `data` e o arquivo `cad-web.block-library` (validado no cliente pelo cad-library). */
export interface ApiLibrary extends ApiLibraryMeta {
  data: unknown;
}

/** Template de documento da empresa (listagem, sem o arquivo). */
export interface ApiTemplateMeta {
  id: string;
  name: string;
  discipline: string;
  description: string | null;
  visibility: LibraryVisibility;
  revision: number;
  layerCount: number;
  dimensionStyleCount: number;
  createdBy: string | null;
  createdByEmail: string | null;
  canEdit: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Template completo: `data` e o arquivo `cad-web.document-template` (validado no cliente pelo cad-io). */
export interface ApiTemplate extends ApiTemplateMeta {
  data: unknown;
}

/** Evento da trilha de auditoria (somente leitura). */
export interface ApiAuditEvent {
  id: string;
  createdAt: string;
  actorId: string | null;
  actorEmail: string | null;
  action: string;
  outcome: "success" | "failure";
  entityType: string | null;
  entityId: string | null;
  entityLabel: string | null;
  projectId: string | null;
  details: Record<string, unknown>;
  ip: string | null;
}

/** Filtros da consulta de auditoria (todos opcionais). */
export interface AuditFilters {
  subject?: string;
  action?: string;
  outcome?: "success" | "failure";
  actorId?: string;
  q?: string;
  /** ISO 8601 com fuso. */
  from?: string;
  to?: string;
}

/** Convite pendente de aceite (nunca traz o token: ele so existe no e-mail). */
export interface ApiInvitation {
  id: string;
  email: string;
  role: TenantRole;
  invitedByEmail: string | null;
  expiresAt: string;
  createdAt: string;
  expired: boolean;
}

/** Resultado de criar/reenviar um convite; `devLink` so vem em desenvolvimento, sem SMTP. */
export interface InvitationResult {
  invitation: { id: string; email: string; role: TenantRole; expiresAt: string; createdAt: string };
  emailSent: boolean;
  devLink?: string;
}

export interface ApiMember {
  userId: string;
  email: string;
  tenantRole: string;
  role: ProjectRole;
}

export interface ApiTenant {
  id: string;
  name: string;
}

export interface ApiProject {
  id: string;
  name: string;
  access: ProjectAccess;
  defaultRole: string;
  /** Papel efetivo de quem consulta e as permissoes que ele concede. */
  role: ProjectRole;
  permissions: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ApiDrawingMeta {
  id: string;
  projectId: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface ApiDrawing extends ApiDrawingMeta {
  document: Record<string, unknown>;
}

export interface AuthResponse {
  token: string;
  user: ApiUser;
  tenant: ApiTenant;
}

export interface ApiBranch {
  id: string;
  drawingId: string;
  name: string;
  headCommitId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ApiCommitMeta {
  id: string;
  parentId: string | null;
  branchId: string;
  message: string;
  authorId: string | null;
  authorEmail: string | null;
  createdAt: string;
}

export interface ApiCommit {
  id: string;
  parentId: string | null;
  branchId: string;
  drawingId: string;
  message: string;
  document: Record<string, unknown>;
  createdAt: string;
}

export interface ApiMergeRequest {
  id: string;
  drawingId: string;
  sourceBranchId: string;
  targetBranchId: string;
  title: string;
  status: string;
  authorId: string | null;
  authorEmail?: string | null;
  mergeCommitId: string | null;
  createdAt: string;
}

export interface ApiReview {
  id: string;
  decision: string;
  comment: string | null;
  reviewerEmail: string | null;
  createdAt: string;
}

export interface ApiMergeRequestDetail {
  mergeRequest: ApiMergeRequest;
  sourceHeadCommitId: string | null;
  targetHeadCommitId: string | null;
  baseCommitId: string | null;
  reviews: ApiReview[];
}

/** Erro de API com o status HTTP, para a interface decidir a mensagem. */
export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  auth?: boolean;
}

// Faz a requisicao, injeta o token quando pedido e normaliza erros em ApiError.
function auditPath(
  filters: AuditFilters,
  options: { projectId?: string; cursor?: string | null; limit?: number },
  csv = false,
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== "") params.set(key, value);
  }
  if (options.cursor) params.set("cursor", options.cursor);
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  const base = options.projectId ? `/api/v1/projects/${options.projectId}/audit` : "/api/v1/audit";
  const query = params.toString();
  return `${base}${csv ? "/export.csv" : ""}${query ? `?${query}` : ""}`;
}

// Baixa um arquivo autenticado (o token vai no cabecalho, entao nao da para usar um link simples).
async function apiBlob(path: string): Promise<{ blob: Blob; truncated: boolean }> {
  const token = getToken();
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, { headers: token !== null ? { Authorization: `Bearer ${token}` } : {} });
  } catch {
    throw new ApiError(0, "Nao foi possivel conectar ao servidor.");
  }
  if (!response.ok) {
    throw new ApiError(response.status, `Erro ${response.status}`);
  }
  return { blob: await response.blob(), truncated: response.headers.get("X-Audit-Truncated") === "true" };
}

async function apiFetch<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (options.auth === true) {
    const token = getToken();
    if (token !== null) {
      headers.Authorization = `Bearer ${token}`;
    }
  }

  const init: RequestInit = {
    method: options.method ?? "GET",
    headers,
  };
  if (options.body !== undefined) {
    init.body = JSON.stringify(options.body);
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, init);
  } catch {
    throw new ApiError(0, "Nao foi possivel conectar ao servidor.");
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const text = await response.text();
  const data: unknown = text.length > 0 ? JSON.parse(text) : null;

  if (!response.ok) {
    const record = (data ?? {}) as { message?: unknown; error?: unknown };
    const message =
      typeof record.message === "string"
        ? record.message
        : typeof record.error === "string"
          ? record.error
          : `Erro ${response.status}`;
    throw new ApiError(response.status, message);
  }

  return data as T;
}

/** Disciplina de um projeto: as camadas (com `*`) e quem pode alterá-las. */
export interface ApiDiscipline {
  id: string;
  name: string;
  layers: string[];
  userIds: string[];
}

export type DisciplineInput = Readonly<{ name: string; layers: string[]; userIds: string[] }>;

/** Operacoes da API usadas pela interface. */
export const api = {
  register(tenantName: string, email: string, password: string): Promise<AuthResponse> {
    return apiFetch<AuthResponse>("/api/v1/auth/register", {
      method: "POST",
      body: { tenantName, email, password },
    });
  },
  login(email: string, password: string): Promise<AuthResponse> {
    return apiFetch<AuthResponse>("/api/v1/auth/login", {
      method: "POST",
      body: { email, password },
    });
  },
  lookupInvitation(token: string): Promise<{ invitation: { email: string; role: TenantRole; tenantName: string; expiresAt: string } }> {
    return apiFetch("/api/v1/auth/invitations/lookup", { method: "POST", body: { token } });
  },
  acceptInvitation(token: string, password: string): Promise<AuthResponse> {
    return apiFetch<AuthResponse>("/api/v1/auth/invitations/accept", { method: "POST", body: { token, password } });
  },
  forgotPassword(email: string): Promise<{ message: string }> {
    return apiFetch("/api/v1/auth/forgot-password", { method: "POST", body: { email } });
  },
  resetPassword(token: string, password: string): Promise<void> {
    return apiFetch<void>("/api/v1/auth/reset-password", { method: "POST", body: { token, password } });
  },
  listInvitations(): Promise<{ invitations: ApiInvitation[] }> {
    return apiFetch("/api/v1/users/invitations", { auth: true });
  },
  createInvitation(email: string, role: TenantRole): Promise<InvitationResult> {
    return apiFetch("/api/v1/users/invitations", { method: "POST", body: { email, role }, auth: true });
  },
  resendInvitation(id: string): Promise<InvitationResult> {
    return apiFetch(`/api/v1/users/invitations/${id}/resend`, { method: "POST", auth: true });
  },
  revokeInvitation(id: string): Promise<void> {
    return apiFetch<void>(`/api/v1/users/invitations/${id}`, { method: "DELETE", auth: true });
  },
  me(): Promise<{ user: ApiUser; tenant: ApiTenant | null }> {
    return apiFetch<{ user: ApiUser; tenant: ApiTenant | null }>("/api/v1/me", { auth: true });
  },
  listProjects(): Promise<{ projects: ApiProject[] }> {
    return apiFetch<{ projects: ApiProject[] }>("/api/v1/projects", { auth: true });
  },
  createProject(
    name: string,
    options: { access?: ProjectAccess } = {},
  ): Promise<{ project: ApiProject }> {
    return apiFetch<{ project: ApiProject }>("/api/v1/projects", {
      method: "POST",
      body: { name, ...options },
      auth: true,
    });
  },
  updateProject(
    id: string,
    patch: { name?: string; access?: ProjectAccess; defaultRole?: "viewer" | "editor" | "maintainer" },
  ): Promise<{ project: ApiProject }> {
    return apiFetch<{ project: ApiProject }>(`/api/v1/projects/${id}`, {
      method: "PATCH",
      body: patch,
      auth: true,
    });
  },
  listMembers(projectId: string): Promise<{ members: ApiMember[]; access: ProjectAccess; defaultRole: string }> {
    return apiFetch(`/api/v1/projects/${projectId}/members`, { auth: true });
  },
  setMember(projectId: string, userId: string, role: ProjectRole): Promise<{ member: ApiMember }> {
    return apiFetch(`/api/v1/projects/${projectId}/members/${userId}`, {
      method: "PUT",
      body: { role },
      auth: true,
    });
  },
  removeMember(projectId: string, userId: string): Promise<void> {
    return apiFetch<void>(`/api/v1/projects/${projectId}/members/${userId}`, {
      method: "DELETE",
      auth: true,
    });
  },
  listDisciplines(projectId: string): Promise<{ disciplines: ApiDiscipline[]; restrictions: { blocked: Array<{ name: string; layers: string[] }>; allowed: string[] } }> {
    return apiFetch(`/api/v1/projects/${projectId}/disciplines`, { auth: true });
  },
  createDiscipline(projectId: string, input: DisciplineInput): Promise<{ discipline: ApiDiscipline }> {
    return apiFetch(`/api/v1/projects/${projectId}/disciplines`, { method: "POST", body: input, auth: true });
  },
  updateDiscipline(projectId: string, disciplineId: string, input: DisciplineInput): Promise<{ discipline: ApiDiscipline }> {
    return apiFetch(`/api/v1/projects/${projectId}/disciplines/${disciplineId}`, { method: "PUT", body: input, auth: true });
  },
  deleteDiscipline(projectId: string, disciplineId: string): Promise<void> {
    return apiFetch(`/api/v1/projects/${projectId}/disciplines/${disciplineId}`, { method: "DELETE", auth: true });
  },
  listUsers(): Promise<{ users: ApiUser[] }> {
    return apiFetch<{ users: ApiUser[] }>("/api/v1/users", { auth: true });
  },
  createUser(email: string, password: string, role: TenantRole): Promise<{ user: ApiUser }> {
    return apiFetch<{ user: ApiUser }>("/api/v1/users", {
      method: "POST",
      body: { email, password, role },
      auth: true,
    });
  },
  updateUser(id: string, patch: { role?: TenantRole; password?: string }): Promise<{ user: ApiUser }> {
    return apiFetch<{ user: ApiUser }>(`/api/v1/users/${id}`, {
      method: "PATCH",
      body: patch,
      auth: true,
    });
  },
  deleteUser(id: string): Promise<void> {
    return apiFetch<void>(`/api/v1/users/${id}`, { method: "DELETE", auth: true });
  },
  listAudit(
    filters: AuditFilters,
    options: { projectId?: string; cursor?: string | null; limit?: number } = {},
  ): Promise<{ events: ApiAuditEvent[]; nextCursor: string | null; total?: number }> {
    return apiFetch(auditPath(filters, options), { auth: true });
  },
  /** Baixa o CSV da auditoria (da empresa ou de um projeto) com os mesmos filtros. */
  exportAuditCsv(filters: AuditFilters, options: { projectId?: string } = {}): Promise<{ blob: Blob; truncated: boolean }> {
    return apiBlob(auditPath(filters, options, true));
  },
  listLibraries(): Promise<{ libraries: ApiLibraryMeta[] }> {
    return apiFetch<{ libraries: ApiLibraryMeta[] }>("/api/v1/libraries", { auth: true });
  },
  getLibrary(id: string): Promise<{ library: ApiLibrary }> {
    return apiFetch<{ library: ApiLibrary }>(`/api/v1/libraries/${id}`, { auth: true });
  },
  createLibrary(library: unknown, visibility: LibraryVisibility): Promise<{ library: ApiLibraryMeta }> {
    return apiFetch<{ library: ApiLibraryMeta }>("/api/v1/libraries", {
      method: "POST",
      body: { library, visibility },
      auth: true,
    });
  },
  updateLibrary(
    id: string,
    baseRevision: number,
    patch: { library?: unknown; visibility?: LibraryVisibility },
  ): Promise<{ library: ApiLibraryMeta }> {
    return apiFetch<{ library: ApiLibraryMeta }>(`/api/v1/libraries/${id}`, {
      method: "PUT",
      body: { baseRevision, ...patch },
      auth: true,
    });
  },
  deleteLibrary(id: string): Promise<void> {
    return apiFetch<void>(`/api/v1/libraries/${id}`, { method: "DELETE", auth: true });
  },
  listTemplates(): Promise<{ templates: ApiTemplateMeta[] }> {
    return apiFetch<{ templates: ApiTemplateMeta[] }>("/api/v1/templates", { auth: true });
  },
  getTemplate(id: string): Promise<{ template: ApiTemplate }> {
    return apiFetch<{ template: ApiTemplate }>(`/api/v1/templates/${id}`, { auth: true });
  },
  createTemplate(file: unknown, visibility: LibraryVisibility): Promise<{ template: ApiTemplateMeta }> {
    return apiFetch<{ template: ApiTemplateMeta }>("/api/v1/templates", {
      method: "POST",
      body: { file, visibility },
      auth: true,
    });
  },
  updateTemplate(
    id: string,
    baseRevision: number,
    patch: { file?: unknown; visibility?: LibraryVisibility },
  ): Promise<{ template: ApiTemplateMeta }> {
    return apiFetch<{ template: ApiTemplateMeta }>(`/api/v1/templates/${id}`, {
      method: "PUT",
      body: { baseRevision, ...patch },
      auth: true,
    });
  },
  deleteTemplate(id: string): Promise<void> {
    return apiFetch<void>(`/api/v1/templates/${id}`, { method: "DELETE", auth: true });
  },
  changePassword(currentPassword: string, newPassword: string): Promise<void> {
    return apiFetch<void>("/api/v1/me/password", {
      method: "PATCH",
      body: { currentPassword, newPassword },
      auth: true,
    });
  },
  listDrawings(projectId: string): Promise<{ drawings: ApiDrawingMeta[] }> {
    return apiFetch<{ drawings: ApiDrawingMeta[] }>(`/api/v1/projects/${projectId}/drawings`, {
      auth: true,
    });
  },
  createDrawing(
    projectId: string,
    name: string,
    document: Record<string, unknown>,
  ): Promise<{ drawing: ApiDrawing }> {
    return apiFetch<{ drawing: ApiDrawing }>(`/api/v1/projects/${projectId}/drawings`, {
      method: "POST",
      body: { name, document },
      auth: true,
    });
  },
  getDrawing(id: string): Promise<{ drawing: ApiDrawing; role: ProjectRole; permissions: string[] }> {
    return apiFetch<{ drawing: ApiDrawing; role: ProjectRole; permissions: string[] }>(
      `/api/v1/drawings/${id}`,
      { auth: true },
    );
  },
  // Só os metadados e a data da última gravação (sem o documento): serve para saber se uma origem de referência mudou.
  getDrawingRevision(id: string): Promise<{ id: string; name: string; projectId: string; updatedAt: string; role: ProjectRole }> {
    return apiFetch<{ id: string; name: string; projectId: string; updatedAt: string; role: ProjectRole }>(
      `/api/v1/drawings/${id}/revision`,
      { auth: true },
    );
  },
  saveDrawing(
    id: string,
    name: string,
    document: Record<string, unknown>,
  ): Promise<{ drawing: ApiDrawing }> {
    return apiFetch<{ drawing: ApiDrawing }>(`/api/v1/drawings/${id}`, {
      method: "PUT",
      body: { name, document },
      auth: true,
    });
  },
  listBranches(drawingId: string): Promise<{ branches: ApiBranch[] }> {
    return apiFetch<{ branches: ApiBranch[] }>(`/api/v1/drawings/${drawingId}/branches`, {
      auth: true,
    });
  },
  createBranch(
    drawingId: string,
    name: string,
    fromCommitId?: string,
  ): Promise<{ branch: ApiBranch }> {
    return apiFetch<{ branch: ApiBranch }>(`/api/v1/drawings/${drawingId}/branches`, {
      method: "POST",
      body: { name, fromCommitId },
      auth: true,
    });
  },
  createCommit(
    drawingId: string,
    branchId: string,
    message: string,
  ): Promise<{ commit: ApiCommitMeta }> {
    return apiFetch<{ commit: ApiCommitMeta }>(`/api/v1/drawings/${drawingId}/commits`, {
      method: "POST",
      body: { branchId, message },
      auth: true,
    });
  },
  checkout(drawingId: string, commitId: string): Promise<{ drawing: ApiDrawing }> {
    return apiFetch<{ drawing: ApiDrawing }>(`/api/v1/drawings/${drawingId}/checkout`, {
      method: "POST",
      body: { commitId },
      auth: true,
    });
  },
  listBranchCommits(branchId: string): Promise<{ commits: ApiCommitMeta[] }> {
    return apiFetch<{ commits: ApiCommitMeta[] }>(`/api/v1/branches/${branchId}/commits`, {
      auth: true,
    });
  },
  getCommit(commitId: string): Promise<{ commit: ApiCommit }> {
    return apiFetch<{ commit: ApiCommit }>(`/api/v1/commits/${commitId}`, { auth: true });
  },
  listMergeRequests(drawingId: string): Promise<{ mergeRequests: ApiMergeRequest[] }> {
    return apiFetch<{ mergeRequests: ApiMergeRequest[] }>(
      `/api/v1/drawings/${drawingId}/merge-requests`,
      { auth: true },
    );
  },
  createMergeRequest(
    drawingId: string,
    body: { sourceBranchId: string; targetBranchId: string; title: string; description?: string },
  ): Promise<{ mergeRequest: ApiMergeRequest }> {
    return apiFetch<{ mergeRequest: ApiMergeRequest }>(
      `/api/v1/drawings/${drawingId}/merge-requests`,
      { method: "POST", body, auth: true },
    );
  },
  getMergeRequest(id: string): Promise<ApiMergeRequestDetail> {
    return apiFetch<ApiMergeRequestDetail>(`/api/v1/merge-requests/${id}`, { auth: true });
  },
  reviewMergeRequest(
    id: string,
    decision: "approved" | "rejected",
    comment?: string,
  ): Promise<{ status: string }> {
    return apiFetch<{ status: string }>(`/api/v1/merge-requests/${id}/reviews`, {
      method: "POST",
      body: { decision, comment },
      auth: true,
    });
  },
  mergeMergeRequest(
    id: string,
    document: Record<string, unknown>,
  ): Promise<{ mergeRequest: ApiMergeRequest }> {
    return apiFetch<{ mergeRequest: ApiMergeRequest }>(`/api/v1/merge-requests/${id}/merge`, {
      method: "POST",
      body: { document },
      auth: true,
    });
  },
};
