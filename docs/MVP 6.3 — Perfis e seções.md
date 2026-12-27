# MVP 6.3 — Perfis e seções (versão completa)

Alinhamento (eixo) sobre a superfície do levantamento, com **estaqueamento**, **perfil longitudinal**, **greide** com curvas verticais, **seções transversais** com taludes, áreas de corte e aterro e **linhas de quebra** na triangulação.

## Modelo de dados (`cad-core`)

- `CadDocument.alignments?: CadAlignment[]` — nome, traçado (segmentos de reta e arco em unidades do desenho), ids das entidades de origem, estaca inicial, intervalo, formato (`stake`: 12+7,50 · `km`: 1+247,50), limites da superfície (aresta máxima, ângulo mínimo, contorno), greide (PIVs com estaca, cota e comprimento da curva vertical), seção-tipo, faixa levantada e estacas extras, escalas e posição dos desenhos.
- Estacas, cotas, larguras e áreas em **metros**; o traçado segue `document.units`.
- Os desenhos gerados (planta, perfil, seções) são entidades comuns, com ids `<alinhamento>:<grupo>:<n>`; a linha `…:anchor` guarda a posição — quem move o desenho junto com ela mantém o lugar ao refazer.
- Camadas: `ALINHAMENTO`, `ESTAQUEAMENTO`, `PERFIL_TERRENO`, `PERFIL_GREIDE`, `PERFIL_QUADRO`, `PERFIL_TEXTOS`, `SECAO_TERRENO`, `SECAO_PROJETO`, `SECAO_TEXTOS` e `LINHAS_QUEBRA`.
- `alignments` é uma coleção por id no diff, no merge e no delta da sincronização ao vivo (como os layouts).
- Comandos com um único desfazer: `SaveAlignmentCommand` (alinhamento + desenhos), `RemoveAlignmentCommand` e `MarkBreaklinesCommand`.

## Kernel

`cad-geometry`:

- `tinBreaklines.ts`: triangulação restrita — divide as linhas nas interseções e nos vértices, impõe as arestas por troca de diagonais e restaura Delaunay; relata cruzamentos, conflitos de cota e segmentos não impostos.
- `alignment.ts`: encadeamento de retas e arcos, inversão, ponto/tangente/normal na distância.
- `profile.ts`: perfil do terreno sobre a TIN, em trechos (abre vão fora da superfície).
- `gradeLine.ts`: rampas, curvas verticais parabólicas (K, ponto extremo) e cota do greide.
- `crossSection.ts`: plataforma com declividade transversal, taludes de corte e aterro (H:V), bermas, áreas de corte e aterro.

`cad-core`:

- `roadway.ts`: monta o alinhamento a partir de polilinha, linhas e arcos ligados; estacas; `analyzeAlignment` (perfil, linhas do quadro, seções, áreas, avisos) e sugestão de greide pelo terreno.
- `roadwayDrawing.ts`: eixo estaqueado em planta; perfil com grade de cotas, quadro (estaca, terreno, projeto, corte/aterro, rampa, retas e curvas), PIV/PCV/PTV; seções em colunas com afastamento/cota e áreas.
- `survey.ts`: linhas de quebra (linha, polilinha, arco ou spline na camada `LINHAS_QUEBRA`). A cota de cada vértice vem do ponto topográfico coincidente (1 mm), senão da `elevation` da polilinha/spline, senão é interpolada ao longo da linha; pontas sem cota são descartadas. As curvas de nível passam a respeitar as linhas de quebra.

## `cad-io` e backend

- JSON nativo (inclusive o gravador em pedaços), SVG (metadados) e sincronização ao vivo levam e validam os alinhamentos.
- `roadwayReport.ts`: CSV do perfil, das áreas das seções e dos pontos das seções (`;`, vírgula decimal, BOM).
- `apps/api`: `alignments` na aplicação genérica do delta (sem importar o kernel). Sem migration.
- DXF, SVG e PDF recebem os **desenhos** gerados; o objeto alinhamento não vai para o DXF.

## App (`apps/web`)

- Aba **Topografia**: **Quebra** (marca a seleção) e **Alinhamento**.
- Comandos: `ALINHAMENTO`, `EIXO`, `PERFIL`, `SECOES`, `GREIDE`, `QUEBRA`.
- Janela do alinhamento (`CadAlignmentDialog`): Traçado · Superfície · Greide · Seção-tipo · Desenho · Resultado (prévia do perfil, tabela de estacas e áreas, avisos, CSV).
- Ferramenta **Greide** (`GradeLineTool`): clicar os PIVs sobre o perfil ou digitar `estaca,cota`; `U` desfaz o último, Enter conclui e refaz perfil e seções num desfazer.
- Fluxo: selecionar o eixo (a primeira entidade define o sentido) → Alinhamento → sugerir ou informar o greide → **Salvar e desenhar**.

## Testes

- Vitest em `cad-geometry` (quebra, alinhamento, perfil, greide, seção), `cad-core` (`roadway.test.ts` e vetores de delta), `cad-io` (ida e volta e relatórios) e `cad-tools` (ferramenta de greide).
- Navegador interno: terreno de 231 pontos com linha de quebra e eixo — janela, greide sugerido, tabela de resultados, desenhos, greide clicado no perfil, desfazer e recarregar. O teste achou o perfil nascendo sobre o levantamento (corrigido, com teste). Os botões de CSV e a sincronização pela nuvem não foram exercitados no navegador.

## Limites conhecidos

- **Não conferido** contra Civil 3D (ou outro software de referência) nem com dados de campo reais.
- Sem curvas de transição (clotoide), superelevação e superlargura; a plataforma tem uma única declividade transversal, igual dos dois lados do eixo.
- Os desenhos **não se atualizam sozinhos** quando os pontos ou o eixo mudam: reabrir a janela e usar **Salvar e desenhar** (e "Atualizar pelo desenho original" para o traçado).
- PIVs clicados no perfil entram sem curva vertical (mantêm a que já existia na mesma estaca); o comprimento é informado na janela.
- O desenho mantém a posição ao ser refeito: se o greide mudar muito, o perfil cresce a partir da linha de base e pode encostar em outro desenho.
- DXF: a cota por vértice de polilinha 3D não é importada; linhas de quebra usam os pontos ou a `elevation`.
- Cotas apenas em metros. Volumes de corte e aterro são o MVP 6.4.
