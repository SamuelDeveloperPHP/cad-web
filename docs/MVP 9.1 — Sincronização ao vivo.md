# MVP 9.1 — Sincronização ao vivo do desenho (versão completa)

Quem tem o mesmo desenho da nuvem aberto vê as alterações dos outros **na hora**, sem salvar, recarregar nem mesclar: o servidor mantém o documento ao vivo de cada desenho, recebe as alterações como **deltas** pequenos, aplica na ordem de chegada e difunde. O desfazer de cada pessoa continua só dela. Complementa o MVP 9.0 (presença, cursores e bloqueios), que segue valendo: o servidor agora também recusa alteração de entidade bloqueada por outra pessoa.

## Modelo

- **Delta de documento** (`cad-core/src/documentDelta.ts`, puro): a diferença entre dois documentos em termos de itens das coleções `entities`, `layers`, `dimensionStyles`, `blocks` (chave `name`) e `layouts` (com sub-delta para as entidades de cada layout) e de campos simples. `remove` → `update` (no lugar) → `nested` → `insert` (em corridas ancoradas por `after`; âncora ausente vai para o fim). `diffDocumentDelta` / `applyDocumentDelta` são inversos (inclusive a ordem das entidades), preservam a referência dos itens que não mudaram e têm caminho rápido para a mesma sequência de chaves e para acréscimo no fim. `splitDocumentDelta` divide deltas enormes (~2 MB) em várias operações.
- **Campos de sessão** (`activeLayerId`, `activeDimensionStyleId`, `displayUnit`) não viajam: cada pessoa tem a sua camada ativa. Se outra pessoa apaga a camada/estilo ativo, o motor escolhe uma que exista.
- **Servidor sequenciador**: cada operação ganha uma revisão (`rev`); quem enviou recebe `ack`, os demais recebem `remote-op`. Itens são independentes: **o último a escrever vence, por item** (duas pessoas mexendo no mesmo item sem bloqueio acabam com a versão da última a chegar; todos convergem para a mesma).
- **Cliente otimista** (`apps/web/src/services/liveSync.ts`, `LiveSync`): guarda `shadow` (réplica do servidor), `pending` (operações locais já na tela e ainda não confirmadas) e mostra sempre `pending` sobre `shadow`. Operação de outra pessoa → atualiza `shadow` e recalcula o que se vê (entregue ao histórico por `applyExternal`, sem virar operação). Recusa (`nack`) tira só aquela operação e o comando sai das pilhas de desfazer (`CommandHistory.forget`). Revisão fora de ordem ou operação que não se aplica → reconecta e recomeça do retrato.
- **Desfazer/refazer com alterações dos outros** (`CommandHistory.trackExternalChanges`/`applyExternal`): cada comando guarda a "pegada" (itens que tocou); se houve alteração externa depois dele, desfazer/refazer aplica só a diferença **restrita à pegada**. Assim `Clear`, `Redefine` e outros comandos que restauram retratos inteiros não apagam o trabalho dos outros. `subscribe` emite `HistoryChange` (execute/undo/redo/replace + delta preguiçoso).
- **Reconexão**: o cliente tem um `clientId` estável por sessão; o servidor guarda a última operação aplicada por `userId:clientId` (`lastRef`). Ao reconectar, o retrato traz `lastRef`: as operações já aplicadas são descartadas da fila e as demais são reenviadas (operações repetidas nunca se aplicam duas vezes). Sem rede o usuário segue editando (fila de até 200 operações / 20 MB; depois os comandos são recusados com aviso).
- **Troca do documento inteiro** (salvar por fora pela API ou checkout de um commit): o servidor substitui o documento ao vivo e manda a todos um retrato novo (`snapshot-begin reason:'reset'`, com `cause` e `by`); o desenho de todos é substituído, o desfazer zera e a faixa avisa "fulano ... o desenho na tela foi atualizado". Operações enviadas logo antes valem sobre o documento novo.

## Backend (`apps/api/src/modules/realtime/`) — nunca importa o kernel

- `jsonDelta.ts`: validação zod estrita do delta (coleções permitidas, nomes de campo seguros, sem campos de sessão, sem `__proto__`/`id`/`schemaVersion`), aplicação genérica sobre JSON puro (reimplementa a semântica do kernel; **conformidade garantida por vetores de teste compartilhados** — `packages/cad-core/test-vectors/document-delta.json`, gerado pelo kernel e lido pelo teste da API) e `touchedEntityIds` (inclui entidades de layouts removidos/inseridos).
- `liveDocument.ts` / `liveRooms.ts`: um documento ao vivo por desenho (carregado do banco na primeira entrada, no formato nativo do arquivo), `rev`, `lastRef` por cliente, **gravação no banco** com debounce (2 s; no máximo 10 s), serializada por sala, forçada ao ler o desenho (`GET`), ao commitar, ao salvar (mensagem `save`), quando o último participante sai e ao encerrar o servidor.
- `protocol.ts` (v2): `join` agora leva `clientId`; cliente → `op{ref,delta}`, `save{ref?}`; servidor → `welcome{live:{rev,lastRef}}`, `snapshot-begin{reason:'join'|'reset', rev, lastRef, parts}` + `snapshot{seq,data}` (partes de 512 KB), `remote-op{rev,by,delta}`, `ack{ref,rev}`, `nack{ref,reason,message,ids?}` (`locked`, `forbidden`, `invalid`, `too-large`, `not-ready`), `saved{ref?,at,rev}`. Mensagens até 16 MB; conexões com mais de 64 MB represados são encerradas.
- `realtime.server.ts`: confere permissão de edição a cada operação (visualizador recebe, mas não envia), bloqueios por sessão (`lockedByOthers`), repetição por `lastRef`, e difunde na ordem de revisão. Hub ganhou `flushDrawing`, `resetDrawing` (PUT de desenho e checkout trocam o documento ao vivo) e `dropDrawing` (excluir o desenho fecha as sessões, 4404, sem regravar). `DrawingUpdateKind` agora é só `commit`/`merged`.
- Auditoria: nova ação `drawing.live_edited` (um evento por sessão que enviou operações, ao sair, com `operations` e `seconds`); `save` ao vivo registra `drawing.saved` com `live:true`.

## cad-io

- `liveWire.ts`: ponte entre o delta do documento em memória e o do arquivo (`units`↔`unit`), `liveDocumentFromWire` (retrato → documento, validado) e `checkLiveDelta`, que **descarta itens inválidos recebidos de outras pessoas** (entidades, camadas, blocos e layouts, com as mesmas regras do documento inteiro) e conta quantos. `json.ts` exporta `validateCadEntityItem`, `validateBlockDefinitionItem`, `validateLayoutItem`, `validateLayerItem`.

## App (`apps/web`)

- `services/collaboration.ts`: protocolo v2 (clientId, retrato remontado em pedaços, `LiveHandler`, `sendOp`, `sendSave`, `reconnectNow`); avisos de commit/merge/troca do documento.
- `useCadStore`: `live` (ponte: histórico do desenho + `publish`, que atualiza a tela, tira da seleção o que sumiu e sai do layout que foi apagado). Com um **bloco em edição** nada muda na tela até fechar a edição (o desenho de cima já recebeu tudo); `BSAVE` recusado pelo guarda mantém a edição aberta com aviso.
- `useCollaboration`: cria sessão + motor, instala o guarda combinado: bloqueios de outras pessoas **e** sincronização pronta / permissão de edição / fila de envio.
- `CadCollabBar`: segundo selo com o estado ("Sincronizado", "Sincronizando...", "Sem conexão (N pendentes)", "somente leitura"); o botão Recarregar saiu (o desenho já está atualizado).
- `CadCloudPanel`: **Salvar** passa pelo canal ao vivo (grava o documento ao vivo no banco; nunca sobrescreve o desenho dos outros); **commit** espera o servidor confirmar o que foi editado.

## Testes

- cad-core: `documentDelta.test.ts` (27, incluindo 300 idas e voltas aleatórias), `historySync.test.ts` (12), `documentDelta.vectors.test.ts` (vetores compartilhados). Total 319.
- cad-io: `liveWire.test.ts` (6). API: `jsonDelta.test.ts` (10, com os vetores do kernel), `realtimeLive.test.ts` (15: retrato na entrada, ordem de revisões, concorrência, bloqueio, layout removido, visualizador, deltas inválidos, reenvio por `lastRef`, gravação por leitura/commit/salvar/saída/espera, PUT e checkout, exclusão, auditoria) e `realtime.test.ts` atualizado. Total API 172.
- Web: `liveSync.test.ts` (47) com um **servidor simulado** (filas por conexão, entrega em ordem aleatória, quedas de rede, recusas): retrato, convergência de 3–5 clientes com comandos aleatórios (criar, mover, atualizar, apagar, camadas, desfazer, refazer) em 29 sementes, camada ativa local, recusa por bloqueio, desfazer com alterações alheias, visualizador, fila offline sem repetir operações, troca do documento, revisão fora de ordem, itens inválidos, salvar e `whenSynced`; `collaboration.test.ts` (20).
- E2E no Chromium (dois usuários + visualizador, API completa sobre PGlite): A desenha e B vê na hora (e vice-versa); Ctrl+Z de A remove só a linha de A; salvar grava no banco sem aviso de troca; commit contém o que está na tela; recarregar B traz tudo; visualizador vê, não desenha ("Somente leitura") e recebe as linhas dos outros; **queda real da conexão** (WebSocket derrubado e impedido de voltar): "Sem conexão (2 pendentes)", B segue desenhando, ao reconectar tudo converge e o banco fica com as três linhas. Sem erros de console.
- Medido com 50 mil entidades: comando + delta 2 ms; aplicar operação remota 5 ms; retrato de 5 MB em ~40 ms (parse + validação).

## Limites conhecidos

- O estado fica em memória de **uma instância** da API (sem Redis/pub-sub): várias instâncias exigem afinidade por conexão.
- Conflito no mesmo item (sem bloqueio) é "último a escrever vence, por item"; **layouts e definições de bloco são unidades indivisíveis** (duas pessoas editando o mesmo bloco ou o mesmo layout ao mesmo tempo: a última vence) e as definições de bloco não são bloqueáveis.
- Reordenar entidades é transmitido como remover + reinserir.
- Se uma operação for recusada depois de outras que dependiam dela, as seguintes seguem a regra do servidor (itens ausentes são ignorados); o desfazer do comando recusado é descartado.
- Uma alteração enorme (importar dezenas de milhares de entidades) vira várias operações; se uma delas for recusada no meio, as anteriores já valem.
- O retrato é lido e validado na thread principal (≈40 ms para 5 MB; desenhos de dezenas de MB podem travar a tela por instantes ao abrir).
- Abrir arquivo local, importar ou abrir um commit no editor encerra a sessão ao vivo (como no 9.0); operações ainda na fila offline nesse momento se perdem.
- Edição de bloco: o que os outros fazem aparece na tela só ao fechar a edição; o histórico próprio do bloco não é sincronizado até o `BSAVE`.
- Não testado com dezenas de pessoas simultâneas nem atrás de proxies que cortam WebSocket.
