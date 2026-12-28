# MVP 6.4.1 — Volumes avançados (versão completa)

Fecha os limites do MVP 6.4 para uso em produção: **correção de curvatura (Pappus)**, **camadas de material**, **distâncias de transporte (diagrama de massas distribuído)**, **talude que não alcança o terreno** e **volume entre dois levantamentos (terreno × terreno)**. Tudo é opcional e compatível com o que já existia: alinhamentos antigos continuam com o mesmo cálculo e os mesmos números.

## Cálculo (`cad-geometry`)

### Correção de curvatura (`earthwork.ts`, `crossSection.ts`, `alignment.ts`)

- `sectionAreaDetails` devolve, além das áreas de corte e aterro, o **momento de cada área** (área × afastamento do centroide em relação ao eixo). `alignmentCurvatureAt` dá raio e lado do centro da curva em qualquer estaca (nulo nas retas).
- Teorema de Pappus: área efetiva = área × (1 − e/R), com `e` o afastamento do centroide para o lado do centro da curva e `R` em metros. Os momentos são aditivos, então cada material usa o seu. O fator é limitado a [0, 2].
- A curvatura de cada trecho é a do ponto médio do trecho; vale para as seções das pontas e para a seção do meio. Trecho sem momento (seção sem dados) fica sem correção e é contado em `curvatureSkipped`.
- Os totais trazem `curvatureCut` e `curvatureFill` (efeito da correção em m³; negativo = diminuiu).

### Camadas de material (`earthwork.ts`, `crossSection.ts`)

- Categorias da superfície para baixo (`MaterialCategory`): a primeira começa no terreno; cada seguinte tem um **limite** (`boundary`) em **profundidade abaixo do terreno** ou em **cota**, interpolado por estaca (as pontas se mantêm). Cada categoria tem `reusable` e, se quiser, homogeneização e empolamento próprios.
- `sectionMaterialCuts` integra, de forma exata, o corte de cada categoria na seção (espessura entre o topo da camada e o maior entre o limite seguinte e o greide).
- A ordenada de massa passa a ser em **corte natural equivalente**: Σ (corte aproveitável × h_geral / h_material) − aterro × h_geral. O corte **não aproveitável** (`unusable`) sai do saldo e vai para o bota-fora: `waste = max(0, saldo) + não aproveitável`. Os volumes soltos usam o empolamento de cada categoria.

### Transporte (`massHaul.ts`)

- Distribuição pelo diagrama de Brückner: cada **lobo** é a excursão fechada da curva de massa em torno de uma linha de compensação horizontal. Volume = maior desvio; momento = área entre a curva e a linha; **DMT = momento / volume**.
- Linhas **automáticas** em degraus (extremos locais do fim para o começo) ou **manuais** (`levels`: a partir de uma estaca, numa ordenada em m³).
- **Transporte livre** (`freeHaul`): sobretaxa = volume × max(0, DMT − livre). **DMT máxima** (`maxHaul`): lobo que passa dela deixa de compensar e vira bota-fora + empréstimo.
- O que sobra fora dos lobos é bota-fora e empréstimo, com as distâncias informadas (`wasteDistance`, `borrowDistance`) e os momentos correspondentes; o resultado traz o momento total e o momento além do transporte livre.

### Volume entre superfícies (`surfaceVolume.ts`)

- Sobreposição exata de duas TINs: cada triângulo da base é recortado pelos triângulos candidatos da outra malha (índice em grade) e a diferença é integrada em cada pedaço convexo (linear; o pedaço que muda de sinal é dividido em dz = 0).
- Área opcional (`region`, polígono qualquer; triangulado por ear clipping e recortado) e `areaScale` (m² por unidade²). Resultado: área, área em corte e em aterro, corte, aterro, saldo, espessuras máximas.
- `surfaceDifferenceVertices` dá os vértices da diferença (comparada − referência) para as curvas de espessura.

## Modelo (`cad-core`)

- `AlignmentSectionSettings.maxSwath?` (padrão `DEFAULT_MAX_SWATH` = 200 m) e `terrainExtension?` (`"none"` | `"flat"`).
- **Talude que não alcança o terreno**: a faixa da seção é **dobrada sozinha**, só dos lados abertos, até `maxSwath`. A seção que continua aberta recebe o motivo — `"survey"` (o levantamento termina antes do talude) ou `"swath"` (faixa máxima insuficiente) — e é avisada. Com `terrainExtension: "flat"` o terreno é prolongado na horizontal, na última cota levantada, até a faixa máxima, e a seção é marcada como **estimada**.
- `EarthworkSettings` (dentro de `CadAlignment.earthwork`): `curvature?`, `materials?`, `haul?`. `analyzeAlignment` traz, por seção, `cutMoment`, `fillMoment`, `materials`, `leftSwath`, `rightSwath`, `open`, `estimated` e, no resultado, `curvatureSkipped` e `haul`. Avisos para faixa alargada, faixa máxima, fim do levantamento, seção estimada, trechos sem correção e "curvatura ligada mas o eixo não tem arcos".
- Quadro de volumes (`roadwayDrawing.ts`): resumo com materiais, correção e transporte; no diagrama de Brückner, as **linhas de compensação** de cada lobo com volume e DMT (camada `VOLUME_TRANSPORTE`).
- **Volume entre superfícies** (`surfaceVolumes.ts`): não altera o esquema do documento. `planSurfaceVolume` monta as duas TINs a partir das camadas de pontos com cota (e, se pedido, das linhas de quebra), calcula e devolve o relatório e as entidades; `GenerateSurfaceVolumeCommand` desenha tudo com **um único desfazer**, nas camadas `VOLUME_SUPERFICIES`, `ESPESSURA_CORTE`, `ESPESSURA_ATERRO`, `ESPESSURA_ZERO` e `VOLUME_AREA` (com `replace`, o desenho anterior é substituído). `surveyPointLayers` lista as camadas candidatas.

## Arquivos (`cad-io`)

- JSON: validação dos novos campos do alinhamento (`earthwork.curvature/materials/haul`, `sections.maxSwath/terrainExtension`); ida e volta.
- `serializeEarthworkToCsv`: colunas de corte por material e de correção de curvatura, observações por seção (talude aberto: levantamento ou faixa; terreno prolongado), resumo por material, **distribuição do transporte** (lobos com estacas, sentido, volume, DMT, momento, sobretaxa, compensa ou não) e totais de bota-fora, empréstimo e momentos.
- `serializeSurfaceVolumeToCsv`: resultado do volume entre superfícies.

## App (`apps/web`)

- Janela do alinhamento, aba **Volumes**: correção de curvatura; **editor de camadas** (nome, aproveitável, fatores, tipo e valores do limite por estaca, subir/descer/remover); **transporte** (livre, bota-fora, jazida, DMT máxima, linhas manuais); totais por material, correção, lobos e momentos; as linhas de compensação aparecem no diagrama. Aba **Seção-tipo**: faixa máxima e prolongamento do terreno.
- Nova janela **Volume entre superfícies** (botão **Superfícies** na aba Topografia e comandos `VOLSUP`, `VOLUMESUPERFICIES`, `TERRENOTERRENO`): escolhe as duas superfícies pelas camadas de pontos, as linhas de quebra, a área (polilinha ou retângulo selecionado), a equidistância das curvas de espessura e a escala do texto; **Calcular** mostra o resultado sem mexer no desenho; **Desenhar no projeto** (um desfazer) e **CSV do volume**. As preferências ficam no navegador (`surfaceVolumeSettings.ts`), não no desenho.
- `CadNumberField.tsx` (campo numérico com vírgula) saiu da janela do alinhamento para ser reutilizado; `earthworkForm.ts` lê e escreve os campos "estaca: valor".

## Testes

- `cad-geometry`: `crossSection.test.ts` (centroides, camadas por profundidade e por cota), `alignment.test.ts` (curvatura), `earthwork.test.ts` (Pappus: simetria, curva com seção larga por dentro e por fora, reta inalterada; materiais e saldo), `massHaul.test.ts` (lobos, DMT, linhas manuais, DMT máxima, bota-fora e empréstimo), `surfaceVolume.test.ts` (planos, cunha, cruzamento, região, ilhas).
- `cad-core`: `roadwayEarthwork.test.ts` (faixa adaptativa com volume exato, `maxSwath` curto, levantamento curto com e sem prolongamento, curvatura em arco, materiais, transporte, quadro desenhado), `surfaceVolumes.test.ts` (volume em m³ a partir das camadas, área, avisos, comando com um desfazer, `replace`).
- `cad-io`: `roadway.test.ts` (ida e volta e rejeição dos novos campos, planilha com materiais/curvatura/transporte, CSV do volume entre superfícies).
- `apps/web`: `earthworkForm.test.ts`, `surfaceVolumeSettings.test.ts`.
- E2E (`e2e/volumes.spec.ts`, Chromium): volume entre dois levantamentos (40 000 m³ exatos), CSV, desenhar e desfazer; alinhamento com curvatura, duas camadas, transporte, erro de formato num limite, salvar e reabrir. Qualquer erro de console reprova.

## Desempenho (medido)

Levantamentos sintéticos de pontos espalhados (cota ondulada), no `vite-node`, uma máquina de desenvolvimento, tudo no mesmo fio de execução:

| Pontos por superfície | Terreno × terreno (com curvas de espessura e quadro) | Alinhamento (prismoidal, curvatura e transporte) |
| --------------------- | ----------------------------------------------------- | ------------------------------------------------ |
| 5 000                 | 0,4 s                                                 | 0,04 s (355 m)                                   |
| 20 000                | 1,0 s                                                 | 0,1 s (705 m)                                    |
| 60 000                | 3,7 s                                                 | 0,5 s (1 225 m)                                  |

O terreno × terreno roda no fio principal: com dezenas de milhares de pontos a tela fica parada por alguns segundos enquanto aparece "Calculando…". Esta medição achou e corrigiu um estouro de pilha na caixa do desenho (`Math.min(...lista)` com listas muito grandes), coberto por teste com 22 500 pontos por superfície.

## Limites conhecidos

- **Não conferido** contra Civil 3D (ou outro software de referência) nem com dados de campo reais.
- **Pappus**: usa a curvatura do ponto médio de cada trecho (curva de raio variável dentro do trecho é aproximada); polilinhas e splines valem como retas; o fator é limitado a [0, 2].
- **Camadas**: o limite é paralelo ao terreno (profundidade) ou horizontal (cota), variando só por estaca; não há limite inclinado na seção. O greide corta todas as camadas.
- **Transporte**: só compensação longitudinal (sem transversal); as linhas automáticas em degraus são uma heurística e podem diferir da escolha de quem projeta (use as manuais); uma distância única para bota-fora e outra para jazida; sem classes de transporte nem custos (só m³ e m³·m).
- **Talude aberto**: além da faixa máxima ou do fim do levantamento o volume continua subestimado (avisado, com o motivo, na janela, no CSV e no quadro). "Prolongar na horizontal" é uma **estimativa**, nunca dado de campo.
- **Terreno × terreno**: cada superfície é um conjunto de pontos de camadas (um levantamento por camada) mais, se pedido, as linhas de quebra do desenho (escolhidas por camada em cada superfície desde o MVP 6.4.2); o resultado é desenhado, não fica guardado como objeto do documento (refazer substitui); sem divisão por material; a janela não expõe os filtros de aresta máxima e ângulo mínimo que o kernel aceita; fora da área comum às duas malhas não há volume.
- O terreno × terreno não roda em Web Worker: levantamentos de 60 mil pontos ou mais seguram a tela por alguns segundos.
- Testado no Chromium (headless); impressora e outros navegadores não.
