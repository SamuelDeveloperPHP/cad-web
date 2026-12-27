# MVP 9.0 — Colaboração em tempo real (versão completa)

Presença, cursores e **bloqueio de entidades por usuário** em um desenho da nuvem, por WebSocket. Quem tem o mesmo desenho aberto se vê, vê o cursor do outro e o contorno do que o outro está usando; o que alguém selecionou fica reservado para ele e ninguém mais o altera. O resultado do trabalho continua indo para a nuvem por **salvar / commit / merge request** (não há sincronização ao vivo do conteúdo do desenho — ver limites).

## Backend (`apps/api/src/modules/realtime/`)

- `rooms.ts` (puro, sem rede/banco): `RoomRegistry` — uma sala por empresa + desenho; participantes (sessão = uma aba, cor estável por usuário escolhida entre 12 cores, `canEdit`, último cursor) e bloqueios por entidade com dono (sessão), `kind` (`selection` automático pela seleção · `manual` permanece até liberar). Regras: quem pede primeiro leva; pedir o que já é seu é idempotente (e troca o tipo); só dono libera os próprios; liberar à força exige permissão; sair/cair libera tudo; sem permissão de edição nada é bloqueado; teto de 100 mil bloqueios por sessão.
- `protocol.ts`: mensagens validadas com zod (`join` com o token **na primeira mensagem**, nunca na URL; `cursor`, `cursor-leave`, `lock`, `unlock`, `ping`) e tipos das respostas (`welcome`, `peer-joined/left/updated`, `cursor`, `locks`, `lock-result`, `unlock-result`, `drawing-updated`, `error`).
- `realtime.server.ts`: `createRealtime` liga um `WebSocketServer` (`ws`) ao servidor HTTP em **`/api/v1/realtime`**. Autentica com o mesmo critério do HTTP (`modules/auth/session.ts`: `resolveSession`, usado também pelo middleware `authenticate`) e autoriza com `authorizeDrawing` (`drawing:read` entra; `drawing:write` bloqueia). Defesas: fecha quem não envia `join` em 10 s; origem conferida contra `CORS_ORIGINS`; no máx. 20 sessões por usuário; 400 mensagens/s por conexão; payload de até 4 MB; cursor limitado a 1 a cada 20 ms e descartado para quem está atrasado; ping/pong a cada 30 s derruba conexões mortas (liberando os bloqueios); **a cada 30 s relê usuário e papel** — remoção, redefinição de senha e perda de acesso encerram a sessão; rebaixar para visualizador libera os bloqueios e avisa a sala. Códigos de fechamento: 4400 protocolo, 4401 sessão, 4403 sem acesso, 4404 não encontrado, 4429 limite.
- Nova permissão `drawing:unlock-others` (mantenedor ou acima) para liberar à força o bloqueio de outra pessoa (sessão esquecida).
- Rotas REST avisam a sala (`RealtimeNotifier` em `AppDeps`): salvar desenho (`saved`), commit (`commit`), checkout (`checkout`) e merge de MR (`merged`).
- `server.ts` liga o serviço ao `listen`; `nginx.conf` ganhou `location = /api/v1/realtime` com `Upgrade`/`Connection` e timeout de 1 h.

## Kernel (`cad-core`)

- `entityLocks.ts`: `findLockedViolations(antes, depois, bloqueados)` (puro; compara só os ids bloqueados — referência igual = intacta, senão conteúdo; também dentro de layouts), `createEntityLockGuard`, `CommandRejectedError`.
- `CommandHistory.setGuard(guarda)`: o guarda vê o documento antes e depois de **execute, undo e redo**; ao rejeitar, o documento e as pilhas ficam intactos e lança `CommandRejectedError`. Nenhum comando precisa declarar o que toca: a garantia vale para qualquer ferramenta, grips, painel e desfazer.

## App (`apps/web`)

- `services/collaboration.ts` (sem React): `CollaborationSession` — conecta, entra na sala, guarda pessoas/cursores/bloqueios, reconecta com espera crescente (1 → 15 s) e refaz os bloqueios desejados, não reconecta em erro fatal (mostra o motivo), cursor com limite de envio e some após 10 s parado. Mantém o que o usuário **quer** bloquear (seleção + manuais) e envia só a diferença.
- `useCadStore`: `cloudDrawing` (o desenho da nuvem aberto, agora no store — sobrevive a fechar o painel Nuvem e vale também para a colaboração), `setCommandGuard`, `deselectEntities`; comando recusado mostra "Entidade bloqueada por …" sem derrubar a ferramenta. Abrir arquivo local, desenho novo ou template limpa `cloudDrawing`.
- `useCollaboration`: liga tudo — envia o cursor (espaço Modelo ou layout), transforma a seleção em bloqueio, tira da seleção o que é de outra pessoa (também quando o servidor nega por corrida) e instala o guarda do histórico.
- UI: faixa no canto do editor (`CadCollabBar`: estado, avatares coloridos, aviso "fulano salvou o desenho às HH:MM" com **Recarregar** e confirmação se há alterações locais), camada SVG sobre o canvas (`CadCollabOverlay`: cursores nomeados só de quem está no mesmo espaço; contorno tracejado na cor de quem bloqueou, com o nome; acima de 300 entidades por pessoa vira uma caixa única) e aba **Team** (`CadCollabPanel`: pessoas, quantos bloqueios cada uma tem, **Bloquear seleção** / **Liberar manuais**, e **Liberar** à força para mantenedores).
- Abas do painel direito com seis itens: só a ativa mostra o nome (as demais ficam com o ícone e `title`).

## Testes

- API: `rooms.test.ts` (14: presença, cores, bloqueios, limites) e `realtime.test.ts` (15, com WebSocket real sobre PGlite: entrada/saída, token inválido/sem join/JSON quebrado, desenho de outra empresa/inexistente, timeout do join, limite de sessões, origem, cursor e limite de rajada, bloqueio/negação/liberação, bloqueios existentes e liberação ao sair, visualizador, liberação à força só por mantenedor, avisos de salvar/commit/checkout só para a sala certa, rebaixamento e remoção de acesso, validação de mensagens). Total api 147.
- cad-core `entityLocks.test.ts` (9: violações, recriação sem mudança, layouts, guarda em execute/undo/redo e pilhas). Total core 279.
- Web: `collaboration.test.ts` (15, socket falso: join, reconexão, fatal, cursor, seleção → bloqueio incremental, negação por corrida, manual, visualizador, avisos). `apps/web` ganhou `npm test` (vitest) e `vitest.config.ts`.
- E2E no Chromium (dois usuários, API completa sobre PGlite): ambos abrem o desenho da nuvem e veem "2 pessoas"; o cursor do admin aparece nomeado para a Ana; o admin seleciona por janela e a Ana vê 7 contornos com o nome dele, a aba Team mostra "7 bloq." e a seleção da Ana fica vazia com o aviso "Bloqueada por …"; o Erase sobre a bloqueada não apaga; ao soltar a seleção os contornos somem e a Ana consegue selecionar (o admin passa a ver o bloqueio dela); salvar mostra o aviso ao outro; a saída da Ana libera tudo e o chip volta a "Só você"; sem erros de console.

## Limites conhecidos

- **(Resolvido no MVP 9.1 — Sincronização ao vivo.)** ~~Não há sincronização ao vivo do conteúdo~~: os desenhos de cada pessoa só se encontram por salvar/commit/merge (o aviso diz que alguém salvou; **Recarregar** descarta o local). O bloqueio evita que duas pessoas mexam na mesma entidade, mas salvar sobre o desenho da nuvem continua sendo "último a salvar vence" — para trabalho paralelo use branches e merge requests.
- O estado fica em memória de **uma instância** da API (sem Redis/pub-sub): com mais de uma instância atrás do balanceador, as pessoas precisam cair na mesma (afinidade por conexão).
- O bloqueio é por entidade (inclusive em layouts); alterar a definição de um bloco, camadas ou estilos não é bloqueado.
- Bloqueio e guarda só valem enquanto há conexão: sem rede o usuário edita localmente sem proteção até reconectar.
- Cursores só no Modelo e nos layouts; não há bate-papo, seguir a vista de outra pessoa nem comentários.
- Não testado com muitas pessoas simultâneas (ordem de dezenas) nem atrás de proxies corporativos que cortam WebSocket.
