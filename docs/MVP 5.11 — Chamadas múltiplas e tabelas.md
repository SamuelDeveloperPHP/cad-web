# MVP 5.11 — Chamadas múltiplas e tabelas (versão completa)

Duas anotações que o engenheiro usa em toda prancha e que faltavam no editor: a **chamada múltipla** (o `MLEADER` do AutoCAD: um texto ou bloco com uma ou mais linhas de chamada que terminam em seta) e a **tabela em grade** (o `TABLE` do AutoCAD: linhas e colunas com texto, células mescladas e bordas, para quadros de esquadrias, legendas, listas de materiais e carimbos). As duas são **objetos editáveis**, não desenhos soltos: o texto, as linhas de chamada e as células podem ser alterados depois, com um único desfazer por edição, e viajam por JSON, SVG, PDF, DXF e CSV.

## Modelo

As duas são novos `kind` da entidade `annotation` que já existia (`kind: "table"` continua sendo a tabela de coordenadas da topografia). São itens comuns de `document.entities`; por isso **não há coleção, delta, diff, merge nem rota nova**: a sincronização ao vivo, o histórico e o merge de três vias já valem para elas, e a API continua tratando o documento como JSON opaco.

- `MultiLeaderEntity` (`cad-core/src/multileaders.ts`): `roots[]` (cada raiz tem a **junção** `joint`, as `lines[]` da ponta até a junção e o trecho horizontal `dogleg` opcional), `content` — `text` (texto, posição, altura, rotação, justificação, espaçamento de linhas, moldura retangular ou circular, negrito, cor), `block` (nome, posição, escala, rotação, atributos) ou `none` —, `leaderType` (`straight`, `spline`, `none`), `arrowType`, `arrowSize`, `gap` e as ancoragens esquerda/direita (0–8, como o `MLEADER` do AutoCAD).
- `GridTableEntity` (`cad-core/src/gridTables.ts`): canto superior esquerdo, rotação, `columnWidths` e `rowHeights` (valores mínimos: a linha cresce para caber o texto), `cells[linha][coluna]` (`text`, alinhamento em nove posições, altura do texto, negrito, cor, preenchimento), `merges`, margens, linha de título e de cabeçalho, estilos de título, cabeçalho e dados, borda externa e interna.
- O desenho é sempre **derivado** por `annotationPrimitives(entity, contexto)`: tela, seleção, snaps, SVG, PDF e DXF usam a mesma geometria, sem armazenar linhas.

## Kernel

- **`cad-geometry`** (`multileader.ts`, `gridTable.ts`, grips em `entityGrips.ts`): caixa do texto, ponto de ancoragem de cada lado, lado da raiz, seta (aberta, preenchida, ponto, nenhuma), linha reta ou **spline suave**, moldura, sublinhado, reancoragem ao mover o texto; na tabela, **normalização de mesclagens**, quebra de texto na largura da coluna, altura que cresce com as linhas, posição de cada célula e de cada borda (a borda interna some dentro de uma mescla), célula sob um ponto. Funções puras, com testes (inclusive de grips).
- **`cad-core`**: criar chamada (`createMultiLeader`), trocar o texto, **adicionar e remover linhas de chamada**, mover, girar, escalar, espelhar e esticar (`transformMultiLeader`, `stretchMultiLeader`), conteúdo em bloco (a inserção é expandida e some no Explode); tabela com `createGridTable`, texto de célula e de faixa, limpar, **mesclar e desfazer mescla**, inserir e excluir linhas e colunas (as mesclagens acompanham), larguras e alturas, papéis de título/cabeçalho/dados, **ajustar colunas ao texto**, colar valores de planilha (`pasteGridTableValues`), dono de uma célula coberta e tamanho total. Explode: a chamada vira linhas, seta e texto (com bloco no conteúdo, o bloco segue como inserção, um nível, como no AutoCAD); a tabela vira linhas e textos. Seleção (a tabela seleciona por toda a área), snaps (as linhas da chamada, com pontas, vértices e junção, e as linhas da tabela), grips e Stretch.
- Toda edição usa o `UpdateEntityCommand` genérico: **um desfazer por edição**.

## Arquivos

- **JSON, canal ao vivo e SVG**: validação das duas formas (`cad-io/src/json.ts`: enumerações, ancoragens, listas de tamanhos coerentes com a grade, mesclagens dentro da tabela), ida e volta exata; SVG com o payload nativo, de modo que reabrir restaura o objeto.
- **PDF**: usa o desenho derivado (texto em fonte padrão ou DejaVu embutida, como o resto).
- **CSV da tabela** (`gridTableCsv.ts`): `serializeGridTableToCsv` (separador `;`, aspas, quebras de linha dentro da célula, BOM para o Excel, apóstrofo que protege texto que começaria como fórmula) e `parseGridTableCsv` (planilha colada com tabulação, `;` ou `,`; o separador é detectado olhando as primeiras linhas, não só a primeira).
- **DXF R2000/R2018 — exportação**: a chamada e a tabela saem como **bloco anônimo com o desenho exato + `INSERT` com XDATA** (`CADWEB_ANNOT`, JSON em pedaços de até 200 caracteres). Em outro programa de CAD aparecem como um bloco com o desenho idêntico ao da tela; **ao reabrir no CAD-WEB o objeto volta editável**, inclusive depois de mover, girar ou escalar o bloco com escala uniforme, e também dentro de layouts. O R12 também grava o bloco e o XDATA (só não tem layouts). Validado com `ezdxf` (leitura e `audit()` sem erros).
- **DXF/DWG — importação nativa**: `MULTILEADER` (`dxfMleader.ts`: raízes, linhas, junção, dogleg, conteúdo em texto ou bloco, tipo de linha, seta, ancoragens, moldura) e `ACAD_TABLE` (`dxfTable.ts`: larguras e alturas, texto, alinhamento, mescla, cor de texto e de fundo das células) viram os objetos editáveis. Um `ACAD_TABLE` que o leitor não consegue interpretar cai no bloco `*T` que o arquivo traz, como era antes.

## App (`apps/web`)

- **Anotar → Chamadas**: botões Chamada, `+ Linha`, `− Linha` e Texto; **Anotar → Tabelas**: Tabela e Editar tabela. Comandos `MLEADER`/`CHAMADA`/`MLD`, `MLEADERSTYLE` (janela de aparência), `MLEADEREDIT`, `TABLE`/`TBL`/`NOVATABELA`, `TABLEEDIT`; `TABELA` continua sendo a tabela de coordenadas da topografia.
- **Chamada**: a janela de aparência (linha reta/spline/sem linha, seta, tamanho, moldura, justificação, ancoragem) é lembrada no navegador; a ferramenta pede ponta, junção e texto (digitado na linha de comando, com `\P` ou `|` para nova linha; Enter vazio cria uma chamada sem texto); a chamada com bloco (da biblioteca ou do desenho) é criada ao clicar a junção. Duplo clique abre o texto; o painel de propriedades edita texto, altura, justificação, moldura, negrito, tipo de linha, seta, tamanhos, ancoragens e adiciona ou remove linhas; grips movem a ponta, a junção e o texto.
- **Tabela**: janela Nova tabela (linhas, colunas, altura do texto, largura da coluna, linha de título e de cabeçalho, **textos iniciais colados de uma planilha**) e **editor de células** (duplo clique, `TABLEEDIT` ou botão): seleção por clique e Shift+clique, texto da célula, inserir/excluir linhas e colunas, mesclar e desfazer, limpar, ajustar colunas ao texto, alinhamento, altura do texto, negrito, cor do texto e do fundo, larguras e alturas, bordas, linha de título/cabeçalho, **colar da planilha (Ctrl+V)**, importar e baixar CSV. Aplicar grava tudo como **um desfazer**; Cancelar não altera nada. Dentro do editor de blocos as duas são bloqueadas (como a tabela de coordenadas).

## Testes

- Unitários: `cad-geometry` (`multileader`, `gridTable`, grips), `cad-core` (`multileaders`, `gridTables`), `cad-io` (JSON, SVG, DXF nativo e ida e volta, `dxfMleader`, `dxfTable`, CSV), `cad-tools` (`calloutTools.test.ts`, 13 testes: ferramentas, edição de linhas, tabela, seleção, snaps, Explode).
- E2E (`e2e/chamadas-tabelas.spec.ts`, 5 cenários): criar chamada pelo ribbon e desfazer; editar pelo painel (texto, aparência, adicionar linha); criar tabela, editar células, mesclar, inserir linha, aplicar e desfazer; comando `TABLE` com planilha colada e duplo clique; exportar JSON/SVG/DXF/PDF e reabrir o DXF com os objetos editáveis.

## Limites conhecidos

- **DWG não é gravado** (só leitura, como no restante do programa).
- **`MULTILEADER` e `ACAD_TABLE` nativos não são exportados**: a escrita desses objetos exige estruturas internas (dicionários, estilos, mapas de conteúdo) que não foi possível conferir num AutoCAD, e um arquivo que o AutoCAD recusasse seria pior que um bloco. Por isso saem como bloco com o desenho exato + XDATA; **só o CAD-WEB reabre como objeto editável**; no AutoCAD aparecem como um bloco.
- A **importação** nativa de `MULTILEADER` e `ACAD_TABLE` foi escrita a partir da especificação do DXF, da saída do `ezdxf` e de arquivos de exemplo montados à mão: **não foi conferida com arquivos reais do AutoCAD**. Os 21 DWGs de `docs/modelos-cad` não têm nenhum dos dois, então a leitura **por DWG** também não foi testada com arquivo real (o leitor `acadrust` pode pular esses objetos).
- Sem `MLEADERALIGN`/`MLEADERCOLLECT`; o `LEADER` antigo continua entrando como polilinha.
- Ancoragem 9 (centro) do `MLEADER` é limitada a 1; a formatação interna do MTEXT (negrito parcial, cores, pilhas) é reduzida a texto simples.
- Tabela importada: simplifica a formatação (fontes, bordas e cores de estilo não são lidas; células com bloco não entram; linha de título e cabeçalho não são deduzidas); o texto de células cobertas por uma mescla é ignorado. O texto é medido por estimativa (0,6 da altura por caractere), então a quebra pode diferir de outros programas.
- Restaurar a partir do XDATA exige escala **uniforme**: um bloco esticado em X e Y diferentes continua como bloco comum, e uma inserção espelhada não volta como objeto.
- Na ferramenta de chamada, linhas extras entram pelo botão/comando de adicionar linha ou pelos grips, não durante a criação; a chamada com bloco não pergunta os valores dos atributos ao ser criada (editam-se depois).
- Não conferido no AutoCAD; E2E só no Chromium.
