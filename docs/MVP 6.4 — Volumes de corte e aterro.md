# MVP 6.4 — Volumes de corte e aterro (versão completa)

Volumes de terraplenagem entre o terreno do levantamento e o projeto (greide + seção-tipo) do alinhamento, sobre as seções do MVP 6.3, com **diagrama de massas** e **relatório exportável**.

## Cálculo (`cad-geometry/src/earthwork.ts`)

- **Média das áreas**: `V = L (A1 + A2) / 2`.
- **Prismoidal**: `V = L (A1 + 4 Am + A2) / 6`, com `Am` medida numa seção calculada no meio de cada trecho (terreno e greide reais naquela estaca). Sem a seção do meio, o trecho sai pela média das áreas e é avisado.
- Corte e aterro são calculados separadamente em cada trecho.
- **Fator de homogeneização**: m³ de corte no terreno natural para 1 m³ de aterro compactado (1 = sem ajuste).
- **Empolamento** (%): volumes soltos, para o transporte.
- **Ordenada de massa** = corte acumulado − aterro acumulado × homogeneização (positiva: sobra material).
- Saldo, **bota-fora** ou **empréstimo** (no corte equivalente e soltos).
- Trecho em que falta uma das seções (sem terreno ou sem greide) fica sem volume; o comprimento é somado e avisado.

## Modelo (`cad-core`)

- `CadAlignment.earthwork?` — método, homogeneização e empolamento; alinhamentos antigos usam média das áreas, 1 e 0%.
- `drawing.volumesOrigin?` — posição do quadro, mantida ao refazer.
- `analyzeAlignment` devolve `earthwork` (linhas por estaca e totais).
- Quarto desenho do alinhamento, **volumes**: quadro, resumo e diagrama de Brückner, à esquerda do perfil, nas camadas `VOLUME_QUADRO`, `VOLUME_TEXTOS` e `VOLUME_MASSA`. Entra no mesmo desfazer de **Salvar e desenhar** e sai no DXF, SVG e PDF como os demais desenhos.

## Relatório (`cad-io`)

`serializeEarthworkToCsv`: uma linha por estaca (áreas, trecho, método, volumes, acumulados, ordenada de massa, observações) e o resumo. `;`, vírgula decimal e BOM. O JSON nativo valida os novos campos.

## App (`apps/web`)

- Janela do alinhamento, aba **Volumes**: método, fatores, totais, diagrama, tabela, avisos, **CSV dos volumes** e a opção de desenhar o quadro.
- Botão **Volumes** na aba Topografia e comandos `VOLUMES`, `VOLUME`, `CORTE`, `ATERRO`, `BRUCKNER`.
- Alinhamentos desenhados antes desta versão não ganham o quadro sozinhos: marcar **Desenhar o quadro e o diagrama** e salvar.

## Testes

- `cad-geometry/earthwork.test.ts`: pirâmide (prismoidal exato), acumulados e massa, empréstimo, trecho sem seção, seção do meio.
- `cad-core/roadway.test.ts`: volume prismoidal igual à integral exata num terreno de altura linear, trecho sem greide, desenho e desfazer.
- `cad-io/roadway.test.ts`: ida e volta dos parâmetros e planilha.
- Navegador interno: terreno ondulado de 279 pontos — greide sugerido, os dois métodos, fatores, quadro e diagrama desenhados, comando `VOLUMES`, conteúdo do CSV e desfazer.

## Limites conhecidos

Os itens abaixo, exceto o primeiro, foram resolvidos no [MVP 6.4.1 — Volumes avançados](MVP%206.4.1%20—%20Volumes%20avançados.md).

- **Não conferido** contra Civil 3D (ou outro software de referência) nem com dados de campo reais.
- ~~Sem correção de curvatura (Pappus)~~ — resolvido no 6.4.1.
- ~~Um único material~~ — resolvido no 6.4.1 (camadas de material, cada uma com os seus fatores).
- ~~Sem distâncias médias de transporte nem distribuição entre cortes e aterros~~ — resolvido no 6.4.1 (DMT, momentos, bota-fora e empréstimo).
- ~~Onde o talude não alcança o terreno, o volume fica subestimado~~ — resolvido no 6.4.1 (faixa alargada sozinha, motivo da seção aberta e prolongamento opcional do terreno).
- ~~Volume entre dois levantamentos (terreno × terreno)~~ — resolvido no 6.4.1.
