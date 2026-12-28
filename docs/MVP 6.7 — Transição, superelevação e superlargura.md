# MVP 6.7 — Transição, superelevação e superlargura (versão completa)

O traçado em planta do alinhamento (MVP 6.3) só tinha retas e arcos circulares. Este MVP acrescenta a **espiral de transição (clotoide)**, a edição das **curvas horizontais por PI** (raio e espirais de entrada e de saída), a **superelevação** e a **superlargura** por estaca, com as rampas geradas a partir das curvas e a forma da seção (inclinação de cada lado, giro em torno do eixo ou de uma borda, largura da pista) levada ao perfil, às seções e ao volume de terraplenagem.

## Modelo (`cad-geometry`)

- **Espiral** (`alignment.ts`): segmento `{ type: "spiral", start, heading, length, startCurvature, endCurvature }` (curvatura em 1/unidade do desenho, positiva = vira à direita). A curvatura varia linearmente com o comprimento (clotoide); a posição sai de uma integral de Gauss–Legendre de 8 pontos por painel de até 0,4 rad (o erro é desprezível frente à tolerância do desenho). `spiralPointAt`, `spiralConstants` (θs, xs, ys, k, p), reversão do segmento (`0 − x` evita `-0` no JSON), comprimento, rumo, curvatura local (`alignmentCurvatureAt`) e achatamento (`flattenAlignment`) conhecem a espiral; `translateAlignmentSegment` desloca qualquer tipo de segmento (georreferência).
- **Curvas por PI** (`alignmentCurves.ts`): `alignmentCurves` lista os PIs (vértice entre duas retas) com a curva atual (ponto de vértice, deflexão, raio, `Ls` de entrada e saída, estacas); `buildCurve` calcula **TS, SC, CS e ST** de uma curva espiral–círculo–espiral — também **assimétrica** (`Ls` de entrada ≠ de saída) e o arco circular puro (`Ls = 0`) — e `setAlignmentCurve` troca a curva de um PI mantendo as retas vizinhas (que encurtam ou alongam). O centro do círculo é a interseção das paralelas às duas tangentes a `R + p` (p = recuo do círculo em relação à tangente), o que serve para espirais diferentes. Recusa (mensagem em português): raio ou comprimentos inválidos, tangente maior que a reta vizinha, soma das espirais maior que `2·R·|Δ|` (não sobra trecho circular). Soma exatamente `2·R·|Δ|` vira **clotoide pura** (sem arco). Curvas compostas e curvas sem reta entre elas são reconhecidas e marcadas como não editáveis.
- **Superelevação e superlargura** (`superelevation.ts`): tabelas por estaca (`SuperelevationSettings { pivot, points[{station, left, right}] }` e `WideningPoint[]`), interpolação linear, valor padrão (abaulamento da seção-tipo e superlargura zero) fora da faixa da tabela. Inclinação em % **positiva = a pista cai do eixo para a borda** (mesma convenção da inclinação transversal). `stationSection` junta tudo numa estaca: inclinação de cada lado, larguras de cada lado, e o **desnível de giro** (`lift`) quando o greide representa uma borda e não o eixo (`pivot`: `axis`, `left` ou `right`).
- **Rampas** (`superelevationRamp`, `mergeSuperelevationRamps`, `wideningRamp`, `mergeWidening`): do abaulamento à superelevação plena com desenvolvimento da rampa tipo AASHTO — trecho de **tangente de rampa** `Lt = Lr·q/e` (retirada do abaulamento), plano a `−q` no lado externo e plena no fim do comprimento da rampa `Lr`; a saída é o espelho. Com espiral, a rampa **é a espiral** (plena no SC/CS); sem espiral, o comprimento informado é dividido entre a tangente e a curva (padrão 70 % na reta). Curvas muito próximas cuja rampa se sobrepõe mantêm só os pontos de superelevação plena e geram aviso. `voshellWidening(R, faixas, distância entre eixos, velocidade)` = `n·(R − √(R² − L²)) + V/(10·√R)` (fórmula de Voshell).
- **Seção** (`crossSection.ts`): `designCrossSection(terreno, eixo, seção-tipo, forma?)` usa `PlatformShape` (inclinação e largura de cada lado) no lugar do abaulamento simétrico; a faixa de talude sai da borda de cada lado.

## Documento e comandos (`cad-core`)

- `CadAlignment.superelevation?` e `CadAlignment.widening?` (opcionais; alinhamentos antigos continuam válidos e sem mudança de esquema). Alinhamento com espirais usa `segments` com `type: "spiral"`.
- `roadway.ts`: `alignmentStations` inclui as estacas das tabelas; `analyzeAlignment` valida as tabelas (aviso e volta à seção-tipo quando inválidas), calcula a seção de projeto em cada estaca (`section.platform`), a cota de projeto do **eixo** (greide + giro do pivô) e `analysis.platform` (`PlatformRow`: estaca, inclinações, superlarguras, giro). A fórmula do volume (média das áreas, Pappus, materiais, transporte) usa as seções com a forma real.
- `roadwayDrawing.ts`: espirais desenhadas na planta como polilinha; tabela do perfil com **TS/SC/CS/ST/PC/PT/PI**, comprimento `Ls` e quatro linhas novas quando há tabelas (SUPERELEV. ESQ./DIR. em %, SUPERLARG. ESQ./DIR. em m); seções com a largura real e as linhas "Inclin. E x %   D y %" e "Superlargura E x   D y m".
- `roadwayCurves.ts`: `alignmentCurveTable` (tabela de PIs em metros e estacas), `editAlignmentCurve` (troca ou remove a curva de um PI, devolvendo o alinhamento novo ou o motivo da recusa) e `suggestSuperelevation(document, alignment, plano)` — gera as duas tabelas a partir das curvas, com `pivot`, superelevação e superlargura por PI, comprimento de rampa sem espiral, parte na tangente e lados da superlargura (interno ou ambos), mais os avisos.
- Sem comando novo: a janela edita um rascunho do alinhamento e **Salvar e desenhar** usa o `SaveAlignmentCommand` de sempre (um desfazer, entidades antigas do alinhamento substituídas).

## Arquivos e API

- `cad-io`: validação JSON dos segmentos `spiral` (ponto de partida, rumo finito, comprimento > 0, curvaturas finitas), de `superelevation` (pivô e pontos finitos) e de `widening`; ida e volta por JSON e SVG; item inválido descartado no canal ao vivo. `serializeCurveTableToCsv` e `serializeSuperelevationToCsv` (`;`, vírgula decimal, BOM, nome neutralizado contra fórmula).
- `apps/api`: nenhuma mudança — o alinhamento é JSON opaco e o delta genérico já cobre as tabelas novas; a API continua sem importar `@cad-web/*`.

## App (`apps/web`)

- `CadAlignmentCurves.tsx` e duas abas novas na janela do alinhamento:
  - **Curvas** (depois de Traçado; comando `TRANSICAO`, aliases `ESPIRAL`, `CLOTOIDE`; botão **Transições** em Topografia → Projeto): uma linha por PI com deflexão, raio, Ls de entrada e de saída, estacas TS/PC, SC, CS, ST/PT e a soma máxima de espirais; **Aplicar** e **Sem curva** por PI, mensagem de recusa do kernel na própria janela e CSV da tabela de curvas.
  - **Superelevação** (depois de Seção-tipo; comando `SUPERELEVACAO`, aliases `SUPERLARGURA`, `SUPER`; botão **Superelev.**): gera as tabelas pelas curvas (eixo de giro, superelevação por PI, calculadora de Voshell, rampa sem espiral, parte na tangente, lados da superlargura, avisos), e edita ponto a ponto as duas tabelas (estaca, esquerda, direita; adicionar, remover, ordenar, limpar), com a validação do kernel e CSV.
- Aba Traçado: contagem de retas, arcos e espirais e aviso de que "Atualizar pelo desenho original" desfaz as curvas refeitas.
- Nenhum cálculo geométrico nos componentes: tudo vem de `alignmentCurveTable`, `editAlignmentCurve`, `suggestSuperelevation` e `analyzeAlignment`.

## Testes

- `cad-geometry/src/alignmentCurves.test.ts` (16: constantes da clotoide, continuidade de posição/rumo/curvatura em TS, SC, CS e ST, espirais assimétricas, clotoide pura, recusas, ida e volta) e `superelevation.test.ts` (12: interpolação, pivô, rampa, sobreposição, superlargura, Voshell, `designCrossSection` com forma); `alignment` ganhou a espiral em reversão/curvatura/achatamento.
- `cad-core/src/roadwayCurves.test.ts` (9: tabela de PIs, edição, recusas, sugestão com e sem espiral, avisos); `roadway`/`roadwayDrawing` cobertos pelos casos antigos mais os novos (linhas de superelevação, cota de projeto com pivô, desenho dos pontos).
- `cad-io/src/roadwayCurves.test.ts` (4: JSON e SVG, dados inválidos, canal ao vivo, CSVs).
- `e2e/transicoes.spec.ts`: importar terreno plano e eixo com um PI, criar curva `R = 150 m` com espirais de 60 m (recusa com espirais longas demais), greide, superelevação de 6 % com superlargura de Voshell (0,74 m), seis estacas de superelevação e quatro de superlargura, CSV, desenho com TS/SC/CS/ST e linhas de inclinação, reabrir, desfazer e refazer; segundo cenário com curva circular simples e raio grande demais.

## Limites conhecidos

- **Não conferido** com Civil 3D, com a norma do projeto nem com dados de campo. As rampas seguem a lógica geral de AASHTO (retirada do abaulamento por tangente de rampa) e a superlargura usa a fórmula de Voshell, mas **nenhuma tabela de norma está embutida** (superelevação máxima, comprimento mínimo de espiral e de rampa, superlargura por faixa, DNIT, AASHTO): todos os valores são digitados e conferidos pelo engenheiro.
- O eixo de giro (`pivot`) é **um só por alinhamento**: não troca para a borda interna de cada curva.
- Curvas compostas (dois raios seguidos) e curvas sem trecho reto entre elas são desenhadas e analisadas, mas **não editáveis** pela aba Curvas; a espiral entra apenas entre duas retas. Espiral de entrada e de saída podem ser diferentes, mas a espiral não une dois arcos de raios diferentes.
- A correção de curvatura de Pappus usa o raio local no ponto médio do trecho; numa espiral, é uma aproximação.
- "Atualizar pelo desenho original" (aba Traçado) relê as entidades de origem e **descarta** as curvas e espirais refeitas; as tabelas de superelevação e de superlargura ficam (estacas podem passar a apontar para outro ponto do traçado).
- Superelevação fora da faixa da tabela volta ao abaulamento da seção-tipo sem rampa de ligação (as pontas da tabela devem ficar no abaulamento).
- O cálculo roda em Web Worker desde o MVP 8.9 (andamento por etapas e cancelamento).
- Testado no Chromium (headless); outros navegadores e impressora não.
