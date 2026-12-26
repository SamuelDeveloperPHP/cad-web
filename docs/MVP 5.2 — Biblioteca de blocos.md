# MVP 5.2 — Biblioteca de blocos por disciplina (versão completa)

Entrega única: pacote `packages/cad-library` com o formato JSON de biblioteca e um catálogo embutido, mais painel **Library** no app, bibliotecas pessoais e troca de bibliotecas por arquivo.

## Pacote `cad-library`

Depende só de `cad-core`, `cad-geometry` e `cad-io` (nunca de React, cad-tools ou cad-renderer — checado no CI; nenhum pacote do kernel importa o `cad-library`).

- **Formato** (`types.ts`, `library.ts`): `cad-web.block-library` v1 — `{id, name, discipline, version, blocks[]}`; cada `LibraryBlock` tem `id`, `title`, `category`, `tags`, a `definition` do bloco e `dependencies` (blocos aninhados, do mais fundo ao mais raso). Disciplinas: elétrica, hidráulica, mecânica, civil e geral. `validateBlockLibrary`/`parseBlockLibrary`/`serializeBlockLibrary` validam as entidades pelo `validateCadDocument` do cad-io e recusam referências fora das dependências ou circulares.
- **Catálogo embutido** (`catalog/`): 4 bibliotecas, 120 blocos (prefixos `ELE-`, `HID-`, `MEC-`, `CIV-`): fixadores M6–M12 em 6 vistas, rolamentos, engrenagens, molas, símbolos com atributos, símbolos elétricos de planta e unifilar, pontos e válvulas hidráulicas, portas, janelas, pilares, escadas, louças e mobiliário. Escritos com o `SymbolBuilder` (eixo Y para cima, em mm).
- **Busca** (`search.ts`): sem acento, todos os termos (AND), com peso por título, etiqueta, categoria e descrição; filtros por disciplina, biblioteca e categoria.
- **Plano de importação** (`importPlan.ts`): definição idêntica já no desenho é reaproveitada; mesmo nome com conteúdo diferente → renomear (`NOME_2`, com os aninhados remapeados) ou usar o do desenho. Nomes comparados sem diferenciar maiúsculas.
- **Biblioteca do usuário**: `libraryBlockFromDocument` (bloco do desenho + aninhados), `withLibraryBlock`/`withoutLibraryBlock`, `createBlockLibrary`, `addImportedLibrary` (id de biblioteca embutida vira cópia com id novo; mesmo id do usuário substitui ou copia).

## Kernel e ferramentas

- `cad-core`: `AddBlockDefinitionsCommand` (traz as definições ausentes; o desfazer remove só as adicionadas) e `CommandHistory.lastCommand`.
- `cad-tools`: `InsertTool.presetBlock(nome, onFinish)` informa, ao sair da ferramenta, quantos blocos foram colocados.

## App web

- Aba **Library** no painel direito (`CadLibraryPanel.tsx`): busca, chips de disciplina (Todas, Elétrica, Hidráulica, Mecânica, Civil, Minhas), categoria, grade com miniaturas desenhadas pelo `renderDocument2D` (só quando aparecem na rolagem, em cache), detalhes (medidas na unidade de trabalho, atributos, etiquetas) e ações **Inserir** (duplo clique também) e **Adicionar ao desenho**.
- **Inserir** = importar definição + ativar a ferramenta Insert; as definições entram em um único desfazer. Se a inserção termina sem colocar nada, a importação é desfeita (só se ainda for a última operação). Conflito de nome abre a janela "renomear / usar o do desenho".
- **Bibliotecas pessoais** (`blockLibraryStore.ts`): ficam no IndexedDB do navegador (chave `user-block-libraries`, com fallback no localStorage) e valem para todos os desenhos. Botão de biblioteca em cada bloco do painel Blocks abre "Guardar bloco na biblioteca" (título, categoria, etiquetas, descrição, biblioteca existente ou nova); guardar de novo o mesmo bloco atualiza a entrada. Editar, remover, renomear e excluir bibliotecas.
- **Arquivos de biblioteca**: Importar (`.json`, validado; id repetido pergunta substituir ou copiar) e Exportar (`nome.cadlib.json`).

## Fora do escopo

Compartilhamento de bibliotecas na nuvem (backend) e conversão da biblioteca DWG/DXF da empresa (roadmap 5.5). O DXF não é afetado: os blocos inseridos saem como `BLOCK`/`INSERT` nativos como antes.

## Testes

`npx vitest run --root packages/cad-library` (23), `cad-core` (`blocks`, `index`), `cad-tools` (`BlockTools`: `onFinish`). Validado no Chromium: buscar sem acento, inserir e cancelar (sem sobra no painel Blocks), inserir e colocar com atributos, adicionar + desfazer, guardar na biblioteca, exportar/reimportar e persistir após recarregar, sem erros de console.
