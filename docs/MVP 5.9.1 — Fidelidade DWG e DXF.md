# MVP 5.9.1 — Fidelidade DWG e DXF (versão completa)

Fecha três lacunas de fidelidade que apareceram ao abrir os desenhos reais da empresa (o DWG do hospital, 88 hachuras com padrão, 5 imagens raster e 746 caracteres fora do alfabeto latino):

1. **Padrões de hachura** que o DXF/DWG traz com aresta spline e perdiam o padrão.
2. **Imagens raster** (`IMAGE`/`IMAGEDEF`): ficavam de fora; agora são uma entidade do editor, com os arquivos guardados no navegador e na nuvem.
3. **Texto fora do WinAnsi no PDF**: saía como `?`; agora usa fonte TrueType embutida e, para as escritas que ela não traz, imagem de alta resolução.

## 1. Padrões de hachura (`cad-io/src/dxfHatch.ts`)

Na aresta spline de um `HATCH`, o código `97` depois dos pontos de controle só é a contagem de pontos de ajuste quando vem seguido dos pontos (`11`/`21`) ou de outro `97`. No DWG convertido pelo acadrust ele é a quantidade de objetos de origem; ler como contagem de ajuste desalinhava o resto do contorno e a hachura perdia o padrão. Conferido no DWG do hospital: 88 de 88 hachuras com padrão passam a ser lidas (antes 87 de 88). Teste em `dxfHatch.test.ts`.

## 2. Imagens raster

### Modelo (`cad-core/src/images.ts`)

- Entidade `image` (`ImageEntity`): `imageId`, `origin` (canto superior esquerdo do pixel, Y para baixo), `u`/`v` (vetor de um pixel nos dois eixos, em unidades do desenho; permite girar, inclinar e espelhar), `width`/`height` em pixels, `clip` (contorno poligonal em pixels), `brightness`/`contrast` (0–100, padrão 50), `fade` (0–100) e `showFrame`.
- `document.images?: CadImageDefinition[]`: `{ id, name, path?, hash?, format?, bytes?, width?, height? }`. **Sem `hash` o arquivo está faltando** (a entidade aparece como moldura com o nome). Os pixels **nunca** ficam no JSON do documento: ficam num repositório de arquivos por SHA-256 (navegador e nuvem), então o documento continua pequeno e o diff/merge/commit não carrega binário.
- Comandos com um único desfazer: `InsertImageCommand`, `UpsertImageDefinitionsCommand` (trazer/trocar arquivo), `PurgeUnusedImagesCommand`; `RedefineBlockCommand` leva as definições usadas dentro de bloco.
- Funções puras: `listImageUsage`, `imageHashesInUse`, `collectImageEntities`, `imageDefinitionOf`, `imageNameKey`, `imageSize`, `imageRotation`, `imageCorners`, `imageAdjustments`, `imagePixelToWorld`, `imageInsertionPoint`, `resizeImageWidth` e `rotateImageAboutInsertion`.
- Entra em `documentDelta`, `diff`, `merge`, caixa envolvente, mover/girar/escalar/espelhar e no canal ao vivo (`liveWire`); a pegada do desfazer por pessoa também a conhece.

### Geometria e renderer

- `cad-geometry`: recorte de polígono contra retângulo (para o contorno do recorte).
- `cad-renderer`: `RenderJobOptions.imageSource` (cache de bitmaps do app) desenha a imagem com recorte, brilho, contraste, fade e moldura; os cantos viram grips de redimensionamento proporcional. Seleção e snaps (`hitTesting`, `ObjectSnapService`) reconhecem a imagem pela moldura e pelos cantos.

### Ferramentas (`cad-tools`)

- **Inserir imagem** (`InsertImageTool`, aliases `insertimage`, `imageattach`, `iattach`, `imagem`, `inseririmagem`, `image`): ponto de inserção, largura (ou tamanho natural) e giro.
- **Recortar imagem** (`ImageClipTool`, `imageclip`, `iclip`, `recortarimagem`): retangular, poligonal, por objeto e excluir recorte.
- O registro de ferramentas minúsculas é guardado por `toolRegistry.test.ts` (todo id de ferramenta precisa resolver para si mesmo).

### Importação e exportação (`cad-io`)

| Formato | Importa | Exporta |
| --- | --- | --- |
| JSON nativo | definições e entidades (validação em `json.ts`) | idem; **sem pixels** |
| DXF/DWG | `IMAGE` + `IMAGEDEF` (+ reator): quadro, recorte, brilho/contraste/fade; arquivo faltando fica à espera | R2000/R2018: `IMAGE`, `IMAGEDEF`, reator e `RASTERVARIABLES`; R12 não tem o objeto (a imagem sai como moldura) |
| SVG | `<image>` com matriz, recorte e filtros; ida e volta exata das definições | pixels embutidos como data URL (`imageSource`) |
| PDF | — | JPEG de 1 ou 3 componentes entra como está (`DCTDecode`); o resto vai decodificado em RGB com máscara suave (`SMask`); recorte, brilho/contraste e fade (opacidade) aplicados |

- **DXF com imagens vira `.zip`** (`cad-web-drawing.zip`: `cad-web-drawing.dxf` + `imagens/<nome>`), com caminhos relativos no `IMAGEDEF` (`dxfImagePackage.ts`: nomes únicos sem diferenciar caixa, extensão pelo formato, mesmo arquivo compartilhado, definições sem arquivo mantêm o caminho original). Sem imagem com arquivo, continua sendo o `.dxf` simples.
- O DXF/DWG só guarda o **caminho externo** da imagem, nunca os pixels. Por isso, **ao importar, o app pede os arquivos** e casa pelo nome (sem diferenciar caixa).

### Backend (`apps/api`, migration `0011`)

- Tabelas `assets` (arquivo por empresa e SHA-256, único) e `drawing_assets` (vínculo do desenho ao arquivo). Os vínculos **não são apagados** (o histórico de commits precisa deles); arquivos órfãos são limpos pelo `pruneOrphanAssets` quando o desenho é removido.
- Rotas: `PUT /api/v1/drawings/:id/assets/:hash` (corpo = bytes; só quem edita; confere o hash e o formato pelos primeiros bytes), `GET /api/v1/drawings/:id/assets` (lista `{ hash, format, byteSize }` e `limits`) e `GET /api/v1/drawings/:id/assets/:hash`.
- Limites: `ASSET_MAX_MB` (padrão 25, de 1 a 500) por arquivo e `ASSET_TENANT_QUOTA_MB` (0 = sem cota) por empresa. RBAC por projeto como nos desenhos; auditoria; convidado e quem não vê o desenho não leem os arquivos. O backend continua sem importar `@cad-web/*`.

### App (`apps/web`)

- Arquivos: `services/imageFiles.ts` (IndexedDB `cad-web-images`, por hash), `imageSync.ts` (envio e baixa para a nuvem com nova tentativa e espera), `imageBitmaps.ts` (cache de bitmaps decodificadas com orçamento de 64 milhões de pixels), `imageDecode.ts`, `imageAttach.ts` (`prepareImageFile`, `provideImageFiles`, `replaceImageFile`; limite local de 200 MB por arquivo), `plotImages.ts` (PDF/SVG) e `useImageAssets` (liga o documento ao `imageSync`).
- Inserir → grupo **Imagens** (Imagem, Recortar, Arquivos), arrastar e soltar imagens na área de desenho, janela **Imagens do desenho** (nome, pixels, tamanho, usos, situação; escolher vários arquivos ou uma pasta, trocar um arquivo, tentar de novo a nuvem, limpar o que não é usado), painel de propriedades (largura, altura, giro, brilho, contraste, fade, moldura, remover recorte) e linha extra no resumo da importação. A janela abre sozinha depois de importar DWG/DXF ou JSON com imagens sem arquivo.
- O histórico (diff) conta imagens; Exportar SVG avisa quando falta arquivo; o PDF desenha só a moldura das que faltam.

## 3. Texto fora do WinAnsi no PDF

O PDF escolhe, **por linha de texto**, um de três caminhos (`cad-io/src/plot/plotText.ts`):

1. Só caracteres WinAnsi (português, inglês): fontes padrão do PDF, sem embutir nada (como antes).
2. A fonte TrueType embutida cobre a linha (latim estendido, grego, cirílico, símbolos técnicos como ⌀ ± ≤ → °): **DejaVu Sans** normal ou negrito, em **subconjunto** (só os glifos usados), `Type0`/`CIDFontType2` com `Identity-H`, larguras (`/W`) e `ToUnicode` (o texto continua selecionável e buscável). Itálico vira inclinação de 12° na matriz do texto.
3. O que a fonte não traz (árabe, hebraico, chinês, japonês, coreano, escritas indianas, emoji) sai como **imagem de alta resolução** (~600 dpi, de 24 a 512 px por em) desenhada pelo próprio navegador, que escolhe a fonte do sistema, liga as letras e ordena a direita para a esquerda. A imagem é uma máscara de cobertura pintada na **cor da caneta**; espaço e pontuação entre dois trechos em imagem ficam na mesma imagem. Em linha mista, só o trecho sem glifo vira imagem.

- `pdfTrueType.ts`: leitor TrueType (cabeçalho, `hmtx`, `cmap` formatos 4 e 12, `loca`/`glyf`), gerador de subconjunto que **mantém os números dos glifos** (`CIDToGIDMap` = identidade), leva os componentes dos glifos compostos, recalcula a soma de conferência (`checkSumAdjustment`) e inclui uma `post` mínima; `buildToUnicodeCMap`.
- `pdfWriter.ts`: `EmbeddedPdfFont`, `PdfDocument.addEmbeddedFont`, `PdfPage.embeddedText`; cinco objetos por fonte; prefixo de subconjunto de seis letras.
- `plot.ts`: `PlotOptions.fonts` (provedor dos bytes da fonte) e `PlotOptions.textRaster` (provedor do trecho em imagem); `flush` das páginas passou a ser assíncrono. Avisos do PDF: trechos que saíram como imagem (não selecionáveis) e caracteres sem glifo (`?`, quando não há provedor de imagem ou ele falha).
- Web: `plotFonts.ts` baixa `fonts/dejavu-sans.ttf` e `fonts/dejavu-sans-bold.ttf` só na primeira vez que um PDF precisa e reaproveita (falha não fica guardada; um HTML no lugar da fonte é recusado); `plotTextRaster.ts` desenha o trecho num canvas e devolve só o canal alfa (reduz a escala se passar de 12 000 px de lado ou 16 milhões de pixels). A ferramenta de conferência em lote (`npm run homologacao:desenhos`) também embute as fontes.
- **Licença:** o DejaVu Sans é derivado do Bitstream Vera (licença permissiva: pode copiar, distribuir e embutir; versão modificada não pode usar "Bitstream" nem "Vera" no nome). Os arquivos em `apps/web/public/fonts/` são subconjuntos sem hinting e sem tabelas de layout, mantêm o nome "DejaVu Sans" (as mudanças do DejaVu são de domínio público) e levam `LICENSE-DejaVu.txt`, também acessível no menu Exportar → "Licença das fontes do PDF".
- Como gerar de novo os arquivos (precisa do `fonttools`; faixas: ASCII, Latin-1 e estendido, IPA, combinantes, grego, cirílico, latim adicional, grego politônico, pontuação, sobrescritos, moeda, letras e numerais, setas, matemática, técnicos, formas e símbolos diversos): `pyftsubset DejaVuSans.ttf --unicodes=<faixas> --drop-tables+=GSUB,GPOS,GDEF,MATH,gasp,FFTM,hdmx,kern,VDMX,LTSH --no-hinting --notdef-outline --output-file=dejavu-sans.ttf` (idem para o negrito). Arábico, hebraico e escritas indianas ficam de fora de propósito: a fonte não tem formas ligadas sem as tabelas de layout, então essas escritas vão pelo caminho da imagem.

## Testes

- `cad-io`: `dxfHatch.test.ts`, `dxfImagePackage.test.ts` (5), `pdfTrueType.test.ts` (9: leitura, larguras, subconjunto com soma de conferência, componentes de glifo composto, ToUnicode), `plot.test.ts` (nova seção com 16 casos: fonte embutida e ToUnicode, arquivo da fonte, fontes padrão para WinAnsi, falha de fonte, negrito/itálico, imagem para árabe/hebraico/chinês, linha mista, espaço entre trechos, deduplicação, provedor que falha, alinhamento e sublinhado, texto do papel do layout), `plotImages.test.ts` (PDF com imagens).
- `cad-core`: `images.test.ts` (28). `cad-tools`: `imageTools.test.ts`, `imageSelection.test.ts`. `cad-dwg`: o DWG do hospital agora importa as 5 imagens.
- `apps/api`: rotas e repositório de arquivos, limites, cota, RBAC e auditoria; `env.test.ts` (`ASSET_*`).
- `apps/web`: `imageSync`, `imageBitmaps`, `imageAttach`, `dxfExportService`, `importReport`, `toolRegistry`, `plotFonts` (3), `plotTextRaster` (7).
- E2E (Chromium): `e2e/imagens.spec.ts` (inserir, ajustar, PDF/SVG/DXF em ZIP; importar DXF pedindo o arquivo; nuvem entre dois navegadores) e `e2e/pdf-fontes.spec.ts` (PDF com grego, cirílico, símbolos, árabe e chinês: fonte embutida, `ToUnicode`, imagem do que a fonte não tem; aviso no resumo da plotagem).
- Conferido com `pdffonts`, `pdftotext` e `pdftoppm` (poppler) num PDF real: as fontes aparecem como `CID TrueType`, `Identity-H`, embutidas, em subconjunto e com Unicode; o texto extraído confere e a imagem renderizada mostra grego, cirílico (negrito), vietnamita e símbolos corretos.

## Limites conhecidos

**Imagens**

- O DXF/DWG **não carrega os pixels**, só o caminho: o app pede os arquivos ao importar e casa pelo nome. Sem o arquivo a imagem fica como moldura com o nome.
- Só formatos que o navegador decodifica (JPEG, PNG, GIF, BMP, WebP). TIFF, JPEG 2000, ECW e MrSID mostram a moldura com o nome e o aviso para converter.
- Orientação EXIF é ignorada (como o AutoCAD).
- O **DXF exportado só leva as imagens num `.zip`** (o formato não embute pixels); no R12 a imagem sai como moldura.
- A importação de **SVG não restaura os pixels** (o SVG traz os dados, mas o importador só lê as definições e os hashes do JSON embutido).
- Imagem dentro de bloco guardado na biblioteca ("Guardar na biblioteca") viaja sem os arquivos (fica o espaço reservado).
- Os vínculos de arquivos na nuvem não são apagados (o histórico precisa deles); só os arquivos órfãos são limpos.
- Arquivo local de até 200 MB; na nuvem, `ASSET_MAX_MB` (25 por padrão).
- Não conferido no AutoCAD (só leitura e escrita contra a especificação e o `ezdxf`).

**Texto no PDF**

- A fonte embutida é **só DejaVu Sans** (normal e negrito): texto em Times ou Courier fora do WinAnsi sai nela. Itálico é inclinação sintética.
- Sem kerning nem ligaduras nas linhas da fonte embutida.
- Trechos em imagem **não são selecionáveis nem buscáveis**, saem **numa cor só** (a da caneta; emoji perde as cores) e dependem das fontes instaladas no computador de quem gera o PDF (sem fonte para a escrita, o PDF cai no `?` e avisa).
- O PDF gerado pela ferramenta de conferência em lote (Node) não tem canvas: árabe, hebraico e chinês aparecem como `?` nela.
- Impressora real não testada.

**Hachura**

- A correção cobre o formato de aresta spline lido; padrões que dependam de outras variações do DXF/DWG não foram encontrados nos 21 arquivos de exemplo, mas não há garantia para todos.
