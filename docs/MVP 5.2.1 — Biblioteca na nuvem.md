# MVP 5.2.1 — Biblioteca na nuvem (versão completa)

Compartilha bibliotecas de blocos (`cad-web.block-library`, ver MVP 5.2) entre os usuários da mesma empresa pela API, usando o RBAC do MVP 8.5.

## Modelo de acesso

| Quem | Pode |
| --- | --- |
| Convidado (`guest`) | nada (403 em tudo; a aba mostra o aviso) |
| Membro (`member`) | listar/ler as bibliotecas da empresa e as próprias; criar; alterar e apagar **as que criou** |
| Admin | tudo, inclusive as privadas e as de usuários removidos |

- Visibilidade: `tenant` (toda a empresa, leitura para os demais) ou `private` (criador + admins). Biblioteca privada de outro usuário responde 404, como nos projetos.
- Isolamento por `tenant_id` em todas as consultas.
- Permissões em `modules/rbac/permissions.ts`: `library:read`, `library:create` (admin, member) e `libraryAccessFor` (puro, testado).

## Backend (`apps/api`)

- Tabela `block_libraries` (migration `0005`): `name`, `discipline`, `description`, `visibility`, `revision`, `block_count`, `data jsonb` (o arquivo, **opaco** para o backend), `created_by` (`set null` ao remover o usuário), datas.
- Rotas sob `/api/v1/libraries` (limite de corpo 25 MB): `GET /` (metadados, sem o conteúdo, com `createdByEmail` e `canEdit`), `POST /`, `GET /:id` (com `data`), `PUT /:id`, `DELETE /:id`.
- Validação do envelope com zod (formato, versão, id, nome, disciplina, `blocks[].id`); a validação completa das entidades é do cliente (`cad-library`). O backend nunca importa kernel nem `cad-library`.
- **Concorrência otimista:** `PUT` exige `baseRevision`; o `UPDATE` só vale se a revisão ainda for a lida (`revision = revision + 1`), senão 409 e nada é sobrescrito.

## App web

- `services/apiClient.ts`: tipos e métodos `listLibraries/getLibrary/createLibrary/updateLibrary/deleteLibrary`; `onTokenChange` avisa login/logout.
- `services/cloudLibraryStore.ts`: store com `useSyncExternalStore`; só baixa o arquivo das bibliotecas cuja revisão mudou; valida com `validateBlockLibrary` (arquivo inválido é ignorado e contado); recarrega sozinho ao entrar/sair da Nuvem. Operações: guardar bloco (existente ou biblioteca nova), publicar biblioteca pessoal (a republicação atualiza a mesma, vínculo guardado em IndexedDB), editar/remover bloco, renomear, alternar visibilidade, excluir, copiar para "Minhas". Em 409 a lista é recarregada e o usuário é avisado.
- Painel Library: aba **Nuvem** (seletor, atualizar, dono, copiar, exportar arquivo, renomear, visibilidade, excluir), as bibliotecas da empresa entram também na busca em "Todas"; inserir/adicionar ao desenho funcionam como nas embutidas; editar/remover bloco quando o usuário pode escrever; "Publicar na nuvem" em Minhas; "Guardar bloco" (painel Blocks) ganhou destino **Nuvem (empresa)**.
- `cad-library`: `saveBlockIntoLibrary` (puro, testado) — id derivado do título sem repetir, guardar de novo atualiza a entrada, resultado validado; usado pelas bibliotecas pessoais e da nuvem.

## Testes

- API (PGlite): 7 de integração (`libraries.test.ts` — CRUD, convidado, privada 404, só criador/admin alteram, 409 de revisão velha, validação, isolamento e criador removido) + 3 de `libraryAccessFor`.
- `cad-library`: 3 de `saveBlockIntoLibrary`.
- E2E no Chromium contra a API real: admin cria empresa/usuários; membro guarda blocos em biblioteca nova da nuvem e publica uma pessoal como privada; admin vê todas, renomeia, copia para Minhas e exclui; convidado recebe o aviso; edição concorrente mostra o aviso de recarga; sem erros de console.

## Limites conhecidos

- Migration `0005` validada só no PGlite (não em PostgreSQL real).
- Não há histórico de versões da biblioteca nem notificação em tempo real: a lista é atualizada ao abrir/entrar ou pelo botão de atualizar.
