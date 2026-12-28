# MVP 6.6 — Plataformas de terraplanagem (versão completa)

Plataforma é o polígono nivelado de um galpão, pátio, loteamento ou edifício: o engenheiro define o **contorno**, a **cota de projeto** e os **taludes de corte e aterro**, e o sistema calcula onde os taludes encontram o terreno (linhas de pé e de crista), a superfície final e o **volume de corte e aterro contra o terreno escolhido**, separado em plataforma e taludes. A definição fica guardada no desenho e pode ser recalculada quando o terreno mudar.

## Modelo (`cad-geometry`, `src/platform.ts`)

- **Cota de projeto**: `PlatformPlane` (cota e gradiente em m/m a partir de um ponto de referência) — horizontal, inclinada por declividade e direção, ou plano por três vértices (`planeFromPoints`, que recusa pontos alinhados). Todas as cotas, razões e larguras de berma são em metros; as coordenadas planas na unidade do desenho (`unitsPerMeter`).
- **Taludes**: `PlatformSlope { ratio, bench? }` — razão H:V e, opcionalmente, berma (`every` de altura e `width` de largura). `slopeGain(slope, d)` dá a altura vencida a `d` metros do contorno, com os patamares horizontais das bermas; `benchDistances` lista onde elas ficam.
- **Algoritmo** (`gradePlatform`): malha regular sobre a caixa do contorno mais o alcance, limitada ao terreno e a no máximo 3 milhões de nós (a resolução sobe sozinha e o relatório diz quanto). Os nós dentro do polígono recebem a cota do plano. A partir da plataforma, por propagação (8 vizinhos), cada nó é reivindicado pelo corte quando o terreno passa da superfície de corte `h(ponto mais próximo do contorno) + ganho(d)` e pelo aterro quando fica abaixo de `h − ganho(d)`; o resto é terreno natural. **Cantos externos viram cones, cantos internos (contorno côncavo) recebem o talude da aresta mais próxima.** A superfície final é uma TIN da malha (diagonal escolhida pela menor diferença de cota, cota contínua por construção).
- **Linhas**: pé do aterro e crista do corte pelo zero do campo "excesso sobre o talude" (marching squares, selas conectadas por positivos), separadas por tipo; linhas das bermas por isolinhas de distância; `platformSlopeTicks` gera os traços de talude (inteiro/meio traço) da linha em direção ao contorno.
- **Volume**: `surfaceVolume` (sobreposição exata das TINs, já existente) entre o terreno e a superfície final; a parte da plataforma usa o contorno como região, e os taludes são a diferença.
- `tinFromTriangles(vertices, triangles)` em `tin.ts` monta uma `Tin` com meias-arestas a partir de triângulos prontos.
- **Resultado conferido contra a solução analítica**: plataforma `L × W` na altura `h` sobre terreno plano com talude `r` tem volume `L·W·h + r·h²·(L+W) + (π/3)·r²·h³` (40 × 30 m, h = 3 m, r = 2 → 4 973,1 m³); o teste exige erro menor que 0,5 % a 0,25 m de resolução, e o mesmo para o corte. O erro cai ao refinar a malha. Conferido também: pé a `h·r` do contorno e na cota do terreno, bermas nas cotas esperadas, terreno inclinado (corte de um lado, aterro do outro), contorno em L, alcance, levantamento curto e desenho em mm = desenho em m.

## Documento e comandos (`cad-core`, `src/platforms.ts`)

- `CadDocument.platforms?: CadPlatform[]` — `id`, `name`, `outline` (unidades do desenho), `elevation` (`flat` | `tilt` | `points`), `cut`/`fill` (`ratio`, `benchEvery`, `benchWidth`), `maxReach` (m), `resolution` (m), `surface: TerrainLayers` (camadas do terreno e das linhas de quebra, como no 6.4.2), `fillFactor?` e `drawing` (equidistância das curvas, traços, bermas, quadro, altura do texto, origem do quadro). Campo opcional: desenhos antigos não mudam.
- `validatePlatform` (mensagens em português: contorno com 3+ vértices e sem arestas cruzadas, razões, bermas completas, resolução, alcance, três vértices diferentes) e `platformPlane`.
- `planPlatform(document, platform)` — sem mexer no desenho: coleta o terreno (`collectTerrainSource` + `analyzeTerrain`, com os avisos de mistura de camadas), calcula, converte para m²/m³ e devolve `PlatformReport` (área, perímetro, cotas, volumes total/plataforma/taludes, saldo com o fator de aterro, alturas máximas, comprimento das linhas, resolução usada, talude fechado ou não) e as entidades: pé do aterro e crista do corte em camadas separadas, bermas, traços, curvas de nível do projeto com rótulo nas mestras e o quadro de volumes. Avisos: resolução aumentada, talude passa do alcance, chega à borda da malha ou passa da área levantada (volume subestimado), plataforma fora do levantamento.
- Camadas `PLATAFORMA_PE_ATERRO`, `PLATAFORMA_CRISTA_CORTE`, `PLATAFORMA_BERMAS`, `PLATAFORMA_TRACOS`, `PLATAFORMA_CURVAS`, `PLATAFORMA_QUADRO` (`ensurePlatformLayers`, por id ou nome). As entidades levam o id `<plataforma>:<tipo><n>`, então redesenhar substitui só o que é da própria plataforma.
- `SavePlatformCommand(platform, plan?)` grava a definição e, com plano, redesenha — **um desfazer** (camadas criadas incluídas); `RemovePlatformCommand` apaga definição e desenho. `findPlatformByOutline` reconhece a plataforma pelo contorno selecionado (qualquer ponto de partida e sentido).
- Integração: `documentDelta` (coleção `platforms`, a plataforma inteira é uma unidade), `diffDocuments` (`platforms`), `mergeDocuments` (merge 3-vias por plataforma, conflito `platform` com as três versões) e georreferência (`translateDocumentToUtm` desloca contorno e origem do quadro).

## Arquivos e API

- `cad-io`: validação JSON da plataforma (`validatePlatformItem`: contorno, cota, taludes, bermas completas, camadas, desenho), ida e volta por JSON e SVG, item inválido descartado no canal ao vivo e no SVG editado à mão, `serializePlatformToCsv` (planilha em português, `;`, vírgula decimal, BOM, nome neutralizado contra fórmula).
- `apps/api`: `platforms` entra na lista de coleções do delta genérico (`jsonDelta.ts`); a API continua sem importar `@cad-web/*`. Os vetores de conformidade (`packages/cad-core/test-vectors/document-delta.json`) ganharam dois casos de plataformas e passam no kernel e no servidor.

## App (`apps/web`)

- `CadPlatformDialog.tsx`: janela **Plataforma** (aba Topografia → Projeto; comando `PLATAFORMA`, aliases `PLAT`, `TERRAPLANAGEM`, `PAD`). Escolhe nova plataforma ou uma existente (reconhecida pelo contorno selecionado), pega o contorno de uma polilinha ou retângulo selecionado, cota horizontal / inclinada / três vértices, taludes e bermas, alcance, resolução, fator de aterro, camadas do terreno e das quebras (`TerrainLayerPicker`, `BreaklineLayerPicker`), opções do desenho e escala do texto. **Calcular** mostra o quadro de volumes e os avisos; **Salvar e desenhar** (ou **Atualizar o desenho**), **Salvar sem desenhar**, **Remover plataforma** e **CSV dos volumes**.
- Nenhum cálculo geométrico no componente: tudo vem de `planPlatform`.

## Testes

- `cad-geometry/src/platform.test.ts` (19 casos: analíticos, bermas, inclinado, côncavo, alcance, unidades, traços), `cad-core/src/platforms.test.ts` (18: volumes em m³, corte, fator, camadas, validação, plano, comandos com desfazer, diff, merge, delta, UTM), `cad-io/src/platform.test.ts` (4), vetores do delta (kernel e API) e `e2e/plataformas.spec.ts` (importar terreno, selecionar contorno, calcular 400,00 m³ exatos na plataforma, baixar a planilha, desenhar, desfazer/refazer, atualizar sem duplicar, remover, aviso de talude aberto e de falta de contorno).
- Desempenho medido (terreno de 3 721 pontos, plataforma de 100 × 60 m, alcance de 100 m): 0,2 s a 1 m de resolução, 0,4 s a 0,5 m e 1,4 s a 0,25 m; o volume de corte mudou 0,05 % entre 0,5 m e 0,25 m.

## Limites conhecidos

- **Não conferido** com Civil 3D nem com dados de campo; o método (talude por distância ao contorno, em malha) difere das *feature lines* do Civil 3D, que seguem o traçado de cada aresta, e pode dar diferenças pequenas nos cantos. Compare com a norma e o projeto antes de usar em obra.
- Uma plataforma tem **um único contorno e uma única cota ou plano**: sem plataformas em degraus, sem taludes diferentes por aresta e sem ilhas (furos) no contorno.
- Os taludes só vão até onde há terreno levantado; o prolongamento do terreno não é estimado (o aviso diz quando o volume fica subestimado).
- Obras muito grandes (resolução fina com alcance longo) rodam no fio principal; o teto de 3 milhões de nós aumenta a resolução e avisa. O cálculo roda em Web Worker desde o MVP 8.9 (com andamento e cancelamento); o teto continua e a copia do documento para o Worker custa memória em desenhos enormes.
- O desenho gerado é estático: mudar o terreno ou a cota exige abrir a janela e recalcular (não há atualização automática).
- Testado no Chromium (headless); outros navegadores e impressora não.
