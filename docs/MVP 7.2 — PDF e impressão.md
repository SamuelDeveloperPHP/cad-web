# MVP 7.2 / 7.3 — PDF vetorial, tabela de penas e impressão (versão completa)

Plotagem do desenho em **PDF vetorial** com escala real, espessuras de linha, tipos de linha, várias páginas num arquivo, **tabela de penas** (cor → espessura/cor impressa) e **impressão pelo navegador**. Cobre os itens 7.2 e 7.3 do roadmap.

## Pacote `cad-io` (`src/plot/`) — sem dependência de React nem do renderer

- `pdfWriter.ts`: escritor PDF 1.5 próprio (páginas, fluxo de conteúdo comprimido com Flate via `fflate`, tabela de referências clássica, metadados). As coordenadas das páginas são em **mm de papel**, Y para cima; a conversão para pontos fica numa matriz única por página, então espessura de linha, tracejado e corpo da fonte também são em mm.
- `pdfFonts.ts`: fontes padrão do PDF (Helvetica, Times, Courier; negrito/oblíquo) com WinAnsi (cp1252: acentos do português, €, —, ½…); o que a fonte não tem sai "?" e vira aviso. Larguras da Helvetica pelo AFM (alinhar à direita/centro); Times e Courier aproximadas.
- `plotStyle.ts`: `PlotStyle` (modo cores/cinza/preto e branco, penas, espessura do objeto ou fixa, espessura mínima, branco sai preto, escala dos traços), `resolvePlotColor`, `resolvePlotWidthMm`, `normalizePlotStyle` (valida o que vem do armazenamento) e quatro predefinições: *Cores originais*, *Escala de cinza*, *Preto e branco* e *Preto e branco, penas ABNT por cor* (vermelho 0,18 … série NBR 8403; é convenção de escritório, editável).
- `plotPages.ts`: `planPlot` (puro) monta as páginas — **uma por folha** (tamanho do formato/orientação, janela = papel inteiro da folha pela matriz da inserção, escala = papel ÷ janela, então vale qualquer escala de plotagem), **extensão** ou **janela** em papel A0–A5/Letter/Legal/Tabloid ou personalizado, escala *ajustar* ou 1:N (e N:1), margem, centralizar e **divisão em páginas (ladrilhos)** quando não cabe em escala fixa.
- `plotEntities.ts`: `PagePainter` converte cada entidade em caminhos (Béziers de ≤90° para círculo/arco/elipse/arco de elipse, spline exata, retângulo girado, polilinha preenchida), expande **blocos** (`expandBlockReference`) e **cotas** (`dimensionPrimitives`, o mesmo desenho da tela), hachura sólida (even-odd, por baixo das linhas) e de padrão (segmentos), texto com fonte, largura, inclinação, rotação, alinhamento, várias linhas e sublinhado. Camadas ocultas não saem; o que está fora da janela é descartado pela caixa envolvente em cache. O tipo de linha usa o `dxfPattern` em mm de papel × escala dos traços (padrão 0,5: tracejada 6/3 mm); pontos com ponta redonda.
- `plot.ts`: `createPlotPdf(document, options, hooks)` assíncrono (progresso, cede o controle entre fatias de 2 000 entidades, cancelável → `null`); metadados (título/autor/data). 60 mil entidades em ~0,7 s no Node.

## App (`apps/web`)

- **Plotar / Imprimir (PDF)** (`CadPlotDialog.tsx`; botão na barra, *Exportar → PDF…*, ribbon e **Ctrl+P**): área (folhas — com seleção de quais —, extensão, tela atual, objetos selecionados), papel, orientação, escala (lista NBR 8196 ou personalizada), margem, centralizar, dividir; resumo ao vivo (páginas, tamanho, escala); **Gerar PDF** (download) e **Imprimir…** (PDF num quadro oculto + `print()`; cai para uma aba se o navegador não deixar). Estilo de plotagem: modo, espessuras, **tabela de penas** editável (cor do desenho, espessura, cor impressa), "Adicionar cores do desenho", salvar/excluir estilos próprios (neste navegador). Opções lembradas (`services/plotService.ts`). Espera o fim da edição de bloco.

## Testes

- `plot.test.ts` (16): WinAnsi/fontes/larguras, escritor (números, tabela de referências conferida, metadados), estilos e penas, planejamento (extensão centralizada, ladrilhos, folhas em A1/A3 com escala, avisos), geração (cor/espessura/tracejado/texto em WinAnsi, monocromático e hachura por baixo, camada oculta, folha, cancelamento).
- Conferido com `pdfinfo` (páginas, A2/A3 reais), `pypdf` (texto extraído) e `pdftoppm` (imagem revisada).
- E2E no Chromium: duas folhas (A2 + A3) → PDF de 2 páginas com tamanhos certos; extensão 1:100 em A4 → 4 páginas; estilo ABNT; salvar estilo e persistência após recarregar; Imprimir cria o quadro de impressão; sem erros de console.

## Limites conhecidos

- Só fontes padrão do PDF (Helvetica/Times/Courier): outras famílias viram a mais próxima e caracteres fora do alfabeto latino viram "?" (aviso). Não há fonte embutida.
- A largura do texto é a estimada pelo kernel/AFM; fontes proporcionais diferentes da tela podem variar milímetros.
- Imagens, transparência de camada e ordem de exibição (draw order) própria não existem no CAD-WEB e não são plotadas; hachuras sólidas vão sempre por baixo das linhas.
- Impressão: o diálogo é o do navegador (escala, margens do navegador devem ficar em 100 %/nenhuma); impressoras e plotters reais não foram testados.
- Viewports de layout (espaço de papel) vêm no MVP 7.0, que também alimentará este exportador.
