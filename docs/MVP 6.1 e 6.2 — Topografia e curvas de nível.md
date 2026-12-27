# MVP 6.1 e 6.2 — Topografia e curvas de nível (versão completa)

Georreferência UTM, pontos topográficos (CSV/TXT/DXF), superfície por triangulação (TIN) e **curvas de nível** com cota rotulada, tudo com um único desfazer, versionável, exportável (JSON, SVG, DXF R12/R2000/R2018, PDF) e editável com as ferramentas normais.

## Modelo de dados (`cad-core`)

- Entidade `point` (`PointEntity`): `position`, `elevation?` (m), `name?`, `code?`, `marker?` (`cross|plus|dot|circle`), `label?` (`none|name|elevation|both`), `labelHeight?`. Entra em mover, girar, escalar, espelhar, esticar, array, blocos (`transformEntityByMatrix`), caixa envolvente/índice espacial, JSON, SVG, DXF, PDF, diff/merge (por id).
- `elevation?: number` (m) em `polyline` e `spline`: a curva de nível guarda a própria cota (vai para o grupo 38/30 do DXF).
- **Cotas (Z) sempre em metros**, independentes da unidade do desenho; x/y seguem `document.units`.
- `CadDocument.georeference?: GeoReference` — `{ datum: SIRGAS2000|WGS84|SAD69, zone 1–60, hemisphere N|S, originEasting, originNorthing }`: o ponto (0,0) do desenho é essa coordenada UTM. Easting = E0 + x·k; Northing = N0 − y·k (Y do mundo cresce para baixo; k = unidade → m).
- `survey.ts`: `modelToUtm`/`utmToModel`/`modelToLatLon`/`georeferenceFromLatLon`, `SetGeoreferenceCommand`, `translateDocumentToUtm` (cópia do desenho em coordenadas UTM reais, para o DXF), `planSurveyImport` + `ImportSurveyPointsCommand` (cria a georreferência quando não há — origem no canto sudoeste dos dados arredondado a 100 m —, as camadas e os pontos, com **um** desfazer), `surveyPointsOfDocument`, `pointLabelTexts` (nome e cota derivados como texto, iguais em tela, SVG, DXF e PDF), `collectTerrainSource`, `buildTerrainSurface`, `planContours` e `GenerateContoursCommand(plan, replace)`, `suggestContourInterval`.
- Camadas fixas: `PONTOS_TOPO`, `CURVAS_MESTRAS`, `CURVAS_INTERMEDIARIAS`, `CURVAS_COTAS`, `TIN`. Regerar com “substituir” remove as entidades dessas camadas e cria as novas num único comando.

## `cad-geometry`

- `tin.ts`: triangulação de Delaunay própria (varredura com casco; verificada com círculo circunscrito vazio e contagem de Euler; 100 mil pontos ≈ 0,8 s), `buildTin` (descarta duplicados e não finitos), `filterTin` (aresta máxima, ângulo mínimo, contorno poligonal), `createSurfaceLocator` (cota em qualquer ponto por coordenadas baricêntricas).
- `contours.ts`: curvas por triângulos (marching triangles), encadeamento de abertas (borda) e fechadas, Douglas-Peucker, planejamento de rótulos (o traço abre um vão para o texto, texto sempre legível), ajuste spline C2 opcional.
- `utm.ts`: lat/lon ↔ UTM (série de Krüger de 6ª ordem) para SIRGAS 2000, WGS 84 e SAD 69 (só o elipsoide muda; **não há transformação de datum**). Conferido contra Snyder (Torre Eiffel: 448252,0 E / 5411954,91 N).
- Snap **Node** (`SnapType "node"`, prioridade de ponto), grip único do `point`.

## `cad-io`

- `surveyPoints.ts`: `parseSurveyPoints` (delimitador `; , tab espaço` detectado com aspas, decimal vírgula/ponto detectado, cabeçalho e sinônimos — P/N/E/Z/Cota/Descrição —, colunas adivinhadas pela magnitude, relatório de linhas ignoradas; 100 mil linhas ≈ 0,2 s), predefinições NEZ/ENZ/PNEZ/PENZ/PNEZD/PENZD/NEZD/ENZD e `serializeSurveyPointsToCsv`.
- JSON: georreferência, pontos e cotas validados (inclusive o gravador em pedaços). SVG: marcador + rótulos, georreferência dentro do `data-cad-document` (ida e volta exata).
- DXF: importa `POINT` (Z → cota em m) e a elevação de LWPOLYLINE/POLYLINE; exporta `POINT` (Z na unidade de saída) + rótulos como `TEXT`, elevação em polilinhas/splines (R12, R2000 e R2018). Validado com `ezdxf` (leitura + `audit()` sem erros; pontos em UTM com Z em metros).
- PDF: marcador e rótulos do ponto.

## Renderer e ferramentas

- `renderPointEntity`: marcador de **tamanho fixo na tela** (6 px, não vira ponto-pixel no LOD) e rótulo só quando legível (≥ 3 px).
- Seleção por clique e janela, snap Node, grips, mover/copiar/girar/escalar/espelhar funcionam como em qualquer entidade.

## App (`apps/web`)

- Aba **Topografia** no ribbon (Georref., Importar/Exportar pontos, Curvas) e comandos `GEOREF`, `PONTOS`, `CURVAS`.
- **Georreferência** (`CadGeoreferenceDialog`): datum, fuso, hemisfério e origem E/N; “Obter pela latitude e longitude”; remover. Barra de status passa a mostrar **E e N** sob o cursor.
- **Importar pontos** (`CadSurveyImportDialog`): arquivo (UTF-8 ou Windows-1252 automático) ou texto colado, colunas/delimitador/decimal, resumo com faixa de E/N/Z, prévia e linhas ignoradas, datum/fuso quando o desenho ainda não tem georreferência, marcador, rótulo e altura. Enquadra o desenho ao terminar.
- **Superfície e curvas** (`CadSurfaceDialog`): pontos usados (todos ou selecionados), equidistância sugerida, mestra a cada N, traçado spline ou polilinha, simplificação, aresta máxima, ângulo mínimo, limite por polilinha/retângulo selecionado, rótulos (escala de plotagem → texto de 2,5 mm de papel, um rótulo a cada 100 mm de papel), desenhar a TIN, substituir curvas anteriores; resumo com contagens e avisos.
- Painel de propriedades do ponto (nome, código, cota, posição, E/N, marcador, rótulo, altura) e **Elevation** em polilinhas e splines.
- Exportar pontos em CSV (UTF-8 com BOM; os selecionados ou todos; E/N reais) e **DXF “UTM reais”** (opção do diálogo de exportação, com unidade metros).

## Testes

- cad-geometry `tin` (11), `contours` (13), `utm` (5), snap Node e grip do ponto; cad-core `survey.test.ts` (16); cad-io `surveyPoints` (11), `survey.test.ts` (7: JSON, SVG, DXF R12/R2000, PDF), DXF `POINT`; cad-renderer (marcador fixo e rótulo); cad-tools `SurveyPoint.test.ts` (3). Totais: geometry 358, core 270, renderer 38, tools 329, io 253 (+1 ignorado), library 49, api 118, scripts 11.
- E2E no Chromium com 1 200 pontos (CSV Windows-1252, vírgula decimal, cabeçalho com acento): resumo da prévia, importação, TIN com 2 311 triângulos e 23 curvas (5 mestras) em ~0,15 s, rótulos com vão na linha e texto legível, snap Node, painel do ponto, georreferência por lat/lon (São Paulo → 333 287,9 E / 7 394 588,3 N, fuso 23 S), desfazer/refazer, CSV exportado, DXF UTM aberto com `ezdxf`; sem erros de console.

## Limites conhecidos

- Sem **linhas de quebra** (breaklines) nem restrições na TIN; sem edição manual de triângulos.
- Sem **transformação entre datums**: cada datum usa só seu elipsoide; conferir a base dos dados.
- Cotas em metros apenas; não há leitura da cota sob o cursor a partir da superfície (a barra de status mostra E/N).
- Curvas suavizadas por spline podem ultrapassar levemente a malha entre os pontos; use “segmentos” para fidelidade estrita.
- Não conferido com dados reais de campo nem no AutoCAD/Civil 3D; PDF com impressora real não testado.
- Próximos passos do roadmap: perfis e seções (6.3), volumes de corte e aterro (6.4), declividade e tabela de coordenadas (6.5).
