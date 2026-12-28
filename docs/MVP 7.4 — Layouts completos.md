# MVP 7.4 — Layouts completos (versão completa)

Fecha os limites do MVP 7.0: a janela de layout (viewport) deixa de ser só um retângulo fixo e passa a poder ser **poligonal**, **girada** e **editada por dentro** (espaço modelo através da janela, com pan e zoom), e os layouts passam a sair no **SVG** e no **DXF R2000/R2018** (e a voltar deles). Tudo é opcional e compatível com desenhos e layouts antigos: sem `clip`, `twist` e `anchor` a janela é exatamente a do MVP 7.0.

## Modelo de dados (`cad-core`)

- `ViewportEntity` ganhou três campos opcionais:
  - `clip?: Point2D[]` — contorno poligonal em **mm de papel** (simples, sem auto-interseção, ao menos 3 vértices). `x`, `y`, `width` e `height` passam a ser a **caixa** do contorno e são mantidos em sincronia por todas as operações.
  - `twist?: number` — giro da vista em radianos (convenção “raw” do documento, normalizado em [0, 2π)), como o DVIEW/TWIST do AutoCAD; o modelo aparece girado dentro da janela, a moldura continua alinhada ao papel.
  - `anchor?: Point2D` — ponto do papel onde o `center` do modelo aparece (padrão: centro do retângulo). Necessário quando o contorno é irregular e o centro da caixa cai fora dele.
- Modelo → papel: `papel = âncora + R(twist)·((modelo − center)·perUnit)`, com `perUnit = scale · converterUnidade(1, units, "mm")` (`viewportModelToPaper`, `viewportPaperToModel`, `viewportPaperPerUnit`).
- `viewport.ts`: `viewportOutline` (contorno efetivo), `isClippedViewport`, `viewportAsPolyline`, `viewportContainsPaperPoint` (ponto no polígono), `viewportToRectangle` (volta a retângulo), mover/girar/escalar/espelhar/esticar também com contorno, âncora e giro; `viewportBoundingBox`.
- **`fitViewportToBounds(viewport, caixa, units, { fill?, standard? })`** — ajusta escala e centro para a caixa do modelo: considera o giro (caixa girada) e o contorno poligonal (reduz a escala em passos de 8 % até as quatro pontas da caixa caírem dentro do polígono) e escolhe a maior escala padrão da NBR 8196 que cabe (ou a exata com `standard: false`). Usado pela ferramenta Janela, pelo botão “Ajustar à extensão” e pelo zoom de extensão/janela dentro do espaço modelo.
- `cad-geometry/simplePolygon.ts`: teste de polígono simples (sem auto-interseção) usado para validar o contorno.

## `cad-io`

- **JSON**: `clip`, `twist` e `anchor` validados (contorno simples com mais de 2 vértices, números finitos) e gravados; descartados na leitura quando inválidos.
- **SVG** (`svg.ts`, `svgImport.ts`): o payload nativo agora leva `document.layouts` (ida e volta exata de papel, entidades e janelas); `serializeLayoutToSvg(documento, layoutId)` gera **a folha**: papel, entidades do layout e cada janela com o modelo dentro de um `clipPath` poligonal, com `rotate(twist)` quando há giro e as camadas congeladas na janela omitidas. O botão Exportar SVG do app, com um layout aberto, baixa a folha dele (no Modelo continua o desenho inteiro).
- **DXF R2000/R2018** (`dxfLayouts.ts` novo, `dxfExportModern.ts`, `dxf.ts`): objetos `LAYOUT` e `VIEWPORT` nativos — papel em mm (Y a partir da base da folha), `VIEWPORT` com centro, tamanho, ponto de vista do modelo, altura da vista (escala), **ângulo de giro (grupo 51)**, flags (travada, desligada, recortada), **camadas congeladas na janela (grupo 331)** e contorno poligonal por `clip` (polilinha fechada referenciada no grupo 340, como o AutoCAD faz); janela com `showFrame: false` vai para a camada `Defpoints` (que o AutoCAD não plota). O primeiro layout fica em `ENTITIES` (67 = 1) e os demais em blocos `*Paper_Space*`. O importador reconstrói `document.layouts` (papel, entidades do papel, janelas com escala, centro, giro, recorte por `LWPOLYLINE`, `POLYLINE` ou `CIRCLE` — o círculo vira polígono de 64 vértices —, trava, camadas congeladas); contorno inválido (auto-interseção) é descartado e a janela entra como retângulo; DXF com objetos de papel sem `LAYOUT` ganha um layout “Layout1” de reserva.
- Resumos: a importação (`importReport.ts`) diz “N layout(s) de papel com M janela(s)”; o resumo da exportação (inglês, como os demais) conta layouts, janelas e objetos de papel.
- PDF: a janela recortada e girada sai no PDF (`plot.ts`): recorte pelo contorno e rotação da vista; a `PlotArea` de layouts não mudou.

## `cad-renderer`

- `layoutRender.ts`: desenho da janela com recorte poligonal e rotação da vista (`viewportContentViewport` agora inclui o `twist` e a âncora); novo **`viewportFromContentViewport`** (inverso: do enquadramento do conteúdo de volta a escala e centro da janela, com escala limitada a [1e-6, 1000]). `renderJob.ts` recebe o recorte para o desenho progressivo.

## `cad-tools`

- `ViewportTool` (`mview`, `vport`, `vp`): além de dois cantos ou `largura,altura`, agora **Poligonal** (`P`: clicar ou digitar `x,y`; `C` ou Enter fecha) e **Objeto** (`O`: converte em janela o retângulo ou a polilinha fechada selecionados; o objeto original é mantido). A ferramenta reivindica `P`, `O` e (com contorno em andamento) `C` — `claimsCommandInput` —, sem tomar os aliases de Pan, Polyline e Circle. Janela criada com escala e centro ajustados ao modelo (`fitViewportToBounds`).
- Seleção (hit-test) e snaps (cantos, meios das arestas e interseções) pela forma real do contorno; **grips de vértice** no contorno (os mesmos da polilinha: arrastar, inserir `A`, remover `R`/Delete) e de caixa no retângulo (`entityGrips.ts`).

## App (`apps/web`)

- **Espaço modelo através da janela (MSPACE)**: duplo clique numa janela (ferramenta Select) em papel, botão **PAPEL/MODELO** nas abas de layout ou comandos `mspace [n]` (aliases `ms`, `modelospace`) e `pspace` (`ps`, `espacopapel`). Com a janela ativa (moldura âmbar de 3 px) o documento de trabalho é o **modelo**, com as camadas congeladas na janela ocultas; todas as ferramentas, painéis, grips, snaps e a seleção trabalham no enquadramento do modelo dentro da janela e os comandos entram no histórico **sem** o escopo do layout (um desfazer só, linear, como no MVP 7.0). Preview, grips e destaques são recortados ao contorno. Um clique no papel fora da janela ativa troca para a janela sob o clique ou volta ao papel; roda e botão do meio fora da janela atuam no papel.
- **Pan e zoom dentro da janela** mudam escala e centro da janela: o enquadramento muda na hora (override de sessão) e, 450 ms depois de parar, vira **um único** `LayoutScopedCommand(UpdateEntityCommand)` (um desfazer). Janela **travada** recusa mudar a vista (“Janela travada…”). Zoom de extensão e janela, zoom anterior e escala digitada valem na janela.
- **Limite declarado**: janela com **giro de vista** não é ativada (mensagem “girada…”): usa-se “Ir ao modelo” ou a aba Modelo. O estado MSPACE sai sozinho quando a janela some (desfazer, excluir) ou ganha giro.
- **Propriedades da janela**: **Giro da vista (°)** (convenção AutoCAD, anti-horário positivo; zero remove o campo), **Forma** (Retangular / Poligonal com n vértices), X/Y/Largura/Altura somente leitura quando há contorno, botão **Voltar a retângulo**, **Ajustar à extensão** com giro e contorno.
- Colaboração: o cursor dos outros aparece no espaço Modelo quando a janela está ativa.
- Exportar SVG com layout aberto baixa a folha do layout (`downloadLayoutSvg`).

## Testes

- cad-core: `layouts.test.ts` (28, incluindo 4 de ajuste à extensão com giro e contorno), `viewportShape.test.ts` (contorno, giro, âncora, transformações, JSON); cad-geometry: grips de vértice e polígono simples; cad-renderer `layoutRender.test.ts` (8, inclui o inverso `viewportFromContentViewport`); cad-tools `ViewportTool.test.ts` (7, incluindo as opções reivindicadas e o ajuste ao polígono); cad-io `layouts.test.ts` (23: SVG da folha, ida e volta SVG/DXF, contorno, giro, trava, camadas congeladas), `dxf.test.ts`, `dxfExportModern.test.ts`, `plot.test.ts` (PDF recortado e girado); web `importReport.test.ts`.
- **DXF**: arquivos exportados com layouts e janelas lidos e auditados com `ezdxf` 1.4.5 (`audit()` sem erros) — conferido só contra o `ezdxf`, não contra o AutoCAD.
- **E2E no Chromium** (`e2e/layouts-completos.spec.ts`, 4 cenários): (1) botão PAPEL/MODELO, linha digitada vai ao modelo e o layout fica só com a janela, desfazer e sair; (2) roda dentro da janela vira um comando desfazível e a janela travada ignora; (3) giro de 30° nas propriedades, `mspace` recusado por “girada”, janela poligonal por `mview` + `p`, SVG da folha com `clipPath` e `rotate(`, DXF R2018 com `AcDbViewport`/`AcDbLayout` e reimportação com o contorno de 3 pontos; (4) duplo clique ativa a janela, a seleção por clique age no modelo (apagar e desfazer) e o clique no papel volta. Qualquer erro de console reprova.

## Limites conhecidos

- **Não conferido no AutoCAD** nem em outro CAD: o sentido do giro (grupo 51) foi verificado só contra a convenção do `ezdxf`; o contorno de recorte segue o desenho do AutoCAD, mas a abertura real do arquivo lá não foi testada. Só o Chromium foi exercitado.
- **Edição através da janela só com `twist` = 0**: janela girada não ativa o MSPACE (usa-se “Ir ao modelo”). A seleção no MSPACE recorta os destaques ao contorno da janela, mas o clique não é restrito ao que está visível nela.
- Camadas congeladas na janela aparecem **ocultas no painel de camadas** enquanto o MSPACE está ativo (não há como congelar/descongelar por janela dentro do MSPACE; isso continua nas propriedades da janela).
- O exportador **R12 não grava layouts** (só R2000/R2018). No DXF as dimensões do papel saem explodidas; vistas 3D (não em planta) e janelas desligadas são ignoradas na importação; contornos de recorte que não são polilinha nem círculo viram retângulos; janelas só com a vista principal (sem conteúdo) e layouts “vazios” não são importados. Substituições por camada na janela, além de congelar, não são suportadas.
- Janela poligonal: o ajuste automático posiciona o modelo no **centro da caixa** do contorno e garante só as quatro pontas da caixa do modelo dentro do polígono (não procura o melhor encaixe); a conversão por objeto não existe para círculo e elipse (só retângulo e polilinha fechada).
- Em AutoCAD o contorno de recorte de uma janela com moldura visível duplica a moldura; aqui o contorno é a moldura.
- A grade continua sem desenho no espaço de papel e a numeração de folhas dos layouts segue pontual (limites do MVP 7.0).
- Impressoras reais continuam não testadas.
