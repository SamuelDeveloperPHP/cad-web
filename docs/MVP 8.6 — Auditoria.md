# MVP 8.6 — Auditoria de ações (versão completa)

Trilha de auditoria da empresa: quem fez o quê, quando e de onde, para acesso, usuários, projetos, desenhos, versionamento, merge requests e bibliotecas. Somente leitura para todos, inclusive administradores.

## O que é registrado

`modules/audit/actions.ts` é o catálogo (`assunto.acao`):

| Assunto | Ações |
| --- | --- |
| Acesso | `auth.register`, `auth.login`, `auth.login_failed` (senha errada de e-mail conhecido), `account.password_changed` |
| Usuários | `user.created`, `user.role_changed` (de → para), `user.password_reset`, `user.deleted` |
| Projetos | `project.created`, `project.updated` (só campos que mudaram, com valor anterior), `project.deleted`, `project.member_set` (papel anterior → novo), `project.member_removed` |
| Desenhos | `drawing.created`, `drawing.saved`, `drawing.deleted`, `drawing.checkout` |
| Versionamento | `branch.created`, `commit.created`, `mr.created`, `mr.reviewed` (aprovado/rejeitado), `mr.merged` |
| Bibliotecas | `library.created`, `library.updated` (revisão, blocos, mudança de visibilidade), `library.deleted` |

Cada evento guarda: data (UTC), ator (id + **e-mail copiado**), ação, resultado (`success`/`failure`), tipo/id/**nome copiado** do alvo, projeto, detalhes (JSON), IP e user-agent. Nomes e e-mails são cópias, sem chave estrangeira: o registro sobrevive à remoção do usuário, projeto ou desenho. Senhas e conteúdo de desenhos **nunca** entram. Textos vindos do cliente são cortados em 300 caracteres. Login com e-mail desconhecido não é registrado (não pertence a nenhuma empresa).

## Garantias

- **Somente inserção, no banco:** gatilho `audit_events_no_update_delete` (migration `0006`) recusa `UPDATE` e `DELETE`; a API também não tem rota de escrita. Expurgo por retenção exige desativar o gatilho de propósito (procedimento do operador).
- **Melhor esforço:** a gravação acontece depois da ação concluída; se falhar, o erro vai para o log e a ação do usuário não é desfeita nem vira 500 (`recordAudit`).
- Isolada por `tenant_id`; consulta só com permissão.

## Acesso

| Rota | Quem |
| --- | --- |
| `GET /api/v1/audit`, `GET /api/v1/audit/export.csv` | admin da empresa (`audit:read` de empresa) |
| `GET /api/v1/projects/:id/audit`, `…/audit/export.csv` | dono do projeto ou admin (`audit:read` de projeto = `owner`); 404 sem acesso ao projeto, 403 para os demais papéis |

Filtros (query string): `action`, `subject` (prefixo, ex. `project`), `outcome`, `actorId`, `entityType`, `projectId`, `from`/`to` (ISO 8601), `q` (trecho do e-mail de quem agiu ou do nome do alvo; `%` e `_` literais), `limit` (1–200, padrão 50) e `cursor`. Paginação por cursor opaco `(created_at, id)` decrescente, estável e sem repetir eventos; a primeira página traz `total`. O CSV usa os mesmos filtros (UTF-8 com BOM, abre no Excel), neutraliza células iniciadas por `= + - @` e vai até 50 mil linhas (`X-Audit-Truncated: true` quando corta).

## App web

`CadAuditSection` (painel Nuvem): "Auditoria da empresa" para administradores e "Auditoria do projeto" para donos. Carrega só ao abrir; filtros de assunto, ação, texto (com atraso de digitação), período e "só falhas"; lista com rótulos em português e resumo do que mudou (`cloudAudit.ts`); "Carregar mais"; exportar CSV com os filtros atuais.

## Testes

- API (PGlite): 15 em `audit.test.ts` — ciclo de vida completo gerando todas as ações, ator/alvo/projeto/IP, alvo copiado após exclusão, sem registro quando nada muda, login falho sem a senha, só admin lê, filtros, paginação sem perda/repetição, auditoria do projeto (dono × editor × sem acesso), isolamento por empresa, CSV (BOM, cabeçalho, proteção de fórmula), cursor, gatilho recusando UPDATE/DELETE, falha de gravação não derruba a ação e texto longo cortado. Os 64 testes anteriores seguem passando com a migration nova.
- E2E no Chromium contra a API real: membro erra e acerta a senha, cria projeto e desenho; administrador vê os eventos, filtra (falhas, assunto, busca) e baixa o CSV; membro vê só o histórico do projeto e não vê o da empresa; sem erros de console.

## Limites conhecidos

- Atrás de proxy (Nginx), `req.ip` é o do proxy enquanto o Express não tiver `trust proxy` configurado; o IP real depende dessa configuração de implantação.
- Não registra leituras (abrir desenho, listar), nem as saídas (logout não existe no servidor), nem tentativas negadas por permissão (403/404) ou login com e-mail desconhecido.
- Sem retenção automática nem exportação agendada. Migration `0006` validada só no PGlite.
