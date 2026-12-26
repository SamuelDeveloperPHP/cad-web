# MVP 5.6 — Templates por disciplina (versão completa)

Um desenho novo (ou o já aberto) recebe de uma vez as camadas com cor, tipo e espessura de linha, os estilos de cota e as unidades padronizados de uma disciplina. Há cinco templates embutidos (geral, civil e arquitetura, elétrica, hidráulica e mecânica), templates do usuário (neste navegador), templates da empresa (nuvem) e arquivos `.cadtemplate.json`.

## Tipo e espessura de linha por camada (pré-requisito)

Antes só a entidade tinha tipo de linha (`solid|dashed|dotted`). Agora:

- `LineType` = `solid · dashed · dotted · dashdot · center · hidden` (`cad-core/src/lineTypes.ts`, com o padrão de tela/SVG e o padrão em mm do DXF de cada um) e a **camada** tem `lineType?` e `lineThickness?` (1 = 0,25 mm). Entidade sem valor próprio **herda a da camada** ("por camada"); o valor próprio vence. `resolveLineType`/`resolveLineThickness` são a única regra; novas entidades desenhadas nascem sem valor próprio.
- `ChangeLayerLineStyleCommand` (desfazer exato; `null` remove, `undefined` mantém). Série de espessuras da NBR 8403 em `NBR_LINE_WIDTHS_MM`.
- Renderer (`renderJob.ts`) e SVG (grupo da camada leva `stroke-width`/`stroke-dasharray`; entidade contínua numa camada tracejada grava `stroke-dasharray="none"`; ida e volta mantém a camada). JSON valida os dois campos da camada.
- **DXF** — importação: o `LTYPE` da camada (DASHED, DOT, DASHDOT/PHANTOM/DIVIDE/BORDER → traço e ponto, CENTER, HIDDEN, ACAD_ISO…) e a espessura 370 ficam **na camada**, e a entidade só guarda o que difere dela (antes eram gravados em cada entidade; testes do importador ajustados). Exportação R12/R2000/R2018: tabela `LTYPE` com os seis tipos, tipo (e, nos modernos, espessura) na camada e na entidade. A migração de biblioteca (5.5) continua gravando o estilo da camada nos objetos do bloco (a biblioteca não leva camadas).
- App: painel de camadas com seletor de tipo e de espessura (mm da NBR 8403) por camada; painel de propriedades com "Por camada (…)".

## Kernel (`cad-core/src/documentTemplate.ts`, `templateCatalog.ts`)

- `DocumentTemplate`: id, nome, descrição, disciplina, normas, unidades (`units`/`displayUnit`), camadas, camada ativa (por nome), estilos de cota (tamanhos em **mm de papel**), estilo ativo e `plotScale` sugerida. Dado puro e serializável.
- **Escala de plotagem** (NBR 8196): `scaleDimensionStyle` multiplica texto, seta, afastamento e ultrapassagem pelo denominador (1:100 → texto de 2,5 mm vira 250); o inverso na extração. `PLOT_SCALES` inclui ampliações (2:1, 5:1, 10:1).
- `createDocumentFromTemplate`, `applyTemplateToDocument` (camadas e estilos de mesmo nome — sem diferenciar caixa — são **atualizados** ou **mantidos**; entidades nunca mudam; unidades e ativos só se pedido) e `extractTemplateFromDocument` (ida e volta com o desenho criado).
- `ApplyDocumentTemplateCommand` (um desfazer devolve camadas, estilos, ativos e unidades; relatório do que entrou/atualizou) e `ReplaceDocumentCommand` (desenho novo inteiro, com desfazer do desenho anterior).
- **Catálogo** (`TEMPLATE_CATALOG`): linhas da NBR 8403 (larga/estreita 1:2, série 0,13…2,0 mm; contorno, arestas ocultas tracejadas, eixos e corte em traço e ponto…) e cotas da NBR 10126 (texto de 2,5 e 3,5 mm no papel, ultrapassagem 2 mm, afastamento 1 mm; traço oblíquo em civil/elétrica/hidráulica, seta em geral/mecânica). Civil, elétrica e hidráulica em cm e 1:50; geral e mecânica em mm e 1:1.

## Arquivo (`cad-io/src/templateFile.ts`)

Formato `cad-web.document-template` (versão 1, `.cadtemplate.json`), leitura estrita (cores `#rrggbb`, tipos conhecidos, limites, nomes únicos, estilo ativo existente, versão mais nova recusada), campos desconhecidos ignorados.

## Backend (`apps/api`, migration `0008`)

Tabela `document_templates`; `/api/v1/templates` (listar sem conteúdo, criar, ler, `PUT` com `baseRevision` → 409, apagar) com as mesmas regras das bibliotecas: visibilidade `tenant`/`private`, só o criador ou o admin altera, convidado sem acesso, isolado por empresa; permissões `template:read/create` (`templateAccessFor`); auditoria `template.created/updated/deleted` (filtro "Templates" no painel). O servidor trata o arquivo como JSON opaco (confere só o envelope); a validação completa é do cliente.

## App

- Botão **Novo desenho** abre a janela de templates; botão **Templates** ao lado (`CadTemplateDialog.tsx`), com três modos: **Novo desenho** (em branco ou de um template, um desfazer devolve o anterior), **Aplicar ao desenho atual** (atualizar × manter, ativar camada/estilo, adotar unidade; mostra o relatório) e **Salvar o desenho como template** (nome, descrição, disciplina, normas, escala em que o desenho está; destino: meus, empresa — todos ou privado — ou arquivo).
- Pré-visualização com camadas (cor, amostra do tipo e da espessura, mm) e estilos de cota na escala escolhida; importar/exportar arquivo, renomear, excluir, copiar para os meus, publicar na empresa e mudar a visibilidade (`userTemplateStore.ts` no IndexedDB; `cloudTemplateStore.ts` com revisão otimista).

## Testes

- cad-core `lineTypes.test.ts` (6) e `documentTemplate.test.ts` (17): catálogo válido e só com larguras da NBR 8403, escala, criar/aplicar/extrair, comando com desfazer e refazer, troca do desenho.
- cad-io `templateFile.test.ts` (ida e volta de todo o catálogo, 13 recusas, DXF moderno do desenho de um template) e `dxfLineStyles.test.ts` (importação dos tipos DXF; exportação R12/R2000/R2018; SVG; JSON); renderer (herança da camada); cad-library (estilo da camada na migração).
- api `templates.test.ts` (8) e `permissions.test.ts`.
- E2E no Chromium (API real em PGlite): novo desenho civil 1:100 → camadas e estilos escalados, desfazer/refazer; aplicar elétrica (10 novas, 4 atualizadas) e desfazer; salvar, exportar, importar (substituir), arquivo inválido, renomear; publicar na empresa, membro vê sem editar, convidado sem acesso; sem erros de console.

## Limites conhecidos

- Os **nomes e as cores das camadas** não vêm de norma: a ABNT não padroniza nomes de camada (a NBR 13142, citada no roadmap, trata do dobramento de cópias). O catálogo adota convenções de escritório; a empresa edita e guarda as suas ("Salvar como template").
- O template não leva moldura, selo/legenda (NBR 10068/10582) nem blocos; são entidades, não configuração. Próximo passo natural.
- A migration `0008` foi validada só em PGlite; falta rodar em PostgreSQL real. O DXF com tipos de linha novos não foi aberto no AutoCAD (validação por ida e volta no importador próprio).
