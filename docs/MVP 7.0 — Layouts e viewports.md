# MVP 7.0 — Layouts e viewports (versão completa)

Espaço de papel: **layouts** (pranchas em mm de papel, A0–A4 ou personalizado) com **janelas (viewports)** sobre o modelo em escala fixa (1:50, 1:100, 1:500…), moldura/legenda ABNT, numeração de folhas, plotagem em PDF por layout e persistência/versionamento junto com o desenho.

## Modelo de dados (`cad-core`)

- `CadDocument.layouts?: CadLayout[]` — `{ id, name, paper { widthMm, heightMm, format?, orientation? }, entities }`. As entidades de um layout ficam em **mm de papel**, Y para baixo, origem no canto superior esquerdo; o modelo não é alterado.
- Entidade `viewport` (só existe em layouts): retângulo em papel (`x, y, width, height`), `center` (ponto do modelo exibido no centro), `scale` (papel : modelo, 1:100 = 0,01), `locked`, `frozenLayerIds` (camadas congeladas só nesta janela) e `showFrame`. `viewport.ts`: caixa, mover/girar/escalar/espelhar/esticar, `VIEWPORT_STANDARD_SCALES`, `parseViewportScale`, `fitViewportScale` (maior escala padrão em que o modelo cabe, 95 %), conversões modelo ↔ papel respeitando `document.units`.
- `layouts.ts`: `createLayout` (papel, folha ABNT opcional inserida na escala 1 com campo ESCALA preenchido, janela principal acima da legenda), `createLayoutFromSheet` (layout a partir de uma folha do modelo, com a janela enquadrando o trecho da folha), `duplicateLayout`, `numberLayoutSheets`/`NumberLayoutsCommand`, `layoutSheetIndex`, comandos com undo/redo: `AddLayoutCommand`, `RemoveLayoutCommand`, `RenameLayoutCommand`, `SetLayoutPaperCommand`, `MoveLayoutCommand`, `CreateViewportCommand` (cria a camada VIEWPORTS junto e a remove no desfazer).
- **Edição dentro do layout com um único histórico linear**: `LayoutScopedCommand(layoutId, comando)` executa o comando de qualquer ferramenta sobre o *documento de trabalho* do layout (`layoutWorkingDocument`: entidades do layout, unidades em mm) e mescla de volta (`mergeLayoutWorkingDocument`: camadas/blocos/estilos novos entram no desenho; entidades vão para o layout). Assim todas as ferramentas, painéis, grips e snaps funcionam no papel sem código duplicado, e desfazer/refazer atravessa Modelo e layouts.
- Diff e merge (versionamento): layouts entram como unidades inteiras por id (`DocumentDiff.layouts`; conflitos `modified-both`/`modified-deleted`/`added-both`).

## `cad-io`

- JSON: layouts e viewports validados e gravados (inclusive o gravador em pedaços). SVG ignora layouts (só o modelo).
- PDF (`plot/`): `PlotArea { kind: "layouts", ids? }` — **uma página por layout** no tamanho do papel, escala 1:1 em papel; entidades do layout + cada janela com o modelo recortado pela moldura, na escala da janela e com as camadas congeladas ocultas; molduras por último. Corrigido de passagem: escala fixa de plotagem agora respeita `document.units`.

## `cad-renderer`

- `LayoutRenderJob` (`layoutRender.ts`): papel (folha, borda, sombra) → entidades do layout → cada janela recortada (reusa `DocumentRenderJob`, com fatias de tempo e cancelamento) → molduras. `viewportContentViewport` dá o viewport do conteúdo de uma janela.

## `cad-tools` e `cad-geometry`

- `ViewportTool` (`viewport`, aliases `mview`, `vport`, `vp`): dois cantos ou `largura,altura`; escala ajustada ao modelo (`ToolContext.layout.modelBounds`).
- Janela selecionável pelas 4 arestas (com leve prioridade sobre a moldura da folha), snaps nos cantos/meios e **grips de retângulo** sem rotação (`entityGrips.ts`).

## App (`apps/web`)

- **Abas de layout** no rodapé do editor (`CadLayoutTabs.tsx`): Modelo | layouts | “+”; duplo clique renomeia; menu de contexto (renomear, duplicar, mover, numerar folhas, excluir). Comandos `model`/`modelo` e `layout [nome]`.
- **Novo layout** (`CadLayoutDialog.tsx`, ribbon Inserir → Layout): nome, A0–A4/personalizado, orientação, moldura e legenda ABNT com campos e linhas de revisão, numeração, janela principal. Um único desfazer.
- **Propriedades da janela** (`CadPropertiesPanel.tsx`): escala (lista NBR 8196 + personalizada n:m), centro X/Y na unidade de trabalho (Y para cima), posição/tamanho em mm, travada (bloqueia escala e centro), moldura visível, camadas congeladas na janela, **Ajustar à extensão** e **Ir ao modelo** (abre o Modelo enquadrando o que a janela mostra).
- Lista de folhas: botão **Layout** por folha (cria o layout a partir dela). Plotagem: área “Layouts”, com seleção de quais (papel/escala/margem fixos pelo layout). Exportar JSON/SVG/DXF/CSV, nuvem e templates usam sempre o desenho inteiro; diálogos de nível do modelo (folha, templates, novo desenho) voltam ao Modelo antes de abrir.
- `useCadStore`: `modelDocument` (desenho completo) × `document` (documento de trabalho do espaço ativo), `activeLayoutId`, memória de viewport por espaço, retorno ao Modelo se o layout some (desfazer/excluir). Edição de bloco não abre dentro de layout.

## Testes

- cad-core `layouts.test.ts` (24) e `diff.test.ts`; cad-io `layouts.test.ts` (5) + PDF de layouts em `plot.test.ts`; cad-renderer `layoutRender.test.ts` (4). Todos os pacotes: geometry 327, core 254, renderer 37, tools 326, io 234, library 49, api 118, scripts 11.
- E2E no Chromium: abrir desenho, criar layout A3 com folha e janela → abas e informação de papel; selecionar a janela pela borda, trocar escala 1:50 → 1:100, congelar camada, travar (escala desabilitada), desfazer; desenhar nova janela com a ferramenta; “Ir ao modelo”; duplicar layout e desfazer; comandos `model`/`layout`; plotar layouts → PDF A3 de 1 página conferido com `pdfinfo` e `pdftoppm`; layout persiste após recarregar; sem erros de console.

## Limites conhecidos

- Não há edição do modelo *através* da janela (MSPACE, pan/zoom dentro da janela): o enquadramento se muda por escala/centro numéricos no painel ou por “Ir ao modelo”.
- A janela é sempre um retângulo e não gira; janelas recortadas por polígono não existem.
- Layouts saem em JSON e PDF; **não** entram no DXF nem no SVG exportados (só o modelo).
- A grade não é desenhada no espaço de papel.
- A numeração de folhas dos layouts é pontual (ao criar/“Numerar”); não se refaz sozinha ao excluir ou mover.
- Impressoras reais e conferência no AutoCAD continuam não testadas.
