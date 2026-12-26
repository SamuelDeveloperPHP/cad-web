# MVP 8.5 — RBAC (papéis e permissões) — versão completa

Controle de acesso por papel na empresa e por projeto, aplicado em toda a API, mais a gestão de equipe e de acesso no painel Nuvem.

## Modelo

**Papel na empresa** (`users.role`): `admin` · `member` · `guest`.
**Papel no projeto**: `viewer < editor < maintainer < owner` (cumulativo).

| Permissão de projeto | Papel mínimo |
| --- | --- |
| `project:read`, `member:read`, `drawing:read`, `version:read` | viewer |
| `drawing:create`, `drawing:write`, `version:write` (branch, commit, checkout), `mr:create` | editor |
| `mr:review`, `mr:merge`, `drawing:delete` | maintainer |
| `project:update`, `project:delete`, `member:manage` | owner |

Permissões de empresa: `project:create` (admin, member), `user:read` (todos), `user:manage` (admin).

**Papel efetivo no projeto** (`resolveProjectRole`, puro e testado):
1. `admin` da empresa → `owner` em todos os projetos;
2. membro explícito (`project_members`) → o papel dele, que **sobrepõe** o implícito (serve para rebaixar);
3. projeto com `access = tenant` → `default_role` (viewer/editor/maintainer), exceto para `guest`;
4. senão, sem acesso. Valores desconhecidos nunca concedem poder.

Quem cria um projeto vira `owner` explícito. Projetos antigos nascem `tenant` + `editor` (o comportamento anterior, em que todos da empresa editavam).

## Backend (`apps/api`)

- **Schema / migration `0004_rbac`:** tabela `project_members` (única por projeto+usuário, cascade com projeto/usuário/empresa), `projects.access` e `projects.default_role`.
- **`authenticate` relê o usuário no banco** a cada requisição: o papel vem do banco, não do JWT. Mudar o papel ou remover o usuário vale na hora, mesmo com token válido (usuário removido → 401).
- **Autorização** (`modules/rbac/access.ts`): `authorizeProject` / `authorizeDrawing` / `requireTenantPermission`. **404** quando o usuário não enxerga o projeto (não revela a existência; vale também para desenho, branch, commit e MR do projeto), **403** quando enxerga mas o papel não basta. `HttpError` tratado pelo `errorHandler`.
- **Rotas protegidas:** projetos, desenhos, branches/commits/checkout e merge requests exigem as permissões da tabela (editor abre MR; só maintainer/owner revisam e mesclam). Respostas de projeto e de `GET /drawings/:id` trazem `role` e `permissions`; `GET /projects` lista só os visíveis.
- **Usuários** (`modules/users`): `GET /users` (todos), `POST /users` (admin cadastra com senha inicial), `PATCH /users/:id` (papel e/ou redefinição de senha), `DELETE /users/:id`; `PATCH /me/password` (senha atual obrigatória). **Nunca deixa a empresa sem administrador** (rebaixar/remover o último → 409, em transação). Sempre isolado por tenant.
- **Membros:** `GET /projects/:id/members` (com `access` e `defaultRole`), `PUT /projects/:id/members/:userId {role}`, `DELETE ...`; `PATCH /projects/:id` aceita `name`, `access` e `defaultRole`. Usuário de outra empresa não entra como membro.

## App web

- `apiClient` com os novos métodos; seções no painel Nuvem: **Equipe** (`CadTeamSection`: todos veem; admin cadastra, muda papel, redefine senha, remove) e **Acesso ao projeto** (`CadProjectAccessSection`: papel do usuário com a explicação; dono/admin define "quem acessa", papel padrão e membros).
- Botões desabilitados conforme as permissões (novo projeto, salvar como novo, salvar, branch, commit, abrir/revisar/mesclar MR), cada um com a explicação no `title`; papel exibido em cada projeto; sessão revogada (401) volta ao login.

## Testes

- `permissions.test.ts` (matriz, hierarquia, resolução do papel) e `rbac.test.ts` (19 casos de integração com PGlite: gestão de usuários, último admin, papel relido do banco, token de usuário removido, isolamento por empresa, visibilidade restrita, papel explícito × implícito, membros, viewer/editor/maintainer em versionamento e merge). `npm run test --workspace apps/api` → 54.
- E2E no Chromium (admin cadastra membro e convidado, rebaixa a leitor, restringe o projeto, remove usuário) contra a API com PGlite; sem erros além do 401 esperado.

## Fora do escopo

Convite por e-mail e recuperação de senha (exigem serviço de e-mail), auditoria de ações e equipes/grupos. A regra "o autor do MR não aprova o próprio" não foi adotada (um administrador solo precisa conseguir mesclar).
