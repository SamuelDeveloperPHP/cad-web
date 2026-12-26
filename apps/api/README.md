# apps/api

Backend SaaS do CAD-WEB em **Node.js + Express + TypeScript**.

Este app concentra autenticacao, multiempresa (tenants), permissoes, projetos,
desenhos, branches, commits, merge requests e auditoria. O backend trata o
documento CAD como JSON opaco versionado; nunca importa nem reimplementa o
kernel geometrico (`packages/*`).

## Stack

- Node.js 22 + Express 5
- TypeScript (ESM, `moduleResolution: NodeNext`)
- Drizzle ORM sobre PostgreSQL (`pg`)
- `zod` (validacao), `jose` (JWT), `scrypt` nativo (hash de senha)
- `helmet`, `cors`, `express-rate-limit` e `pino`/`pino-http` (seguranca e logs)
- Vitest + Supertest; os testes usam PGlite (PostgreSQL em WASM), sem banco externo

## Estrutura

```
apps/api/
  Dockerfile             imagem de producao (multi-stage)
  drizzle/               migrations SQL geradas pelo drizzle-kit
  drizzle.config.ts      configuracao do drizzle-kit
  src/
    server.ts            ponto de entrada (valida config, conecta, loga e escuta)
    app.ts               monta o Express (createApp(deps)): seguranca, rotas
    env.ts               leitura/validacao das variaveis de ambiente
    db/                  schema, client (pool pg), migrate, caminho das migrations
    middleware/
      authenticate.ts    valida o JWT e popula req.user
      security.ts        CORS e rate limit das rotas de auth
      notFound.ts        404 em JSON
      errorHandler.ts    500 em JSON (sem vazar detalhes em producao)
    modules/
      auth/              register, login, hash e JWT, schemas
      account/           rotas protegidas /me e /me/password
      users/             gestao de usuarios da empresa (admin)
      rbac/              papeis, permissoes e autorizacao por projeto
      libraries/         bibliotecas de blocos compartilhadas da empresa
      templates/         templates de documento (camadas, linhas, cotas) da empresa
      audit/             trilha de auditoria (registro, consulta e CSV)
    repositories/        consultas de tenants/users e projecoes publicas
    routes/health.ts     GET /health (liveness) e GET /health/ready (readiness)
    test/makeTestApp.ts  backend de teste com PGlite migrado
```

## Variaveis de ambiente

Veja `.env.example`. Para subir o servidor sao obrigatorias `DATABASE_URL` e
`JWT_SECRET` (>= 32 caracteres em producao). Opcionais: `PORT` (3333),
`NODE_ENV` (development), `CORS_ORIGINS` (lista separada por virgula; ausente
reflete a origem — defina em producao), `LOG_LEVEL` (info).

E-mail (convites e redefinicao de senha): `APP_URL` (endereco publico do editor,
base dos links; obrigatorio em producao, ex.: `https://seu-dominio/app/`),
`SMTP_HOST`, `SMTP_PORT` (587), `SMTP_SECURE` (`true` com TLS direto; padrao
`true` so na porta 465), `SMTP_USER`, `SMTP_PASS` e `MAIL_FROM` (obrigatorio com
SMTP). `MAIL_TRANSPORT=smtp|log`: o padrao e `smtp` quando ha `SMTP_HOST` e `log`
caso contrario — no modo `log` o e-mail inteiro (com o link) vai para o log do
servidor e nada e entregue (o convite devolve o link na resposta so fora de producao).

## Comandos

```bash
npm run dev -w @cad-web/api          # sobe em watch via tsx
npm run build -w @cad-web/api        # compila para dist/
npm run start -w @cad-web/api        # roda a versao compilada
npm run test -w @cad-web/api         # testes (Vitest + Supertest + PGlite)
npm run typecheck -w @cad-web/api    # checagem de tipos
npm run db:generate -w @cad-web/api  # gera uma nova migration a partir do schema
npm run migrate -w @cad-web/api      # aplica as migrations no DATABASE_URL
```

## Endpoints

| Metodo | Rota                    | Protegido | Descricao                                   |
| ------ | ----------------------- | --------- | ------------------------------------------- |
| GET    | `/health`               | nao       | Liveness (processo no ar)                   |
| GET    | `/health/ready`         | nao       | Readiness (checa o banco)                   |
| POST   | `/api/v1/auth/register` | nao       | Cria empresa + usuario admin, devolve token |
| POST   | `/api/v1/auth/login`    | nao       | Autentica e devolve token                   |
| POST   | `/api/v1/auth/forgot-password` | nao | Pede o link de redefinicao (202 sempre igual) |
| POST   | `/api/v1/auth/reset-password`  | nao | Troca a senha pelo token do e-mail (204)    |
| POST   | `/api/v1/auth/invitations/lookup` | nao | Dados do convite a partir do token       |
| POST   | `/api/v1/auth/invitations/accept` | nao | Aceita o convite, define a senha, devolve token |
| GET/POST | `/api/v1/users/invitations` | admin | Lista convites pendentes / convida por e-mail |
| POST/DELETE | `/api/v1/users/invitations/:id/resend`, `/:id` | admin | Reenvia (link novo) / revoga |
| GET    | `/api/v1/me`            | sim       | Usuario autenticado + empresa               |
| GET    | `/api/v1/users`         | sim       | Usuarios da empresa (isolado por tenant)    |
| POST   | `/api/v1/users`         | admin     | Cadastra usuario (email, senha, papel)      |
| PATCH  | `/api/v1/users/:id`     | admin     | Altera papel e/ou redefine a senha          |
| DELETE | `/api/v1/users/:id`     | admin     | Remove usuario (nunca o ultimo admin)       |
| GET/POST | `/api/v1/libraries`   | member+   | Lista (sem conteudo) / publica biblioteca de blocos |
| GET/PUT/DELETE | `/api/v1/libraries/:id` | criador/admin escreve | Le, atualiza (`baseRevision`, 409 se velha) e apaga |
| GET/POST | `/api/v1/templates`   | member+   | Lista (sem conteudo) / publica template de documento |
| GET/PUT/DELETE | `/api/v1/templates/:id` | criador/admin escreve | Le, atualiza (`baseRevision`, 409 se velha) e apaga |
| GET    | `/api/v1/audit`, `/audit/export.csv` | admin | Auditoria da empresa (filtros, cursor, CSV) |
| GET    | `/api/v1/projects/:id/audit`, `…/export.csv` | dono do projeto | Auditoria do projeto |
| PATCH  | `/api/v1/me/password`   | sim       | Troca a propria senha                       |
| GET/PUT/DELETE | `/api/v1/projects/:id/members[/:userId]` | owner (gerir) | Membros e papeis do projeto   |
| POST   | `/api/v1/projects`                  | sim | Cria um projeto                        |
| GET    | `/api/v1/projects`                  | sim | Lista os projetos da empresa           |
| GET    | `/api/v1/projects/:id`              | sim | Detalha um projeto                     |
| PATCH  | `/api/v1/projects/:id`              | sim | Renomeia um projeto                    |
| DELETE | `/api/v1/projects/:id`              | sim | Remove um projeto (e seus desenhos)    |
| POST   | `/api/v1/projects/:id/drawings`     | sim | Cria um desenho no projeto             |
| GET    | `/api/v1/projects/:id/drawings`     | sim | Lista desenhos do projeto (sem document) |
| GET    | `/api/v1/drawings/:id`              | sim | Le um desenho (com document)           |
| PUT    | `/api/v1/drawings/:id`              | sim | Salva um desenho (document + nome)     |
| DELETE | `/api/v1/drawings/:id`              | sim | Remove um desenho                      |
| GET    | `/api/v1/drawings/:id/branches`     | sim | Lista as branches do desenho           |
| POST   | `/api/v1/drawings/:id/branches`     | sim | Cria uma branch (de um commit/head)    |
| POST   | `/api/v1/drawings/:id/commits`      | sim | Commit: snapshot do documento atual    |
| POST   | `/api/v1/drawings/:id/checkout`     | sim | Restaura o documento para um commit    |
| GET    | `/api/v1/branches/:id/commits`      | sim | Historico da branch (head -> raiz)     |
| GET    | `/api/v1/commits/:id`               | sim | Commit com o documento (snapshot)      |
| POST   | `/api/v1/drawings/:id/merge-requests` | sim | Abre um merge request (origem->destino) |
| GET    | `/api/v1/drawings/:id/merge-requests` | sim | Lista os merge requests do desenho     |
| GET    | `/api/v1/merge-requests/:id`        | sim | Detalhe do MR (heads, base/LCA, revisoes) |
| POST   | `/api/v1/merge-requests/:id/reviews`| sim | Aprova ou rejeita o MR (auditoria)     |
| POST   | `/api/v1/merge-requests/:id/merge`  | sim | Mescla: grava o commit de merge        |

Autenticacao por `Authorization: Bearer <token>`. Tudo isolado por `tenant_id`.
O corpo JSON tem limite por rota: 64 KB em auth, 256 KB em projetos e 25 MB em
desenhos (documentos CAD sao grandes).

## Seguranca (hardening)

- `helmet` (cabecalhos), `x-powered-by` desligado, CORS restrito por `CORS_ORIGINS`.
- Rate limit nas rotas `/auth` (50 por 15 min) contra forca bruta.
- JWT fixado em `HS256` na verificacao; segredo forte exigido em producao.
- Senhas com `scrypt` e comparacao em tempo constante.
- `pino` redige `authorization`/`cookie` dos logs; limite de 1 MB no corpo JSON.
- Em producao, erros 500 nao vazam detalhes internos.

## Docker

O `docker-compose.yml` (na raiz do repo) sobe a **stack completa** — web (Nginx)
+ API + PostgreSQL + Redis — em qualquer host:

```bash
docker compose up --build
# app em http://localhost:8085 ; a API aplica as migrations e sobe em :3333
```

O Nginx serve o SPA e faz proxy de `/api` para a API (mesma origem, sem CORS). O
build usa a raiz do monorepo como contexto (o workspace npm vive na raiz). Para
rodar so a API: `docker compose up --build api`.

## Proximos passos

Seguir a fase 8 do roadmap: papeis/permissoes (RBAC), projetos e desenhos,
branches e commits (snapshot JSON imutavel), merge requests e integracao com o
app web. Refresh tokens quando necessario.
