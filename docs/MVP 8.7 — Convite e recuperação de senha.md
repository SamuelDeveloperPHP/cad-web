# MVP 8.7 — Convite por e-mail e recuperação de senha (versão completa)

Fecha as pendências do RBAC: o administrador convida pessoas por e-mail (em vez de criar a conta com uma senha que repassa) e qualquer usuário recupera a própria senha. Envio real por SMTP.

## E-mail

- `modules/mail`: `Mailer` com três transportes — `smtp` (nodemailer), `log` (dev: o e-mail vai para o log, nada é entregue) e `memory` (testes). Escolha por `MAIL_TRANSPORT`; o padrão é `smtp` se houver `SMTP_HOST`, senão `log`. Variáveis: `SMTP_HOST/PORT/SECURE/USER/PASS`, `MAIL_FROM` (obrigatório com SMTP) e `APP_URL` (obrigatória em produção: base dos links). `docker-compose.yml` repassa tudo.
- Modelos em pt-BR (texto + HTML com estilos inline), com todo valor escapado (`templates.ts`).

## Links de uso único

- Tabela `user_tokens` (migration `0007`): `purpose` (`invite`/`reset`), e-mail, papel do convite, quem convidou, validade, `used_at`, `revoked_at`. **Só o hash SHA-256 do token é guardado**; o token (256 bits) existe apenas no e-mail. Validade: convite 7 dias, redefinição 1 hora.
- Aceite e redefinição **consomem o token numa transação** (`UPDATE … WHERE used_at IS NULL … RETURNING`): dois cliques simultâneos criam um único usuário.
- Link inválido, expirado, usado, revogado ou de outro tipo → sempre a mesma resposta 400 ("Link invalido ou expirado"). Tokens viajam no corpo (POST), nunca na URL da API.

## Convites (admin, `user:manage`)

`GET/POST /api/v1/users/invitations`, `POST …/:id/resend`, `DELETE …/:id`.
- Convidar com e-mail já cadastrado → 409. E-mail normalizado em minúsculas; novo convite ao mesmo e-mail (ou reenvio) **revoga o link anterior**.
- Se o SMTP falhar, o convite fica criado e a resposta traz `emailSent:false` (o admin reenvia). O token nunca volta na resposta; só com transporte não-SMTP fora de produção vem `devLink` (para trabalhar sem servidor de e-mail).
- Público: `POST /auth/invitations/lookup` (e-mail, empresa e papel do link) e `POST /auth/invitations/accept` (define a senha, cria o usuário com o papel do convite e já devolve o token de acesso). Se o e-mail virou usuário no meio do caminho → 409 e nada é criado.

## Recuperação de senha

- `POST /auth/forgot-password`: resposta **sempre 202 igual**, exista a conta ou não; o envio é feito sem esperar (o tempo não revela a conta). Pedidos do mesmo usuário em menos de 1 minuto são ignorados; um novo pedido invalida o anterior.
- `POST /auth/reset-password`: troca a senha, revoga os demais pedidos e **encerra as sessões abertas** — `users.sessions_valid_from` e a checagem do `iat` do JWT em `authenticate`. O mesmo vale quando o admin redefine a senha de outra pessoa; trocar a própria senha não derruba a sessão atual.
- Mesmas proteções do login: rate limit de `/auth`.
- Login e cadastro agora ignoram maiúsculas/minúsculas no e-mail (`lower(email)`).

## Auditoria

Novas ações: `invite.created`, `invite.resent`, `invite.revoked`, `invite.accepted`, `auth.password_reset_requested` (só conta existente), `auth.password_reset_completed`. Nunca registram o token.

## App web

- `services/accessLink.ts` lê `?invite=`, `?reset=` e `?forgot=1` **uma vez** na carga do módulo (seguro no StrictMode) e remove o token da barra de endereços na hora (fora do histórico e do Referer); o editor abre o painel Nuvem direto.
- `CadAccessLinks.tsx`: aceitar convite (mostra empresa e papel, senha + confirmação), redefinir senha e "Esqueci minha senha" (mensagem neutra). Link de convite inválido/expirado e reutilizado mostram o aviso e o caminho de saída.
- `CadTeamSection`: "Convidar por e-mail" (papel), convites pendentes com vencimento/expirado, reenviar e revogar.
- Site: `/entrar` tem "Esqueci minha senha" (`/app/?forgot=1`).
- Correção: senha errada no login mostrava "Sessão encerrada"; agora mostra "Credenciais invalidas".

## Testes

- API (PGlite): `invitations.test.ts` (14), `recovery.test.ts` (10), `mail.test.ts` (6) — convite/lista/papéis, token só com hash, uso único em paralelo, expirado, reenvio/revogação/substituição, 409 de e-mail já usuário, falha de SMTP, `devLink` oculto em produção, resposta idêntica a conta inexistente, expiração, throttle, sessões antigas derrubadas, auditoria sem token, escape HTML, ambiente.
- E2E no Chromium contra a API real: convidar, reenviar (link antigo morre), aceitar (senhas diferentes, URL limpa), esqueci a senha (conta existente e inexistente), redefinir, senha antiga recusada, login novo, link reutilizado recusado; sem erros de console.

## Limites conhecidos

- Entrega real depende do SMTP do operador (não testada contra um servidor SMTP de verdade; o transporte é o `nodemailer`). Sem `SMTP_HOST` em produção, nada é entregue (aviso no log).
- Não há verificação de e-mail no cadastro da empresa nem autenticação em dois fatores. Migration `0007` validada só no PGlite.
