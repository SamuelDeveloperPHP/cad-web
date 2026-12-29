# MVP 6.8 — Poligonal e memorial descritivo (versão completa)

A poligonal é o levantamento de um terreno ou de uma linha por **azimutes (ou rumos) e distâncias**, ou por **ângulos horizontais e distâncias**. O engenheiro ou o topógrafo digita (ou cola da planilha) as medidas, vê o **erro de fechamento**, escolhe o **ajuste**, obtém as **coordenadas UTM**, a **área** e o **perímetro**, e o sistema escreve o **memorial descritivo** e desenha a poligonal com o quadro de coordenadas — tudo guardado no desenho, para editar depois.

## Kernel (`cad-geometry`, `src/traverse.ts`)

- **Ângulos**: `parseAngle` (graus decimais ou graus, minutos e segundos: `45°30'20,5"`, `45 30 20.5`, `45-30-20`, `45d30m`), `formatDms`/`formatSignedDms`, `normalizeAzimuth`, `signedAzimuthDifference`, `splitDegrees` (o arredondamento dos segundos já propaga para minutos e graus: nunca sai `59'60"`).
- **Rumos**: `azimuthToBearing`/`bearingToAzimuth`, `formatBearing` (português: `N 45°30'20" L`, `S 30° O`; inglês opcional), `parseBearing` (`N 45°30' E`, `S30W`, `NE 45 30`, só o ponto cardeal; `L` e `E` são Leste, `O` e `W` são Oeste; ângulo acima de 90° ou quadrante sem ângulo é recusado).
- **Cálculo** (`solveTraverse`): poligonal **fechada** (volta ao primeiro vértice), **ligada** (parte e chega a pontos conhecidos, com controle angular opcional pelo azimute do último lado) e **aberta**. Entrada por **direção** (azimute ou rumo de cada lado) ou por **ângulo** (à direita, à esquerda, deflexão à direita ou à esquerda, a partir do azimute do primeiro lado).
- **Fechamento angular**: erro angular com sinal, correção por ângulo (repartida por igual), tolerância `k·√n` informada pela pessoa.
- **Fechamento linear**: erro em N, em E e total, perímetro medido e precisão **1 : N**; ajuste pela **regra da bússola (Bowditch)**, pela **regra do trânsito** ou **sem ajuste** (o erro aparece e o último lado fica com ele); na poligonal ligada o último vértice é o ponto de chegada.
- **Área e perímetro** pela fórmula de Gauss, sentido do caminhamento (horário/anti-horário), ângulos internos de cada vértice e avisos (lados que se cruzam, polígono sem área, tolerâncias vencidas, falta de controle angular).
- Sem dados suficientes devolve uma solução vazia com o motivo em português (o que falta), nunca `NaN`.

## Documento e comandos (`cad-core`, `src/traverses.ts`)

- `CadDocument.traverses?: CadTraverse[]` (opcional, sem mudar o esquema): `id`, `name`, `kind`, `entry`, `angleType`, `adjustment`, `system` (datum, fuso e hemisfério — o sistema **da própria poligonal**), `start` (N e E do primeiro vértice), `startAzimuth`, `end` (chegada e azimute), `stations` (`name`, `azimuth`/`angle`, `distance`, `neighbor`), tolerâncias, `memorial` (imóvel, proprietário, localização, matrícula, responsável, conselho, ART/RRT/TRT, local, data, observações, azimute ou rumo no texto, casas decimais e dos segundos, unidade da área) e `drawing` (linha, vértices, rótulos, quadro, altura do texto, origem do quadro).
- `validateTraverse` (mensagens em português; medida faltando não é erro — a poligonal pode ficar guardada como rascunho — e `planTraverse` diz o que falta para calcular).
- `generateTraverseMemorial`: texto em português do Brasil — identificação (imóvel, proprietário, matrícula, localização), área e perímetro, a **descrição do perímetro** vértice a vértice (`Inicia-se a descrição deste perímetro no vértice P1, de coordenadas N … m e E … m; deste, segue confrontando com …, com azimute de … e distância de … m, até o vértice P2, …, ponto inicial da descrição deste perímetro.`), o parágrafo do sistema (datum, fuso, meridiano central, "coordenadas UTM, azimutes da quadrícula e distâncias horizontais no plano da projeção"), observações, local e data por extenso e o bloco do responsável técnico. Linhas abertas e ligadas viram "memorial descritivo de linha" (extensão, sem área).
- `planTraverse(document, traverse, { createGeoReference? })` — sem mexer no desenho: calcula, monta a tabela de vértices e lados (`traverseRows`), o memorial e as entidades. O desenho (camadas `POLIGONAL`, `POLIGONAL_VERTICES`, `POLIGONAL_TEXTO`, `POLIGONAL_QUADRO`): polilinha, pontos com o nome, rótulos de azimute/rumo e distância de cada lado (para fora do polígono e sempre legíveis) e o **quadro de coordenadas** (a entidade `annotation` do 6.5). As coordenadas UTM da poligonal são levadas ao sistema da georreferência do desenho (`transformUtm`) quando os sistemas diferem; sem georreferência, ela é criada com o primeiro vértice na origem (0,0) no sistema da poligonal.
- `SaveTraverseCommand(traverse, plan?)` grava a definição e, com plano, redesenha (só as entidades de id `<poligonal>:…`) e cria camadas e georreferência — **um desfazer**; `RemoveTraverseCommand` apaga definição e desenho; `findTraverseByEntityId` reconhece a poligonal pelo objeto desenhado.
- `traverseFromOutline` lê uma polilinha ou um retângulo do desenho (`traverseOutlineOf`) como poligonal: coordenadas UTM, azimute e distância de cada lado, sem ajuste.
- Integração: `documentDelta` (coleção `traverses`, a poligonal inteira é uma unidade), `diffDocuments`, `mergeDocuments` (3 vias por poligonal, conflitos `added-both`/`modified-both`/`modified-deleted` com o campo `traverse`).

## Arquivos e API

- `cad-io`: validação JSON (`validateTraverseItem`: enumerações, sistema, coordenadas, medidas opcionais finitas, tolerâncias positivas, faixas das casas decimais), ida e volta por JSON e SVG, item inválido descartado no canal ao vivo.
- `serializeTraverseToCsv` (`traverseReport.ts`): resumo (fechamento, precisão, área, perímetro), "Vértices e lados" (coordenadas ajustadas, azimute, distância, confrontante), "Planilha de cálculo" (azimute e distância medidos, projeções, correções) e, na entrada por ângulos, "Ângulos" (medido, correção, corrigido); `;`, vírgula decimal, BOM e neutralização de fórmulas.
- `parseTraverseTable` (`traverseImport.ts`): lê a planilha colada do Excel ou um CSV/TXT (tabulação, ponto e vírgula ou vírgula; cabeçalho opcional; DMS, decimal, rumo ou só o ponto cardeal; aspas) e devolve os vértices e uma mensagem por linha com problema (`Linha 3: distância "zero" não é um número.`).
- `apps/api`: `traverses` entra na lista de coleções do delta genérico (`jsonDelta.ts`); a API continua sem importar `@cad-web/*`. Vetores de conformidade ampliados (`packages/cad-core/test-vectors/document-delta.json`, dois casos de poligonais).

## App (`apps/web`)

- `CadTraverseDialog.tsx`: janela **Poligonal** (aba Topografia → grupo Poligonal; comandos `POLIGONAL`, `POLIGONAIS`, `MEMORIAL`, `MEMORIALDESCRITIVO`). Abre a poligonal do objeto selecionado (se for o desenho dela), lê os vértices de uma polilinha ou retângulo selecionado, ou abre a primeira/uma nova.
- Tipo (fechada, ligada, aberta), forma de entrada (direção ou ângulo), tipo de ângulo, ajuste, datum/fuso/hemisfério e ponto de partida (e de chegada), tolerâncias opcionais, **tabela de vértices** editável (nome, azimute/rumo ou ângulo em graus-minutos-segundos, distância, confrontante; inserir e remover vértices), direções em azimute ou rumo, **planilha colada ou arquivo** (CSV, TXT, TSV).
- **Resultado ao vivo** enquanto se digita: erro angular e correção, erro e precisão linear (1 : N) com "dentro/acima da tolerância", perímetro, área em m² e ha, sentido, avisos e a tabela de coordenadas ajustadas com azimute, rumo, distância e confrontante de cada lado.
- **Memorial**: campos do imóvel e do responsável, formato das direções, unidade da área, casas decimais; a caixa mostra o texto gerado (alterações à mão valem só para copiar e baixar); **copiar**, **baixar TXT** e **baixar CSV**.
- **Salvar e desenhar** (um desfazer), **Salvar sem desenhar** (só a definição), **Remover**; escala do texto, o que desenhar e a criação da georreferência. Nenhum cálculo no componente: tudo vem de `planTraverse`/`solveTraverse`.
- Histórico da nuvem: a contagem do diff inclui as poligonais.

## Testes

- `cad-geometry/src/traverse.test.ts` (33 casos: ângulos e rumos nas quatro formas, ida e volta, retângulo e triângulo conhecidos, ângulos à direita/esquerda/deflexões, erro angular e tolerância, Bowditch × trânsito × sem ajuste, ligada, aberta, cruzamento, dados faltando), `cad-core/src/traverses.test.ts` (37: validação, planejamento, georreferência criada e conversão de sistema, memorial completo, rumos, linha aberta, desfazer/refazer, remoção, leitura de contorno, delta/diff/merge), `cad-io/src/traverse.test.ts` (9: JSON, SVG, ao vivo, CSV), `cad-io/src/traverseImport.test.ts` (7) e os vetores de delta.
- E2E `e2e/poligonal-memorial.spec.ts` (4 cenários): digitar as medidas com erro de fechamento, tolerância aprovando e reprovando, memorial, arquivos TXT/CSV, desenho com um único desfazer, reabrir e remover; planilha colada com cabeçalho, DMS, rumos, confrontantes e linha com erro; entrada por ângulos com erro angular, correção e tolerância; leitura de um contorno selecionado e gravação sem redesenhar.

## Limites conhecidos

- **Sem ajuste por mínimos quadrados** (Crandall, MMQ): só regra da bússola, do trânsito ou sem ajuste. Sem rede de poligonais encadeadas nem nivelamento.
- **Sem formato de planilha do SIGEF/INCRA** nem outra exigência de cartório ou prefeitura: o memorial segue um modelo comum e **varia entre prefeituras e cartórios**; o responsável técnico precisa conferir o texto antes de assinar. Não há texto de norma embutido.
- **Tolerâncias não vêm de norma**: a pessoa informa a tolerância angular (k·√n) e a linear (1 : N); sem elas o erro aparece mas não é julgado.
- Os azimutes são **da quadrícula UTM** (não geodésicos nem magnéticos) e as distâncias são horizontais **no plano da projeção**: sem redução ao elipsoide, sem fator de escala nem convergência meridiana; uma poligonal medida no terreno precisa chegar convertida.
- A poligonal guarda o **próprio datum e fuso**; o desenho gerado é convertido para o sistema da georreferência do desenho (translações de 3 parâmetros, ≈ 5 m — ver o MVP 6.1.1) e **fica estático**: para atualizar, salve de novo (o desenho antigo da poligonal é substituído).
- O texto do memorial é gerado: alterações feitas à mão na caixa **não** ficam guardadas (use o campo Observações para texto fixo).
- Só lados retos: a poligonal não tem trechos em curva (arcos de circunferência) nem de espiral; um trecho curvo precisa ser dividido em cordas.
- **Não conferido** com dados de campo reais, com o AutoCAD, com o Civil 3D nem com programas de topografia da empresa; os valores de referência dos testes vêm de cálculo próprio (retângulos e triângulos de resposta exata).
