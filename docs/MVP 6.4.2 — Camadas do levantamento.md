# MVP 6.4.2 — Camadas do levantamento (versão completa)

Fecha a pendência que o 6.4.1 deixou aberta: **um levantamento por camada** e **terreno de cada cálculo escolhido pelas camadas**. Antes, todo ponto importado ia para `PONTOS_TOPO` e o alinhamento, as curvas de nível e as cotas misturavam, em silêncio, os pontos de todos os levantamentos do desenho (um "antes" e um "depois" viravam um terreno só). Agora cada levantamento tem a sua camada e cada cálculo lê só as camadas marcadas. Tudo é opcional: desenhos e alinhamentos antigos, sem escolha, continuam valendo todos os pontos, como antes.

## Modelo (`cad-core`)

- **Camada de destino na importação** (`survey.ts`): `SurveyImportOptions.layerName`; `resolveSurveyLayer(document, nome)` devolve `SurveyLayerTarget { id, name, color, existing }`. Nome vazio = `PONTOS_TOPO` (`layer_survey_points`, o comportamento antigo). O nome é limpo (`normalizeSurveyLayerName`: espaços colapsados, até 64 caracteres) e casado **sem diferenciar caixa** com camada existente; camada nova recebe id `layer_survey_<slug>` (`_2`, `_3`… se colidir) e uma cor da paleta. `ImportSurveyPointsCommand` cria a camada se faltar; **um desfazer** remove pontos e camada (a camada que já existia não se perde).
- **Camadas do terreno** (`TerrainLayers`): `layerIds?` (vazio ou ausente = todas as camadas, o comportamento antigo; filtra os pontos e a cota lida para as linhas de quebra) e `breaklineLayerIds?` (ausente = só `LINHAS_QUEBRA`; `[]` = nenhuma; senão as linhas, polilinhas, arcos e splines dessas camadas). Um filtro cujas camadas todas sumiram **não volta a "todas"**: o terreno fica vazio e o aviso diz que a camada não existe mais.
- `collectTerrainSource(document, entityIds?, camadas?)` devolve, além dos vértices e quebras, `layers` (quantos pontos de cada camada entraram) e `notes` (avisos prontos). Aviso de mistura — "O terreno mistura pontos de N camadas (A (x), B (y)). Escolha a camada do levantamento…" — só quando não há filtro **nem** seleção explícita de objetos. `analyzeTerrain` põe esses avisos no começo de `report.warnings`, então `analyzeAlignment`, `planContours` e `planSurfaceVolume` os mostram.
- `terrainLayers(document)` lista as camadas com pontos com cota ou polilinhas/splines com elevação (`id`, `name`, `points`, `lines`, `visible`, `locked`); `breaklineCandidateLayers` e `defaultBreaklineLayerIds` servem à escolha das quebras; `surveyPointLayers` (mesmo formato `{ id, name, count }` de antes) agora vem de `terrainLayers`.
- **Alinhamento**: `AlignmentSurfaceSettings` ganhou `layerIds?` e `breaklineLayerIds?` (guardados no próprio alinhamento); `analyzeAlignment` usa as camadas dele. O perfil de um terreno de 100 m e o de outro de 105 m no mesmo desenho agora saem separados (teste).
- **Curvas de nível**: `ContourPlanOptions.outputName` — cada levantamento gera o **seu conjunto de camadas** (`CURVAS_MESTRAS_<NOME>`, `CURVAS_INTERMEDIARIAS_<NOME>`, `CURVAS_COTAS_<NOME>`, `TIN_<NOME>`); gerar de novo substitui só as camadas do mesmo conjunto (sem nome, o conjunto fixo de sempre). Curvas de dois levantamentos não se apagam.
- **Volume entre superfícies**: `SurfaceSource.breaklineLayerIds?` (camadas das quebras de cada superfície). Corrigida uma inconsistência antiga: com "todos os pontos" e as quebras desmarcadas, a `LINHAS_QUEBRA` ainda entrava; agora desmarcar significa nenhuma quebra (`surfaceTerrainLayers`).
- **Anotações**: cota de nível e declividade do terreno guardam `layerIds` no valor; a tabela de coordenadas guarda `layerIds` (pontos) ou `terrainLayerIds` (vértices com cota do terreno). `createTerrainSampler(document, layerIds?)` filtra pontos, curvas com elevação e TIN; `planAnnotationRefresh` mantém a escolha ao **Atualizar**, com um amostrador por conjunto de camadas.
- `surveyPointsOfDocument(document, entityIds?, layerIds?)`: exportar pontos por camada.
- **Ferramentas** (`cad-tools`): `ToolContext.terrainLayerIds?` (preferência de sessão vinda do app); `LevelMarkTool` e `SlopeMarkTool` leem só essas camadas e gravam a escolha na anotação.

## Arquivos (`cad-io`)

- Validação do JSON para `surface.layerIds`/`surface.breaklineLayerIds` do alinhamento, `value.layerIds` das cotas e declividades do terreno e `source.layerIds`/`source.terrainLayerIds` da tabela (listas de textos; qualquer outro tipo é recusado). Sem mudança de esquema nem de versão: campos ausentes valem como antes.

## App (`apps/web`)

- **Importar pontos**: campo **Camada de destino** (com as camadas que já têm pontos como sugestão). Se o desenho já tem um levantamento, o nome do arquivo vira a sugestão da camada nova; o aviso diz se a camada é nova, se já tem pontos (e que os novos serão somados) e se está oculta ou travada (camada travada bloqueia a importação). O primeiro levantamento, sem nome, continua indo para `PONTOS_TOPO`.
- `CadTerrainLayerPicker.tsx`: `TerrainLayerPicker` (caixas por camada com a contagem de pontos e curvas; nenhuma marcada = todas, com o aviso; camada removida do desenho aparece para ser desmarcada; "Usar todas") e `BreaklineLayerPicker` (padrão = `LINHAS_QUEBRA`; escolha igual à padrão não é gravada).
- Usados em: **alinhamento** (aba Superfície: aviso de mistura, contagem de pontos e quebras do terreno do alinhamento), **curvas de nível** (camadas, quebras e **Conjunto de camadas de saída**, que sugere o nome da camada quando só uma está marcada), **volume entre superfícies** (aviso quando "Todos os pontos" mistura camadas; camadas das quebras de cada superfície), **tabela de coordenadas** (camadas dos pontos e do terreno lido nos vértices) e **Exportar pontos** (nova janela quando há mais de um levantamento e nada selecionado; o arquivo leva o nome da camada).
- Botão **Terreno** (aba Topografia → Anotações) e comando `TERRENO`: camadas lidas pelas próximas cotas de nível e declividades. É estado de sessão (`terrainLayerIds` do `useCadStore`, restrito às camadas que o desenho ainda tem), não vai para o arquivo; a escolha já usada fica na anotação.

## Testes

- `cad-core`: `surveyLayers.test.ts` (21 testes): camada padrão, camada por levantamento, reuso sem diferenciar caixa, colisão de id, limpeza do nome e desfazer, `terrainLayers`, filtro e avisos do terreno (inclusive camada sumida), quebras por camada, alinhamento por camada (perfis 100 × 105, aviso de mistura, sem aviso numa camada), conjuntos de curvas que não se apagam e desfazer, volume com quebras (50 000 m³ exatos), amostrador e atualização das anotações, tabela por camada, exportar pontos por camada, camadas candidatas a quebra.
- `cad-tools`: `annotationTools.test.ts` — a cota lê só as camadas escolhidas e grava a escolha.
- `cad-io`: `roadway.test.ts` e `annotations.test.ts` — ida e volta e recusa dos novos campos.
- E2E (`e2e/camadas-levantamento.spec.ts`, Chromium): dois levantamentos importados pelo diálogo em camadas diferentes (sugestão do nome do arquivo, avisos de camada nova e de camada com pontos), volume entre eles sem mover ponto (20 000 m³), aviso de mistura em "Todos os pontos", curvas só do "antes" com camadas de saída próprias, alinhamento com aviso de mistura que some ao marcar a camada, escolha gravada no arquivo e de volta ao reabrir. Qualquer erro de console reprova.

## Limites conhecidos

- **Não conferido** com Civil 3D nem com dados de campo; nada aqui mexe no cálculo em si, só em quais pontos entram.
- A escolha do terreno das anotações é de **sessão** (cada anotação guarda a sua, mas a preferência volta a "todas" ao recarregar). Anotações antigas continuam lendo todas as camadas.
- Sem migração: pontos já importados seguem em `PONTOS_TOPO`. Para separar levantamentos antigos, selecione os pontos e mude a camada pelo painel de propriedades.
- A origem padrão dos desenhos de seção (`roadwayDrawing.defaultOrigin`) ainda considera todos os pontos do desenho.
- O terreno × terreno continua no fio principal (60 mil pontos ≈ 4 s) e o transporte, só longitudinal; limites de camada de material sem inclinação; o prolongamento do terreno é estimativa.
- Testado no Chromium (headless); outros navegadores e impressora não.
