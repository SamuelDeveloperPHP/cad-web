# MVP 3.29 — Hachuras e fidelidade do DXF (versão completa)

Entrega única: hachura como entidade nativa e, no DXF, hachura, espessura de linha, texto formatado e cotas editáveis nos dois sentidos.

## Hachura

- **Entidade `hatch`** (`cad-core/src/hatchEntity.ts`): laços (`loops`, com arcos por bulge), preenchimento sólido ou padrão (`ANSI31/32/33/37`, `LINE`, `NET`, `DOTS`, `BRICK`, `CROSS`, `EARTH`, ou famílias de linhas próprias), escala, ângulo e estilo de ilhas (normal, externo, ignorar). Move/rotate/scale/mirror/stretch/array/bloco e índice espacial tratam a hachura; área com sinal por profundidade (`hatchArea`).
- **Kernel** (`cad-geometry`): `hatch.ts` (biblioteca de padrões e recorte das linhas pelos laços, par-ímpar) e `hatchBoundary.ts` (`findHatchBoundaryAtPoint`: detecção do contorno fechado em torno de um ponto por grafo planar, com ilhas).
- **Ferramenta Hatch** (`h`, `hatch`, `hachura`, `bhatch`): clicar dentro de uma área ou selecionar objetos; opções de padrão, escala, ângulo e ilhas; janela de configuração com pré-visualização (`CadHatchDialog`); painel de propriedades com preenchimento, padrão, escala, ângulo, ilhas, laços e área. Um único desfazer por hachura. Explode vira linhas (padrão) ou polylines fechadas (sólido).
- **Desenho** (`cad-renderer`): fase `hatches` no `DocumentRenderJob`, com decimação e orçamento de tempo.
- **JSON e SVG**: validação no JSON; no SVG, `<pattern>`/`<path>` com ida e volta pelo payload nativo.

## DXF — hachura

- **Importação** (`dxfHatch.ts`): `HATCH` com caminhos de polyline (bulge) e arestas de linha, arco, elipse e spline; sólido; padrão da biblioteca (reconhecido por escala e ângulo) ou famílias próprias. O deslocamento (45/46) do DXF fica no sistema do desenho, já girado pelo ângulo da linha; a leitura o desgira. Padrão ilegível → contorno e aviso.
- **Exportação** (`dxfExportModern.ts`): `AcDbHatch` com caminhos de polyline, linhas do padrão (53/43/44/45/46/49), ilhas e ponto-semente. Igual ao `set_pattern_fill` do `ezdxf` (ANSI31, escala 2, ângulo 30). **R12**: contorno em polylines fechadas e as linhas do padrão como `LINE` (o formato não tem `HATCH`).

## DXF — espessura de linha

`lineThickness` ↔ grupo 370: 1 unidade = 0,25 mm, tabela padrão do AutoCAD, empate pelo menor (3 → 0,70). Importação: valor próprio; −1 (por camada) herda o 370 da camada; −2 (por bloco) herda; −3 (padrão) fica sem valor. Pesos de camada não voltam ao `LAYER` (o kernel não tem peso por camada). R12 não tem 370.

## DXF — texto

- Campos novos em `text`: `underline`, `widthFactor` (> 0) e `oblique` (graus, positivo inclina à direita, |x| < 90). Kernel de layout, renderer (transformação + sublinhado), JSON, SVG (`text-decoration`, `scale`, `skewX`) e painel de propriedades (Underline, Width Factor, Oblique).
- **Importação**: tabela `STYLE` (família pelo xdata/arquivo de fonte, negrito/itálico, largura 41, inclinação 50) aplicada a `TEXT`, `ATTDEF`, `ATTRIB` e `MTEXT`; `MTEXT` lê `\f`, `\W`, `\Q`, `\L`, `\O`, `\H` e blocos. Formatação **mista** no mesmo MTEXT mantém só a predominante (o texto é guardado com um estilo) e gera aviso.
- **Exportação**: largura (41) e inclinação (51) em `TEXT`, `ATTDEF`, `ATTRIB` (R12 também); sublinhado por `%%u` no `TEXT` e `\L...\l` no `MTEXT`, que leva `\W` e `\Q`.

## DXF — cotas

- **Importação**: `DIMENSION` linear (horizontal/vertical), alinhada, raio, diâmetro e angular (três pontos e duas linhas) vira entidade `dimension` com os pontos de definição, recalculando o valor. Texto fixo (`<>` substitui o medido; igual ao medido volta a calculado).
- **Estilos**: tabela `DIMSTYLE` vira `dimensionStyles` (DIMSCALE, DIMASZ, DIMEXO, DIMEXE, DIMTXT, DIMDEC, DIMPOST, DIMTSZ, cores); as sobrescritas da própria cota (xdata `DSTYLE`) viram `styleOverride`. DIMTXT é a altura das maiúsculas; o corpo do CAD-WEB é maior (÷ 0,716) para manter o tamanho visual. O DIMTSZ do CAD-WEB é metade do tamanho da marca.
- O que o CAD-WEB não representa (ordenada, linear com ângulo qualquer, pontos faltando) segue como referência ao bloco anônimo, com contagem no relatório. Blocos `*Dn` das cotas importadas deixam de ser mantidos.

## Testes

```bash
npx vitest run --root packages/cad-geometry   # hatch, hatchBoundary, text
npx vitest run --root packages/cad-core       # hatchEntity
npx vitest run --root packages/cad-renderer   # hachura e texto
npx vitest run --root packages/cad-tools      # HatchTool, Explode
npx vitest run --root packages/cad-io         # dxfHatch*, dxfTextExport, dxfDimensionImport, lineweight
```

Validado com `ezdxf` (leitura + `audit()` sem erros) em R2000 e R2018; falta conferir no próprio AutoCAD.

## Próximos passos

Hachura associativa (grips e snaps), peso por camada no `LAYER`, texto com formatação mista por trecho, cotas ordenadas/girada e de comprimento de arco.
